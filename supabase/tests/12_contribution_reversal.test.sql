-- S18 · Contribution reversal / adjustment: reverse_contribution / adjust_contribution and the
-- replaced S14 guards. Users are simulated with `set local role` + `set local request.jwt.claims`;
-- everything is rolled back at the end (only sequence gaps survive; no setval is used).
begin;

select plan(97);

-- ===========================================================================
-- Structure, privileges
-- ===========================================================================
select has_function('public', 'reverse_contribution', array['uuid', 'text'],
  'reverse_contribution(contribution, reason) exists');
select has_function('public', 'adjust_contribution',
  array['uuid', 'bigint', 'uuid', 'date', 'text'],
  'adjust_contribution(contribution, amount, account, date, reason) exists');
select is_definer('public', 'reverse_contribution', array['uuid', 'text'],
  'reverse_contribution is SECURITY DEFINER');
select is_definer('public', 'adjust_contribution', array['uuid', 'bigint', 'uuid', 'date', 'text'],
  'adjust_contribution is SECURITY DEFINER');
select ok((select bool_and(proconfig @> array['search_path=""']) from pg_proc
            where oid in ('public.reverse_contribution(uuid, text)'::regprocedure,
                          'public.adjust_contribution(uuid, bigint, uuid, date, text)'::regprocedure,
                          'public.reverse_contribution_internal(uuid, uuid, text)'::regprocedure,
                          'public.member_savings_centavos(uuid)'::regprocedure,
                          'public.post_verified_contribution(uuid, uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind, text)'::regprocedure,
                          'public.financial_transactions_contribution_guard()'::regprocedure,
                          'public.contributions_before_insert()'::regprocedure)),
  'every S18 function pins search_path to empty');
select ok(has_function_privilege('authenticated', 'public.reverse_contribution(uuid, text)', 'execute')
  and has_function_privilege('authenticated',
        'public.adjust_contribution(uuid, bigint, uuid, date, text)', 'execute'),
  'authenticated may execute reverse/adjust (is_admin() decides)');
select ok(not has_function_privilege('anon', 'public.reverse_contribution(uuid, text)', 'execute')
  and not has_function_privilege('anon',
        'public.adjust_contribution(uuid, bigint, uuid, date, text)', 'execute')
  and not has_function_privilege('service_role', 'public.reverse_contribution(uuid, text)', 'execute')
  and not has_function_privilege('service_role',
        'public.adjust_contribution(uuid, bigint, uuid, date, text)', 'execute'),
  'anon and service_role may execute neither');
select ok(not has_function_privilege('authenticated',
        'public.reverse_contribution_internal(uuid, uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.reverse_contribution_internal(uuid, uuid, text)', 'execute')
  and not has_function_privilege('service_role',
        'public.reverse_contribution_internal(uuid, uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.member_savings_centavos(uuid)', 'execute'),
  'the internal reversal path and savings helper are not executable by API roles');
select ok(pg_get_functiondef('public.reverse_contribution_internal(uuid, uuid, text)'::regprocedure)
            ~* 'from public\.contributions c\s+where c\.id = p_contribution_id\s+for update',
  'the reversal locks the original contribution FOR UPDATE');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('d1111111-1111-4111-8111-111111111111', 'rv.admin@example.test'),
  ('d2222222-2222-4222-8222-222222222222', 'rv.member.a@example.test'),
  ('d3333333-3333-4333-8333-333333333333', 'rv.member.b@example.test');
update public.profiles set role = 'admin' where id = 'd1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status) values
  ('da000000-0000-4000-8000-00000000000a', 'RVA-9100001', 'Fake RV Member A', 'active'),
  ('db000000-0000-4000-8000-00000000000b', 'RVB-9100002', 'Fake RV Member B', 'active'),
  ('dc000000-0000-4000-8000-00000000000c', 'RVC-9100003', 'Fake RV Member C', 'active');
update public.profiles set member_id = 'da000000-0000-4000-8000-00000000000a'
 where id = 'd2222222-2222-4222-8222-222222222222';
update public.profiles set member_id = 'db000000-0000-4000-8000-00000000000b'
 where id = 'd3333333-3333-4333-8333-333333333333';
insert into public.financial_accounts (id, name, type, is_active) values
  ('de000000-0000-4000-8000-000000000001', 'RV Vault (fake)', 'cash', true),
  ('de000000-0000-4000-8000-000000000002', 'RV Bank (fake)', 'bank', true);

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon, service_role;
create temporary table _snap (k text primary key, v text not null) on commit drop;
grant select, insert on _snap to authenticated;

create function pg_temp.balance(p_account uuid) returns numeric language sql as $$
  select coalesce((select b.balance_centavos from public.account_balances b
                    where b.account_id = p_account), 0)
$$;
create function pg_temp.totals(p_member uuid) returns text language sql as $$
  select concat_ws('/', t.total_contributions_centavos, t.total_withdrawals_centavos,
                   t.total_savings_centavos)
    from public.member_contribution_totals t where t.member_id = p_member
$$;
create function pg_temp.reversal_of(p_id uuid) returns uuid language sql as $$
  select c.id from public.contributions c where c.reverses_contribution_id = p_id
$$;

-- ===========================================================================
-- Reverse a contribution
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';

insert into _snap values
  ('bal_v1_pre', pg_temp.balance('de000000-0000-4000-8000-000000000001')::text),
  ('tot_a_pre', pg_temp.totals('da000000-0000-4000-8000-00000000000a'));

select lives_ok(
  $$insert into _ids select 'c1', public.record_contribution(
      'da000000-0000-4000-8000-00000000000a', '2026-01-10', 10000, 'cash',
      'de000000-0000-4000-8000-000000000001', 'OR-RV1', 'january')$$,
  'admin records contribution c1');
insert into _snap
  select 'c1_row', to_jsonb(c)::text from public.contributions c
   where c.id = (select id from _ids where k = 'c1');
insert into _snap
  select 'c1_txn', to_jsonb(t)::text from public.financial_transactions t
   where t.id = (select ledger_transaction_id from public.contributions
                  where id = (select id from _ids where k = 'c1'));

select lives_ok(
  $$insert into _ids select 'r1', public.reverse_contribution(
      (select id from _ids where k = 'c1'), '  recorded for the wrong member  ')$$,
  'admin reverses c1');

select is((select to_jsonb(c)::text from public.contributions c
            where c.id = (select id from _ids where k = 'c1')),
  (select v from _snap where k = 'c1_row'), 'the original contribution is byte-identical');
select is((select to_jsonb(t)::text from public.financial_transactions t
            where t.id = (select ledger_transaction_id from public.contributions
                           where id = (select id from _ids where k = 'c1'))),
  (select v from _snap where k = 'c1_txn'), 'the original ledger row is byte-identical');
select ok(exists (
  select 1 from public.contributions r
    join public.contributions o on o.id = r.reverses_contribution_id
   where r.id = (select id from _ids where k = 'r1')
     and o.id = (select id from _ids where k = 'c1')
     and r.status = 'verified' and r.kind = 'contribution' and r.amount_centavos = 10000
     and r.member_id = o.member_id and r.account_id = o.account_id
     and r.payment_method = o.payment_method
     and r.verified_by = 'd1111111-1111-4111-8111-111111111111'
     and r.recorded_by = 'd1111111-1111-4111-8111-111111111111'
     and r.reference_no = o.contribution_code
     and r.remarks = 'Reversal of ' || o.contribution_code || ': recorded for the wrong member'
     and r.txn_date = (now() at time zone 'Asia/Manila')::date),
  'the reversing contribution is verified, same kind/member/amount/account, linked, reason trimmed');
select ok(exists (
  select 1 from public.financial_transactions rt
    join public.contributions r on r.ledger_transaction_id = rt.id
    join public.contributions o on o.id = r.reverses_contribution_id
    join public.financial_transactions ot on ot.id = o.ledger_transaction_id
   where r.id = (select id from _ids where k = 'r1')
     and rt.txn_type = 'reversal' and rt.reverses_transaction_id = ot.id
     and rt.direction = 'out' and ot.direction = 'in'
     and rt.amount_centavos = ot.amount_centavos and rt.account_id = ot.account_id
     and rt.category = ot.category and rt.approval_status = 'approved'
     and rt.approved_by = 'd1111111-1111-4111-8111-111111111111'
     and rt.member_id = o.member_id
     and rt.source_table = 'public.contributions' and rt.source_id = r.id
     and rt.txn_date = r.txn_date),
  'the reversing ledger row is the approved S13 reversal of the original, linked both ways');
select is(pg_temp.balance('de000000-0000-4000-8000-000000000001')::text,
  (select v from _snap where k = 'bal_v1_pre'), 'fund balance is back to its pre-original value');
select is(pg_temp.totals('da000000-0000-4000-8000-00000000000a'),
  (select v from _snap where k = 'tot_a_pre'), 'member totals are back to pre-original (net zero)');
select is(pg_temp.totals('da000000-0000-4000-8000-00000000000a'), '0/0/0',
  'reversed original + reversal count as zero contributions, zero withdrawals, zero savings');
select is(current_setting('app.reverse_contribution', true), '',
  'the reversal marker is cleared after the call');

-- Second reversal, reversal of a reversal
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'c1'), 'again')$$,
  '55000', null, 'a contribution cannot be reversed twice');
select throws_like(
  $$select public.reverse_contribution((select id from _ids where k = 'c1'), 'again')$$,
  '%already been reversed%', 'the double reversal error says so');
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'r1'), 'undo')$$,
  '55000', null, 'a reversal cannot itself be reversed');
select throws_ok(
  $$select public.adjust_contribution((select id from _ids where k = 'r1'), 100,
      'de000000-0000-4000-8000-000000000001', '2026-01-11', 'undo')$$,
  '55000', null, 'a reversal cannot be adjusted');
select is((select count(*)::int from public.contributions
            where reverses_contribution_id = (select id from _ids where k = 'c1')), 1,
  'still exactly one reversal of c1');

-- Reason required
select lives_ok(
  $$insert into _ids select 'c2', public.record_contribution(
      'da000000-0000-4000-8000-00000000000a', '2026-01-12', 5000, 'bank_transfer',
      'de000000-0000-4000-8000-000000000002', 'BT-2', null)$$,
  'admin records contribution c2 on the bank account');
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'c2'), null)$$,
  '22004', null, 'reason is required (null)');
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'c2'), '')$$,
  '22004', null, 'reason is required (empty)');
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'c2'), E' \t\n\r ')$$,
  '22004', null, 'reason is required (whitespace only, incl. tabs/newlines)');
select throws_ok(
  $$select public.adjust_contribution((select id from _ids where k = 'c2'), 100,
      'de000000-0000-4000-8000-000000000002', '2026-01-12', E'\t')$$,
  '22004', null, 'adjust also requires a reason');
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'c2'), repeat('x', 401))$$,
  '22023', null, 'an over-long reason is rejected');
select throws_ok(
  $$select public.reverse_contribution('00000000-0000-4000-8000-000000000000', 'nope')$$,
  '22023', null, 'an unknown contribution is rejected');

-- ===========================================================================
-- D12: reversing a contribution is an outflow from the fund location
-- ===========================================================================
select lives_ok(
  $$insert into _ids select 'd1', public.record_transaction('2026-01-13', 'disbursement', 'out',
      3000, 'de000000-0000-4000-8000-000000000002', 'spent part of the money',
      p_category => 'operating', p_approve => true)$$,
  'D12 fixture: 3000 paid out of the bank (balance 2000)');
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'c2'), 'wrong account')$$,
  '23514', null, 'D12: reversing c2 (5000) with only 2000 in the fund location fails');
select throws_like(
  $$select public.reverse_contribution((select id from _ids where k = 'c2'), 'wrong account')$$,
  'insufficient funds%', 'D12: with the insufficient-funds error');
select is(pg_temp.reversal_of((select id from _ids where k = 'c2')), null,
  'D12: the failed reversal left no reversing contribution');
select is(pg_temp.balance('de000000-0000-4000-8000-000000000002'), 2000::numeric,
  'D12: the failed reversal left the fund balance untouched');
select lives_ok(
  $$select public.record_transaction('2026-01-14', 'receipt', 'in', 3000,
      'de000000-0000-4000-8000-000000000002', 'money returned (correcting inflow)',
      p_category => 'other_income', p_approve => true)$$,
  'D12: record the correcting inflow first');
select lives_ok(
  $$insert into _ids select 'r2', public.reverse_contribution(
      (select id from _ids where k = 'c2'), 'wrong account')$$,
  'D12: now the reversal succeeds');
select is(pg_temp.balance('de000000-0000-4000-8000-000000000002'), 0::numeric,
  'D12: fund balance 0 after the reversal (never negative)');

-- ===========================================================================
-- D9: savings may not go below zero; withdrawal reversal restores savings
-- ===========================================================================
select lives_ok(
  $$insert into _ids select 'c3', public.record_contribution(
      'db000000-0000-4000-8000-00000000000b', '2026-02-01', 8000, 'cash',
      'de000000-0000-4000-8000-000000000001', null, null)$$,
  'D9 fixture: member B contributes 8000');
select lives_ok(
  $$insert into _ids select 'w1', public.record_contribution(
      'db000000-0000-4000-8000-00000000000b', '2026-02-02', 5000, 'cash',
      'de000000-0000-4000-8000-000000000001', null, null, 'withdrawal')$$,
  'D9 fixture: member B withdraws 5000 (savings 3000)');
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'c3'), 'bounced')$$,
  '22023', null, 'D9: reversing 8000 with savings of 3000 fails');
select throws_like(
  $$select public.reverse_contribution((select id from _ids where k = 'c3'), 'bounced')$$,
  '%would make the member''s savings negative%', 'D9: with a clear error');
select is(pg_temp.totals('db000000-0000-4000-8000-00000000000b'), '8000/5000/3000',
  'D9: the failed reversal changed nothing');
select lives_ok(
  $$insert into _ids select 'rw1', public.reverse_contribution(
      (select id from _ids where k = 'w1'), 'withdrawal never happened')$$,
  'a withdrawal reversal (an inflow) is allowed');
select ok(exists (
  select 1 from public.financial_transactions t
    join public.contributions r on r.ledger_transaction_id = t.id
   where r.id = (select id from _ids where k = 'rw1')
     and r.kind = 'withdrawal' and t.txn_type = 'reversal' and t.direction = 'in'),
  'the withdrawal reversal is a withdrawal-kind reversal backed by an inflow');
select is(pg_temp.totals('db000000-0000-4000-8000-00000000000b'), '8000/0/8000',
  'the withdrawal reversal restores savings (withdrawals net to zero)');
select lives_ok(
  $$insert into _ids select 'r3', public.reverse_contribution(
      (select id from _ids where k = 'c3'), 'bounced')$$,
  'D9: now the contribution reversal succeeds');
select is(pg_temp.totals('db000000-0000-4000-8000-00000000000b'), '0/0/0',
  'member B nets to zero');
select throws_ok(
  $$select public.record_contribution('db000000-0000-4000-8000-00000000000b', '2026-02-03', 1,
      'cash', 'de000000-0000-4000-8000-000000000001', null, null, 'withdrawal')$$,
  '22023', null, 'D9: the withdrawal check counts reversals (netted savings 0)');
select is(pg_temp.balance('de000000-0000-4000-8000-000000000001'), 0::numeric,
  'the vault nets to zero after all reversals');

-- ===========================================================================
-- Pending / rejected cannot be reversed (fixtures inserted as owner, no ledger)
-- ===========================================================================
reset role;
set local request.jwt.claims = '';
insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos,
  payment_method, account_id, status, recorded_by) values
  ('CT-910001', 'da000000-0000-4000-8000-00000000000a', '2026-02-10', 700, 'cash',
   'de000000-0000-4000-8000-000000000001', 'pending', 'd1111111-1111-4111-8111-111111111111'),
  ('CT-910002', 'da000000-0000-4000-8000-00000000000a', '2026-02-10', 800, 'cash',
   'de000000-0000-4000-8000-000000000001', 'rejected', 'd1111111-1111-4111-8111-111111111111');
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.reverse_contribution(
      (select id from public.contributions where contribution_code = 'CT-910001'), 'x')$$,
  '55000', null, 'a pending contribution cannot be reversed');
select throws_ok(
  $$select public.reverse_contribution(
      (select id from public.contributions where contribution_code = 'CT-910002'), 'x')$$,
  '55000', null, 'a rejected contribution cannot be reversed');
select throws_ok(
  $$select public.adjust_contribution(
      (select id from public.contributions where contribution_code = 'CT-910001'), 100,
      'de000000-0000-4000-8000-000000000001', '2026-02-10', 'x')$$,
  '55000', null, 'a pending contribution cannot be adjusted');

-- ===========================================================================
-- Adjust = reverse + correctly-recorded replacement
-- ===========================================================================
select lives_ok(
  $$insert into _ids select 'c4', public.record_contribution(
      'da000000-0000-4000-8000-00000000000a', '2026-03-01', 2000, 'e_wallet',
      'de000000-0000-4000-8000-000000000001', 'GC-4', null)$$,
  'adjust fixture: member A contributes 2000 to the vault');
insert into _snap
  select 'c4_row', to_jsonb(c)::text from public.contributions c
   where c.id = (select id from _ids where k = 'c4');
select lives_ok(
  $$insert into _ids select 'n4', public.adjust_contribution(
      (select id from _ids where k = 'c4'), 2500, 'de000000-0000-4000-8000-000000000002',
      '2026-03-02', ' amount and account were mistyped ')$$,
  'admin adjusts c4 to 2500 in the bank');
select is((select to_jsonb(c)::text from public.contributions c
            where c.id = (select id from _ids where k = 'c4')),
  (select v from _snap where k = 'c4_row'), 'adjust leaves the original byte-identical');
select isnt(pg_temp.reversal_of((select id from _ids where k = 'c4')), null,
  'adjust reversed the original');
select ok(exists (
  select 1 from public.contributions n
    join public.contributions o on o.id = (select id from _ids where k = 'c4')
    join public.contributions r on r.reverses_contribution_id = o.id
   where n.id = (select id from _ids where k = 'n4')
     and n.status = 'verified' and n.reverses_contribution_id is null
     and n.member_id = o.member_id and n.kind = 'contribution' and n.payment_method = 'e_wallet'
     and n.amount_centavos = 2500
     and n.account_id = 'de000000-0000-4000-8000-000000000002' and n.txn_date = '2026-03-02'
     and n.reference_no = 'GC-4'
     and n.remarks = 'Adjustment of ' || o.contribution_code || ' (reversed by '
                     || r.contribution_code || '): amount and account were mistyped'),
  'the replacement has the new amount/account/date, same member/kind, remarks reference the original');
select ok(exists (
  select 1 from public.financial_transactions t
    join public.contributions n on n.ledger_transaction_id = t.id
   where n.id = (select id from _ids where k = 'n4')
     and t.txn_type = 'contribution' and t.direction = 'in' and t.amount_centavos = 2500
     and t.approval_status = 'approved' and t.source_id = n.id
     and t.description like '%adjustment of CT-%'),
  'the replacement is posted through the shared path (approved contribution ledger row)');
select is(pg_temp.totals('da000000-0000-4000-8000-00000000000a'), '2500/0/2500',
  'adjust: member A totals reflect only the corrected amount');
select is(pg_temp.balance('de000000-0000-4000-8000-000000000001'), 0::numeric,
  'adjust: the old fund location is back to its prior balance');
select is(pg_temp.balance('de000000-0000-4000-8000-000000000002'), 2500::numeric,
  'adjust: the new fund location holds the corrected amount');
select throws_ok(
  $$select public.adjust_contribution((select id from _ids where k = 'c4'), 100,
      'de000000-0000-4000-8000-000000000002', '2026-03-02', 'again')$$,
  '55000', null, 'an already-adjusted original cannot be adjusted again');

-- Adjust a withdrawal: reversing it first restores savings, then the corrected withdrawal
select lives_ok(
  $$insert into _ids select 'w2', public.record_contribution(
      'da000000-0000-4000-8000-00000000000a', '2026-03-05', 1000, 'cash',
      'de000000-0000-4000-8000-000000000002', null, null, 'withdrawal')$$,
  'adjust fixture: member A withdraws 1000 (savings 1500)');
select lives_ok(
  $$insert into _ids select 'n5', public.adjust_contribution(
      (select id from _ids where k = 'w2'), 2500, 'de000000-0000-4000-8000-000000000002',
      '2026-03-05', 'withdrew everything')$$,
  'adjusting the withdrawal to 2500 works (reversal restores savings first)');
select is(pg_temp.totals('da000000-0000-4000-8000-00000000000a'), '2500/2500/0',
  'adjusted withdrawal: savings 0, withdrawals count only the corrected amount');
select throws_ok(
  $$select public.adjust_contribution((select id from _ids where k = 'n5'), 2501,
      'de000000-0000-4000-8000-000000000002', '2026-03-05', 'too much')$$,
  '22023', null, 'adjust: the replacement withdrawal is still limited by savings (D9)');
select is(pg_temp.reversal_of((select id from _ids where k = 'n5')), null,
  'the failed adjust rolled back its reversal too');

-- D13: replacement contribution needs an active member; reversal alone does not
select lives_ok(
  $$insert into _ids select 'c6', public.record_contribution(
      'dc000000-0000-4000-8000-00000000000c', '2026-03-10', 900, 'cash',
      'de000000-0000-4000-8000-000000000001', null, null)$$,
  'D13 fixture: member C contributes 900');
reset role;
update public.members set status = 'inactive' where id = 'dc000000-0000-4000-8000-00000000000c';
set local role authenticated;
set local request.jwt.claims = '{"sub":"d1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.adjust_contribution((select id from _ids where k = 'c6'), 950,
      'de000000-0000-4000-8000-000000000001', '2026-03-10', 'typo')$$,
  '22023', null, 'D13: adjusting an inactive member''s contribution fails (replacement needs active)');
select is(pg_temp.reversal_of((select id from _ids where k = 'c6')), null,
  'D13: the failed adjust left no reversal behind (atomic)');
select lives_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'c6'), 'member left')$$,
  'D13: a plain reversal is allowed for an inactive member');
select is(pg_temp.totals('dc000000-0000-4000-8000-00000000000c'), '0/0/0',
  'D13: member C nets to zero');
select throws_ok(
  $$select public.adjust_contribution((select id from _ids where k = 'c2'), 0,
      'de000000-0000-4000-8000-000000000002', '2026-03-10', 'x')$$,
  '55000', null, 'an already-reversed contribution cannot be adjusted');

-- ===========================================================================
-- Ledger path: direct reverse_transaction on contribution rows still rejected
-- ===========================================================================
select throws_ok(
  $$select public.reverse_transaction((select ledger_transaction_id from public.contributions
      where id = (select id from _ids where k = 'n4')), 'probe')$$,
  '55000', null, 'reverse_transaction refuses a contribution''s ledger row');
select throws_like(
  $$select public.reverse_transaction((select ledger_transaction_id from public.contributions
      where id = (select id from _ids where k = 'n4')), 'probe')$$,
  '%reverse the contribution instead%', 'with a pointer to the contribution reversal');
select throws_ok(
  $$select public.reverse_transaction((select ledger_transaction_id from public.contributions
      where id = (select id from _ids where k = 'r1')), 'probe')$$,
  '55000', null, 'reverse_transaction refuses a contribution reversal''s ledger row');
select throws_ok(
  $$select public.record_transaction('2026-03-11', 'reversal', 'out', 2500,
      'de000000-0000-4000-8000-000000000002', 'sneaky')$$,
  '22023', null, 'record_transaction cannot create reversals');
reset role;

-- Owner bypass attempts (no reverse_contribution marker)
set local request.jwt.claims = '';
select throws_ok(
  $$insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, recorded_by, approval_status, approved_by, approved_at,
      reverses_transaction_id, source_table, source_id)
    select current_date, 'reversal', 'out', 2500, 'de000000-0000-4000-8000-000000000002',
      'owner reversal', 'd1111111-1111-4111-8111-111111111111', 'approved',
      'd1111111-1111-4111-8111-111111111111', now(), c.ledger_transaction_id,
      'public.contributions', gen_random_uuid()
      from public.contributions c where c.id = (select id from _ids where k = 'n4')$$,
  '55000', null, 'owner cannot insert a contribution ledger reversal outside reverse_contribution()');
select throws_ok(
  $$insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, recorded_by, approval_status, approved_by, approved_at,
      reverses_transaction_id)
    select current_date, 'reversal', 'out', 2500, 'de000000-0000-4000-8000-000000000002',
      'owner reversal', 'd1111111-1111-4111-8111-111111111111', 'approved',
      'd1111111-1111-4111-8111-111111111111', now(), c.ledger_transaction_id
      from public.contributions c where c.id = (select id from _ids where k = 'n4')$$,
  '55000', null, 'owner cannot insert an unsourced reversal of a contribution ledger row');
select throws_ok(
  $$insert into public.contributions (contribution_code, member_id, txn_date, amount_centavos,
      payment_method, account_id, status, recorded_by, reverses_contribution_id)
    values ('CT-910003', 'da000000-0000-4000-8000-00000000000a', '2026-03-11', 2500, 'cash',
      'de000000-0000-4000-8000-000000000002', 'pending', 'd1111111-1111-4111-8111-111111111111',
      (select id from _ids where k = 'n4'))$$,
  '0A000', null, 'owner cannot insert a contribution reversal outside reverse_contribution()');
select throws_ok(
  $$update public.contributions set reverses_contribution_id = (select id from _ids where k = 'c1')
     where contribution_code = 'CT-910001'$$,
  '42501', null, 'reverses_contribution_id cannot be set by UPDATE');

-- ===========================================================================
-- Members and anon
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"d2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$select public.reverse_contribution((select id from _ids where k = 'n4'), 'mine')$$,
  '42501', null, 'a member cannot reverse (even their own contribution)');
select throws_ok(
  $$select public.adjust_contribution((select id from _ids where k = 'n4'), 1,
      'de000000-0000-4000-8000-000000000002', '2026-03-11', 'mine')$$,
  '42501', null, 'a member cannot adjust');
select is((select count(*)::int from public.contributions
            where reverses_contribution_id is not null), 4,
  'member A sees only their own reversal rows (of c1, c2, c4, w2)');
select is((select total_savings_centavos from public.member_contribution_totals), 0::numeric,
  'member A''s own totals are netted');
select is((select count(*)::int from public.member_contribution_totals), 1,
  'member A sees only their own totals row');
reset role;
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  $$select public.reverse_contribution('00000000-0000-4000-8000-000000000000', 'x')$$,
  '42501', null, 'anon cannot call reverse_contribution');
select throws_ok(
  $$select public.adjust_contribution('00000000-0000-4000-8000-000000000000', 1,
      '00000000-0000-4000-8000-000000000000', '2026-03-11', 'x')$$,
  '42501', null, 'anon cannot call adjust_contribution');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- Audit
-- ===========================================================================
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.contributions' and action = 'INSERT'
              and record_id = (select id from _ids where k = 'r1')::text
              and actor_id = 'd1111111-1111-4111-8111-111111111111'), 1,
  'the reversing contribution insert is audited with the admin as actor');
select is((select count(*)::int from public.audit_logs l
            join public.contributions r on r.id = (select id from _ids where k = 'r1')
            where l.table_name = 'public.financial_transactions' and l.action = 'INSERT'
              and l.record_id = r.ledger_transaction_id::text), 1,
  'the reversing ledger row insert is audited');
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.contributions' and action in ('UPDATE', 'DELETE')
              and record_id in ((select id from _ids where k = 'c1')::text,
                                (select id from _ids where k = 'c4')::text)), 0,
  'no update/delete audit rows: originals were never modified');
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.contributions' and action = 'INSERT'
              and record_id = (select id from _ids where k = 'n4')::text), 1,
  'the adjustment replacement insert is audited');

-- Every contribution-sourced ledger row is linked back by its contribution (deferred check).
select is((select count(*)::int from public.financial_transactions t
            where t.source_table = 'public.contributions'
              and not exists (select 1 from public.contributions c
                               where c.id = t.source_id and c.ledger_transaction_id = t.id)),
  0, 'every contribution-sourced ledger row (incl. reversals) has its linked contribution');
select is((select count(*)::int from public.contributions r
             join public.contributions o on o.id = r.reverses_contribution_id
             join public.financial_transactions rt on rt.id = r.ledger_transaction_id
            where rt.reverses_transaction_id is distinct from o.ledger_transaction_id), 0,
  'every reversing contribution''s ledger row reverses the original''s ledger row');
select ok((select bool_and(t.total_savings_centavos =
                           (select public.member_savings_centavos(t.member_id)))
             from public.member_contribution_totals t),
  'view savings equals the netted helper used by the D9 checks, for every member');

select * from finish();
rollback;
