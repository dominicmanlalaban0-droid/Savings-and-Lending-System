-- S27 · Receipts, disbursements, deposits, withdrawals (spec §4 M6, D1, D6, D12).
--
--   * financial_transactions_type_category_rules — AFTER INSERT row trigger (every role, incl. the
--     table owner; not deferrable, so the offending INSERT statement fails) tying category and
--     direction to txn_type for the four general types (D6; closes the S13 advisory "category
--     not constrained by txn_type"). It runs after the S13 CHECK constraints and the earlier
--     BEFORE guards, so those keep reporting their own errors first:
--         receipt      → direction in,  category fee | penalty | other_income
--                        (loan_interest is NOT allowed: interest income comes only from loan
--                        repayment allocations, S23 note)
--         disbursement → direction out, category operating | bank_charge | other_expense
--         deposit      → direction in,  category none   (capital in, non-income inflow)
--         withdrawal   → direction out, category none   (owner drawings, non-expense outflow)
--     contribution, loan_release, loan_repayment, transfer, reversal and adjustment keep their
--     existing rules (S13 checks + their own guards). Only NEW rows are checked (an INSERT
--     trigger, not a re-validated CHECK), so any row inserted before this migration is
--     grandfathered; rows are immutable anyway (S13).
--   * record_general_transaction() — admin RPC: records one of the four types, pending or
--     approved at entry (direction derived from the type; date not in the future, Manila).
--     Approve / reject / reverse reuse the S13 functions approve_transaction(),
--     reject_transaction() (reason required) and reverse_transaction() (reason required, once,
--     approved originals only). D12 (financial_transactions_overdraft_guard, S14) refuses any
--     row that BECOMES an approved outflow beyond the fund balance: approved-at-entry
--     disbursements/withdrawals, approval of a pending outflow, and the reversal of an inflow
--     (receipt/deposit).
--   * general_transactions — view (security_invoker, admin-only) of the four types and their
--     reversal rows, with fund location name, category, status and recorded/approved by (ids, plus
--     the member name of the admin's D18 linked member record when there is one).
--   * income_expense_summary(p_from, p_to) — admin RPC: per D6 category, Σ approved receipts
--     (income) and Σ approved disbursements (expense) with txn_date in [p_from, p_to], minus the
--     reversal rows of such receipts/disbursements whose own txn_date is in the range (a reversal
--     is a ledger entry dated the day it is posted, so it nets in that period). Transfers,
--     deposits, withdrawals, contributions and loan movements are excluded by type. Exact numeric.
--   * run_overdue_evaluation() hardening (S25 audit): the scheduler path (no JWT user) now also
--     requires the session to be the scheduler role: session_user = postgres AND no SET ROLE to
--     another role (the `role` GUC is unchanged by SECURITY DEFINER, so it still names the
--     caller's role). Role authenticated/anon/service_role with empty JWT claims is rejected.
--
-- No new tables (financial_transactions is already RLS-protected and audited, S13).

-- ---------------------------------------------------------------------------
-- Category ↔ type rules (D6)
-- ---------------------------------------------------------------------------
create function public.financial_transactions_type_category_rules()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  case new.txn_type
    when 'receipt' then
      if new.direction <> 'in'
         or new.category not in ('fee', 'penalty', 'other_income') then
        raise exception 'a receipt is money in with an income category (fee, penalty, '
          'other_income); loan interest is recorded only through loan repayments'
          using errcode = '23514';
      end if;
    when 'disbursement' then
      if new.direction <> 'out'
         or new.category not in ('operating', 'bank_charge', 'other_expense') then
        raise exception 'a disbursement is money out with an expense category (operating, '
          'bank_charge, other_expense)' using errcode = '23514';
      end if;
    when 'deposit' then
      if new.direction <> 'in' or new.category <> 'none' then
        raise exception 'a deposit is money in with category none (not income)'
          using errcode = '23514';
      end if;
    when 'withdrawal' then
      if new.direction <> 'out' or new.category <> 'none' then
        raise exception 'a withdrawal is money out with category none (not an expense)'
          using errcode = '23514';
      end if;
    else
      null; -- other types keep their existing rules
  end case;
  return null;
end;
$$;

create trigger financial_transactions_type_category_rules
  after insert on public.financial_transactions
  for each row execute function public.financial_transactions_type_category_rules();

revoke execute on function public.financial_transactions_type_category_rules()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- record_general_transaction (admin RPC)
-- ---------------------------------------------------------------------------
create function public.record_general_transaction(
  p_txn_type public.txn_type,
  p_category public.txn_category,
  p_amount_centavos bigint,
  p_account_id uuid,
  p_txn_date date,
  p_description text,
  p_reference_no text default null,
  p_approve boolean default false
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
begin
  if not public.is_admin() then
    raise exception 'only administrators can record financial transactions'
      using errcode = '42501';
  end if;
  if p_txn_type is null
     or p_txn_type not in ('receipt', 'disbursement', 'deposit', 'withdrawal') then
    raise exception 'type must be receipt, disbursement, deposit or withdrawal'
      using errcode = '22023';
  end if;
  if p_txn_date is null then
    raise exception 'transaction date is required' using errcode = '22004';
  end if;
  if p_txn_date > v_today then
    raise exception 'transaction date % is in the future (today is %)', p_txn_date, v_today
      using errcode = '22023';
  end if;

  -- Amount, account, description and D6/D12 checks: record_transaction + the ledger triggers.
  return public.record_transaction(
    p_txn_date,
    p_txn_type,
    case when p_txn_type in ('receipt', 'deposit') then 'in'::public.txn_direction
         else 'out'::public.txn_direction end,
    p_amount_centavos,
    p_account_id,
    p_description,
    p_reference_no,
    coalesce(p_category, 'none'),
    null,
    coalesce(p_approve, false)
  );
end;
$$;

comment on function public.record_general_transaction(public.txn_type, public.txn_category,
  bigint, uuid, date, text, text, boolean) is
  'Admins only. Records a receipt / disbursement / deposit / withdrawal (direction derived from '
  'the type; D6 category rules and D12 enforced by ledger triggers), pending or approved at '
  'entry. Approve/reject/reverse with approve_/reject_/reverse_transaction().';

revoke execute on function public.record_general_transaction(public.txn_type,
  public.txn_category, bigint, uuid, date, text, text, boolean) from public, anon, service_role;
grant execute on function public.record_general_transaction(public.txn_type,
  public.txn_category, bigint, uuid, date, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- general_transactions view (admin-only)
-- ---------------------------------------------------------------------------
create view public.general_transactions
with (security_invoker = true)
as
select
  t.id,
  t.txn_code,
  t.txn_date,
  t.txn_type,
  coalesce(o.txn_type, t.txn_type) as base_type,
  t.direction,
  t.amount_centavos,
  t.account_id,
  a.name as account_name,
  t.category,
  t.reference_no,
  t.description,
  t.approval_status,
  t.recorded_by,
  rm.full_name as recorded_by_name,
  t.recorded_at,
  t.approved_by,
  am.full_name as approved_by_name,
  t.approved_at,
  t.rejected_by,
  t.rejected_at,
  t.rejection_reason,
  t.reverses_transaction_id,
  o.txn_code as reverses_txn_code,
  r.id as reversed_by_transaction_id,
  r.txn_code as reversed_by_txn_code
from public.financial_transactions t
join public.financial_accounts a on a.id = t.account_id
left join public.financial_transactions o on o.id = t.reverses_transaction_id
left join public.financial_transactions r on r.reverses_transaction_id = t.id
left join public.profiles rp on rp.id = t.recorded_by
left join public.members rm on rm.id = coalesce(rp.linked_member_id, rp.member_id)
left join public.profiles ap on ap.id = t.approved_by
left join public.members am on am.id = coalesce(ap.linked_member_id, ap.member_id)
where (select public.is_admin())
  and coalesce(o.txn_type, t.txn_type) in ('receipt', 'disbursement', 'deposit', 'withdrawal');

comment on view public.general_transactions is
  'Admin-only list of receipts, disbursements, deposits and withdrawals (and their reversal rows; '
  'base_type = the original''s type) with fund location, category, status and recorded/approved '
  'by. security_invoker + is_admin(): members and anon see nothing.';

revoke all on table public.general_transactions from public, anon, authenticated, service_role;
grant select on table public.general_transactions to authenticated;

-- ---------------------------------------------------------------------------
-- income_expense_summary (admin RPC)
-- ---------------------------------------------------------------------------
create function public.income_expense_summary(p_from date, p_to date)
returns table (
  kind text,
  category public.txn_category,
  approved_centavos numeric,
  reversed_centavos numeric,
  net_centavos numeric,
  approved_count integer,
  reversed_count integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can view the income and expense summary'
      using errcode = '42501';
  end if;
  if p_from is null or p_to is null then
    raise exception 'from and to dates are required' using errcode = '22004';
  end if;
  if p_from > p_to then
    raise exception 'from date % is after to date %', p_from, p_to using errcode = '22023';
  end if;

  return query
  with cats(kind, category, ord, base_type) as (
    values
      ('income', 'fee'::public.txn_category, 1, 'receipt'::public.txn_type),
      ('income', 'penalty', 2, 'receipt'),
      ('income', 'other_income', 3, 'receipt'),
      ('expense', 'operating', 4, 'disbursement'),
      ('expense', 'bank_charge', 5, 'disbursement'),
      ('expense', 'other_expense', 6, 'disbursement')
  ),
  approved as (
    select t.txn_type, t.category,
           sum(t.amount_centavos::numeric) as amt, count(*)::integer as n
      from public.financial_transactions t
     where t.txn_type in ('receipt', 'disbursement')
       and t.approval_status = 'approved'
       and t.txn_date between p_from and p_to
     group by t.txn_type, t.category
  ),
  reversed as (
    select o.txn_type, r.category,
           sum(r.amount_centavos::numeric) as amt, count(*)::integer as n
      from public.financial_transactions r
      join public.financial_transactions o on o.id = r.reverses_transaction_id
     where r.txn_type = 'reversal'
       and r.approval_status = 'approved'
       and o.txn_type in ('receipt', 'disbursement')
       and r.txn_date between p_from and p_to
     group by o.txn_type, r.category
  )
  select c.kind,
         c.category,
         coalesce(ap.amt, 0),
         coalesce(rv.amt, 0),
         coalesce(ap.amt, 0) - coalesce(rv.amt, 0),
         coalesce(ap.n, 0),
         coalesce(rv.n, 0)
    from cats c
    left join approved ap on ap.txn_type = c.base_type and ap.category = c.category
    left join reversed rv on rv.txn_type = c.base_type and rv.category = c.category
   order by c.ord;
end;
$$;

comment on function public.income_expense_summary(date, date) is
  'Admins only. Per D6 category: Σ approved receipts (income) / disbursements (expense) dated in '
  '[p_from, p_to] minus their reversal rows dated in the range (net). Pending/rejected rows count '
  'zero; transfers and every other type are excluded. Exact numeric centavos (read as text).';

revoke execute on function public.income_expense_summary(date, date)
  from public, anon, service_role;
grant execute on function public.income_expense_summary(date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- run_overdue_evaluation hardening (S25 audit item)
-- ---------------------------------------------------------------------------
create or replace function public.run_overdue_evaluation(p_today date default null)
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
  -- The `role` GUC reflects SET ROLE by the caller and is not changed by SECURITY DEFINER
  -- (current_user is always the owner inside this function, so it cannot identify the caller).
  v_caller_role text := coalesce(nullif(current_setting('role', true), 'none'), session_user);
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
  elsif session_user::text <> 'postgres' or v_caller_role <> 'postgres' then
    -- No JWT user and no claims: only the scheduler role (pg_cron / internal, as postgres) may
    -- run the check for an arbitrary date. Any other session (e.g. role authenticated with empty
    -- claims) is refused.
    raise exception 'only administrators or the scheduler can run the overdue check'
      using errcode = '42501';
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
  'only; the scheduler (session and role postgres, no JWT: the daily pg_cron job) may pass any '
  'date. Every other caller is refused. Idempotent.';
