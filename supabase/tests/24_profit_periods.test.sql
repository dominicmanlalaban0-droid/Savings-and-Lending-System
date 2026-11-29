-- S31 · Financial periods & profit determination (spec §4 M7; D6, D7, D18, D20, D21).
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back. No setval. The seed has no 2022–2024 rows, so every expected figure below is
-- hand-computed from this fixture (explicit dates only):
--   Cash account opened with a 100,000.00 deposit (2023-01-01, excluded: deposit).
--   2023 income: fee 1,000.00 (03-01) + fee 500.00 (06-01, REVERSED by a reversal row dated
--     2024-02-01) + penalty 250.50 (04-01) + other income 99.99 (05-01);
--     loan interest 500.00 (repayment 2023-12-01 on a 10,000.00 loan at 5%/month released
--     2023-11-01: 30 days of November = exactly one month).
--   2023 expense: operating 300.00 (07-01), bank charge 15.00 (08-01), other 40.00 (09-01).
--   2023 excluded: deposit, withdrawal 1,000.00, contribution 500.00, transfer 2,000.00 to Bank,
--     loan release 10,000.00, repayment principal 100.00, pending fee 7.77, rejected
--     disbursement 8.88, approved owner `adjustment` row with category other_income 33.33.
--   ⇒ 2023: interest 50,000 + fee 150,000 + penalty 25,050 + other 9,999 = 235,049 income;
--     expense 35,500; net profit 199,549 centavos.
--   2024: fee 2,000.00 (03-01) − reversal 500.00 (02-01, booked in 2024) + interest 510.97
--     (repayment 2024-01-02: 31 days of Dec on 9,900.00 = 495.00 + 1/31 month = 15.967… →
--     510.97 half-up) ⇒ net 201,097 centavos.
begin;

select plan(186);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_table('public', 'profit_sharing_periods', 'profit_sharing_periods exists');
select has_table('public', 'profit_period_adjustments', 'profit_period_adjustments exists');
select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.profit_sharing_periods'::regclass,
                          'public.profit_period_adjustments'::regclass)),
  'RLS is enabled on both tables');
select has_trigger('public', 'profit_sharing_periods', 'audit_log_change', 'periods are audited');
select has_trigger('public', 'profit_period_adjustments', 'audit_log_change',
  'adjustments are audited');
select is((select contype::text from pg_constraint
            where conname = 'profit_sharing_periods_no_overlap'), 'x',
  'periods carry an exclusion (no-overlap) constraint');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.oid in (
              'public.compute_net_profit(date, date)'::regprocedure,
              'public.create_profit_period(integer, date, date, date, date, text, public.profit_basis, jsonb, text)'::regprocedure,
              'public.update_profit_period_draft(uuid, text, date, date, date, date, public.profit_basis, jsonb)'::regprocedure,
              'public.approve_net_profit(uuid, numeric, text)'::regprocedure,
              'public.approve_reserve(uuid, public.profit_reserve_mode, text)'::regprocedure,
              'public.request_period_adjustment(uuid, text, text, numeric, public.profit_reserve_mode, text)'::regprocedure,
              'public.approve_period_adjustment(uuid)'::regprocedure,
              'public.reject_period_adjustment(uuid, text)'::regprocedure)),
  'every S31 RPC is SECURITY DEFINER with an empty search_path');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute')
                           and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array[
               'public.compute_net_profit(date, date)',
               'public.create_profit_period(integer, date, date, date, date, text, public.profit_basis, jsonb, text)',
               'public.update_profit_period_draft(uuid, text, date, date, date, date, public.profit_basis, jsonb)',
               'public.approve_net_profit(uuid, numeric, text)',
               'public.approve_reserve(uuid, public.profit_reserve_mode, text)',
               'public.request_period_adjustment(uuid, text, text, numeric, public.profit_reserve_mode, text)',
               'public.approve_period_adjustment(uuid)',
               'public.reject_period_adjustment(uuid, text)']) f),
  'S31 RPCs: authenticated only (admin checked inside)');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array[
               'public.profit_period_snapshot(jsonb)',
               'public.profit_reserve_amount(numeric, public.profit_reserve_mode, text)',
               'public.profit_eligibility_rules_valid(jsonb)',
               'public.profit_period_require_admin()',
               'public.profit_sharing_periods_before_update()']) f),
  'internal helpers and trigger functions are not executable by API roles');
select ok(has_table_privilege('authenticated', 'public.profit_sharing_periods', 'select')
  and not has_table_privilege('authenticated', 'public.profit_sharing_periods', 'insert, update, delete, truncate')
  and not has_table_privilege('authenticated', 'public.profit_period_adjustments', 'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.profit_sharing_periods', 'select')
  and not has_table_privilege('anon', 'public.profit_period_adjustments', 'select')
  and not has_table_privilege('service_role', 'public.profit_sharing_periods', 'select'),
  'tables: select for authenticated only (RLS + is_admin decide); no API writes');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('51111111-1111-4111-8111-111111111111', 'pp.admin@example.test'),
  ('51222222-2222-4222-8222-222222222222', 'pp.admin2@example.test'),
  ('51333333-3333-4333-8333-333333333333', 'pp.member@example.test');
update public.profiles set role = 'admin'
 where id in ('51111111-1111-4111-8111-111111111111', '51222222-2222-4222-8222-222222222222');
insert into public.members (id, member_code, full_name, status, date_joined) values
  ('51a00000-0000-4000-8000-00000000000a', 'PPA-9600001', 'Fake PP Member', 'active',
   '2022-01-01'),
  ('51a00000-0000-4000-8000-00000000000b', 'PPB-9600002', 'Fake PP Treasurer', 'active',
   '2022-01-01');
update public.profiles set linked_member_id = '51a00000-0000-4000-8000-00000000000b'
 where id = '51111111-1111-4111-8111-111111111111';
update public.profiles set member_id = '51a00000-0000-4000-8000-00000000000a'
 where id = '51333333-3333-4333-8333-333333333333';
insert into public.financial_accounts (id, name, type) values
  ('51f00000-0000-4000-8000-000000000001', 'Fake PP Cash', 'cash'),
  ('51f00000-0000-4000-8000-000000000002', 'Fake PP Bank', 'bank');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
) values (date '2023-01-01', 'deposit', 'in', 10000000, '51f00000-0000-4000-8000-000000000001',
  'Fake PP opening', '51111111-1111-4111-8111-111111111111', 'approved',
  '51111111-1111-4111-8111-111111111111', now());
-- An approved adjustment row with an income category (S13 permits it): never profit.
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, category,
  recorded_by, approval_status, approved_by, approved_at
) values (date '2023-05-05', 'adjustment', 'in', 3333, '51f00000-0000-4000-8000-000000000001',
  'Fake PP adjustment', 'other_income', '51111111-1111-4111-8111-111111111111', 'approved',
  '51111111-1111-4111-8111-111111111111', now());

set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
create function pg_temp.gt(p_type text, p_cat text, p_amt bigint, p_date date, p_approve boolean)
returns uuid language sql as $$
  select public.record_general_transaction(p_type::public.txn_type, p_cat::public.txn_category,
    p_amt, '51f00000-0000-4000-8000-000000000001', p_date, 'Fake PP ' || p_type, null, p_approve);
$$;
select pg_temp.gt('receipt', 'fee', 100000, '2023-03-01', true);
insert into _ids values ('fee_rev', pg_temp.gt('receipt', 'fee', 50000, '2023-06-01', true));
select pg_temp.gt('receipt', 'penalty', 25050, '2023-04-01', true);
select pg_temp.gt('receipt', 'other_income', 9999, '2023-05-01', true);
select pg_temp.gt('disbursement', 'operating', 30000, '2023-07-01', true);
select pg_temp.gt('disbursement', 'bank_charge', 1500, '2023-08-01', true);
select pg_temp.gt('disbursement', 'other_expense', 4000, '2023-09-01', true);
select pg_temp.gt('withdrawal', 'none', 100000, '2023-10-01', true);
insert into _ids values ('fee_pend', pg_temp.gt('receipt', 'fee', 777, '2023-03-02', false));
insert into _ids values ('disb_rej', pg_temp.gt('disbursement', 'operating', 888, '2023-03-03', false));
select public.reject_transaction((select id from _ids where k = 'disb_rej'), 'Fake: duplicate');
insert into _ids values ('fee24', pg_temp.gt('receipt', 'fee', 200000, '2024-03-01', true));
select public.record_contribution('51a00000-0000-4000-8000-00000000000a', '2023-02-01', 50000,
  'cash', '51f00000-0000-4000-8000-000000000001', null, null);
select public.record_fund_transfer('51f00000-0000-4000-8000-000000000001',
  '51f00000-0000-4000-8000-000000000002', 200000, '2023-03-15', null, 'Fake PP transfer', true);
insert into _ids values ('loan', public.admin_create_loan_application(
  '51a00000-0000-4000-8000-00000000000a', 1000000, 6, 'Fake PP loan'));
reset role;
set local request.jwt.claims = '';
update public.loans
   set status = 'approved', principal_centavos = a.requested_amount_centavos,
       monthly_rate_percent = 5, day_count_convention = 'actual_days_in_month',
       term_months = a.requested_term_months,
       reviewed_by = '51111111-1111-4111-8111-111111111111',
       reviewed_at = timestamptz '2023-01-02 09:00:00+08'
  from _ids i, public.loan_applications a
 where public.loans.id = i.id and i.k = 'loan' and a.id = public.loans.application_id;
-- The 2023 fee reversal is booked on 2024-02-01 (owner insert with an explicit booking date).
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, category,
  recorded_by, approval_status, approved_by, approved_at, reverses_transaction_id
) values (date '2024-02-01', 'reversal', 'out', 50000, '51f00000-0000-4000-8000-000000000001',
  'Fake PP reversal', 'fee', '51111111-1111-4111-8111-111111111111', 'approved',
  '51111111-1111-4111-8111-111111111111', now(), (select id from _ids where k = 'fee_rev'));

set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.release_loan((select id from _ids where k = 'loan'),
  '51f00000-0000-4000-8000-000000000001', date '2023-11-01');
select public.record_loan_repayment((select id from _ids where k = 'loan'), 60000, '2023-12-01',
  'cash', '51f00000-0000-4000-8000-000000000001');
select public.record_loan_repayment((select id from _ids where k = 'loan'), 51097, '2024-01-02',
  'cash', '51f00000-0000-4000-8000-000000000001');

select is((select array_agg(ra.interest_paid_centavos order by r.paid_on)
             from public.repayment_allocations ra join public.loan_repayments r on r.id = ra.repayment_id
            where r.loan_id = (select id from _ids where k = 'loan')),
  array[50000::bigint, 51097], 'fixture: interest paid 500.00 (2023-12-01) and 510.97 (2024-01-02)');

-- ===========================================================================
-- compute_net_profit
-- ===========================================================================
create function pg_temp.np(p_from date, p_to date) returns jsonb
language sql as $$
  select jsonb_object_agg(c.category, c.amount_centavos)
    from public.compute_net_profit(p_from, p_to) c;
$$;

select is((select array_agg(c.category || ':' || c.kind order by ord)
             from public.compute_net_profit('2023-01-01', '2023-12-31')
                  with ordinality c(category, kind, amount_centavos, ord)),
  array['loan_interest:income', 'fee:income', 'penalty:income', 'other_income:income',
        'operating:expense', 'bank_charge:expense', 'other_expense:expense', 'net_profit:total'],
  'one row per D6 category plus a net_profit total, in a fixed order');
select is(pg_temp.np('2023-01-01', '2023-12-31'),
  '{"loan_interest": 50000, "fee": 150000, "penalty": 25050, "other_income": 9999,
    "operating": 30000, "bank_charge": 1500, "other_expense": 4000, "net_profit": 199549}'::jsonb,
  '2023: interest from allocations, approved receipts/disbursements by category; deposits, '
  'withdrawals, contributions, transfers, loan release/principal, adjustment rows, pending and '
  'rejected rows excluded; the later reversal does not touch 2023');
select is(pg_temp.np('2024-01-01', '2024-12-31'),
  '{"loan_interest": 51097, "fee": 150000, "penalty": 0, "other_income": 0,
    "operating": 0, "bank_charge": 0, "other_expense": 0, "net_profit": 201097}'::jsonb,
  '2024: the reversal of a 2023 fee is booked in 2024 (D21) and only there');
select is(pg_temp.np('2023-12-01', '2023-12-01') ->> 'loan_interest', '50000',
  'interest counts by the repayment date (single-day window)');
select is(pg_temp.np('2023-12-02', '2024-01-01') ->> 'net_profit', '0',
  'a window with no bookings is zero');
select is(pg_temp.np('2023-01-01', '2024-12-31') ->> 'net_profit', '400646',
  'both years together = 199,549 + 201,097 exactly');
select is((select pg_typeof(amount_centavos)::text from public.compute_net_profit('2023-01-01', '2023-12-31') limit 1),
  'numeric', 'amounts are exact numeric');
select throws_ok($$select * from public.compute_net_profit('2023-12-31', '2023-01-01')$$,
  '22023', null, 'start after end refused');
select throws_ok($$select * from public.compute_net_profit(null, '2023-01-01')$$,
  '22004', null, 'dates are required');

-- ===========================================================================
-- Periods: create, defaults, overlap, draft edits
-- ===========================================================================
insert into _ids values ('p23', public.create_profit_period(2023));
select is((select row(period_code, name, period_start, period_end, cutoff_date, calculation_date,
                      status::text, basis::text, eligibility_rules, created_by)::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p23')),
  row('PP-2023', 'Financial year 2023', date '2023-01-01', date '2023-12-31', date '2023-12-31',
      date '2023-12-31', 'draft', 'savings_balance_at_cutoff',
      '{"require_active": true, "joined_before": null, "min_eligible_centavos": 1}'::jsonb,
      '51111111-1111-4111-8111-111111111111'::uuid)::text,
  'create_profit_period(year): Jan 1 – Dec 31, cutoff/calculation at the end, default basis and '
  'eligibility rules, draft, created_by = caller');
insert into _ids values ('p24', public.create_profit_period(2024));
insert into _ids values ('p22', public.create_profit_period(2022));
insert into _ids values ('p99', public.create_profit_period(
  null, '2099-01-01', '2099-12-31', '2099-11-30', '2100-01-15', 'Fake future year',
  'average_daily_balance', '{"require_active": false}', 'PP-2099-A'));
select is((select row(period_code, cutoff_date, calculation_date, basis::text,
                      eligibility_rules ->> 'require_active')::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p99')),
  row('PP-2099-A', date '2099-11-30', date '2100-01-15', 'average_daily_balance', 'false')::text,
  'explicit dates, code, basis and rules are kept');

select throws_ok($$select public.create_profit_period(null, '2023-06-01', '2024-05-31', null, null, null, 'savings_balance_at_cutoff', null, 'PP-2023-X')$$,
  '23P01', null, 'an overlapping period is refused');
select throws_ok($$select public.create_profit_period(2023)$$, '23505', null,
  'a duplicate period code is refused');
select throws_ok($$select public.create_profit_period(null, '2021-05-01', '2021-05-01')$$,
  '23514', null, 'period end must be after start');
select throws_ok($$select public.create_profit_period(null, '2021-01-01', '2021-06-30', '2021-07-01')$$,
  '23514', null, 'cutoff must lie within the period');
select throws_ok($$select public.create_profit_period(null, '2021-01-01', '2021-06-30', '2021-06-01', '2021-05-31')$$,
  '23514', null, 'calculation date cannot precede the cutoff');
select throws_ok($$select public.create_profit_period(2021, null, null, null, null, null, 'savings_balance_at_cutoff', '{"bogus": 1}')$$,
  '22023', null, 'unknown eligibility keys are refused');
select throws_ok($$select public.create_profit_period(2021, null, null, null, null, null, 'savings_balance_at_cutoff', '{"min_eligible_centavos": 0}')$$,
  '22023', null, 'min_eligible_centavos must be ≥ 1');
select throws_ok($$select public.create_profit_period(2021, null, null, null, null, null, 'savings_balance_at_cutoff', '{"joined_before": "2021-02-30"}')$$,
  '22023', null, 'joined_before must be a real date');
select throws_ok($$select public.create_profit_period()$$, '22004', null,
  'a year or both dates are required');

select lives_ok($$select public.update_profit_period_draft((select id from _ids where k = 'p23'),
    'Fake FY 2023', null, null, '2023-12-15', '2024-01-10', 'contributions_in_period',
    '{"min_eligible_centavos": 5000, "joined_before": "2023-06-30"}')$$,
  'a draft period can be edited');
select is((select row(name, cutoff_date, calculation_date, basis::text, eligibility_rules)::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p23')),
  row('Fake FY 2023', date '2023-12-15', date '2024-01-10', 'contributions_in_period',
      '{"require_active": true, "joined_before": "2023-06-30", "min_eligible_centavos": 5000}'::jsonb)::text,
  'draft edits are applied (rules merged with defaults)');
select throws_ok($$select public.update_profit_period_draft((select id from _ids where k = 'p24'), null, '2023-12-01')$$,
  '23P01', null, 'a draft edit that would overlap another period is refused');

-- ===========================================================================
-- Stage 1: approve net profit
-- ===========================================================================
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'percent', '10')$$,
  '55000', null, 'the reserve cannot be approved before the net profit (order enforced)');
select throws_ok($$select public.approve_net_profit((select id from _ids where k = 'p99'))$$,
  '55000', null, 'a period that has not ended cannot have its profit approved');
select throws_ok($$select public.approve_net_profit((select id from _ids where k = 'p24'), 101)$$,
  '22023', null, 'an override without a reason is refused');
select throws_ok($$select public.approve_net_profit((select id from _ids where k = 'p24'), 101, E'  \t ')$$,
  '22023', null, 'a whitespace-only override reason is refused');
select throws_ok($$select public.approve_net_profit((select id from _ids where k = 'p24'), null, 'why')$$,
  '22023', null, 'a reason without an override amount is refused');
select throws_ok($$select public.approve_net_profit((select id from _ids where k = 'p24'), 100.5, 'half')$$,
  '22023', null, 'an override must be whole centavos');
select is((select status::text from public.profit_sharing_periods where id = (select id from _ids where k = 'p24')),
  'draft', 'refused approvals leave the period in draft');

select is(public.approve_net_profit((select id from _ids where k = 'p23')), 199549::numeric,
  'approve_net_profit returns the approved net profit (computed, no override)');
select is((select row(status::text, computed_net_profit_centavos, override_net_profit_centavos,
                      override_reason, approved_net_profit_centavos, profit_approved_by,
                      profit_approved_at = now())::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p23')),
  row('profit_approved', 199549::numeric, null::numeric, null::text, 199549::numeric,
      '51111111-1111-4111-8111-111111111111'::uuid, true)::text,
  'the computed net profit is snapshotted and approved by the caller');
select throws_ok($$select public.approve_net_profit((select id from _ids where k = 'p23'))$$,
  '55000', null, 'the net profit cannot be approved twice');
select throws_ok($$select public.update_profit_period_draft((select id from _ids where k = 'p23'), 'Renamed')$$,
  '55000', null, 'an approved period is no longer editable as a draft');

select is(public.approve_net_profit((select id from _ids where k = 'p24'), 101,
    '  Fake: audit correction  '), 101::numeric, 'an override with a reason is approved');
select is((select row(computed_net_profit_centavos, override_net_profit_centavos, override_reason,
                      approved_net_profit_centavos)::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p24')),
  row(201097::numeric, 101::numeric, 'Fake: audit correction', 101::numeric)::text,
  'the override keeps the computed snapshot alongside the trimmed reason');
select is(public.approve_net_profit((select id from _ids where k = 'p22'), -500, 'Fake: loss'),
  -500::numeric, 'a net loss can be approved (override)');

-- ===========================================================================
-- D22: late postings into approved periods — accepted, flagged, counted on the entry date
-- ===========================================================================
-- PP-2025 holds one receipt (66.67) and is approved at 6,667 — the finance-auditor's scenario.
-- A draft period for the current (Manila) year receives the Option A impact.
create temporary table _v (k text primary key, v numeric) on commit drop;
grant select, insert on _v to authenticated, anon;
create function pg_temp.net(p_from date, p_to date) returns numeric
language sql as $$
  select amount_centavos from public.compute_net_profit(p_from, p_to) where category = 'net_profit';
$$;
create function pg_temp.late(p_k text) returns uuid
language sql as $$
  select l.id from public.late_posted_transactions l
   where l.transaction_id = (select id from _ids where k = p_k);
$$;

insert into _ids values ('p25', public.create_profit_period(2025));
insert into _ids values ('pcur', public.create_profit_period(
  extract(year from (now() at time zone 'Asia/Manila'))::integer));
select pg_temp.gt('receipt', 'other_income', 6667, '2025-03-01', true);
select is(public.approve_net_profit((select id from _ids where k = 'p25')), 6667::numeric,
  'PP-2025 approved at 6,667');
insert into _v values
  ('all0', pg_temp.net('2000-01-01', '2999-12-31')),
  ('cur0', (select pg_temp.net(period_start, period_end) from public.profit_sharing_periods
             where id = (select id from _ids where k = 'pcur')));

-- The auditor's probe: an approved receipt back-dated to 2025-05-01 after the approval.
insert into _ids values ('tx_probe', pg_temp.gt('receipt', 'other_income', 777, '2025-05-01', true));
select is((select row(l.status, l.affected_period_id, l.original_txn_date, l.booking_on,
                      l.entered_by, l.entered_by_profile, l.amount_centavos, l.txn_type::text,
                      l.direction::text, l.category::text, l.attributed_period_id)::text
             from public.late_posted_transactions l
            where l.transaction_id = (select id from _ids where k = 'tx_probe')),
  row('flagged', (select id from _ids where k = 'p25'), date '2025-05-01',
      (now() at time zone 'Asia/Manila')::date, '51111111-1111-4111-8111-111111111111',
      '51111111-1111-4111-8111-111111111111'::uuid, 777::bigint, 'receipt', 'in',
      'other_income', (select id from _ids where k = 'pcur'))::text,
  'auditor probe: accepted and flagged automatically (entry date, user, amount, period)');
select is(pg_temp.net('2025-01-01', '2025-12-31'), 6667::numeric,
  'compute_net_profit for PP-2025 no longer moves (6,667 stays)');
select is((select row(computed_net_profit_centavos, approved_net_profit_centavos)::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p25')),
  row(6667::numeric, 6667::numeric)::text, 'the approved PP-2025 snapshot is unchanged');
select is((select pg_temp.net(period_start, period_end) from public.profit_sharing_periods
            where id = (select id from _ids where k = 'pcur')) - (select v from _v where k = 'cur0'),
  777::numeric, 'Option A by default: the late receipt counts in the period of its entry date');

-- Late contribution, repayment, transfer, reversal, and a pending row approved after approval.
select public.record_contribution('51a00000-0000-4000-8000-00000000000a', '2023-06-15', 50000,
  'cash', '51f00000-0000-4000-8000-000000000001', null, null);
select public.record_loan_repayment((select id from _ids where k = 'loan'), 1000, '2024-06-01',
  'cash', '51f00000-0000-4000-8000-000000000001');
select public.record_fund_transfer('51f00000-0000-4000-8000-000000000001',
  '51f00000-0000-4000-8000-000000000002', 100, '2023-06-15', null, 'Fake PP late transfer', true);
select public.approve_transaction((select id from _ids where k = 'fee_pend'));
reset role;
set local request.jwt.claims = '';
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, category,
  recorded_by, approval_status, approved_by, approved_at, reverses_transaction_id
) values (date '2023-07-01', 'reversal', 'out', 200000, '51f00000-0000-4000-8000-000000000001',
  'Fake PP late reversal', 'fee', '51111111-1111-4111-8111-111111111111', 'approved',
  '51111111-1111-4111-8111-111111111111', now(), (select id from _ids where k = 'fee24'));
set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is((select array_agg(l.txn_type::text || '@' || p.period_code order by l.txn_type::text, l.amount_centavos)
             from public.late_posted_transactions l
             join public.profit_sharing_periods p on p.id = l.affected_period_id
            where l.affected_period_id in (select id from _ids where k in ('p23', 'p24'))),
  array['contribution@PP-2023', 'loan_repayment@PP-2024', 'receipt@PP-2023', 'reversal@PP-2023',
        'transfer@PP-2023', 'transfer@PP-2023'],
  'late contribution, repayment, transfer (both legs), reversal and a pending row approved later '
  'are all accepted and flagged');
select is((select interest_paid_centavos from public.repayment_allocations ra
             join public.loan_repayments r on r.id = ra.repayment_id where r.paid_on = '2024-06-01'),
  1000::bigint, 'the late repayment is all interest (1,000)');
select is(array[pg_temp.net('2022-01-01', '2022-12-31'), pg_temp.net('2023-01-01', '2023-12-31'),
                pg_temp.net('2024-01-01', '2024-12-31'), pg_temp.net('2025-01-01', '2025-12-31')],
  array[0, 199549, 201097, 6667]::numeric[],
  'no approved period moves: late interest, fee reversal and approved-later fee stay out');
select is((select pg_temp.net(period_start, period_end) from public.profit_sharing_periods
            where id = (select id from _ids where k = 'pcur')) - (select v from _v where k = 'cur0'),
  (777 + 1000 + 777 - 200000)::numeric,
  'their profit effect lands once, in the entry period (+7.77 +10.00 interest +7.77 −2,000.00)');
select is(pg_temp.net('2000-01-01', '2999-12-31') - (select v from _v where k = 'all0'),
  (777 + 1000 + 777 - 200000)::numeric, 'all-time net moves by exactly the same amount');
select is(pg_temp.net('2000-01-01', '2022-12-31') + pg_temp.net('2023-01-01', '2023-12-31')
          + pg_temp.net('2024-01-01', '2024-12-31') + pg_temp.net('2025-01-01', '2025-12-31')
          + pg_temp.net('2026-01-01', '2999-12-31'),
  pg_temp.net('2000-01-01', '2999-12-31'),
  'no double counting: Σ over disjoint periods = all-time net');
insert into _ids values ('tx_free', pg_temp.gt('receipt', 'fee', 100, '2021-06-15', true));
select is((select count(*)::int from public.late_posted_transactions
            where transaction_id = (select id from _ids where k = 'tx_free')), 0,
  'a posting outside every approved period is not flagged');
select is((select count(*)::int from public.late_posted_transactions l
             join public.financial_transactions t on t.id = l.transaction_id
            where l.original_txn_date <> t.txn_date), 0,
  'the ledger row keeps its original date (flag only, nothing rewritten)');

-- Resolution: Option A
select throws_ok($$select public.resolve_late_posting_current_period(pg_temp.late('tx_probe'), '  ')$$,
  '22023', null, 'a resolution needs a reason');
insert into _ids values ('tx_contrib', (select l.transaction_id from public.late_posted_transactions l
                                          where l.txn_type = 'contribution'));
select is(public.resolve_late_posting_current_period(pg_temp.late('tx_contrib'), 'Fake: keep in current year'),
  (select id from _ids where k = 'pcur'), 'Option A attributes the item to the entry-date period');
select is((select row(status, attributed_period_id, resolved_by, self_resolved, resolution_reason)::text
             from public.late_posted_transactions where id = pg_temp.late('tx_contrib')),
  row('resolved_current_period', (select id from _ids where k = 'pcur'),
      '51111111-1111-4111-8111-111111111111'::uuid, true, 'Fake: keep in current year')::text,
  'Option A recorded with resolver and the D18 self flag');
select throws_ok($$select public.resolve_late_posting_current_period(pg_temp.late('tx_contrib'), 'again')$$,
  '55000', null, 'a resolved item cannot be resolved again');

-- Resolution: Option B requires a reopen
select throws_like($$select public.resolve_late_posting_restate(pg_temp.late('tx_probe'), 'Fake: belongs to 2025')$$,
  '%reopen it through an approved adjustment%', 'Option B is refused while PP-2025 is approved');
insert into _ids values ('adj5', public.request_period_adjustment(
  (select id from _ids where k = 'p25'), 'reopen', 'Fake: late May receipt'));
select public.approve_period_adjustment((select id from _ids where k = 'adj5'));
select is(public.resolve_late_posting_restate(pg_temp.late('tx_probe'), 'Fake: belongs to 2025'),
  (select id from _ids where k = 'p25'), 'after the reopen Option B attributes the item back');
select is(pg_temp.net('2025-01-01', '2025-12-31'), 7444::numeric,
  'restated: the reopened PP-2025 now includes the receipt (6,667 + 777)');
select is((select pg_temp.net(period_start, period_end) from public.profit_sharing_periods
            where id = (select id from _ids where k = 'pcur')) - (select v from _v where k = 'cur0'),
  (1000 + 777 - 200000)::numeric, '… and it left the entry period (still counted exactly once)');
select is(public.approve_net_profit((select id from _ids where k = 'p25')), 7444::numeric,
  're-approval produces the revised net profit');
select is((select original_values ->> 'approved_net_profit_centavos' from public.profit_period_adjustments
            where id = (select id from _ids where k = 'adj5')), '6667',
  'the original approved value stays preserved in the reopen adjustment');
select throws_like($$select public.resolve_late_posting_restate((select l.id from public.late_posted_transactions l where l.txn_type = 'reversal'), 'Fake')$$,
  '%reopen it through an approved adjustment%', 'Option B is refused for an item of a locked period');

-- Immutability (owner included)
reset role;
set local request.jwt.claims = '';
select is(public.profit_period_has_shares((select id from _ids where k = 'p25')), false,
  'S32 hook: no profit shares exist yet');
select throws_ok($$update public.late_posted_transactions set status = 'resolved_restated', attributed_period_id = affected_period_id, resolution_reason = 'x', resolved_by = '51111111-1111-4111-8111-111111111111', resolved_at = now() where id = pg_temp.late('fee_pend')$$,
  '42501', null, 'owner: a late posting changes only through the resolution functions');
select throws_ok($$update public.late_posted_transactions set amount_centavos = 1 where id = pg_temp.late('tx_probe')$$,
  '42501', null, 'owner: a resolved late posting is immutable');
select throws_ok($$delete from public.late_posted_transactions$$, '42501', null,
  'owner: late postings cannot be deleted');
select throws_ok($$insert into public.late_posted_transactions (transaction_id, affected_period_id, original_txn_date, booking_on, entered_by, amount_centavos, txn_type, direction, category) values ((select id from _ids where k = 'tx_free'), (select id from _ids where k = 'p23'), '2021-06-15', '2021-06-15', 'x', 100, 'receipt', 'in', 'fee')$$,
  '42501', null, 'owner: a late posting cannot be fabricated');
select ok((select count(*) filter (where action = 'INSERT') >= 7
                  and count(*) filter (where action = 'UPDATE') >= 2
             from public.audit_logs where table_name = 'public.late_posted_transactions'),
  'late postings and their resolutions are audited');
select has_trigger('public', 'late_posted_transactions', 'audit_log_change',
  'late_posted_transactions is audited');
select ok((select relrowsecurity from pg_class where oid = 'public.late_posted_transactions'::regclass),
  'late_posted_transactions has RLS');
set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is((select row(txn_code is not null, affected_period_code, attributed_period_code,
                      booking_on is not null, can_restate)::text
             from public.late_posted_transaction_details
            where transaction_id = (select id from _ids where k = 'tx_probe')),
  row(true, 'PP-2025', 'PP-2025', true, false)::text,
  'admin: the details view shows codes and whether Option B is possible');

-- ===========================================================================
-- Stage 2: reserve → distributable
-- ===========================================================================
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p22'), 'fixed', '0')$$,
  '55000', null, 'a net loss has no reserve or distributable profit');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'fixed', '199550')$$,
  '22023', null, 'a fixed reserve above the net profit is refused');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'fixed', '10.5')$$,
  '22023', null, 'a fixed reserve is whole centavos');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'fixed', '-1')$$,
  '22023', null, 'a negative fixed reserve is refused');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'percent', '100.0001')$$,
  '22023', null, 'a percent above 100 is refused');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'percent', '-5')$$,
  '22023', null, 'a negative percent is refused');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'percent', '1.23456')$$,
  '22023', null, 'a percent with more than 4 decimals is refused');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'percent', null)$$,
  '22004', null, 'a reserve value is required');

select is(public.approve_reserve((select id from _ids where k = 'p23'), 'percent', '12.50'),
  174605::numeric, 'percent reserve: 12.5% of 199,549 = 24,943.625 → 24,944 (half-up); '
  'distributable 174,605');
select is((select row(status::text, reserve_mode::text, reserve_value, approved_reserve_centavos,
                      distributable_profit_centavos, reserve_approved_by)::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p23')),
  row('reserve_approved', 'percent', '12.5', 24944::numeric, 174605::numeric,
      '51111111-1111-4111-8111-111111111111'::uuid)::text,
  'reserve stage fields recorded (value normalised)');
select is(public.approve_reserve((select id from _ids where k = 'p24'), 'percent', '50'),
  50::numeric, 'percent tie: 50% of 101 = 50.5 → reserve 51 (half-up), distributable 50');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p23'), 'fixed', '0')$$,
  '55000', null, 'the reserve cannot be approved twice');

-- ===========================================================================
-- Stage immutability (owner included)
-- ===========================================================================
reset role;
set local request.jwt.claims = '';
select throws_ok($$update public.profit_sharing_periods set approved_net_profit_centavos = 1 where id = (select id from _ids where k = 'p23')$$,
  '42501', null, 'owner: the approved net profit cannot be changed');
select throws_ok($$update public.profit_sharing_periods set computed_net_profit_centavos = 1 where id = (select id from _ids where k = 'p23')$$,
  '42501', null, 'owner: the computed snapshot cannot be changed');
select throws_ok($$update public.profit_sharing_periods set reserve_value = '13' where id = (select id from _ids where k = 'p23')$$,
  '42501', null, 'owner: the approved reserve cannot be changed');
select throws_ok($$update public.profit_sharing_periods set distributable_profit_centavos = 0 where id = (select id from _ids where k = 'p23')$$,
  '42501', null, 'owner: the distributable profit cannot be changed');
select throws_ok($$update public.profit_sharing_periods set cutoff_date = '2023-12-01' where id = (select id from _ids where k = 'p23')$$,
  '42501', null, 'owner: the configuration of an approved period cannot be changed');
select throws_ok($$update public.profit_sharing_periods set status = 'draft' where id = (select id from _ids where k = 'p23')$$,
  '42501', null, 'owner: an approved period cannot be sent back to draft directly');
select throws_ok($$update public.profit_sharing_periods set status = 'calculated' where id = (select id from _ids where k = 'p23')$$,
  '42501', null, 'owner: later stages are not reachable in S31');
select throws_ok($$update public.profit_sharing_periods set override_net_profit_centavos = 99, override_reason = 'x' where id = (select id from _ids where k = 'p22')$$,
  '42501', null, 'owner: stage-1 fields are immutable in profit_approved too');
select throws_ok($$update public.profit_sharing_periods set period_code = 'PP-2098' where id = (select id from _ids where k = 'p99')$$,
  '42501', null, 'owner: the period code never changes (even in draft)');
select throws_ok($$update public.profit_sharing_periods set status = 'reserve_approved' where id = (select id from _ids where k = 'p99')$$,
  '42501', null, 'owner: stages cannot be skipped');
select throws_ok($$delete from public.profit_sharing_periods where id = (select id from _ids where k = 'p99')$$,
  '42501', null, 'owner: periods cannot be deleted (even drafts)');
select throws_ok($$truncate public.profit_sharing_periods cascade$$, '42501', null,
  'owner: periods cannot be truncated');
select throws_ok($$insert into public.profit_sharing_periods (period_code, name, period_start, period_end, cutoff_date, calculation_date, status, created_by) values ('PP-2020', 'x', '2020-01-01', '2020-12-31', '2020-12-31', '2020-12-31', 'profit_approved', '51111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner: a period is always created as draft');

-- ===========================================================================
-- Adjustments (reopen / restatement)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p23'), 'restatement', '   ', 180000)$$,
  '22023', null, 'an adjustment requires a reason');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p23'), 'rewrite', 'why', 180000)$$,
  '22023', null, 'unknown adjustment kinds are refused');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p99'), 'reopen', 'why')$$,
  '55000', null, 'a draft period is edited directly, not adjusted');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p23'), 'restatement', 'why')$$,
  '22023', null, 'a restatement needs new figures');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p23'), 'reopen', 'why', 1)$$,
  '22023', null, 'a reopen takes no amounts');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p22'), 'restatement', 'why', null, 'fixed', '0')$$,
  '55000', null, 'a reserve that is not yet approved cannot be restated');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p23'), 'restatement', 'why', null, 'percent', '12.5')$$,
  '22023', null, 'a restatement that changes nothing is refused');

insert into _ids values ('adj1', public.request_period_adjustment(
  (select id from _ids where k = 'p23'), 'restatement', 'Fake: late bank statement', 180000));
select is((select row(kind, status, adjustment_centavos, requested_by,
                      original_values ->> 'approved_net_profit_centavos',
                      original_values ->> 'distributable_profit_centavos',
                      restated_values ->> 'approved_net_profit_centavos',
                      restated_values ->> 'approved_reserve_centavos',
                      restated_values ->> 'distributable_profit_centavos',
                      restated_values ->> 'computed_net_profit_centavos')::text
             from public.profit_period_adjustments where id = (select id from _ids where k = 'adj1')),
  row('restatement', 'pending', -19549::numeric, '51111111-1111-4111-8111-111111111111'::uuid,
      '199549', '174605', '180000', '22500', '157500', '199549')::text,
  'restatement request: originals preserved, percent reserve recomputed (12.5% of 180,000), '
  'Δ net −195.49');
select is((select approved_net_profit_centavos from public.profit_sharing_periods
            where id = (select id from _ids where k = 'p23')), 199549::numeric,
  'a pending adjustment changes nothing');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p23'), 'reopen', 'again')$$,
  '55000', null, 'only one pending adjustment per period');

set local request.jwt.claims = '{"sub":"51333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok($$select public.approve_period_adjustment((select id from _ids where k = 'adj1'))$$,
  '42501', null, 'member: cannot approve an adjustment');
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';

select lives_ok($$select public.approve_period_adjustment((select id from _ids where k = 'adj1'))$$,
  'the requesting admin may approve their own adjustment (D18)');
select is((select row(status, approved_by, self_approved)::text from public.profit_period_adjustments
            where id = (select id from _ids where k = 'adj1')),
  row('approved', '51111111-1111-4111-8111-111111111111'::uuid, true)::text,
  'a same-admin approval is flagged self_approved');
select is((select row(status::text, computed_net_profit_centavos, override_net_profit_centavos,
                      approved_net_profit_centavos, approved_reserve_centavos,
                      distributable_profit_centavos, profit_approved_by,
                      override_reason like 'Restated by PA-%: Fake: late bank statement')::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p23')),
  row('reserve_approved', 199549::numeric, 180000::numeric, 180000::numeric, 22500::numeric,
      157500::numeric, '51111111-1111-4111-8111-111111111111'::uuid, true)::text,
  'the approved restatement is applied; the computed snapshot and original approver are kept');
select throws_ok($$select public.approve_period_adjustment((select id from _ids where k = 'adj1'))$$,
  '55000', null, 'an adjustment is approved only once');

-- Reject path, then a fixed-reserve restatement down to a zero distributable.
insert into _ids values ('adj2', public.request_period_adjustment(
  (select id from _ids where k = 'p24'), 'restatement', 'Fake: probe', 500));
select throws_ok($$select public.reject_period_adjustment((select id from _ids where k = 'adj2'), ' ')$$,
  '22023', null, 'a rejection requires a reason');
select lives_ok($$select public.reject_period_adjustment((select id from _ids where k = 'adj2'), 'Fake: not needed')$$,
  'a pending adjustment can be rejected');
select is((select row(a.status, a.rejection_reason, p.approved_net_profit_centavos)::text
             from public.profit_period_adjustments a join public.profit_sharing_periods p on p.id = a.period_id
            where a.id = (select id from _ids where k = 'adj2')),
  row('rejected', 'Fake: not needed', 101::numeric)::text,
  'a rejected adjustment leaves the period unchanged');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p24'), 'restatement', 'why', null, 'fixed', '102')$$,
  '22023', null, 'a restated fixed reserve above the net profit is refused');
insert into _ids values ('adj3', public.request_period_adjustment(
  (select id from _ids where k = 'p24'), 'restatement', 'Fake: keep all', null, 'fixed', '101'));
select is((select adjustment_centavos from public.profit_period_adjustments
            where id = (select id from _ids where k = 'adj3')), 0::numeric,
  'a reserve-only restatement has Δ net profit 0');
select lives_ok($$select public.approve_period_adjustment((select id from _ids where k = 'adj3'))$$,
  'reserve restatement approved');
select is((select row(reserve_mode::text, approved_reserve_centavos, distributable_profit_centavos)::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p24')),
  row('fixed', 101::numeric, 0::numeric)::text,
  'fixed reserve equal to the net profit → distributable exactly 0 (never negative)');

-- Reopen, requested by admin 1 and approved by admin 2 (not self-approved).
insert into _ids values ('adj4', public.request_period_adjustment(
  (select id from _ids where k = 'p23'), 'reopen', 'Fake: wrong cutoff'));
set local request.jwt.claims = '{"sub":"51222222-2222-4222-8222-222222222222","role":"authenticated"}';
select lives_ok($$select public.approve_period_adjustment((select id from _ids where k = 'adj4'))$$,
  'a second admin approves the reopen');
select is((select row(self_approved, adjustment_centavos, original_values ->> 'status',
                      original_values ->> 'approved_net_profit_centavos',
                      restated_values ->> 'status')::text
             from public.profit_period_adjustments where id = (select id from _ids where k = 'adj4')),
  row(false, null::numeric, 'reserve_approved', '180000', 'draft')::text,
  'reopen: not self-approved; original (restated) results preserved; no Δ amount');
select is((select row(status::text, computed_net_profit_centavos, approved_net_profit_centavos,
                      reserve_mode, distributable_profit_centavos, cutoff_date)::text
             from public.profit_sharing_periods where id = (select id from _ids where k = 'p23')),
  row('draft', null::numeric, null::numeric, null::text, null::numeric, date '2023-12-15')::text,
  'reopened period is a draft again with its configuration intact');
select is((select count(*)::int from public.profit_period_adjustments
            where period_id = (select id from _ids where k = 'p23')), 2,
  'the adjustment history of the period is kept');
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('tx_reopened', pg_temp.gt('receipt', 'other_income', 777, '2023-05-01', true));
select is((select count(*)::int from public.late_posted_transactions
            where transaction_id = (select id from _ids where k = 'tx_reopened')), 0,
  'while reopened (draft) a posting dated inside the period is ordinary, not late');
select lives_ok($$select public.approve_net_profit((select id from _ids where k = 'p23'))$$,
  'a reopened period can be approved again (fresh snapshot)');
select is((select computed_net_profit_centavos from public.profit_sharing_periods
            where id = (select id from _ids where k = 'p23')), 200326::numeric,
  're-approval snapshots the books incl. the posting made while reopened (199,549 + 777); '
  'flagged late items stay in their entry period');
insert into _ids values ('tx_after', pg_temp.gt('receipt', 'other_income', 1, '2023-05-02', true));
select is((select affected_period_id from public.late_posted_transactions
            where transaction_id = (select id from _ids where k = 'tx_after')),
  (select id from _ids where k = 'p23'), 'after re-approval a back-dated posting is flagged again');

-- Replaying an old adjustment through the marker is refused (originals no longer match).
reset role;
set local request.jwt.claims = '';
select set_config('app.profit_adjustment', (select id::text from _ids where k = 'adj1'), true);
select throws_ok($$
  update public.profit_sharing_periods set status = 'reserve_approved', reserve_mode = 'percent',
         override_net_profit_centavos = 180000, override_reason = 'replay',
         approved_net_profit_centavos = 180000,
         reserve_value = '12.5', approved_reserve_centavos = 22500,
         distributable_profit_centavos = 157500,
         reserve_approved_by = '51111111-1111-4111-8111-111111111111', reserve_approved_at = now()
   where id = (select id from _ids where k = 'p23')$$,
  '42501', null, 'owner: an adjustment cannot be replayed onto a changed period');
select set_config('app.profit_adjustment', '', true);
select throws_ok($$update public.profit_period_adjustments set reason = 'edited' where id = (select id from _ids where k = 'adj1')$$,
  '42501', null, 'owner: a decided adjustment is immutable');
select throws_ok($$update public.profit_period_adjustments set restated_values = '{}' where id = (select id from _ids where k = 'adj4')$$,
  '42501', null, 'owner: restated values cannot be edited');
select throws_ok($$delete from public.profit_period_adjustments where id = (select id from _ids where k = 'adj2')$$,
  '42501', null, 'owner: adjustments cannot be deleted');
select throws_ok($$truncate public.profit_period_adjustments$$, '42501', null,
  'owner: adjustments cannot be truncated');
select throws_ok($$insert into public.profit_period_adjustments (period_id, kind, reason, original_values, restated_values, adjustment_centavos, status, requested_by, approved_by, approved_at) values ((select id from _ids where k = 'p22'), 'restatement', 'x', '{"a":1}', '{"a":2}', 1, 'approved', '51111111-1111-4111-8111-111111111111', '51111111-1111-4111-8111-111111111111', now())$$,
  '23514', null, 'owner: an adjustment is always requested as pending');

-- ===========================================================================
-- D22 attribution: flag on approval, only to an open period (auditor scenario + edges)
-- ===========================================================================
select is((select array[public.manila_date('2099-12-31 15:59:59.999999+00'),
                        public.manila_date('2099-12-31 16:00:00+00')]),
  array[date '2099-12-31', date '2100-01-01'], 'manila_date: midnight boundary (UTC+8)');
set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('p20', public.create_profit_period(2020));
insert into _ids values ('p21', public.create_profit_period(2021));
select is(public.approve_net_profit((select id from _ids where k = 'p20')), 0::numeric,
  'auditor scenario: PP-2020 approved (0)');
reset role;
-- A pending fee dated 2020-05-01, entered on 2021-06-15 (owner fixture, explicit recorded_at).
with t as (
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, category, recorded_by, recorded_at)
  values (date '2020-05-01', 'receipt', 'in', 5000, '51f00000-0000-4000-8000-000000000001',
    'Fake PP auditor fee', 'fee', '51111111-1111-4111-8111-111111111111',
    timestamptz '2021-06-15 10:00:00+08')
  returning id)
insert into _ids select 'tx_aud', id from t;
-- Two more pending rows: one approved with an explicit approval time inside approved PP-2021,
-- one rejected.
with t as (
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, category, recorded_by)
  values (date '2020-06-01', 'receipt', 'in', 3000, '51f00000-0000-4000-8000-000000000001',
    'Fake PP forward fee', 'fee', '51111111-1111-4111-8111-111111111111')
  returning id)
insert into _ids select 'tx_fwd', id from t;
with t as (
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, category, recorded_by)
  values (date '2020-07-01', 'receipt', 'in', 4000, '51f00000-0000-4000-8000-000000000001',
    'Fake PP rejected fee', 'fee', '51111111-1111-4111-8111-111111111111')
  returning id)
insert into _ids select 'tx_rej2', id from t;
select is((select count(*)::int from public.late_posted_transactions
            where transaction_id in (select id from _ids where k in ('tx_aud', 'tx_fwd', 'tx_rej2'))),
  0, 'pending rows dated in an approved period are not flagged');
set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _v values ('s21', public.approve_net_profit((select id from _ids where k = 'p21')));
select public.reject_transaction((select id from _ids where k = 'tx_rej2'), 'Fake: duplicate');
select is((select count(*)::int from public.late_posted_transactions
            where transaction_id = (select id from _ids where k = 'tx_rej2')), 0,
  'a rejected row is never flagged');
insert into _v values ('cur1', (select pg_temp.net(period_start, period_end)
  from public.profit_sharing_periods where id = (select id from _ids where k = 'pcur')));
select public.approve_transaction((select id from _ids where k = 'tx_aud'));
select is((select row(l.affected_period_id, l.booking_on, l.attributed_period_id)::text
             from public.late_posted_transactions l
            where l.transaction_id = (select id from _ids where k = 'tx_aud')),
  row((select id from _ids where k = 'p20'), (now() at time zone 'Asia/Manila')::date,
      (select id from _ids where k = 'pcur'))::text,
  'auditor scenario: flagged when approved, booked on the approval date, attributed to the open period');
select is(array[pg_temp.net('2020-01-01', '2020-12-31'), pg_temp.net('2021-01-01', '2021-12-31')],
  array[(select approved_net_profit_centavos from public.profit_sharing_periods
          where id = (select id from _ids where k = 'p20')),
        (select approved_net_profit_centavos from public.profit_sharing_periods
          where id = (select id from _ids where k = 'p21'))],
  'auditor scenario: PP-2020 and PP-2021 live figures equal their snapshots');
select is((select pg_temp.net(period_start, period_end) from public.profit_sharing_periods
            where id = (select id from _ids where k = 'pcur')) - (select v from _v where k = 'cur1'),
  5000::numeric, 'auditor scenario: the fee is counted once, in the open period');
reset role;
-- Approved with an approval time inside approved PP-2021 → forward to the next open period.
update public.financial_transactions
   set approval_status = 'approved', approved_by = '51111111-1111-4111-8111-111111111111',
       approved_at = timestamptz '2021-06-15 10:00:00+08'
 where id = (select id from _ids where k = 'tx_fwd');
select is((select row(l.affected_period_id, l.booking_on, l.attributed_period_id)::text
             from public.late_posted_transactions l
            where l.transaction_id = (select id from _ids where k = 'tx_fwd')),
  row((select id from _ids where k = 'p20'), date '2021-06-15',
      (select id from _ids where k = 'pcur'))::text,
  'booking date in an approved period: flagged against PP-2020, attributed forward to the next '
  'open period (never PP-2021)');
select is(pg_temp.net('2021-01-01', '2021-12-31'),
  (select approved_net_profit_centavos from public.profit_sharing_periods
    where id = (select id from _ids where k = 'p21')), 'PP-2021 still equals its snapshot');

-- Manila-midnight edges at the end of draft PP-2099-A (no draft period after it).
create function pg_temp.owner_approved(p_k text, p_date date, p_amt bigint, p_at timestamptz)
returns void language sql as $$
  with t as (
    insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, category, recorded_by, approval_status, approved_by, approved_at)
    values (p_date, 'receipt', 'in', p_amt, '51f00000-0000-4000-8000-000000000001',
      'Fake PP edge', 'other_income', '51111111-1111-4111-8111-111111111111', 'approved',
      '51111111-1111-4111-8111-111111111111', p_at)
    returning id)
  insert into _ids select p_k, id from t;
$$;
select pg_temp.owner_approved('tx_e1', '2023-08-01', 11, '2099-12-31 15:59:59.999999+00');
select pg_temp.owner_approved('tx_e2', '2023-08-02', 22, '2099-12-31 16:00:00+00');
select is((select array_agg(row(l.booking_on, l.attributed_period_id)::text order by l.amount_centavos)
             from public.late_posted_transactions l
            where l.transaction_id in (select id from _ids where k in ('tx_e1', 'tx_e2'))),
  array[row(date '2099-12-31', (select id from _ids where k = 'p99'))::text,
        row(date '2100-01-01', null::uuid)::text],
  '23:59:59.999 Manila books into PP-2099-A; 00:00 Manila the next day has no open period yet '
  '(unassigned)');
select is((select amount_centavos from public.profit_lines(null, null, true)
            where category = 'net_profit'), 22::numeric,
  'the unassigned item is counted only as unassigned');

-- Σ periods + unassigned = all-time net, computed independently from the base tables.
create function pg_temp.all_time() returns numeric language sql as $$
  select coalesce((select sum(case when t.txn_type = 'receipt' then t.amount_centavos
                                   else -t.amount_centavos end)
                     from public.financial_transactions t
                    where t.approval_status = 'approved'
                      and t.txn_type in ('receipt', 'disbursement')), 0)
       - coalesce((select sum(case when o.txn_type = 'receipt' then r.amount_centavos
                                   else -r.amount_centavos end)
                     from public.financial_transactions r
                     join public.financial_transactions o on o.id = r.reverses_transaction_id
                    where r.txn_type = 'reversal' and o.txn_type in ('receipt', 'disbursement')), 0)
       + coalesce((select sum(ra.interest_paid_centavos) from public.repayment_allocations ra), 0);
$$;
create function pg_temp.split_sum() returns numeric language sql as $$
  select coalesce(sum((select c.amount_centavos from public.profit_lines(d.s, d.e, false) c
                        where c.category = 'net_profit')), 0)
         + (select c.amount_centavos from public.profit_lines(null, null, true) c
             where c.category = 'net_profit')
    from (values (date '0001-01-01', date '2019-12-31'), ('2020-01-01', '2020-12-31'),
                 ('2021-01-01', '2021-12-31'), ('2022-01-01', '2022-12-31'),
                 ('2023-01-01', '2023-12-31'), ('2024-01-01', '2024-12-31'),
                 ('2025-01-01', '2025-12-31'), ('2026-01-01', '2099-12-31'),
                 ('2100-01-01', '9999-12-31')) d(s, e);
$$;
select is(pg_temp.split_sum(), pg_temp.all_time(),
  'no double counting: Σ periods + unassigned = all-time net (independent query)');

-- A period created on/after the booking date picks the unassigned item up by date.
set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('p2100', public.create_profit_period(2100));
select is((select attributed_period_id from public.late_posted_transactions
            where transaction_id = (select id from _ids where k = 'tx_e2')),
  (select id from _ids where k = 'p2100'), 'creating PP-2100 assigns the unassigned item');
select is(pg_temp.net('2100-01-01', '2100-12-31'), 22::numeric, '… and PP-2100 now counts it');
reset role;
select is(pg_temp.split_sum(), pg_temp.all_time(), 'Σ periods + unassigned = all-time net (still)');
select is((select amount_centavos from public.profit_lines(null, null, true)
            where category = 'net_profit'), 0::numeric, 'nothing is unassigned any more');

-- Option A refuses a target period that is no longer open.
update public.profit_sharing_periods
   set status = 'profit_approved', computed_net_profit_centavos = 0,
       approved_net_profit_centavos = 0,
       profit_approved_by = '51111111-1111-4111-8111-111111111111', profit_approved_at = now()
 where id = (select id from _ids where k = 'p99');
set local role authenticated;
set local request.jwt.claims = '{"sub":"51111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_like($$select public.resolve_late_posting_current_period(pg_temp.late('tx_e1'), 'Fake')$$,
  'target period PP-2099-A is profit_approved%', 'Option A refuses an approved target period');
select is(public.resolve_late_posting_current_period(pg_temp.late('tx_fwd'), 'Fake: forward'),
  (select id from _ids where k = 'pcur'), 'Option A accepts an open target period');
select is((select count(*)::int from public.compute_unassigned_late_profit()), 8,
  'admin: compute_unassigned_late_profit returns the 8 lines');
reset role;

-- ===========================================================================
-- Audit
-- ===========================================================================
select ok((select count(*) >= 6 from public.audit_logs
            where table_name = 'public.profit_sharing_periods'
              and record_id = (select id::text from _ids where k = 'p23')
              and actor_id is not null),
  'every period change is audited with the acting admin');
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.profit_period_adjustments'
              and record_id in (select id::text from _ids where k in ('adj1', 'adj2', 'adj3', 'adj4'))),
  8, 'each adjustment request and decision is audited (4 inserts + 4 decisions)');
select is((select l.actor_id from public.audit_logs l
            where l.table_name = 'public.profit_period_adjustments' and l.action = 'UPDATE'
              and l.record_id = (select id::text from _ids where k = 'adj4')),
  '51222222-2222-4222-8222-222222222222'::uuid, 'the approving admin is recorded in the audit log');
select ok((select bool_or(l.changed_fields @> array['status', 'approved_net_profit_centavos'])
             from public.audit_logs l
            where l.table_name = 'public.profit_sharing_periods' and l.action = 'UPDATE'
              and l.record_id = (select id::text from _ids where k = 'p23')),
  'the audit log records which stage fields changed');

-- ===========================================================================
-- Member / anon denied
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"51333333-3333-4333-8333-333333333333","role":"authenticated"}';
select is((select count(*)::int from public.profit_sharing_periods), 0, 'member: sees no periods');
select is((select count(*)::int from public.profit_period_adjustments), 0,
  'member: sees no adjustments');
select throws_ok($$select * from public.compute_net_profit('2023-01-01', '2023-12-31')$$,
  '42501', null, 'member: cannot compute the net profit');
select throws_ok($$select public.create_profit_period(2019)$$, '42501', null,
  'member: cannot create a period');
select throws_ok($$select public.update_profit_period_draft((select id from _ids where k = 'p99'), 'x')$$,
  '42501', null, 'member: cannot edit a period');
select throws_ok($$select public.approve_net_profit((select id from _ids where k = 'p99'))$$,
  '42501', null, 'member: cannot approve a net profit');
select throws_ok($$select public.approve_reserve((select id from _ids where k = 'p22'), 'fixed', '0')$$,
  '42501', null, 'member: cannot approve a reserve');
select throws_ok($$select public.request_period_adjustment((select id from _ids where k = 'p24'), 'reopen', 'x')$$,
  '42501', null, 'member: cannot request an adjustment');
select throws_ok($$select public.reject_period_adjustment((select id from _ids where k = 'adj1'), 'x')$$,
  '42501', null, 'member: cannot reject an adjustment');
select throws_ok($$update public.profit_sharing_periods set name = 'x'$$, '42501', null,
  'member: no direct table writes');
select is((select count(*)::int from public.late_posted_transactions), 0,
  'member: sees no late postings');
select is((select count(*)::int from public.late_posted_transaction_details), 0,
  'member: the late-posting view is empty');
select throws_ok($$select public.resolve_late_posting_current_period(pg_temp.late('tx_after'), 'x')$$,
  '42501', null, 'member: cannot resolve a late posting (Option A)');
select throws_ok($$select public.resolve_late_posting_restate(pg_temp.late('tx_after'), 'x')$$,
  '42501', null, 'member: cannot resolve a late posting (Option B)');
reset role;

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.profit_sharing_periods$$, '42501', null,
  'anon: cannot read periods');
select throws_ok($$select count(*) from public.profit_period_adjustments$$, '42501', null,
  'anon: cannot read adjustments');
select throws_ok($$select count(*) from public.late_posted_transaction_details$$, '42501', null,
  'anon: cannot read late postings');
select throws_ok($$select public.resolve_late_posting_current_period(gen_random_uuid(), 'x')$$,
  '42501', null, 'anon: cannot resolve late postings');
select throws_ok($$select * from public.compute_net_profit('2023-01-01', '2023-12-31')$$,
  '42501', null, 'anon: cannot compute the net profit');
select throws_ok($$select public.create_profit_period(2019)$$, '42501', null,
  'anon: cannot create a period');
select throws_ok($$select public.approve_net_profit((select id from _ids where k = 'p99'))$$,
  '42501', null, 'anon: cannot approve a net profit');
reset role;

select * from finish();
rollback;
