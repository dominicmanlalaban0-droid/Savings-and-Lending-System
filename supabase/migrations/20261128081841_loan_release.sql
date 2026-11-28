-- S22 · Loan release (spec §4 M4 workflow 4–5; decisions D1, D2 revised, D12, D14, D15, D17,
-- D18).
--
--   * public.release_loan(loan, account, release_date, reference_no, remarks)
--       Admins only. ONE transaction: lock the loan FOR UPDATE; it must be APPROVED; D18 checks;
--       approved → released (loan_date, due_date, released_by/at, self_released); post ONE
--       approved ledger row (txn_type 'loan_release', direction 'out', amount = principal,
--       category 'none', member_id, source public.loans / loan id) — the S14 D12 overdraft guard
--       refuses it when the fund location cannot cover it; insert the reminder schedule and the
--       initial interest state; released → active. Both status transitions are audited
--       (public.loans is audited since S20).
--   * public.loan_reminder_schedule(loan_id, installment_no, due_date)
--       REMINDERS / MONITORING ONLY (D2 revised): no amounts. Monthly from one month after the
--       release date, each date = loan_date + n months clamped to month end (PostgreSQL
--       `date + interval 'n months'` = src/lib/loans reminderDueDates), term_months rows.
--       Immutable; written only inside the release.
--   * public.loan_state(loan_id, principal_outstanding_centavos, unpaid_interest_centavos,
--       interest_carry_num, interest_carry_den, accrued_from)
--       The S19 engine state (LoanState) that S23/S24 advance: initialised at release to
--       (principal, 0, 0/1, loan_date). D2 revised / D14: interest accrues daily on the
--       outstanding principal from the release date (days [from, to): the release day accrues).
--       D15: the sub-centavo carry is an exact rational num/den, |carry| <= 1/2. D17: simple
--       interest. No API role may write it; only SECURITY DEFINER functions (owner) do.
--       Balances shown to users are derived from it in S24/S26 (a test there must prove it
--       equals the replay of the posted events — AGENTS money rule 5).
--   * loans.self_released — D18 flag, computed by trigger from released_by at approved →
--       released (cannot be forged, not even by the owner) and immutable afterwards.
--   * loan_details: + released_by, self_released, next_reminder_date (appended).
--
-- Ledger guards (new triggers; earlier migrations are not edited):
--   (a) txn_type 'loan_release' ⇔ source_table 'public.loans'. Such a row must be inserted
--       approved, direction out, category none, for a loan that is RELEASED at that moment,
--       with the loan's member, principal and loan_date. record_transaction() (no source) can
--       never post one.
--   (b) At most one loan_release row per loan (unique partial index) → no double release.
--   (c) A loan_release row can never be reversed (reverse_transaction() raises 55000 for every
--       role). Reversing a release (un-releasing a loan) is OUT OF SCOPE: it would need the
--       loan, its schedule and its interest state to be unwound together; until a dedicated
--       slice exists, a mistaken release is corrected by recording the borrower's repayment.
--   (d) Deferred (commit-time) link checks, both directions: every loan_release ledger row
--       belongs to a released loan matching it, and every loan that left 'approved' has exactly
--       one matching ledger row, term_months reminder rows (last = due_date) and its state row.
--       So orphan release rows (or a release without money) are impossible.
--
-- D12: the release is an approved outflow, checked by financial_transactions_overdraft_guard
-- (S14) under the fund-location row lock; on failure the whole release rolls back and the loan
-- stays approved.
-- D18: the releasing admin must have linked their personal member record (like review); a self
-- release is allowed and flagged (self_released) unless require_second_admin_for_admin_loans is
-- on, in which case a different admin must release (function and trigger both refuse).
-- Other rules: the borrower must still be an active member; the fund location must be active;
-- the release date is between the approval date and today (Asia/Manila), default today.
--
-- Security: RLS on both new tables — a member reads only rows of their own loans, admins read
-- all, anon nothing. No API role has INSERT/UPDATE/DELETE/TRUNCATE. Both audited.

-- ---------------------------------------------------------------------------
-- loans.self_released (D18)
-- ---------------------------------------------------------------------------
alter table public.loans
  add column self_released boolean not null default false;

comment on column public.loans.self_released is
  'D18: the releasing admin (released_by) is linked to the borrower (linked_member_id or '
  'member_id). Set by trigger at release; immutable afterwards.';

create function public.loans_self_released_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.self_released then
      raise exception 'a new loan cannot be marked self-released' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.status = 'approved' and new.status = 'released' then
    if not exists (
      select 1 from public.profiles p where p.id = new.released_by and p.role = 'admin'
    ) then
      raise exception 'loan %: only an administrator can release a loan', old.loan_code
        using errcode = '42501';
    end if;
    -- Derived from the releasing admin, never taken from input.
    new.self_released := public.profile_is_borrower(new.released_by, new.member_id);
    if new.self_released and exists (
      select 1 from public.system_settings s
       where s.id and s.require_second_admin_for_admin_loans
    ) then
      raise exception 'loan %: a different administrator must release a loan of the releasing '
        'administrator''s own member record (require_second_admin_for_admin_loans is on)',
        old.loan_code using errcode = '42501';
    end if;
  elsif new.self_released is distinct from old.self_released then
    raise exception 'loan % self-released flag cannot be changed', old.loan_code
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger loans_self_released_guard
  before insert or update on public.loans
  for each row execute function public.loans_self_released_guard();

-- ---------------------------------------------------------------------------
-- loan_reminder_schedule (reminders / monitoring only — D2 revised)
-- ---------------------------------------------------------------------------
create table public.loan_reminder_schedule (
  loan_id uuid not null references public.loans (id) on delete restrict,
  installment_no integer not null
    constraint loan_reminder_schedule_installment_range check (installment_no between 1 and 120),
  due_date date not null,
  created_at timestamptz not null default now(),
  primary key (loan_id, installment_no)
);

create index loan_reminder_schedule_due_idx on public.loan_reminder_schedule (due_date);

comment on table public.loan_reminder_schedule is
  'Reminder / monitoring dates of a released loan (D2 revised): NO amounts — interest accrues '
  'daily on the outstanding principal and is never scheduled. Monthly from one month after the '
  'release date, clamped to month end (= src/lib/loans reminderDueDates). Created only by '
  'release_loan(); immutable; never deleted.';

create function public.loan_reminder_schedule_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
begin
  select l.* into v_loan from public.loans l where l.id = new.loan_id;
  if not found or v_loan.status <> 'released' then
    raise exception 'reminder dates are created only while a loan is being released'
      using errcode = '42501';
  end if;
  if new.installment_no > v_loan.term_months
     or new.due_date <> (v_loan.loan_date + make_interval(months => new.installment_no))::date then
    raise exception 'loan %: reminder % must be the loan date plus % month(s), within the term',
      v_loan.loan_code, new.installment_no, new.installment_no using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger loan_reminder_schedule_before_insert
  before insert on public.loan_reminder_schedule
  for each row execute function public.loan_reminder_schedule_before_insert();

create function public.loan_release_rows_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '%.% rows cannot be changed', tg_table_schema, tg_table_name
    using errcode = '42501';
end;
$$;

create trigger loan_reminder_schedule_no_update
  before update on public.loan_reminder_schedule
  for each row execute function public.loan_release_rows_immutable();

create trigger loan_reminder_schedule_no_delete
  before delete on public.loan_reminder_schedule
  for each row execute function public.ledger_prevent_delete();

create trigger loan_reminder_schedule_no_truncate
  before truncate on public.loan_reminder_schedule
  for each statement execute function public.ledger_prevent_delete();

-- ---------------------------------------------------------------------------
-- loan_state (S19 engine state; advanced by S23/S24 internal functions only)
-- ---------------------------------------------------------------------------
create table public.loan_state (
  loan_id uuid primary key references public.loans (id) on delete restrict,
  principal_outstanding_centavos bigint not null
    constraint loan_state_principal_range
      check (principal_outstanding_centavos >= 0
             and principal_outstanding_centavos <= 100000000000000),
  unpaid_interest_centavos bigint not null
    constraint loan_state_unpaid_interest_nonnegative check (unpaid_interest_centavos >= 0),
  interest_carry_num numeric not null
    constraint loan_state_carry_num_integer check (interest_carry_num = trunc(interest_carry_num)),
  interest_carry_den numeric not null
    constraint loan_state_carry_den_positive
      check (interest_carry_den >= 1 and interest_carry_den = trunc(interest_carry_den)),
  accrued_from date not null,
  updated_at timestamptz not null default now(),
  -- D15: the carried residual is a rounding remainder, |carry| <= 1/2 centavo.
  constraint loan_state_carry_bounded check (2 * abs(interest_carry_num) <= interest_carry_den)
);

comment on table public.loan_state is
  'Interest/principal state of a released loan (S19 LoanState; D2 revised, D14, D15, D17): '
  'outstanding principal, posted-but-unpaid interest, exact sub-centavo carry num/den, and the '
  'date interest accrues from. Initialised by release_loan(); advanced only by internal '
  'SECURITY DEFINER functions (S23/S24). No API writes; never deleted.';
comment on column public.loan_state.accrued_from is
  'Interest accrues daily on the outstanding principal for days [accrued_from, as-of).';

create function public.loan_state_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
begin
  select l.* into v_loan from public.loans l where l.id = new.loan_id;
  if tg_op = 'INSERT' then
    if not found or v_loan.status <> 'released' then
      raise exception 'loan state is created only while a loan is being released'
        using errcode = '42501';
    end if;
    if new.principal_outstanding_centavos <> v_loan.principal_centavos
       or new.unpaid_interest_centavos <> 0
       or new.interest_carry_num <> 0 or new.interest_carry_den <> 1
       or new.accrued_from <> v_loan.loan_date then
      raise exception 'loan %: the initial state must be (principal, 0, 0/1, loan date)',
        v_loan.loan_code using errcode = '23514';
    end if;
    return new;
  end if;

  if new.loan_id <> old.loan_id then
    raise exception 'loan state cannot move to another loan' using errcode = '42501';
  end if;
  if new.accrued_from < old.accrued_from then
    raise exception 'loan %: interest accrual cannot move backwards', v_loan.loan_code
      using errcode = '23514';
  end if;
  if new.principal_outstanding_centavos > v_loan.principal_centavos then
    raise exception 'loan %: outstanding principal cannot exceed the released principal',
      v_loan.loan_code using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger loan_state_guard
  before insert or update on public.loan_state
  for each row execute function public.loan_state_guard();

create trigger loan_state_no_delete
  before delete on public.loan_state
  for each row execute function public.ledger_prevent_delete();

create trigger loan_state_no_truncate
  before truncate on public.loan_state
  for each statement execute function public.ledger_prevent_delete();

-- ---------------------------------------------------------------------------
-- Ledger guards for txn_type 'loan_release'
-- ---------------------------------------------------------------------------
create unique index financial_transactions_one_release_per_loan
  on public.financial_transactions (source_id)
  where txn_type = 'loan_release';

create function public.financial_transactions_loan_release_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
begin
  -- (c) a release is never reversed on its own (nor by any path in this slice).
  if new.reverses_transaction_id is not null and exists (
    select 1 from public.financial_transactions t
     where t.id = new.reverses_transaction_id
       and (t.txn_type = 'loan_release' or t.source_table = 'public.loans')
  ) then
    raise exception 'a loan release cannot be reversed (out of scope: record the borrower''s '
      'repayment instead)' using errcode = '55000';
  end if;

  -- (a) the type and the source are reserved for each other.
  if (new.txn_type = 'loan_release')
     <> (new.source_table is not distinct from 'public.loans') then
    raise exception 'ledger rows of type loan_release are posted only by release_loan() '
      '(and only they may have source public.loans)' using errcode = '23514';
  end if;
  if new.txn_type <> 'loan_release' then
    return new;
  end if;

  select l.* into v_loan from public.loans l where l.id = new.source_id;
  if not found or v_loan.status <> 'released' then
    raise exception 'a loan_release ledger row needs a loan that is being released'
      using errcode = '23514';
  end if;
  if new.approval_status <> 'approved'
     or new.direction <> 'out'
     or new.category <> 'none'
     or new.amount_centavos <> v_loan.principal_centavos
     or new.member_id is distinct from v_loan.member_id
     or new.txn_date <> v_loan.loan_date then
    raise exception 'loan %: the release must be one approved outflow of the principal, '
      'category none, for the borrower, dated the loan date', v_loan.loan_code
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger financial_transactions_loan_release_guard
  before insert on public.financial_transactions
  for each row execute function public.financial_transactions_loan_release_guard();

-- (d) commit-time: a release ledger row belongs to a loan that is (still) released with it.
create function public.financial_transactions_check_loan_release_link()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.loans l
     where l.id = new.source_id
       and l.status not in ('pending', 'approved', 'rejected')
       and l.principal_centavos = new.amount_centavos
       and l.member_id = new.member_id
       and l.loan_date = new.txn_date
  ) then
    raise exception 'ledger transaction % has no released loan linked to it', new.txn_code
      using errcode = '23503';
  end if;
  return null;
end;
$$;

create constraint trigger financial_transactions_loan_release_link
  after insert on public.financial_transactions
  deferrable initially deferred
  for each row
  when (new.txn_type = 'loan_release')
  execute function public.financial_transactions_check_loan_release_link();

-- (d) commit-time: a loan that left 'approved' has its money, schedule and state.
create function public.loans_check_release_complete()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
begin
  select l.* into v_loan from public.loans l where l.id = new.id;
  if (
    select count(*) from public.financial_transactions t
     where t.txn_type = 'loan_release' and t.source_id = v_loan.id
       and t.approval_status = 'approved' and t.direction = 'out'
       and t.amount_centavos = v_loan.principal_centavos
       and t.member_id = v_loan.member_id and t.txn_date = v_loan.loan_date
  ) <> 1 then
    raise exception 'loan % was released without its ledger disbursement', v_loan.loan_code
      using errcode = '23514';
  end if;
  if (select count(*) from public.loan_reminder_schedule r where r.loan_id = v_loan.id)
       <> v_loan.term_months
     or (select max(r.due_date) from public.loan_reminder_schedule r where r.loan_id = v_loan.id)
       is distinct from v_loan.due_date then
    raise exception 'loan % was released without its full reminder schedule', v_loan.loan_code
      using errcode = '23514';
  end if;
  if not exists (select 1 from public.loan_state s where s.loan_id = v_loan.id) then
    raise exception 'loan % was released without its interest state', v_loan.loan_code
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create constraint trigger loans_release_complete
  after update on public.loans
  deferrable initially deferred
  for each row
  when (old.status = 'approved' and new.status = 'released')
  execute function public.loans_check_release_complete();

-- ---------------------------------------------------------------------------
-- release_loan
-- ---------------------------------------------------------------------------
create function public.release_loan(
  p_loan_id uuid,
  p_account_id uuid,
  p_release_date date default null,
  p_reference_no text default null,
  p_remarks text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_date date := coalesce(p_release_date, (now() at time zone 'Asia/Manila')::date);
  v_reference text := public.loan_review_clean_remarks(p_reference_no);
  v_remarks text := public.loan_review_clean_remarks(p_remarks);
  v_loan public.loans%rowtype;
  v_member public.members%rowtype;
  v_self boolean;
  v_due date;
  v_description text;
begin
  if v_uid is null or not public.is_admin() then
    raise exception 'only administrators can release loans' using errcode = '42501';
  end if;
  if p_loan_id is null or p_account_id is null then
    raise exception 'the loan and the fund location are required' using errcode = '22004';
  end if;

  select l.* into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found then
    raise exception 'loan not found' using errcode = '22023';
  end if;

  -- D18 (same rules as review): the admin must have declared their personal member record.
  if not exists (
    select 1 from public.profiles p where p.id = v_uid and p.linked_member_id is not null
  ) then
    raise exception 'link your personal member record in Settings before releasing loans'
      using errcode = '42501';
  end if;
  if v_loan.status <> 'approved' then
    raise exception 'loan % is %: only approved loans can be released', v_loan.loan_code,
      v_loan.status using errcode = '22023';
  end if;
  v_self := public.profile_is_borrower(v_uid, v_loan.member_id);
  if v_self and exists (
    select 1 from public.system_settings s where s.id and s.require_second_admin_for_admin_loans
  ) then
    raise exception 'loan % belongs to your own member record: a different administrator must '
      'release it (Settings: require a second admin for admin loans)', v_loan.loan_code
      using errcode = '42501';
  end if;

  select m.* into v_member from public.members m where m.id = v_loan.member_id for share;
  if v_member.status <> 'active' then
    raise exception 'member % is %: loans are released only to active members',
      v_member.member_code, v_member.status using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.financial_accounts a where a.id = p_account_id and a.is_active
  ) then
    raise exception 'choose an active fund location' using errcode = '22023';
  end if;

  if v_date > v_today then
    raise exception 'the release date cannot be in the future' using errcode = '22023';
  end if;
  if v_date < (v_loan.reviewed_at at time zone 'Asia/Manila')::date then
    raise exception 'the release date cannot be before the approval date' using errcode = '22023';
  end if;
  if char_length(v_reference) > 100 then
    raise exception 'the reference number must be at most 100 characters' using errcode = '22023';
  end if;
  if char_length(v_remarks) > 300 then
    raise exception 'the remarks must be at most 300 characters' using errcode = '22023';
  end if;

  v_due := (v_date + make_interval(months => v_loan.term_months))::date;

  -- 1. approved → released (trigger re-derives self_released and re-checks D18).
  update public.loans
     set status = 'released',
         loan_date = v_date,
         due_date = v_due,
         released_by = v_uid,
         released_at = now(),
         self_released = v_self
   where id = v_loan.id;

  -- 2. The disbursement (D12 overdraft guard applies).
  v_description := 'Loan release ' || v_loan.loan_code || ' to ' || v_member.member_code
    || coalesce(': ' || v_remarks, '');
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, member_id, approval_status, approved_by, approved_at,
    source_table, source_id
  ) values (
    v_date, 'loan_release', 'out', v_loan.principal_centavos, p_account_id, v_reference,
    v_description, 'none', v_uid, v_loan.member_id, 'approved', v_uid, now(),
    'public.loans', v_loan.id
  );

  -- 3. Reminder dates (no amounts).
  insert into public.loan_reminder_schedule (loan_id, installment_no, due_date)
  select v_loan.id, n, (v_date + make_interval(months => n))::date
    from generate_series(1, v_loan.term_months) as n;

  -- 4. Interest starts accruing on the full principal from the release date.
  insert into public.loan_state (
    loan_id, principal_outstanding_centavos, unpaid_interest_centavos, interest_carry_num,
    interest_carry_den, accrued_from
  ) values (v_loan.id, v_loan.principal_centavos, 0, 0, 1, v_date);

  -- 5. released → active.
  update public.loans set status = 'active' where id = v_loan.id;

  return v_loan.id;
end;
$$;

comment on function public.release_loan(uuid, uuid, date, text, text) is
  'Admins only. approved → released → active in one transaction: one approved loan_release '
  'ledger outflow of the principal from the fund location (D12: never overdraws), loan date '
  '(default today, Asia/Manila), reminder schedule (reminders only, D2 revised), initial '
  'interest state; D18 self-release flag / second-admin rule. A loan is released once.';

-- ---------------------------------------------------------------------------
-- loan_details: + released_by, self_released, next_reminder_date (appended)
-- ---------------------------------------------------------------------------
create or replace view public.loan_details
with (security_invoker = true)
as
select
  l.id,
  l.loan_code,
  l.application_id,
  a.application_code,
  l.member_id,
  m.member_code,
  m.full_name as borrower_name,
  l.status,
  a.requested_amount_centavos,
  a.requested_term_months,
  a.purpose,
  a.submitted_by_admin,
  a.submitted_at,
  l.principal_centavos,
  l.monthly_rate_percent,
  'daily_outstanding'::text as interest_method,
  l.day_count_convention,
  l.term_months,
  l.loan_date,
  l.due_date,
  l.reviewed_at,
  l.review_remarks,
  l.released_at,
  l.created_at,
  l.updated_at,
  l.reviewed_by,
  l.self_approved,
  l.released_by,
  l.self_released,
  (select min(r.due_date) from public.loan_reminder_schedule r
    where r.loan_id = l.id and r.due_date >= (now() at time zone 'Asia/Manila')::date)
    as next_reminder_date
from public.loans l
join public.loan_applications a on a.id = l.application_id
join public.members m on m.id = l.member_id;

comment on view public.loan_details is
  'Loan + application + borrower (spec M4 fields). interest_method is always daily_outstanding '
  '(D2 revised); self_approved / self_released = D18 flags; next_reminder_date = first reminder '
  'on or after today (Asia/Manila), reminders only. Balances are derived later (S24). '
  'security_invoker.';

revoke all on table public.loan_details from public, anon, authenticated, service_role;
grant select on table public.loan_details to authenticated;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.loan_reminder_schedule enable row level security;
alter table public.loan_state enable row level security;

create policy loan_reminder_schedule_admin_select on public.loan_reminder_schedule
  for select to authenticated
  using ((select public.is_admin()));

create policy loan_reminder_schedule_select_own on public.loan_reminder_schedule
  for select to authenticated
  using (exists (
    select 1 from public.loans l
     where l.id = loan_reminder_schedule.loan_id and l.member_id = (select public.current_member_id())
  ));

create policy loan_state_admin_select on public.loan_state
  for select to authenticated
  using ((select public.is_admin()));

create policy loan_state_select_own on public.loan_state
  for select to authenticated
  using (exists (
    select 1 from public.loans l
     where l.id = loan_state.loan_id and l.member_id = (select public.current_member_id())
  ));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on table public.loan_reminder_schedule from public, anon, authenticated, service_role;
revoke all on table public.loan_state from public, anon, authenticated, service_role;
grant select on table public.loan_reminder_schedule to authenticated;
grant select on table public.loan_state to authenticated;

revoke execute on function public.release_loan(uuid, uuid, date, text, text)
  from public, anon, service_role;
grant execute on function public.release_loan(uuid, uuid, date, text, text) to authenticated;

revoke execute on function public.loans_self_released_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_reminder_schedule_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_release_rows_immutable()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_state_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_loan_release_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_check_loan_release_link()
  from public, anon, authenticated, service_role;
revoke execute on function public.loans_check_release_complete()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
select audit.attach('public.loan_reminder_schedule');
select audit.attach('public.loan_state');
