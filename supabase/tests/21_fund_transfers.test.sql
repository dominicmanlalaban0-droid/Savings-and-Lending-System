-- S28 · Fund transfers (spec M6: never income or expense; D1, D6, D12): atomic OUT/IN pair,
-- approve/reject both legs together, pair reversal, reserved 'transfer' ledger type, deferred
-- pair checks, RLS, audit.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back. Transfer/ledger codes come from the sequences (a gap is the only
-- non-rollbackable effect; no setval), so codes are only checked by format.
-- Fixture accounts: A (cash, funded 100000 by an owner-inserted approved deposit), B (bank),
-- C (e-wallet), D (inactive). Every RPC-made transfer is dated 2026-04 (before "today");
-- reversal transfers are dated today (Manila).
begin;

select plan(117);

-- ===========================================================================
-- Structure, privileges
-- ===========================================================================
select has_table('public', 'fund_transfers', 'fund_transfers exists');
select ok((select relrowsecurity from pg_class where oid = 'public.fund_transfers'::regclass),
  'RLS is enabled on fund_transfers');
select has_trigger('public', 'fund_transfers', 'audit_log_change', 'fund_transfers is audited');
select col_is_unique('public', 'fund_transfers', 'out_transaction_id', 'out_transaction_id unique');
select col_is_unique('public', 'fund_transfers', 'in_transaction_id', 'in_transaction_id unique');
select col_is_unique('public', 'fund_transfers', 'reverses_transfer_id',
  'reverses_transfer_id unique (a transfer is reversed at most once)');
select has_view('public', 'fund_transfer_details', 'fund_transfer_details view exists');
select ok((select c.reloptions @> array['security_invoker=true'] from pg_class c
            where c.oid = 'public.fund_transfer_details'::regclass),
  'fund_transfer_details is security_invoker');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.oid in (
              'public.record_fund_transfer(uuid, uuid, bigint, date, text, text, boolean)'::regprocedure,
              'public.approve_fund_transfer(uuid)'::regprocedure,
              'public.reject_fund_transfer(uuid, text)'::regprocedure,
              'public.reverse_fund_transfer(uuid, text)'::regprocedure,
              'public.record_transaction(date, public.txn_type, public.txn_direction, bigint, uuid, text, text, public.txn_category, uuid, boolean)'::regprocedure)),
  'transfer RPCs (and record_transaction) are SECURITY DEFINER with an empty search_path');
select ok((select bool_and(
              has_function_privilege('authenticated', f, 'execute')
              and not has_function_privilege('anon', f, 'execute')
              and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array[
               'public.record_fund_transfer(uuid, uuid, bigint, date, text, text, boolean)',
               'public.approve_fund_transfer(uuid)',
               'public.reject_fund_transfer(uuid, text)',
               'public.reverse_fund_transfer(uuid, text)']) f),
  'transfer RPCs: authenticated only (admin checked inside)');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array[
               'public.fund_transfer_check(jsonb)',
               'public.fund_transfer_lock_accounts(uuid, uuid)',
               'public.fund_transfers_before_insert()',
               'public.fund_transfers_before_update()',
               'public.fund_transfers_check_pair()',
               'public.financial_transactions_fund_transfer_guard()',
               'public.financial_transactions_check_fund_transfer_link()']) f),
  'internal transfer functions are not executable by API roles');
select ok(has_table_privilege('authenticated', 'public.fund_transfers', 'select')
  and not has_table_privilege('authenticated', 'public.fund_transfers', 'insert')
  and not has_table_privilege('authenticated', 'public.fund_transfers', 'update')
  and not has_table_privilege('authenticated', 'public.fund_transfers', 'delete')
  and not has_table_privilege('authenticated', 'public.fund_transfers', 'truncate')
  and not has_table_privilege('anon', 'public.fund_transfers', 'select')
  and not has_table_privilege('service_role', 'public.fund_transfers', 'select, insert, update, delete'),
  'fund_transfers: select for authenticated only (RLS decides), no API writes');
select ok(has_table_privilege('authenticated', 'public.fund_transfer_details', 'select')
  and not has_table_privilege('anon', 'public.fund_transfer_details', 'select'),
  'fund_transfer_details: select for authenticated only');
select is((select count(*)::int from pg_trigger
            where tgname in ('financial_transactions_fund_transfer_link', 'fund_transfers_pair')
              and tgdeferrable and tginitdeferred),
  2, 'both pair checks are deferrable initially deferred constraint triggers');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('2b111111-1111-4111-8111-111111111111', 'ft.admin@example.test'),
  ('2b222222-2222-4222-8222-222222222222', 'ft.member@example.test');
update public.profiles set role = 'admin' where id = '2b111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, email) values
  ('2b333333-3333-4333-8333-333333333333', 'FT-9000001', 'Fake FT Member',
   'ft.member@example.test');
update public.profiles set member_id = '2b333333-3333-4333-8333-333333333333'
 where id = '2b222222-2222-4222-8222-222222222222';

insert into public.financial_accounts (id, name, type, is_active) values
  ('2bf00000-0000-4000-8000-00000000000a', 'FT Cash (fake)', 'cash', true),
  ('2bf00000-0000-4000-8000-00000000000b', 'FT Bank (fake)', 'bank', true),
  ('2bf00000-0000-4000-8000-00000000000c', 'FT Wallet (fake)', 'e_wallet', true),
  ('2bf00000-0000-4000-8000-00000000000d', 'FT Closed (fake)', 'other', false);

insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, category, recorded_by, approval_status, approved_by,
  approved_at)
values ('TX-960001', date '2026-04-01', 'deposit', 'in', 100000,
  '2bf00000-0000-4000-8000-00000000000a', 'FT opening deposit', 'none',
  '2b111111-1111-4111-8111-111111111111', 'approved', '2b111111-1111-4111-8111-111111111111',
  now());

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
create temporary table _snap (k text primary key, j jsonb) on commit drop;
grant select, insert on _ids, _snap to authenticated, anon;

create function pg_temp.acct(p text) returns uuid language sql immutable as $$
  select ('2bf00000-0000-4000-8000-00000000000' || p)::uuid
$$;
create function pg_temp.bal(p text) returns numeric language sql as $$
  select b.balance_centavos from public.account_balances b where b.account_id = pg_temp.acct(p)
$$;
create function pg_temp.total() returns numeric language sql as $$
  select sum(b.balance_centavos) from public.account_balances b
   where b.account_id in (pg_temp.acct('a'), pg_temp.acct('b'), pg_temp.acct('c'),
                          pg_temp.acct('d'))
$$;
create function pg_temp.id(p text) returns uuid language sql as $$
  select id from _ids where k = p
$$;
create function pg_temp.tf(p_k text, p_from text, p_to text, p_amt bigint, p_approve boolean)
returns void language sql as $$
  insert into _ids select p_k, public.record_fund_transfer(pg_temp.acct(p_from),
    pg_temp.acct(p_to), p_amt, date '2026-04-10', 'REF-' || p_k, 'FT ' || p_k, p_approve);
$$;
create function pg_temp.leg(p_k text, p_dir text) returns public.financial_transactions
language sql as $$
  select t.* from public.financial_transactions t
    join public.fund_transfers f on t.id = case p_dir when 'out' then f.out_transaction_id
                                                     else f.in_transaction_id end
   where f.id = pg_temp.id(p_k)
$$;
create function pg_temp.summary() returns jsonb language sql as $$
  select jsonb_agg(to_jsonb(s) order by s.kind, s.category)
    from public.income_expense_summary(date '2000-01-01',
                                       (now() at time zone 'Asia/Manila')::date) s
$$;

-- ===========================================================================
-- Admin: record_fund_transfer
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"2b111111-1111-4111-8111-111111111111","role":"authenticated"}';

insert into _snap values ('before', pg_temp.summary());
select is(pg_temp.total(), 100000::numeric, 'fixture: 100000 in total across A–D');

select lives_ok($$select pg_temp.tf('t1', 'a', 'b', 30000, true)$$,
  'admin: transfer A → B 30000 approved at entry');
select is((select row(f.from_account_id, f.to_account_id, f.amount_centavos, f.transfer_date,
                      f.status, f.reference_no, f.description, f.recorded_by, f.approved_by,
                      f.reverses_transfer_id)::text
             from public.fund_transfers f where f.id = pg_temp.id('t1')),
  row(pg_temp.acct('a'), pg_temp.acct('b'), 30000::bigint, date '2026-04-10',
      'approved'::public.approval_status, 'REF-t1', 'FT t1',
      '2b111111-1111-4111-8111-111111111111'::uuid, '2b111111-1111-4111-8111-111111111111'::uuid,
      null::uuid)::text,
  'transfer row: accounts, amount, date, approved, reference, description, recorded/approved by');
select matches((select transfer_code from public.fund_transfers where id = pg_temp.id('t1')),
  '^TF-[0-9]{6}$', 'transfer code TF-000000 format');
select is((select row(o.txn_type, o.direction, o.account_id, o.amount_centavos, o.txn_date,
                      o.category, o.approval_status, o.source_table, o.source_id, o.member_id)::text
             from pg_temp.leg('t1', 'out') o),
  row('transfer'::public.txn_type, 'out'::public.txn_direction, pg_temp.acct('a'), 30000::bigint,
      date '2026-04-10', 'none'::public.txn_category, 'approved'::public.approval_status,
      'public.fund_transfers', pg_temp.id('t1'), null::uuid)::text,
  'OUT leg: transfer, out of A, same amount/date, category none, approved, linked back');
select is((select row(i.txn_type, i.direction, i.account_id, i.amount_centavos, i.txn_date,
                      i.category, i.approval_status, i.source_table, i.source_id)::text
             from pg_temp.leg('t1', 'in') i),
  row('transfer'::public.txn_type, 'in'::public.txn_direction, pg_temp.acct('b'), 30000::bigint,
      date '2026-04-10', 'none'::public.txn_category, 'approved'::public.approval_status,
      'public.fund_transfers', pg_temp.id('t1'))::text,
  'IN leg: transfer, into B, same amount/date, category none, approved, linked back');
select is((select count(*)::int from public.financial_transactions
            where source_table = 'public.fund_transfers' and source_id = pg_temp.id('t1')),
  2, 'exactly two ledger legs');
select is(pg_temp.bal('a'), 70000::numeric, 'balance: A moved by −30000');
select is(pg_temp.bal('b'), 30000::numeric, 'balance: B moved by +30000');
select is(pg_temp.total(), 100000::numeric, 'Σ balances unchanged by an approved transfer');

-- Validation
select throws_ok($$select pg_temp.tf('x1', 'a', 'a', 100, true)$$,
  '22023', null, 'same source and destination refused');
select throws_like($$select pg_temp.tf('x2', 'a', 'd', 100, true)$$,
  '%inactive%', 'inactive destination refused');
select throws_like($$select pg_temp.tf('x3', 'd', 'a', 100, false)$$,
  '%inactive%', 'inactive source refused (even pending)');
select throws_ok($$select pg_temp.tf('x4', 'a', 'b', 0, true)$$,
  '22023', null, 'zero amount refused');
select throws_ok($$select pg_temp.tf('x5', 'a', 'b', -5, true)$$,
  '22023', null, 'negative amount refused');
select throws_ok($$select pg_temp.tf('x6', 'a', 'b', 100000000000001, false)$$,
  '22023', null, 'amount above the 1e14 cap refused');
select throws_ok($$select public.record_fund_transfer(pg_temp.acct('a'), pg_temp.acct('b'), 100,
    (now() at time zone 'Asia/Manila')::date + 1)$$,
  '22023', null, 'future date refused');
select throws_ok($$select public.record_fund_transfer(pg_temp.acct('a'), null, 100,
    date '2026-04-10')$$,
  '22004', null, 'missing destination refused');
select throws_ok($$select public.record_fund_transfer(pg_temp.acct('a'),
    '2bf00000-0000-4000-8000-0000000000ff', 100, date '2026-04-10')$$,
  '22023', null, 'unknown account refused');

-- D12: overdraft
select throws_like($$select pg_temp.tf('x7', 'a', 'c', 70001, true)$$,
  '%insufficient funds%', 'D12: approved transfer beyond the source balance refused');
select is(pg_temp.bal('a'), 70000::numeric, 'refused transfer left no trace on A');
select is((select count(*)::int from public.fund_transfers
            where from_account_id = pg_temp.acct('a') and to_account_id = pg_temp.acct('c')),
  0, 'refused transfer: no transfer row');
select lives_ok($$select pg_temp.tf('t2', 'b', 'c', 30000, true)$$,
  'D12: transfer of exactly the source balance accepted');
select is(pg_temp.bal('b'), 0::numeric, 'B emptied to exactly zero');
select is(pg_temp.bal('c'), 30000::numeric, 'C received 30000');

-- record_transaction cannot post a transfer
select throws_like($$select public.record_transaction(date '2026-04-10', 'transfer', 'out', 100,
    pg_temp.acct('a'), 'single leg', null, 'none', null, true)$$,
  '%record_fund_transfer%', 'record_transaction(..transfer..) refused (type reserved)');
select throws_ok($$select public.record_transaction(date '2026-04-10', 'transfer', 'in', 100,
    pg_temp.acct('a'), 'single leg', null, 'none', null, false)$$,
  '22023', null, 'record_transaction(..transfer..) refused even pending');

-- ===========================================================================
-- Pending → approve / reject (both legs together)
-- ===========================================================================
select lives_ok($$select pg_temp.tf('p1', 'c', 'a', 10000, false)$$,
  'admin: transfer C → A 10000 recorded pending');
select is((select array[o.approval_status, i.approval_status]::text
             from pg_temp.leg('p1', 'out') o, pg_temp.leg('p1', 'in') i),
  array['pending', 'pending']::public.approval_status[]::text, 'pending: both legs pending');
select is(array[pg_temp.bal('a'), pg_temp.bal('c')], array[70000, 30000]::numeric[],
  'pending transfer moves no balance');
select lives_ok($$select public.record_fund_transfer(pg_temp.acct('c'), pg_temp.acct('b'),
    999999, date '2026-04-10', null, null, false)$$,
  'a pending transfer may exceed the balance (no money moves yet)');
insert into _ids select 'p_big', id from public.fund_transfers
 where amount_centavos = 999999 and from_account_id = pg_temp.acct('c');
select is((select description from public.fund_transfers where id = pg_temp.id('p_big')),
  null, 'description is optional (null when blank)');

-- single-leg decisions are refused
select throws_ok($$select public.approve_transaction((pg_temp.leg('p1', 'out')).id)$$,
  '42501', null, 'approve_transaction on a single transfer leg refused');
select throws_ok($$select public.reject_transaction((pg_temp.leg('p1', 'in')).id, 'no')$$,
  '42501', null, 'reject_transaction on a single transfer leg refused');

select lives_ok($$select public.approve_fund_transfer(pg_temp.id('p1'))$$,
  'approve_fund_transfer: pending → approved');
select is((select array[o.approval_status, i.approval_status, f.status]::text
             from pg_temp.leg('p1', 'out') o, pg_temp.leg('p1', 'in') i,
                  public.fund_transfers f where f.id = pg_temp.id('p1')),
  array['approved', 'approved', 'approved']::public.approval_status[]::text,
  'approve: both legs and the transfer approved together');
select ok((select f.approved_by = '2b111111-1111-4111-8111-111111111111' and f.approved_at is not null
             and o.approved_by = f.approved_by and i.approved_by = f.approved_by
             from pg_temp.leg('p1', 'out') o, pg_temp.leg('p1', 'in') i,
                  public.fund_transfers f where f.id = pg_temp.id('p1')),
  'approve: approver stamped on the transfer and both legs');
select is(array[pg_temp.bal('a'), pg_temp.bal('c')], array[80000, 20000]::numeric[],
  'approve: A +10000, C −10000');
select throws_ok($$select public.approve_fund_transfer(pg_temp.id('p1'))$$,
  '55000', null, 'approve twice refused');
select throws_ok($$select public.reject_fund_transfer(pg_temp.id('p1'), 'late')$$,
  '55000', null, 'reject after approval refused');
select throws_ok($$select public.approve_fund_transfer('2bf00000-0000-4000-8000-0000000000ff')$$,
  'P0002', null, 'approve unknown transfer → not found');

-- D12 at approval
select throws_like($$select public.approve_fund_transfer(pg_temp.id('p_big'))$$,
  '%insufficient funds%', 'D12: approving a transfer beyond the source balance refused');
select is((select array[o.approval_status, i.approval_status, f.status]::text
             from pg_temp.leg('p_big', 'out') o, pg_temp.leg('p_big', 'in') i,
                  public.fund_transfers f where f.id = pg_temp.id('p_big')),
  array['pending', 'pending', 'pending']::public.approval_status[]::text,
  'refused approval leaves the transfer and both legs pending');

-- reject
select lives_ok($$select pg_temp.tf('p2', 'a', 'b', 5000, false)$$,
  'admin: transfer A → B 5000 recorded pending');
select throws_ok($$select public.reject_fund_transfer(pg_temp.id('p2'), '   ')$$,
  '22023', null, 'reject needs a reason');
select lives_ok($$select public.reject_fund_transfer(pg_temp.id('p2'), '  wrong amount  ')$$,
  'reject_fund_transfer: pending → rejected');
select is((select array[o.approval_status, i.approval_status, f.status]::text
             from pg_temp.leg('p2', 'out') o, pg_temp.leg('p2', 'in') i,
                  public.fund_transfers f where f.id = pg_temp.id('p2')),
  array['rejected', 'rejected', 'rejected']::public.approval_status[]::text,
  'reject: both legs and the transfer rejected together');
select is((select array[o.rejection_reason, i.rejection_reason, f.rejection_reason]
             from pg_temp.leg('p2', 'out') o, pg_temp.leg('p2', 'in') i,
                  public.fund_transfers f where f.id = pg_temp.id('p2')),
  array['wrong amount', 'wrong amount', 'wrong amount'], 'reject: trimmed reason on all three rows');
select is(array[pg_temp.bal('a'), pg_temp.bal('b')], array[80000, 0]::numeric[],
  'rejected transfer moves no balance');
select throws_ok($$select public.approve_fund_transfer(pg_temp.id('p2'))$$,
  '55000', null, 'approve after reject refused');
select throws_ok($$select public.reject_fund_transfer(pg_temp.id('p2'), 'again')$$,
  '55000', null, 'reject twice refused');

-- ===========================================================================
-- Reverse (both legs atomically)
-- ===========================================================================
select throws_ok($$select public.reverse_transaction((pg_temp.leg('t1', 'out')).id, 'one leg')$$,
  '55000', null, 'reverse_transaction on a single transfer leg refused');
select throws_ok($$select public.reverse_transaction((pg_temp.leg('t1', 'in')).id, 'one leg')$$,
  '55000', null, 'reverse_transaction on the other leg refused');
select throws_like($$select public.reverse_fund_transfer(pg_temp.id('t1'), 'wrong account')$$,
  '%insufficient funds%', 'D12: reversing A → B while B is empty refused (destination outflow)');
select throws_ok($$select public.reverse_fund_transfer(pg_temp.id('p1'), '  ')$$,
  '22023', null, 'reverse needs a reason');
select throws_ok($$select public.reverse_fund_transfer(pg_temp.id('p_big'), 'pending')$$,
  '55000', null, 'a pending transfer cannot be reversed');
select throws_ok($$select public.reverse_fund_transfer(pg_temp.id('p2'), 'rejected')$$,
  '55000', null, 'a rejected transfer cannot be reversed');

select lives_ok($$insert into _ids select 'r1', public.reverse_fund_transfer(pg_temp.id('p1'), 'entered twice')$$,
  'reverse_fund_transfer: approved C → A reversed');
select is((select row(f.from_account_id, f.to_account_id, f.amount_centavos, f.transfer_date,
                      f.status, f.reverses_transfer_id, f.reference_no)::text
             from public.fund_transfers f where f.id = pg_temp.id('r1')),
  row(pg_temp.acct('a'), pg_temp.acct('c'), 10000::bigint,
      (now() at time zone 'Asia/Manila')::date, 'approved'::public.approval_status,
      pg_temp.id('p1'),
      (select transfer_code from public.fund_transfers where id = pg_temp.id('p1')))::text,
  'reversal transfer: accounts swapped, same amount, dated today, approved, linked to the original');
select is((select row(o.txn_type, o.direction, o.account_id, o.reverses_transaction_id,
                      o.category, o.approval_status)::text from pg_temp.leg('r1', 'out') o),
  row('reversal'::public.txn_type, 'out'::public.txn_direction, pg_temp.acct('a'),
      (pg_temp.leg('p1', 'in')).id, 'none'::public.txn_category,
      'approved'::public.approval_status)::text,
  'reversal OUT leg reverses the original IN leg (out of A)');
select is((select row(i.txn_type, i.direction, i.account_id, i.reverses_transaction_id,
                      i.category, i.approval_status)::text from pg_temp.leg('r1', 'in') i),
  row('reversal'::public.txn_type, 'in'::public.txn_direction, pg_temp.acct('c'),
      (pg_temp.leg('p1', 'out')).id, 'none'::public.txn_category,
      'approved'::public.approval_status)::text,
  'reversal IN leg reverses the original OUT leg (into C)');
select ok((select f.description like 'Reversal of TF-%: entered twice'
             from public.fund_transfers f where f.id = pg_temp.id('r1')),
  'reversal description carries the original code and the reason');
select is(array[pg_temp.bal('a'), pg_temp.bal('c')], array[70000, 30000]::numeric[],
  'reversal: A −10000, C +10000 (back to before)');
select is((select status from public.fund_transfers where id = pg_temp.id('p1')),
  'approved'::public.approval_status, 'the original stays unchanged (approved)');
select throws_ok($$select public.reverse_fund_transfer(pg_temp.id('p1'), 'again')$$,
  '55000', null, 'double reverse refused');
select throws_ok($$select public.reverse_fund_transfer(pg_temp.id('r1'), 'undo undo')$$,
  '55000', null, 'a reversal transfer cannot be reversed');
select throws_ok($$select public.reverse_transaction((pg_temp.leg('r1', 'out')).id, 'x')$$,
  '55000', null, 'a reversal leg cannot be reversed on its own');

-- View
select is((select row(d.from_account_name, d.to_account_name, d.reversed_by_transfer_id,
                      d.out_txn_code = (pg_temp.leg('p1', 'out')).txn_code)::text
             from public.fund_transfer_details d where d.id = pg_temp.id('p1')),
  row('FT Wallet (fake)', 'FT Cash (fake)', pg_temp.id('r1'), true)::text,
  'details view: account names, reversed-by link, ledger codes');
select is((select d.reverses_transfer_code from public.fund_transfer_details d
            where d.id = pg_temp.id('r1')),
  (select transfer_code from public.fund_transfers where id = pg_temp.id('p1')),
  'details view: reversal shows the original code');

-- ===========================================================================
-- Income / expense never touched; Σ unchanged; category none
-- ===========================================================================
select is(pg_temp.summary(), (select j from _snap where k = 'before'),
  'income_expense_summary identical before and after all transfers and the reversal');
select is((select count(*)::int from public.general_transactions g
            where g.id in (select t.id from public.financial_transactions t
                            where t.source_table = 'public.fund_transfers')),
  0, 'transfer legs never appear in general_transactions');
select is((select count(*)::int from public.financial_transactions t
            where (t.source_table = 'public.fund_transfers' or t.txn_type = 'transfer')
              and t.category <> 'none'),
  0, 'every transfer leg (and reversal leg) has category none');
select is(pg_temp.total(), 100000::numeric, 'Σ balances unchanged after every transfer');
select lives_ok($$set constraints all immediate$$,
  'every deferred pair check passes for the RPC-made transfers');
set constraints all deferred;

-- ===========================================================================
-- Audit
-- ===========================================================================
reset role;
set local request.jwt.claims = '';
select is((select count(*)::int from public.audit_logs l
            where l.table_name = 'public.fund_transfers' and l.action = 'INSERT'
              and l.record_id = pg_temp.id('t1')::text
              and l.actor_id = '2b111111-1111-4111-8111-111111111111'),
  1, 'audit: transfer INSERT logged with the admin as actor');
select ok(exists (select 1 from public.audit_logs l
                   where l.table_name = 'public.fund_transfers' and l.action = 'UPDATE'
                     and l.record_id = pg_temp.id('p1')::text
                     and l.changed_fields @> array['status']),
  'audit: approval logged as an UPDATE of status');
select ok(exists (select 1 from public.audit_logs l
                   where l.table_name = 'public.fund_transfers' and l.action = 'UPDATE'
                     and l.record_id = pg_temp.id('p2')::text
                     and l.new_data ->> 'status' = 'rejected'),
  'audit: rejection logged');
select is((select count(*)::int from public.audit_logs l
            where l.table_name = 'public.financial_transactions' and l.action = 'INSERT'
              and l.record_id in ((pg_temp.leg('r1', 'out')).id::text,
                                  (pg_temp.leg('r1', 'in')).id::text)),
  2, 'audit: both reversal legs logged');

-- ===========================================================================
-- Owner (table owner): immutability, reserved type, orphan rows
-- ===========================================================================
select throws_ok($$update public.fund_transfers set description = 'edited'
                   where id = pg_temp.id('t1')$$,
  '42501', null, 'owner: an approved transfer is immutable');
select throws_ok($$update public.fund_transfers set amount_centavos = 1
                   where id = pg_temp.id('p_big')$$,
  '42501', null, 'owner: a pending transfer''s amount cannot change');
select throws_ok($$delete from public.fund_transfers where id = pg_temp.id('p2')$$,
  '42501', null, 'owner: delete refused');
select throws_ok($$truncate public.fund_transfers cascade$$,
  '42501', null, 'owner: truncate refused');
select throws_ok($$update public.financial_transactions set approval_status = 'approved',
                     approved_by = '2b111111-1111-4111-8111-111111111111', approved_at = now()
                   where id = (pg_temp.leg('p_big', 'out')).id$$,
  '42501', null, 'owner: approving a single pending leg refused');
select throws_ok($$insert into public.financial_transactions (txn_date, txn_type, direction,
                     amount_centavos, account_id, description, recorded_by, source_table, source_id)
                   values (date '2026-04-10', 'transfer', 'in', 100, pg_temp.acct('a'), 'forged',
                     '2b111111-1111-4111-8111-111111111111', 'public.fund_transfers',
                     pg_temp.id('t1'))$$,
  '42501', null, 'owner: a third leg for an existing transfer refused (no RPC marker)');
select throws_ok($$insert into public.financial_transactions (txn_date, txn_type, direction,
                     amount_centavos, account_id, description, recorded_by, approval_status,
                     approved_by, approved_at, reverses_transaction_id)
                   values (current_date, 'reversal', 'in', 30000, pg_temp.acct('a'), 'forged',
                     '2b111111-1111-4111-8111-111111111111', 'approved',
                     '2b111111-1111-4111-8111-111111111111', now(),
                     (pg_temp.leg('t1', 'out')).id)$$,
  '55000', null, 'owner: a single-leg reversal row refused');

create function pg_temp.orphan_transfer_row() returns void language plpgsql as $$
begin
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, recorded_by)
  values (date '2026-04-10', 'transfer', 'in', 100, pg_temp.acct('a'), 'orphan',
    '2b111111-1111-4111-8111-111111111111');
  set constraints public.financial_transactions_fund_transfer_link immediate;
end;
$$;
select throws_ok($$select pg_temp.orphan_transfer_row()$$,
  '23503', null, 'owner: an orphan transfer ledger row cannot commit (deferred pair check)');
set constraints all deferred;

create function pg_temp.marked_orphan() returns void language plpgsql as $$
begin
  perform set_config('app.fund_transfer', '2bf00000-0000-4000-8000-0000000000ee', true);
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, recorded_by, source_table, source_id)
  values (date '2026-04-10', 'transfer', 'out', 100, pg_temp.acct('a'), 'orphan',
    '2b111111-1111-4111-8111-111111111111', 'public.fund_transfers',
    '2bf00000-0000-4000-8000-0000000000ee');
  perform set_config('app.fund_transfer', '', true);
  set constraints public.financial_transactions_fund_transfer_link immediate;
end;
$$;
select throws_ok($$select pg_temp.marked_orphan()$$,
  '23503', null, 'owner: even with the marker forged, a leg without its transfer cannot commit');
set constraints all deferred;

create function pg_temp.status_only() returns void language plpgsql as $$
begin
  update public.fund_transfers set status = 'approved',
    approved_by = '2b111111-1111-4111-8111-111111111111', approved_at = now()
   where id = pg_temp.id('p_big');
  set constraints public.fund_transfers_pair immediate;
end;
$$;
select throws_ok($$select pg_temp.status_only()$$,
  '23514', null, 'owner: approving the transfer row without its legs cannot commit');
set constraints all deferred;

create function pg_temp.swap_leg() returns void language plpgsql as $$
declare v_out uuid; v_in uuid;
begin
  perform set_config('app.fund_transfer', '2bf00000-0000-4000-8000-0000000000e1', true);
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, recorded_by, source_table, source_id)
  values (date '2026-04-10', 'transfer', 'out', 100, pg_temp.acct('b'), 'mismatch',
    '2b111111-1111-4111-8111-111111111111', 'public.fund_transfers',
    '2bf00000-0000-4000-8000-0000000000e1') returning id into v_out;
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, recorded_by, source_table, source_id)
  values (date '2026-04-10', 'transfer', 'in', 200, pg_temp.acct('c'), 'mismatch',
    '2b111111-1111-4111-8111-111111111111', 'public.fund_transfers',
    '2bf00000-0000-4000-8000-0000000000e1') returning id into v_in;
  insert into public.fund_transfers (id, from_account_id, to_account_id, amount_centavos,
    transfer_date, out_transaction_id, in_transaction_id, recorded_by)
  values ('2bf00000-0000-4000-8000-0000000000e1', pg_temp.acct('b'), pg_temp.acct('c'), 100,
    date '2026-04-10', v_out, v_in, '2b111111-1111-4111-8111-111111111111');
end;
$$;
select throws_ok($$select pg_temp.swap_leg()$$,
  '23514', null, 'owner: legs with unequal amounts are refused');

create function pg_temp.same_dir() returns void language plpgsql as $$
declare v_out uuid; v_in uuid;
begin
  perform set_config('app.fund_transfer', '2bf00000-0000-4000-8000-0000000000e2', true);
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, recorded_by, source_table, source_id)
  values (date '2026-04-10', 'transfer', 'in', 100, pg_temp.acct('b'), 'same direction',
    '2b111111-1111-4111-8111-111111111111', 'public.fund_transfers',
    '2bf00000-0000-4000-8000-0000000000e2') returning id into v_out;
  insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
    account_id, description, recorded_by, source_table, source_id)
  values (date '2026-04-10', 'transfer', 'in', 100, pg_temp.acct('c'), 'same direction',
    '2b111111-1111-4111-8111-111111111111', 'public.fund_transfers',
    '2bf00000-0000-4000-8000-0000000000e2') returning id into v_in;
  insert into public.fund_transfers (id, from_account_id, to_account_id, amount_centavos,
    transfer_date, out_transaction_id, in_transaction_id, recorded_by)
  values ('2bf00000-0000-4000-8000-0000000000e2', pg_temp.acct('b'), pg_temp.acct('c'), 100,
    date '2026-04-10', v_out, v_in, '2b111111-1111-4111-8111-111111111111');
end;
$$;
select throws_ok($$select pg_temp.same_dir()$$,
  '23514', null, 'owner: two IN legs (no opposite directions) refused');

select throws_ok($$insert into public.fund_transfers (from_account_id, to_account_id,
                     amount_centavos, transfer_date, out_transaction_id, in_transaction_id,
                     recorded_by)
                   values (pg_temp.acct('a'), pg_temp.acct('a'), 100, date '2026-04-10',
                     (pg_temp.leg('t1', 'out')).id, (pg_temp.leg('t1', 'in')).id,
                     '2b111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner: same from/to refused by the check constraint');
select throws_ok($$insert into public.fund_transfers (from_account_id, to_account_id,
                     amount_centavos, transfer_date, out_transaction_id, in_transaction_id,
                     recorded_by, status, approved_by, approved_at)
                   values (pg_temp.acct('a'), pg_temp.acct('b'), 30000, date '2026-04-10',
                     (pg_temp.leg('t2', 'out')).id, (pg_temp.leg('t1', 'in')).id,
                     '2b111111-1111-4111-8111-111111111111', 'approved',
                     '2b111111-1111-4111-8111-111111111111', now())$$,
  '23514', null, 'owner: a ledger leg cannot belong to a second transfer');

-- ===========================================================================
-- Member / anon
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"2b222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is((select count(*)::int from public.fund_transfers), 0, 'member: reads no fund_transfers');
select is((select count(*)::int from public.fund_transfer_details), 0,
  'member: reads no fund_transfer_details');
select throws_ok($$select public.record_fund_transfer(pg_temp.acct('a'), pg_temp.acct('b'), 100,
    date '2026-04-10')$$,
  '42501', null, 'member: cannot record a transfer');
select throws_ok($$select public.approve_fund_transfer(pg_temp.id('p_big'))$$,
  '42501', null, 'member: cannot approve a transfer');
select throws_ok($$select public.reject_fund_transfer(pg_temp.id('p_big'), 'no')$$,
  '42501', null, 'member: cannot reject a transfer');
select throws_ok($$select public.reverse_fund_transfer(pg_temp.id('t1'), 'no')$$,
  '42501', null, 'member: cannot reverse a transfer');
select throws_ok($$insert into public.fund_transfers (from_account_id, to_account_id,
                     amount_centavos, transfer_date, out_transaction_id, in_transaction_id,
                     recorded_by)
                   values (pg_temp.acct('a'), pg_temp.acct('b'), 1, date '2026-04-10',
                     pg_temp.acct('a'), pg_temp.acct('b'), auth.uid())$$,
  '42501', null, 'member: no direct insert');
reset role;

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.fund_transfers$$,
  '42501', null, 'anon: cannot read fund_transfers');
select throws_ok($$select count(*) from public.fund_transfer_details$$,
  '42501', null, 'anon: cannot read fund_transfer_details');
select throws_ok($$select public.record_fund_transfer(pg_temp.acct('a'), pg_temp.acct('b'), 100,
    date '2026-04-10')$$,
  '42501', null, 'anon: cannot call record_fund_transfer');
select throws_ok($$select public.reverse_fund_transfer(pg_temp.id('t1'), 'no')$$,
  '42501', null, 'anon: cannot call reverse_fund_transfer');
reset role;

select * from finish();
rollback;
