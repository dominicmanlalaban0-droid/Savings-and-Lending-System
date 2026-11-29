-- S33a · Transaction date policy enforcement (D26).
--
-- Owner decision D26: actual money transactions carry the actual date the money moved and are
-- NEVER dated in the future (calendar date in Asia/Manila). Future plans / requests stay pending
-- and never touch official balances until actually posted with a valid date.
--
-- What this migration adds (no earlier migration is edited; functions are replaced with
-- create or replace, keeping their signatures and grants):
--
--   * public.manila_today() — today in Asia/Manila, with a TEST-ONLY override
--     (app.manila_today_override) honoured only for sessions opened as postgres; see below.
--   * public.is_future_manila(p_date, p_at default null) — p_date is after manila_today() (or
--     after the Manila date of p_at). Manila is UTC+8 with no DST, so the day flips at
--     16:00 UTC (15:59:59 UTC is still "yesterday" in Manila). The single definition every
--     guard below uses.
--
--   * Central ledger guard financial_transactions_a_date_policy (BEFORE INSERT OR UPDATE on
--     financial_transactions; named "a_…" so it fires before every other ledger trigger and the
--     caller sees the date error, not a derived one). A row inserted as APPROVED, or moving
--     pending → approved (approve_transaction, approve_fund_transfer), must have
--     txn_date ≤ Manila today, otherwise "future-dated actual transactions are not allowed".
--     Pending rows (record_transaction(..., p_approve => false)) may carry a future date: every
--     balance (account_balances, member_savings_centavos, loan / dashboard / profit functions)
--     reads approval_status = 'approved' rows only, so a pending row never counts; it can only
--     count after approval, which this guard refuses until its date has arrived. Reversals are
--     always dated Manila today by reverse_transaction / reverse_contribution_internal /
--     reverse_fund_transfer, so they pass and can never be future-dated.
--
--   * Business-table guards (defence in depth, same rule, same message):
--       contributions        verified rows: txn_date (receipt date / actual withdrawal release
--                            date) ≤ today
--       loan_repayments      paid_on ≤ today (S23 functions already check; this makes it a table
--                            invariant)
--       loans                loan_date (actual release date) ≤ today (S22 release_loan already
--                            checks)
--       fund_transfers       approved transfers: transfer_date ≤ today (S20 already refuses any
--                            future transfer, pending or approved)
--     General receipts / disbursements / deposits / withdrawals: record_general_transaction
--     already refuses future dates (S19) and the central guard covers record_transaction.
--     Profit-share credits are not ledger cash movements; their posted_on is forced to Manila
--     today by S33's insert trigger (unchanged).
--
--   * Entry points with an explicit, early check (clear message before any balance logic):
--       record_contribution          (contribution and withdrawal)
--       adjust_contribution          (the replacement's date; checked before the reversal)
--       verify_payment_submission    the posted date (p_txn_date, default the submission's
--                                    paid_on) must be ≤ today. Member submissions keep the
--                                    existing paid_on ≤ current_date + 1 allowance (S15); such a
--                                    pending submission simply cannot be verified until its date
--                                    has arrived in Manila (or the admin enters the actual date).
--
--   * Existing data: the migration fails loudly if any approved / verified future-dated row
--     already exists (none are expected: seed.sql records no transactions dated after today).
-- ---------------------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Helper
-- ---------------------------------------------------------------------------
-- Manila "today" with a TEST-ONLY override. The override (GUC app.manila_today_override) is
-- honoured only when the database session itself was opened by the postgres role (pgTAP /
-- psql / migrations). PostgREST connects as `authenticator` and only SET ROLEs to anon /
-- authenticated; session_user stays `authenticator` (SECURITY DEFINER and SET ROLE never change
-- session_user), so API traffic always gets the real clock. The API also has no way to call
-- set_config (pg_catalog is not an exposed schema).
create function public.manila_today_for(p_session_user name)
returns date
language plpgsql
stable
set search_path = ''
as $$
declare
  v_override text := nullif(btrim(current_setting('app.manila_today_override', true)), '');
begin
  if v_override is not null and p_session_user = 'postgres' then
    return v_override::date;
  end if;
  return (now() at time zone 'Asia/Manila')::date;
end;
$$;

comment on function public.manila_today_for(name) is
  'INTERNAL (not executable by API roles). Manila today; app.manila_today_override is honoured '
  'only when p_session_user = postgres. Called by manila_today() with session_user.';

revoke execute on function public.manila_today_for(name)
  from public, anon, authenticated, service_role;

create function public.manila_today()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select public.manila_today_for(session_user);
$$;

comment on function public.manila_today() is
  'D26: today in Asia/Manila. Test-only override app.manila_today_override applies solely to '
  'sessions opened as postgres (never PostgREST, whose session_user is authenticator).';

-- Executable by every role: the guards below run as the invoking role.
grant execute on function public.manila_today() to anon, authenticated, service_role;

-- p_at null (default) → compare with manila_today(); otherwise with the Manila date of p_at.
create function public.is_future_manila(p_date date, p_at timestamptz default null)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_date > case when p_at is null then public.manila_today()
                       else (p_at at time zone 'Asia/Manila')::date end;
$$;

comment on function public.is_future_manila(date, timestamptz) is
  'D26: true when p_date is after today in Asia/Manila (manila_today()), or after the Manila '
  'calendar date of p_at when given. The day flips at 16:00 UTC. Used by every D26 guard.';

grant execute on function public.is_future_manila(date, timestamptz)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Existing data must already satisfy the policy (fail loudly otherwise)
-- ---------------------------------------------------------------------------
do $$
declare
  v_ledger integer;
  v_contrib integer;
  v_repay integer;
  v_loans integer;
  v_transfers integer;
begin
  select count(*) into v_ledger from public.financial_transactions t
   where t.approval_status = 'approved' and public.is_future_manila(t.txn_date);
  select count(*) into v_contrib from public.contributions c
   where c.status = 'verified' and public.is_future_manila(c.txn_date);
  select count(*) into v_repay from public.loan_repayments r
   where public.is_future_manila(r.paid_on);
  select count(*) into v_loans from public.loans l
   where l.loan_date is not null and public.is_future_manila(l.loan_date);
  select count(*) into v_transfers from public.fund_transfers f
   where f.status = 'approved' and public.is_future_manila(f.transfer_date);

  if v_ledger + v_contrib + v_repay + v_loans + v_transfers > 0 then
    raise exception 'D26: future-dated actual transactions exist (ledger %, contributions %, '
      'loan repayments %, loan releases %, fund transfers %); correct them before applying '
      'the transaction date policy', v_ledger, v_contrib, v_repay, v_loans, v_transfers
      using errcode = '23514';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Central ledger guard
-- ---------------------------------------------------------------------------
create function public.financial_transactions_date_policy()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.approval_status = 'approved'
     and (tg_op = 'INSERT' or old.approval_status is distinct from 'approved')
     and public.is_future_manila(new.txn_date) then
    raise exception 'future-dated actual transactions are not allowed: transaction date % is '
      'after today (%, Asia/Manila); keep it pending until the money actually moves',
      new.txn_date, public.manila_today()
      using errcode = '22023';
  end if;
  return new;
end;
$$;

comment on function public.financial_transactions_date_policy() is
  'D26: an approved ledger row (inserted approved, or approved later) must be dated on or before '
  'today in Asia/Manila. Pending rows may carry a future date; they never count until approved.';

create trigger financial_transactions_a_date_policy
  before insert or update on public.financial_transactions
  for each row execute function public.financial_transactions_date_policy();

-- ---------------------------------------------------------------------------
-- Business-table guards
-- ---------------------------------------------------------------------------
create function public.transaction_date_policy_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_date date;
begin
  case tg_table_name
    when 'contributions' then
      v_date := case when new.status = 'verified' then new.txn_date end;
    when 'loan_repayments' then
      v_date := new.paid_on;
    when 'loans' then
      v_date := new.loan_date;
    when 'fund_transfers' then
      v_date := case when new.status = 'approved' then new.transfer_date end;
    else
      raise exception 'transaction_date_policy_guard is not defined for %', tg_table_name;
  end case;

  if v_date is not null and public.is_future_manila(v_date) then
    raise exception 'future-dated actual transactions are not allowed: % date % is after today '
      '(%, Asia/Manila)', tg_table_name, v_date, public.manila_today()
      using errcode = '22023';
  end if;
  return new;
end;
$$;

comment on function public.transaction_date_policy_guard() is
  'D26 table invariant: verified contributions/withdrawals, loan repayments, loan releases and '
  'approved fund transfers are never dated after today (Asia/Manila).';

create trigger contributions_a_date_policy
  before insert or update on public.contributions
  for each row execute function public.transaction_date_policy_guard();

create trigger loan_repayments_a_date_policy
  before insert or update on public.loan_repayments
  for each row execute function public.transaction_date_policy_guard();

create trigger loans_z_date_policy
  before insert or update of loan_date on public.loans
  for each row execute function public.transaction_date_policy_guard();

create trigger fund_transfers_a_date_policy
  before insert or update on public.fund_transfers
  for each row execute function public.transaction_date_policy_guard();

-- ---------------------------------------------------------------------------
-- Entry points: explicit early checks (same signatures, grants unchanged)
-- ---------------------------------------------------------------------------
create or replace function public.record_contribution(
  p_member_id uuid,
  p_txn_date date,
  p_amount_centavos bigint,
  p_payment_method public.payment_method,
  p_account_id uuid,
  p_reference_no text default null,
  p_remarks text default null,
  p_kind public.contribution_kind default 'contribution'
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can record contributions' using errcode = '42501';
  end if;
  if p_txn_date is not null and public.is_future_manila(p_txn_date) then
    raise exception 'future-dated actual transactions are not allowed: the % date % is after '
      'today (%, Asia/Manila)',
      case coalesce(p_kind, 'contribution') when 'withdrawal' then 'withdrawal release'
                                            else 'receipt' end,
      p_txn_date, public.manila_today()
      using errcode = '22023';
  end if;
  return public.post_verified_contribution(
    auth.uid(), p_member_id, p_txn_date, p_amount_centavos, p_payment_method, p_account_id,
    p_reference_no, p_remarks, p_kind, null
  );
end;
$$;

comment on function public.record_contribution(uuid, date, bigint, public.payment_method, uuid,
  text, text, public.contribution_kind) is
  'Admins only. Records a verified contribution (receipt date) or savings withdrawal (actual '
  'release date) with its approved ledger row. D26: the date must be on or before today '
  '(Asia/Manila).';

create or replace function public.adjust_contribution(
  p_contribution_id uuid,
  p_new_amount_centavos bigint,
  p_new_account_id uuid,
  p_new_txn_date date,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := public.payment_review_remarks(p_reason);
  v_orig public.contributions%rowtype;
  v_reversal_id uuid;
  v_reversal_code text;
begin
  if not public.is_admin() then
    raise exception 'only administrators can adjust contributions' using errcode = '42501';
  end if;
  if p_new_amount_centavos is null or p_new_account_id is null or p_new_txn_date is null then
    raise exception 'new amount, fund location and date are required' using errcode = '22004';
  end if;
  -- D26: checked before the reversal so nothing is attempted with a future replacement date.
  if public.is_future_manila(p_new_txn_date) then
    raise exception 'future-dated actual transactions are not allowed: the new date % is after '
      'today (%, Asia/Manila)', p_new_txn_date, public.manila_today()
      using errcode = '22023';
  end if;

  -- 1) Reverse the original (locks it; all reversal checks apply).
  v_reversal_id := public.reverse_contribution_internal(v_uid, p_contribution_id, p_reason);

  select * into v_orig from public.contributions c where c.id = p_contribution_id;
  select c.contribution_code into v_reversal_code
    from public.contributions c where c.id = v_reversal_id;

  -- 2) The replacement through the shared posting path (D9/D12/D13 for its kind apply).
  return public.post_verified_contribution(
    v_uid,
    v_orig.member_id,
    p_new_txn_date,
    p_new_amount_centavos,
    v_orig.payment_method,
    p_new_account_id,
    v_orig.reference_no,
    left('Adjustment of ' || v_orig.contribution_code || ' (reversed by ' || v_reversal_code
      || '): ' || v_reason, 500),
    v_orig.kind,
    'adjustment of ' || v_orig.contribution_code
  );
end;
$$;

create or replace function public.verify_payment_submission(
  p_submission_id uuid,
  p_account_id uuid,
  p_txn_date date default null,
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
  v_sub public.contribution_payment_submissions%rowtype;
  v_member public.members%rowtype;
  v_account uuid;
  v_remarks text := public.payment_review_remarks(p_remarks);
  v_contribution_id uuid;
  v_date date;
begin
  if not public.is_admin() then
    raise exception 'only administrators can verify payment confirmations' using errcode = '42501';
  end if;
  if p_submission_id is null then
    raise exception 'payment confirmation is required' using errcode = '22004';
  end if;
  if v_remarks is not null and char_length(v_remarks) > 500 then
    raise exception 'remarks must be at most 500 characters' using errcode = '22023';
  end if;

  -- The row lock serialises concurrent reviews of the same submission (see S16 header).
  select * into v_sub
    from public.contribution_payment_submissions s
   where s.id = p_submission_id
     for update;
  if not found then
    raise exception 'payment confirmation not found' using errcode = '22023';
  end if;
  if v_sub.status <> 'pending' then
    raise exception 'payment confirmation % is already %', v_sub.submission_code, v_sub.status
      using errcode = '55000';
  end if;

  -- D26: the posted date is the actual receipt date and can never be in the future. A member
  -- may submit with tomorrow's date (S15 allowance); it stays pending until that date arrives.
  v_date := coalesce(p_txn_date, v_sub.paid_on);
  if public.is_future_manila(v_date) then
    raise exception 'future-dated actual transactions are not allowed: the payment date % is '
      'after today (%, Asia/Manila); verify it on or after the date the money was received, or '
      'enter the actual receipt date', v_date, public.manila_today()
      using errcode = '22023';
  end if;

  -- D13: contributions need an active member. Lock the member row (the shared path re-checks
  -- under the same lock) so the status cannot change underneath us.
  select * into v_member
    from public.members m
   where m.id = v_sub.member_id
     for no key update;
  if v_member.status <> 'active' then
    raise exception 'member % is % and cannot receive contributions; reject this payment confirmation instead',
      v_member.member_code, v_member.status using errcode = '22023';
  end if;

  v_account := coalesce(p_account_id, v_sub.account_hint);
  if v_account is null then
    raise exception 'choose the fund location that received the payment' using errcode = '22004';
  end if;

  -- Amount, member, method and reference come from the submission, never from parameters.
  v_contribution_id := public.post_verified_contribution(
    v_uid,
    v_sub.member_id,
    v_date,
    v_sub.amount_centavos,
    v_sub.payment_method,
    v_account,
    v_sub.reference_no,
    v_remarks,
    'contribution',
    'payment confirmation ' || v_sub.submission_code
  );

  update public.contribution_payment_submissions
     set status = 'verified',
         reviewed_by = v_uid,
         reviewed_at = now(),
         review_remarks = v_remarks,
         contribution_id = v_contribution_id
   where id = v_sub.id;

  return v_contribution_id;
end;
$$;

comment on function public.verify_payment_submission(uuid, uuid, date, text) is
  'Admins only. Atomically turns a PENDING payment confirmation into a verified contribution '
  '(+ approved ledger receipt) of the submission''s member and amount, and marks it verified. '
  'Fund location defaults to the member''s hint, date to paid_on; D26: the posted date must be '
  'on or before today (Asia/Manila). Returns the contribution id.';
