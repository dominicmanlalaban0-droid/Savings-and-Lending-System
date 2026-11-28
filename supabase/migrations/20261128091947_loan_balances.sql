-- S24 · Loan balances, quotes & statements (spec §4 M4/M5, §5, §11; decisions D1, D2 revised,
-- D3, D14, D15, D17). Read-only: this migration adds no table and changes no money.
--
--   * public.loan_balances (view, security_invoker) — one row per RELEASED loan (every loan
--       with a loan_state): principal, Σ principal paid, Σ interest posted, Σ interest paid,
--       Σ amount paid (all from the verified repayments + their allocations), the outstanding
--       principal and the posted-but-unpaid interest (from loan_state, the S23 replay of the
--       allocations) and the last posting date (loan_state.accrued_from: the release date until
--       the first repayment). Nothing is hand-maintained (AGENTS money rule 5); the pgTAP test
--       18_loan_balances proves, for every loan, principal_outstanding = principal − Σ principal
--       paid, unpaid_interest_posted = Σ interest posted − Σ interest paid, total paid =
--       Σ principal paid + Σ interest paid.
--   * public.loan_statement (view, security_invoker) — one row per verified repayment with its
--       allocation, in posting order: repayment code, paid on, amount, accrual window and days,
--       interest posted, interest paid, principal paid, unpaid interest after, principal after.
--   * public.loan_quote(p_loan_id, p_as_of default today in Asia/Manila) — STABLE, SECURITY
--       DEFINER, search_path ''. What is owed on p_as_of WITHOUT changing anything: interest
--       accrued exactly since the last posting on the outstanding principal plus the stored
--       carry, rounded half-up (D15, = src/lib/loans quote(), via the same internal
--       loans_compute_payment() used for postings, with amount 0); unpaid interest total =
--       posted unpaid + newly accrued; payoff = unpaid interest total + principal outstanding.
--       Admins may quote any loan; anyone else only a loan of their own linked member (else
--       42501, the same error whether or not the loan exists). p_as_of must be on or after the
--       last posting date (22023) — interest before it is already posted. An unreleased loan has
--       nothing to quote (22023).
--
-- Paid interest is never shown as unpaid (spec M5 / §11): unpaid interest is only ever
-- loan_state.unpaid_interest_centavos (posted − paid, maintained by the S23 posting guard as the
-- replay of the allocations) plus interest accrued AFTER the last posting, which by
-- construction has not been paid yet. Interest paid comes only from the allocations.
--
-- Security: both views are security_invoker, so the RLS of loans / loan_state /
-- loan_repayments / repayment_allocations applies (a member sees only rows of their own loans,
-- admins all, anon nothing — anon has no SELECT). No API role may write through them.

-- ---------------------------------------------------------------------------
-- loan_balances
-- ---------------------------------------------------------------------------
create view public.loan_balances
with (security_invoker = true)
as
select
  l.id as loan_id,
  l.loan_code,
  l.member_id,
  l.status,
  l.loan_date,
  l.principal_centavos,
  coalesce(t.principal_paid, 0)::bigint as principal_paid_centavos,
  coalesce(t.interest_posted, 0)::bigint as interest_posted_centavos,
  coalesce(t.interest_paid, 0)::bigint as interest_paid_centavos,
  s.principal_outstanding_centavos,
  s.unpaid_interest_centavos as unpaid_interest_posted_centavos,
  s.accrued_from as last_posted_on,
  coalesce(t.total_paid, 0)::bigint as total_paid_centavos,
  coalesce(t.repayment_count, 0)::integer as repayment_count
from public.loans l
join public.loan_state s on s.loan_id = l.id
left join lateral (
  select
    sum(a.principal_paid_centavos) as principal_paid,
    sum(a.interest_posted_centavos) as interest_posted,
    sum(a.interest_paid_centavos) as interest_paid,
    sum(r.amount_centavos) as total_paid,
    count(*) as repayment_count
  from public.loan_repayments r
  join public.repayment_allocations a on a.repayment_id = r.id
  where r.loan_id = l.id
) t on true;

comment on view public.loan_balances is
  'Derived balances of every released loan (spec M4/M5): principal; principal / interest / total '
  'paid and interest posted summed from the verified repayments and their allocations; '
  'outstanding principal, posted-but-unpaid interest and last posting date from loan_state '
  '(the replay of those allocations). principal_outstanding = principal − principal_paid and '
  'unpaid_interest_posted = interest_posted − interest_paid (pgTAP 18). Interest accrued since '
  'the last posting is NOT included — use loan_quote(). security_invoker (RLS applies).';
comment on column public.loan_balances.last_posted_on is
  'Interest is posted up to (not including) this date: the latest repayment date, or the '
  'release date before the first repayment.';
comment on column public.loan_balances.unpaid_interest_posted_centavos is
  'Interest posted at repayments and not yet paid (posted − paid). Never includes paid interest.';

-- ---------------------------------------------------------------------------
-- loan_statement
-- ---------------------------------------------------------------------------
create view public.loan_statement
with (security_invoker = true)
as
select
  r.loan_id,
  l.loan_code,
  r.member_id,
  r.posting_seq,
  r.id as repayment_id,
  r.repayment_code,
  r.paid_on,
  r.amount_centavos,
  r.payment_method,
  r.reference_no,
  a.accrued_from,
  a.accrued_to,
  a.days,
  a.interest_posted_centavos,
  a.interest_paid_centavos,
  a.principal_paid_centavos,
  a.unpaid_interest_after as unpaid_interest_after_centavos,
  a.principal_after as principal_after_centavos
from public.loan_repayments r
join public.repayment_allocations a on a.repayment_id = r.id
join public.loans l on l.id = r.loan_id
order by l.loan_code, r.posting_seq;

comment on view public.loan_statement is
  'Per-loan statement (spec M5): one row per verified repayment and its interest-first '
  'allocation, in posting order (posting_seq). Pending submissions never appear. '
  'security_invoker (RLS applies).';

-- ---------------------------------------------------------------------------
-- loan_quote
-- ---------------------------------------------------------------------------
create function public.loan_quote(
  p_loan_id uuid,
  p_as_of date default ((now() at time zone 'Asia/Manila')::date)
)
returns table (
  loan_id uuid,
  as_of date,
  last_posted_on date,
  days integer,
  principal_outstanding_centavos bigint,
  unpaid_interest_posted_centavos bigint,
  interest_accrued_since_last_posting_centavos bigint,
  unpaid_interest_total_centavos bigint,
  payoff_centavos bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'Asia/Manila')::date);
  v_admin boolean := public.is_admin();
  v_loan public.loans%rowtype;
  v_state public.loan_state%rowtype;
  v_c record;
begin
  if p_loan_id is null then
    raise exception 'loan is required' using errcode = '22004';
  end if;

  select l.* into v_loan from public.loans l where l.id = p_loan_id;
  if not v_admin and (not found or v_loan.member_id is distinct from public.current_member_id()
                      or public.current_member_id() is null) then
    -- Same error whether or not the loan exists: no existence leak to non-owners.
    raise exception 'loan not found or not accessible' using errcode = '42501';
  end if;
  if v_loan.id is null then
    raise exception 'loan not found' using errcode = 'P0002';
  end if;

  select s.* into v_state from public.loan_state s where s.loan_id = v_loan.id;
  if not found then
    raise exception 'loan % is % and has no balance to quote (not released)', v_loan.loan_code,
      v_loan.status using errcode = '22023';
  end if;
  if v_as_of < v_state.accrued_from then
    raise exception 'the quote date % is before the last posting date % (interest up to that '
      'date is already posted)', v_as_of, v_state.accrued_from using errcode = '22023';
  end if;

  -- Amount 0 = a posting without payment, computed purely (nothing is written).
  select c.* into v_c
    from public.loans_compute_payment(v_state.principal_outstanding_centavos,
                                      v_state.unpaid_interest_centavos,
                                      v_state.interest_carry_num, v_state.interest_carry_den,
                                      v_state.accrued_from, v_as_of, 0,
                                      v_loan.monthly_rate_percent,
                                      v_loan.day_count_convention) c;

  loan_id := v_loan.id;
  as_of := v_as_of;
  last_posted_on := v_state.accrued_from;
  days := v_c.days;
  principal_outstanding_centavos := v_state.principal_outstanding_centavos;
  unpaid_interest_posted_centavos := v_state.unpaid_interest_centavos;
  interest_accrued_since_last_posting_centavos := v_c.interest_posted;
  unpaid_interest_total_centavos := v_c.unpaid_interest_after;
  payoff_centavos := v_c.unpaid_interest_after + v_state.principal_outstanding_centavos;
  return next;
end;
$$;

comment on function public.loan_quote(uuid, date) is
  'Read-only quote of a released loan on p_as_of (default today, Asia/Manila; must be >= the '
  'last posting date): interest accrued since the last posting (exact + stored carry, rounded '
  'half-up, D15; = src/lib/loans quote()), unpaid interest total (posted unpaid + newly '
  'accrued), principal outstanding and payoff. Admins: any loan; members: own loans only '
  '(42501). Changes nothing.';

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on table public.loan_balances, public.loan_statement
  from public, anon, authenticated, service_role;
grant select on table public.loan_balances, public.loan_statement to authenticated;

revoke execute on function public.loan_quote(uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function public.loan_quote(uuid, date) to authenticated;
