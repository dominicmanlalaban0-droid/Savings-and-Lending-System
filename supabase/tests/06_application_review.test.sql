-- S10 · Application review & account creation:
-- finalize_application_approval (service_role only) and reject_application (admins only).
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end.
begin;

select plan(51);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_function('public', 'finalize_application_approval', array['uuid', 'uuid', 'text', 'uuid'],
  'finalize_application_approval exists');
select has_function('public', 'reject_application', array['uuid', 'text'],
  'reject_application exists');
select is_definer('public', 'finalize_application_approval', array['uuid', 'uuid', 'text', 'uuid'],
  'finalize is SECURITY DEFINER');
select is_definer('public', 'reject_application', array['uuid', 'text'],
  'reject is SECURITY DEFINER');
select ok(
  (select proconfig @> array['search_path=""']
     from pg_proc where oid = 'public.finalize_application_approval(uuid,uuid,text,uuid)'::regprocedure),
  'finalize pins search_path to empty');
select ok(
  (select proconfig @> array['search_path=""']
     from pg_proc where oid = 'public.reject_application(uuid,text)'::regprocedure),
  'reject pins search_path to empty');
select ok(has_function_privilege('service_role',
  'public.finalize_application_approval(uuid,uuid,text,uuid)', 'execute'),
  'service_role may execute finalize');
select ok(not has_function_privilege('authenticated',
  'public.finalize_application_approval(uuid,uuid,text,uuid)', 'execute'),
  'authenticated may not execute finalize');
select ok(not has_function_privilege('anon',
  'public.finalize_application_approval(uuid,uuid,text,uuid)', 'execute'),
  'anon may not execute finalize');
select ok(has_function_privilege('authenticated', 'public.reject_application(uuid,text)', 'execute'),
  'authenticated may execute reject (admin check inside)');
select ok(not has_function_privilege('anon', 'public.reject_application(uuid,text)', 'execute'),
  'anon may not execute reject');
select ok(not has_function_privilege('service_role', 'public.reject_application(uuid,text)', 'execute'),
  'service_role may not execute reject');
select ok(not has_table_privilege('authenticated', 'public.membership_applications', 'update'),
  'authenticated has no direct UPDATE on applications any more');
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public' and tablename = 'membership_applications' and cmd = 'UPDATE'),
  0, 'no UPDATE policy on applications');
select is(
  (select count(*)::int from information_schema.columns
    where table_schema in ('public', 'audit') and column_name ilike '%password%'
      and column_name <> 'must_change_password'),
  0, 'no table stores a (temporary) password');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('a1111111-1111-4111-8111-111111111111', 'review-admin@example.test'),
  ('a2222222-2222-4222-8222-222222222222', 'review-member@example.test'),
  ('a3333333-3333-4333-8333-333333333333', 'new.applicant@example.test'),
  ('a4444444-4444-4444-8444-444444444444', 'someone.else@example.test');
update public.profiles set role = 'admin' where id = 'a1111111-1111-4111-8111-111111111111';

insert into public.membership_applications (id, full_name, contact_number, email, notes) values
  ('b1111111-1111-4111-8111-111111111111', 'Fake New Applicant', '0917 111 2222',
   'new.applicant@example.test', 'Fake notes'),
  ('b2222222-2222-4222-8222-222222222222', 'Fake Rejected Applicant', '0917 333 4444',
   'rejected.applicant@example.test', null),
  ('b3333333-3333-4333-8333-333333333333', 'Fake Other Applicant', '0917 555 6666',
   'other.applicant@example.test', null);

-- ===========================================================================
-- authenticated / anon cannot execute finalize
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"a1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.finalize_application_approval('b1111111-1111-4111-8111-111111111111',
      'a3333333-3333-4333-8333-333333333333', null, 'a1111111-1111-4111-8111-111111111111')$$,
  '42501', null, 'an admin JWT (authenticated) cannot execute finalize');
reset role;
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  $$select public.finalize_application_approval('b1111111-1111-4111-8111-111111111111',
      'a3333333-3333-4333-8333-333333333333', null, 'a1111111-1111-4111-8111-111111111111')$$,
  '42501', null, 'anon cannot execute finalize');
reset role;

-- ===========================================================================
-- finalize as service_role: guards
-- ===========================================================================
set local role service_role;
set local request.jwt.claims = '{"role":"service_role"}';
select throws_ok(
  $$select public.finalize_application_approval('b1111111-1111-4111-8111-111111111111',
      'a3333333-3333-4333-8333-333333333333', null, 'a2222222-2222-4222-8222-222222222222')$$,
  '42501', 'finalize_application_approval: reviewer is not an admin',
  'p_admin_id must be an admin');
select throws_ok(
  $$select public.finalize_application_approval('b1111111-1111-4111-8111-111111111111',
      'a3333333-3333-4333-8333-333333333333', null, null)$$,
  '22004', null, 'p_admin_id is required');
select throws_ok(
  $$select public.finalize_application_approval('b1111111-1111-4111-8111-111111111111',
      'a4444444-4444-4444-8444-444444444444', null, 'a1111111-1111-4111-8111-111111111111')$$,
  '22023', 'finalize_application_approval: user email does not match the application',
  'the auth user must belong to the applicant (email match)');
select throws_ok(
  $$select public.finalize_application_approval('b1111111-1111-4111-8111-111111111111',
      'a1111111-1111-4111-8111-111111111111', null, 'a1111111-1111-4111-8111-111111111111')$$,
  '22023', null, 'an existing (admin) account cannot be linked');
select throws_ok(
  $$select public.finalize_application_approval(gen_random_uuid(),
      'a3333333-3333-4333-8333-333333333333', null, 'a1111111-1111-4111-8111-111111111111')$$,
  'P0002', 'membership application not found', 'unknown application');
reset role;
set local request.jwt.claims = '';
select is((select count(*)::int from public.members where email = 'new.applicant@example.test'), 0,
  'failed attempts created no member');

-- ===========================================================================
-- finalize as service_role: success
-- ===========================================================================
set local role service_role;
set local request.jwt.claims = '{"role":"service_role"}';
create temporary table approval_result on commit drop as
  select public.finalize_application_approval('b1111111-1111-4111-8111-111111111111',
    'a3333333-3333-4333-8333-333333333333', '  Welcome  ', 'a1111111-1111-4111-8111-111111111111')
    as r;
reset role;
set local request.jwt.claims = '';

select ok((select r ->> 'member_code' ~ '^M-[0-9]{6}$' from approval_result),
  'finalize returns the DB-generated member code');
select is((select r ->> 'email' from approval_result), 'new.applicant@example.test',
  'finalize returns the applicant email');
select ok((select not (r ? 'password') and not (r ? 'temporary_password') from approval_result),
  'finalize never handles a password');
select results_eq(
  $$select m.full_name, m.contact_number, m.email, m.status, m.member_code
      from public.members m where m.id = (select (r ->> 'member_id')::uuid from approval_result)$$,
  $$select 'Fake New Applicant'::text, '0917 111 2222'::text, 'new.applicant@example.test'::text,
           'active'::public.member_status, (select r ->> 'member_code' from approval_result)$$,
  'member row created from the application, active');
select results_eq(
  $$select member_id, must_change_password, role from public.profiles
     where id = 'a3333333-3333-4333-8333-333333333333'$$,
  $$select (r ->> 'member_id')::uuid, true, 'member'::public.app_role from approval_result$$,
  'profile linked to the member and flagged must_change_password');
select results_eq(
  $$select status, member_id, reviewed_by, reviewed_at is not null, review_remarks
      from public.membership_applications where id = 'b1111111-1111-4111-8111-111111111111'$$,
  $$select 'approved'::public.application_status, (r ->> 'member_id')::uuid,
           'a1111111-1111-4111-8111-111111111111'::uuid, true, 'Welcome'::text
      from approval_result$$,
  'application approved, linked, reviewed_by = verified admin');

-- Audit: all three writes are recorded.
select is(
  (select count(*)::int from public.audit_logs
    where table_name = 'public.members' and action = 'INSERT'
      and record_id = (select r ->> 'member_id' from approval_result)),
  1, 'member insert is audited');
select ok(
  (select changed_fields @> array['member_id', 'must_change_password'] from public.audit_logs
    where table_name = 'public.profiles' and action = 'UPDATE'
      and record_id = 'a3333333-3333-4333-8333-333333333333'),
  'profile link is audited');
select results_eq(
  $$select actor_role, new_data ->> 'reviewed_by', changed_fields @> array['status', 'member_id']
      from public.audit_logs
     where table_name = 'public.membership_applications' and action = 'UPDATE'
       and record_id = 'b1111111-1111-4111-8111-111111111111'$$,
  $$values ('service_role'::text, 'a1111111-1111-4111-8111-111111111111'::text, true)$$,
  'application approval is audited with the reviewing admin');

-- Double approval fails.
set local role service_role;
set local request.jwt.claims = '{"role":"service_role"}';
select throws_ok(
  $$select public.finalize_application_approval('b1111111-1111-4111-8111-111111111111',
      'a3333333-3333-4333-8333-333333333333', null, 'a1111111-1111-4111-8111-111111111111')$$,
  '55000', 'membership application has already been approved', 'double approval fails');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- reject_application
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"a2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select throws_ok(
  $$select public.reject_application('b2222222-2222-4222-8222-222222222222', 'No')$$,
  '42501', 'reject_application: only admins can reject applications', 'member cannot reject');
reset role;
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  $$select public.reject_application('b2222222-2222-4222-8222-222222222222', 'No')$$,
  '42501', null, 'anon cannot reject');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"a1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.reject_application('b2222222-2222-4222-8222-222222222222', '   ')$$,
  '22023', 'reject_application: remarks are required', 'reject requires remarks (blank)');
select throws_ok(
  $$select public.reject_application('b2222222-2222-4222-8222-222222222222', null)$$,
  '22023', 'reject_application: remarks are required', 'reject requires remarks (null)');
select lives_ok(
  $$select public.reject_application('b2222222-2222-4222-8222-222222222222', ' Incomplete details ')$$,
  'admin can reject with remarks');
select throws_ok(
  $$select public.reject_application('b2222222-2222-4222-8222-222222222222', 'Again')$$,
  '55000', 'membership application has already been rejected', 'cannot reject twice');
select throws_ok(
  $$select public.reject_application('b1111111-1111-4111-8111-111111111111', 'Too late')$$,
  '55000', 'membership application has already been approved', 'cannot reject an approved one');
select results_eq(
  $$select status, reviewed_by, reviewed_at is not null, review_remarks, member_id
      from public.membership_applications where id = 'b2222222-2222-4222-8222-222222222222'$$,
  $$values ('rejected'::public.application_status, 'a1111111-1111-4111-8111-111111111111'::uuid,
            true, 'Incomplete details'::text, null::uuid)$$,
  'rejection stamped with the admin and trimmed remarks');
reset role;
set local request.jwt.claims = '';

-- Approving a rejected application fails (and creates nothing).
insert into auth.users (id, email) values
  ('a5555555-5555-4555-8555-555555555555', 'rejected.applicant@example.test');
set local role service_role;
set local request.jwt.claims = '{"role":"service_role"}';
select throws_ok(
  $$select public.finalize_application_approval('b2222222-2222-4222-8222-222222222222',
      'a5555555-5555-4555-8555-555555555555', null, 'a1111111-1111-4111-8111-111111111111')$$,
  '55000', 'membership application has already been rejected', 'approving a rejected application fails');
reset role;
set local request.jwt.claims = '';
select is(
  (select member_id from public.profiles where id = 'a5555555-5555-4555-8555-555555555555'),
  null, 'no profile link after a refused approval');

-- ===========================================================================
-- Decided rows are immutable, even for the table owner
-- ===========================================================================
select throws_ok(
  $$update public.membership_applications set member_id = null
     where id = 'b1111111-1111-4111-8111-111111111111'$$,
  '42501', 'membership application has already been approved', 'member_id immutable after approval');
select throws_ok(
  $$update public.membership_applications
       set member_id = (select r ->> 'member_id' from approval_result)::uuid
     where id = 'b3333333-3333-4333-8333-333333333333'$$,
  '23514', null, 'a pending application cannot be linked to a member');
select throws_ok(
  $$update public.membership_applications set status = 'pending'
     where id = 'b1111111-1111-4111-8111-111111111111'$$,
  '42501', 'membership application has already been approved', 'status immutable after approval');
select throws_ok(
  $$update public.membership_applications set status = 'approved'
     where id = 'b2222222-2222-4222-8222-222222222222'$$,
  '42501', 'membership application has already been rejected', 'status immutable after rejection');
select throws_ok(
  $$update public.membership_applications set review_remarks = 'edited'
     where id = 'b2222222-2222-4222-8222-222222222222'$$,
  '42501', 'membership application has already been rejected', 'remarks immutable after decision');
select throws_ok(
  $$update public.membership_applications set reviewed_by = gen_random_uuid()
     where id = 'b1111111-1111-4111-8111-111111111111'$$,
  '42501', null, 'reviewer immutable after decision');

-- Table-level invariants (owner bypassing the functions).
select throws_ok(
  $$update public.membership_applications set status = 'approved'
     where id = 'b3333333-3333-4333-8333-333333333333'$$,
  '23514', null, 'approved requires a member');
select throws_ok(
  $$update public.membership_applications set status = 'rejected'
     where id = 'b3333333-3333-4333-8333-333333333333'$$,
  '23514', null, 'rejected requires remarks');

select * from finish();
rollback;
