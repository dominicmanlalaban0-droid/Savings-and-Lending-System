-- S14 · Admin records a contribution.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end. Owner-inserted fixtures carry explicit CT-9xxxxx / TX-9xxxxx codes;
-- only record_contribution() draws from the code sequences (a gap is the only
-- non-rollbackable effect; no setval is used).
begin;

select plan(148);

-- ===========================================================================
-- Structure
-- ===========================================================================
select has_table('public', 'contributions', 'contributions exists');
select has_view('public', 'contribution_details', 'contribution_details view exists');
select has_view('public', 'member_contribution_totals', 'member_contribution_totals view exists');

select enum_has_labels('public', 'contribution_status', array['pending', 'verified', 'rejected'],
  'contribution_status labels');
select enum_has_labels('public', 'contribution_kind', array['contribution', 'withdrawal'],
  'contribution_kind labels (D9)');
select enum_has_labels('public', 'payment_method',
  array['cash', 'bank_transfer', 'e_wallet', 'other'], 'payment_method labels');

select columns_are('public', 'contributions',
  array['id', 'contribution_code', 'member_id', 'txn_date', 'amount_centavos', 'kind',
        'payment_method', 'account_id', 'reference_no', 'status', 'verified_by', 'verified_at',
        'remarks', 'ledger_transaction_id', 'reverses_contribution_id', 'recorded_by',
        'created_at'],
  'contributions columns (member name is not duplicated)');
select col_type_is('public', 'contributions', 'amount_centavos', 'bigint',
  'amount is bigint centavos (D1)');
select col_not_null('public', 'contributions', 'amount_centavos', 'amount not null');
select col_not_null('public', 'contributions', 'status', 'status not null');
select col_is_unique('public', 'contributions', 'contribution_code', 'contribution_code unique');
select col_is_unique('public', 'contributions', 'ledger_transaction_id',
  'a ledger row backs at most one contribution');
select col_is_unique('public', 'contributions', 'reverses_contribution_id',
  'a contribution can be reversed at most once');
select fk_ok('public', 'contributions', 'member_id', 'public', 'members', 'id',
  'member_id references members');
select fk_ok('public', 'contributions', 'account_id', 'public', 'financial_accounts', 'id',
  'account_id references financial_accounts');
select fk_ok('public', 'contributions', 'ledger_transaction_id',
  'public', 'financial_transactions', 'id', 'ledger_transaction_id references the ledger');
select fk_ok('public', 'contributions', 'reverses_contribution_id',
  'public', 'contributions', 'id', 'reverses_contribution_id references contributions');
select columns_are('public', 'contribution_details',
  array['id', 'contribution_code', 'member_id', 'member_code', 'member_name', 'txn_date',
        'amount_centavos', 'kind', 'payment_method', 'account_id', 'account_name',
        'reference_no', 'status', 'verified_by', 'verified_at', 'remarks',
        'ledger_transaction_id', 'ledger_txn_code', 'reverses_contribution_id', 'recorded_by',
        'created_at'],
  'contribution_details covers every M3 field');
select col_type_is('public', 'member_contribution_totals', 'total_contributions_centavos',
  'numeric', 'total contributions is exact numeric');
select col_type_is('public', 'member_contribution_totals', 'total_withdrawals_centavos',
  'numeric', 'total withdrawals is exact numeric');
select col_type_is('public', 'member_contribution_totals', 'total_savings_centavos',
  'numeric', 'total savings is exact numeric');
select ok((select relrowsecurity from pg_class where oid = 'public.contributions'::regclass),
  'RLS enabled on contributions');
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class
    where oid = 'public.contribution_details'::regclass),
  'contribution_details is security_invoker');
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class
    where oid = 'public.member_contribution_totals'::regclass),
  'member_contribution_totals is security_invoker');
select has_trigger('public', 'contributions', 'audit_log_change', 'contributions are audited');

select is_definer('public', 'record_contribution',
  array['uuid', 'date', 'bigint', 'payment_method', 'uuid', 'text', 'text', 'contribution_kind'],
  'record_contribution is SECURITY DEFINER');
select ok(
  (select proconfig @> array['search_path=""'] from pg_proc
    where oid = 'public.record_contribution(uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind)'::regprocedure),
  'record_contribution pins search_path to empty');
select ok(has_function_privilege('authenticated',
  'public.record_contribution(uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind)',
  'execute'), 'authenticated may execute record_contribution (admin check inside)');
select ok(not has_function_privilege('anon',
  'public.record_contribution(uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind)',
  'execute'), 'anon may not execute record_contribution');
select ok(not has_function_privilege('service_role',
  'public.record_contribution(uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind)',
  'execute'), 'service_role may not execute record_contribution');

select ok(not has_table_privilege('authenticated', 'public.contributions',
  'insert, update, delete, truncate'), 'authenticated has no direct write on contributions');
select ok(not has_table_privilege('service_role', 'public.contributions',
  'insert, update, delete, truncate'), 'service_role has no direct write on contributions');
select ok(not has_table_privilege('anon', 'public.contributions', 'select'),
  'anon cannot select contributions');
select ok(not has_table_privilege('anon', 'public.contribution_details', 'select'),
  'anon cannot select contribution_details');
select ok(not has_table_privilege('anon', 'public.member_contribution_totals', 'select'),
  'anon cannot select member_contribution_totals');
select ok(not has_sequence_privilege('authenticated', 'public.contribution_code_seq', 'usage'),
  'authenticated cannot use the contribution code sequence');

select is(
  (select count(*)::int from public.financial_transactions t
    where t.txn_type = 'contribution'
      and not exists (select 1 from public.contributions c
                       where c.id = t.source_id and c.ledger_transaction_id = t.id)),
  0, 'no contribution-type ledger row (seed included) lacks its linked contribution');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('e1111111-1111-4111-8111-111111111111', 'contrib.admin@example.test'),
  ('e2222222-2222-4222-8222-222222222222', 'contrib.member.a@example.test'),
  ('e3333333-3333-4333-8333-333333333333', 'contrib.member.b@example.test');
update public.profiles set role = 'admin' where id = 'e1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, email, status) values
  ('ea000000-0000-4000-8000-00000000000a', 'CTA-9000001', 'Fake Contrib Member A',
   'contrib.member.a@example.test', 'active'),
  ('eb000000-0000-4000-8000-00000000000b', 'CTB-9000002', 'Fake Contrib Member B',
   'contrib.member.b@example.test', 'active'),
  ('ec000000-0000-4000-8000-00000000000c', 'CTI-9000003', 'Fake Inactive Member',
   null, 'inactive');
update public.profiles set member_id = 'ea000000-0000-4000-8000-00000000000a'
 where id = 'e2222222-2222-4222-8222-222222222222';
update public.profiles set member_id = 'eb000000-0000-4000-8000-00000000000b'
 where id = 'e3333333-3333-4333-8333-333333333333';
insert into public.financial_accounts (id, name, type, is_active) values
  ('ef000000-0000-4000-8000-000000000001', 'Contrib Vault (fake)', 'cash', true),
  ('ef000000-0000-4000-8000-000000000002', 'Closed Vault (fake)', 'cash', false),
  ('ef000000-0000-4000-8000-000000000003', 'Overdraft Vault (fake)', 'cash', true);
insert into public.members (id, member_code, full_name, status) values
  ('e4000000-0000-4000-8000-00000000000d', 'CTD-9000004', 'Fake Contrib Member D', 'active');

-- Ids returned by record_contribution(), shared across role switches.
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon, service_role;

-- ===========================================================================
-- Admin records contributions
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';

select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000001'), 0::numeric,
  'fresh account starts at 0');

select lives_ok(
  $$insert into _ids select 'c1', public.record_contribution(
      'ea000000-0000-4000-8000-00000000000a', '2026-04-01', 123456, 'cash',
      'ef000000-0000-4000-8000-000000000001', '  OR-1  ', '  first  ')$$,
  'admin records a contribution');

select is((select count(*)::int from public.financial_transactions
            where source_table = 'public.contributions'
              and source_id = (select id from _ids where k = 'c1')), 1,
  'exactly one ledger row is posted for the contribution');
select ok(exists (
  select 1 from public.financial_transactions t
    join public.contributions c on c.ledger_transaction_id = t.id
   where c.id = (select id from _ids where k = 'c1')
     and t.approval_status = 'approved' and t.txn_type = 'contribution' and t.direction = 'in'
     and t.category = 'none' and t.amount_centavos = 123456
     and t.account_id = 'ef000000-0000-4000-8000-000000000001'
     and t.member_id = 'ea000000-0000-4000-8000-00000000000a' and t.txn_date = '2026-04-01'
     and t.approved_by = 'e1111111-1111-4111-8111-111111111111'
     and t.recorded_by = 'e1111111-1111-4111-8111-111111111111'
     and t.reference_no = 'OR-1' and t.source_id = c.id),
  'the linked ledger row is approved, in, same amount/account/date/member, sourced from it');
select ok(exists (
  select 1 from public.contributions c
   where c.id = (select id from _ids where k = 'c1')
     and c.status = 'verified' and c.kind = 'contribution' and c.payment_method = 'cash'
     and c.verified_by = 'e1111111-1111-4111-8111-111111111111' and c.verified_at is not null
     and c.recorded_by = 'e1111111-1111-4111-8111-111111111111'
     and c.reference_no = 'OR-1' and c.remarks = 'first'
     and c.contribution_code ~ '^CT-[0-9]{6}$'),
  'the contribution is verified by the caller, trimmed, with a CT- code');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000001'), 123456::numeric,
  'the fund location balance moves by exactly the amount');
select ok(exists (
  select 1 from public.contribution_details d
   where d.id = (select id from _ids where k = 'c1')
     and d.member_code = 'CTA-9000001' and d.member_name = 'Fake Contrib Member A'
     and d.account_name = 'Contrib Vault (fake)' and d.ledger_txn_code ~ '^TX-[0-9]{6}$'),
  'contribution_details adds member code/name, fund location and ledger code');

-- Withdrawal (D9)
select lives_ok(
  $$insert into _ids select 'w1', public.record_contribution(
      'ea000000-0000-4000-8000-00000000000a', '2026-04-02', 23456, 'cash',
      'ef000000-0000-4000-8000-000000000001', null, null, 'withdrawal')$$,
  'admin records a savings withdrawal within the balance');
select ok(exists (
  select 1 from public.financial_transactions t
    join public.contributions c on c.ledger_transaction_id = t.id
   where c.id = (select id from _ids where k = 'w1')
     and t.direction = 'out' and t.amount_centavos = 23456 and t.approval_status = 'approved'),
  'a withdrawal posts an approved OUT ledger row');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000001'), 100000::numeric,
  'the withdrawal reduces the fund location balance');
select results_eq(
  $$select total_contributions_centavos, total_withdrawals_centavos, total_savings_centavos
      from public.member_contribution_totals
     where member_id = 'ea000000-0000-4000-8000-00000000000a'$$,
  $$values (123456::numeric, 23456::numeric, 100000::numeric)$$,
  'totals: contributions, withdrawals and savings = contributions − withdrawals (D9)');

select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-03',
      100001, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null, 'withdrawal')$$,
  '22023', null, 'a withdrawal over the savings balance is rejected');
select throws_ok(
  $$select public.record_contribution('eb000000-0000-4000-8000-00000000000b', '2026-04-03',
      1, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null, 'withdrawal')$$,
  '22023', null, 'a withdrawal with zero savings is rejected');
select throws_ok(
  $$select public.record_contribution('ec000000-0000-4000-8000-00000000000c', '2026-04-03',
      1000, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22023', null, 'an inactive member is rejected');
select throws_ok(
  $$select public.record_contribution('ed000000-0000-4000-8000-00000000000d', '2026-04-03',
      1000, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22023', null, 'an unknown member is rejected');
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-03',
      1000, 'cash', 'ef000000-0000-4000-8000-000000000002', null, null)$$,
  '22023', null, 'an inactive fund location is rejected');
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-03',
      0, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22023', null, 'amount 0 is rejected');
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-03',
      -100, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22023', null, 'a negative amount is rejected');
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-03',
      100000000000001, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22023', null, 'an amount over the 1e14 cap is rejected');
select throws_ok(
  $$select public.record_contribution(null, '2026-04-03',
      100, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22004', null, 'a missing member is rejected');
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-03',
      100, null, 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22004', null, 'a missing payment method is rejected');
select is((select count(*)::int from public.contributions
            where member_id in ('ea000000-0000-4000-8000-00000000000a',
                                'eb000000-0000-4000-8000-00000000000b',
                                'ec000000-0000-4000-8000-00000000000c')), 2,
  'rejected calls left no contribution rows');
select is((select count(*)::int from public.financial_transactions
            where account_id = 'ef000000-0000-4000-8000-000000000001'), 2,
  'rejected calls left no ledger rows');

select lives_ok(
  $$insert into _ids select 'b1', public.record_contribution(
      'eb000000-0000-4000-8000-00000000000b', '2026-04-05', 5000, 'e_wallet',
      'ef000000-0000-4000-8000-000000000001', 'GC-1', null)$$,
  'admin records a contribution for member B');

select throws_ok(
  $$select public.record_transaction('2026-04-05', 'contribution', 'in', 100,
      'ef000000-0000-4000-8000-000000000001', 'ad-hoc contribution',
      p_member_id => 'ea000000-0000-4000-8000-00000000000a', p_approve => true)$$,
  '23514', null, 'record_transaction cannot create a contribution-type ledger row');
-- A contribution's ledger row cannot be reversed on its own (would desync savings).
select throws_ok(
  $$select public.reverse_transaction(
      (select ledger_transaction_id from public.contributions
        where id = (select id from _ids where k = 'c1')), 'probe')$$,
  '55000', null, 'reverse_transaction refuses a contribution''s ledger row');
reset role;

-- ===========================================================================
-- Atomicity: a failure on either side rolls back both
-- ===========================================================================
create function pg_temp.fail_contribution_ledger() returns trigger language plpgsql as $$
begin
  if new.source_table = 'public.contributions' then
    raise exception 'forced ledger failure';
  end if;
  return new;
end;
$$;
create function pg_temp.fail_contribution_insert() returns trigger language plpgsql as $$
begin
  raise exception 'forced contribution failure';
end;
$$;

create trigger zz_force_fail after insert on public.financial_transactions
  for each row execute function pg_temp.fail_contribution_ledger();

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.record_contribution('eb000000-0000-4000-8000-00000000000b', '2026-04-06',
      7000, 'cash', 'ef000000-0000-4000-8000-000000000001', 'ATOMIC-1', null)$$,
  'P0001', 'forced ledger failure', 'a failure in ledger posting aborts record_contribution');
select is((select count(*)::int from public.contributions
            where member_id = 'eb000000-0000-4000-8000-00000000000b'), 1,
  'ledger failure: no contribution row remains');
select is((select count(*)::int from public.financial_transactions
            where reference_no = 'ATOMIC-1'), 0,
  'ledger failure: no ledger row remains');
reset role;

drop trigger zz_force_fail on public.financial_transactions;
create trigger zz_force_fail after insert on public.contributions
  for each row execute function pg_temp.fail_contribution_insert();

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.record_contribution('eb000000-0000-4000-8000-00000000000b', '2026-04-06',
      7000, 'cash', 'ef000000-0000-4000-8000-000000000001', 'ATOMIC-2', null)$$,
  'P0001', 'forced contribution failure',
  'a failure inserting the contribution aborts record_contribution');
select is((select count(*)::int from public.financial_transactions
            where reference_no = 'ATOMIC-2'), 0,
  'contribution failure: the already-posted ledger row is rolled back');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000001'), 105000::numeric,
  'account balance unchanged by the failed calls');
reset role;
drop trigger zz_force_fail on public.contributions;

-- ===========================================================================
-- Totals count verified rows only (owner inserts pending/rejected rows)
-- ===========================================================================
insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos, kind,
  payment_method, account_id, status, recorded_by)
values
  ('CT-900001', 'ea000000-0000-4000-8000-00000000000a', '2026-04-10', 999999, 'contribution',
   'cash', 'ef000000-0000-4000-8000-000000000001', 'pending', 'e1111111-1111-4111-8111-111111111111'),
  ('CT-900002', 'ea000000-0000-4000-8000-00000000000a', '2026-04-10', 888888, 'contribution',
   'cash', 'ef000000-0000-4000-8000-000000000001', 'rejected', 'e1111111-1111-4111-8111-111111111111'),
  ('CT-900003', 'ea000000-0000-4000-8000-00000000000a', '2026-04-10', 50000, 'withdrawal',
   'cash', 'ef000000-0000-4000-8000-000000000001', 'pending', 'e1111111-1111-4111-8111-111111111111');

select results_eq(
  $$select total_contributions_centavos, total_withdrawals_centavos, total_savings_centavos,
           verified_count, pending_count
      from public.member_contribution_totals
     where member_id = 'ea000000-0000-4000-8000-00000000000a'$$,
  $$values (123456::numeric, 23456::numeric, 100000::numeric, 2, 2)$$,
  'pending and rejected rows contribute zero to the totals');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000001'), 105000::numeric,
  'pending/rejected contributions do not move the fund balance');

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-11',
      100001, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null, 'withdrawal')$$,
  '22023', null, 'a pending contribution does not raise the withdrawable balance');
select lives_ok(
  $$insert into _ids select 'w2', public.record_contribution(
      'ea000000-0000-4000-8000-00000000000a', '2026-04-11', 100000, 'cash',
      'ef000000-0000-4000-8000-000000000001', null, null, 'withdrawal')$$,
  'withdrawing exactly the savings balance is allowed (pending withdrawal ignored)');
select is((select total_savings_centavos from public.member_contribution_totals
            where member_id = 'ea000000-0000-4000-8000-00000000000a'), 0::numeric,
  'savings is now exactly zero');
reset role;

-- Status/ledger consistency is enforced for the owner too.
select throws_ok(
  $$insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos,
      payment_method, account_id, status, verified_by, verified_at, recorded_by)
    values ('CT-900010', 'ea000000-0000-4000-8000-00000000000a', '2026-04-10', 100, 'cash',
      'ef000000-0000-4000-8000-000000000001', 'verified', 'e1111111-1111-4111-8111-111111111111',
      now(), 'e1111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner cannot insert a verified contribution without a ledger row');
select throws_ok(
  $$insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos,
      payment_method, account_id, status, verified_by, verified_at, recorded_by,
      ledger_transaction_id)
    values ('CT-900011', 'ea000000-0000-4000-8000-00000000000a', '2026-04-01', 999, 'cash',
      'ef000000-0000-4000-8000-000000000001', 'verified', 'e1111111-1111-4111-8111-111111111111',
      now(), 'e1111111-1111-4111-8111-111111111111',
      (select ledger_transaction_id from public.contributions
        where id = (select id from _ids where k = 'b1')))$$,
  '23514', null, 'a ledger row backing another contribution cannot be reused');
-- Ledger txn_type 'contribution' is reserved for rows posted by record_contribution().
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, member_id, approval_status,
      approved_by, approved_at)
    values ('TX-900900', '2026-04-10', 'contribution', 'in', 100,
      'ef000000-0000-4000-8000-000000000001', 'orphan contribution',
      'e1111111-1111-4111-8111-111111111111', 'ea000000-0000-4000-8000-00000000000a', 'approved',
      'e1111111-1111-4111-8111-111111111111', now())$$,
  '23514', null, 'owner cannot insert a contribution ledger row without a contribution source');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, source_table, source_id)
    values ('TX-900902', '2026-04-10', 'receipt', 'in', 100,
      'ef000000-0000-4000-8000-000000000001', 'receipt posing as contribution',
      'e1111111-1111-4111-8111-111111111111', 'public.contributions',
      'ee000000-0000-4000-8000-0000000000aa')$$,
  '23514', null, 'only contribution-type rows may claim a contributions source');
-- The commit-time link check, made immediate so it fires inside this rolled-back test.
set constraints public.financial_transactions_contribution_link immediate;
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, member_id, approval_status,
      approved_by, approved_at, source_table, source_id)
    values ('TX-900903', '2026-04-10', 'contribution', 'in', 100,
      'ef000000-0000-4000-8000-000000000001', 'sourced but never linked',
      'e1111111-1111-4111-8111-111111111111', 'ea000000-0000-4000-8000-00000000000a', 'approved',
      'e1111111-1111-4111-8111-111111111111', now(), 'public.contributions',
      'ee000000-0000-4000-8000-0000000000bb')$$,
  '23503', null, 'a contribution ledger row with no contribution linking back fails the commit check');
set constraints public.financial_transactions_contribution_link deferred;

-- Fixture: sourced from a non-existent contribution (never committed: the test rolls back).
insert into public.financial_transactions (id, txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, recorded_by, member_id, approval_status, approved_by,
  approved_at, source_table, source_id)
values
  ('ee000000-0000-4000-8000-000000000001', 'TX-900901', '2026-04-10', 'contribution', 'in', 100,
   'ef000000-0000-4000-8000-000000000001', 'unlinked fixture',
   'e1111111-1111-4111-8111-111111111111', 'ea000000-0000-4000-8000-00000000000a', 'approved',
   'e1111111-1111-4111-8111-111111111111', now(), 'public.contributions',
   'ee000000-0000-4000-8000-0000000000cc');
select throws_ok(
  $$insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos,
      payment_method, account_id, status, verified_by, verified_at, recorded_by,
      ledger_transaction_id)
    values ('CT-900012', 'ea000000-0000-4000-8000-00000000000a', '2026-04-10', 100, 'cash',
      'ef000000-0000-4000-8000-000000000001', 'verified', 'e1111111-1111-4111-8111-111111111111',
      now(), 'e1111111-1111-4111-8111-111111111111', 'ee000000-0000-4000-8000-000000000001')$$,
  '23514', null, 'a verified contribution must link a ledger row sourced from it');
select throws_ok(
  $$insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos,
      payment_method, account_id, status, recorded_by)
    values ('CT-900013', 'ea000000-0000-4000-8000-00000000000a', '2026-04-10', 0, 'cash',
      'ef000000-0000-4000-8000-000000000001', 'pending', 'e1111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner insert of amount 0 is rejected');
select throws_ok(
  $$insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos,
      payment_method, account_id, status, recorded_by)
    values ('CT-900014', 'ea000000-0000-4000-8000-00000000000a', '2026-04-10', 100000000000001,
      'cash', 'ef000000-0000-4000-8000-000000000001', 'pending',
      'e1111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner insert over the cap is rejected');
select throws_ok(
  $$update public.contributions set status = 'verified',
       verified_by = 'e1111111-1111-4111-8111-111111111111', verified_at = now()
     where contribution_code = 'CT-900001'$$,
  '23514', null, 'pending → verified without a ledger row is rejected');

-- ===========================================================================
-- D13: inactive/suspended members may withdraw, not contribute.
-- D12: no approved outflow may overdraw a fund location.
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok(
  $$select public.record_contribution('e4000000-0000-4000-8000-00000000000d', '2026-05-01',
      10000, 'cash', 'ef000000-0000-4000-8000-000000000003', null, null)$$,
  'D: contribution of 10000 into the overdraft vault');
select lives_ok(
  $$select public.record_contribution('e4000000-0000-4000-8000-00000000000d', '2026-05-01',
      5000, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  'D: contribution of 5000 into another vault (savings 15000)');
reset role;
update public.members set status = 'suspended' where id = 'e4000000-0000-4000-8000-00000000000d';

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.record_contribution('e4000000-0000-4000-8000-00000000000d', '2026-05-02',
      10001, 'cash', 'ef000000-0000-4000-8000-000000000003', null, null, 'withdrawal')$$,
  '23514', null,
  'D12: a withdrawal within savings but 1 centavo over the fund balance is rejected');
select is((select count(*)::int from public.contributions
            where member_id = 'e4000000-0000-4000-8000-00000000000d'), 2,
  'D12: the rejected withdrawal left no contribution row');
select lives_ok(
  $$select public.record_contribution('e4000000-0000-4000-8000-00000000000d', '2026-05-02',
      10000, 'cash', 'ef000000-0000-4000-8000-000000000003', null, null, 'withdrawal')$$,
  'D13 + D12: a suspended member withdraws exactly the fund balance');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000003'), 0::numeric,
  'D12: the fund location is now at exactly zero');
select throws_ok(
  $$select public.record_contribution('e4000000-0000-4000-8000-00000000000d', '2026-05-02',
      100, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22023', null, 'D13: a suspended member cannot make a contribution');
reset role;
update public.members set status = 'inactive' where id = 'e4000000-0000-4000-8000-00000000000d';

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok(
  $$select public.record_contribution('e4000000-0000-4000-8000-00000000000d', '2026-05-03',
      1000, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null, 'withdrawal')$$,
  'D13: an inactive member can still withdraw savings');
select throws_ok(
  $$select public.record_contribution('e4000000-0000-4000-8000-00000000000d', '2026-05-03',
      100, 'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '22023', null, 'D13: an inactive member cannot make a contribution');
select is((select total_savings_centavos from public.member_contribution_totals
            where member_id = 'e4000000-0000-4000-8000-00000000000d'), 4000::numeric,
  'D: savings = 15000 - 10000 - 1000');

-- D12 via record_transaction / approve_transaction on the (now empty) overdraft vault
select throws_ok(
  $$select public.record_transaction('2026-05-04', 'disbursement', 'out', 1,
      'ef000000-0000-4000-8000-000000000003', 'overdraw by 1', p_category => 'operating', p_approve => true)$$,
  '23514', null, 'D12: record_transaction cannot overdraw an empty fund location');
select lives_ok(
  $$select public.record_transaction('2026-05-04', 'deposit', 'in', 500,
      'ef000000-0000-4000-8000-000000000003', 'refill', p_approve => true)$$,
  'D12: deposit 500');
select throws_ok(
  $$select public.record_transaction('2026-05-04', 'disbursement', 'out', 501,
      'ef000000-0000-4000-8000-000000000003', 'balance + 1', p_category => 'operating', p_approve => true)$$,
  '23514', null, 'D12: record_transaction of balance + 1 centavo is rejected');
select lives_ok(
  $$insert into _ids select 'p1', public.record_transaction('2026-05-04', 'disbursement', 'out',
      300, 'ef000000-0000-4000-8000-000000000003', 'pending payout', p_category => 'operating')$$,
  'D12: a pending outflow can be recorded (it does not move the balance)');
select lives_ok(
  $$select public.record_transaction('2026-05-04', 'disbursement', 'out', 500,
      'ef000000-0000-4000-8000-000000000003', 'exactly the balance', p_category => 'operating', p_approve => true)$$,
  'D12: record_transaction of exactly the balance succeeds');
select throws_ok(
  $$select public.approve_transaction((select id from _ids where k = 'p1'))$$,
  '23514', null, 'D12: approving a pending outflow that would overdraw is rejected');
select is((select approval_status::text from public.financial_transactions
            where id = (select id from _ids where k = 'p1')), 'pending',
  'D12: the refused approval leaves the row pending');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000003'), 0::numeric,
  'D12: the fund location never went negative');

-- D12 applies to reversals too: reversing an 'in' row is an outflow; reversing an 'out' row is
-- an inflow. (The vault is at 0 here.)
select lives_ok(
  $$insert into _ids select 'r1', public.record_transaction('2026-05-05', 'receipt', 'in', 400,
      'ef000000-0000-4000-8000-000000000003', 'receipt to reverse', p_category => 'other_income', p_approve => true)$$,
  'D12 reversal: receipt of 400');
select lives_ok(
  $$select public.reverse_transaction((select id from _ids where k = 'r1'), 'entered in error')$$,
  'D12: reversing a receipt succeeds when the balance covers it');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000003'), 0::numeric,
  'D12: balance back to 0 after the reversal');
select lives_ok(
  $$insert into _ids select 'r2', public.record_transaction('2026-05-05', 'receipt', 'in', 1000,
      'ef000000-0000-4000-8000-000000000003', 'receipt later spent', p_category => 'other_income', p_approve => true)$$,
  'D12 reversal: receipt of 1000');
select lives_ok(
  $$insert into _ids select 'd1', public.record_transaction('2026-05-05', 'disbursement', 'out',
      600, 'ef000000-0000-4000-8000-000000000003', 'spend 600', p_category => 'operating', p_approve => true)$$,
  'D12 reversal: spend 600 (balance 400)');
select throws_ok(
  $$select public.reverse_transaction((select id from _ids where k = 'r2'), 'entered in error')$$,
  '23514', null, 'D12: reversing a receipt larger than the remaining balance is rejected');
select throws_like(
  $$select public.reverse_transaction((select id from _ids where k = 'r2'), 'entered in error')$$,
  'insufficient funds%', 'D12: the reversal is refused with the insufficient-funds error');
select lives_ok(
  $$select public.reverse_transaction((select id from _ids where k = 'd1'), 'entered in error')$$,
  'D12: reversing a disbursement (an inflow) succeeds');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000003'), 1000::numeric,
  'D12: balance 1000 after reversing the disbursement');
select lives_ok(
  $$select public.reverse_transaction((select id from _ids where k = 'r2'), 'entered in error')$$,
  'D12 corrective workflow: once the balance covers it, the receipt can be reversed');
select is((select balance_centavos from public.account_balances
            where account_id = 'ef000000-0000-4000-8000-000000000003'), 0::numeric,
  'D12: the fund location never went negative through reversals');
reset role;

-- ===========================================================================
-- Immutability: owner (triggers fire for every role)
-- ===========================================================================
select throws_ok(
  $$update public.contributions set amount_centavos = 1
     where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'owner cannot change the amount of a verified contribution');
select throws_ok(
  $$update public.contributions set member_id = 'eb000000-0000-4000-8000-00000000000b'
     where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'owner cannot change the member of a verified contribution');
select throws_ok(
  $$update public.contributions set account_id = 'ef000000-0000-4000-8000-000000000002'
     where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'owner cannot change the fund location of a verified contribution');
select throws_ok(
  $$update public.contributions set txn_date = '2026-01-01'
     where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'owner cannot change the date of a verified contribution');
select throws_ok(
  $$update public.contributions set kind = 'withdrawal'
     where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'owner cannot change the kind of a verified contribution');
select throws_ok(
  $$update public.contributions set status = 'rejected', verified_by = null, verified_at = null,
       ledger_transaction_id = null
     where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'owner cannot change the status of a verified contribution');
select throws_ok(
  $$update public.contributions set remarks = 'edited'
     where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'owner cannot edit remarks of a verified contribution');
select throws_ok(
  $$update public.contributions set amount_centavos = 1 where contribution_code = 'CT-900002'$$,
  '42501', null, 'owner cannot change a rejected contribution');
select throws_ok(
  $$delete from public.contributions where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'owner cannot DELETE a verified contribution');
select throws_ok(
  $$delete from public.contributions where contribution_code = 'CT-900001'$$,
  '42501', null, 'owner cannot DELETE even a pending contribution');
select throws_ok(
  $$truncate public.contributions cascade$$,
  '42501', null, 'owner cannot TRUNCATE contributions');
select throws_ok(
  $$insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos,
      payment_method, account_id, status, recorded_by, reverses_contribution_id)
    values ('CT-900015', 'ea000000-0000-4000-8000-00000000000a', '2026-04-10', 100, 'cash',
      'ef000000-0000-4000-8000-000000000001', 'pending', 'e1111111-1111-4111-8111-111111111111',
      (select id from _ids where k = 'c1'))$$,
  '0A000', null, 'contribution reversals are not accepted until S18');

-- ===========================================================================
-- Immutability / no direct writes: admin and service_role
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$update public.contributions set amount_centavos = 1
     where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'admin cannot UPDATE a verified contribution');
select throws_ok(
  $$delete from public.contributions where id = (select id from _ids where k = 'c1')$$,
  '42501', null, 'admin cannot DELETE a contribution');
select throws_ok(
  $$insert into public.contributions (member_id, txn_date, amount_centavos, payment_method,
      account_id, status, recorded_by)
    values ('ea000000-0000-4000-8000-00000000000a', '2026-04-10', 100, 'cash',
      'ef000000-0000-4000-8000-000000000001', 'pending', 'e1111111-1111-4111-8111-111111111111')$$,
  '42501', null, 'admin cannot INSERT directly (function only)');
select cmp_ok((select count(*)::int from public.contributions), '>=', 7,
  'admin reads all contributions');
reset role;

set local role service_role;
set local request.jwt.claims = '{"role":"service_role"}';
select throws_ok(
  $$update public.contributions set amount_centavos = 1
     where contribution_code = 'CT-900001'$$,
  '42501', null, 'service_role cannot UPDATE contributions');
select throws_ok(
  $$delete from public.contributions where contribution_code = 'CT-900001'$$,
  '42501', null, 'service_role cannot DELETE contributions');
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-10', 100,
      'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '42501', null, 'service_role cannot execute record_contribution');
reset role;

select is((select amount_centavos from public.contributions
            where id = (select id from _ids where k = 'c1')), 123456::bigint,
  'the verified contribution is unchanged after every attempt');

-- ===========================================================================
-- RLS: members see only their own rows
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is((select count(*)::int from public.contributions), 6,
  'member A sees exactly their own 6 contributions');
select is((select count(*)::int from public.contributions
            where member_id <> 'ea000000-0000-4000-8000-00000000000a'), 0,
  'member A sees no other member''s contributions');
select is((select count(*)::int from public.contributions
            where id = (select id from _ids where k = 'b1')), 0,
  'member A cannot read member B''s contribution by id');
select is((select count(*)::int from public.contribution_details
            where member_id = 'eb000000-0000-4000-8000-00000000000b'), 0,
  'member A sees none of member B''s contribution_details');
select results_eq($$select member_id from public.member_contribution_totals$$,
  $$values ('ea000000-0000-4000-8000-00000000000a'::uuid)$$,
  'member A sees only their own totals row');
select is((select count(*)::int from public.contribution_details where account_name is not null), 0,
  'fund location names stay admin-only for members');
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-10', 100,
      'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '42501', null, 'a member cannot call record_contribution');

set local request.jwt.claims = '{"sub":"e3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select results_eq($$select id from public.contributions$$,
  $$select id from _ids where k = 'b1'$$,
  'member B sees exactly their own contribution');
select results_eq(
  $$select member_id, total_contributions_centavos from public.member_contribution_totals$$,
  $$values ('eb000000-0000-4000-8000-00000000000b'::uuid, 5000::numeric)$$,
  'member B sees only their own totals');
select is((select count(*)::int from public.member_contribution_totals
            where member_id = 'ea000000-0000-4000-8000-00000000000a'), 0,
  'member B cannot read member A''s totals');
reset role;

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.contributions$$, '42501', null,
  'anon cannot read contributions');
select throws_ok($$select count(*) from public.member_contribution_totals$$, '42501', null,
  'anon cannot read totals');
select throws_ok(
  $$select public.record_contribution('ea000000-0000-4000-8000-00000000000a', '2026-04-10', 100,
      'cash', 'ef000000-0000-4000-8000-000000000001', null, null)$$,
  '42501', null, 'anon cannot call record_contribution');
reset role;

-- ===========================================================================
-- Audit
-- ===========================================================================
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.contributions' and action = 'INSERT'
              and record_id = (select id from _ids where k = 'c1')::text
              and actor_id = 'e1111111-1111-4111-8111-111111111111'
              and new_data ->> 'status' = 'verified'), 1,
  'recording a contribution writes an audit row with the admin as actor');
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.financial_transactions' and action = 'INSERT'
              and record_id = (select ledger_transaction_id::text from public.contributions
                                where id = (select id from _ids where k = 'c1'))
              and actor_id = 'e1111111-1111-4111-8111-111111111111'), 1,
  'the ledger row posted with it is audited too');
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.contributions' and action <> 'INSERT'
              and record_id = (select id from _ids where k = 'c1')::text), 0,
  'no update/delete audit rows: the verified contribution never changed');

select * from finish();
rollback;
