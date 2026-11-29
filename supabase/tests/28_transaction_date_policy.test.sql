-- S33a · D26 transaction date policy: actual money transactions are never dated after today
-- (Asia/Manila); pending plans may carry a future date but never count until approved with a
-- valid date. Users are simulated with `set local role` + `set local request.jwt.claims`;
-- everything is rolled back. "today" = real Manila today (override cleared) unless stated.
--
-- Test-only clock: app.manila_today_override is honoured only when session_user = postgres.
-- pgTAP cannot switch session_user (postgres is not a superuser here: SET SESSION AUTHORIZATION
-- is refused), so the gate is tested through manila_today_for(session_user) with 'authenticator'
-- (PostgREST's login role) and by showing SET ROLE never changes session_user;
-- scripts/check-member-isolation.mjs checks over REST that set_config is not callable and
-- manila_today() returns the real date.
begin;

select plan(68);

-- ===========================================================================
-- Helpers, privileges, test-only clock
-- ===========================================================================
select has_function('public', 'manila_today', array[]::text[], 'manila_today() exists');
select has_function('public', 'is_future_manila', array['date', 'timestamp with time zone'],
  'is_future_manila(date, timestamptz) exists');
select ok((select bool_and(p.proconfig @> array['search_path=""']) from pg_proc p
            where p.oid in ('public.manila_today()'::regprocedure,
                            'public.manila_today_for(name)'::regprocedure,
                            'public.is_future_manila(date, timestamptz)'::regprocedure,
                            'public.financial_transactions_date_policy()'::regprocedure,
                            'public.transaction_date_policy_guard()'::regprocedure)),
  'every S33a function pins search_path to empty');
select ok(not has_function_privilege('anon', 'public.manila_today_for(name)', 'execute')
  and not has_function_privilege('authenticated', 'public.manila_today_for(name)', 'execute')
  and not has_function_privilege('service_role', 'public.manila_today_for(name)', 'execute'),
  'manila_today_for (the override gate) is not callable by API roles');
select ok(not exists (select 1 from pg_proc p
                       where p.proname = 'set_config'
                         and p.pronamespace in ('public'::regnamespace,
                                                'graphql_public'::regnamespace)),
  'no set_config wrapper in an API-exposed schema (the API cannot set the override)');

select set_config('app.manila_today_override', '', true);
select is(public.manila_today(), (now() at time zone 'Asia/Manila')::date,
  'without the override manila_today() is the real Manila date');
select set_config('app.manila_today_override', '2031-05-06', true);
select is(public.manila_today(), date '2031-05-06',
  'the override is honoured for a postgres session (pgTAP / psql / migrations)');
select is(public.manila_today_for('authenticator'), (now() at time zone 'Asia/Manila')::date,
  'the override is ignored for a non-postgres session_user (PostgREST = authenticator)');
select is(public.manila_today_for('authenticated'), (now() at time zone 'Asia/Manila')::date,
  'the override is ignored for any other session_user');
set local role authenticated;
select is(session_user::text, 'postgres',
  'SET ROLE never changes session_user, so a PostgREST session (authenticator) never qualifies');
reset role;
select set_config('app.manila_today_override', '', true);

-- Manila boundary: the calendar day flips at 16:00 UTC.
select is(public.is_future_manila(date '2026-01-02', timestamptz '2026-01-01 15:59:59+00'), true,
  '15:59:59 UTC is still 2026-01-01 in Manila: 2026-01-02 is future');
select is(public.is_future_manila(date '2026-01-02', timestamptz '2026-01-01 16:00:00+00'), false,
  '16:00:00 UTC is 2026-01-02 in Manila: 2026-01-02 is today');
select is(public.is_future_manila(date '2026-01-01', timestamptz '2026-01-01 15:59:59+00'), false,
  'today is not future');
select is(public.is_future_manila((now() at time zone 'Asia/Manila')::date + 1), true,
  'default (now): tomorrow in Manila is future');

select has_trigger('public', 'financial_transactions', 'financial_transactions_a_date_policy',
  'central ledger date guard exists');
select ok((select bool_and(exists (select 1 from pg_trigger g
                                    where g.tgrelid = t::regclass and not g.tgisinternal
                                      and g.tgfoid = 'public.transaction_date_policy_guard()'::regprocedure))
             from unnest(array['public.contributions', 'public.loan_repayments', 'public.loans',
                               'public.fund_transfers']) t),
  'business-table date guards exist on contributions, loan_repayments, loans, fund_transfers');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create function pg_temp.td(n integer) returns date language sql stable as $$
  select (now() at time zone 'Asia/Manila')::date + n;
$$;
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated;
grant execute on function pg_temp.td(integer) to authenticated;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('5a111111-1111-4111-8111-111111111111', 'dp.admin@example.test'),
  ('5a333333-3333-4333-8333-333333333333', 'dp.member.x@example.test');
update public.profiles set role = 'admin' where id = '5a111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status) values
  ('5aa00000-0000-4000-8000-00000000000a', 'DPA-9300001', 'Fake DP Admin Person', 'active'),
  ('5aa00000-0000-4000-8000-00000000000c', 'DPX-9300002', 'Fake DP Member X', 'active');
update public.profiles set linked_member_id = '5aa00000-0000-4000-8000-00000000000a'
 where id = '5a111111-1111-4111-8111-111111111111';
update public.profiles set member_id = '5aa00000-0000-4000-8000-00000000000c'
 where id = '5a333333-3333-4333-8333-333333333333';
insert into public.financial_accounts (id, name, type) values
  ('5af00000-0000-4000-8000-000000000001', 'Fake DP Vault', 'cash'),
  ('5af00000-0000-4000-8000-000000000002', 'Fake DP Bank', 'bank');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
) values
  (date '2020-01-01', 'deposit', 'in', 10000000, '5af00000-0000-4000-8000-000000000001',
   'Fake opening balance', '5a111111-1111-4111-8111-111111111111', 'approved',
   '5a111111-1111-4111-8111-111111111111', now());

set local role authenticated;
set local request.jwt.claims = '{"sub":"5a111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('c_past', public.record_contribution('5aa00000-0000-4000-8000-00000000000c',
  date '2025-03-01', 200000, 'cash', '5af00000-0000-4000-8000-000000000001'));
insert into _ids values ('loan', public.admin_create_loan_application(
  '5aa00000-0000-4000-8000-00000000000c', 100000, 3, 'Fake D26 fixture'));
insert into _ids values ('loan2', public.admin_create_loan_application(
  '5aa00000-0000-4000-8000-00000000000c', 100000, 3, 'Fake D26 fixture 2'));
select public.approve_loan((select id from _ids where k = 'loan'), 100000, '5', null, null);
select public.approve_loan((select id from _ids where k = 'loan2'), 100000, '5', null, null);
reset role;

-- ===========================================================================
-- Contributions and withdrawals (record_contribution)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"5a111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_like($$select public.record_contribution('5aa00000-0000-4000-8000-00000000000c',
    pg_temp.td(1), 1000, 'cash', '5af00000-0000-4000-8000-000000000001')$$,
  'future-dated actual transactions are not allowed%',
  'record_contribution: a contribution dated tomorrow (Manila) is refused');
select throws_like($$select public.record_contribution('5aa00000-0000-4000-8000-00000000000c',
    pg_temp.td(1), 1000, 'cash', '5af00000-0000-4000-8000-000000000001', null, null,
    'withdrawal')$$,
  'future-dated actual transactions are not allowed%',
  'record_contribution: a withdrawal dated tomorrow (actual release date) is refused');
select lives_ok($$insert into _ids values ('c_today', public.record_contribution(
    '5aa00000-0000-4000-8000-00000000000c', pg_temp.td(0), 1000, 'cash',
    '5af00000-0000-4000-8000-000000000001'))$$,
  'a contribution dated today is accepted');
select lives_ok($$insert into _ids values ('w_today', public.record_contribution(
    '5aa00000-0000-4000-8000-00000000000c', pg_temp.td(0), 500, 'cash',
    '5af00000-0000-4000-8000-000000000001', null, null, 'withdrawal'))$$,
  'a withdrawal dated today is accepted');
select lives_ok($$select public.record_contribution('5aa00000-0000-4000-8000-00000000000c',
    pg_temp.td(-30), 700, 'cash', '5af00000-0000-4000-8000-000000000001')$$,
  'a past-dated contribution is accepted');
select throws_like($$select public.adjust_contribution((select id from _ids where k = 'c_past'),
    200000, '5af00000-0000-4000-8000-000000000001', pg_temp.td(1), 'Fake correction')$$,
  'future-dated actual transactions are not allowed%',
  'adjust_contribution: a replacement dated tomorrow is refused');
select is((select status::text from public.contributions where id = (select id from _ids where k = 'c_past'))
            || ':' || (select count(*) from public.contributions
                        where reverses_contribution_id = (select id from _ids where k = 'c_past')),
  'verified:0', 'the refused adjustment left the original unreversed');

-- The S33 auditor's probe: a future-dated withdrawal, then its reversal, is impossible.
select throws_like($$select public.record_contribution('5aa00000-0000-4000-8000-00000000000c',
    pg_temp.td(5), 10000, 'cash', '5af00000-0000-4000-8000-000000000001', null, null,
    'withdrawal')$$,
  'future-dated actual transactions are not allowed%',
  'S33 probe: a withdrawal dated today+5 cannot be recorded, so it can never be reversed');
insert into _ids values ('w_today_rev', public.reverse_contribution(
  (select id from _ids where k = 'w_today'), 'Fake correction'));
reset role;
select is((select c.txn_date from public.contributions c
            where c.id = (select id from _ids where k = 'w_today_rev')), pg_temp.td(0),
  'a withdrawal reversal is dated today (Manila)');

-- ===========================================================================
-- Payment confirmations (member submissions, pending) → verify
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"5a333333-3333-4333-8333-333333333333","role":"authenticated"}';
select lives_ok($$insert into _ids values ('s_plus1', public.submit_contribution_payment(
    300, current_date + 1, 'cash'))$$,
  'a member may still submit with paid_on = current_date + 1 (S15 allowance; pending)');
insert into _ids values ('s_today', public.submit_contribution_payment(400, current_date - 1, 'cash'));
insert into _ids values ('s_ok', public.submit_contribution_payment(500, current_date - 1, 'cash'));
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"5a111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_like($$select public.verify_payment_submission((select id from _ids where k = 's_ok'),
    '5af00000-0000-4000-8000-000000000001', pg_temp.td(1))$$,
  'future-dated actual transactions are not allowed: the payment date%',
  'verify_payment_submission: a posted date of tomorrow is refused with a clear message');
-- Deterministic future paid_on: Manila "today" set two days before the submission date.
reset role;
select set_config('app.manila_today_override', (current_date - 3)::text, true);
set local role authenticated;
select throws_like($$select public.verify_payment_submission((select id from _ids where k = 's_today'),
    '5af00000-0000-4000-8000-000000000001')$$,
  'future-dated actual transactions are not allowed: the payment date%',
  'verify_payment_submission: a submission whose paid_on is after today cannot be verified');
reset role;
select set_config('app.manila_today_override', '', true);
select is((select status::text from public.contribution_payment_submissions
            where id = (select id from _ids where k = 's_today')), 'pending',
  'the refused confirmation stays pending (zero effect)');
set local role authenticated;
select lives_ok($$select public.verify_payment_submission((select id from _ids where k = 's_ok'),
    '5af00000-0000-4000-8000-000000000001')$$,
  'a confirmation dated in the past is verified');
select lives_ok($$select public.verify_payment_submission((select id from _ids where k = 's_today'),
    '5af00000-0000-4000-8000-000000000001', pg_temp.td(0))$$,
  'an admin may verify with the actual receipt date (today)');

-- ===========================================================================
-- Loans: release and repayments
-- ===========================================================================
select throws_ok($$select public.release_loan((select id from _ids where k = 'loan'),
    '5af00000-0000-4000-8000-000000000001', pg_temp.td(1))$$,
  '22023', 'the release date cannot be in the future',
  'release_loan: a release dated tomorrow is refused (S22, asserted)');
select lives_ok($$select public.release_loan((select id from _ids where k = 'loan'),
    '5af00000-0000-4000-8000-000000000001', pg_temp.td(0))$$,
  'release_loan: a release dated today is accepted');
select throws_ok($$select public.record_loan_repayment((select id from _ids where k = 'loan'),
    100, pg_temp.td(1), 'cash', '5af00000-0000-4000-8000-000000000001')$$,
  '22023', 'the payment date cannot be in the future',
  'record_loan_repayment: a repayment dated tomorrow is refused (S23, asserted)');
select lives_ok($$select public.record_loan_repayment((select id from _ids where k = 'loan'),
    100, pg_temp.td(0), 'cash', '5af00000-0000-4000-8000-000000000001')$$,
  'record_loan_repayment: a repayment dated today is accepted');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"5a333333-3333-4333-8333-333333333333","role":"authenticated"}';
insert into _ids values ('ls', public.submit_loan_repayment((select id from _ids where k = 'loan'),
  200, pg_temp.td(0), 'cash'));
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"5a111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.verify_loan_repayment_submission((select id from _ids where k = 'ls'),
    '5af00000-0000-4000-8000-000000000001', pg_temp.td(1))$$,
  '22023', 'the payment date cannot be in the future',
  'verify_loan_repayment_submission: a posted date of tomorrow is refused');
select lives_ok($$select public.verify_loan_repayment_submission((select id from _ids where k = 'ls'),
    '5af00000-0000-4000-8000-000000000001')$$,
  'verify_loan_repayment_submission: the submitted date (today) is accepted');
reset role;

-- ===========================================================================
-- General transactions, transfers, raw ledger, approval of pending rows
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"5a111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(format($$select public.record_general_transaction(%L, %L, 100,
    '5af00000-0000-4000-8000-000000000001', pg_temp.td(1), 'Fake', null, %s)$$, t, c, a),
  '22023', null, format('record_general_transaction: a %s dated tomorrow is refused (approve %s)', t, a))
  from (values ('receipt', 'fee'), ('disbursement', 'operating'), ('deposit', 'none'),
               ('withdrawal', 'none')) v(t, c)
  cross join (values ('true'), ('false')) w(a);
select lives_ok(format($$select public.record_general_transaction(%L, %L, 100,
    '5af00000-0000-4000-8000-000000000001', pg_temp.td(%s), 'Fake', null, true)$$, t, c, d),
  format('record_general_transaction: a %s dated today%s is accepted', t,
         case d when 0 then '' else ' - ' || -d end))
  from (values ('receipt', 'fee', 0), ('disbursement', 'operating', 0), ('deposit', 'none', -2),
               ('withdrawal', 'none', -2)) v(t, c, d);
select throws_ok($$select public.record_fund_transfer('5af00000-0000-4000-8000-000000000001',
    '5af00000-0000-4000-8000-000000000002', 100, pg_temp.td(1))$$,
  '22023', null, 'record_fund_transfer: a transfer dated tomorrow is refused');
select lives_ok($$select public.record_fund_transfer('5af00000-0000-4000-8000-000000000001',
    '5af00000-0000-4000-8000-000000000002', 100, pg_temp.td(0))$$,
  'record_fund_transfer: a transfer dated today is accepted');
select throws_like($$select public.record_transaction(pg_temp.td(1), 'deposit', 'in', 100,
    '5af00000-0000-4000-8000-000000000001', 'Fake', null, 'none', null, true)$$,
  'future-dated actual transactions are not allowed%',
  'record_transaction: an approved-at-entry row dated tomorrow is refused (central guard)');

reset role;
create temporary table _bal on commit drop as
select balance_centavos as vault from public.account_balances
 where account_id = '5af00000-0000-4000-8000-000000000001';
grant select on _bal to authenticated;
set local role authenticated;
select lives_ok($$insert into _ids values ('pend', public.record_transaction(pg_temp.td(3),
    'deposit', 'in', 7777, '5af00000-0000-4000-8000-000000000001', 'Fake planned deposit'))$$,
  'a PENDING ledger row may carry a future date (plan)');
select is((select balance_centavos from public.account_balances
            where account_id = '5af00000-0000-4000-8000-000000000001'), (select vault from _bal),
  'the pending future-dated row does not touch the fund balance (approved rows only)');
select throws_like($$select public.approve_transaction((select id from _ids where k = 'pend'))$$,
  'future-dated actual transactions are not allowed%',
  'approve_transaction: a pending row dated after today cannot be approved');
select is((select approval_status::text from public.financial_transactions
            where id = (select id from _ids where k = 'pend')), 'pending',
  'the refused approval leaves the row pending');
reset role;
-- ===========================================================================
-- Owner-level guards (no API path can bypass them)
-- ===========================================================================
select throws_like($$insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
    approval_status, approved_by, approved_at)
  values (pg_temp.td(1), 'deposit', 'in', 1, '5af00000-0000-4000-8000-000000000001', 'Fake',
    '5a111111-1111-4111-8111-111111111111', 'approved', '5a111111-1111-4111-8111-111111111111',
    now())$$,
  'future-dated actual transactions are not allowed%',
  'owner: an approved ledger row dated tomorrow is refused');
select throws_like($$update public.loans
       set status = 'released', loan_date = pg_temp.td(1), due_date = pg_temp.td(1) + 90,
           released_by = '5a111111-1111-4111-8111-111111111111', released_at = now()
     where id = (select id from _ids where k = 'loan2')$$,
  'future-dated actual transactions are not allowed%',
  'owner: an approved -> released update with a future loan date is refused');
select throws_like($$update public.contributions set txn_date = pg_temp.td(1)
                      where id = (select id from _ids where k = 'c_today')$$,
  'future-dated actual transactions are not allowed%', 'owner: a verified contribution cannot be moved into the future');
select throws_like($$update public.fund_transfers set transfer_date = pg_temp.td(1)
                      where status = 'approved'$$,
  'future-dated actual transactions are not allowed%', 'owner: an approved transfer cannot be moved into the future');
select is(public.is_future_manila(date '2026-01-01', timestamptz '2025-12-31 16:00:00+00'), false,
  'year boundary: 2025-12-31 16:00 UTC is already 2026-01-01 in Manila');

-- ===========================================================================
-- Invariants: nothing actual is dated after today
-- ===========================================================================
select is((select count(*) from public.financial_transactions t
            where t.approval_status = 'approved' and t.txn_date > pg_temp.td(0)), 0::bigint,
  'no approved ledger row is dated after today');
select is((select count(*) from public.contributions c
            where c.status = 'verified' and c.txn_date > pg_temp.td(0)), 0::bigint,
  'no verified contribution / withdrawal is dated after today');
select is((select count(*) from public.loan_repayments r where r.paid_on > pg_temp.td(0))
          + (select count(*) from public.loans l where l.loan_date > pg_temp.td(0))
          + (select count(*) from public.fund_transfers f
              where f.status = 'approved' and f.transfer_date > pg_temp.td(0)), 0::bigint,
  'no repayment, release or approved transfer is dated after today');
select is((select count(*) from public.financial_transactions t
            where t.txn_type = 'reversal' and t.txn_date <> pg_temp.td(0)
              and t.recorded_at >= now()), 0::bigint,
  'every reversal posted in this test is dated today');
select is((select count(*) from public.profit_share_credits k where k.posted_on > pg_temp.td(0)),
  0::bigint, 'no profit-share credit is posted after today (S33 forces posted_on = today)');

-- ===========================================================================
-- Simulated day arrival
-- ===========================================================================
-- Once its date arrives (test-only clock), the plan can be approved and only then counts.
select set_config('app.manila_today_override', pg_temp.td(3)::text, true);
set local role authenticated;
select lives_ok($$select public.approve_transaction((select id from _ids where k = 'pend'))$$,
  'approve_transaction: accepted once the date is today');
reset role;
select set_config('app.manila_today_override', '', true);
select is((select balance_centavos from public.account_balances
            where account_id = '5af00000-0000-4000-8000-000000000001'),
  (select vault + 7777 from _bal), 'only after approval does the row count');

select * from finish();
rollback;
