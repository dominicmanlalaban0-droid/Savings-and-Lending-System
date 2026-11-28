-- S30 · Admin dashboard metrics & series (spec §4 M1; D1, D6, D9, D15).
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back. No setval. The seed is present, so every metric is checked twice:
--   (1) delta (after − before the fixture) = the fixture's hand-computed value (hard-coded), and
--   (2) absolute value = an independent query over the base tables / loan_quote.
-- The fixture lives in 2025 (the seed has no 2025 rows) with explicit dates:
--   members A (joined 2024-12-01), B (2025-02-10), C inactive (2025-02-20), admin person
--   (2025-07-01); accounts Cash / Bank / Wallet / Other (active) + Closed (inactive, cash).
--   Contributions: A 1,000.00 cash 01-20; A 500.00 bank 03-05 (then REVERSED, dated today);
--   B 300.00 wallet 03-10; A withdrawal 200.00 cash 05-01.
--   Loans (5%/month, actual days in month): L1 A 10,000.00 released 01-15, paid 2,000.00 on
--   02-15 (→ overdue); L2 B 3,000.00 released 03-01, paid off 3,150.00 on 04-01 (fully_paid);
--   L6 A 5,000.00 released 06-10 (active); L3 pending; L4 approved; L5 rejected.
--   Transfers: Cash → Bank 2,500.00 approved 02-01; Wallet → Other 100.00 pending.
--   Ledger noise: pending deposit 9.99 and rejected deposit 7.77 on Cash (excluded).
--   Submissions: A contribution notice pending, A contribution notice rejected, A loan
--   repayment notice on L6 pending.
-- Outstanding interest is checked at 2099-12-31 (≥ every posting date, incl. the seed loan's
-- release "today"); fixture values computed independently with exact fractions:
--   L1 = 382,935.49, L6 = 223,666.94 (sum 606,602.43 = 60,660,243 centavos).
begin;

select plan(54);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select ok((select p.prosecdef and p.provolatile = 's' and p.proconfig @> array['search_path=""']
             from pg_proc p where p.oid = 'public.admin_dashboard_metrics(date)'::regprocedure),
  'admin_dashboard_metrics is STABLE SECURITY DEFINER with an empty search_path');
select ok((select p.prosecdef and p.provolatile = 's' and p.proconfig @> array['search_path=""']
             from pg_proc p where p.oid = 'public.admin_dashboard_series(integer)'::regprocedure),
  'admin_dashboard_series is STABLE SECURITY DEFINER with an empty search_path');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute')
                           and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array['public.admin_dashboard_metrics(date)',
                               'public.admin_dashboard_series(integer)']) f),
  'only authenticated may execute the dashboard RPCs (admin checked inside)');
select is(pg_get_function_result('public.admin_dashboard_metrics(date)'::regprocedure),
  'TABLE(as_of date, total_members integer, active_members integer, '
  'total_contributions_centavos text, total_savings_centavos text, '
  'total_loans_released_centavos text, outstanding_principal_centavos text, '
  'outstanding_interest_centavos text, total_collections_centavos text, '
  'available_funds_centavos text, cash_balance_centavos text, bank_balance_centavos text, '
  'e_wallet_balance_centavos text, pending_payment_confirmations integer, '
  'pending_loan_applications integer)',
  'metrics: money columns are exact text, counts integer');

-- ===========================================================================
-- Helpers
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;
create temporary table _m (phase text, k text, v numeric, primary key (phase, k)) on commit drop;
create temporary table _s (phase text, s jsonb, primary key (phase)) on commit drop;

create function pg_temp.snap(p_phase text) returns void
language sql as $$
  insert into _m
  select p_phase, kv.key, kv.value::numeric
    from public.admin_dashboard_metrics(date '2099-12-31') m,
         jsonb_each_text(to_jsonb(m) - 'as_of') kv;
  insert into _s values (p_phase, public.admin_dashboard_series(2025));
$$;
create function pg_temp.delta(p_k text) returns numeric
language sql as $$
  select a.v - b.v from _m a join _m b on b.k = a.k and b.phase = 'before'
   where a.phase = 'after' and a.k = p_k;
$$;
create function pg_temp.val(p_k text) returns numeric
language sql as $$ select v from _m where phase = 'after' and k = p_k; $$;
-- Monthly field of the 2025 series as numeric (12 values).
create function pg_temp.month_delta(p_field text) returns numeric[]
language sql as $$
  select array_agg((a.e ->> p_field)::numeric - (b.e ->> p_field)::numeric order by a.n)
    from jsonb_array_elements((select s -> 'monthly' from _s where phase = 'after'))
         with ordinality a(e, n)
    join jsonb_array_elements((select s -> 'monthly' from _s where phase = 'before'))
         with ordinality b(e, n) on b.n = a.n;
$$;

-- ===========================================================================
-- Fixture identities (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('d1111111-1111-4111-8111-111111111111', 'dash.admin@example.test'),
  ('d3333333-3333-4333-8333-333333333333', 'dash.member.a@example.test'),
  ('d4444444-4444-4444-8444-444444444444', 'dash.member.b@example.test');
update public.profiles set role = 'admin' where id = 'd1111111-1111-4111-8111-111111111111';

-- Baseline BEFORE any fixture member / row exists.
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select pg_temp.snap('before');
set local request.jwt.claims = '';

insert into public.members (id, member_code, full_name, status, date_joined) values
  ('da000000-0000-4000-8000-00000000000a', 'DSA-9500001', 'Fake Dash Admin Person', 'active', '2025-07-01'),
  ('da000000-0000-4000-8000-00000000000b', 'DSB-9500002', 'Fake Dash Member A', 'active', '2024-12-01'),
  ('da000000-0000-4000-8000-00000000000c', 'DSC-9500003', 'Fake Dash Member B', 'active', '2025-02-10'),
  ('da000000-0000-4000-8000-00000000000d', 'DSD-9500004', 'Fake Dash Member C', 'inactive', '2025-02-20');
update public.profiles set member_id = 'da000000-0000-4000-8000-00000000000b'
 where id = 'd3333333-3333-4333-8333-333333333333';
update public.profiles set member_id = 'da000000-0000-4000-8000-00000000000c'
 where id = 'd4444444-4444-4444-8444-444444444444';
update public.profiles set linked_member_id = 'da000000-0000-4000-8000-00000000000a'
 where id = 'd1111111-1111-4111-8111-111111111111';

insert into public.financial_accounts (id, name, type) values
  ('df000000-0000-4000-8000-000000000001', 'Fake Dash Cash', 'cash'),
  ('df000000-0000-4000-8000-000000000002', 'Fake Dash Bank', 'bank'),
  ('df000000-0000-4000-8000-000000000003', 'Fake Dash Wallet', 'e_wallet'),
  ('df000000-0000-4000-8000-000000000004', 'Fake Dash Other', 'other'),
  ('df000000-0000-4000-8000-000000000005', 'Fake Dash Closed', 'cash');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
)
select date '2025-01-01', 'deposit', 'in', v.amt, v.acct::uuid, 'Fake dash opening',
       'd1111111-1111-4111-8111-111111111111', 'approved',
       'd1111111-1111-4111-8111-111111111111', now()
  from (values ('df000000-0000-4000-8000-000000000001', 5000000::bigint),
               ('df000000-0000-4000-8000-000000000002', 1000000),
               ('df000000-0000-4000-8000-000000000003', 400000),
               ('df000000-0000-4000-8000-000000000004', 123456),
               ('df000000-0000-4000-8000-000000000005', 777700)) v(acct, amt);
-- Ledger noise: two pending deposits; the second is rejected by the admin below.
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by
) values
  (date '2025-02-02', 'deposit', 'in', 999, 'df000000-0000-4000-8000-000000000001',
   'Fake dash pending deposit', 'd1111111-1111-4111-8111-111111111111');
with t as (
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by
  ) values
    (date '2025-02-03', 'deposit', 'in', 777, 'df000000-0000-4000-8000-000000000001',
     'Fake dash rejected deposit', 'd1111111-1111-4111-8111-111111111111')
  returning id)
insert into _ids select 'tx_rej', id from t;
update public.financial_accounts set is_active = false
 where id = 'df000000-0000-4000-8000-000000000005';

-- ===========================================================================
-- Contributions, transfers, loans (as the fixture admin)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.reject_transaction((select id from _ids where k = 'tx_rej'), 'Fake: duplicate');
select public.record_contribution('da000000-0000-4000-8000-00000000000b', '2025-01-20', 100000,
  'cash', 'df000000-0000-4000-8000-000000000001', null, null);
insert into _ids values ('c_rev', public.record_contribution('da000000-0000-4000-8000-00000000000b',
  '2025-03-05', 50000, 'bank_transfer', 'df000000-0000-4000-8000-000000000002', null, null));
select public.record_contribution('da000000-0000-4000-8000-00000000000c', '2025-03-10', 30000,
  'e_wallet', 'df000000-0000-4000-8000-000000000003', null, null);
select public.record_contribution('da000000-0000-4000-8000-00000000000b', '2025-05-01', 20000,
  'cash', 'df000000-0000-4000-8000-000000000001', null, 'Fake withdrawal', 'withdrawal');
select public.reverse_contribution((select id from _ids where k = 'c_rev'), 'Fake: wrong amount');

select public.record_fund_transfer('df000000-0000-4000-8000-000000000001',
  'df000000-0000-4000-8000-000000000002', 250000, '2025-02-01', null, 'Fake dash transfer', true);
select public.record_fund_transfer('df000000-0000-4000-8000-000000000003',
  'df000000-0000-4000-8000-000000000004', 10000, '2025-02-05', null, 'Fake dash pending', false);

insert into _ids
select k, public.admin_create_loan_application(m::uuid, amt, term, 'Fake dash fixture')
  from (values
    ('l1', 'da000000-0000-4000-8000-00000000000b', 1000000::bigint, 3),
    ('l2', 'da000000-0000-4000-8000-00000000000c', 300000::bigint, 3),
    ('l3', 'da000000-0000-4000-8000-00000000000c', 70000::bigint, 2),
    ('l4', 'da000000-0000-4000-8000-00000000000b', 80000::bigint, 2),
    ('l5', 'da000000-0000-4000-8000-00000000000c', 90000::bigint, 2),
    ('l6', 'da000000-0000-4000-8000-00000000000b', 500000::bigint, 6)
  ) as v(k, m, amt, term);
select public.reject_loan((select id from _ids where k = 'l5'), 'Fake: declined');
reset role;
set local request.jwt.claims = '';

-- Approved (as owner) with an early review date so 2025 release dates are allowed.
update public.loans
   set status = 'approved', principal_centavos = a.requested_amount_centavos,
       monthly_rate_percent = 5, day_count_convention = 'actual_days_in_month',
       term_months = a.requested_term_months,
       reviewed_by = 'd1111111-1111-4111-8111-111111111111',
       reviewed_at = timestamptz '2025-01-02 09:00:00+08'
  from _ids i, public.loan_applications a
 where public.loans.id = i.id and i.k in ('l1', 'l2', 'l4', 'l6')
   and a.id = public.loans.application_id;

set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.release_loan((select id from _ids where k = 'l1'),
  'df000000-0000-4000-8000-000000000001', date '2025-01-15');
select public.release_loan((select id from _ids where k = 'l2'),
  'df000000-0000-4000-8000-000000000001', date '2025-03-01');
select public.release_loan((select id from _ids where k = 'l6'),
  'df000000-0000-4000-8000-000000000001', date '2025-06-10');
select public.record_loan_repayment((select id from _ids where k = 'l1'), 200000, '2025-02-15',
  'cash', 'df000000-0000-4000-8000-000000000001');
select is((select payoff_centavos from public.loan_quote((select id from _ids where k = 'l2'),
             date '2025-04-01')),
  315000::bigint, 'L2 payoff on 2025-04-01 = 3,000.00 + one full month at 5% (150.00)');
select public.record_loan_repayment((select id from _ids where k = 'l2'), 315000, '2025-04-01',
  'cash', 'df000000-0000-4000-8000-000000000001');
reset role;

-- Member A: one pending and one (later rejected) contribution notice, one pending repayment notice.
set local role authenticated;
set local request.jwt.claims = '{"sub":"d3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select public.submit_contribution_payment(40000, '2025-06-01', 'cash');
insert into _ids values ('ps_rej', public.submit_contribution_payment(41000, '2025-06-02', 'cash'));
select public.submit_loan_repayment((select id from _ids where k = 'l6'), 10000, '2025-07-01',
  'cash');
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.reject_payment_submission((select id from _ids where k = 'ps_rej'), 'Fake: no proof');
reset role;
set local request.jwt.claims = '';
-- Overdue evaluation of L1 as of 2025-12-31 (internal function, explicit date): matured unpaid.
select public.evaluate_loan_overdue((select id from _ids where k = 'l1'), date '2025-12-31');

select is((select array_agg(l.status::text order by i.k) from _ids i join public.loans l on l.id = i.id
            where i.k like 'l%'),
  array['overdue', 'fully_paid', 'pending', 'approved', 'rejected', 'active'],
  'fixture loan statuses L1..L6 (L1 evaluated overdue as of 2025-12-31)');

-- Admin claims for the rest (loan_quote / the RPCs check is_admin()).
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select pg_temp.snap('after');

-- ===========================================================================
-- (1) Deltas = hand-computed fixture values
-- ===========================================================================
select is(pg_temp.delta('total_members'), 4::numeric, 'Total Members +4');
select is(pg_temp.delta('active_members'), 3::numeric, 'Active Members +3 (C is inactive)');
select is(pg_temp.delta('total_contributions_centavos'), 130000::numeric,
  'Total Contributions +1,300.00 (1,000 + 500 + 300 − 500 reversal; withdrawal excluded)');
select is(pg_temp.delta('total_savings_centavos'), 110000::numeric,
  'Total Savings +1,100.00 (contributions − 200.00 withdrawal)');
select is(pg_temp.delta('total_loans_released_centavos'), 1800000::numeric,
  'Total Loans Released +18,000.00 (L1 + L2 fully paid + L6; pending/approved/rejected excluded)');
select is(pg_temp.delta('outstanding_principal_centavos'), 1352419::numeric,
  'Outstanding Loan Principal +13,524.19 (L1 8,524.19 + L6 5,000.00)');
select is(pg_temp.delta('outstanding_interest_centavos'), 60660243::numeric,
  'Outstanding Interest delta = independently computed L1 + L6 interest to 2099-12-31');
select is(pg_temp.delta('total_collections_centavos'), 645000::numeric,
  'Total Collections +6,450.00 (1,300.00 net contributions + 2,000.00 + 3,150.00 repayments)');
select is(pg_temp.delta('cash_balance_centavos'), 3545000::numeric,
  'Cash Balance +35,450.00 (closed account and pending/rejected rows excluded)');
select is(pg_temp.delta('bank_balance_centavos'), 1250000::numeric,
  'Bank Balance +12,500.00 (incl. transfer in, reversal out)');
select is(pg_temp.delta('e_wallet_balance_centavos'), 430000::numeric,
  'E-Wallet Balance +4,300.00 (pending transfer out excluded)');
select is(pg_temp.delta('available_funds_centavos'), 5348456::numeric,
  'Available Funds +53,484.56 (cash + bank + wallet + other 1,234.56)');
select is(pg_temp.delta('pending_payment_confirmations'), 2::numeric,
  'Pending Payment Confirmations +2 (1 contribution + 1 repayment notice; rejected excluded)');
select is(pg_temp.delta('pending_loan_applications'), 1::numeric, 'Pending Loan Applications +1');

-- ===========================================================================
-- (2) Absolute values = independent queries over the base tables
-- ===========================================================================
select is(pg_temp.val('total_members'), (select count(*)::numeric from public.members),
  'Total Members = count(members)');
select is(pg_temp.val('active_members'),
  (select count(*)::numeric from public.members where status = 'active'),
  'Active Members = count(active members)');
select is(pg_temp.val('total_contributions_centavos'),
  (select sum(total_contributions_centavos) from public.member_contribution_totals),
  'Total Contributions = Σ member_contribution_totals (D9, reversals netted)');
select is(pg_temp.val('total_savings_centavos'),
  (select sum(total_savings_centavos) from public.member_contribution_totals),
  'Total Savings = Σ member savings (contributions − withdrawals)');
select is(pg_temp.val('total_loans_released_centavos'),
  (select coalesce(sum(t.amount_centavos), 0)::numeric from public.financial_transactions t
    where t.txn_type = 'loan_release' and t.approval_status = 'approved'),
  'Total Loans Released = Σ approved loan_release ledger outflows');
select is(pg_temp.val('outstanding_principal_centavos'),
  (select coalesce(sum(b.principal_centavos - b.principal_paid_centavos), 0)::numeric
     from public.loan_balances b where b.status in ('active', 'partially_paid', 'overdue', 'released')),
  'Outstanding Loan Principal = Σ (principal − principal paid) of open loans');
select is(pg_temp.val('outstanding_interest_centavos'),
  (select sum(q.unpaid_interest_total_centavos)::numeric
     from public.loans l, public.loan_quote(l.id, date '2099-12-31') q
    where l.status in ('released', 'active', 'partially_paid', 'overdue')),
  'Outstanding Interest = Σ loan_quote unpaid interest total over open loans (same date)');
select is((select sum(q.unpaid_interest_total_centavos)::numeric
             from _ids i, public.loan_quote(i.id, date '2099-12-31') q where i.k in ('l1', 'l6')),
  60660243::numeric, 'loan_quote for L1 + L6 equals the independently computed interest');
select is(pg_temp.val('total_collections_centavos'),
  (select sum(total_contributions_centavos) from public.member_contribution_totals)
  + (select coalesce(sum(a.interest_paid_centavos + a.principal_paid_centavos), 0)
       from public.repayment_allocations a),
  'Total Collections = net contributions + Σ allocated interest + principal paid');
select is(pg_temp.val('available_funds_centavos'),
  (select sum(balance_centavos) from public.account_balances where is_active),
  'Available Funds = Σ account_balances of active accounts');
select is(array[pg_temp.val('cash_balance_centavos'), pg_temp.val('bank_balance_centavos'),
                pg_temp.val('e_wallet_balance_centavos')],
  (select array[coalesce(sum(balance_centavos) filter (where type = 'cash'), 0),
                coalesce(sum(balance_centavos) filter (where type = 'bank'), 0),
                coalesce(sum(balance_centavos) filter (where type = 'e_wallet'), 0)]
     from public.account_balances where is_active),
  'Cash / Bank / E-Wallet = Σ active account balances by type');
select is(pg_temp.val('pending_payment_confirmations'),
  (select count(*)::numeric from public.contribution_payment_submissions where status = 'pending')
  + (select count(*) from public.loan_repayment_submissions where status = 'pending'),
  'Pending Payment Confirmations = pending contribution + repayment submissions');
select is(pg_temp.val('pending_loan_applications'),
  (select count(*)::numeric from public.loans where status = 'pending'),
  'Pending Loan Applications = loans in pending');
select ok((select bool_and(k in ('total_members', 'active_members',
             'pending_payment_confirmations', 'pending_loan_applications') or v = trunc(v))
             from _m), 'every money metric is a whole number of centavos');

-- ===========================================================================
-- Series (2025)
-- ===========================================================================
select is(pg_temp.month_delta('contributions_centavos'),
  array[100000, 0, 80000, 0, 0, 0, 0, 0, 0, 0, 0, 0]::numeric[],
  'monthly contributions 2025: Jan 1,000; Mar 800 (the reversal is booked in its own month)');
select is(pg_temp.month_delta('loan_releases_centavos'),
  array[1000000, 0, 300000, 0, 0, 500000, 0, 0, 0, 0, 0, 0]::numeric[],
  'monthly loan releases by loan_date');
select is(pg_temp.month_delta('repayments_centavos'),
  array[0, 200000, 0, 315000, 0, 0, 0, 0, 0, 0, 0, 0]::numeric[],
  'monthly verified repayments by paid_on (pending notice excluded)');
select is(pg_temp.month_delta('repayment_interest_centavos'),
  array[0, 52419, 0, 15000, 0, 0, 0, 0, 0, 0, 0, 0]::numeric[],
  'monthly repayment interest from the allocations');
select is(pg_temp.month_delta('repayment_principal_centavos'),
  array[0, 147581, 0, 300000, 0, 0, 0, 0, 0, 0, 0, 0]::numeric[],
  'monthly repayment principal from the allocations');
select is(pg_temp.month_delta('new_members'),
  array[0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]::numeric[], 'new members by date_joined');
select is(pg_temp.month_delta('cumulative_members'),
  array[1, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4]::numeric[],
  'cumulative members (A joined 2024-12 counts from January)');
select is((select array_agg((e ->> 'cumulative_members')::int order by n)
             from jsonb_array_elements((select s -> 'monthly' from _s where phase = 'after'))
                  with ordinality x(e, n)),
  (select array_agg((select count(*)::int from public.members m
                       where m.date_joined <= (make_date(2025, g, 1) + interval '1 month - 1 day')::date)
                     order by g)
     from generate_series(1, 12) g),
  'cumulative members = independent count per month end');
select is((select array_agg((e ->> 'repayments_centavos')::numeric
                            - (e ->> 'repayment_interest_centavos')::numeric
                            - (e ->> 'repayment_principal_centavos')::numeric)
             from jsonb_array_elements((select s -> 'monthly' from _s where phase = 'after')) e),
  array_fill(0::numeric, array[12]), 'each month: repayments = interest + principal exactly');
select is((select sum((e ->> 'contributions_centavos')::numeric)
             from (select distinct extract(year from c.txn_date)::int as y
                     from public.contributions c) yrs,
                  jsonb_array_elements(public.admin_dashboard_series(yrs.y) -> 'monthly') e),
  pg_temp.val('total_contributions_centavos'),
  'Σ monthly contributions over all years = Total Contributions');

-- loan_portfolio
select is((select array_agg(format('%s:%s:%s', a.e ->> 'status',
                     (a.e ->> 'loan_count')::int - (b.e ->> 'loan_count')::int,
                     (a.e ->> 'outstanding_principal_centavos')::numeric
                     - (b.e ->> 'outstanding_principal_centavos')::numeric) order by a.n)
             from jsonb_array_elements((select s -> 'loan_portfolio' from _s where phase = 'after'))
                  with ordinality a(e, n)
             join jsonb_array_elements((select s -> 'loan_portfolio' from _s where phase = 'before'))
                  with ordinality b(e, n) on b.n = a.n),
  array['pending:1:0', 'approved:1:0', 'released:0:0', 'active:1:500000',
        'partially_paid:0:0', 'fully_paid:1:0', 'overdue:1:852419', 'rejected:1:0'],
  'loan_portfolio delta by status (count + outstanding principal)');
select is((select sum((e ->> 'outstanding_principal_centavos')::numeric)
             from jsonb_array_elements((select s -> 'loan_portfolio' from _s where phase = 'after')) e),
  pg_temp.val('outstanding_principal_centavos'),
  'Σ portfolio outstanding principal = Outstanding Loan Principal');

-- fund_distribution
select is((select array_agg(format('%s:%s:%s', e ->> 'name', e ->> 'type', e ->> 'balance_centavos')
                            order by e ->> 'name')
             from jsonb_array_elements((select s -> 'fund_distribution' from _s where phase = 'after')) e
            where e ->> 'name' like 'Fake Dash %'),
  array['Fake Dash Bank:bank:1250000', 'Fake Dash Cash:cash:3545000',
        'Fake Dash Other:other:123456', 'Fake Dash Wallet:e_wallet:430000'],
  'fund_distribution: exact active balances; the inactive account is excluded');
select is((select sum((e ->> 'balance_centavos')::numeric)
             from jsonb_array_elements((select s -> 'fund_distribution' from _s where phase = 'after')) e),
  pg_temp.val('available_funds_centavos'), 'Σ fund_distribution = Available Funds');

-- ===========================================================================
-- Guards: date, year, member / anon denied
-- ===========================================================================
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select * from public.admin_dashboard_metrics(date '2025-01-01')$$, '22023', null,
  'an as-of date before an open loan''s last posting is refused (like loan_quote)');
select throws_ok($$select public.admin_dashboard_series(1999)$$, '22023', null,
  'an out-of-range year is refused');
set local role authenticated;
set local request.jwt.claims = '{"sub":"d3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok($$select * from public.admin_dashboard_metrics()$$, '42501', null,
  'a member cannot read the dashboard metrics');
select throws_ok($$select public.admin_dashboard_series(2025)$$, '42501', null,
  'a member cannot read the dashboard series');
reset role;
set local role anon;
set local request.jwt.claims = '';
select throws_ok($$select * from public.admin_dashboard_metrics()$$, '42501', null,
  'anon cannot call admin_dashboard_metrics');
select throws_ok($$select public.admin_dashboard_series(2025)$$, '42501', null,
  'anon cannot call admin_dashboard_series');
reset role;

select * from finish();
rollback;
