-- S23 · Loan repayments: exact accrual (D14/D15), interest-first allocation (D3), one-transaction
-- posting (ledger receipt + repayment + allocation + loan_state + status), member submissions
-- with zero effect, admin verify/reject, golden replay of docs/fixtures/loan-golden.json.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end. Code sequences only lose numbers (gaps); no setval.
--
-- Fixture dates after today (F2 in 2028, F3's 2027 posting) are replayed through the internal
-- posting function public.loan_post_repayment(), which takes "today" as a parameter (the API
-- entry points pass today in Asia/Manila); F2's release is staged as the owner like S22's tests.
begin;
-- S33a (D26): test-only clock so the owner-staged 2028 golden fixture F2 is not "future".
set local app.manila_today_override = '2030-12-31';

select plan(135);

-- ===========================================================================
-- Golden expectations (hard-coded from docs/fixtures/loan-golden.json; the Vitest cross-check
-- src/features/loans/repayment-golden.test.ts parses THIS block and compares it with the TS
-- engine and the fixture file). amount 0 = interest posting without payment (statement).
-- ===========================================================================
create temporary table _golden (
  fixture text not null,
  seq integer not null,
  paid_on date not null,
  amount bigint not null,
  interest_posted bigint not null,
  interest_paid bigint not null,
  principal_paid bigint not null,
  unpaid_after bigint not null,
  principal_after bigint not null,
  carry_num numeric not null,
  carry_den numeric not null,
  primary key (fixture, seq)
) on commit drop;
-- golden:begin
insert into _golden values
  ('F1', 1, '2026-02-15', 200000, 52419, 52419, 147581, 0, 852419, 11, 31),
  ('F1', 2, '2026-03-15', 300000, 40559, 40559, 259441, 0, 592978, 1, 1240),
  ('F1', 3, '2026-04-10', 30000, 25154, 25154, 4846, 0, 588132, -51, 200),
  ('F1', 4, '2026-05-20', 626740, 38608, 38608, 588132, 0, 0, -47, 200),
  ('F2', 1, '2028-02-29', 10000, 24944, 10000, 0, 14944, 500000, 344, 899),
  ('F2', 2, '2028-04-15', 50000, 37529, 50000, 0, 2473, 500000, 11, 93),
  ('F2', 3, '2028-04-15', 100000, 0, 2473, 97527, 0, 402473, 11, 93),
  ('F2', 4, '2028-06-01', 0, 30856, 0, 0, 30856, 402473, 1183, 3100),
  ('F3', 1, '2027-01-04', 0, 43903, 0, 0, 43903, 300000, 7, 31);
-- golden:end
grant select on _golden to authenticated;

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_table('public', 'loan_repayments', 'loan_repayments exists');
select columns_are('public', 'loan_repayments',
  array['id', 'repayment_code', 'loan_id', 'member_id', 'paid_on', 'amount_centavos',
        'payment_method', 'account_id', 'reference_no', 'status', 'verified_by', 'verified_at',
        'remarks', 'ledger_transaction_id', 'submission_id', 'posting_seq', 'recorded_by',
        'created_at'],
  'loan_repayments columns');
select col_type_is('public', 'loan_repayments', 'amount_centavos', 'bigint',
  'repayment amount is bigint centavos (D1)');
select has_table('public', 'repayment_allocations', 'repayment_allocations exists');
select columns_are('public', 'repayment_allocations',
  array['repayment_id', 'loan_id', 'interest_posted_centavos', 'interest_paid_centavos',
        'principal_paid_centavos', 'unpaid_interest_after', 'principal_after', 'carry_num',
        'carry_den', 'accrued_from', 'accrued_to', 'days', 'created_at'],
  'repayment_allocations columns');
select col_is_pk('public', 'repayment_allocations', 'repayment_id',
  'one allocation per repayment');
select has_table('public', 'loan_repayment_submissions', 'loan_repayment_submissions exists');
select columns_are('public', 'loan_repayment_submissions',
  array['id', 'submission_code', 'loan_id', 'member_id', 'amount_centavos', 'paid_on',
        'payment_method', 'reference_no', 'account_hint', 'member_note', 'receipt_path',
        'status', 'reviewed_by', 'reviewed_at', 'review_remarks', 'repayment_id',
        'submitted_by', 'submitted_at'],
  'loan_repayment_submissions columns');
select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.loan_repayments'::regclass,
                          'public.repayment_allocations'::regclass,
                          'public.loan_repayment_submissions'::regclass)),
  'RLS enabled on all three new tables');
select has_trigger('public', 'loan_repayments', 'audit_log_change', 'repayments are audited');
select has_trigger('public', 'repayment_allocations', 'audit_log_change',
  'allocations are audited');
select has_trigger('public', 'loan_repayment_submissions', 'audit_log_change',
  'submissions are audited');
select ok((select bool_and(prosecdef) from pg_proc
            where oid in (
              'public.record_loan_repayment(uuid, bigint, date, public.payment_method, uuid, text, text)'::regprocedure,
              'public.submit_loan_repayment(uuid, bigint, date, public.payment_method, text, uuid, text, text)'::regprocedure,
              'public.verify_loan_repayment_submission(uuid, uuid, date, text)'::regprocedure,
              'public.reject_loan_repayment_submission(uuid, text)'::regprocedure)),
  'the four entry points are SECURITY DEFINER');
select is((select count(*)::int from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('round_half_up', 'loans_accrue_exact', 'loans_compute_payment',
                'loan_posting_active', 'loan_post_repayment', 'record_loan_repayment',
                'submit_loan_repayment', 'verify_loan_repayment_submission',
                'reject_loan_repayment_submission', 'loan_repayment_rows_immutable',
                'loan_repayments_before_insert', 'repayment_allocations_before_insert',
                'loan_state_guard', 'loans_repayment_status_guard',
                'financial_transactions_loan_repayment_guard',
                'financial_transactions_check_loan_repayment_link',
                'loan_repayments_check_allocated', 'repayment_allocations_check_applied',
                'loan_repayment_submissions_before_insert',
                'loan_repayment_submissions_before_update',
                'payment_submissions_receipt_single_use')
              and p.proconfig @> array['search_path=""']),
  21, 'every S23 function pins search_path to empty');
select ok(has_function_privilege('authenticated',
    'public.record_loan_repayment(uuid, bigint, date, public.payment_method, uuid, text, text)',
    'execute')
  and has_function_privilege('authenticated',
    'public.submit_loan_repayment(uuid, bigint, date, public.payment_method, text, uuid, text, text)',
    'execute')
  and has_function_privilege('authenticated',
    'public.verify_loan_repayment_submission(uuid, uuid, date, text)', 'execute')
  and has_function_privilege('authenticated',
    'public.reject_loan_repayment_submission(uuid, text)', 'execute'),
  'authenticated may execute the entry points (role checks inside)');
select ok(not has_function_privilege('anon',
    'public.record_loan_repayment(uuid, bigint, date, public.payment_method, uuid, text, text)',
    'execute')
  and not has_function_privilege('anon',
    'public.submit_loan_repayment(uuid, bigint, date, public.payment_method, text, uuid, text, text)',
    'execute')
  and not has_function_privilege('anon',
    'public.verify_loan_repayment_submission(uuid, uuid, date, text)', 'execute')
  and not has_function_privilege('service_role',
    'public.record_loan_repayment(uuid, bigint, date, public.payment_method, uuid, text, text)',
    'execute'),
  'anon / service_role may not execute the entry points');
select ok(not has_function_privilege('authenticated',
    'public.loan_post_repayment(uuid, uuid, bigint, date, public.payment_method, uuid, text, text, uuid, date)',
    'execute')
  and not has_function_privilege('authenticated',
    'public.loans_accrue_exact(bigint, numeric, date, date, text)', 'execute')
  and not has_function_privilege('authenticated',
    'public.loans_compute_payment(bigint, bigint, numeric, numeric, date, date, bigint, numeric, text)',
    'execute')
  and not has_function_privilege('authenticated', 'public.round_half_up(numeric, numeric)',
    'execute')
  and not has_function_privilege('service_role',
    'public.loan_post_repayment(uuid, uuid, bigint, date, public.payment_method, uuid, text, text, uuid, date)',
    'execute'),
  'internal posting / accrual functions are not callable by API roles');
select ok(not has_table_privilege('authenticated', 'public.loan_repayments',
    'insert, update, delete, truncate')
  and not has_table_privilege('authenticated', 'public.repayment_allocations',
    'insert, update, delete, truncate')
  and not has_table_privilege('authenticated', 'public.loan_repayment_submissions',
    'insert, update, delete, truncate')
  and not has_table_privilege('service_role', 'public.loan_repayments',
    'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.repayment_allocations', 'select'),
  'no API writes on the new tables; anon cannot read');

-- ===========================================================================
-- Exact accrual & rounding (= src/lib/loans worked examples, interest.ts header)
-- ===========================================================================
select is((select row(num, den)::text from public.loans_accrue_exact(1000000, 5.0000,
            date '2026-01-15', date '2026-02-15', 'actual_days_in_month')),
  '(1625000,31)', 'actual_days_in_month: 52,419 + 11/31 centavos');
select is((select row(num, den)::text from public.loans_accrue_exact(1000000, 5.0000,
            date '2026-01-15', date '2026-02-15', 'actual_365')),
  '(3720000,73)', 'actual_365: 50,958 + 330/365 centavos');
select is((select row(num, den)::text from public.loans_accrue_exact(1000000, 5.0000,
            date '2026-01-15', date '2026-02-15', 'thirty_day')),
  '(155000,3)', 'thirty_day: 51,666 + 2/3 centavos');
select is((select row(num, den)::text from public.loans_accrue_exact(1000000, 5.0000,
            date '2028-02-01', date '2028-03-01', 'actual_days_in_month')),
  '(50000,1)', 'a full (leap) calendar month earns exactly the monthly rate');
select is((select row(num, den)::text from public.loans_accrue_exact(123457, 2.5,
            date '2026-03-03', date '2026-03-03', 'actual_365')),
  '(0,1)', 'from = to accrues 0/1');
select is((select row(num, den)::text from public.loans_accrue_exact(1, 0.0001,
            date '2026-01-31', date '2026-02-02', 'actual_days_in_month')),
  '(59,868000000)', 'tiny principal/rate stays exact and reduced (1/31 + 1/28 of 1e-6)');
select throws_ok($$select * from public.loans_accrue_exact(100, 5, date '2026-02-02',
    date '2026-02-01', 'thirty_day')$$, '22023', null, 'a reversed range is rejected');
select throws_ok($$select * from public.loans_accrue_exact(100, 5, date '2026-02-01',
    date '2026-02-02', 'actual_360')$$, '22023', null, 'an unknown convention is rejected');
select is(array[public.round_half_up(5, 2), public.round_half_up(-5, 2),
                public.round_half_up(4, 3), public.round_half_up(5, 3),
                public.round_half_up(7, -3), public.round_half_up(0, 9)],
  array[3, -3, 1, 2, -2, 0]::numeric[], 'round_half_up: ties away from zero, exact');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('d1111111-1111-4111-8111-111111111111', 'rp.admin.a@example.test'),
  ('d3333333-3333-4333-8333-333333333333', 'rp.member.x@example.test'),
  ('d4444444-4444-4444-8444-444444444444', 'rp.member.y@example.test'),
  ('d5555555-5555-4555-8555-555555555555', 'rp.member.z@example.test');
update public.profiles set role = 'admin' where id = 'd1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status) values
  ('da000000-0000-4000-8000-00000000000a', 'RPA-9300001', 'Fake Repay Admin Person', 'active'),
  ('dc000000-0000-4000-8000-00000000000c', 'RPX-9300003', 'Fake Repay Member X', 'active'),
  ('dd000000-0000-4000-8000-00000000000d', 'RPY-9300004', 'Fake Repay Member Y', 'active'),
  ('de000000-0000-4000-8000-00000000000e', 'RPZ-9300005', 'Fake Repay Member Z', 'inactive');
update public.profiles set member_id = 'dc000000-0000-4000-8000-00000000000c'
 where id = 'd3333333-3333-4333-8333-333333333333';
update public.profiles set member_id = 'dd000000-0000-4000-8000-00000000000d'
 where id = 'd4444444-4444-4444-8444-444444444444';
update public.profiles set member_id = 'de000000-0000-4000-8000-00000000000e'
 where id = 'd5555555-5555-4555-8555-555555555555';
update public.profiles set linked_member_id = 'da000000-0000-4000-8000-00000000000a'
 where id = 'd1111111-1111-4111-8111-111111111111';

insert into public.financial_accounts (id, name, type) values
  ('df000000-0000-4000-8000-000000000001', 'Fake Repay Vault', 'cash'),
  ('df000000-0000-4000-8000-000000000002', 'Fake Repay Closed', 'bank');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
) values (date '2020-01-01', 'deposit', 'in', 100000000, 'df000000-0000-4000-8000-000000000001',
  'Fake opening balance', 'd1111111-1111-4111-8111-111111111111', 'approved',
  'd1111111-1111-4111-8111-111111111111', now());
update public.financial_accounts set is_active = false
 where id = 'df000000-0000-4000-8000-000000000002';

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon, service_role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids
select k, public.admin_create_loan_application(m::uuid, amt, term, 'Fake repayment fixture')
  from (values
    ('f1', 'dc000000-0000-4000-8000-00000000000c', 1000000::bigint, 4),
    ('f2', 'dc000000-0000-4000-8000-00000000000c', 500000::bigint, 5),
    ('f3', 'dd000000-0000-4000-8000-00000000000d', 300000::bigint, 2),
    ('g', 'dc000000-0000-4000-8000-00000000000c', 100000::bigint, 3),
    ('p', 'dc000000-0000-4000-8000-00000000000c', 100000::bigint, 3),
    ('h', 'dc000000-0000-4000-8000-00000000000c', 100000::bigint, 1)
  ) as v(k, m, amt, term);
-- g: approved and released today through the app path.
select public.approve_loan((select id from _ids where k = 'g'), 100000, '5', null, null);
select public.release_loan((select id from _ids where k = 'g'),
  'df000000-0000-4000-8000-000000000001');
select public.approve_loan((select id from _ids where k = 'h'), 100000, '5', null, null);
select public.release_loan((select id from _ids where k = 'h'),
  'df000000-0000-4000-8000-000000000001');
reset role;
set local request.jwt.claims = '';

-- f1 / f2 (rate 5) and f3 (rate 10): approved as owner with an early review date so the
-- fixture release dates are allowed (the release date may not precede the approval date).
update public.loans
   set status = 'approved', principal_centavos = a.requested_amount_centavos,
       monthly_rate_percent = case when i.k = 'f3' then 10 else 5 end,
       day_count_convention = 'actual_days_in_month', term_months = a.requested_term_months,
       reviewed_by = 'd1111111-1111-4111-8111-111111111111',
       reviewed_at = timestamptz '2026-01-10 09:00:00+08'
  from _ids i, public.loan_applications a
 where public.loans.id = i.id and i.k in ('f1', 'f2', 'f3')
   and a.id = public.loans.application_id;

set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.release_loan((select id from _ids where k = 'f1'),
  'df000000-0000-4000-8000-000000000001', date '2026-01-15');
select public.release_loan((select id from _ids where k = 'f3'),
  'df000000-0000-4000-8000-000000000001', date '2026-11-20');
reset role;
set local request.jwt.claims = '';

-- f2: released on 2028-01-31 (a future date), staged as the owner exactly like release_loan.
update public.loans
   set status = 'released', loan_date = date '2028-01-31', due_date = date '2028-06-30',
       released_by = 'd1111111-1111-4111-8111-111111111111', released_at = now()
 where id = (select id from _ids where k = 'f2');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, category,
  recorded_by, member_id, approval_status, approved_by, approved_at, source_table, source_id
) values (date '2028-01-31', 'loan_release', 'out', 500000,
  'df000000-0000-4000-8000-000000000001', 'Fake staged release F2', 'none',
  'd1111111-1111-4111-8111-111111111111', 'dc000000-0000-4000-8000-00000000000c', 'approved',
  'd1111111-1111-4111-8111-111111111111', now(), 'public.loans', (select id from _ids where k = 'f2'));
insert into public.loan_reminder_schedule (loan_id, installment_no, due_date)
select (select id from _ids where k = 'f2'), n, (date '2028-01-31' + make_interval(months => n))::date
  from generate_series(1, 5) as n;
insert into public.loan_state (loan_id, principal_outstanding_centavos, unpaid_interest_centavos,
  interest_carry_num, interest_carry_den, accrued_from)
values ((select id from _ids where k = 'f2'), 500000, 0, 0, 1, date '2028-01-31');
update public.loans set status = 'active' where id = (select id from _ids where k = 'f2');

create temporary table _snap (k text primary key, v numeric not null) on commit drop;
grant select, insert, update on _snap to authenticated;
insert into _snap values
  ('vault0', (select balance_centavos from public.account_balances
               where account_id = 'df000000-0000-4000-8000-000000000001')),
  ('ledger0', (select count(*) from public.financial_transactions));

-- ===========================================================================
-- Who may call
-- ===========================================================================
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'g'), 100,
    current_date, 'cash', 'df000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'anon cannot record a repayment');
select throws_ok($$select public.submit_loan_repayment((select id from _ids where k = 'g'), 100,
    current_date, 'cash')$$,
  '42501', null, 'anon cannot submit a repayment');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"d3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'g'), 100,
    current_date, 'cash', 'df000000-0000-4000-8000-000000000001')$$,
  '42501', 'only administrators can record loan repayments',
  'a member cannot record a repayment (even on their own loan)');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- F1 · golden replay through record_loan_repayment() (admin, verified immediately)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('f1r1', public.record_loan_repayment((select id from _ids where k = 'f1'),
  200000, date '2026-02-15', 'cash', 'df000000-0000-4000-8000-000000000001', 'OR-F1-1', null));
insert into _snap values ('vault1', (select balance_centavos from public.account_balances
                                      where account_id = 'df000000-0000-4000-8000-000000000001'));
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'f1'), 1,
    date '2026-02-14', 'cash', 'df000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'a payment dated before the last posting date is refused (no back-dating)');
insert into _ids values ('f1r2', public.record_loan_repayment((select id from _ids where k = 'f1'),
  300000, date '2026-03-15', 'bank_transfer', 'df000000-0000-4000-8000-000000000001', null, null));
insert into _ids values ('f1r3', public.record_loan_repayment((select id from _ids where k = 'f1'),
  30000, date '2026-04-10', 'e_wallet', 'df000000-0000-4000-8000-000000000001', null, null));
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'f1'),
    626741, date '2026-05-20', 'cash', 'df000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'overpayment by 1 centavo is rejected (D3)');
insert into _ids values ('f1r4', public.record_loan_repayment((select id from _ids where k = 'f1'),
  626740, date '2026-05-20', 'cash', 'df000000-0000-4000-8000-000000000001', null, 'Payoff'));
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'f1'), 1,
    date '2026-05-20', 'cash', 'df000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'a fully paid loan accepts no further payment');
reset role;
set local request.jwt.claims = '';

select results_eq(
  $$select r.posting_seq, r.paid_on, r.amount_centavos, a.interest_posted_centavos,
           a.interest_paid_centavos, a.principal_paid_centavos, a.unpaid_interest_after,
           a.principal_after, a.carry_num, a.carry_den
      from public.loan_repayments r
      join public.repayment_allocations a on a.repayment_id = r.id
     where r.loan_id = (select id from _ids where k = 'f1')
     order by r.posting_seq$$,
  $$select seq, paid_on, amount, interest_posted, interest_paid, principal_paid, unpaid_after,
           principal_after, carry_num, carry_den
      from _golden where fixture = 'F1' order by seq$$,
  'F1: every allocation field equals the golden fixture (incl. carry)');
select results_eq(
  $$select a.accrued_from, a.accrued_to, a.days from public.repayment_allocations a
      join public.loan_repayments r on r.id = a.repayment_id
     where r.loan_id = (select id from _ids where k = 'f1') order by r.posting_seq$$,
  $$values (date '2026-01-15', date '2026-02-15', 31), (date '2026-02-15', date '2026-03-15', 28),
           (date '2026-03-15', date '2026-04-10', 26), (date '2026-04-10', date '2026-05-20', 40)$$,
  'F1: accrual windows [previous posting, payment date) and day counts');
select is((select row(principal_outstanding_centavos, unpaid_interest_centavos, interest_carry_num,
                      interest_carry_den, accrued_from)::text
             from public.loan_state where loan_id = (select id from _ids where k = 'f1')),
  '(0,0,-47,200,2026-05-20)', 'F1: final state = fixture (principal 0, unpaid 0, carry -47/200)');
select is((select status::text from public.loans where id = (select id from _ids where k = 'f1')),
  'fully_paid', 'F1: exact payoff → fully_paid');
select is((select a.interest_paid_centavos from public.repayment_allocations a
            where a.repayment_id = (select id from _ids where k = 'f1r1')), 52419::bigint,
  'interest first: the first payment pays the posted interest before principal');

-- Ledger: one approved receipt per repayment, exactly the amount, into the fund location.
select results_eq(
  $$select t.txn_type::text, t.direction::text, t.approval_status::text, t.category::text,
           t.amount_centavos, t.txn_date, t.member_id, t.account_id
      from public.financial_transactions t
     where t.source_table = 'public.loan_repayments'
       and t.source_id = (select id from _ids where k = 'f1r1')$$,
  $$values ('loan_repayment', 'in', 'approved', 'none', 200000::bigint, date '2026-02-15',
            'dc000000-0000-4000-8000-00000000000c'::uuid,
            'df000000-0000-4000-8000-000000000001'::uuid)$$,
  'F1 #1 posted exactly one approved loan_repayment receipt (category none) of the amount');
select is((select r.ledger_transaction_id from public.loan_repayments r
            where r.id = (select id from _ids where k = 'f1r1')),
  (select t.id from public.financial_transactions t
    where t.source_id = (select id from _ids where k = 'f1r1')),
  'the repayment links its ledger row');
select is((select v from _snap where k = 'vault1') - (select v from _snap where k = 'vault0'),
  200000::numeric, 'the fund balance increased by exactly the repayment amount');
select is((select r.repayment_code ~ '^RP-[0-9]{6}$' and r.status = 'verified'
                  and r.verified_by = 'd1111111-1111-4111-8111-111111111111'
                  and r.recorded_by = r.verified_by and r.posting_seq = 1
             from public.loan_repayments r where r.id = (select id from _ids where k = 'f1r1')),
  true, 'repayment code RP-…, verified by the recording admin, posting_seq 1');

-- ===========================================================================
-- F2 · golden replay (payment below interest, two payments the same day, leap February)
-- ===========================================================================
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids
select 'f2r' || g.seq, public.loan_post_repayment('d1111111-1111-4111-8111-111111111111',
    (select id from _ids where k = 'f2'), g.amount, g.paid_on, 'cash',
    'df000000-0000-4000-8000-000000000001', null, null, null, date '2028-12-31')
  from _golden g where g.fixture = 'F2' and g.seq = 1;
select is((select row(principal_paid_centavos, principal_after, unpaid_interest_after)::text
             from public.repayment_allocations
            where repayment_id = (select id from _ids where k = 'f2r1')),
  '(0,500000,14944)',
  'a payment below the interest leaves principal unchanged and carries the unpaid interest');
select is((select status::text from public.loans where id = (select id from _ids where k = 'f2')),
  'partially_paid', 'active → partially_paid after a payment that does not clear the loan');
insert into _ids
select 'f2r' || g.seq, public.loan_post_repayment('d1111111-1111-4111-8111-111111111111',
    (select id from _ids where k = 'f2'), g.amount, g.paid_on, 'cash',
    'df000000-0000-4000-8000-000000000001', null, null, null, date '2028-12-31')
  from _golden g where g.fixture = 'F2' and g.seq = 2;
insert into _ids
select 'f2r' || g.seq, public.loan_post_repayment('d1111111-1111-4111-8111-111111111111',
    (select id from _ids where k = 'f2'), g.amount, g.paid_on, 'cash',
    'df000000-0000-4000-8000-000000000001', null, null, null, date '2028-12-31')
  from _golden g where g.fixture = 'F2' and g.seq = 3;
select is((select row(days, interest_posted_centavos)::text from public.repayment_allocations
            where repayment_id = (select id from _ids where k = 'f2r3')),
  '(0,0)', 'a second payment on the same day accrues 0 days and posts 0 interest');
select results_eq(
  $$select r.posting_seq, r.paid_on, r.amount_centavos, a.interest_posted_centavos,
           a.interest_paid_centavos, a.principal_paid_centavos, a.unpaid_interest_after,
           a.principal_after, a.carry_num, a.carry_den
      from public.loan_repayments r
      join public.repayment_allocations a on a.repayment_id = r.id
     where r.loan_id = (select id from _ids where k = 'f2')
     order by r.posting_seq$$,
  $$select seq, paid_on, amount, interest_posted, interest_paid, principal_paid, unpaid_after,
           principal_after, carry_num, carry_den
      from _golden where fixture = 'F2' and amount > 0 order by seq$$,
  'F2: every allocation field equals the golden fixture (incl. carry)');
-- F2 #4 is a statement posting (no payment): computed from the stored state.
select results_eq(
  $$select c.interest_posted, c.interest_paid, c.principal_paid, c.unpaid_interest_after,
           c.principal_after, c.carry_num, c.carry_den
      from public.loan_state s
      join public.loans l on l.id = s.loan_id,
      lateral public.loans_compute_payment(s.principal_outstanding_centavos,
        s.unpaid_interest_centavos, s.interest_carry_num, s.interest_carry_den, s.accrued_from,
        date '2028-06-01', 0, l.monthly_rate_percent, l.day_count_convention) c
     where s.loan_id = (select id from _ids where k = 'f2')$$,
  $$select interest_posted, interest_paid, principal_paid, unpaid_after, principal_after,
           carry_num, carry_den from _golden where fixture = 'F2' and seq = 4$$,
  'F2 #4: the statement posting from the stored state equals the fixture');
select throws_ok($$select public.loan_post_repayment('d1111111-1111-4111-8111-111111111111',
    (select id from _ids where k = 'f2'), 433330, date '2028-06-01', 'cash',
    'df000000-0000-4000-8000-000000000001', null, null, null, date '2028-12-31')$$,
  '22023', null, 'F2: paying the payoff quote + 1 centavo is rejected');
insert into _ids values ('f2r4', public.loan_post_repayment('d1111111-1111-4111-8111-111111111111',
  (select id from _ids where k = 'f2'), 433329, date '2028-06-01', 'cash',
  'df000000-0000-4000-8000-000000000001', null, null, null, date '2028-12-31'));
select is((select row(interest_posted_centavos, interest_paid_centavos, principal_paid_centavos,
                      unpaid_interest_after, principal_after, carry_num, carry_den)::text
             from public.repayment_allocations
            where repayment_id = (select id from _ids where k = 'f2r4')),
  '(30856,30856,402473,0,0,1183,3100)',
  'F2: paying the fixture payoff quote 433,329 clears the loan exactly');
select is((select status::text from public.loans where id = (select id from _ids where k = 'f2')),
  'fully_paid', 'F2: partially_paid → fully_paid on the exact payoff');
select throws_ok($$select public.loan_post_repayment('d1111111-1111-4111-8111-111111111111',
    (select id from _ids where k = 'f2'), 10, date '2028-12-31', 'cash',
    'df000000-0000-4000-8000-000000000001', null, null, null, date '2029-01-01')$$,
  '22023', null, 'F2: no payment after fully_paid');
select throws_ok($$select public.loan_post_repayment('d1111111-1111-4111-8111-111111111111',
    (select id from _ids where k = 'g'), 10, date '2030-01-02', 'cash',
    'df000000-0000-4000-8000-000000000001', null, null, null, date '2030-01-01')$$,
  '22023', 'the payment date cannot be in the future', 'the posting date may not exceed today');
select throws_ok($$select public.loan_post_repayment('d3333333-3333-4333-8333-333333333333',
    (select id from _ids where k = 'g'), 10, current_date, 'cash',
    'df000000-0000-4000-8000-000000000001', null, null, null, current_date)$$,
  '42501', null, 'the internal posting refuses a non-admin actor');
set local request.jwt.claims = '';

-- ===========================================================================
-- F3 · rate 10 (approved at 10%): statement posting + payoff
-- ===========================================================================
select is((select monthly_rate_percent from public.loans where id = (select id from _ids where k = 'f3')),
  10.0000::numeric(7, 4), 'F3 loan is approved at rate 10');
select results_eq(
  $$select c.interest_posted, c.interest_paid, c.principal_paid, c.unpaid_interest_after,
           c.principal_after, c.carry_num, c.carry_den
      from public.loan_state s
      join public.loans l on l.id = s.loan_id,
      lateral public.loans_compute_payment(s.principal_outstanding_centavos,
        s.unpaid_interest_centavos, s.interest_carry_num, s.interest_carry_den, s.accrued_from,
        date '2027-01-04', 0, l.monthly_rate_percent, l.day_count_convention) c
     where s.loan_id = (select id from _ids where k = 'f3')$$,
  $$select interest_posted, interest_paid, principal_paid, unpaid_after, principal_after,
           carry_num, carry_den from _golden where fixture = 'F3' and seq = 1$$,
  'F3: 45 days at 10% from the release state equals the fixture (43,903, carry 7/31)');
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('f3r1', public.loan_post_repayment('d1111111-1111-4111-8111-111111111111',
  (select id from _ids where k = 'f3'), 343903, date '2027-01-04', 'cash',
  'df000000-0000-4000-8000-000000000001', null, null, null, date '2027-12-31'));
set local request.jwt.claims = '';
select is((select row(interest_posted_centavos, interest_paid_centavos, principal_paid_centavos,
                      unpaid_interest_after, principal_after, carry_num, carry_den, days)::text
             from public.repayment_allocations
            where repayment_id = (select id from _ids where k = 'f3r1')),
  '(43903,43903,300000,0,0,7,31,45)', 'F3: the payoff quote 343,903 clears the loan exactly');
select is((select status::text from public.loans where id = (select id from _ids where k = 'f3')),
  'fully_paid', 'F3: active → fully_paid on the exact payoff');

-- ===========================================================================
-- Other admin-path rules (loan g, released today)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'g'), 100,
    ((now() at time zone 'Asia/Manila')::date + 1), 'cash',
    'df000000-0000-4000-8000-000000000001')$$,
  '22023', 'the payment date cannot be in the future', 'a future payment date is refused');
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'g'), 0,
    (now() at time zone 'Asia/Manila')::date, 'cash', 'df000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'a zero amount is refused');
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'g'),
    100000000000001, (now() at time zone 'Asia/Manila')::date, 'cash',
    'df000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'an amount above 1e14 centavos is refused');
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'g'), 100,
    (now() at time zone 'Asia/Manila')::date, 'cash', 'df000000-0000-4000-8000-000000000002')$$,
  '22023', 'choose an active fund location', 'an inactive fund location is refused');
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'p'), 100,
    (now() at time zone 'Asia/Manila')::date, 'cash', 'df000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'a pending (unreleased) loan cannot be repaid');
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'g'),
    100001, (now() at time zone 'Asia/Manila')::date, 'cash',
    'df000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'on the release day the payoff is the principal: principal + 1 is rejected');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- Member submissions: pending, zero effect (snapshot), verify / reject once
-- ===========================================================================
create temporary table _before on commit drop as
select (select count(*) from public.financial_transactions) as ledger_rows,
       (select balance_centavos from public.account_balances
         where account_id = 'df000000-0000-4000-8000-000000000001') as vault,
       (select count(*) from public.loan_repayments) as repayments,
       (select count(*) from public.repayment_allocations) as allocations,
       (select row(s.*)::text from public.loan_state s
         where s.loan_id = (select id from _ids where k = 'g')) as g_state,
       (select status::text from public.loans where id = (select id from _ids where k = 'g'))
         as g_status;

set local role authenticated;
set local request.jwt.claims = '{"sub":"d3333333-3333-4333-8333-333333333333","role":"authenticated"}';
insert into _ids values ('s1', public.submit_loan_repayment((select id from _ids where k = 'g'),
  5000, (now() at time zone 'Asia/Manila')::date, 'e_wallet', ' GC-123 ',
  'df000000-0000-4000-8000-000000000001', ' paid via e-wallet ', null));
insert into _ids values ('s2', public.submit_loan_repayment((select id from _ids where k = 'g'),
  7000, (now() at time zone 'Asia/Manila')::date, 'cash', null, null, null, null));
insert into _ids values ('s3', public.submit_loan_repayment((select id from _ids where k = 'g'),
  2000, (now() at time zone 'Asia/Manila')::date, 'cash', null, null, null, null));
select throws_ok($$select public.submit_loan_repayment((select id from _ids where k = 'p'), 100,
    (now() at time zone 'Asia/Manila')::date, 'cash')$$,
  '22023', null, 'a member cannot submit a repayment for an unreleased loan');
select throws_ok($$select public.submit_loan_repayment((select id from _ids where k = 'g'), 100,
    (now() at time zone 'Asia/Manila')::date + 1, 'cash')$$,
  '22023', null, 'a member cannot submit a future payment date');
select throws_ok($$select public.submit_loan_repayment((select id from _ids where k = 'g'), 0,
    (now() at time zone 'Asia/Manila')::date, 'cash')$$,
  '22023', null, 'a member cannot submit a zero amount');
select throws_ok($$select public.submit_loan_repayment((select id from _ids where k = 'g'), 100,
    (now() at time zone 'Asia/Manila')::date, 'cash', null, null, null,
    'd4444444-4444-4444-8444-444444444444/00000000-0000-4000-8000-000000000000.png')$$,
  '42501', null, 'a receipt outside the caller''s own folder is refused');
select throws_ok($$select public.submit_loan_repayment((select id from _ids where k = 'g'), 100,
    (now() at time zone 'Asia/Manila')::date, 'cash', null, null, null,
    'd3333333-3333-4333-8333-333333333333/00000000-0000-4000-8000-000000000000.png')$$,
  '22023', 'receipt not found; upload it first', 'a receipt that was not uploaded is refused');
select throws_ok($$select public.verify_loan_repayment_submission((select id from _ids where k = 's1'))$$,
  '42501', null, 'a member cannot verify a submission');
select throws_ok($$select public.reject_loan_repayment_submission((select id from _ids where k = 's1'), 'x')$$,
  '42501', null, 'a member cannot reject a submission');
select is((select count(*)::int from public.loan_repayment_submissions), 3,
  'member X reads their own three submissions');
select ok((select bool_and(member_id = 'dc000000-0000-4000-8000-00000000000c')
             from public.loan_repayments)
          and (select count(*) from public.loan_repayments) = 8,
  'member X reads exactly their own eight repayments (F1 four + F2 four)');
select ok((select count(*) from public.repayment_allocations) = 8
          and (select bool_and(loan_id in (select id from _ids where k in ('f1', 'f2')))
                 from public.repayment_allocations),
  'member X reads only the allocations of their own loans');

set local request.jwt.claims = '{"sub":"d4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select throws_ok($$select public.submit_loan_repayment((select id from _ids where k = 'g'), 100,
    (now() at time zone 'Asia/Manila')::date, 'cash')$$,
  '22023', 'loan not found', 'member Y cannot submit a repayment for member X''s loan');
select is((select count(*)::int from public.loan_repayment_submissions), 0,
  'member Y cannot see member X''s submissions');
select ok((select count(*) from public.loan_repayments) = 1
          and (select bool_and(member_id = 'dd000000-0000-4000-8000-00000000000d')
                 from public.loan_repayments),
  'member Y sees only their own repayment (F3), none of member X''s');
select ok((select count(*) from public.repayment_allocations) = 1
          and (select bool_and(loan_id = (select id from _ids where k = 'f3'))
                 from public.repayment_allocations),
  'member Y sees only their own allocation, none of member X''s');

set local request.jwt.claims = '{"sub":"d5555555-5555-4555-8555-555555555555","role":"authenticated"}';
select throws_ok($$select public.submit_loan_repayment((select id from _ids where k = 'g'), 100,
    (now() at time zone 'Asia/Manila')::date, 'cash')$$,
  '42501', null, 'an inactive member cannot submit');
reset role;
set local request.jwt.claims = '';

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.loan_repayments$$, '42501', null,
  'anon cannot read repayments');
select throws_ok($$select count(*) from public.loan_repayment_submissions$$, '42501', null,
  'anon cannot read submissions');
select throws_ok($$select public.verify_loan_repayment_submission((select id from _ids where k = 's1'))$$,
  '42501', null, 'anon cannot verify a submission');
reset role;
set local request.jwt.claims = '';

select is((select row(status::text, member_id, amount_centavos, reference_no, member_note,
                      repayment_id is null, submission_code ~ '^RS-[0-9]{6}$')::text
             from public.loan_repayment_submissions where id = (select id from _ids where k = 's1')),
  (select row('pending', 'dc000000-0000-4000-8000-00000000000c'::uuid, 5000::bigint, 'GC-123',
              'paid via e-wallet', true, true)::text),
  'a submission is pending, for the caller''s member, trimmed, unlinked, code RS-…');
select is((select row(f.ledger_rows, f.vault, f.repayments, f.allocations, f.g_state, f.g_status)::text
             from (select (select count(*) from public.financial_transactions) as ledger_rows,
                          (select balance_centavos from public.account_balances
                            where account_id = 'df000000-0000-4000-8000-000000000001') as vault,
                          (select count(*) from public.loan_repayments) as repayments,
                          (select count(*) from public.repayment_allocations) as allocations,
                          (select row(s.*)::text from public.loan_state s
                            where s.loan_id = (select id from _ids where k = 'g')) as g_state,
                          (select status::text from public.loans
                            where id = (select id from _ids where k = 'g')) as g_status) f),
  (select row(b.ledger_rows, b.vault, b.repayments, b.allocations, b.g_state, b.g_status)::text
     from _before b),
  'pending submissions have ZERO effect: ledger, fund balance, repayments, allocations, state, status');

set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('s1r', public.verify_loan_repayment_submission((select id from _ids where k = 's1')));
select throws_ok($$select public.verify_loan_repayment_submission((select id from _ids where k = 's1'))$$,
  '55000', null, 'a verified submission cannot be verified again');
select throws_ok($$select public.reject_loan_repayment_submission((select id from _ids where k = 's1'), 'late')$$,
  '55000', null, 'a verified submission cannot be rejected');
select throws_ok($$select public.verify_loan_repayment_submission((select id from _ids where k = 's2'))$$,
  '22004', null, 'verifying without a fund location (no hint) is refused');
select throws_ok($$select public.reject_loan_repayment_submission((select id from _ids where k = 's2'), '   ')$$,
  '22004', null, 'rejecting needs remarks');
select lives_ok($$select public.reject_loan_repayment_submission((select id from _ids where k = 's2'),
    'Fake: no such payment received')$$, 'an admin rejects a pending submission');
select throws_ok($$select public.reject_loan_repayment_submission((select id from _ids where k = 's2'), 'again')$$,
  '55000', null, 'a rejected submission cannot be rejected again');
select throws_ok($$select public.verify_loan_repayment_submission((select id from _ids where k = 's2'),
    'df000000-0000-4000-8000-000000000001')$$,
  '55000', null, 'a rejected submission cannot be verified');
select throws_ok($$select public.verify_loan_repayment_submission((select id from _ids where k = 's3'),
    'df000000-0000-4000-8000-000000000001', (now() at time zone 'Asia/Manila')::date + 1)$$,
  '22023', null, 'the verify date override is bounded by today');
insert into _ids values ('s3r', public.verify_loan_repayment_submission((select id from _ids where k = 's3'),
  'df000000-0000-4000-8000-000000000001', null, 'Fake: received in cash'));
reset role;
set local request.jwt.claims = '';

select is((select row(s.status::text, s.repayment_id = (select id from _ids where k = 's1r'),
                      s.reviewed_by)::text
             from public.loan_repayment_submissions s where s.id = (select id from _ids where k = 's1')),
  (select row('verified', true, 'd1111111-1111-4111-8111-111111111111'::uuid)::text),
  'the verified submission links its repayment and reviewer');
select is((select row(r.submission_id = (select id from _ids where k = 's1'), r.amount_centavos,
                      r.paid_on = (now() at time zone 'Asia/Manila')::date, r.account_id,
                      r.payment_method::text, r.reference_no, r.posting_seq)::text
             from public.loan_repayments r where r.id = (select id from _ids where k = 's1r')),
  (select row(true, 5000::bigint, true, 'df000000-0000-4000-8000-000000000001'::uuid, 'e_wallet',
              'GC-123', 1)::text),
  'verify posts the submission amount/method/reference, fund location = hint, date = paid_on');
select is((select row(interest_posted_centavos, interest_paid_centavos, principal_paid_centavos,
                      principal_after, days)::text
             from public.repayment_allocations where repayment_id = (select id from _ids where k = 's1r')),
  '(0,0,5000,95000,0)', 'g on the release day: 0 days, no interest, all to principal');
select is((select row(s.principal_outstanding_centavos, s.unpaid_interest_centavos,
                      s.accrued_from = (now() at time zone 'Asia/Manila')::date)::text
             from public.loan_state s where s.loan_id = (select id from _ids where k = 'g')),
  '(93000,0,t)', 'loan_state advanced by both verified submissions (5,000 + 2,000)');
select is((select status::text from public.loans where id = (select id from _ids where k = 'g')),
  'partially_paid', 'g: active → partially_paid');
select is((select status::text from public.loan_repayment_submissions
            where id = (select id from _ids where k = 's2')),
  'rejected', 'the rejected submission stays rejected');
select is((select count(*)::int from public.loan_repayments r
            where r.submission_id = (select id from _ids where k = 's2')), 0,
  'a rejected submission posts nothing');
select is((select balance_centavos from public.account_balances
            where account_id = 'df000000-0000-4000-8000-000000000001') - (select vault from _before),
  7000::numeric, 'the fund balance grew by exactly the two verified submissions (5,000 + 2,000)');

-- ===========================================================================
-- Owner-level guards (as postgres: every trigger fires for the table owner)
-- ===========================================================================
select throws_ok($$update public.loan_state set unpaid_interest_centavos = unpaid_interest_centavos + 1
    where loan_id = (select id from _ids where k = 'g')$$,
  '42501', null, 'loan_state cannot be changed outside the repayment functions, even as owner');
select throws_ok($$update public.loan_state set accrued_from = accrued_from
    where loan_id = (select id from _ids where k = 'g')$$,
  '42501', null, 'not even a no-op state update is allowed outside the functions');
select set_config('app.loan_posting', (select id::text from _ids where k = 'g'), true);
select throws_ok($$update public.loan_state set principal_outstanding_centavos = 1
    where loan_id = (select id from _ids where k = 'g')$$,
  '23514', null, 'with the marker forged, the state still must equal a NEW allocation''s result');
select throws_ok($$insert into public.repayment_allocations (repayment_id, loan_id,
      interest_posted_centavos, interest_paid_centavos, principal_paid_centavos,
      unpaid_interest_after, principal_after, carry_num, carry_den, accrued_from, accrued_to, days)
    values ((select id from _ids where k = 's3r'), (select id from _ids where k = 'g'), 0, 0, 1, 0,
      92999, 0, 1, current_date, current_date, 0)$$,
  '23514', null, 'a repayment cannot get a second allocation (even with the marker)');
select throws_ok($$insert into public.loan_repayments (loan_id, member_id, paid_on, amount_centavos,
      payment_method, account_id, verified_by, ledger_transaction_id, posting_seq, recorded_by)
    values ((select id from _ids where k = 'g'), 'dc000000-0000-4000-8000-00000000000c',
      current_date, 1, 'cash', 'df000000-0000-4000-8000-000000000001',
      'd1111111-1111-4111-8111-111111111111',
      (select ledger_transaction_id from public.loan_repayments
        where id = (select id from _ids where k = 's1r')), 3,
      'd1111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'a repayment without its own ledger receipt is refused (even with the marker)');
select set_config('app.loan_posting', '', true);
select throws_ok($$insert into public.repayment_allocations (repayment_id, loan_id,
      interest_posted_centavos, interest_paid_centavos, principal_paid_centavos,
      unpaid_interest_after, principal_after, carry_num, carry_den, accrued_from, accrued_to, days)
    values ((select id from _ids where k = 's1r'), (select id from _ids where k = 'g'), 0, 0, 1, 0,
      92999, 0, 1, current_date, current_date, 0)$$,
  '42501', null, 'allocations cannot be inserted outside the functions');
select throws_ok($$insert into public.loan_repayments (loan_id, member_id, paid_on, amount_centavos,
      payment_method, account_id, verified_by, ledger_transaction_id, posting_seq, recorded_by)
    values ((select id from _ids where k = 'g'), 'dc000000-0000-4000-8000-00000000000c',
      current_date, 1, 'cash', 'df000000-0000-4000-8000-000000000001',
      'd1111111-1111-4111-8111-111111111111', gen_random_uuid(), 3,
      'd1111111-1111-4111-8111-111111111111')$$,
  '42501', null, 'repayments cannot be inserted outside the functions');
select throws_ok($$update public.loan_repayments set amount_centavos = 1
    where id = (select id from _ids where k = 'f1r1')$$,
  '42501', null, 'a repayment is immutable');
select throws_ok($$delete from public.loan_repayments where id = (select id from _ids where k = 'f1r1')$$,
  '42501', null, 'a repayment cannot be deleted');
select throws_ok($$update public.repayment_allocations set interest_paid_centavos = 0
    where repayment_id = (select id from _ids where k = 'f1r1')$$,
  '42501', null, 'an allocation is immutable');
select throws_ok($$delete from public.repayment_allocations
    where repayment_id = (select id from _ids where k = 'f1r1')$$,
  '42501', null, 'an allocation cannot be deleted');
select throws_ok($$delete from public.loan_repayment_submissions
    where id = (select id from _ids where k = 's2')$$,
  '42501', null, 'a submission cannot be deleted');
select throws_ok($$update public.loan_repayment_submissions set amount_centavos = 1
    where id = (select id from _ids where k = 's1')$$,
  '42501', null, 'a reviewed submission cannot be changed');
select throws_ok($$insert into public.loan_repayment_submissions (loan_id, member_id,
      amount_centavos, paid_on, payment_method, status, submitted_by, reviewed_by, reviewed_at,
      review_remarks)
    values ((select id from _ids where k = 'g'), 'dc000000-0000-4000-8000-00000000000c', 1,
      current_date, 'cash', 'rejected', 'd3333333-3333-4333-8333-333333333333',
      'd1111111-1111-4111-8111-111111111111', now(), 'x')$$,
  '42501', null, 'a submission is always inserted pending');
select throws_ok($$insert into public.loan_repayment_submissions (loan_id, member_id,
      amount_centavos, paid_on, payment_method, submitted_by)
    values ((select id from _ids where k = 'g'), 'dc000000-0000-4000-8000-00000000000c', 1,
      current_date, 'cash', 'd4444444-4444-4444-8444-444444444444')$$,
  '42501', null, 'a submission is submitted by the borrower''s own profile');
select throws_ok($$update public.loans set status = 'fully_paid'
    where id = (select id from _ids where k = 'g')$$,
  '42501', null, 'a loan cannot be marked fully_paid outside a clearing repayment');
select throws_ok($$update public.loans set status = 'partially_paid'
    where id = (select id from _ids where k = 'h')$$,
  '42501', null, 'a released loan without any repayment cannot be marked partially_paid');
select throws_ok($$update public.loans set status = 'partially_paid'
    where id = (select id from _ids where k = 'f3')$$,
  '23514', null, 'fully_paid is terminal');

-- Ledger: loan_repayment is reserved; repayments cannot be reversed.
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.record_transaction(current_date, 'loan_repayment', 'in', 100,
    'df000000-0000-4000-8000-000000000001', 'Fake manual repayment', null, 'none',
    'dc000000-0000-4000-8000-00000000000c', true)$$,
  '23514', null, 'record_transaction() cannot post a loan_repayment row');
select throws_ok($$select public.reverse_transaction((select ledger_transaction_id
      from public.loan_repayments where id = (select id from _ids where k = 'f1r1')), 'Fake undo')$$,
  '55000', null, 'reverse_transaction() on a loan repayment ledger row is rejected');
reset role;
set local request.jwt.claims = '';
select throws_ok($$insert into public.financial_transactions (txn_date, txn_type, direction,
      amount_centavos, account_id, description, category, recorded_by, member_id,
      approval_status, approved_by, approved_at, source_table, source_id)
    values (current_date, 'loan_repayment', 'in', 100, 'df000000-0000-4000-8000-000000000001',
      'Fake owner repayment', 'none', 'd1111111-1111-4111-8111-111111111111',
      'dc000000-0000-4000-8000-00000000000c', 'approved', 'd1111111-1111-4111-8111-111111111111',
      now(), 'public.loan_repayments', gen_random_uuid())$$,
  '42501', null, 'an owner cannot post a loan_repayment ledger row outside a posting');
select throws_ok($$insert into public.financial_transactions (txn_date, txn_type, direction,
      amount_centavos, account_id, description, category, recorded_by, member_id,
      approval_status, approved_by, approved_at, source_table, source_id)
    values (current_date, 'receipt', 'in', 100, 'df000000-0000-4000-8000-000000000001',
      'Fake sourced receipt', 'none', 'd1111111-1111-4111-8111-111111111111', null,
      'approved', 'd1111111-1111-4111-8111-111111111111', now(), 'public.loan_repayments',
      gen_random_uuid())$$,
  '23514', null, 'only loan_repayment rows may have source public.loan_repayments');

-- ===========================================================================
-- State = replay of the posted repayments; audit
-- ===========================================================================
select is((select count(*)::int from public.loan_state s
            join lateral (select a.* from public.repayment_allocations a
                            join public.loan_repayments r on r.id = a.repayment_id
                           where a.loan_id = s.loan_id order by r.posting_seq desc limit 1) a on true
           where s.loan_id in (select id from _ids)
             and (s.principal_outstanding_centavos, s.unpaid_interest_centavos,
                  s.interest_carry_num, s.interest_carry_den, s.accrued_from)
               = (a.principal_after, a.unpaid_interest_after, a.carry_num, a.carry_den,
                  a.accrued_to)), 4,
  'every repaid loan''s state equals its latest allocation (f1, f2, f3, g)');
select is((select sum(a.interest_paid_centavos + a.principal_paid_centavos)
             from public.repayment_allocations a where a.loan_id in (select id from _ids)),
  (select sum(r.amount_centavos) from public.loan_repayments r
    where r.loan_id in (select id from _ids)),
  'Σ interest paid + Σ principal paid = Σ repayments');
select is((select sum(r.amount_centavos)::numeric from public.loan_repayments r
            where r.loan_id in (select id from _ids)),
  (select sum(t.amount_centavos)::numeric from public.financial_transactions t
    where t.txn_type = 'loan_repayment'
      and t.source_id in (select r.id from public.loan_repayments r
                           where r.loan_id in (select id from _ids))),
  'Σ repayments = Σ loan_repayment ledger receipts');

select ok(exists (select 1 from public.audit_logs l
   where l.table_name = 'public.loan_repayments' and l.action = 'INSERT'
     and l.record_id = (select id::text from _ids where k = 'f1r1')
     and l.actor_id = 'd1111111-1111-4111-8111-111111111111'),
  'the repayment insert is audited with the admin as actor');
select ok(exists (select 1 from public.audit_logs l
   where l.table_name = 'public.repayment_allocations' and l.action = 'INSERT'
     and l.record_id = (select id::text from _ids where k = 'f1r1')),
  'the allocation insert is audited');
select is((select count(*)::int from public.audit_logs l
   where l.table_name = 'public.loan_state' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'f1')), 4,
  'each of the four F1 state advances is audited');
select ok(exists (select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'f1')
     and l.new_data ->> 'status' = 'fully_paid'),
  'the fully_paid transition is audited');
select ok(exists (select 1 from public.audit_logs l
   where l.table_name = 'public.loan_repayment_submissions' and l.action = 'INSERT'
     and l.record_id = (select id::text from _ids where k = 's1'))
  and exists (select 1 from public.audit_logs l
   where l.table_name = 'public.loan_repayment_submissions' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 's2')
     and l.new_data ->> 'status' = 'rejected'),
  'submission insert and review are audited');
select ok(exists (select 1 from public.audit_logs l
   where l.table_name = 'public.financial_transactions' and l.action = 'INSERT'
     and l.new_data ->> 'txn_type' = 'loan_repayment'
     and l.new_data ->> 'source_id' = (select id::text from _ids where k = 'f1r1')),
  'the ledger receipt insert is audited');

-- Every commit-time check is satisfied by the function paths (and the staged F2 release).
select lives_ok($$set constraints all immediate$$,
  'deferred link / allocation / state checks pass after the repayment functions');
-- (TRUNCATE needs no pending trigger events, so these run right after the immediate check.)
select throws_ok($$truncate public.repayment_allocations$$, '42501', null,
  'allocations cannot be truncated');
select throws_ok($$truncate public.loan_repayments cascade$$, '42501', null,
  'repayments cannot be truncated');
select throws_ok($$truncate public.loan_repayment_submissions cascade$$, '42501', null,
  'submissions cannot be truncated');
set constraints all deferred;

-- An orphan loan_repayment ledger row (marker forged by the owner) cannot commit.
select set_config('app.loan_posting', (select id::text from _ids where k = 'g'), true);
insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
  account_id, description, category, recorded_by, member_id, approval_status, approved_by,
  approved_at, source_table, source_id)
values (current_date, 'loan_repayment', 'in', 100, 'df000000-0000-4000-8000-000000000001',
  'Fake orphan repayment', 'none', 'd1111111-1111-4111-8111-111111111111',
  'dc000000-0000-4000-8000-00000000000c', 'approved', 'd1111111-1111-4111-8111-111111111111',
  now(), 'public.loan_repayments', gen_random_uuid());
select set_config('app.loan_posting', '', true);
select throws_ok($$set constraints public.financial_transactions_loan_repayment_link immediate$$,
  '23503', null, 'an orphan loan_repayment ledger row cannot commit');
set constraints all deferred;

select * from finish();
rollback;
