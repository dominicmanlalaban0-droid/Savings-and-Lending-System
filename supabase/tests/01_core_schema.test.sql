-- S04 · Core schema: profiles, roles, members — structure, member codes, triggers, RLS.
-- Users are simulated with `set local role` + `set local request.jwt.claims`.
begin;

select plan(67);

-- ===========================================================================
-- Structure
-- ===========================================================================
select has_type('public', 'app_role', 'enum app_role exists');
select enum_has_labels('public', 'app_role', array['admin', 'member'], 'app_role labels');
select has_type('public', 'member_status', 'enum member_status exists');
select enum_has_labels('public', 'member_status', array['active', 'inactive', 'suspended'],
  'member_status labels');

select has_table('public', 'members', 'members table exists');
select columns_are('public', 'members', array[
  'id', 'member_code', 'full_name', 'contact_number', 'email', 'date_joined', 'status',
  'created_at', 'updated_at'
], 'members has exactly the spec M2 columns');
select col_is_pk('public', 'members', 'id', 'members.id is the primary key');
select col_not_null('public', 'members', 'member_code', 'members.member_code is not null');
select col_is_unique('public', 'members', 'member_code', 'members.member_code is unique');
select col_not_null('public', 'members', 'full_name', 'members.full_name is not null');
select col_type_is('public', 'members', 'status', 'member_status', 'members.status type');
select col_default_is('public', 'members', 'status', 'active'::public.member_status,
  'members.status defaults to active');
select col_not_null('public', 'members', 'date_joined', 'members.date_joined is not null');

select has_table('public', 'profiles', 'profiles table exists');
select columns_are('public', 'profiles', array[
  'id', 'role', 'must_change_password', 'member_id', 'created_at', 'updated_at',
  'linked_member_id'  -- S21 (D18)
], 'profiles has the expected columns');
select col_is_pk('public', 'profiles', 'id', 'profiles.id is the primary key');
select fk_ok('public', 'profiles', 'id', 'auth', 'users', 'id', 'profiles.id -> auth.users.id');
select fk_ok('public', 'profiles', 'member_id', 'public', 'members', 'id',
  'profiles.member_id -> members.id');
select col_is_unique('public', 'profiles', 'member_id', 'profiles.member_id is unique');
select col_type_is('public', 'profiles', 'role', 'app_role', 'profiles.role type');
select col_default_is('public', 'profiles', 'role', 'member'::public.app_role,
  'profiles.role defaults to member');
select col_not_null('public', 'profiles', 'must_change_password',
  'profiles.must_change_password is not null');

select is(
  (select count(*)::int from information_schema.columns
    where table_schema = 'public' and column_name ilike '%address%'),
  0,
  'no column in the public schema is an address column (spec M2)'
);

select ok((select relrowsecurity from pg_class where oid = 'public.members'::regclass),
  'RLS enabled on members');
select ok((select relrowsecurity from pg_class where oid = 'public.profiles'::regclass),
  'RLS enabled on profiles');

select ok(not has_table_privilege('anon', 'public.members', 'select,insert,update,delete,truncate'),
  'anon has no privileges on members');
select ok(not has_table_privilege('anon', 'public.profiles', 'select,insert,update,delete,truncate'),
  'anon has no privileges on profiles');
select ok(not has_table_privilege('authenticated', 'public.members', 'truncate'),
  'authenticated cannot TRUNCATE members (TRUNCATE bypasses RLS)');
select ok(not has_table_privilege('authenticated', 'public.profiles', 'truncate'),
  'authenticated cannot TRUNCATE profiles');

select ok(
  (select p.prosecdef and p.provolatile = 's'
          and p.proconfig @> array['search_path=""']
     from pg_proc p where p.oid = 'public.is_admin()'::regprocedure),
  'is_admin() is SECURITY DEFINER, STABLE, search_path = '''''
);

-- ===========================================================================
-- Fixtures (as postgres): admin A, member users A and B, members A and B
-- ===========================================================================
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'test-admin@example.test'),
  ('22222222-2222-4222-8222-22222222222a', 'test-member-a@example.test'),
  ('22222222-2222-4222-8222-22222222222b', 'test-member-b@example.test');

select results_eq(
  $$select role::text from public.profiles
     where id in ('11111111-1111-4111-8111-111111111111',
                  '22222222-2222-4222-8222-22222222222a',
                  '22222222-2222-4222-8222-22222222222b')$$,
  $$values ('member'), ('member'), ('member')$$,
  'a new auth user automatically gets a profiles row with role member'
);

insert into public.members (id, full_name) values
  ('33333333-3333-4333-8333-33333333333a', 'Fake Person A'),
  ('33333333-3333-4333-8333-33333333333b', 'Fake Person B');

update public.profiles set role = 'admin' where id = '11111111-1111-4111-8111-111111111111';
update public.profiles set member_id = '33333333-3333-4333-8333-33333333333a'
  where id = '22222222-2222-4222-8222-22222222222a';
update public.profiles set member_id = '33333333-3333-4333-8333-33333333333b'
  where id = '22222222-2222-4222-8222-22222222222b';

-- ===========================================================================
-- Member code
-- ===========================================================================
select matches(
  (select member_code from public.members where id = '33333333-3333-4333-8333-33333333333a'),
  '^M-[0-9]{6}$',
  'member code has format M-000123'
);
select isnt(
  (select member_code from public.members where id = '33333333-3333-4333-8333-33333333333a'),
  (select member_code from public.members where id = '33333333-3333-4333-8333-33333333333b'),
  'member codes are distinct'
);
select cmp_ok(
  substr((select member_code from public.members
           where id = '33333333-3333-4333-8333-33333333333b'), 3)::int,
  '>',
  substr((select member_code from public.members
           where id = '33333333-3333-4333-8333-33333333333a'), 3)::int,
  'member codes come from an increasing sequence'
);
select throws_ok(
  format($$insert into public.members (member_code, full_name) values (%L, 'Dup')$$,
    (select member_code from public.members where id = '33333333-3333-4333-8333-33333333333a')),
  '23505', null,
  'member code uniqueness enforced'
);
select throws_ok(
  $$insert into public.members (member_code, full_name) values ('X-1', 'Bad Format')$$,
  '23514', null,
  'member code format is enforced by a check constraint'
);
select throws_ok(
  $$update public.members set member_code = 'M-999998'
     where id = '33333333-3333-4333-8333-33333333333a'$$,
  '42501', null,
  'member code is immutable on update (even for the table owner)'
);

-- updated_at triggers (now() is fixed inside a transaction, so set an old value and expect now())
update public.members set updated_at = '2000-01-01', contact_number = 'touched'
  where id = '33333333-3333-4333-8333-33333333333b';
select is(
  (select updated_at from public.members where id = '33333333-3333-4333-8333-33333333333b'),
  now(),
  'members.updated_at maintained by trigger'
);
update public.profiles set updated_at = '2000-01-01', must_change_password = true
  where id = '22222222-2222-4222-8222-22222222222b';
select is(
  (select updated_at from public.profiles where id = '22222222-2222-4222-8222-22222222222b'),
  now(),
  'profiles.updated_at maintained by trigger'
);

-- ===========================================================================
-- Member A
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims =
  '{"sub":"22222222-2222-4222-8222-22222222222a","role":"authenticated"}';

select is(public.is_admin(), false, 'is_admin() is false for a member');
select is(public.current_member_id(), '33333333-3333-4333-8333-33333333333a'::uuid,
  'current_member_id() returns the caller''s linked member');
select results_eq(
  $$select id from public.members$$,
  $$values ('33333333-3333-4333-8333-33333333333a'::uuid)$$,
  'member A sees only their own members row'
);
select is_empty(
  $$select 1 from public.members where id = '33333333-3333-4333-8333-33333333333b'$$,
  'member A cannot read member B''s members row'
);
select results_eq(
  $$select id from public.profiles$$,
  $$values ('22222222-2222-4222-8222-22222222222a'::uuid)$$,
  'member A sees only their own profiles row'
);
select is_empty(
  $$select 1 from public.profiles where id = '22222222-2222-4222-8222-22222222222b'$$,
  'member A cannot read member B''s profiles row'
);
select is_empty(
  $$update public.profiles set role = 'admin'
     where id = '22222222-2222-4222-8222-22222222222a' returning 1$$,
  'member A cannot update their own role (no row affected)'
);
select is_empty(
  $$update public.members set full_name = 'Hacked'
     where id = '33333333-3333-4333-8333-33333333333a' returning 1$$,
  'member A cannot update their own members row'
);
select throws_ok(
  $$delete from public.members where id = '33333333-3333-4333-8333-33333333333a'$$,
  '42501', null,
  'member A cannot delete their members row (no DELETE privilege since S05)'
);
select is_empty(
  $$delete from public.profiles where id = '22222222-2222-4222-8222-22222222222a' returning 1$$,
  'member A cannot delete their profile'
);
select throws_ok(
  $$insert into public.members (full_name) values ('Self Registered')$$,
  '42501', null,
  'member A cannot insert members'
);
select throws_ok(
  $$insert into public.profiles (id, role)
     values ('22222222-2222-4222-8222-22222222222b', 'admin')$$,
  '42501', null,
  'member A cannot insert profiles'
);
select throws_ok(
  $$truncate public.members$$,
  '42501', null,
  'member A cannot truncate members'
);

reset role;
select is(
  (select role::text from public.profiles where id = '22222222-2222-4222-8222-22222222222a'),
  'member',
  'member A''s role is still member after the update attempt'
);
select is(
  (select full_name from public.members where id = '33333333-3333-4333-8333-33333333333a'),
  'Fake Person A',
  'member A''s members row is unchanged'
);

-- ===========================================================================
-- Member B (symmetry)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims =
  '{"sub":"22222222-2222-4222-8222-22222222222b","role":"authenticated"}';
select is_empty(
  $$select 1 from public.members where id = '33333333-3333-4333-8333-33333333333a'$$,
  'member B cannot read member A''s members row'
);
select is_empty(
  $$select 1 from public.profiles where id = '22222222-2222-4222-8222-22222222222a'$$,
  'member B cannot read member A''s profiles row'
);

-- ===========================================================================
-- Anon
-- ===========================================================================
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select * from public.members$$, '42501', null, 'anon cannot read members');
select throws_ok($$select * from public.profiles$$, '42501', null, 'anon cannot read profiles');

-- ===========================================================================
-- Admin
-- ===========================================================================
reset role;
create temp table expected_counts on commit drop as
  select (select count(*) from public.members) as members,
         (select count(*) from public.profiles) as profiles;
grant select on expected_counts to authenticated;

set local role authenticated;
set local request.jwt.claims =
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';

select is(public.is_admin(), true, 'is_admin() is true for an admin');
select is((select count(*) from public.members), (select members from expected_counts),
  'admin reads all members');
select is((select count(*) from public.profiles), (select profiles from expected_counts),
  'admin reads all profiles');
select throws_ok(
  $$insert into public.members (member_code, full_name) values ('M-999997', 'Chosen Code')$$,
  '42501', null,
  'member code is not client-settable on insert, even for an admin'
);
select throws_ok(
  $$update public.members set member_code = 'M-999996'
     where id = '33333333-3333-4333-8333-33333333333a'$$,
  '42501', null,
  'admin cannot change a member code'
);
select lives_ok(
  $$insert into public.members (full_name, contact_number, email)
     values ('Fake Person C', '+00 000', 'c@example.test')$$,
  'admin can insert a member'
);
select matches(
  (select member_code from public.members where full_name = 'Fake Person C'),
  '^M-[0-9]{6}$',
  'admin-inserted member got a DB-generated member code'
);
select isnt_empty(
  $$update public.members set status = 'suspended'
     where id = '33333333-3333-4333-8333-33333333333b' returning 1$$,
  'admin can update a member'
);
select isnt_empty(
  $$update public.profiles set must_change_password = true
     where id = '22222222-2222-4222-8222-22222222222a' returning 1$$,
  'admin can update a profile'
);

select * from finish();

rollback;
