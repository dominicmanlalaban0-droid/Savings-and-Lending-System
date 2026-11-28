-- S25 · Overdue detection (spec §4 M4/M5 late-payment monitoring; decisions D2 revised, D3, D4,
-- D14, D15, D17, D19). See docs/overdue.md for the rule, worked examples and the scheduler setup.
--
--   * system_settings.overdue_on_maturity_balance (boolean, default true; D19 maturity rule,
--     owner to confirm) — admin-editable, audited (system_settings audit trigger). The grace is
--     the existing system_settings.grace_period_days (D4 = 5); both are read live at evaluation.
--   * public.loan_interest_obligation(loan, as_of) → bigint (internal): interest accrued exactly
--     on [loan_date, as_of) along the ACTUAL principal path — the verified repayments with
--     paid_on < as_of are replayed in posting order through the S23 accrual function
--     loans_accrue_exact (principal changes on each paid_on) — summed as one exact fraction and
--     rounded half-up once (D15). Because Σ posted + carry = Σ exact and |carry| ≤ ½, this is
--     the same number the posting chain posts (carry-consistent; = src/lib/loans
--     interestObligation()).
--   * public.loan_overdue_assess(loan, as_of) (internal, read-only): the D19 evaluation.
--   * public.loan_overdue_apply(loan, as_of, base_status, source, actor) (internal): locks the
--     loan, assesses, sets the status, writes the evaluation row.
--   * public.evaluate_loan_overdue(loan, today default Manila today) (internal, SECURITY DEFINER).
--   * public.run_overdue_evaluation(today default null) — every open loan; admins via RPC (only
--     for today), the scheduler / internal callers without a JWT for any date. Returns counts.
--   * public.loan_overdue_evaluations — immutable evaluation log (RLS: admin all, member own).
--   * loan_post_repayment() replaced: after the posting, the loan is re-evaluated in the SAME
--     transaction (hook), instead of S23's unconditional "→ partially_paid".
--   * loan_details: + overdue_* columns (latest evaluation of an overdue loan, appended).
--   * pg_cron job 'overdue-daily' at 16:05 UTC = 00:05 Asia/Manila, if pg_cron is available.
--
-- D19 rule, for a loan in active / partially_paid / overdue evaluated as of date d
-- (g = grace_period_days):
--   k          = the latest reminder with due_date_k + g < d (none → not overdue: 'not_due');
--   obligation = loan_interest_obligation(loan, due_date_k);
--   paid_by_grace = Σ interest_paid of repayments with paid_on ≤ due_date_k + g  (the D19 test:
--                   paid_by_grace < obligation = reminder k was MISSED);
--   paid_to_date  = Σ interest_paid of repayments with paid_on ≤ d;
--   reminder-overdue ⇔ paid_to_date < obligation.
--     Reconciliation (documented, owner to confirm): read literally, "paid_by_grace < obligation"
--     could never be cured by a late payment until the next reminder's grace passes, which
--     contradicts the required "payment after overdue cures it". So a missed reminder makes the
--     loan overdue and it stays overdue until the interest paid to date covers obligation(k).
--     Since paid_to_date ≥ paid_by_grace, a loan is never overdue unless reminder k was missed
--     (no penalty, no fee: D4). Both sums are stored on every evaluation row.
--   maturity-overdue (only if overdue_on_maturity_balance): d > loans.due_date (final reminder)
--     + g and balance(d) > 0, where balance(d) = principal − Σ principal_paid(paid_on ≤ d)
--     + loan_interest_obligation(loan, d) − paid_to_date (= the loan_quote payoff on d).
--   overdue ⇔ reminder-overdue or maturity-overdue (reason 'maturity' wins when both).
--   Principal outstanding with the interest obligation covered is NOT overdue before maturity.
--   Interest keeps accruing regardless (nothing here changes loan_state, the ledger or any
--   amount; no penalty rows exist).
-- Transitions: active/partially_paid → overdue; overdue → partially_paid when cured and some
-- principal has been paid (principal outstanding < principal), else → active. fully_paid (and
-- any other status) is never touched.
--
-- Hook date: after a repayment the loan is evaluated as of p_today (the posting's "today") if it
-- is currently overdue (so a cure is judged on today's obligation), otherwise as of the payment
-- date. Both are exact: every posting is dated ≤ paid_on, and obligation is monotone, so a loan
-- found overdue as of paid_on is also overdue as of today, and a loan that was current today
-- (daily job) is current as of paid_on. Postings never move a loan into overdue that the daily
-- job would not, and a cure is never judged on an earlier date.
--
-- Evaluation rows: written when there is no previous row for the loan, when the status changes,
-- or when any of (result, reason, reminder_no, obligation, interest_paid_by_grace,
-- interest_paid_to_date, maturity_flag, new_status) differs from the loan's latest row. So a
-- second run on the same day writes nothing (idempotent), the daily job writes about one row per
-- loan per month, and each repayment writes one. balance_centavos is informational (it changes
-- daily on a matured loan and is deliberately not compared).
--
-- Guards (BEFORE triggers, every role incl. the owner):
--   loans: for released loans (with loan_state), any change into or out of 'overdue' (other than
--   → fully_paid by a repayment, S23 guard) needs the transaction-local marker
--   app.loan_overdue_eval = loan id, set only by loan_overdue_apply().
--   loan_overdue_evaluations: INSERT only under that marker, member = the loan's borrower;
--   UPDATE / DELETE / TRUNCATE refused.
-- Security: RLS (admin all, member own via member_id); API roles have SELECT only; audited.

-- ---------------------------------------------------------------------------
-- Setting
-- ---------------------------------------------------------------------------
alter table public.system_settings
  add column overdue_on_maturity_balance boolean not null default true;

comment on column public.system_settings.overdue_on_maturity_balance is
  'D19 maturity rule (default on, owner to confirm): after the final reminder date + grace, any '
  'remaining balance makes the loan Overdue. The grace is grace_period_days (D4).';

grant update (overdue_on_maturity_balance) on table public.system_settings to authenticated;

-- ---------------------------------------------------------------------------
-- Obligation
-- ---------------------------------------------------------------------------
create function public.loan_interest_obligation(p_loan_id uuid, p_as_of date)
returns bigint
language plpgsql
stable
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
  v_principal bigint;
  v_cursor date;
  v_num numeric := 0;
  v_den numeric := 1;
  v_g numeric;
  v_e record;
  v_a record;
begin
  if p_loan_id is null or p_as_of is null then
    raise exception 'loan_interest_obligation: arguments are required' using errcode = '22004';
  end if;
  select l.* into v_loan from public.loans l where l.id = p_loan_id;
  if not found or v_loan.loan_date is null then
    raise exception 'loan_interest_obligation: the loan is not released' using errcode = '22023';
  end if;
  if p_as_of <= v_loan.loan_date then
    return 0;
  end if;

  v_principal := v_loan.principal_centavos;
  v_cursor := v_loan.loan_date;
  for v_a in
    select r.paid_on, a.principal_after
      from public.loan_repayments r
      join public.repayment_allocations a on a.repayment_id = r.id
     where r.loan_id = v_loan.id and r.status = 'verified' and r.paid_on < p_as_of
     order by r.posting_seq
  loop
    select e.num, e.den into v_e
      from public.loans_accrue_exact(v_principal, v_loan.monthly_rate_percent, v_cursor,
                                     v_a.paid_on, v_loan.day_count_convention) e;
    v_num := v_num * v_e.den + v_e.num * v_den;
    v_den := v_den * v_e.den;
    v_g := gcd(v_num, v_den);
    v_num := div(v_num, v_g);
    v_den := div(v_den, v_g);
    v_principal := v_a.principal_after;
    v_cursor := v_a.paid_on;
  end loop;

  select e.num, e.den into v_e
    from public.loans_accrue_exact(v_principal, v_loan.monthly_rate_percent, v_cursor, p_as_of,
                                   v_loan.day_count_convention) e;
  v_num := v_num * v_e.den + v_e.num * v_den;
  v_den := v_den * v_e.den;
  return public.round_half_up(v_num, v_den)::bigint;
end;
$$;

comment on function public.loan_interest_obligation(uuid, date) is
  'Internal. Interest accrued on [loan_date, p_as_of) along the actual principal path (verified '
  'repayments with paid_on < p_as_of replayed via loans_accrue_exact), exact, rounded half-up '
  'once (D14/D15; carry-consistent; = src/lib/loans interestObligation()).';

-- ---------------------------------------------------------------------------
-- Evaluation log
-- ---------------------------------------------------------------------------
create table public.loan_overdue_evaluations (
  id bigint generated always as identity primary key,
  loan_id uuid not null references public.loans (id) on delete restrict,
  member_id uuid not null references public.members (id) on delete restrict,
  evaluated_on date not null,
  source text not null
    constraint loan_overdue_evaluations_source_valid
      check (source in ('repayment', 'scheduled', 'manual', 'system')),
  actor_id uuid null references public.profiles (id) on delete restrict,
  grace_days integer not null constraint loan_overdue_evaluations_grace check (grace_days >= 0),
  reminder_no integer null,
  due_date date null,
  grace_ends_on date null,
  obligation_centavos bigint not null
    constraint loan_overdue_evaluations_obligation check (obligation_centavos >= 0),
  interest_paid_by_grace_centavos bigint not null
    constraint loan_overdue_evaluations_paid_by_grace check (interest_paid_by_grace_centavos >= 0),
  interest_paid_to_date_centavos bigint not null
    constraint loan_overdue_evaluations_paid_to_date
      check (interest_paid_to_date_centavos >= interest_paid_by_grace_centavos),
  interest_shortfall_centavos bigint not null
    constraint loan_overdue_evaluations_shortfall
      check (interest_shortfall_centavos
             = greatest(0, obligation_centavos - interest_paid_to_date_centavos)),
  maturity_rule_enabled boolean not null,
  maturity_flag boolean not null,
  balance_centavos bigint not null
    constraint loan_overdue_evaluations_balance check (balance_centavos >= 0),
  result text not null
    constraint loan_overdue_evaluations_result_valid
      check (result in ('not_due', 'current', 'overdue')),
  reason text null
    constraint loan_overdue_evaluations_reason_valid
      check (reason in ('missed_reminder', 'maturity')),
  previous_status public.loan_status not null,
  new_status public.loan_status not null,
  created_at timestamptz not null default now(),
  constraint loan_overdue_evaluations_reason_iff_overdue
    check ((result = 'overdue') = (reason is not null)),
  constraint loan_overdue_evaluations_status_matches
    check ((result = 'overdue') = (new_status = 'overdue')),
  constraint loan_overdue_evaluations_reminder_fields
    check ((reminder_no is null) = (due_date is null) and (due_date is null) = (grace_ends_on is null)),
  constraint loan_overdue_evaluations_maturity_flag
    check (not maturity_flag or (maturity_rule_enabled and reason = 'maturity'))
);

create index loan_overdue_evaluations_loan_idx on public.loan_overdue_evaluations (loan_id, id);
create index loan_overdue_evaluations_member_idx on public.loan_overdue_evaluations (member_id);
create index loan_overdue_evaluations_actor_idx on public.loan_overdue_evaluations (actor_id);

comment on table public.loan_overdue_evaluations is
  'D19 overdue evaluations (S25): one immutable row whenever an evaluation of a loan changes its '
  'result, inputs or status (see the migration header). Written only by loan_overdue_apply(). '
  'Monitoring only: no amounts are charged (D4: no penalty).';

create function public.loan_overdue_evaluations_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('app.loan_overdue_eval', true), '') <> new.loan_id::text then
    raise exception 'overdue evaluations are written only by the overdue evaluation'
      using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.loans l where l.id = new.loan_id and l.member_id = new.member_id
  ) then
    raise exception 'an overdue evaluation belongs to the loan''s borrower' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger loan_overdue_evaluations_before_insert
  before insert on public.loan_overdue_evaluations
  for each row execute function public.loan_overdue_evaluations_before_insert();

create trigger loan_overdue_evaluations_immutable
  before update on public.loan_overdue_evaluations
  for each row execute function public.loan_repayment_rows_immutable();

create trigger loan_overdue_evaluations_no_delete
  before delete on public.loan_overdue_evaluations
  for each row execute function public.ledger_prevent_delete();

create trigger loan_overdue_evaluations_no_truncate
  before truncate on public.loan_overdue_evaluations
  for each statement execute function public.ledger_prevent_delete();

-- ---------------------------------------------------------------------------
-- loans: overdue status only through the evaluation
-- ---------------------------------------------------------------------------
create function public.loans_overdue_status_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status
     and (new.status = 'overdue') <> (old.status = 'overdue')
     and new.status <> 'fully_paid'
     and exists (select 1 from public.loan_state s where s.loan_id = new.id)
     and coalesce(current_setting('app.loan_overdue_eval', true), '') <> new.id::text then
    raise exception 'loan % enters or leaves Overdue only through the overdue evaluation (D19)',
      old.loan_code using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger loans_overdue_status_guard
  before update on public.loans
  for each row execute function public.loans_overdue_status_guard();

-- ---------------------------------------------------------------------------
-- Assessment (read-only)
-- ---------------------------------------------------------------------------
create function public.loan_overdue_assess(
  p_loan_id uuid,
  p_as_of date,
  out grace_days integer,
  out maturity_rule_enabled boolean,
  out reminder_no integer,
  out due_date date,
  out grace_ends_on date,
  out obligation_centavos bigint,
  out interest_paid_by_grace_centavos bigint,
  out interest_paid_to_date_centavos bigint,
  out interest_shortfall_centavos bigint,
  out principal_paid_to_date_centavos bigint,
  out balance_centavos bigint,
  out maturity_flag boolean,
  out result text,
  out reason text
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
  v_reminder_overdue boolean := false;
begin
  if p_loan_id is null or p_as_of is null then
    raise exception 'loan_overdue_assess: arguments are required' using errcode = '22004';
  end if;
  select l.* into v_loan from public.loans l where l.id = p_loan_id;
  if not found or v_loan.loan_date is null then
    raise exception 'loan_overdue_assess: the loan is not released' using errcode = '22023';
  end if;
  select s.grace_period_days, s.overdue_on_maturity_balance
    into grace_days, maturity_rule_enabled
    from public.system_settings s where s.id;

  select r.installment_no, r.due_date into reminder_no, due_date
    from public.loan_reminder_schedule r
   where r.loan_id = v_loan.id and r.due_date + grace_days < p_as_of
   order by r.installment_no desc
   limit 1;

  select coalesce(sum(a.interest_paid_centavos), 0)::bigint,
         coalesce(sum(a.principal_paid_centavos), 0)::bigint
    into interest_paid_to_date_centavos, principal_paid_to_date_centavos
    from public.repayment_allocations a
    join public.loan_repayments r on r.id = a.repayment_id
   where r.loan_id = v_loan.id and r.status = 'verified' and r.paid_on <= p_as_of;

  if reminder_no is null then
    obligation_centavos := 0;
    interest_paid_by_grace_centavos := 0;
  else
    grace_ends_on := due_date + grace_days;
    obligation_centavos := public.loan_interest_obligation(v_loan.id, due_date);
    select coalesce(sum(a.interest_paid_centavos), 0)::bigint
      into interest_paid_by_grace_centavos
      from public.repayment_allocations a
      join public.loan_repayments r on r.id = a.repayment_id
     where r.loan_id = v_loan.id and r.status = 'verified' and r.paid_on <= grace_ends_on;
    -- Only payments dated ≤ p_as_of count "to date"; a grace end after p_as_of is impossible.
    v_reminder_overdue := interest_paid_to_date_centavos < obligation_centavos;
  end if;
  interest_shortfall_centavos := greatest(0, obligation_centavos - interest_paid_to_date_centavos);

  balance_centavos := v_loan.principal_centavos - principal_paid_to_date_centavos
    + public.loan_interest_obligation(v_loan.id, p_as_of) - interest_paid_to_date_centavos;

  maturity_flag := maturity_rule_enabled and p_as_of > v_loan.due_date + grace_days
                   and balance_centavos > 0;

  if maturity_flag then
    result := 'overdue';
    reason := 'maturity';
  elsif v_reminder_overdue then
    result := 'overdue';
    reason := 'missed_reminder';
  elsif reminder_no is null then
    result := 'not_due';
  else
    result := 'current';
  end if;
end;
$$;

comment on function public.loan_overdue_assess(uuid, date) is
  'Internal, read-only. The D19 overdue assessment of a released loan as of p_as_of (see the '
  'S25 migration header).';

-- ---------------------------------------------------------------------------
-- Apply (lock, assess, status, log)
-- ---------------------------------------------------------------------------
create function public.loan_overdue_apply(
  p_loan_id uuid,
  p_as_of date,
  p_base_status public.loan_status,
  p_source text,
  p_actor uuid,
  out result text,
  out previous_status public.loan_status,
  out new_status public.loan_status,
  out logged boolean
)
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
  v_a record;
  v_last public.loan_overdue_evaluations%rowtype;
begin
  if p_loan_id is null or p_as_of is null or p_source is null then
    raise exception 'loan_overdue_apply: arguments are required' using errcode = '22004';
  end if;
  select l.* into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found then
    raise exception 'loan not found' using errcode = '22023';
  end if;
  previous_status := v_loan.status;
  new_status := v_loan.status;
  logged := false;
  if v_loan.status not in ('active', 'partially_paid', 'overdue')
     or not exists (select 1 from public.loan_state s where s.loan_id = v_loan.id) then
    result := 'skipped';
    return;
  end if;

  select * into v_a from public.loan_overdue_assess(v_loan.id, p_as_of);
  result := v_a.result;
  if v_a.result = 'overdue' then
    new_status := 'overdue';
  elsif v_loan.status = 'overdue' then
    new_status := case when v_a.principal_paid_to_date_centavos > 0
                       then 'partially_paid'::public.loan_status
                       else 'active'::public.loan_status end;
  else
    new_status := coalesce(p_base_status, v_loan.status);
  end if;

  perform set_config('app.loan_overdue_eval', v_loan.id::text, true);
  if new_status <> v_loan.status then
    update public.loans set status = new_status where id = v_loan.id;
  end if;

  select e.* into v_last
    from public.loan_overdue_evaluations e
   where e.loan_id = v_loan.id
   order by e.id desc
   limit 1;
  if v_last.id is null
     or new_status <> previous_status
     or v_last.result is distinct from v_a.result
     or v_last.reason is distinct from v_a.reason
     or v_last.reminder_no is distinct from v_a.reminder_no
     or v_last.obligation_centavos is distinct from v_a.obligation_centavos
     or v_last.interest_paid_by_grace_centavos is distinct from v_a.interest_paid_by_grace_centavos
     or v_last.interest_paid_to_date_centavos is distinct from v_a.interest_paid_to_date_centavos
     or v_last.maturity_flag is distinct from v_a.maturity_flag
     or v_last.new_status is distinct from new_status then
    insert into public.loan_overdue_evaluations (
      loan_id, member_id, evaluated_on, source, actor_id, grace_days, reminder_no, due_date,
      grace_ends_on, obligation_centavos, interest_paid_by_grace_centavos,
      interest_paid_to_date_centavos, interest_shortfall_centavos, maturity_rule_enabled,
      maturity_flag, balance_centavos, result, reason, previous_status, new_status
    ) values (
      v_loan.id, v_loan.member_id, p_as_of, p_source, p_actor, v_a.grace_days, v_a.reminder_no,
      v_a.due_date, v_a.grace_ends_on, v_a.obligation_centavos,
      v_a.interest_paid_by_grace_centavos, v_a.interest_paid_to_date_centavos,
      v_a.interest_shortfall_centavos, v_a.maturity_rule_enabled, v_a.maturity_flag,
      v_a.balance_centavos, v_a.result, v_a.reason, previous_status, new_status
    );
    logged := true;
  end if;
  perform set_config('app.loan_overdue_eval', '', true);
end;
$$;

comment on function public.loan_overdue_apply(uuid, date, public.loan_status, text, uuid) is
  'Internal. Locks the loan, assesses D19 as of p_as_of, moves active/partially_paid ↔ overdue '
  '(or to p_base_status when not overdue and not currently overdue), and logs the evaluation '
  'when it changed. fully_paid and unreleased loans are skipped (result ''skipped'').';

-- ---------------------------------------------------------------------------
-- evaluate_loan_overdue (internal) / run_overdue_evaluation (admin RPC + scheduler)
-- ---------------------------------------------------------------------------
create function public.evaluate_loan_overdue(
  p_loan_id uuid,
  p_today date default ((now() at time zone 'Asia/Manila')::date),
  out result text,
  out previous_status public.loan_status,
  out new_status public.loan_status,
  out logged boolean
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  select a.result, a.previous_status, a.new_status, a.logged
    into result, previous_status, new_status, logged
    from public.loan_overdue_apply(p_loan_id,
           coalesce(p_today, (now() at time zone 'Asia/Manila')::date), null, 'system',
           auth.uid()) a;
end;
$$;

comment on function public.evaluate_loan_overdue(uuid, date) is
  'Internal (no API role). Re-evaluates one loan''s D19 overdue status as of p_today (default '
  'today, Asia/Manila). Idempotent.';

create function public.run_overdue_evaluation(p_today date default null)
returns table (
  as_of date,
  evaluated integer,
  overdue integer,
  newly_overdue integer,
  cured integer,
  rows_written integer
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_uid uuid := auth.uid();
  v_claims text := nullif(current_setting('request.jwt.claims', true), '');
  v_source text;
  v_loan record;
  v_r record;
begin
  if v_uid is not null then
    if not public.is_admin() then
      raise exception 'only administrators can run the overdue check' using errcode = '42501';
    end if;
    if p_today is not null and p_today <> v_today then
      raise exception 'administrators run the overdue check for today (%) only', v_today
        using errcode = '22023';
    end if;
    v_source := 'manual';
  elsif v_claims is not null and v_claims::jsonb ->> 'role' is not null then
    -- An API request without a signed-in user (anon key, service role, sub-less JWT).
    raise exception 'only administrators can run the overdue check' using errcode = '42501';
  else
    v_source := 'scheduled';
  end if;

  as_of := coalesce(p_today, v_today);
  evaluated := 0;
  overdue := 0;
  newly_overdue := 0;
  cured := 0;
  rows_written := 0;
  for v_loan in
    select l.id from public.loans l
     where l.status in ('active', 'partially_paid', 'overdue')
       and exists (select 1 from public.loan_state s where s.loan_id = l.id)
     order by l.loan_code
  loop
    select * into v_r from public.loan_overdue_apply(v_loan.id, as_of, null, v_source, v_uid);
    continue when v_r.result = 'skipped';
    evaluated := evaluated + 1;
    overdue := overdue + (v_r.new_status = 'overdue')::integer;
    newly_overdue := newly_overdue
      + (v_r.new_status = 'overdue' and v_r.previous_status <> 'overdue')::integer;
    cured := cured + (v_r.previous_status = 'overdue' and v_r.new_status <> 'overdue')::integer;
    rows_written := rows_written + v_r.logged::integer;
  end loop;
  return next;
end;
$$;

comment on function public.run_overdue_evaluation(date) is
  'Evaluates every open released loan (D19) and returns counts. Admins (RPC) may run it for today '
  'only; the daily pg_cron job / internal callers without a JWT may pass any date. Idempotent.';

-- ---------------------------------------------------------------------------
-- Hook: the S23 posting re-evaluates the loan in the same transaction
-- ---------------------------------------------------------------------------
create or replace function public.loan_post_repayment(
  p_actor uuid,
  p_loan_id uuid,
  p_amount_centavos bigint,
  p_paid_on date,
  p_payment_method public.payment_method,
  p_account_id uuid,
  p_reference_no text,
  p_remarks text,
  p_submission_id uuid,
  p_today date
)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_reference text := public.loan_review_clean_remarks(p_reference_no);
  v_remarks text := public.loan_review_clean_remarks(p_remarks);
  v_loan public.loans%rowtype;
  v_state public.loan_state%rowtype;
  v_member_code text;
  v_c record;
  v_repayment_id uuid := gen_random_uuid();
  v_txn_id uuid;
  v_seq integer;
begin
  if p_actor is null or not exists (
    select 1 from public.profiles p where p.id = p_actor and p.role = 'admin'
  ) then
    raise exception 'only administrators can record loan repayments' using errcode = '42501';
  end if;
  if p_loan_id is null or p_amount_centavos is null or p_paid_on is null
     or p_payment_method is null or p_account_id is null or p_today is null then
    raise exception 'loan, amount, payment date, payment method and fund location are required'
      using errcode = '22004';
  end if;

  select l.* into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found then
    raise exception 'loan not found' using errcode = '22023';
  end if;
  if v_loan.status not in ('active', 'partially_paid', 'overdue') then
    raise exception 'loan % is %: repayments are accepted only for active, partially paid or '
      'overdue loans', v_loan.loan_code, v_loan.status using errcode = '22023';
  end if;
  select s.* into v_state from public.loan_state s where s.loan_id = v_loan.id for update;
  if not found then
    raise exception 'loan % has no interest state', v_loan.loan_code using errcode = '22023';
  end if;

  if p_amount_centavos <= 0 then
    raise exception 'the amount must be greater than zero' using errcode = '22023';
  end if;
  if p_amount_centavos > 100000000000000 then
    raise exception 'amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;
  if p_paid_on > p_today then
    raise exception 'the payment date cannot be in the future' using errcode = '22023';
  end if;
  if p_paid_on < v_state.accrued_from then
    raise exception 'the payment date % is before the last posting date % (back-dating before '
      'the last posting is not allowed)', p_paid_on, v_state.accrued_from using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.financial_accounts a where a.id = p_account_id and a.is_active
  ) then
    raise exception 'choose an active fund location' using errcode = '22023';
  end if;
  if char_length(v_reference) > 100 then
    raise exception 'the reference number must be at most 100 characters' using errcode = '22023';
  end if;
  if char_length(v_remarks) > 300 then
    raise exception 'the remarks must be at most 300 characters' using errcode = '22023';
  end if;

  select * into v_c
    from public.loans_compute_payment(
      v_state.principal_outstanding_centavos, v_state.unpaid_interest_centavos,
      v_state.interest_carry_num, v_state.interest_carry_den, v_state.accrued_from,
      p_paid_on, p_amount_centavos, v_loan.monthly_rate_percent, v_loan.day_count_convention);

  select m.member_code into v_member_code from public.members m where m.id = v_loan.member_id;
  select coalesce(max(r.posting_seq), 0) + 1 into v_seq
    from public.loan_repayments r where r.loan_id = v_loan.id;

  perform set_config('app.loan_posting', v_loan.id::text, true);

  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, member_id, approval_status, approved_by, approved_at,
    source_table, source_id
  ) values (
    p_paid_on, 'loan_repayment', 'in', p_amount_centavos, p_account_id, v_reference,
    left('Loan repayment ' || v_loan.loan_code || ' from ' || v_member_code
         || coalesce(': ' || v_remarks, ''), 500),
    'none', p_actor, v_loan.member_id, 'approved', p_actor, now(),
    'public.loan_repayments', v_repayment_id
  )
  returning id into v_txn_id;

  insert into public.loan_repayments (
    id, loan_id, member_id, paid_on, amount_centavos, payment_method, account_id, reference_no,
    status, verified_by, verified_at, remarks, ledger_transaction_id, submission_id,
    posting_seq, recorded_by
  ) values (
    v_repayment_id, v_loan.id, v_loan.member_id, p_paid_on, p_amount_centavos,
    p_payment_method, p_account_id, v_reference, 'verified', p_actor, now(), v_remarks,
    v_txn_id, p_submission_id, v_seq, p_actor
  );

  insert into public.repayment_allocations (
    repayment_id, loan_id, interest_posted_centavos, interest_paid_centavos,
    principal_paid_centavos, unpaid_interest_after, principal_after, carry_num, carry_den,
    accrued_from, accrued_to, days
  ) values (
    v_repayment_id, v_loan.id, v_c.interest_posted, v_c.interest_paid, v_c.principal_paid,
    v_c.unpaid_interest_after, v_c.principal_after, v_c.carry_num, v_c.carry_den,
    v_state.accrued_from, p_paid_on, v_c.days
  );

  update public.loan_state
     set principal_outstanding_centavos = v_c.principal_after,
         unpaid_interest_centavos = v_c.unpaid_interest_after,
         interest_carry_num = v_c.carry_num,
         interest_carry_den = v_c.carry_den,
         accrued_from = p_paid_on
   where loan_id = v_loan.id;

  -- 5. Status (S25): fully paid, else re-evaluate D19 overdue in this transaction. Not overdue
  --    → active becomes partially_paid (S23 behaviour); overdue and cured → partially_paid /
  --    active. As of p_today when currently overdue, else as of the payment date (header).
  if v_c.principal_after = 0 and v_c.unpaid_interest_after = 0 then
    update public.loans set status = 'fully_paid' where id = v_loan.id;
  else
    perform public.loan_overdue_apply(
      v_loan.id,
      case when v_loan.status = 'overdue' then p_today else p_paid_on end,
      case when v_loan.status = 'active' then 'partially_paid'::public.loan_status
           else v_loan.status end,
      'repayment', p_actor);
  end if;

  perform set_config('app.loan_posting', '', true);
  return v_repayment_id;
end;
$$;

comment on function public.loan_post_repayment(uuid, uuid, bigint, date, public.payment_method,
  uuid, text, text, uuid, date) is
  'Internal (no API role). The one-transaction repayment posting: ledger receipt + repayment + '
  'interest-first allocation + loan_state + status (fully_paid, else the D19 overdue '
  're-evaluation, S25). p_today bounds the payment date (the entry points pass today in '
  'Asia/Manila).';

-- ---------------------------------------------------------------------------
-- loan_details: + overdue_* (appended; latest evaluation of an overdue loan)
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
    as next_reminder_date,
  ev.reason as overdue_reason,
  ev.reminder_no as overdue_reminder_no,
  ev.due_date as overdue_reminder_due_date,
  ev.grace_ends_on as overdue_grace_ends_on,
  ev.interest_shortfall_centavos as overdue_interest_shortfall_centavos,
  ev.balance_centavos as overdue_balance_centavos,
  ev.evaluated_on as overdue_evaluated_on
from public.loans l
join public.loan_applications a on a.id = l.application_id
join public.members m on m.id = l.member_id
left join lateral (
  select e.reason, e.reminder_no, e.due_date, e.grace_ends_on, e.interest_shortfall_centavos,
         e.balance_centavos, e.evaluated_on
    from public.loan_overdue_evaluations e
   where e.loan_id = l.id and l.status = 'overdue'
   order by e.id desc
   limit 1
) ev on true;

comment on view public.loan_details is
  'Loan + application + borrower (spec M4 fields). interest_method is always daily_outstanding '
  '(D2 revised); self_approved / self_released = D18 flags; next_reminder_date = first reminder '
  'on or after today (Asia/Manila), reminders only; overdue_* = the latest D19 evaluation of an '
  'Overdue loan (S25; null otherwise). security_invoker.';

revoke all on table public.loan_details from public, anon, authenticated, service_role;
grant select on table public.loan_details to authenticated;

-- ---------------------------------------------------------------------------
-- RLS & privileges
-- ---------------------------------------------------------------------------
alter table public.loan_overdue_evaluations enable row level security;

create policy loan_overdue_evaluations_admin_select on public.loan_overdue_evaluations
  for select to authenticated
  using ((select public.is_admin()));

create policy loan_overdue_evaluations_select_own on public.loan_overdue_evaluations
  for select to authenticated
  using (member_id = (select public.current_member_id()));

revoke all on table public.loan_overdue_evaluations from public, anon, authenticated, service_role;
grant select on table public.loan_overdue_evaluations to authenticated;

revoke execute on function public.run_overdue_evaluation(date) from public, anon, service_role;
grant execute on function public.run_overdue_evaluation(date) to authenticated;

revoke execute on function public.loan_interest_obligation(uuid, date)
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_overdue_assess(uuid, date)
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_overdue_apply(uuid, date, public.loan_status, text, uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.evaluate_loan_overdue(uuid, date)
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_overdue_evaluations_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.loans_overdue_status_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_post_repayment(uuid, uuid, bigint, date,
  public.payment_method, uuid, text, text, uuid, date)
  from public, anon, authenticated, service_role;

select audit.attach('public.loan_overdue_evaluations');

-- ---------------------------------------------------------------------------
-- Daily job: 16:05 UTC = 00:05 Asia/Manila (pg_cron runs in GMT). Guarded: if pg_cron is not
-- available, the migration still succeeds and the job must be run manually (docs/overdue.md).
-- ---------------------------------------------------------------------------
do $cron$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron with schema pg_catalog;
      perform cron.schedule('overdue-daily', '5 16 * * *',
                            'select public.run_overdue_evaluation()');
    exception when others then
      raise notice 'pg_cron could not be set up (%); run public.run_overdue_evaluation() daily',
        sqlerrm;
    end;
  else
    raise notice 'pg_cron is not available; run public.run_overdue_evaluation() daily';
  end if;
end;
$cron$;
