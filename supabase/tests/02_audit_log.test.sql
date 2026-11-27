-- S05 · Audit log — structure, append-only guarantees, RLS, generic trigger, members no-delete.
-- Users are simulated with `set local role` + `set local request.jwt.claims`.
begin;

select plan(69);

-- ===========================================================================
-- Structure
-- ===========================================================================
select has_table('public', 'audit_logs', 'audit_logs table exists');
select columns_are('public', 'audit_logs', array[
  'id', 'occurred_at', 'actor_id', 'actor_role', 'action', 'table_name', 'record_id',
  'old_data', 'new_data', 'changed_fields'
], 'audit_logs has exactly the expected columns');
select col_is_pk('public', 'audit_logs', 'id', 'audit_logs.id is the primary key');
select col_type_is('public', 'audit_logs', 'id', 'bigint', 'audit_logs.id is bigint');
select is(
  (select attidentity::text from pg_attribute
    where attrelid = 'public.audit_logs'::regclass and attname = 'id'),
  'a',
  'audit_logs.id is GENERATED ALWAYS AS IDENTITY'
);
select col_not_null('public', 'audit_logs', 'occurred_at', 'occurred_at is not null');
select col_type_is('public', 'audit_logs', 'actor_id', 'uuid', 'actor_id is uuid');
select col_type_is('public', 'audit_logs', 'old_data', 'jsonb', 'old_data is jsonb');
select col_type_is('public', 'audit_logs', 'new_data', 'jsonb', 'new_data is jsonb');
select col_type_is('public', 'audit_logs', 'changed_fields', 'text[]', 'changed_fields is text[]');
select col_not_null('public', 'audit_logs', 'table_name', 'table_name is not null');
select throws_ok(
  $$insert into public.audit_logs (action, table_name) values ('SELECT', 'x')$$,
  '23514', null,
  'action is restricted to INSERT/UPDATE/DELETE'
);
select has_index('public', 'audit_logs', 'audit_logs_table_record_idx',
  array['table_name', 'record_id'], 'index on (table_name, record_id)');
select has_index('public', 'audit_logs', 'audit_logs_occurred_at_idx',
  array['occurred_at'], 'index on occurred_at');

-- ===========================================================================
-- Privileges / RLS / append-only guards
-- ===========================================================================
select ok((select relrowsecurity from pg_class where oid = 'public.audit_logs'::regclass),
  'RLS enabled on audit_logs');
select ok(not has_table_privilege('anon', 'public.audit_logs', 'select,insert,update,delete,truncate'),
  'anon has no privileges on audit_logs');
select ok(not has_table_privilege('authenticated', 'public.audit_logs', 'insert,update,delete,truncate'),
  'authenticated has no INSERT/UPDATE/DELETE/TRUNCATE on audit_logs');
select ok(not has_table_privilege('service_role', 'public.audit_logs', 'insert,update,delete,truncate'),
  'service_role has no INSERT/UPDATE/DELETE/TRUNCATE on audit_logs');
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public' and tablename = 'audit_logs' and cmd <> 'SELECT'),
  0,
  'audit_logs has no write policies'
);
select has_trigger('public', 'audit_logs', 'audit_logs_no_update_delete',
  'BEFORE UPDATE/DELETE guard trigger exists');
select has_trigger('public', 'audit_logs', 'audit_logs_no_truncate',
  'BEFORE TRUNCATE guard trigger exists');

select ok(
  (select p.prosecdef and p.proconfig @> array['search_path=""']
     from pg_proc p where p.oid = 'audit.log_change()'::regprocedure),
  'audit.log_change() is SECURITY DEFINER with search_path = '''''
);
select ok(not has_function_privilege('authenticated', 'audit.log_change()', 'execute'),
  'authenticated cannot execute audit.log_change()');
select ok(not has_function_privilege('authenticated', 'audit.attach(regclass)', 'execute'),
  'authenticated cannot execute audit.attach()');
select ok(not has_function_privilege('service_role', 'audit.attach(regclass)', 'execute'),
  'service_role cannot execute audit.attach()');
select ok(not has_schema_privilege('authenticated', 'audit', 'usage'),
  'authenticated has no USAGE on schema audit');

select has_trigger('public', 'members', 'audit_log_change', 'audit trigger attached to members');
select has_trigger('public', 'profiles', 'audit_log_change', 'audit trigger attached to profiles');

-- members: no hard-delete path for API roles
select ok(not has_table_privilege('authenticated', 'public.members', 'delete'),
  'authenticated has no DELETE privilege on members');
select ok(not has_table_privilege('service_role', 'public.members', 'delete'),
  'service_role has no DELETE privilege on members');
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public' and tablename = 'members' and cmd in ('DELETE', 'ALL')),
  0,
  'members has no DELETE or FOR ALL policy'
);

-- ===========================================================================
-- Fixtures (as postgres, no JWT): admin + member users
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'audit-admin@example.test'),
  ('22222222-2222-4222-8222-22222222222a', 'audit-member@example.test'),
  ('44444444-4444-4444-8444-444444444444', 'audit-spare@example.test');
update public.profiles set role = 'admin' where id = '11111111-1111-4111-8111-111111111111';

select results_eq(
  $$select actor_id, action from public.audit_logs
     where table_name = 'public.profiles'
       and record_id = '44444444-4444-4444-8444-444444444444'$$,
  $$values (null::uuid, 'INSERT'::text)$$,
  'auto-created profile is audited with a null actor when no JWT is present'
);

-- ===========================================================================
-- Admin: members insert / update / no-op / deactivate / delete-blocked
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims =
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';

insert into public.members (full_name, contact_number) values ('Audit Fake Person', 'audit-probe-1');

select results_eq(
  $$select actor_id, actor_role, action, old_data is null, new_data ->> 'full_name',
           changed_fields is null
      from public.audit_logs
     where table_name = 'public.members' and record_id = (select id::text from public.members where contact_number = 'audit-probe-1')$$,
  $$values ('11111111-1111-4111-8111-111111111111'::uuid, 'admin'::text, 'INSERT'::text, true,
            'Audit Fake Person'::text, true)$$,
  'members INSERT audited with admin actor id/role and new_data'
);

update public.members set full_name = 'Audit Fake Renamed'
  where contact_number = 'audit-probe-1';

select results_eq(
  $$select actor_id, action, old_data ->> 'full_name', new_data ->> 'full_name', changed_fields
      from public.audit_logs
     where table_name = 'public.members' and record_id = (select id::text from public.members where contact_number = 'audit-probe-1')
       and action = 'UPDATE'$$,
  $$values ('11111111-1111-4111-8111-111111111111'::uuid, 'UPDATE'::text,
            'Audit Fake Person'::text, 'Audit Fake Renamed'::text, array['full_name']::text[])$$,
  'members UPDATE audited with old/new data and changed_fields = {full_name}'
);

update public.members set full_name = full_name
  where contact_number = 'audit-probe-1';
select is(
  (select count(*)::int from public.audit_logs
    where table_name = 'public.members' and record_id = (select id::text from public.members where contact_number = 'audit-probe-1')),
  2,
  'no-op UPDATE (only updated_at bumped) writes no audit row'
);

select throws_ok(
  $$delete from public.members where contact_number = 'audit-probe-1'$$,
  '42501', null,
  'admin cannot hard-DELETE a member'
);

select isnt_empty(
  $$update public.members set status = 'inactive'
     where contact_number = 'audit-probe-1' returning 1$$,
  'admin can deactivate a member with status = inactive'
);
select results_eq(
  $$select actor_id, old_data ->> 'status', new_data ->> 'status', changed_fields
      from public.audit_logs
     where table_name = 'public.members' and record_id = (select id::text from public.members where contact_number = 'audit-probe-1')
     order by id desc limit 1$$,
  $$values ('11111111-1111-4111-8111-111111111111'::uuid, 'active'::text, 'inactive'::text,
            array['status']::text[])$$,
  'deactivation is audited with changed_fields = {status}'
);
select is(
  (select count(*)::int from public.audit_logs
    where table_name = 'public.members' and record_id = (select id::text from public.members where contact_number = 'audit-probe-1')
      and action = 'DELETE'),
  0,
  'the blocked DELETE left no audit row'
);

-- ===========================================================================
-- Admin: profiles delete / insert / update
-- ===========================================================================
select isnt_empty(
  $$delete from public.profiles where id = '44444444-4444-4444-8444-444444444444' returning 1$$,
  'admin can delete a profile'
);
select results_eq(
  $$select actor_id, actor_role, old_data ->> 'role', new_data is null
      from public.audit_logs
     where table_name = 'public.profiles' and record_id = '44444444-4444-4444-8444-444444444444'
       and action = 'DELETE'$$,
  $$values ('11111111-1111-4111-8111-111111111111'::uuid, 'admin'::text, 'member'::text, true)$$,
  'profiles DELETE audited with admin actor and old_data'
);

insert into public.profiles (id, role) values ('44444444-4444-4444-8444-444444444444', 'member');
select results_eq(
  $$select actor_id, new_data ->> 'role'
      from public.audit_logs
     where table_name = 'public.profiles' and record_id = '44444444-4444-4444-8444-444444444444'
       and action = 'INSERT' and actor_id is not null$$,
  $$values ('11111111-1111-4111-8111-111111111111'::uuid, 'member'::text)$$,
  'profiles INSERT audited with admin actor'
);

update public.profiles set must_change_password = true, member_id = (select id from public.members where contact_number = 'audit-probe-1')
  where id = '44444444-4444-4444-8444-444444444444';
select results_eq(
  $$select actor_id, changed_fields, new_data ->> 'member_id'
      from public.audit_logs
     where table_name = 'public.profiles' and record_id = '44444444-4444-4444-8444-444444444444'
       and action = 'UPDATE'$$,
  $$values ('11111111-1111-4111-8111-111111111111'::uuid,
            array['member_id', 'must_change_password']::text[],
            (select id::text from public.members where contact_number = 'audit-probe-1'))$$,
  'profiles UPDATE audited with both changed fields'
);

-- ===========================================================================
-- Admin: can read, cannot write audit_logs
-- ===========================================================================
select isnt_empty($$select 1 from public.audit_logs$$, 'admin can read audit_logs');
select throws_ok(
  $$insert into public.audit_logs (action, table_name) values ('INSERT', 'public.members')$$,
  '42501', null, 'admin cannot INSERT into audit_logs');
select throws_ok($$update public.audit_logs set actor_role = 'x'$$,
  '42501', null, 'admin cannot UPDATE audit_logs');
select throws_ok($$delete from public.audit_logs$$,
  '42501', null, 'admin cannot DELETE audit_logs');
select throws_ok($$truncate public.audit_logs$$,
  '42501', null, 'admin cannot TRUNCATE audit_logs');

-- ===========================================================================
-- Member: cannot read or write audit_logs; failed writes are not audited
-- ===========================================================================
set local request.jwt.claims =
  '{"sub":"22222222-2222-4222-8222-22222222222a","role":"authenticated"}';
select is_empty($$select 1 from public.audit_logs$$, 'member reads no audit_logs rows');
select throws_ok(
  $$insert into public.audit_logs (action, table_name) values ('INSERT', 'public.members')$$,
  '42501', null, 'member cannot INSERT into audit_logs');
select throws_ok($$delete from public.audit_logs$$,
  '42501', null, 'member cannot DELETE audit_logs');
select is_empty(
  $$update public.members set full_name = 'Hacked'
     where contact_number = 'audit-probe-1' returning 1$$,
  'member cannot update a members row'
);

-- ===========================================================================
-- Anon / service_role
-- ===========================================================================
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select * from public.audit_logs$$, '42501', null, 'anon cannot read audit_logs');
select throws_ok(
  $$insert into public.audit_logs (action, table_name) values ('INSERT', 'public.members')$$,
  '42501', null, 'anon cannot INSERT into audit_logs');

set local role service_role;
set local request.jwt.claims = '{"role":"service_role"}';
select throws_ok(
  $$insert into public.audit_logs (action, table_name) values ('INSERT', 'public.members')$$,
  '42501', null, 'service_role cannot INSERT into audit_logs');
select throws_ok($$update public.audit_logs set actor_role = 'x'$$,
  '42501', null, 'service_role cannot UPDATE audit_logs');
select throws_ok($$delete from public.audit_logs$$,
  '42501', null, 'service_role cannot DELETE audit_logs');
select throws_ok($$truncate public.audit_logs$$,
  '42501', null, 'service_role cannot TRUNCATE audit_logs');
select throws_ok(
  $$delete from public.members where contact_number = 'audit-probe-1'$$,
  '42501', null, 'service_role cannot hard-DELETE a member');

-- ===========================================================================
-- Table owner: guard triggers still block mutation (belt and braces)
-- ===========================================================================
reset role;
select ok(pg_has_role(current_user, (select relowner from pg_class
  where oid = 'public.audit_logs'::regclass), 'usage'),
  'running the next checks as (a member of) the audit_logs owner');
select throws_ok($$update public.audit_logs set actor_role = 'x'$$,
  '42501', null, 'owner cannot UPDATE audit_logs (trigger)');
select throws_ok($$delete from public.audit_logs$$,
  '42501', null, 'owner cannot DELETE audit_logs (trigger)');
select throws_ok($$truncate public.audit_logs$$,
  '42501', null, 'owner cannot TRUNCATE audit_logs (trigger)');

-- Owner-level maintenance DELETE of a member is still audited, with the JWT actor if present.
set local request.jwt.claims =
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into public.members (id, full_name) values
  ('33333333-3333-4333-8333-33333333333c', 'Audit Fake Deletable');
delete from public.members where id = '33333333-3333-4333-8333-33333333333c';
select results_eq(
  $$select actor_id, old_data ->> 'full_name', new_data is null
      from public.audit_logs
     where table_name = 'public.members' and record_id = '33333333-3333-4333-8333-33333333333c'
       and action = 'DELETE'$$,
  $$values ('11111111-1111-4111-8111-111111111111'::uuid, 'Audit Fake Deletable'::text, true)$$,
  'members DELETE (owner path) audited with actor and old_data'
);

-- ===========================================================================
-- audit.attach(): composite keys, missing PK, self-audit refusal
-- ===========================================================================
create table public.audit_probe (a int, b text, x int, primary key (a, b));
select lives_ok($$select audit.attach('public.audit_probe')$$, 'audit.attach() on a new table');
select lives_ok($$select audit.attach('public.audit_probe')$$, 'audit.attach() is idempotent');
insert into public.audit_probe values (1, 'k', 10);
update public.audit_probe set x = 11;
select results_eq(
  $$select action, record_id, changed_fields from public.audit_logs
     where table_name = 'public.audit_probe' order by id$$,
  $$values ('INSERT'::text, '1,k'::text, null::text[]),
           ('UPDATE'::text, '1,k'::text, array['x']::text[])$$,
  'attached table is audited once per change with composite record_id'
);
create table public.audit_probe_nopk (x int);
select throws_ok($$select audit.attach('public.audit_probe_nopk')$$,
  'P0001', null, 'audit.attach() rejects a table without a primary key');
select throws_ok($$select audit.attach('public.audit_logs')$$,
  'P0001', null, 'audit.attach() refuses to audit audit_logs itself');

select * from finish();

rollback;
