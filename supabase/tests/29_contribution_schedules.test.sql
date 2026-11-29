-- S33b · D27 contribution schedules & advance payments. Explicit dates throughout; Manila
-- "today" is pinned with the S33a test-only override app.manila_today_override (honoured for
-- postgres sessions only). Users are simulated with `set local role` + request.jwt.claims;
-- everything is rolled back.
begin;

select plan(96);

select set_config('app.manila_today_override', '2026-11-29', true);

-- ===========================================================================
-- Structure, defaults, privileges
-- ===========================================================================
select has_table('public', 'member_contribution_plans', 'member_contribution_plans exists');
select has_table('public', 'contribution_schedule_items', 'contribution_schedule_items exists');
select has_table('public', 'contribution_schedule_allocations',
  'contribution_schedule_allocations exists');
select ok((select bool_and(c.relrowsecurity) from pg_class c
            where c.oid in ('public.member_contribution_plans'::regclass,
                            'public.contribution_schedule_items'::regclass,
                            'public.contribution_schedule_allocations'::regclass)),
  'RLS is enabled on every new table');
select is((select contribution_schedule_amount_centavos || ':' || contribution_schedule_due_days::text
                  || ':' || contribution_schedule_grace_days
             from public.system_settings),
  '50000:{15,31}:5', 'default schedule: PHP 500 on the 15th and last day, 5-day grace');
select ok(not has_table_privilege('authenticated', 'public.contribution_schedule_allocations', 'insert')
  and not has_table_privilege('authenticated', 'public.contribution_schedule_allocations', 'update')
  and not has_table_privilege('authenticated', 'public.contribution_schedule_allocations', 'delete')
  and not has_table_privilege('authenticated', 'public.contribution_schedule_items', 'insert')
  and not has_table_privilege('authenticated', 'public.contribution_schedule_items', 'update')
  and not has_table_privilege('authenticated', 'public.contribution_schedule_items', 'delete')
  and not has_table_privilege('authenticated', 'public.member_contribution_plans', 'insert')
  and not has_table_privilege('authenticated', 'public.member_contribution_plans', 'update')
  and not has_table_privilege('authenticated', 'public.member_contribution_plans', 'delete'),
  'no API writes on plans, items or allocations (admin RPCs only)');
select ok(not has_table_privilege('anon', 'public.contribution_schedule_items', 'select')
  and not has_table_privilege('anon', 'public.contribution_schedule_allocations', 'select')
  and not has_table_privilege('anon', 'public.member_contribution_plans', 'select'),
  'anon cannot read schedules');
select ok(not has_function_privilege('anon', 'public.preview_contribution_allocation(uuid, bigint, date)', 'execute')
  and not has_function_privilege('anon', 'public.member_contribution_schedule(uuid, date, date)', 'execute')
  and not has_function_privilege('authenticated', 'public.ensure_contribution_schedule_internal(uuid, date)', 'execute')
  and not has_function_privilege('authenticated', 'public.apply_contribution_remainders(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.contributions_allocate_schedule()', 'execute'),
  'internal schedule functions are not callable by API roles; read RPCs not by anon');
select ok((select bool_and(p.proconfig @> array['search_path=""']) from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('preview_contribution_allocation', 'member_contribution_schedule',
                                'ensure_contribution_schedule', 'ensure_contribution_schedule_internal',
                                'contribution_overdue_counts', 'create_member_contribution_plan',
                                'end_member_contribution_plan', 'contributions_allocate_schedule',
                                'apply_contribution_remainders', 'contribution_allocation_plan',
                                'contribution_schedule_expected')),
  'every S33b function pins search_path to empty');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated;

create function pg_temp.st(p_member uuid, p_due date) returns text language sql stable as $$
  select d.status || ':' || d.amount_allocated_centavos
    from public.contribution_schedule_item_details d
   where d.member_id = p_member and d.due_date = p_due;
$$;
grant execute on function pg_temp.st(uuid, date) to authenticated;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('5b111111-1111-4111-8111-111111111111', 'cs.admin@example.test'),
  ('5b333333-3333-4333-8333-333333333333', 'cs.member.x@example.test'),
  ('5b444444-4444-4444-8444-444444444444', 'cs.member.y@example.test');
update public.profiles set role = 'admin' where id = '5b111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status, date_joined) values
  ('5bb00000-0000-4000-8000-00000000000a', 'CSA-9400001', 'Fake CS Owner Example', 'active', '2026-11-01'),
  ('5bb00000-0000-4000-8000-00000000000b', 'CSB-9400002', 'Fake CS Long Member', 'active', '2026-01-10'),
  ('5bb00000-0000-4000-8000-00000000000c', 'CSC-9400003', 'Fake CS Grace Payer', 'active', '2026-11-01'),
  ('5bb00000-0000-4000-8000-00000000000d', 'CSD-9400004', 'Fake CS Advance Payer', 'active', '2026-11-01'),
  ('5bb00000-0000-4000-8000-00000000000e', 'CSE-9400005', 'Fake CS Partial Payer', 'active', '2026-11-01'),
  ('5bb00000-0000-4000-8000-00000000000f', 'CSF-9400006', 'Fake CS Plan Member', 'active', '2026-11-01'),
  ('5bb00000-0000-4000-8000-000000000010', 'CSG-9400007', 'Fake CS Big Payer', 'active', '2026-11-01'),
  ('5bb00000-0000-4000-8000-000000000011', 'CSH-9400008', 'Fake CS Member X', 'active', '2026-11-01'),
  ('5bb00000-0000-4000-8000-000000000012', 'CSI-9400009', 'Fake CS Member Y', 'active', '2026-11-01');
update public.profiles set member_id = '5bb00000-0000-4000-8000-000000000011'
 where id = '5b333333-3333-4333-8333-333333333333';
update public.profiles set member_id = '5bb00000-0000-4000-8000-000000000012'
 where id = '5b444444-4444-4444-8444-444444444444';
insert into public.financial_accounts (id, name, type) values
  ('5bf00000-0000-4000-8000-000000000001', 'Fake CS Vault', 'cash');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
) values
  (date '2020-01-01', 'deposit', 'in', 100000000, '5bf00000-0000-4000-8000-000000000001',
   'Fake CS opening balance', '5b111111-1111-4111-8111-111111111111', 'approved',
   '5b111111-1111-4111-8111-111111111111', now());

-- ===========================================================================
-- Default schedule generation (Feb last day, 30/31-day months, leap year), idempotent
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok($$select public.ensure_contribution_schedule('5bb00000-0000-4000-8000-00000000000b',
    date '2028-03-31')$$, 'admin generates a member''s schedule');
reset role;
select is((select string_agg(to_char(due_date, 'MM-DD'), ',' order by due_date)
             from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000b'
              and due_date < '2026-07-01'),
  '01-15,01-31,02-15,02-28,03-15,03-31,04-15,04-30,05-15,05-31,06-15,06-30',
  'generated from the join date (Jan 10): 15th + last day; Feb → 28th; 30- and 31-day months');
select is((select count(*)::int from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000b'
              and due_date = '2028-02-29'), 1, 'leap year: Feb 29, 2028 is the last-day item');
select is((select count(*)::int from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000b'
              and (amount_due_centavos <> 50000 or grace_until <> due_date + 5)), 0,
  'every default item: PHP 500 due, grace until due + 5 days');
select is((select min(due_date) from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000b'), date '2026-01-15',
  'no item before the member''s join date');
create temporary table _cnt on commit drop as
  select count(*)::int as n from public.contribution_schedule_items
   where member_id = '5bb00000-0000-4000-8000-00000000000b';
set local role authenticated;
select public.ensure_contribution_schedule('5bb00000-0000-4000-8000-00000000000b', date '2028-03-31');
reset role;
select is((select count(*)::int from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000b'), (select n from _cnt),
  'ensure_contribution_schedule is idempotent');
select is((select count(*)::int from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000b'), 54,
  'Jan 2026 – Mar 2028: 27 months × 2 items');

-- ===========================================================================
-- Snapshot of every balance/total BEFORE schedule-only operations
-- ===========================================================================
create function pg_temp.snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'totals', (select jsonb_agg(to_jsonb(t) order by t.member_id) from public.member_contribution_totals t),
    'balances', (select jsonb_agg(to_jsonb(b) order by b.account_id) from public.account_balances b),
    'savings', (select jsonb_agg(jsonb_build_array(m.id, public.member_savings_centavos(m.id),
                                   public.member_eligible_balance_centavos(m.id),
                                   public.profit_eligible_units(m.id, 'savings_balance_at_cutoff',
                                     date '2026-01-01', date '2026-12-31'))
                                 order by m.id) from public.members m),
    'ledger', (select count(*) from public.financial_transactions),
    'contributions', (select count(*) from public.contributions),
    'dashboard', (select jsonb_agg(to_jsonb(d)) from public.admin_dashboard_metrics((now() at time zone 'Asia/Manila')::date) d)
  );
$$;

-- Taken as postgres (internal helpers are not API-callable) with the admin's JWT (dashboard).
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
create temporary table _snap on commit drop as select pg_temp.snapshot() as s;
set local role authenticated;

-- ===========================================================================
-- Per-member approved override; overlap; immutability
-- ===========================================================================
select throws_like($$select public.create_member_contribution_plan('5bb00000-0000-4000-8000-00000000000f',
    30000, '{10,25}', date '2026-11-29', '   ')$$,
  'a reason is required%', 'a plan needs a reason');
select throws_like($$select public.create_member_contribution_plan('5bb00000-0000-4000-8000-00000000000f',
    30000, '{10,25}', date '2026-11-28', 'Fake arrangement')$$,
  'a contribution plan cannot start in the past%', 'a plan cannot start in the past');
select throws_ok($$select public.create_member_contribution_plan('5bb00000-0000-4000-8000-00000000000f',
    30000, '{0,25}', date '2026-11-29', 'Fake arrangement')$$,
  '23514', null, 'due days are validated (1..31)');
select lives_ok($$insert into _ids values ('plan_f', public.create_member_contribution_plan(
    '5bb00000-0000-4000-8000-00000000000f', 30000, '{10,25}', date '2026-11-29',
    'Fake approved arrangement: PHP 300 on the 10th and 25th'))$$,
  'admin approves a per-member plan with a reason');
select is((select string_agg(to_char(due_date, 'YYYY-MM-DD') || '=' || amount_due_centavos, ','
                             order by due_date)
             from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000f' and due_date < '2027-01-01'),
  '2026-11-15=50000,2026-12-10=30000,2026-12-25=30000',
  'plan applies from its effective date: default Nov 15 kept (history), Nov 30 → plan days/amount');
select is((select count(*)::int from public.contribution_schedule_items i
            where i.member_id = '5bb00000-0000-4000-8000-00000000000f' and i.due_date >= '2026-11-29'
              and i.plan_id is distinct from (select id from _ids where k = 'plan_f')), 0,
  'every future item of the member is governed by the plan');
select throws_ok($$select public.create_member_contribution_plan('5bb00000-0000-4000-8000-00000000000f',
    40000, '{15}', date '2027-01-01', 'Fake overlapping arrangement')$$,
  '23P01', null, 'an overlapping plan for the same member is rejected');
select lives_ok($$select public.end_member_contribution_plan((select id from _ids where k = 'plan_f'),
    date '2026-12-31', 'Fake: arrangement ends with the year')$$,
  'a plan is changed by ending it ...');
select lives_ok($$insert into _ids values ('plan_f2', public.create_member_contribution_plan(
    '5bb00000-0000-4000-8000-00000000000f', 40000, '{15}', date '2027-01-01',
    'Fake new arrangement'))$$,
  '... and approving a new, non-overlapping plan');
select is((select string_agg(to_char(due_date, 'YYYY-MM-DD') || '=' || amount_due_centavos, ','
                             order by due_date)
             from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000f'
              and due_date between '2026-12-01' and '2027-02-28'),
  '2026-12-10=30000,2026-12-25=30000,2027-01-15=40000,2027-02-15=40000',
  'items follow the first plan through Dec 31 and the new plan afterwards');
select throws_like($$select public.end_member_contribution_plan((select id from _ids where k = 'plan_f'),
    date '2027-03-31', 'Fake second end')$$,
  '%already been ended%', 'an ended plan is immutable');
select throws_ok($$update public.member_contribution_plans set amount_centavos = 1
    where id = (select id from _ids where k = 'plan_f2')$$,
  '42501', null, 'admins cannot update plans directly');
reset role;
select throws_like($$update public.member_contribution_plans set amount_centavos = 1
    where id = (select id from _ids where k = 'plan_f2')$$,
  '%only be changed through the admin plan functions%',
  'not even the table owner can edit a plan by hand');
select throws_like($$delete from public.member_contribution_plans
    where id = (select id from _ids where k = 'plan_f2')$$,
  '%cannot be deleted%', 'plans cannot be deleted');

-- Settings change: admin-editable, audited; untouched future items follow it, history does not.
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok($$update public.system_settings set contribution_schedule_amount_centavos = 60000
    where id$$, 'admin edits the default schedule amount');
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.system_settings'
              and 'contribution_schedule_amount_centavos' = any (changed_fields)
              and actor_id = '5b111111-1111-4111-8111-111111111111'), 1,
  'the settings change is audited');
select public.ensure_contribution_schedule('5bb00000-0000-4000-8000-00000000000b', date '2028-03-31');
select is((select string_agg(to_char(due_date, 'YYYY-MM-DD') || '=' || amount_due_centavos, ','
                             order by due_date)
             from public.contribution_schedule_items
            where member_id = '5bb00000-0000-4000-8000-00000000000b'
              and due_date between '2026-11-15' and '2026-12-15'),
  '2026-11-15=50000,2026-11-30=60000,2026-12-15=60000',
  'past items keep their amount; untouched items due today or later follow the new default');
update public.system_settings set contribution_schedule_amount_centavos = 50000 where id;
select public.ensure_contribution_schedule('5bb00000-0000-4000-8000-00000000000b', date '2028-03-31');
select throws_ok($$update public.system_settings set contribution_schedule_due_days = '{15,15}' where id$$,
  '23514', null, 'duplicate due days are rejected');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b333333-3333-4333-8333-333333333333","role":"authenticated"}';
update public.system_settings set contribution_schedule_amount_centavos = 1 where id;
reset role;
select is((select contribution_schedule_amount_centavos from public.system_settings), 50000::bigint,
  'a member cannot edit the default schedule (RLS: the update touches no row)');
set local role authenticated;
select throws_like($$select public.create_member_contribution_plan('5bb00000-0000-4000-8000-000000000011',
    100, '{1}', date '2026-12-01', 'Fake self plan')$$,
  'only administrators%', 'a member cannot approve a plan');

-- ===========================================================================
-- Preview (no effect) and the snapshot compare
-- ===========================================================================
create temporary table _alloc_before on commit drop as
  select 0 as n;
reset role;
update _alloc_before set n = (select count(*) from public.contribution_schedule_allocations);
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b333333-3333-4333-8333-333333333333","role":"authenticated"}';
select is((select string_agg(to_char(due_date, 'MM-DD') || '=' || amount_applied_centavos || '/' || status_after,
                             ',' order by due_date)
             from public.preview_contribution_allocation(null, 170000, date '2026-11-29')),
  '11-30=50000/paid_in_advance,12-15=50000/paid_in_advance,12-31=50000/paid_in_advance,01-15=20000/partially_paid',
  'member previews own PHP 1,700 on Nov 29: Nov 15 (grace over) skipped, 3 in advance + partial');
select throws_like($$select * from public.preview_contribution_allocation(
    '5bb00000-0000-4000-8000-000000000012', 50000, date '2026-11-29')$$,
  'you can only view your own contribution schedule%', 'a member cannot preview another member');
select throws_like($$select * from public.member_contribution_schedule(
    '5bb00000-0000-4000-8000-000000000012')$$,
  'you can only view your own contribution schedule%', 'a member cannot read another member''s schedule');
select is((select count(*)::int from public.member_contribution_schedule(null, date '2026-11-01',
    date '2026-12-31')), 4, 'a member reads their own schedule (Nov 15, Nov 30, Dec 15, Dec 31)');
select is((select string_agg(status, ',' order by due_date)
             from public.member_contribution_schedule(null, date '2026-11-01', date '2026-11-30')),
  'overdue,unpaid', 'statuses: Nov 15 overdue (grace ended Nov 20), Nov 30 unpaid (not yet due)');
reset role;
select is((select count(*)::int from public.contribution_schedule_allocations), (select n from _alloc_before),
  'previews and schedule reads never create allocations');
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
select ok((select count(*) from public.contribution_overdue_counts()) >= 0,
  'admin reads overdue counts');
reset role;
select is(pg_temp.snapshot(), (select s from _snap),
  'schedule generation, plans, settings changes, previews and reads change NO balance, total, '
  'eligible base, ledger row or dashboard figure');
set local role authenticated;

-- ===========================================================================
-- Allocation by actual receipt date (D27)
-- ===========================================================================
-- Owner's example: due Nov 15, paid Nov 22 → applied to Nov 30; Nov 15 stays overdue.
insert into _ids values ('a_nov22', public.record_contribution('5bb00000-0000-4000-8000-00000000000a',
  date '2026-11-22', 50000, 'cash', '5bf00000-0000-4000-8000-000000000001'));
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-11-30'), 'paid_in_advance:50000',
  'owner''s example: PHP 500 received Nov 22 is applied to Nov 30 (paid in advance)');
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-11-15'), 'overdue:0',
  'owner''s example: Nov 15 (grace ended Nov 20) stays overdue');
-- Overdue is never cleared by later payments.
insert into _ids values ('a_nov29', public.record_contribution('5bb00000-0000-4000-8000-00000000000a',
  date '2026-11-29', 100000, 'cash', '5bf00000-0000-4000-8000-000000000001'));
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-11-15'), 'overdue:0',
  'a later PHP 1,000 does not clear the overdue Nov 15 item');
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-12-15') || ',' ||
          pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-12-31'),
  'paid_in_advance:50000,paid_in_advance:50000', '... it goes to Dec 15 and Dec 31 instead');
reset role;
select throws_like($$
  with s as (select set_config('app.contribution_allocation',
                               (select id from _ids where k = 'a_nov29')::text, true))
  insert into public.contribution_schedule_allocations (contribution_id, schedule_item_id, member_id,
    amount_centavos, receipt_date)
  select (select id from _ids where k = 'a_nov29'), i.id, i.member_id, 100, date '2026-11-29'
    from public.contribution_schedule_items i, s
   where i.member_id = '5bb00000-0000-4000-8000-00000000000a' and i.due_date = '2026-11-15'$$,
  '%expired before the receipt date%',
  'the table guard refuses (for every role) any allocation to an item whose grace expired');
select set_config('app.contribution_allocation', '', true);

-- Within grace (Nov 19) → Nov 15.
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('c_nov19', public.record_contribution('5bb00000-0000-4000-8000-00000000000c',
  date '2026-11-19', 50000, 'cash', '5bf00000-0000-4000-8000-000000000001'));
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000c', '2026-11-15'), 'paid:50000',
  'paid Nov 19 (within the 5-day grace) → applied to Nov 15 (Paid)');
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000c', '2026-11-30'), 'unpaid:0',
  'Nov 30 untouched');

-- PHP 1,000 on Nov 29 → Nov 30 + Dec 15 (paid in advance).
insert into _ids values ('d_1000', public.record_contribution('5bb00000-0000-4000-8000-00000000000d',
  date '2026-11-29', 100000, 'cash', '5bf00000-0000-4000-8000-000000000001'));
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000d', '2026-11-30') || ',' ||
          pg_temp.st('5bb00000-0000-4000-8000-00000000000d', '2026-12-15') || ',' ||
          pg_temp.st('5bb00000-0000-4000-8000-00000000000d', '2026-11-15'),
  'paid_in_advance:50000,paid_in_advance:50000,overdue:0',
  'PHP 1,000 on Nov 29 → Nov 30 + Dec 15 paid in advance; Nov 15 (expired) not touched');

-- PHP 1,700 → three installments + partial.
insert into _ids values ('e_1700', public.record_contribution('5bb00000-0000-4000-8000-00000000000e',
  date '2026-11-29', 170000, 'cash', '5bf00000-0000-4000-8000-000000000001'));
select is((select string_agg(to_char(i.due_date, 'MM-DD') || '=' || a.amount_centavos, ','
                             order by i.due_date)
             from public.contribution_schedule_allocations a
             join public.contribution_schedule_items i on i.id = a.schedule_item_id
            where a.contribution_id = (select id from _ids where k = 'e_1700')),
  '11-30=50000,12-15=50000,12-31=50000,01-15=20000', 'PHP 1,700: 3 × PHP 500 + PHP 200 partial');
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000e', '2027-01-15'), 'partially_paid:20000',
  'the leftover below one installment is a partial payment on the next item');

-- Per-member override amount: PHP 600 under the PHP 300 plan → Dec 10 + Dec 25.
insert into _ids values ('f_600', public.record_contribution('5bb00000-0000-4000-8000-00000000000f',
  date '2026-11-29', 60000, 'cash', '5bf00000-0000-4000-8000-000000000001'));
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000f', '2026-12-10') || ',' ||
          pg_temp.st('5bb00000-0000-4000-8000-00000000000f', '2026-12-25'),
  'paid_in_advance:30000,paid_in_advance:30000',
  'per-member plan: PHP 600 covers two PHP 300 plan items');

-- Horizon is extended, money is never dropped: PHP 20,000 = 40 installments (> 12 months).
insert into _ids values ('g_big', public.record_contribution('5bb00000-0000-4000-8000-000000000010',
  date '2026-11-29', 2000000, 'cash', '5bf00000-0000-4000-8000-000000000001'));
select is((select sum(amount_centavos)::bigint from public.contribution_schedule_allocations
            where contribution_id = (select id from _ids where k = 'g_big')), 2000000::bigint,
  'a large advance is fully allocated (horizon extended beyond 12 months)');
select is((select max(i.due_date) from public.contribution_schedule_allocations a
             join public.contribution_schedule_items i on i.id = a.schedule_item_id
            where a.contribution_id = (select id from _ids where k = 'g_big')), date '2028-07-15',
  '40 installments from Nov 30, 2026 end on Jul 15, 2028');

-- Every live contribution: Σ allocations = amount.
select is((select count(*)::int from public.contribution_allocation_summary s
            where s.member_id::text like '5bb00000-%' and s.unallocated_centavos <> 0), 0,
  'Σ allocations per contribution = contribution amount');

-- Shared posting path: verifying a member's payment confirmation allocates too.
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b333333-3333-4333-8333-333333333333","role":"authenticated"}';
insert into _ids values ('s_x', public.submit_contribution_payment(50000, date '2026-11-25', 'cash'));
reset role;
select is((select count(*)::int from public.contribution_schedule_allocations
            where member_id = '5bb00000-0000-4000-8000-000000000011'), 0,
  'a pending submission allocates nothing');
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.verify_payment_submission((select id from _ids where k = 's_x'),
  '5bf00000-0000-4000-8000-000000000001');
select is(pg_temp.st('5bb00000-0000-4000-8000-000000000011', '2026-11-30'), 'paid_in_advance:50000',
  'verify_payment_submission allocates in the same transaction (paid Nov 25 → Nov 30)');

-- Withdrawals never touch allocations.
reset role;
update _alloc_before set n = (select count(*) from public.contribution_schedule_allocations);
set local role authenticated;
select public.record_contribution('5bb00000-0000-4000-8000-00000000000d', date '2026-11-29', 30000,
  'cash', '5bf00000-0000-4000-8000-000000000001', null, null, 'withdrawal');
reset role;
select is((select count(*)::int from public.contribution_schedule_allocations), (select n from _alloc_before),
  'a withdrawal creates or removes no allocation');
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000d', '2026-12-15'), 'paid_in_advance:50000',
  'items stay paid after a withdrawal');

-- ===========================================================================
-- Reversal undoes allocations
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
-- reverse_contribution dates the reversal by the real Manila clock: pin "today" to it for this call.
select set_config('app.manila_today_override', ((now() at time zone 'Asia/Manila')::date)::text, true);
insert into _ids values ('e_rev', public.reverse_contribution((select id from _ids where k = 'e_1700'),
  'Fake correction'));
select set_config('app.manila_today_override', '2026-11-29', true);
reset role;
select is((select count(*)::int || ':' || sum(amount_centavos)
             from public.contribution_schedule_allocations
            where contribution_id = (select id from _ids where k = 'e_rev')),
  '4:-170000', 'the reversal adds 4 negating allocation rows (Σ −PHP 1,700)');
select is((select string_agg(status || ':' || amount_allocated_centavos, ',' order by due_date)
             from public.contribution_schedule_item_details
            where member_id = '5bb00000-0000-4000-8000-00000000000e'
              and due_date between '2026-11-30' and '2027-01-15'),
  'unpaid:0,unpaid:0,unpaid:0,unpaid:0', 'items recompute to unpaid after the reversal');
select is((select count(*)::int from public.contribution_schedule_allocations a
            where a.contribution_id = (select id from _ids where k = 'e_1700')), 4,
  'the original allocation rows are kept (append-only)');
set local role authenticated;
select set_config('app.manila_today_override', ((now() at time zone 'Asia/Manila')::date)::text, true);
insert into _ids values ('c_rev', public.reverse_contribution((select id from _ids where k = 'c_nov19'),
  'Fake correction'));
select set_config('app.manila_today_override', '2026-11-29', true);
reset role;
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000c', '2026-11-15'), 'overdue:0',
  'reversing the Nov 19 payment makes the Nov 15 item overdue again (grace has passed)');
set local role authenticated;
insert into _ids values ('c_late', public.record_contribution('5bb00000-0000-4000-8000-00000000000c',
  date '2026-11-29', 50000, 'cash', '5bf00000-0000-4000-8000-000000000001'));
reset role;
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000c', '2026-11-15') || ',' ||
          pg_temp.st('5bb00000-0000-4000-8000-00000000000c', '2026-11-30'),
  'overdue:0,paid_in_advance:50000', 'a replacement payment on Nov 29 cannot clear Nov 15');

-- Immutability (every role)
select throws_like($$update public.contribution_schedule_allocations set amount_centavos = 1$$,
  '%immutable%', 'allocations cannot be updated, even by the owner');
select throws_like($$delete from public.contribution_schedule_allocations$$,
  '%immutable%', 'allocations cannot be deleted, even by the owner');
select throws_like($$truncate public.contribution_schedule_allocations cascade$$,
  '%cannot be truncated%', 'allocations cannot be truncated');
select throws_like($$update public.contribution_schedule_items set amount_due_centavos = 1
    where member_id = '5bb00000-0000-4000-8000-00000000000a'$$,
  '%maintained by the system only%', 'schedule items cannot be edited by hand');
select throws_like($$insert into public.contribution_schedule_items (member_id, due_date,
    amount_due_centavos, grace_until) values ('5bb00000-0000-4000-8000-00000000000a', '2026-11-20', 1,
    '2026-11-25')$$,
  '%maintained by the system only%', 'schedule items cannot be inserted by hand');
select throws_like($$
  with s as (select set_config('app.contribution_schedule', '5bb00000-0000-4000-8000-00000000000a', true))
  delete from public.contribution_schedule_items i using s
   where i.member_id = '5bb00000-0000-4000-8000-00000000000a' and i.due_date = '2026-11-15'$$,
  '%is history%', 'past schedule items are history (cannot be deleted even with the marker)');
select set_config('app.contribution_schedule', '', true);

-- ===========================================================================
-- Status over time: paid in advance → paid once the due date passes
-- ===========================================================================
select set_config('app.manila_today_override', '2026-11-30', true);
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-11-30'), 'paid_in_advance:50000',
  'on its due date the item is still shown as paid in advance');
select set_config('app.manila_today_override', '2026-12-01', true);
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-11-30'), 'paid:50000',
  'after its due date passes it is Paid');
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-11-15'), 'overdue:0',
  'the expired item stays overdue');
select set_config('app.manila_today_override', '2026-11-29', true);

-- Overdue counts
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is((select overdue_count || ':' || overdue_amount_centavos from public.contribution_overdue_counts()
            where member_id = '5bb00000-0000-4000-8000-00000000000a'), '1:50000',
  'admin overdue counts: owner''s example member has 1 overdue item (PHP 500)');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_like($$select * from public.contribution_overdue_counts()$$,
  'only administrators%', 'members cannot read overdue counts of others');

-- ===========================================================================
-- Member isolation (RLS)
-- ===========================================================================
select is((select count(*)::int from public.contribution_schedule_items
            where member_id <> '5bb00000-0000-4000-8000-000000000011'), 0,
  'a member sees no other member''s schedule items');
select ok((select count(*) from public.contribution_schedule_items) > 0,
  'a member sees their own schedule items');
select is((select count(*)::int from public.contribution_schedule_allocations
            where member_id <> '5bb00000-0000-4000-8000-000000000011'), 0,
  'a member sees no other member''s allocations');
select is((select count(*)::int from public.contribution_schedule_allocations), 1,
  'a member sees their own allocation');
select is((select count(*)::int from public.member_contribution_plans), 0,
  'a member sees no other member''s plans');
select is((select count(*)::int from public.contribution_schedule_item_details
            where member_id <> '5bb00000-0000-4000-8000-000000000011'), 0,
  'the details view respects RLS');
select is((select count(*)::int from public.contribution_allocation_summary
            where member_id <> '5bb00000-0000-4000-8000-000000000011'), 0,
  'the allocation summary respects RLS');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b444444-4444-4444-8444-444444444444","role":"authenticated"}';
select is((select count(*)::int from public.contribution_schedule_allocations), 0,
  'member Y sees none of member X''s allocations');
reset role;
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.contribution_schedule_items$$, '42501', null,
  'anon cannot read schedule items');
select throws_ok($$select * from public.preview_contribution_allocation(null, 100, date '2026-11-29')$$,
  '42501', null, 'anon cannot preview');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- Audit
-- ===========================================================================
select ok((select count(*) from public.audit_logs
            where table_name = 'public.contribution_schedule_allocations'
              and actor_id = '5b111111-1111-4111-8111-111111111111') >= 10,
  'allocations are audited with the posting admin as actor');
select ok((select count(*) from public.audit_logs
            where table_name = 'public.contribution_schedule_items') > 0,
  'schedule items are audited');
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.member_contribution_plans'
              and actor_id = '5b111111-1111-4111-8111-111111111111'), 3,
  'plans are audited: 2 approvals + 1 end');

-- ===========================================================================
-- Totals are untouched by allocations (only verified contributions count, D9)
-- ===========================================================================
select is((select total_savings_centavos::bigint from public.member_contribution_totals
            where member_id = '5bb00000-0000-4000-8000-00000000000d'), 70000::bigint,
  'savings = contributions − withdrawals (PHP 1,000 − PHP 300), independent of schedules');
select is((select total_contributions_centavos::bigint from public.member_contribution_totals
            where member_id = '5bb00000-0000-4000-8000-00000000000a'), 150000::bigint,
  'total contributions include the money applied to future items (PHP 1,500)');
select is(public.member_eligible_balance_centavos('5bb00000-0000-4000-8000-00000000000e'), 0::numeric,
  'the reversed contribution leaves the eligible base at zero (schedules have no say)');

-- adjust_contribution = reversal + replacement through the shared posting path: both rules apply.
set local role authenticated;
set local request.jwt.claims = '{"sub":"5b111111-1111-4111-8111-111111111111","role":"authenticated"}';
select set_config('app.manila_today_override', ((now() at time zone 'Asia/Manila')::date)::text, true);
insert into _ids values ('a_adj', public.adjust_contribution((select id from _ids where k = 'a_nov22'),
  60000, '5bf00000-0000-4000-8000-000000000001', date '2026-11-22', 'Fake amount correction'));
select set_config('app.manila_today_override', '2026-11-29', true);
reset role;
select is((select string_agg(to_char(i.due_date, 'MM-DD') || '=' || a.amount_centavos, ','
                             order by i.due_date)
             from public.contribution_schedule_allocations a
             join public.contribution_schedule_items i on i.id = a.schedule_item_id
            where a.contribution_id = (select id from _ids where k = 'a_adj')),
  '11-30=50000,01-15=10000',
  'adjustment: the original''s Nov 30 allocation is reversed and the PHP 600 replacement (Nov 22) '
  'takes Nov 30 again, then PHP 100 on the next open item');
select is(pg_temp.st('5bb00000-0000-4000-8000-00000000000a', '2026-11-15'), 'overdue:0',
  'the adjustment cannot back-allocate to the expired Nov 15 item');

select * from finish();
rollback;
