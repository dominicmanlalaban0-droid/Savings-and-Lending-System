-- S08 · public.system_settings: single row, RLS, privileges, checks, audit, member codes.
-- Users are simulated with `set local role` + `set local request.jwt.claims`.
begin;

select plan(60);

-- ===========================================================================
-- Structure, seeded defaults (D1–D7), privileges
-- ===========================================================================
select has_table('public', 'system_settings', 'system_settings exists');
select col_is_pk('public', 'system_settings', 'id', 'id is the primary key');
select col_type_is('public', 'system_settings', 'id', 'boolean', 'id is boolean');
select col_type_is('public', 'system_settings', 'default_interest_rate_monthly', 'numeric(7,4)',
  'interest rate is numeric(7,4) (no floats)');
select col_type_is('public', 'system_settings', 'penalty_rate_monthly', 'numeric(7,4)',
  'penalty rate is numeric(7,4)');
select col_type_is('public', 'system_settings', 'reserve_percent', 'numeric(5,2)',
  'reserve percent is numeric(5,2)');
select ok((select relrowsecurity from pg_class where oid = 'public.system_settings'::regclass),
  'RLS is enabled on system_settings');
select has_trigger('public', 'system_settings', 'audit_log_change', 'audit trigger attached');

select is((select count(*)::int from public.system_settings), 1, 'exactly one settings row');
select results_eq(
  $$select currency, locale, member_code_prefix, member_code_digits,
           default_interest_rate_monthly, default_interest_method, allocation_order,
           grace_period_days, penalty_enabled, penalty_rate_monthly, reserve_percent, updated_by
      from public.system_settings$$,
  $$values ('PHP'::text, 'en-PH'::text, 'M-'::text, 6, 5::numeric, 'daily_outstanding'::text,
            '{penalty,interest,principal}'::text[], 5, false, 0::numeric, 0::numeric, null::uuid)$$,
  'seeded row carries the D1–D4 defaults (S19: daily_outstanding, legacy rate = member rate)'
);

select ok(not has_table_privilege('anon', 'public.system_settings', 'select'),
  'anon has no SELECT');
select ok(has_table_privilege('authenticated', 'public.system_settings', 'select'),
  'authenticated has SELECT');
select ok(not has_table_privilege('authenticated', 'public.system_settings', 'insert'),
  'authenticated has no INSERT');
select ok(not has_table_privilege('authenticated', 'public.system_settings', 'delete'),
  'authenticated has no DELETE');
select ok(not has_table_privilege('authenticated', 'public.system_settings', 'truncate'),
  'authenticated has no TRUNCATE');
select ok(not has_column_privilege('authenticated', 'public.system_settings', 'updated_by', 'update'),
  'updated_by is not client-updatable');
select ok(not has_column_privilege('authenticated', 'public.system_settings', 'currency', 'update'),
  'currency is not client-updatable (D1: PHP centavos)');
select ok(not has_table_privilege('service_role', 'public.system_settings',
  'select,insert,update,delete,truncate'), 'service_role has no privileges');
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public' and tablename = 'system_settings' and cmd in ('INSERT', 'DELETE', 'ALL')),
  0, 'no INSERT/DELETE/ALL policy on system_settings');

-- ===========================================================================
-- Single row enforced; DELETE / TRUNCATE impossible even for the owner
-- ===========================================================================
select throws_ok($$insert into public.system_settings (id, org_name) values (true, 'Second')$$,
  '23505', null, 'a second row with id = true fails');
select throws_ok($$insert into public.system_settings (id, org_name) values (false, 'Second')$$,
  '23514', null, 'a row with id = false fails');
select throws_ok($$delete from public.system_settings$$,
  '42501', 'system_settings row cannot be deleted', 'owner DELETE is refused');
select throws_ok($$truncate public.system_settings$$,
  '42501', 'system_settings row cannot be deleted', 'owner TRUNCATE is refused');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('81111111-1111-4111-8111-111111111111', 'settings-admin@example.test'),
  ('82222222-2222-4222-8222-222222222222', 'settings-member@example.test');
update public.profiles set role = 'admin' where id = '81111111-1111-4111-8111-111111111111';

create temp table before_codes as select id, member_code from public.members;
grant select on before_codes to authenticated;

-- ===========================================================================
-- anon cannot read
-- ===========================================================================
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select * from public.system_settings$$, '42501', null, 'anon cannot read');
reset role;

-- ===========================================================================
-- Member can read, cannot update, insert, delete or allocate member codes
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"82222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is((select currency from public.system_settings), 'PHP', 'member can read settings');
update public.system_settings set reserve_percent = 50;
select is((select reserve_percent from public.system_settings), 0::numeric,
  'member UPDATE changes nothing (RLS)');
select throws_ok($$insert into public.system_settings (id, org_name) values (true, 'Mine')$$,
  '42501', null, 'member INSERT denied');
select throws_ok($$delete from public.system_settings$$, '42501', null, 'member DELETE denied');
select throws_ok($$update public.system_settings set updated_by = auth.uid()$$,
  '42501', null, 'member cannot write updated_by');
select throws_ok($$select public.next_member_code()$$,
  '42501', 'only admins can allocate member codes', 'member cannot burn member codes via rpc');
reset role;
set local request.jwt.claims = '';
select is((select count(*)::int from public.audit_logs
             where table_name = 'public.system_settings' and actor_id is not null),
  0, 'no audit row from the member attempts');

-- ===========================================================================
-- Admin: update works, is stamped and audited; invalid values rejected
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"81111111-1111-4111-8111-111111111111","role":"authenticated"}';

select lives_ok(
  $$update public.system_settings
       set reserve_percent = 10.50, member_interest_rate_monthly = 2.5,
           allocation_order = '{interest,penalty,principal}'$$,
  'admin can update settings');
select results_eq(
  $$select reserve_percent, default_interest_rate_monthly, default_interest_method,
           allocation_order, updated_by
      from public.system_settings$$,
  $$values (10.50::numeric, 2.5::numeric, 'daily_outstanding'::text,
            '{interest,penalty,principal}'::text[], '81111111-1111-4111-8111-111111111111'::uuid)$$,
  'admin update persisted; updated_by set by trigger');
select throws_ok($$update public.system_settings set updated_by = gen_random_uuid()$$,
  '42501', null, 'admin cannot forge updated_by');
select throws_ok($$update public.system_settings set currency = 'USD'$$,
  '42501', null, 'admin cannot change currency');
select throws_ok($$update public.system_settings set id = false$$,
  '42501', null, 'admin cannot change id');
select throws_ok($$delete from public.system_settings$$, '42501', null, 'admin DELETE denied');
select throws_ok($$insert into public.system_settings (id, org_name) values (true, 'Second')$$,
  '42501', null, 'admin INSERT denied');

select throws_ok($$update public.system_settings set allocation_order = '{interest,interest,principal}'$$,
  '23514', null, 'allocation order with a duplicate is rejected');
select throws_ok($$update public.system_settings set allocation_order = '{penalty,interest}'$$,
  '23514', null, 'allocation order missing a bucket is rejected');
select throws_ok($$update public.system_settings set allocation_order = '{penalty,interest,principal,fee}'$$,
  '23514', null, 'allocation order with an extra bucket is rejected');
select throws_ok($$update public.system_settings set allocation_order = '{{penalty,interest,principal}}'$$,
  '23514', null, 'two-dimensional allocation order is rejected');
select throws_ok($$update public.system_settings set member_interest_rate_monthly = -0.0001$$,
  '23514', null, 'negative interest rate is rejected');
select throws_ok($$update public.system_settings set member_interest_rate_monthly = 100$$,
  '23514', null, 'interest rate of 100% per month is rejected');
select throws_ok($$update public.system_settings set penalty_enabled = true, penalty_rate_monthly = -1$$,
  '23514', null, 'negative penalty rate is rejected');
select throws_ok($$update public.system_settings set penalty_rate_monthly = 1$$,
  '23514', null, 'penalty rate without penalty_enabled is rejected');
select throws_ok($$update public.system_settings set reserve_percent = 100.01$$,
  '23514', null, 'reserve > 100 is rejected');
select throws_ok($$update public.system_settings set reserve_percent = -1$$,
  '23514', null, 'negative reserve is rejected');
select throws_ok($$update public.system_settings set grace_period_days = -1$$,
  '23514', null, 'negative grace period is rejected');
select throws_ok($$update public.system_settings set member_code_digits = 3$$,
  '23514', null, 'member code digits < 4 rejected');
select throws_ok($$update public.system_settings set member_code_prefix = 'M1-'$$,
  '23514', null, 'prefix with digits rejected');
select throws_ok($$update public.system_settings set default_interest_method = 'compound'$$,
  '42501', null, 'interest method is not client-updatable (S19: daily_outstanding only)');

-- Prefix change affects only new members.
update public.system_settings set member_code_prefix = 'SL', member_code_digits = 8;
insert into public.members (full_name) values ('Fake Settings Person');
reset role;
set local request.jwt.claims = '';

select matches((select member_code from public.members where full_name = 'Fake Settings Person'),
  '^SL[0-9]{8}$', 'new member uses the new prefix and digit count');
select is(
  (select count(*)::int from before_codes b join public.members m using (id)
    where m.member_code is distinct from b.member_code),
  0, 'existing member codes are unchanged');
select is(
  (select count(*)::int from public.members where member_code !~ '^[A-Z]{1,6}-?[0-9]{4,10}$'),
  0, 'every member code satisfies the format check');
select throws_ok($$insert into public.members (member_code, full_name) values ('sl-0001', 'Bad')$$,
  '23514', null, 'format check still rejects malformed codes');

-- Narrowing digits below the next number fails loudly instead of truncating.
update public.system_settings set member_code_digits = 4;
select setval('public.member_code_seq', 99999);
select throws_ok($$insert into public.members (full_name) values ('Too Wide')$$,
  'P0001', null, 'a number wider than member_code_digits is refused, not truncated');

-- Audit trail of the admin update.
select results_eq(
  $$select actor_id, action, record_id from public.audit_logs
     where table_name = 'public.system_settings' and actor_id is not null order by id limit 1$$,
  $$values ('81111111-1111-4111-8111-111111111111'::uuid, 'UPDATE'::text, 'true'::text)$$,
  'admin update is audited with the admin as actor');
select ok(
  (select changed_fields @> array['reserve_percent', 'member_interest_rate_monthly',
                                  'default_interest_rate_monthly', 'updated_by']
     from public.audit_logs where table_name = 'public.system_settings' and actor_id is not null
    order by id limit 1),
  'audit row lists the changed fields');
select is(
  (select (old_data ->> 'reserve_percent')::numeric from public.audit_logs
    where table_name = 'public.system_settings' and actor_id is not null order by id limit 1),
  0::numeric, 'audit row keeps the old value');

select * from finish();
rollback;
