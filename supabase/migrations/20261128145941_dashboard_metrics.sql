-- S30 · Admin dashboard KPIs & charts on real data (spec §4 M1; D1, D6, D9, D15).
--
-- Two admin-only, read-only RPCs. Every figure is derived from verified / approved rows only
-- (AGENTS.md money rules 2 and 5); nothing is cached. Money is returned as TEXT holding an
-- exact integer centavo amount (Σ over bigint cast to numeric, never float), so PostgREST /
-- JSON never turns a large amount into a lossy JS number.
--
-- Metric definitions (documented choices where the goal left room):
--   * Total Members = every member row; Active Members = status 'active'.
--   * Total Contributions (D9) = Σ verified contributions of kind 'contribution'; reversal rows
--     (S18, reverses_contribution_id set) count negatively, so a reversed contribution nets to 0.
--   * Total Savings (D9) = Total Contributions − Σ verified withdrawals (same reversal netting).
--   * Total Loans Released = Σ principal of loans in released / active / partially_paid /
--     overdue / fully_paid.
--   * Open loans = status released / active / partially_paid / overdue (with a loan_state row).
--   * Outstanding Loan Principal = Σ loan_state.principal_outstanding over open loans.
--   * Outstanding Interest = Σ over open loans of (posted unpaid interest + interest accrued from
--     the last posting to p_as_of), each loan rounded half-up on its own with its stored carry
--     (D15) — computed with the very same loans_compute_payment() call as loan_quote(), so it
--     equals Σ loan_quote(loan, p_as_of).unpaid_interest_total. Like loan_quote, a date before
--     any open loan's last posting date is refused (22023).
--   * Total Collections = Σ verified contributions (kind 'contribution', net of reversals) +
--     Σ verified loan repayments (amount = interest paid + principal paid). Withdrawals, fund
--     transfers, receipts and deposits are NOT collections.
--   * Fund balances = Σ approved in − Σ approved out per account (account_balances semantics).
--     Available Funds = Σ over ACTIVE accounts of every type; Cash / Bank / E-Wallet = Σ over
--     active accounts of that type (so 'other' appears only in Available Funds). Inactive
--     accounts are excluded everywhere on the dashboard. Fund transfers move money between
--     accounts and never change Available Funds.
--   * Pending Payment Confirmations = pending contribution payment submissions + pending loan
--     repayment submissions. Pending Loan Applications = loans in 'pending'.
--   * p_as_of affects only the accrued interest; every other figure is the current state.
--
-- Series (admin_dashboard_series): calendar months of p_year by the row's own date —
-- contributions by txn_date (a reversal counts negatively in the month it was booked, like
-- income_expense_summary), loan releases by loan_date, repayments by paid_on (split into
-- interest / principal from the allocations), member growth by date_joined (cumulative = all
-- members joined on or before the month end). loan_portfolio and fund_distribution are current
-- snapshots (not year-dependent).

-- ---------------------------------------------------------------------------
-- admin_dashboard_metrics
-- ---------------------------------------------------------------------------
create function public.admin_dashboard_metrics(
  p_as_of date default ((now() at time zone 'Asia/Manila')::date)
)
returns table (
  as_of date,
  total_members integer,
  active_members integer,
  total_contributions_centavos text,
  total_savings_centavos text,
  total_loans_released_centavos text,
  outstanding_principal_centavos text,
  outstanding_interest_centavos text,
  total_collections_centavos text,
  available_funds_centavos text,
  cash_balance_centavos text,
  bank_balance_centavos text,
  e_wallet_balance_centavos text,
  pending_payment_confirmations integer,
  pending_loan_applications integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'Asia/Manila')::date);
  v_last_posting date;
  v_contrib numeric;
  v_withdraw numeric;
  v_repaid numeric;
begin
  if not public.is_admin() then
    raise exception 'only administrators can view the dashboard metrics' using errcode = '42501';
  end if;

  select max(s.accrued_from) into v_last_posting
    from public.loans l
    join public.loan_state s on s.loan_id = l.id
   where l.status in ('released', 'active', 'partially_paid', 'overdue');
  if v_last_posting is not null and v_as_of < v_last_posting then
    raise exception 'the as-of date % is before the last posting date % of an open loan',
      v_as_of, v_last_posting using errcode = '22023';
  end if;

  select
    coalesce(sum(c.amount_centavos::numeric
                 * case when c.reverses_contribution_id is null then 1 else -1 end)
             filter (where c.kind = 'contribution'), 0),
    coalesce(sum(c.amount_centavos::numeric
                 * case when c.reverses_contribution_id is null then 1 else -1 end)
             filter (where c.kind = 'withdrawal'), 0)
    into v_contrib, v_withdraw
    from public.contributions c
   where c.status = 'verified';

  select coalesce(sum(r.amount_centavos::numeric), 0) into v_repaid
    from public.loan_repayments r
   where r.status = 'verified';

  as_of := v_as_of;
  select count(*)::integer, (count(*) filter (where m.status = 'active'))::integer
    into total_members, active_members
    from public.members m;
  total_contributions_centavos := v_contrib::text;
  total_savings_centavos := (v_contrib - v_withdraw)::text;
  total_collections_centavos := (v_contrib + v_repaid)::text;

  select coalesce(sum(l.principal_centavos::numeric), 0)::text
    into total_loans_released_centavos
    from public.loans l
   where l.status in ('released', 'active', 'partially_paid', 'overdue', 'fully_paid');

  select coalesce(sum(s.principal_outstanding_centavos::numeric), 0)::text,
         coalesce(sum(q.unpaid_interest_after::numeric), 0)::text
    into outstanding_principal_centavos, outstanding_interest_centavos
    from public.loans l
    join public.loan_state s on s.loan_id = l.id
    cross join lateral public.loans_compute_payment(
      s.principal_outstanding_centavos, s.unpaid_interest_centavos,
      s.interest_carry_num, s.interest_carry_den, s.accrued_from, v_as_of, 0,
      l.monthly_rate_percent, l.day_count_convention) q
   where l.status in ('released', 'active', 'partially_paid', 'overdue');

  with bal as (
    select a.type,
           coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'in'), 0)
         - coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'out'), 0) as b
      from public.financial_accounts a
      left join public.financial_transactions t
        on t.account_id = a.id and t.approval_status = 'approved'
     where a.is_active
     group by a.id, a.type
  )
  select coalesce(sum(b), 0)::text,
         coalesce(sum(b) filter (where type = 'cash'), 0)::text,
         coalesce(sum(b) filter (where type = 'bank'), 0)::text,
         coalesce(sum(b) filter (where type = 'e_wallet'), 0)::text
    into available_funds_centavos, cash_balance_centavos, bank_balance_centavos,
         e_wallet_balance_centavos
    from bal;

  pending_payment_confirmations :=
    (select count(*)::integer from public.contribution_payment_submissions s
      where s.status = 'pending')
    + (select count(*)::integer from public.loan_repayment_submissions s
        where s.status = 'pending');
  pending_loan_applications :=
    (select count(*)::integer from public.loans l where l.status = 'pending');

  return next;
end;
$$;

comment on function public.admin_dashboard_metrics(date) is
  'Admins only, read-only. Spec M1 key indicators from verified/approved rows only; money as '
  'exact integer centavo text. Outstanding interest = Σ loan_quote(open loan, p_as_of) unpaid '
  'interest total (D15, per loan). Definitions: see the S30 migration header.';

-- ---------------------------------------------------------------------------
-- admin_dashboard_series
-- ---------------------------------------------------------------------------
create function public.admin_dashboard_series(p_year integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_from date;
  v_to date;
  v_monthly jsonb;
  v_portfolio jsonb;
  v_funds jsonb;
begin
  if not public.is_admin() then
    raise exception 'only administrators can view the dashboard series' using errcode = '42501';
  end if;
  if p_year is null or p_year < 2000 or p_year > 2200 then
    raise exception 'the year must be between 2000 and 2200' using errcode = '22023';
  end if;
  v_from := make_date(p_year, 1, 1);
  v_to := make_date(p_year, 12, 31);

  with months as (
    select g as m, make_date(p_year, g, 1) as first_day,
           (make_date(p_year, g, 1) + interval '1 month' - interval '1 day')::date as last_day
      from generate_series(1, 12) as g
  ),
  contrib as (
    select extract(month from c.txn_date)::int as m,
           sum(c.amount_centavos::numeric
               * case when c.reverses_contribution_id is null then 1 else -1 end) as amt
      from public.contributions c
     where c.status = 'verified' and c.kind = 'contribution'
       and c.txn_date between v_from and v_to
     group by 1
  ),
  releases as (
    select extract(month from l.loan_date)::int as m, sum(l.principal_centavos::numeric) as amt
      from public.loans l
     where l.status in ('released', 'active', 'partially_paid', 'overdue', 'fully_paid')
       and l.loan_date between v_from and v_to
     group by 1
  ),
  repaid as (
    select extract(month from r.paid_on)::int as m,
           sum(r.amount_centavos::numeric) as amt,
           sum(a.interest_paid_centavos::numeric) as interest,
           sum(a.principal_paid_centavos::numeric) as principal
      from public.loan_repayments r
      join public.repayment_allocations a on a.repayment_id = r.id
     where r.status = 'verified' and r.paid_on between v_from and v_to
     group by 1
  )
  select jsonb_agg(jsonb_build_object(
           'month', mo.m,
           'contributions_centavos', coalesce(c.amt, 0)::text,
           'loan_releases_centavos', coalesce(rl.amt, 0)::text,
           'repayments_centavos', coalesce(rp.amt, 0)::text,
           'repayment_interest_centavos', coalesce(rp.interest, 0)::text,
           'repayment_principal_centavos', coalesce(rp.principal, 0)::text,
           'new_members', (select count(*)::int from public.members x
                            where x.date_joined between mo.first_day and mo.last_day),
           'cumulative_members', (select count(*)::int from public.members x
                                   where x.date_joined <= mo.last_day))
         order by mo.m)
    into v_monthly
    from months mo
    left join contrib c on c.m = mo.m
    left join releases rl on rl.m = mo.m
    left join repaid rp on rp.m = mo.m;

  select jsonb_agg(jsonb_build_object(
           'status', st.status::text,
           'loan_count', coalesce(p.n, 0),
           'outstanding_principal_centavos', coalesce(p.amt, 0)::text)
         order by st.ord)
    into v_portfolio
    from unnest(enum_range(null::public.loan_status)) with ordinality as st(status, ord)
    left join (
      select l.status, count(*)::int as n,
             sum(coalesce(s.principal_outstanding_centavos, 0)::numeric) as amt
        from public.loans l
        left join public.loan_state s on s.loan_id = l.id
       group by l.status
    ) p on p.status = st.status;

  select coalesce(jsonb_agg(jsonb_build_object(
           'account_id', f.id,
           'name', f.name,
           'type', f.type::text,
           'balance_centavos', f.b::text)
         order by f.type, f.name), '[]'::jsonb)
    into v_funds
    from (
      select a.id, a.name, a.type,
             coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'in'), 0)
           - coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'out'), 0) as b
        from public.financial_accounts a
        left join public.financial_transactions t
          on t.account_id = a.id and t.approval_status = 'approved'
       where a.is_active
       group by a.id, a.name, a.type
    ) f;

  return jsonb_build_object(
    'year', p_year,
    'monthly', v_monthly,
    'loan_portfolio', v_portfolio,
    'fund_distribution', v_funds);
end;
$$;

comment on function public.admin_dashboard_series(integer) is
  'Admins only, read-only. Monthly series (1–12) of p_year: verified contributions net of '
  'reversals (txn_date), loan releases (loan_date), verified repayments split interest/principal '
  '(paid_on), member growth (date_joined, cumulative); plus current loan_portfolio by status and '
  'fund_distribution by active account. Money as exact integer centavo text; transfers never '
  'counted as collections.';

revoke execute on function public.admin_dashboard_metrics(date)
  from public, anon, service_role;
grant execute on function public.admin_dashboard_metrics(date) to authenticated;
revoke execute on function public.admin_dashboard_series(integer)
  from public, anon, service_role;
grant execute on function public.admin_dashboard_series(integer) to authenticated;
