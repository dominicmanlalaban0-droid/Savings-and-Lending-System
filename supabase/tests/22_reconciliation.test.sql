-- S29 · Account reconciliation (spec M6, §11; D1, D12): account_balance_as_of, immutable
-- account_reconciliations history with re-count chains, record_reconciliation (no ledger
-- posting), latest_reconciliations "changed since" flag, RLS, audit.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back. Codes come from sequences (no setval), so they are only checked by format.
-- Fixture accounts: A (cash) with dated ledger rows, B (bank, never reconciled).
-- Ledger on A (as owner): +100000 approved 04-01; −20000 approved 04-05; +5000 pending 04-06;
-- +7000 rejected 04-06; +20000 reversal (of the 04-05 withdrawal) dated 04-08;
-- +1000000 approved 04-20.
begin;

select plan(91);

-- ===========================================================================
-- Structure, privileges
-- ===========================================================================
select has_table('public', 'account_reconciliations', 'account_reconciliations exists');
select ok((select relrowsecurity from pg_class
            where oid = 'public.account_reconciliations'::regclass),
  'RLS is enabled on account_reconciliations');
select has_trigger('public', 'account_reconciliations', 'audit_log_change',
  'account_reconciliations is audited');
select col_is_unique('public', 'account_reconciliations', 'supersedes_id',
  'supersedes_id unique (a record is superseded at most once)');
select col_is_unique('public', 'account_reconciliations', 'recon_code', 'recon_code unique');
select col_type_is('public', 'account_reconciliations', 'counted_balance_centavos', 'bigint',
  'counted balance is bigint centavos');
select col_type_is('public', 'account_reconciliations', 'ledger_balance_centavos', 'numeric',
  'ledger snapshot is exact numeric');
select ok((select attgenerated = 's' from pg_attribute
            where attrelid = 'public.account_reconciliations'::regclass
              and attname = 'variance_centavos'),
  'variance_centavos is a stored generated column');
select has_view('public', 'latest_reconciliations', 'latest_reconciliations view exists');
select ok((select c.reloptions @> array['security_invoker=true'] from pg_class c
            where c.oid = 'public.latest_reconciliations'::regclass),
  'latest_reconciliations is security_invoker');
select ok((select p.prosecdef and p.proconfig @> array['search_path=""'] from pg_proc p
            where p.oid = 'public.record_reconciliation(uuid, date, bigint, text)'::regprocedure),
  'record_reconciliation is SECURITY DEFINER with an empty search_path');
select ok((select bool_and(
              has_function_privilege('authenticated', f, 'execute')
              and not has_function_privilege('anon', f, 'execute')
              and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array[
               'public.record_reconciliation(uuid, date, bigint, text)',
               'public.account_balance_as_of(uuid, date)']) f),
  'reconciliation RPCs: authenticated only (admin checked inside)');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array[
               'public.account_reconciliations_before_insert()',
               'public.account_reconciliations_immutable()']) f),
  'internal reconciliation functions are not executable by API roles');
select ok(has_table_privilege('authenticated', 'public.account_reconciliations', 'select')
  and not has_table_privilege('authenticated', 'public.account_reconciliations', 'insert')
  and not has_table_privilege('authenticated', 'public.account_reconciliations', 'update')
  and not has_table_privilege('authenticated', 'public.account_reconciliations', 'delete')
  and not has_table_privilege('authenticated', 'public.account_reconciliations', 'truncate')
  and not has_table_privilege('anon', 'public.account_reconciliations', 'select')
  and not has_table_privilege('service_role', 'public.account_reconciliations',
                              'select, insert, update, delete'),
  'account_reconciliations: select for authenticated only (RLS decides), no API writes');
select ok(has_table_privilege('authenticated', 'public.latest_reconciliations', 'select')
  and not has_table_privilege('anon', 'public.latest_reconciliations', 'select'),
  'latest_reconciliations: select for authenticated only');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('2c111111-1111-4111-8111-111111111111', 'rc.admin@example.test'),
  ('2c222222-2222-4222-8222-222222222222', 'rc.member@example.test');
update public.profiles set role = 'admin' where id = '2c111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, email) values
  ('2c333333-3333-4333-8333-333333333333', 'RC-9000001', 'Fake RC Member',
   'rc.member@example.test');
update public.profiles set member_id = '2c333333-3333-4333-8333-333333333333'
 where id = '2c222222-2222-4222-8222-222222222222';

insert into public.financial_accounts (id, name, type, is_active) values
  ('2cf00000-0000-4000-8000-00000000000a', 'RC Cash (fake)', 'cash', true),
  ('2cf00000-0000-4000-8000-00000000000b', 'RC Bank (fake)', 'bank', true);

create function pg_temp.acct(p text) returns uuid language sql immutable as $$
  select ('2cf00000-0000-4000-8000-00000000000' || p)::uuid
$$;

insert into public.financial_transactions (id, txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, category, recorded_by, approval_status, approved_by,
  approved_at)
values
  ('2ce00000-0000-4000-8000-000000000001', 'TX-970001', date '2026-04-01', 'deposit', 'in',
   100000, pg_temp.acct('a'), 'RC opening deposit', 'none',
   '2c111111-1111-4111-8111-111111111111', 'approved', '2c111111-1111-4111-8111-111111111111',
   now()),
  ('2ce00000-0000-4000-8000-000000000002', 'TX-970002', date '2026-04-05', 'withdrawal', 'out',
   20000, pg_temp.acct('a'), 'RC withdrawal (later reversed)', 'none',
   '2c111111-1111-4111-8111-111111111111', 'approved', '2c111111-1111-4111-8111-111111111111',
   now()),
  ('2ce00000-0000-4000-8000-000000000005', 'TX-970005', date '2026-04-20', 'deposit', 'in',
   1000000, pg_temp.acct('a'), 'RC later deposit', 'none',
   '2c111111-1111-4111-8111-111111111111', 'approved', '2c111111-1111-4111-8111-111111111111',
   now());
insert into public.financial_transactions (id, txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, category, recorded_by)
values
  ('2ce00000-0000-4000-8000-000000000003', 'TX-970003', date '2026-04-06', 'deposit', 'in',
   5000, pg_temp.acct('a'), 'RC pending deposit', 'none', '2c111111-1111-4111-8111-111111111111'),
  ('2ce00000-0000-4000-8000-000000000004', 'TX-970004', date '2026-04-06', 'deposit', 'in',
   7000, pg_temp.acct('a'), 'RC rejected deposit', 'none', '2c111111-1111-4111-8111-111111111111');
update public.financial_transactions
   set approval_status = 'rejected', rejected_by = '2c111111-1111-4111-8111-111111111111',
       rejected_at = now(), rejection_reason = 'RC fixture'
 where id = '2ce00000-0000-4000-8000-000000000004';
insert into public.financial_transactions (id, txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, reference_no, description, category, recorded_by,
  approval_status, approved_by, approved_at, reverses_transaction_id)
values ('2ce00000-0000-4000-8000-000000000006', 'TX-970006', date '2026-04-08', 'reversal', 'in',
  20000, pg_temp.acct('a'), 'TX-970002', 'Reversal of TX-970002: fixture', 'none',
  '2c111111-1111-4111-8111-111111111111', 'approved', '2c111111-1111-4111-8111-111111111111',
  now(), '2ce00000-0000-4000-8000-000000000002');

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
create temporary table _n (k text primary key, n bigint not null) on commit drop;
grant select, insert on _ids, _n to authenticated, anon;

create function pg_temp.id(p text) returns uuid language sql as $$
  select id from _ids where k = p
$$;
create function pg_temp.rc(p_k text, p_date date, p_counted bigint, p_notes text)
returns void language sql as $$
  insert into _ids select p_k,
    public.record_reconciliation(pg_temp.acct('a'), p_date, p_counted, p_notes);
$$;
create function pg_temp.rec(p text) returns public.account_reconciliations language sql as $$
  select r.* from public.account_reconciliations r where r.id = pg_temp.id(p)
$$;
create function pg_temp.latest(p text) returns public.latest_reconciliations language sql as $$
  select l.* from public.latest_reconciliations l where l.account_id = pg_temp.acct(p)
$$;

-- ===========================================================================
-- account_balance_as_of (admin)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"2c111111-1111-4111-8111-111111111111","role":"authenticated"}';

select is(public.account_balance_as_of(pg_temp.acct('a'), date '2026-03-31'), 0::numeric,
  'as of: before any entry → 0');
select is(public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-01'), 100000::numeric,
  'as of: includes an approved entry dated on the as-of date');
select is(public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-05'), 80000::numeric,
  'as of: approved outflow subtracts');
select is(public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-07'), 80000::numeric,
  'as of: pending and rejected rows excluded');
select is(public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-08'), 100000::numeric,
  'as of: the reversal is included on its own date');
select is(public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-19'), 100000::numeric,
  'as of: later-dated rows excluded');
select is(public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-20'), 1100000::numeric,
  'as of: the later row counts from its date');
select is(public.account_balance_as_of(pg_temp.acct('a'), (now() at time zone 'Asia/Manila')::date),
  (select balance_centavos from public.account_balances where account_id = pg_temp.acct('a')),
  'as of today = account_balances (current balance)');
select is(public.account_balance_as_of(pg_temp.acct('b'), date '2026-04-20'), 0::numeric,
  'as of: account without entries → 0');
select throws_ok($$select public.account_balance_as_of('2cf00000-0000-4000-8000-0000000000ff',
    date '2026-04-20')$$, '22023', null, 'as of: unknown account refused');
select throws_ok($$select public.account_balance_as_of(pg_temp.acct('a'), null)$$,
  '22004', null, 'as of: missing date refused');

insert into _n select 'ledger_rows', count(*) from public.financial_transactions;

-- ===========================================================================
-- record_reconciliation (admin)
-- ===========================================================================
select lives_ok($$select pg_temp.rc('r1', date '2026-04-07', 80000, null)$$,
  'admin: count equal to the ledger, no notes needed');
select is((select row(r.account_id, r.as_of_date, r.counted_balance_centavos,
                      r.ledger_balance_centavos, r.variance_centavos, r.status, r.notes,
                      r.recorded_by, r.supersedes_id)::text from pg_temp.rec('r1') r),
  row(pg_temp.acct('a'), date '2026-04-07', 80000::bigint, 80000::numeric, 0::numeric,
      'reconciled', null::text, '2c111111-1111-4111-8111-111111111111'::uuid, null::uuid)::text,
  'zero variance → reconciled; snapshot excludes pending/rejected; recorded by the admin');
select matches((pg_temp.rec('r1')).recon_code, '^RC-[0-9]{6}$', 'recon code RC-000000 format');

select throws_like($$select pg_temp.rc('x1', date '2026-04-10', 100500, null)$$,
  '%notes are required%', 'notes required on a variance');
select throws_ok($$select pg_temp.rc('x2', date '2026-04-10', 100500, '   ')$$,
  '22023', null, 'blank notes count as missing on a variance');
select lives_ok($$select pg_temp.rc('r2', date '2026-04-10', 100500, ' extra cash found ')$$,
  'admin: count above the ledger with notes');
select is((select array[r.ledger_balance_centavos, r.variance_centavos]
             from pg_temp.rec('r2') r),
  array[100000, 500]::numeric[], 'snapshot includes the reversal; over-count → positive variance');
select is((pg_temp.rec('r2')).status, 'variance', 'non-zero variance → status variance');
select is((pg_temp.rec('r2')).notes, 'extra cash found', 'notes stored trimmed');

select lives_ok($$select pg_temp.rc('r3', date '2026-04-19', 99000, 'short by 10 pesos')$$,
  'admin: count below the ledger with notes');
select is((select array[r.ledger_balance_centavos, r.variance_centavos]
             from pg_temp.rec('r3') r),
  array[100000, -1000]::numeric[], 'later-dated entry excluded; shortage → negative variance');

select lives_ok($$select pg_temp.rc('r4', date '2026-04-20', 1100000, null)$$,
  'admin: count on the later date includes the later entry');
select is((pg_temp.rec('r4')).status, 'reconciled', 'later date reconciled at 1100000');

-- Re-counts supersede and keep history
select lives_ok($$select pg_temp.rc('r1b', date '2026-04-07', 79950, 'recount: coin miscount')$$,
  'admin: re-count of the same account and date');
select is((pg_temp.rec('r1b')).supersedes_id, pg_temp.id('r1'),
  're-count supersedes the earlier record');
select lives_ok($$select pg_temp.rc('r1c', date '2026-04-07', 80000, null)$$,
  'admin: a third count of the same account and date');
select is((pg_temp.rec('r1c')).supersedes_id, pg_temp.id('r1b'),
  'third count supersedes the latest (second) record, not the first');
select is((select count(*)::int from public.account_reconciliations
            where account_id = pg_temp.acct('a') and as_of_date = date '2026-04-07'),
  3, 'history kept: all three counts remain');
select is((select array[(pg_temp.rec('r1')).counted_balance_centavos,
                        (pg_temp.rec('r1b')).counted_balance_centavos]),
  array[80000, 79950]::bigint[], 'superseded records unchanged');
select is((pg_temp.rec('r2')).supersedes_id, null::uuid, 'a different date starts its own chain');

-- Validation
select throws_ok($$select public.record_reconciliation(pg_temp.acct('a'),
    (now() at time zone 'Asia/Manila')::date + 1, 0, 'x')$$,
  '22023', null, 'future date refused');
select lives_ok($$select pg_temp.rc('r_today', (now() at time zone 'Asia/Manila')::date,
    0, 'counted nothing today')$$,
  'today (Manila) accepted; a zero count is allowed');
select throws_ok($$select public.record_reconciliation(pg_temp.acct('a'), date '2026-04-10',
    -1, 'x')$$, '22023', null, 'negative counted balance refused');
select throws_ok($$select public.record_reconciliation(pg_temp.acct('a'), date '2026-04-10',
    100000000000000001, 'x')$$, '22023', null, 'counted balance above 1e17 refused');
select throws_ok($$select public.record_reconciliation('2cf00000-0000-4000-8000-0000000000ff',
    date '2026-04-10', 0, 'x')$$, '22023', null, 'unknown account refused');
select throws_ok($$select public.record_reconciliation(pg_temp.acct('a'), date '2026-04-10',
    null, 'x')$$, '22004', null, 'missing counted balance refused');
select throws_ok($$select public.record_reconciliation(pg_temp.acct('a'), date '2026-04-10',
    100000, repeat('x', 1001))$$, '22023', null, 'notes over 1000 characters refused');

select is((select count(*) from public.financial_transactions),
  (select n from _n where k = 'ledger_rows'), 'no ledger rows created by any reconciliation');
select is(public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-07'), 80000::numeric,
  'ledger balance unchanged by reconciliations');

-- ===========================================================================
-- latest_reconciliations
-- ===========================================================================
select is((select count(*)::int from public.latest_reconciliations
            where account_id in (pg_temp.acct('a'), pg_temp.acct('b'))),
  2, 'one row per fund location');
select is((pg_temp.latest('a')).reconciliation_id, pg_temp.id('r_today'),
  'latest = most recent as-of date');
select is((select array[l.current_balance_centavos, l.ledger_balance_centavos,
                        l.ledger_balance_now_centavos]
             from pg_temp.latest('a') l),
  array[1100000, 1100000, 1100000]::numeric[], 'current balance and snapshot shown');
select is((pg_temp.latest('a')).changed_since_reconciliation, false,
  'unchanged ledger → not changed since reconciliation');
select is((select row(l.reconciliation_id, l.changed_since_reconciliation, l.current_balance_centavos)::text
             from pg_temp.latest('b') l),
  row(null::uuid, null::boolean, 0::numeric)::text, 'never-reconciled account: null reconciliation');

reset role;

-- "Changed since": recomputed as-of balance vs the snapshot, per record (as owner).
create function pg_temp.now_bal(p text) returns numeric language sql as $$
  select public.account_balance_as_of(r.account_id, r.as_of_date) from pg_temp.rec(p) r
$$;
create function pg_temp.changed(p text) returns boolean language sql as $$
  select pg_temp.now_bal(p) <> (pg_temp.rec(p)).ledger_balance_centavos
$$;

-- An approved entry dated AFTER a count date does not change that count.
set local request.jwt.claims = '';
insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, category, recorded_by, approval_status, approved_by,
  approved_at)
values ('TX-970007', date '2026-04-21', 'deposit', 'in', 300, pg_temp.acct('a'),
  'RC deposit after the 04-20 count', 'none', '2c111111-1111-4111-8111-111111111111', 'approved',
  '2c111111-1111-4111-8111-111111111111', now());
select is(pg_temp.changed('r4'), false,
  'entry dated after the count date does not flip "changed since"');
select is(pg_temp.changed('r3'), false,
  'r3 (04-19) unchanged by a later-dated entry');

insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, category, recorded_by, approval_status, approved_by,
  approved_at)
values ('TX-970008', date '2026-04-15', 'deposit', 'in', 250, pg_temp.acct('a'),
  'RC back-dated deposit', 'none', '2c111111-1111-4111-8111-111111111111', 'approved',
  '2c111111-1111-4111-8111-111111111111', now());
select is(array[(pg_temp.rec('r3')).ledger_balance_centavos, pg_temp.now_bal('r3')],
  array[100000, 100250]::numeric[], 'back-dated entry: recomputed balance differs from snapshot');
select is(pg_temp.changed('r3'), true,
  'back-dated approved entry flips "changed since" for the 04-19 count');
select is(pg_temp.changed('r1c'), false,
  'a count dated before the back-dated entry is not affected');
select is((pg_temp.rec('r3')).ledger_balance_centavos, 100000::numeric,
  'the snapshot itself never changes');

set local role authenticated;
set local request.jwt.claims = '{"sub":"2c111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is((select array[l.ledger_balance_centavos, l.ledger_balance_now_centavos,
                        l.current_balance_centavos]
             from pg_temp.latest('a') l),
  array[1100000, 1100550, 1100550]::numeric[],
  'view: latest record shows snapshot, recomputed as-of balance and current balance');
select is((pg_temp.latest('a')).changed_since_reconciliation, true,
  'view: back-dated entries flip changed_since_reconciliation on the latest record');
-- A pending back-dated row does not count.
select lives_ok($$select public.record_general_transaction('deposit', 'none', 999,
    pg_temp.acct('a'), date '2026-04-02', 'RC pending back-dated', null, false)$$,
  'admin: pending back-dated deposit recorded');
select is((pg_temp.latest('a')).ledger_balance_now_centavos, 1100550::numeric,
  'pending back-dated row does not affect the recomputed balance');
reset role;

-- ===========================================================================
-- Audit
-- ===========================================================================
set local request.jwt.claims = '';
select is((select count(*)::int from public.audit_logs l
            where l.table_name = 'public.account_reconciliations' and l.action = 'INSERT'
              and l.record_id = pg_temp.id('r1')::text
              and l.actor_id = '2c111111-1111-4111-8111-111111111111'),
  1, 'audit: reconciliation INSERT logged with the admin as actor');
select ok((select (l.new_data ->> 'supersedes_id')::uuid = pg_temp.id('r1')
             from public.audit_logs l
            where l.table_name = 'public.account_reconciliations' and l.action = 'INSERT'
              and l.record_id = pg_temp.id('r1b')::text),
  'audit: re-count logged with its supersedes link');

-- ===========================================================================
-- Owner (table owner): immutability and insert guards
-- ===========================================================================
select throws_ok($$update public.account_reconciliations set notes = 'edited'
                   where id = pg_temp.id('r2')$$,
  '42501', null, 'owner: update refused');
select throws_ok($$update public.account_reconciliations set counted_balance_centavos = 1
                   where id = pg_temp.id('r1')$$,
  '42501', null, 'owner: amount update refused');
select throws_ok($$delete from public.account_reconciliations where id = pg_temp.id('r1')$$,
  '42501', null, 'owner: delete refused');
select throws_ok($$truncate public.account_reconciliations$$,
  '42501', null, 'owner: truncate refused');
select throws_ok($$insert into public.account_reconciliations (account_id, as_of_date,
                     counted_balance_centavos, ledger_balance_centavos, recorded_by)
                   values (pg_temp.acct('b'), date '2026-04-10', 5, 5,
                     '2c111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner: a forged ledger snapshot is refused');
select throws_ok($$insert into public.account_reconciliations (account_id, as_of_date,
                     counted_balance_centavos, ledger_balance_centavos, recorded_by)
                   values (pg_temp.acct('a'), date '2026-04-07', 80000, 80000,
                     '2c111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner: a second first count for the same account/date is refused');
select throws_ok($$insert into public.account_reconciliations (account_id, as_of_date,
                     counted_balance_centavos, ledger_balance_centavos, recorded_by, supersedes_id)
                   values (pg_temp.acct('a'), date '2026-04-07', 80000, 80000,
                     '2c111111-1111-4111-8111-111111111111', pg_temp.id('r1'))$$,
  '23514', null, 'owner: superseding an already-superseded record is refused (no forks)');
select throws_ok($$insert into public.account_reconciliations (account_id, as_of_date,
                     counted_balance_centavos, ledger_balance_centavos, recorded_by, supersedes_id)
                   values (pg_temp.acct('a'), date '2026-04-10', 100000, 100250,
                     '2c111111-1111-4111-8111-111111111111', pg_temp.id('r1c'))$$,
  '23514', null, 'owner: superseding a record of another date is refused');
select throws_ok($$insert into public.account_reconciliations (account_id, as_of_date,
                     counted_balance_centavos, ledger_balance_centavos, recorded_by)
                   values (pg_temp.acct('b'), date '2026-04-10', 5, 0,
                     '2c111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner: a variance without notes is refused (check constraint)');
select throws_ok($$insert into public.account_reconciliations (account_id, as_of_date,
                     counted_balance_centavos, ledger_balance_centavos, recorded_by)
                   values (pg_temp.acct('b'), (now() at time zone 'Asia/Manila')::date + 1, 0, 0,
                     '2c111111-1111-4111-8111-111111111111')$$,
  '22023', null, 'owner: a future date is refused');

-- ===========================================================================
-- Member / anon
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"2c222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is((select count(*)::int from public.account_reconciliations), 0,
  'member: reads no account_reconciliations');
select is((select count(*)::int from public.latest_reconciliations), 0,
  'member: reads no latest_reconciliations');
select throws_ok($$select public.record_reconciliation(pg_temp.acct('a'), date '2026-04-10',
    100000, null)$$, '42501', null, 'member: cannot record a reconciliation');
select throws_ok($$select public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-10')$$,
  '42501', null, 'member: cannot read a balance as of a date');
select throws_ok($$insert into public.account_reconciliations (account_id, as_of_date,
                     counted_balance_centavos, ledger_balance_centavos, recorded_by)
                   values (pg_temp.acct('b'), date '2026-04-10', 0, 0, auth.uid())$$,
  '42501', null, 'member: no direct insert');
reset role;

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.account_reconciliations$$,
  '42501', null, 'anon: cannot read account_reconciliations');
select throws_ok($$select count(*) from public.latest_reconciliations$$,
  '42501', null, 'anon: cannot read latest_reconciliations');
select throws_ok($$select public.record_reconciliation(pg_temp.acct('a'), date '2026-04-10',
    100000, null)$$, '42501', null, 'anon: cannot call record_reconciliation');
select throws_ok($$select public.account_balance_as_of(pg_temp.acct('a'), date '2026-04-10')$$,
  '42501', null, 'anon: cannot call account_balance_as_of');
reset role;

select * from finish();
rollback;
