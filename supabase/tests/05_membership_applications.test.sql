-- S09 · public.membership_applications: no address, insert-only public access, admin review,
-- abuse protection (one pending per email, global 20 / 10 minutes), audit.
-- Users are simulated with `set local role` + `set local request.jwt.claims`.
begin;

select plan(64);

-- ===========================================================================
-- Structure
-- ===========================================================================
select has_table('public', 'membership_applications', 'membership_applications exists');
select col_is_pk('public', 'membership_applications', 'id', 'id is the primary key');
select enum_has_labels('public', 'application_status', array['pending', 'approved', 'rejected'],
  'application_status enum labels');
select col_type_is('public', 'membership_applications', 'status', 'application_status',
  'status uses the enum');
select col_default_is('public', 'membership_applications', 'status', 'pending'::public.application_status,
  'status defaults to pending');
select is(
  (select count(*)::int from information_schema.columns
    where table_schema = 'public' and table_name = 'membership_applications'
      and column_name ilike '%address%'),
  0, 'no address column (spec M2)');
select fk_ok('public', 'membership_applications', 'member_id', 'public', 'members', 'id',
  'member_id references members');
select ok((select relrowsecurity from pg_class where oid = 'public.membership_applications'::regclass),
  'RLS is enabled');
select has_trigger('public', 'membership_applications', 'audit_log_change', 'audit trigger attached');
select has_index('public', 'membership_applications', 'membership_applications_one_pending_per_email',
  'partial unique index on pending email');

-- ===========================================================================
-- Privileges
-- ===========================================================================
select ok(not has_table_privilege('anon', 'public.membership_applications', 'select'),
  'anon has no SELECT');
select ok(not has_table_privilege('anon', 'public.membership_applications', 'update'),
  'anon has no UPDATE');
select ok(not has_table_privilege('anon', 'public.membership_applications', 'delete'),
  'anon has no DELETE');
select ok(has_column_privilege('anon', 'public.membership_applications', 'email', 'insert'),
  'anon may insert email');
select ok(not has_column_privilege('anon', 'public.membership_applications', 'status', 'insert'),
  'anon may not insert status');
select ok(not has_column_privilege('anon', 'public.membership_applications', 'reviewed_by', 'insert'),
  'anon may not insert reviewed_by');
select ok(not has_column_privilege('authenticated', 'public.membership_applications', 'submitted_at', 'insert'),
  'authenticated may not insert submitted_at');
select ok(not has_table_privilege('authenticated', 'public.membership_applications', 'delete'),
  'authenticated has no DELETE');
select ok(not has_table_privilege('authenticated', 'public.membership_applications', 'truncate'),
  'authenticated has no TRUNCATE');
select ok(not has_column_privilege('authenticated', 'public.membership_applications', 'reviewed_by', 'update'),
  'reviewed_by is not client-updatable');
select ok(not has_column_privilege('authenticated', 'public.membership_applications', 'full_name', 'update'),
  'applicant details are not client-updatable');
select ok(not has_table_privilege('service_role', 'public.membership_applications',
  'select,insert,update,delete,truncate'), 'service_role has no privileges');
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public' and tablename = 'membership_applications' and cmd in ('DELETE', 'ALL')),
  0, 'no DELETE/ALL policy');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('91111111-1111-4111-8111-111111111111', 'apps-admin@example.test'),
  ('92222222-2222-4222-8222-222222222222', 'apps-member@example.test');
update public.profiles set role = 'admin' where id = '91111111-1111-4111-8111-111111111111';

-- ===========================================================================
-- anon: insert works (lands pending, normalised); status/review fields are REJECTED
-- (no column privilege); cannot SELECT / UPDATE / DELETE
-- ===========================================================================
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';

select lives_ok(
  $$insert into public.membership_applications (full_name, contact_number, email, notes)
    values ('  Fake Applicant ', '+63 917 123 4567', ' Fake.Applicant@Example.TEST ', '  ')$$,
  'anon can submit an application');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email, status)
    values ('Fake Approver', '0917-123-4567', 'approver@example.test', 'approved')$$,
  '42501', null, 'anon supplying status is rejected');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email, reviewed_by)
    values ('Fake Reviewer', '0917-123-4567', 'reviewer@example.test', gen_random_uuid())$$,
  '42501', null, 'anon supplying reviewed_by is rejected');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email, submitted_at)
    values ('Fake Backdate', '0917-123-4567', 'backdate@example.test', now() - interval '1 day')$$,
  '42501', null, 'anon supplying submitted_at is rejected');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Returning', '0917-123-4567', 'returning@example.test') returning id$$,
  '42501', null, 'anon cannot read the row back (return=representation fails)');
select throws_ok($$select * from public.membership_applications$$,
  '42501', null, 'anon cannot SELECT');
select throws_ok($$update public.membership_applications set notes = 'x'$$,
  '42501', null, 'anon cannot UPDATE');
select throws_ok($$delete from public.membership_applications$$,
  '42501', null, 'anon cannot DELETE');

-- Duplicate pending application (email compared lower-cased).
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Applicant', '09171234567', 'FAKE.applicant@example.test')$$,
  '23505', 'an application for this email is already pending',
  'second pending application for the same email is refused');

-- Format checks.
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Bad Email', '09171234567', 'not-an-email')$$,
  '23514', null, 'malformed email rejected');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Bad Phone', '0917 abc 4567', 'badphone@example.test')$$,
  '23514', null, 'contact number with letters rejected');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Short Phone', '12-34', 'shortphone@example.test')$$,
  '23514', null, 'contact number shorter than 7 rejected');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Long Phone', '+63 917 123 4567 8901', 'longphone@example.test')$$,
  '23514', null, 'contact number longer than 20 rejected');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('F', '09171234567', 'shortname@example.test')$$,
  '23514', null, 'one-character name rejected');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email, notes)
    values ('Fake Long Notes', '09171234567', 'longnotes@example.test', repeat('x', 1001))$$,
  '23514', null, 'notes over 1000 characters rejected');
reset role;
set local request.jwt.claims = '';

select results_eq(
  $$select full_name, contact_number, email, notes, status, reviewed_by, reviewed_at, member_id
      from public.membership_applications$$,
  $$values ('Fake Applicant'::text, '+63 917 123 4567'::text, 'fake.applicant@example.test'::text,
            null::text, 'pending'::public.application_status, null::uuid, null::timestamptz, null::uuid)$$,
  'exactly the one valid anon application exists: pending, trimmed, email lower-cased');
select results_eq(
  $$select actor_id, actor_role, action, new_data ->> 'status' from public.audit_logs
     where table_name = 'public.membership_applications'$$,
  $$values (null::uuid, 'anon'::text, 'INSERT'::text, 'pending'::text)$$,
  'anon insert is audited (one row, actor role anon)');

-- ===========================================================================
-- Member: can submit, cannot read, update or delete
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"92222222-2222-4222-8222-222222222222","role":"authenticated"}';
select lives_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Member Friend', '0917-765-4321', 'friend@example.test')$$,
  'signed-in member can also submit');
select is((select count(*)::int from public.membership_applications), 0,
  'member cannot read any application');
select throws_ok($$update public.membership_applications set status = 'approved'$$,
  '42501', null, 'member cannot UPDATE (no privilege since S10)');
select throws_ok($$delete from public.membership_applications$$,
  '42501', null, 'member cannot DELETE');
select throws_ok($$insert into public.membership_applications (full_name, contact_number, email, status)
    values ('Fake Member Two', '0917-765-4321', 'friend2@example.test', 'approved')$$,
  '42501', null, 'member cannot set status on insert');
reset role;
set local request.jwt.claims = '';
select is(
  (select count(*)::int from public.membership_applications where status <> 'pending'), 0,
  'member UPDATE changed nothing (RLS)');

-- ===========================================================================
-- Admin: reads and reviews; applicant data immutable; decisions final; no delete
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"91111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is((select count(*)::int from public.membership_applications), 2,
  'admin can read all applications');
select lives_ok(
  $$select public.reject_application(
      (select id from public.membership_applications where email = 'fake.applicant@example.test'),
      'Fake test rejection')$$,
  'admin can review (reject) an application via reject_application (S10)');
select results_eq(
  $$select status, reviewed_by, reviewed_at is not null, review_remarks
      from public.membership_applications where email = 'fake.applicant@example.test'$$,
  $$values ('rejected'::public.application_status, '91111111-1111-4111-8111-111111111111'::uuid,
            true, 'Fake test rejection'::text)$$,
  'reviewer and review time are stamped by the trigger');
select throws_ok(
  $$update public.membership_applications set status = 'approved'
     where email = 'fake.applicant@example.test'$$,
  '42501', null, 'admin cannot UPDATE directly (decisions go through functions, S10)');
select throws_ok(
  $$update public.membership_applications set full_name = 'Changed'$$,
  '42501', null, 'admin cannot change applicant details');
select throws_ok(
  $$update public.membership_applications set reviewed_by = gen_random_uuid()$$,
  '42501', null, 'admin cannot forge reviewed_by');
select throws_ok(
  $$update public.membership_applications set member_id = (select id from public.members limit 1)
     where email = 'friend@example.test'$$,
  '42501', null, 'admin cannot link an application to a member directly');
select throws_ok($$delete from public.membership_applications$$,
  '42501', null, 'admin cannot DELETE');
reset role;
set local request.jwt.claims = '';

select throws_ok($$delete from public.membership_applications$$,
  '42501', 'membership applications cannot be deleted', 'owner DELETE is refused');
select throws_ok($$truncate public.membership_applications$$,
  '42501', 'membership applications cannot be deleted', 'owner TRUNCATE is refused');
select results_eq(
  $$select actor_id, action, changed_fields @> array['status', 'reviewed_by', 'reviewed_at']
      from public.audit_logs
     where table_name = 'public.membership_applications' and action = 'UPDATE'$$,
  $$values ('91111111-1111-4111-8111-111111111111'::uuid, 'UPDATE'::text, true)$$,
  'admin review is audited with the admin as actor and changed fields');

-- After the pending one was rejected, the same email may apply again.
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select lives_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Applicant', '09171234567', 'fake.applicant@example.test')$$,
  'a new application is accepted once the earlier one is no longer pending');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- Global rate limit: at most 20 applications per rolling 10 minutes
-- ===========================================================================
select is((select count(*)::int from public.membership_applications), 3,
  '3 applications submitted so far in this window');
insert into public.membership_applications (full_name, contact_number, email)
select 'Fake Flood ' || g, '09170000000', 'flood' || g || '@example.test'
  from generate_series(1, 16) g;

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select lives_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Twentieth', '09171234567', 'twentieth@example.test')$$,
  'the 20th application in 10 minutes is accepted');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Twenty First', '09171234567', 'twentyfirst@example.test')$$,
  'PT429', 'too many applications right now; please try again in a few minutes',
  'the 21st application in 10 minutes is rate limited');
reset role;
set local request.jwt.claims = '';

-- Applications older than 10 minutes do not count towards the window.
alter table public.membership_applications disable trigger membership_applications_before_update;
update public.membership_applications set submitted_at = now() - interval '11 minutes'
 where email like 'flood%';
alter table public.membership_applications enable trigger membership_applications_before_update;

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select lives_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Twenty First', '09171234567', 'twentyfirst@example.test')$$,
  'once older submissions leave the 10-minute window, applications are accepted again');
select throws_ok(
  $$insert into public.membership_applications (full_name, contact_number, email)
    values ('Fake Twenty First', '09171234567', 'TwentyFirst@example.test')$$,
  '23505', null, 'duplicate check still applies');
reset role;

select is((select count(*)::int from public.membership_applications where status = 'pending'), 20,
  'only pending applications were created by the public inserts');

select * from finish();
rollback;
