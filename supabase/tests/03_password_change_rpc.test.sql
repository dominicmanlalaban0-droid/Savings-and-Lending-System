-- S06 · public.complete_password_change(): own flag only, authenticated only, audited.
-- Users are simulated with `set local role` + `set local request.jwt.claims`.
begin;

select plan(22);

-- ===========================================================================
-- Structure / privileges
-- ===========================================================================
select has_function('public', 'complete_password_change', array[]::text[],
  'public.complete_password_change() exists');
select ok(
  (select p.prosecdef and p.proconfig @> array['search_path=""']
     from pg_proc p where p.oid = 'public.complete_password_change()'::regprocedure),
  'complete_password_change() is SECURITY DEFINER with search_path = '''''
);
select ok(has_function_privilege('authenticated', 'public.complete_password_change()', 'execute'),
  'authenticated can execute complete_password_change()');
select ok(not has_function_privilege('anon', 'public.complete_password_change()', 'execute'),
  'anon cannot execute complete_password_change()');
select ok(not has_function_privilege('public', 'public.complete_password_change()', 'execute'),
  'PUBLIC cannot execute complete_password_change()');
select ok(not has_function_privilege('service_role', 'public.complete_password_change()', 'execute'),
  'service_role cannot execute complete_password_change()');
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public' and tablename = 'profiles' and cmd in ('UPDATE', 'ALL')
      and policyname <> 'profiles_admin_all'),
  0,
  'profiles has no UPDATE policy besides profiles_admin_all'
);

-- ===========================================================================
-- Fixtures (as postgres, no JWT)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('61111111-1111-4111-8111-111111111111', 'pwchange-a@example.test'),
  ('62222222-2222-4222-8222-222222222222', 'pwchange-b@example.test'),
  ('63333333-3333-4333-8333-333333333333', 'pwchange-admin@example.test');
update public.profiles set must_change_password = true
  where id in ('61111111-1111-4111-8111-111111111111',
               '62222222-2222-4222-8222-222222222222',
               '63333333-3333-4333-8333-333333333333');
update public.profiles set role = 'admin' where id = '63333333-3333-4333-8333-333333333333';

-- ===========================================================================
-- anon cannot execute
-- ===========================================================================
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  $$select public.complete_password_change()$$,
  '42501', null,
  'anon calling complete_password_change() is denied'
);
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- authenticated without a sub (no auth.uid()) is refused
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"role":"authenticated"}';
select throws_ok(
  $$select public.complete_password_change()$$,
  '42501', 'complete_password_change: not authenticated',
  'authenticated call without auth.uid() is refused'
);
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- Member A clears own flag; B untouched; role unchanged; audited
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims =
  '{"sub":"61111111-1111-4111-8111-111111111111","role":"authenticated"}';

select lives_ok($$select public.complete_password_change()$$,
  'member A can call complete_password_change()');
select is(
  (select must_change_password from public.profiles
    where id = '61111111-1111-4111-8111-111111111111'),
  false,
  'member A''s must_change_password is now false (visible to A)'
);
-- Member A still cannot clear the flag directly (no UPDATE policy for members).
select is_empty(
  $$update public.profiles set must_change_password = false
     where id = '62222222-2222-4222-8222-222222222222' returning id$$,
  'member A cannot UPDATE member B''s profile directly'
);
-- Second call is a harmless no-op.
select lives_ok($$select public.complete_password_change()$$,
  'calling again when already cleared is a no-op');

reset role;
set local request.jwt.claims = '';

select is(
  (select must_change_password from public.profiles
    where id = '62222222-2222-4222-8222-222222222222'),
  true,
  'member B''s flag is unaffected by member A''s call'
);
select is(
  (select must_change_password from public.profiles
    where id = '63333333-3333-4333-8333-333333333333'),
  true,
  'admin''s flag is unaffected by member A''s call'
);
select is(
  (select role::text from public.profiles where id = '61111111-1111-4111-8111-111111111111'),
  'member',
  'member A''s role is unchanged'
);
select is(
  (select member_id from public.profiles where id = '61111111-1111-4111-8111-111111111111'),
  null::uuid,
  'member A''s member link is unchanged'
);

select results_eq(
  $$select actor_id, actor_role, action, changed_fields,
           (old_data ->> 'must_change_password')::boolean,
           (new_data ->> 'must_change_password')::boolean
      from public.audit_logs
     where table_name = 'public.profiles'
       and record_id = '61111111-1111-4111-8111-111111111111'
       and action = 'UPDATE'
       and changed_fields = array['must_change_password']
       and actor_id is not null$$,
  $$values ('61111111-1111-4111-8111-111111111111'::uuid, 'member'::text, 'UPDATE'::text,
            array['must_change_password']::text[], true, false)$$,
  'the flag change is audited once with member A as actor (no-op call not audited)'
);

-- ===========================================================================
-- Admin clears only their own flag (function has no target parameter)
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims =
  '{"sub":"63333333-3333-4333-8333-333333333333","role":"authenticated"}';
select lives_ok($$select public.complete_password_change()$$,
  'admin can call complete_password_change()');
reset role;
set local request.jwt.claims = '';

select is(
  (select must_change_password from public.profiles
    where id = '63333333-3333-4333-8333-333333333333'),
  false,
  'admin''s own flag is cleared'
);
select is(
  (select must_change_password from public.profiles
    where id = '62222222-2222-4222-8222-222222222222'),
  true,
  'member B''s flag is still unaffected after the admin''s call'
);
select is(
  (select role::text from public.profiles where id = '63333333-3333-4333-8333-333333333333'),
  'admin',
  'admin''s role is unchanged'
);

select * from finish();
rollback;
