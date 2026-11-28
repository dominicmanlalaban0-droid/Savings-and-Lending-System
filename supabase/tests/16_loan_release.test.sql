-- S22 · Loan release: one transaction (ledger outflow + loan date + reminder schedule + interest
-- state + approved → released → active), D12 overdraft guard, D18 self-release controls.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end. Code sequences only lose numbers (gaps); no setval.
begin;

select plan(120);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_table('public', 'loan_reminder_schedule', 'loan_reminder_schedule exists');
select columns_are('public', 'loan_reminder_schedule',
  array['loan_id', 'installment_no', 'due_date', 'created_at'],
  'loan_reminder_schedule columns: reminder dates only, no amounts (D2 revised)');
select col_is_pk('public', 'loan_reminder_schedule', array['loan_id', 'installment_no'],
  'reminder primary key is (loan_id, installment_no)');
select fk_ok('public', 'loan_reminder_schedule', 'loan_id', 'public', 'loans', 'id',
  'reminders reference loans');
select has_table('public', 'loan_state', 'loan_state exists');
select columns_are('public', 'loan_state',
  array['loan_id', 'principal_outstanding_centavos', 'unpaid_interest_centavos',
        'interest_carry_num', 'interest_carry_den', 'accrued_from', 'updated_at'],
  'loan_state columns (S19 LoanState)');
select col_is_pk('public', 'loan_state', 'loan_id', 'one state row per loan');
select col_type_is('public', 'loan_state', 'principal_outstanding_centavos', 'bigint',
  'outstanding principal is bigint centavos (D1)');
select col_type_is('public', 'loan_state', 'unpaid_interest_centavos', 'bigint',
  'unpaid interest is bigint centavos (D1)');
select has_column('public', 'loans', 'self_released', 'loans.self_released exists');
select col_not_null('public', 'loans', 'self_released', 'self_released is not null');
select col_default_is('public', 'loans', 'self_released', 'false', 'self_released defaults false');
select has_column('public', 'loan_details', 'self_released', 'loan_details exposes self_released');
select has_column('public', 'loan_details', 'next_reminder_date',
  'loan_details exposes next_reminder_date');
select ok((select reloptions @> array['security_invoker=true'] from pg_class
            where oid = 'public.loan_details'::regclass),
  'loan_details is still security_invoker');
select ok((select relrowsecurity from pg_class where oid = 'public.loan_reminder_schedule'::regclass)
  and (select relrowsecurity from pg_class where oid = 'public.loan_state'::regclass),
  'RLS enabled on both new tables');
select has_trigger('public', 'loan_reminder_schedule', 'audit_log_change', 'reminders are audited');
select has_trigger('public', 'loan_state', 'audit_log_change', 'loan state is audited');
select is_definer('public', 'release_loan', array['uuid', 'uuid', 'date', 'text', 'text'],
  'release_loan is SECURITY DEFINER');
select is((select count(*)::int from pg_proc
            where oid in ('public.release_loan(uuid, uuid, date, text, text)'::regprocedure,
                          'public.loans_self_released_guard()'::regprocedure,
                          'public.loan_reminder_schedule_before_insert()'::regprocedure,
                          'public.loan_release_rows_immutable()'::regprocedure,
                          'public.loan_state_guard()'::regprocedure,
                          'public.financial_transactions_loan_release_guard()'::regprocedure,
                          'public.financial_transactions_check_loan_release_link()'::regprocedure,
                          'public.loans_check_release_complete()'::regprocedure)
              and proconfig @> array['search_path=""']),
  8, 'every S22 function pins search_path to empty');
select ok(has_function_privilege('authenticated',
    'public.release_loan(uuid, uuid, date, text, text)', 'execute'),
  'authenticated may execute release_loan (admin check inside)');
select ok(not has_function_privilege('anon', 'public.release_loan(uuid, uuid, date, text, text)',
    'execute')
  and not has_function_privilege('service_role',
    'public.release_loan(uuid, uuid, date, text, text)', 'execute'),
  'anon and service_role may not execute release_loan');
select ok(not has_function_privilege('authenticated', 'public.loan_state_guard()', 'execute')
  and not has_function_privilege('authenticated',
    'public.financial_transactions_loan_release_guard()', 'execute')
  and not has_function_privilege('authenticated', 'public.loans_check_release_complete()',
    'execute'),
  'internal trigger functions are not callable by authenticated');
select ok(not has_table_privilege('authenticated', 'public.loan_reminder_schedule',
    'insert, update, delete, truncate')
  and not has_table_privilege('service_role', 'public.loan_reminder_schedule',
    'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.loan_reminder_schedule', 'select'),
  'no API writes on reminders; anon cannot read');
select ok(not has_table_privilege('authenticated', 'public.loan_state',
    'insert, update, delete, truncate')
  and not has_table_privilege('service_role', 'public.loan_state',
    'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.loan_state', 'select'),
  'no API writes on loan_state; anon cannot read');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('c1111111-1111-4111-8111-111111111111', 'rl.admin.a@example.test'),
  ('c2222222-2222-4222-8222-222222222222', 'rl.admin.b@example.test'),
  ('c3333333-3333-4333-8333-333333333333', 'rl.member.x@example.test'),
  ('c4444444-4444-4444-8444-444444444444', 'rl.member.y@example.test'),
  ('c5555555-5555-4555-8555-555555555555', 'rl.admin.e@example.test');
update public.profiles set role = 'admin'
 where id in ('c1111111-1111-4111-8111-111111111111', 'c2222222-2222-4222-8222-222222222222',
              'c5555555-5555-4555-8555-555555555555');
insert into public.members (id, member_code, full_name, status) values
  ('ca000000-0000-4000-8000-00000000000a', 'RLA-9200001', 'Fake Release Admin A Person', 'active'),
  ('cb000000-0000-4000-8000-00000000000b', 'RLB-9200002', 'Fake Release Admin B Person', 'active'),
  ('cc000000-0000-4000-8000-00000000000c', 'RLX-9200003', 'Fake Release Member X', 'active'),
  ('cd000000-0000-4000-8000-00000000000d', 'RLY-9200004', 'Fake Release Member Y', 'active');
update public.profiles set member_id = 'cc000000-0000-4000-8000-00000000000c'
 where id = 'c3333333-3333-4333-8333-333333333333';
update public.profiles set member_id = 'cd000000-0000-4000-8000-00000000000d'
 where id = 'c4444444-4444-4444-8444-444444444444';
-- D18 links (admin E stays unlinked).
update public.profiles set linked_member_id = 'ca000000-0000-4000-8000-00000000000a'
 where id = 'c1111111-1111-4111-8111-111111111111';
update public.profiles set linked_member_id = 'cb000000-0000-4000-8000-00000000000b'
 where id = 'c2222222-2222-4222-8222-222222222222';

insert into public.financial_accounts (id, name, type) values
  ('cf000000-0000-4000-8000-000000000001', 'Fake Release Vault', 'cash'),
  ('cf000000-0000-4000-8000-000000000002', 'Fake Small Wallet', 'e_wallet'),
  ('cf000000-0000-4000-8000-000000000003', 'Fake Closed Bank', 'bank');
-- Fund the vault with 10,000,000 centavos and the wallet with 50,000 (approved receipts).
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
) values
  (date '2020-01-01', 'receipt', 'in', 10000000, 'cf000000-0000-4000-8000-000000000001',
   'Fake opening balance', 'c2222222-2222-4222-8222-222222222222', 'approved',
   'c2222222-2222-4222-8222-222222222222', now()),
  (date '2020-01-01', 'receipt', 'in', 50000, 'cf000000-0000-4000-8000-000000000002',
   'Fake opening balance', 'c2222222-2222-4222-8222-222222222222', 'approved',
   'c2222222-2222-4222-8222-222222222222', now()),
  (date '2020-01-01', 'receipt', 'in', 10000000, 'cf000000-0000-4000-8000-000000000003',
   'Fake opening balance', 'c2222222-2222-4222-8222-222222222222', 'approved',
   'c2222222-2222-4222-8222-222222222222', now());
update public.financial_accounts set is_active = false
 where id = 'cf000000-0000-4000-8000-000000000003';

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon, service_role;

-- Loans created by admin B (S20 path) and approved by admin B (S21 path).
set local role authenticated;
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
insert into _ids
select k, public.admin_create_loan_application(m::uuid, amt, term, 'Fake release fixture')
  from (values
    ('x1', 'cc000000-0000-4000-8000-00000000000c', 2500000::bigint, 6),
    ('x2', 'cc000000-0000-4000-8000-00000000000c', 60000::bigint, 3),
    ('x3', 'cc000000-0000-4000-8000-00000000000c', 100000::bigint, 3),
    ('x4', 'cc000000-0000-4000-8000-00000000000c', 100000::bigint, 2),
    ('x5', 'cc000000-0000-4000-8000-00000000000c', 100000::bigint, 2),
    ('jan', 'cc000000-0000-4000-8000-00000000000c', 100000::bigint, 3),
    ('y1', 'cd000000-0000-4000-8000-00000000000d', 100000::bigint, 1),
    ('y2', 'cd000000-0000-4000-8000-00000000000d', 100000::bigint, 1),
    ('a1', 'ca000000-0000-4000-8000-00000000000a', 200000::bigint, 2),
    ('a2', 'ca000000-0000-4000-8000-00000000000a', 200000::bigint, 2),
    ('a3', 'ca000000-0000-4000-8000-00000000000a', 200000::bigint, 2),
    ('o1', 'cc000000-0000-4000-8000-00000000000c', 100000::bigint, 2),
    ('o2', 'cc000000-0000-4000-8000-00000000000c', 100000::bigint, 2)
  ) as v(k, m, amt, term);
select count(*) from (
  select public.approve_loan(i.id, a.requested_amount_centavos, '5', null, null)
    from _ids i
    join public.loans l on l.id = i.id
    join public.loan_applications a on a.id = l.application_id
   where i.k in ('x1', 'x2', 'x3', 'x4', 'y1', 'a1', 'a2', 'a3', 'o1', 'o2')
) s;
select public.reject_loan((select id from _ids where k = 'x5'), 'Fake reason');
set local request.jwt.claims = '';
reset role;

-- 'jan': approved as owner with a 2024 review date so a 2024-01-31 release can be tested
-- (the release date may not precede the approval date).
update public.loans
   set status = 'approved', principal_centavos = 100000, monthly_rate_percent = 5,
       day_count_convention = 'actual_days_in_month', term_months = 3,
       reviewed_by = 'c2222222-2222-4222-8222-222222222222',
       reviewed_at = timestamptz '2024-01-10 09:00:00+08'
 where id = (select id from _ids where k = 'jan');

create temporary table _bal on commit drop as
select balance_centavos as vault from public.account_balances
 where account_id = 'cf000000-0000-4000-8000-000000000001';

-- ===========================================================================
-- Who may call
-- ===========================================================================
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'),
      'cf000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'anon cannot call release_loan');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"c3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'),
      'cf000000-0000-4000-8000-000000000001')$$,
  '42501', 'only administrators can release loans',
  'a member cannot release (even their own loan)');

set local request.jwt.claims = '{"sub":"c5555555-5555-4555-8555-555555555555","role":"authenticated"}';
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'),
      'cf000000-0000-4000-8000-000000000001')$$,
  '42501', 'link your personal member record in Settings before releasing loans',
  'D18: an unlinked admin cannot release');

-- ===========================================================================
-- Validation (admin B)
-- ===========================================================================
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x5'),
      'cf000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'a rejected loan cannot be released');
select throws_ok(
  $$select public.release_loan((select l.id from public.loans l
                                  where l.status = 'pending' limit 1),
      'cf000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'a pending loan cannot be released');
select throws_ok(
  $$select public.release_loan('c0000000-0000-4000-8000-000000000000',
      'cf000000-0000-4000-8000-000000000001')$$,
  '22023', 'loan not found', 'an unknown loan is refused');
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'), null)$$,
  '22004', null, 'the fund location is required');
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'),
      'cf000000-0000-4000-8000-000000000003')$$,
  '22023', 'choose an active fund location', 'an inactive fund location is refused');
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'),
      'cf000000-0000-4000-8000-000000000001',
      ((now() at time zone 'Asia/Manila')::date + 1))$$,
  '22023', 'the release date cannot be in the future', 'a future release date is refused');
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'),
      'cf000000-0000-4000-8000-000000000001',
      ((now() at time zone 'Asia/Manila')::date - 400))$$,
  '22023', 'the release date cannot be before the approval date',
  'a release date before approval is refused');
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'),
      'cf000000-0000-4000-8000-000000000001', null, repeat('R', 101))$$,
  '22023', null, 'an over-long reference number is refused');

-- D12: insufficient funds (wallet holds 50,000; x2 needs 60,000) — nothing changes.
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x2'),
      'cf000000-0000-4000-8000-000000000002')$$,
  '23514', null, 'D12: a release larger than the fund location balance is refused');
reset role;
select is((select status::text from public.loans where id = (select id from _ids where k = 'x2')),
  'approved', 'after insufficient funds the loan is still approved');
select is((select count(*)::int from public.financial_transactions
            where source_id = (select id from _ids where k = 'x2')), 0,
  'after insufficient funds no ledger row exists');
select is((select count(*)::int from public.loan_reminder_schedule
            where loan_id = (select id from _ids where k = 'x2')), 0,
  'after insufficient funds no reminder rows exist');
select is((select count(*)::int from public.loan_state
            where loan_id = (select id from _ids where k = 'x2')), 0,
  'after insufficient funds no loan state exists');
select is((select balance_centavos from public.account_balances
            where account_id = 'cf000000-0000-4000-8000-000000000002'), 50000::numeric,
  'after insufficient funds the wallet balance is unchanged');

-- Inactive borrower.
update public.members set status = 'suspended' where id = 'cd000000-0000-4000-8000-00000000000d';
set local role authenticated;
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'y1'),
      'cf000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'a loan is not released to a suspended member');
reset role;
update public.members set status = 'active' where id = 'cd000000-0000-4000-8000-00000000000d';

-- ===========================================================================
-- Happy path: admin B releases X's loan x1 (2,500,000 centavos, 6 months), dated today
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is(
  public.release_loan((select id from _ids where k = 'x1'),
    'cf000000-0000-4000-8000-000000000001', null, '  OR-12345  ', 'Fake release remarks'),
  (select id from _ids where k = 'x1'), 'release_loan returns the loan id');
reset role;

create temporary table _x1 on commit drop as
select l.*, (now() at time zone 'Asia/Manila')::date as today
  from public.loans l where l.id = (select id from _ids where k = 'x1');
grant select on _x1 to authenticated, anon;

select is((select status::text from _x1), 'active', 'the released loan is active');
select is((select loan_date from _x1), (select today from _x1),
  'loan_date defaults to today (Asia/Manila)');
select is((select released_by from _x1), 'c2222222-2222-4222-8222-222222222222'::uuid,
  'released_by is the releasing admin');
select ok((select released_at is not null from _x1), 'released_at is set');
select is((select due_date from _x1), (select (today + interval '6 months')::date from _x1),
  'due_date = last reminder date (loan date + term months)');
select is((select self_released from _x1), false, 'a release of someone else''s loan is not self');

select is((select count(*)::int from public.financial_transactions
            where source_table = 'public.loans' and source_id = (select id from _x1)), 1,
  'exactly one ledger row is linked to the loan');
select ok(exists (
  select 1 from public.financial_transactions t
   where t.source_id = (select id from _x1)
     and t.txn_type = 'loan_release' and t.direction = 'out' and t.approval_status = 'approved'
     and t.amount_centavos = 2500000 and t.category = 'none'
     and t.account_id = 'cf000000-0000-4000-8000-000000000001'
     and t.member_id = 'cc000000-0000-4000-8000-00000000000c'
     and t.txn_date = (select loan_date from _x1)
     and t.reference_no = 'OR-12345'
     and t.recorded_by = 'c2222222-2222-4222-8222-222222222222'
     and t.approved_by = 'c2222222-2222-4222-8222-222222222222'
     and t.description like 'Loan release LN-%Fake release remarks'),
  'the ledger row is an approved loan_release outflow of the principal for the borrower');
select is((select balance_centavos from public.account_balances
            where account_id = 'cf000000-0000-4000-8000-000000000001'),
  (select vault - 2500000 from _bal), 'the fund balance decreased by the principal');

select is((select count(*)::int from public.loan_reminder_schedule
            where loan_id = (select id from _x1)), 6, 'term_months reminder rows');
select is(
  (select array_agg(due_date order by installment_no) from public.loan_reminder_schedule
    where loan_id = (select id from _x1)),
  (select array_agg((today + make_interval(months => n))::date order by n)
     from _x1, generate_series(1, 6) n),
  'reminders are monthly from one month after release');

select ok(exists (
  select 1 from public.loan_state s
   where s.loan_id = (select id from _x1)
     and s.principal_outstanding_centavos = 2500000 and s.unpaid_interest_centavos = 0
     and s.interest_carry_num = 0 and s.interest_carry_den = 1
     and s.accrued_from = (select loan_date from _x1)),
  'interest state initialised: (principal, 0, 0/1, loan_date)');

-- Audit trail
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _x1)
     and l.old_data ->> 'status' = 'approved' and l.new_data ->> 'status' = 'released'
     and l.actor_id = 'c2222222-2222-4222-8222-222222222222'),
  'approved -> released is audited with actor = admin');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _x1)
     and l.old_data ->> 'status' = 'released' and l.new_data ->> 'status' = 'active'
     and l.actor_id = 'c2222222-2222-4222-8222-222222222222'),
  'released -> active is audited with actor = admin');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.financial_transactions' and l.action = 'INSERT'
     and l.new_data ->> 'source_id' = (select id::text from _x1)
     and l.new_data ->> 'txn_type' = 'loan_release'),
  'the ledger row insert is audited');
select is((select count(*)::int from public.audit_logs l
            where l.table_name = 'public.loan_reminder_schedule' and l.action = 'INSERT'
              and l.new_data ->> 'loan_id' = (select id::text from _x1)), 6,
  'every reminder insert is audited');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loan_state' and l.action = 'INSERT'
     and l.record_id = (select id::text from _x1)),
  'the loan state insert is audited');

-- Every commit-time check is satisfied by the function path.
select lives_ok($$set constraints all immediate$$,
  'deferred link/completeness checks pass after release_loan()');
set constraints all deferred;

-- ===========================================================================
-- Cannot release twice
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x1'),
      'cf000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'an active (already released) loan cannot be released again');
reset role;
select is((select count(*)::int from public.financial_transactions
            where source_id = (select id from _x1)), 1, 'still exactly one release row');

-- ===========================================================================
-- Month-end clamp: release 2024-01-31 (leap year) → 2024-02-29, 2024-03-31, 2024-04-30
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select lives_ok(
  $$select public.release_loan((select id from _ids where k = 'jan'),
      'cf000000-0000-4000-8000-000000000001', date '2024-01-31')$$,
  'a back-dated release (after the approval date) succeeds');
reset role;
select is(
  (select array_agg(due_date order by installment_no) from public.loan_reminder_schedule
    where loan_id = (select id from _ids where k = 'jan')),
  array[date '2024-02-29', date '2024-03-31', date '2024-04-30'],
  'Jan 31 release clamps to Feb 29 (leap year), then Mar 31 and Apr 30');
select is((select due_date from public.loans where id = (select id from _ids where k = 'jan')),
  date '2024-04-30', 'due_date is the last reminder date');
select ok(exists (
  select 1 from public.financial_transactions t
   where t.source_id = (select id from _ids where k = 'jan') and t.txn_date = date '2024-01-31'),
  'the ledger row is dated the release date');
select is((select accrued_from from public.loan_state
            where loan_id = (select id from _ids where k = 'jan')), date '2024-01-31',
  'interest accrues from the release date');

-- ===========================================================================
-- D18: self release (admin A releases A's own loan a1)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is(public.is_self_loan((select id from _ids where k = 'a1')), true,
  'is_self_loan is true for A on A''s loan');
select lives_ok(
  $$select public.release_loan((select id from _ids where k = 'a1'),
      'cf000000-0000-4000-8000-000000000001')$$,
  'D18: with the setting OFF the admin may release their own loan');
reset role;
select is((select self_released from public.loans where id = (select id from _ids where k = 'a1')),
  true, 'the self release is flagged self_released');
select is((select self_released from public.loan_details
            where id = (select id from _ids where k = 'a1')),
  true, 'loan_details shows the self_released flag');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'a1')
     and l.new_data ->> 'status' = 'released' and (l.new_data ->> 'self_released')::boolean
     and l.actor_id = 'c1111111-1111-4111-8111-111111111111' and l.actor_role = 'admin'),
  'the self release is audited with actor = admin A');

-- self_released is immutable, even for the owner
select throws_ok(
  $$update public.loans set self_released = false
     where id = (select id from _ids where k = 'a1')$$,
  null, null, 'owner cannot clear self_released');
select throws_ok(
  $$update public.loans set status = 'overdue', self_released = false
     where id = (select id from _ids where k = 'a1')$$,
  '42501', null, 'self_released cannot change on a later transition');

-- Second-admin rule ON
update public.system_settings set require_second_admin_for_admin_loans = true where id;
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'a2'),
      'cf000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'D18 setting ON: admin A cannot release their own loan');
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select lives_ok(
  $$select public.release_loan((select id from _ids where k = 'a2'),
      'cf000000-0000-4000-8000-000000000001')$$,
  'D18 setting ON: a different admin (B) can release A''s loan');
reset role;
select is((select (status::text, self_released)::text from public.loans
            where id = (select id from _ids where k = 'a2')),
  '(active,f)', 'released by B: active, not self_released');
-- The trigger enforces the rule for every role (owner forging a self release by A).
select throws_ok(
  $$update public.loans set status = 'released', loan_date = date '2026-01-05',
      due_date = date '2026-03-05', released_by = 'c1111111-1111-4111-8111-111111111111',
      released_at = now()
     where id = (select id from _ids where k = 'a3')$$,
  '42501', null, 'D18 setting ON: the trigger refuses a self release even for the owner');
update public.system_settings set require_second_admin_for_admin_loans = false where id;

-- Owner cannot forge the flag: the trigger derives it from released_by.
select lives_ok(
  $$update public.loans set status = 'released', loan_date = date '2026-01-05',
      due_date = date '2026-03-05', released_by = 'c1111111-1111-4111-8111-111111111111',
      released_at = now(), self_released = false
     where id = (select id from _ids where k = 'o1')$$,
  'owner-level release (fixture, never committed)');
select is((select self_released from public.loans where id = (select id from _ids where k = 'o1')),
  false, 'o1 (borrower X, released by A) is not self — the flag is derived');
select throws_ok(
  $$update public.loans set status = 'released', loan_date = date '2026-01-05',
      due_date = date '2026-03-05', released_by = 'c3333333-3333-4333-8333-333333333333',
      released_at = now()
     where id = (select id from _ids where k = 'o2')$$,
  '42501', null, 'released_by must be an administrator');

-- ===========================================================================
-- Ledger: loan_release reserved for release_loan(); never reversed
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$select public.record_transaction(current_date, 'loan_release', 'out', 100,
      'cf000000-0000-4000-8000-000000000001', 'Fake manual release', null, 'none',
      'cc000000-0000-4000-8000-00000000000c', true)$$,
  '23514', null, 'record_transaction cannot post a loan_release row');
select throws_ok(
  $$select public.reverse_transaction(
      (select t.id from public.financial_transactions t
        where t.source_id = (select id from _ids where k = 'x1')), 'Fake undo')$$,
  '55000', null, 'reverse_transaction on a loan_release row is rejected');
reset role;
select throws_ok(
  $$insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, recorded_by, approval_status, approved_by, approved_at,
      reverses_transaction_id)
    select now()::date, 'reversal', 'in', t.amount_centavos, t.account_id, 'Fake owner reversal',
      'c2222222-2222-4222-8222-222222222222', 'approved',
      'c2222222-2222-4222-8222-222222222222', now(), t.id
      from public.financial_transactions t
     where t.source_id = (select id from _ids where k = 'x1')$$,
  '55000', null, 'even the owner cannot reverse a loan_release row');
select throws_ok(
  $$insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, recorded_by, approval_status, approved_by, approved_at,
      member_id)
    values (now()::date, 'loan_release', 'out', 100000, 'cf000000-0000-4000-8000-000000000001',
      'Fake orphan', 'c2222222-2222-4222-8222-222222222222', 'approved',
      'c2222222-2222-4222-8222-222222222222', now(), 'cc000000-0000-4000-8000-00000000000c')$$,
  '23514', null, 'owner cannot insert a loan_release row without its loan source');
select throws_ok(
  $$insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, recorded_by, approval_status, approved_by, approved_at,
      member_id, source_table, source_id)
    values (now()::date, 'loan_release', 'out', 100000, 'cf000000-0000-4000-8000-000000000001',
      'Fake orphan', 'c2222222-2222-4222-8222-222222222222', 'approved',
      'c2222222-2222-4222-8222-222222222222', now(), 'cc000000-0000-4000-8000-00000000000c',
      'public.loans', (select id from _ids where k = 'x3'))$$,
  '23514', null, 'owner cannot post a loan_release row for an approved (unreleased) loan');
select throws_ok(
  $$insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, recorded_by, approval_status, approved_by, approved_at,
      member_id, source_table, source_id)
    values ((select loan_date from _x1), 'loan_release', 'out', 2500000,
      'cf000000-0000-4000-8000-000000000001', 'Fake second release',
      'c2222222-2222-4222-8222-222222222222', 'approved',
      'c2222222-2222-4222-8222-222222222222', now(), 'cc000000-0000-4000-8000-00000000000c',
      'public.loans', (select id from _x1))$$,
  '23514', null, 'a second release row for an active loan is refused');
select throws_ok(
  $$insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, recorded_by, member_id, source_table, source_id)
    values (now()::date, 'receipt', 'in', 100, 'cf000000-0000-4000-8000-000000000001',
      'Fake', 'c2222222-2222-4222-8222-222222222222', 'cc000000-0000-4000-8000-00000000000c',
      'public.loans', (select id from _ids where k = 'x3'))$$,
  '23514', null, 'source public.loans is reserved for loan_release rows');

-- ===========================================================================
-- Reminder schedule and loan state are immutable / internal
-- ===========================================================================
select throws_ok(
  $$update public.loan_reminder_schedule set due_date = due_date + 1
     where loan_id = (select id from _x1)$$,
  '42501', null, 'owner cannot change a reminder date');
select throws_ok(
  $$delete from public.loan_reminder_schedule where loan_id = (select id from _x1)$$,
  '42501', null, 'owner cannot delete reminders');
select throws_ok($$truncate public.loan_reminder_schedule$$, '42501', null,
  'owner cannot truncate reminders');
select throws_ok(
  $$insert into public.loan_reminder_schedule (loan_id, installment_no, due_date)
    values ((select id from _x1), 7, (select due_date from _x1) + 31)$$,
  '42501', null, 'no reminder can be added after the release');
select throws_ok(
  $$insert into public.loan_reminder_schedule (loan_id, installment_no, due_date)
    values ((select id from _ids where k = 'o1'), 1, date '2026-02-06')$$,
  '23514', null, 'a reminder date must be loan date + n months');
select throws_ok(
  $$delete from public.loan_state where loan_id = (select id from _x1)$$,
  '42501', null, 'owner cannot delete the loan state');
select throws_ok($$truncate public.loan_state$$, '42501', null, 'owner cannot truncate loan_state');
select throws_ok(
  $$update public.loan_state set unpaid_interest_centavos = -1 where loan_id = (select id from _x1)$$,
  '23514', null, 'invariant: unpaid interest is non-negative');
select throws_ok(
  $$update public.loan_state set principal_outstanding_centavos = -1
     where loan_id = (select id from _x1)$$,
  '23514', null, 'invariant: outstanding principal is non-negative');
select throws_ok(
  $$update public.loan_state set principal_outstanding_centavos = 2500001
     where loan_id = (select id from _x1)$$,
  '23514', null, 'invariant: outstanding principal never exceeds the released principal');
select throws_ok(
  $$update public.loan_state set interest_carry_num = 2, interest_carry_den = 3
     where loan_id = (select id from _x1)$$,
  '23514', null, 'invariant: |carry| <= 1/2 centavo');
select throws_ok(
  $$update public.loan_state set accrued_from = accrued_from - 1
     where loan_id = (select id from _x1)$$,
  '23514', null, 'invariant: accrual never moves backwards');
select throws_ok(
  $$insert into public.loan_state (loan_id, principal_outstanding_centavos,
      unpaid_interest_centavos, interest_carry_num, interest_carry_den, accrued_from)
    values ((select id from _ids where k = 'x3'), 100000, 0, 0, 1, now()::date)$$,
  '42501', null, 'no state row for a loan that is not being released');
select throws_ok(
  $$insert into public.loan_state (loan_id, principal_outstanding_centavos,
      unpaid_interest_centavos, interest_carry_num, interest_carry_den, accrued_from)
    values ((select id from _ids where k = 'o1'), 99999, 0, 0, 1, date '2026-01-05')$$,
  '23514', null, 'the initial state must be the full principal from the loan date');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$update public.loan_state set unpaid_interest_centavos = 0$$,
  '42501', null, 'an admin cannot update loan_state through the API');
select throws_ok(
  $$insert into public.loan_reminder_schedule (loan_id, installment_no, due_date)
    values ((select id from _x1), 1, now()::date)$$,
  '42501', null, 'an admin cannot insert reminders through the API');
select is((select count(*)::int from public.loan_reminder_schedule
            where loan_id in (select id from _ids)), 6 + 3 + 2 + 2,
  'admin reads every reminder row');
select is((select count(*)::int from public.loan_state where loan_id in (select id from _ids)), 4,
  'admin reads every loan state row');

-- ===========================================================================
-- Member visibility (RLS)
-- ===========================================================================
set local request.jwt.claims = '{"sub":"c3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select is((select count(*)::int from public.loan_reminder_schedule), 6 + 3,
  'member X reads only the reminders of own loans');
select is((select count(*)::int from public.loan_state), 2,
  'member X reads only the state of own loans');
select is((select next_reminder_date from public.loan_details
            where id = (select id from _ids where k = 'x1')),
  (select (today + interval '1 month')::date from _x1),
  'loan_details.next_reminder_date is the first upcoming reminder');
select is((select next_reminder_date from public.loan_details
            where id = (select id from _ids where k = 'jan')), null::date,
  'next_reminder_date is null when every reminder is past');
select throws_ok(
  $$select public.release_loan((select id from _ids where k = 'x3'),
      'cf000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'member X cannot release their approved loan');
set local request.jwt.claims = '{"sub":"c4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select is((select count(*)::int from public.loan_reminder_schedule), 0,
  'member Y reads no one else''s reminders');
select is((select count(*)::int from public.loan_state), 0,
  'member Y reads no one else''s loan state');
reset role;
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.loan_reminder_schedule$$, '42501', null,
  'anon cannot read reminders');
select throws_ok($$select count(*) from public.loan_state$$, '42501', null,
  'anon cannot read loan_state');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- Commit-time completeness (deferred checks forced with SET CONSTRAINTS ... IMMEDIATE)
-- ===========================================================================
-- An owner-level release without the ledger row / schedule / state (o1 above) is refused at
-- commit.
select throws_ok($$set constraints public.loans_release_complete immediate$$,
  '23514', null, 'a loan released without its disbursement cannot commit');
set constraints all deferred;

-- ===========================================================================
-- Zero effect elsewhere
-- ===========================================================================
select is((select count(*)::int from public.financial_transactions
            where txn_type = 'loan_release' and source_id in (select id from _ids)), 4,
  'exactly one release row per released loan (x1, jan, a1, a2)');
select is((select count(*)::int from public.financial_transactions
            where txn_type = 'loan_release'
              and source_id in (select id from _ids where k in ('x2', 'x3', 'x4', 'y1', 'y2', 'x5'))),
  0, 'unreleased loans have no ledger effect');

select * from finish();
rollback;
