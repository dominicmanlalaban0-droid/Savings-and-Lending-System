-- S16 · Verification queue: verify_payment_submission / reject_payment_submission /
-- pending_payment_confirmations_count.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end (only sequence gaps survive; no setval is used).
--
-- Concurrency ("decided exactly once"): a pgTAP file runs in ONE session, so two truly
-- concurrent callers cannot be staged here. The proof is (a) structural — both functions take
-- the submission row lock (SELECT … FOR UPDATE) before reading the status, so a concurrent
-- second caller blocks until the first commits and then re-reads the row (READ COMMITTED
-- EvalPlanQual) and sees it is no longer pending — and (b) sequential: every second decision
-- (verify twice, verify after reject, reject after verify, reject twice) fails, and (c) the
-- S15 owner-level trigger refuses any change to a decided submission.
begin;

select plan(83);

-- ===========================================================================
-- Structure, privileges
-- ===========================================================================
select has_function('public', 'verify_payment_submission', array['uuid', 'uuid', 'date', 'text'],
  'verify_payment_submission(submission, account, date, remarks) exists');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'verify_payment_submission'),
  1, 'verify has a single overload (no amount/member parameter)');
select has_function('public', 'reject_payment_submission', array['uuid', 'text'],
  'reject_payment_submission(submission, remarks) exists');
select has_function('public', 'pending_payment_confirmations_count', array[]::text[],
  'pending_payment_confirmations_count() exists');

select is_definer('public', 'verify_payment_submission', array['uuid', 'uuid', 'date', 'text'],
  'verify is SECURITY DEFINER');
select is_definer('public', 'reject_payment_submission', array['uuid', 'text'],
  'reject is SECURITY DEFINER');
select is_definer('public', 'pending_payment_confirmations_count', array[]::text[],
  'count is SECURITY DEFINER');
select ok((select bool_and(proconfig @> array['search_path=""']) from pg_proc
            where oid in ('public.verify_payment_submission(uuid, uuid, date, text)'::regprocedure,
                          'public.reject_payment_submission(uuid, text)'::regprocedure,
                          'public.pending_payment_confirmations_count()'::regprocedure,
                          'public.post_verified_contribution(uuid, uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind, text)'::regprocedure,
                          'public.record_contribution(uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind)'::regprocedure)),
  'every S16 function (and the replaced record_contribution) pins search_path to empty');

select ok(has_function_privilege('authenticated',
  'public.verify_payment_submission(uuid, uuid, date, text)', 'execute')
  and has_function_privilege('authenticated', 'public.reject_payment_submission(uuid, text)', 'execute')
  and has_function_privilege('authenticated', 'public.pending_payment_confirmations_count()', 'execute'),
  'authenticated may execute the review functions (is_admin() decides)');
select ok(not has_function_privilege('anon',
  'public.verify_payment_submission(uuid, uuid, date, text)', 'execute')
  and not has_function_privilege('anon', 'public.reject_payment_submission(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.pending_payment_confirmations_count()', 'execute'),
  'anon may execute none of the review functions');
select ok(not has_function_privilege('service_role',
  'public.verify_payment_submission(uuid, uuid, date, text)', 'execute')
  and not has_function_privilege('service_role', 'public.reject_payment_submission(uuid, text)', 'execute')
  and not has_function_privilege('service_role', 'public.pending_payment_confirmations_count()', 'execute'),
  'service_role may execute none of the review functions');
select ok(
  not has_function_privilege('authenticated', 'public.post_verified_contribution(uuid, uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind, text)', 'execute')
  and not has_function_privilege('anon', 'public.post_verified_contribution(uuid, uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind, text)', 'execute')
  and not has_function_privilege('service_role', 'public.post_verified_contribution(uuid, uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind, text)', 'execute'),
  'the internal posting path is not executable by any API role');
select ok(not has_function_privilege('authenticated', 'public.payment_review_remarks(text)', 'execute'),
  'the remarks helper is not executable by API roles');
select ok(has_function_privilege('authenticated',
  'public.record_contribution(uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind)', 'execute')
  and not has_function_privilege('anon',
  'public.record_contribution(uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind)', 'execute'),
  'record_contribution grants unchanged by the refactor');
select ok(pg_get_functiondef('public.verify_payment_submission(uuid, uuid, date, text)'::regprocedure)
            ~* 'contribution_payment_submissions s\s+where s\.id = p_submission_id\s+for update'
  and pg_get_functiondef('public.reject_payment_submission(uuid, text)'::regprocedure)
            ~* 'contribution_payment_submissions s\s+where s\.id = p_submission_id\s+for update',
  'both review functions lock the submission row FOR UPDATE (serialises concurrent reviews)');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('e1111111-1111-4111-8111-111111111111', 'vq.admin@example.test'),
  ('e2222222-2222-4222-8222-222222222222', 'vq.member.a@example.test'),
  ('e3333333-3333-4333-8333-333333333333', 'vq.member.b@example.test');
update public.profiles set role = 'admin' where id = 'e1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status) values
  ('ea000000-0000-4000-8000-00000000000a', 'VQA-9000001', 'Fake VQ Member A', 'active'),
  ('eb000000-0000-4000-8000-00000000000b', 'VQB-9000002', 'Fake VQ Member B', 'active');
update public.profiles set member_id = 'ea000000-0000-4000-8000-00000000000a'
 where id = 'e2222222-2222-4222-8222-222222222222';
update public.profiles set member_id = 'eb000000-0000-4000-8000-00000000000b'
 where id = 'e3333333-3333-4333-8333-333333333333';
insert into public.financial_accounts (id, name, type, is_active) values
  ('ee000000-0000-4000-8000-000000000001', 'VQ Vault (fake)', 'cash', true),
  ('ee000000-0000-4000-8000-000000000002', 'VQ Bank (fake)', 'bank', true),
  ('ee000000-0000-4000-8000-000000000003', 'VQ Closed (fake)', 'cash', true);

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon, service_role;

-- Snapshot of every money figure: balances, member totals, ledger and contribution rows.
create function pg_temp.money_snapshot() returns text language sql as $$
  select concat_ws(' || ',
    (select coalesce(string_agg(b::text, '|' order by b.account_id), '')
       from public.account_balances b),
    (select coalesce(string_agg(t::text, '|' order by t.member_id), '')
       from public.member_contribution_totals t),
    (select count(*)::text from public.financial_transactions),
    (select count(*)::text from public.contributions))
$$;
create function pg_temp.balance(p_account uuid) returns numeric language sql as $$
  select coalesce((select b.balance_centavos from public.account_balances b
                    where b.account_id = p_account), 0)
$$;
create function pg_temp.savings(p_member uuid) returns numeric language sql as $$
  select t.total_savings_centavos from public.member_contribution_totals t
   where t.member_id = p_member
$$;
create function pg_temp.contributed(p_member uuid) returns numeric language sql as $$
  select t.total_contributions_centavos from public.member_contribution_totals t
   where t.member_id = p_member
$$;

create temporary table _base on commit drop as
select (select count(*)::int from public.contribution_payment_submissions
         where status = 'pending') as pending;
grant select on _base to authenticated;

-- ===========================================================================
-- Members submit (S15 path)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e2222222-2222-4222-8222-222222222222","role":"authenticated"}';
insert into _ids select 's1', public.submit_contribution_payment(
  12345, current_date - 10, 'bank_transfer', 'REF-S1', 'ee000000-0000-4000-8000-000000000001',
  'November dues');
insert into _ids select 's2', public.submit_contribution_payment(5000, current_date - 5, 'cash');
insert into _ids select 's3', public.submit_contribution_payment(7000, current_date - 4, 'e_wallet',
  null, 'ee000000-0000-4000-8000-000000000003');
insert into _ids select 's4', public.submit_contribution_payment(999, current_date - 2, 'cash');
set local request.jwt.claims = '{"sub":"e3333333-3333-4333-8333-333333333333","role":"authenticated"}';
insert into _ids select 's5', public.submit_contribution_payment(2500, current_date - 1, 'cash');

-- ===========================================================================
-- Members and anon cannot review or count
-- ===========================================================================
set local request.jwt.claims = '{"sub":"e2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$select public.verify_payment_submission((select id from _ids where k = 's1'),
      'ee000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'a member cannot verify (even their own submission)');
select throws_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's1'), 'no')$$,
  '42501', null, 'a member cannot reject');
select throws_ok($$select public.pending_payment_confirmations_count()$$,
  '42501', null, 'a member cannot read the pending count');

reset role;
set local request.jwt.claims = '';
set local role anon;
select throws_ok(
  $$select public.verify_payment_submission('00000000-0000-4000-8000-000000000000',
      '00000000-0000-4000-8000-000000000000')$$,
  '42501', null, 'anon cannot verify');
select throws_ok(
  $$select public.reject_payment_submission('00000000-0000-4000-8000-000000000000', 'x')$$,
  '42501', null, 'anon cannot reject');
select throws_ok($$select public.pending_payment_confirmations_count()$$,
  '42501', null, 'anon cannot read the pending count');

reset role;
select is((select count(*)::int from public.contribution_payment_submissions s
            where s.id in (select id from _ids) and s.status = 'pending'),
  5, 'failed attempts left all five submissions pending');

-- ===========================================================================
-- Admin: count, then verify S1 with defaults (fund location = hint, date = paid_on)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is(public.pending_payment_confirmations_count(), (select pending from _base) + 5,
  'admin count = pending submissions (5 new)');

reset role;
create temporary table _before on commit drop as
select pg_temp.balance('ee000000-0000-4000-8000-000000000001') as vault,
       pg_temp.balance('ee000000-0000-4000-8000-000000000002') as bank,
       pg_temp.savings('ea000000-0000-4000-8000-00000000000a') as a_savings,
       pg_temp.contributed('ea000000-0000-4000-8000-00000000000a') as a_contributed,
       pg_temp.savings('eb000000-0000-4000-8000-00000000000b') as b_savings,
       (select count(*) from public.financial_transactions) as ledger_rows,
       (select count(*) from public.contributions) as contribution_rows;

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok(
  $$insert into _ids select 'c1', public.verify_payment_submission(
      (select id from _ids where k = 's1'), null, null, E'  Checked bank statement \n')$$,
  'admin verifies S1 (fund location and date defaulted)');

reset role;
select is((select count(*)::int from public.contributions) - (select contribution_rows from _before)::int,
  1, 'exactly one contribution row created');
select is((select count(*)::int from public.financial_transactions) - (select ledger_rows from _before)::int,
  1, 'exactly one ledger row created');
select ok(exists (
  select 1 from public.contributions c
   where c.id = (select id from _ids where k = 'c1')
     and c.status = 'verified' and c.kind = 'contribution'
     and c.member_id = 'ea000000-0000-4000-8000-00000000000a'
     and c.amount_centavos = 12345
     and c.account_id = 'ee000000-0000-4000-8000-000000000001'
     and c.txn_date = current_date - 10
     and c.payment_method = 'bank_transfer' and c.reference_no = 'REF-S1'
     and c.verified_by = 'e1111111-1111-4111-8111-111111111111' and c.verified_at is not null
     and c.recorded_by = 'e1111111-1111-4111-8111-111111111111'
     and c.remarks = 'Checked bank statement'),
  'verified contribution: submission''s member/amount/method/ref, hint account, paid_on date');
select ok(exists (
  select 1 from public.financial_transactions t
    join public.contributions c on c.ledger_transaction_id = t.id
   where c.id = (select id from _ids where k = 'c1')
     and t.approval_status = 'approved' and t.txn_type = 'contribution'
     and t.direction = 'in' and t.category = 'none'
     and t.amount_centavos = 12345
     and t.account_id = 'ee000000-0000-4000-8000-000000000001'
     and t.member_id = 'ea000000-0000-4000-8000-00000000000a'
     and t.txn_date = current_date - 10
     and t.source_table = 'public.contributions' and t.source_id = c.id
     and t.approved_by = 'e1111111-1111-4111-8111-111111111111'
     and t.description like '%payment confirmation PS-%'),
  'approved inflow ledger row linked both ways with source_table/source_id (S14 rules)');
select is((select count(*)::int from public.financial_transactions t
            where t.source_table = 'public.contributions'
              and t.source_id = (select id from _ids where k = 'c1')),
  1, 'exactly one ledger row sourced from the new contribution');
select is(pg_temp.balance('ee000000-0000-4000-8000-000000000001') - (select vault from _before),
  12345::numeric, 'fund location balance rose by exactly the amount');
select is(pg_temp.balance('ee000000-0000-4000-8000-000000000002'), (select bank from _before),
  'other fund location unchanged');
select is(pg_temp.contributed('ea000000-0000-4000-8000-00000000000a') - (select a_contributed from _before),
  12345::numeric, 'member A total contributions rose by exactly the amount');
select is(pg_temp.savings('ea000000-0000-4000-8000-00000000000a') - (select a_savings from _before),
  12345::numeric, 'member A total savings rose by exactly the amount');
select is(pg_temp.savings('eb000000-0000-4000-8000-00000000000b'), (select b_savings from _before),
  'member B totals unchanged');
select ok(exists (
  select 1 from public.contribution_payment_submissions s
   where s.id = (select id from _ids where k = 's1')
     and s.status = 'verified'
     and s.contribution_id = (select id from _ids where k = 'c1')
     and s.reviewed_by = 'e1111111-1111-4111-8111-111111111111'
     and s.reviewed_at is not null
     and s.review_remarks = 'Checked bank statement'),
  'S1 verified, linked, reviewed_by/reviewed_at stamped, remarks trimmed');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.contribution_payment_submissions' and l.action = 'UPDATE'
     and l.record_id = (select id from _ids where k = 's1')::text
     and l.actor_id = 'e1111111-1111-4111-8111-111111111111'
     and l.changed_fields @> array['status', 'reviewed_by', 'reviewed_at', 'contribution_id']),
  'audit row written for the verification (actor = admin)');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.contributions' and l.action = 'INSERT'
     and l.record_id = (select id from _ids where k = 'c1')::text
     and l.actor_id = 'e1111111-1111-4111-8111-111111111111'),
  'audit row written for the created contribution');

-- ===========================================================================
-- Decided exactly once
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is(public.pending_payment_confirmations_count(), (select pending from _base) + 4,
  'count dropped by one after the verification');
select throws_ok(
  $$select public.verify_payment_submission((select id from _ids where k = 's1'),
      'ee000000-0000-4000-8000-000000000002')$$,
  '55000', null, 'double verify fails');
select throws_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's1'), 'changed my mind')$$,
  '55000', null, 'reject after verify fails');

reset role;
select is((select count(*)::int from public.contributions) - (select contribution_rows from _before)::int,
  1, 'still exactly one contribution after the failed second decisions');
select is(pg_temp.balance('ee000000-0000-4000-8000-000000000001') - (select vault from _before),
  12345::numeric, 'balance moved exactly once');
-- Belt and braces: even the owner cannot re-decide a verified submission (S15 trigger).
select throws_ok(
  $$update public.contribution_payment_submissions
       set status = 'rejected', review_remarks = 'x', contribution_id = null
     where id = (select id from _ids where k = 's1')$$,
  '42501', null, 'owner cannot flip a verified submission to rejected');

-- ===========================================================================
-- Verify S2 with an explicit fund location and transaction date
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok(
  $$insert into _ids select 'c2', public.verify_payment_submission(
      (select id from _ids where k = 's2'), 'ee000000-0000-4000-8000-000000000002',
      current_date - 3)$$,
  'admin verifies S2 into the bank with an explicit date');
reset role;
select ok(exists (
  select 1 from public.contributions c
   where c.id = (select id from _ids where k = 'c2')
     and c.account_id = 'ee000000-0000-4000-8000-000000000002'
     and c.txn_date = current_date - 3 and c.amount_centavos = 5000
     and c.remarks is null),
  'S2 contribution uses the chosen fund location and date; no remarks');
select is(pg_temp.balance('ee000000-0000-4000-8000-000000000002') - (select bank from _before),
  5000::numeric, 'bank balance rose by exactly S2''s amount');
select ok(exists (
  select 1 from public.contribution_payment_submissions s
   where s.id = (select id from _ids where k = 's2') and s.status = 'verified'
     and s.review_remarks is null and s.contribution_id = (select id from _ids where k = 'c2')),
  'S2 verified without remarks');

-- ===========================================================================
-- Verification failures leave no trace
-- ===========================================================================
reset role;
-- S3's hinted fund location is closed after S3 was submitted.
update public.financial_accounts set is_active = false
 where id = 'ee000000-0000-4000-8000-000000000003';
create temporary table _snap1 on commit drop as select pg_temp.money_snapshot() as s;

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.verify_payment_submission((select id from _ids where k = 's4'), null)$$,
  '22004', null, 'no fund location and no hint → verify refused');

select throws_ok(
  $$select public.verify_payment_submission((select id from _ids where k = 's3'), null)$$,
  '22023', 'fund location not found or inactive', 'an inactive hinted fund location is refused');
select throws_ok(
  $$select public.verify_payment_submission('00000000-0000-4000-8000-000000000000',
      'ee000000-0000-4000-8000-000000000001')$$,
  '22023', 'payment confirmation not found', 'unknown submission refused');
select throws_ok(
  $$select public.verify_payment_submission(null, 'ee000000-0000-4000-8000-000000000001')$$,
  '22004', null, 'null submission refused');
select throws_ok(
  $$select public.verify_payment_submission((select id from _ids where k = 's4'),
      'ee000000-0000-4000-8000-000000000001', null, repeat('x', 501))$$,
  '22023', null, 'verify remarks over 500 characters refused');

reset role;
select is(pg_temp.money_snapshot(), (select s from _snap1),
  'failed verifications changed no balance, total, ledger or contribution');
select is((select count(*)::int from public.contribution_payment_submissions s
            where s.id in (select id from _ids where k in ('s3', 's4')) and s.status = 'pending'),
  2, 'S3 and S4 are still pending');

-- ===========================================================================
-- Reject S3: remarks required, zero financial effect
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's3'), null)$$,
  '22004', null, 'reject without remarks refused');
select throws_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's3'), '')$$,
  '22004', null, 'reject with empty remarks refused');
select throws_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's3'), '    ')$$,
  '22004', null, 'reject with blank remarks refused');
select throws_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's3'), E'\t\n\r ')$$,
  '22004', null, 'reject with whitespace-only (tabs/newlines) remarks refused');
select throws_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's3'), repeat('y', 501))$$,
  '22023', null, 'reject remarks over 500 characters refused');
select throws_ok(
  $$select public.reject_payment_submission(null, 'reason')$$,
  '22004', null, 'reject of a null submission refused');
select throws_ok(
  $$select public.reject_payment_submission('00000000-0000-4000-8000-000000000000', 'reason')$$,
  '22023', null, 'reject of an unknown submission refused');
select ok((select status = 'pending' from public.contribution_payment_submissions
            where id = (select id from _ids where k = 's3')),
  'S3 still pending after refused rejections');
select lives_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's3'),
      E'\t No matching e-wallet transfer found  ')$$,
  'admin rejects S3 with remarks');

reset role;
select is(pg_temp.money_snapshot(), (select s from _snap1),
  'rejection has zero financial effect (balances, totals, ledger, contributions identical)');
select ok(exists (
  select 1 from public.contribution_payment_submissions s
   where s.id = (select id from _ids where k = 's3')
     and s.status = 'rejected'
     and s.reviewed_by = 'e1111111-1111-4111-8111-111111111111'
     and s.reviewed_at is not null
     and s.review_remarks = 'No matching e-wallet transfer found'
     and s.contribution_id is null),
  'S3 rejected, reviewed_by/at stamped, remarks trimmed, no contribution');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.contribution_payment_submissions' and l.action = 'UPDATE'
     and l.record_id = (select id from _ids where k = 's3')::text
     and l.actor_id = 'e1111111-1111-4111-8111-111111111111'
     and l.new_data ->> 'status' = 'rejected'
     and l.changed_fields @> array['status', 'review_remarks']),
  'audit row written for the rejection');

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.verify_payment_submission((select id from _ids where k = 's3'),
      'ee000000-0000-4000-8000-000000000001')$$,
  '55000', null, 'verify after reject fails');
select throws_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's3'), 'again')$$,
  '55000', null, 'double reject fails');
reset role;
select is(pg_temp.money_snapshot(), (select s from _snap1),
  'failed second decisions on S3 had no financial effect');

-- ===========================================================================
-- D13: an inactive member's confirmation cannot be verified (admin must reject)
-- ===========================================================================
update public.members set status = 'inactive' where id = 'eb000000-0000-4000-8000-00000000000b';
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_like(
  $$select public.verify_payment_submission((select id from _ids where k = 's5'),
      'ee000000-0000-4000-8000-000000000001')$$,
  '%is inactive and cannot receive contributions; reject this payment confirmation instead%',
  'inactive member: verify refused with a hint to reject');
reset role;
select is(pg_temp.money_snapshot(), (select s from _snap1),
  'refused verification for an inactive member had no financial effect');
select ok((select status = 'pending' from public.contribution_payment_submissions
            where id = (select id from _ids where k = 's5')),
  'S5 still pending');
update public.members set status = 'suspended' where id = 'eb000000-0000-4000-8000-00000000000b';
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.verify_payment_submission((select id from _ids where k = 's5'),
      'ee000000-0000-4000-8000-000000000001')$$,
  '22023', null, 'suspended member: verify refused');
select lives_ok(
  $$select public.reject_payment_submission((select id from _ids where k = 's5'),
      'Member is suspended')$$,
  'the inactive/suspended member''s confirmation can be rejected');
reset role;
select is(pg_temp.money_snapshot(), (select s from _snap1),
  'rejecting the suspended member''s confirmation had no financial effect');

-- ===========================================================================
-- Member view after review; final count
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is((select status::text from public.contribution_payment_submissions
            where id = (select id from _ids where k = 's1')),
  'verified', 'member A sees their submission as verified');
select is((select amount_centavos from public.contributions
            where id = (select id from _ids where k = 'c1')),
  12345::bigint, 'member A sees the contribution created from their confirmation');
select is((select count(*)::int from public.contribution_payment_submissions
            where id = (select id from _ids where k = 's5')),
  0, 'member A cannot see member B''s submission');

set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is(public.pending_payment_confirmations_count(), (select pending from _base) + 1,
  'count = only S4 left pending among the fixtures');
select ok(public.pending_payment_confirmations_count()
          = (select count(*)::int from public.contribution_payment_submissions where status = 'pending'),
  'count equals the pending rows the admin can read');

-- ===========================================================================
-- record_contribution still works through the shared path (refactor regression)
-- ===========================================================================
select lives_ok(
  $$insert into _ids select 'c3', public.record_contribution(
      'ea000000-0000-4000-8000-00000000000a', current_date, 100, 'cash',
      'ee000000-0000-4000-8000-000000000001', 'R-1', 'direct', 'contribution')$$,
  'record_contribution still records a verified contribution');
reset role;
select ok(exists (
  select 1 from public.contributions c
    join public.financial_transactions t on t.id = c.ledger_transaction_id
   where c.id = (select id from _ids where k = 'c3')
     and c.status = 'verified' and c.remarks = 'direct'
     and t.source_id = c.id and t.source_table = 'public.contributions'
     and t.description not like '%payment confirmation%'),
  'record_contribution ledger row unchanged in shape');
set local role authenticated;
set local request.jwt.claims = '{"sub":"e2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', current_date, 100,
      'cash', 'ee000000-0000-4000-8000-000000000001')$$,
  '42501', 'only administrators can record contributions',
  'record_contribution still admin-only');
reset role;

select * from finish();
rollback;
