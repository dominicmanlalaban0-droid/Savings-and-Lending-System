-- S12 · Member data isolation (spec §5, §6 "Protected member records", "Database-level security").
-- Real member sessions are simulated with `set local role authenticated` +
-- `set local request.jwt.claims`; every fixture is rolled back at the end.
-- Fixture members get explicit member codes (inserted as postgres) so no sequence value is
-- consumed, and the admin-only RPCs are refused before they touch the sequence.
begin;

select plan(82);

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('c1111111-1111-4111-8111-111111111111', 'iso.member.a@example.test'),
  ('c2222222-2222-4222-8222-222222222222', 'iso.member.b@example.test'),
  ('c3333333-3333-4333-8333-333333333333', 'iso.unlinked@example.test'),
  ('c4444444-4444-4444-8444-444444444444', 'iso.admin@example.test');

insert into public.members (id, member_code, full_name, contact_number, email, date_joined)
values
  ('d1111111-1111-4111-8111-111111111111', 'ISO-9000001', 'Fake Isolation A', '0917 000 0001',
   'iso.member.a@example.test', '2026-01-01'),
  ('d2222222-2222-4222-8222-222222222222', 'ISO-9000002', 'Fake Isolation B', '0917 000 0002',
   'iso.member.b@example.test', '2026-02-02');

-- Admin-only notes (S12 attempt 2: moved out of members into member_notes).
insert into public.member_notes (member_id, notes) values
  ('d1111111-1111-4111-8111-111111111111', 'Admin note about A'),
  ('d2222222-2222-4222-8222-222222222222', 'Admin note about B');

update public.profiles set member_id = 'd1111111-1111-4111-8111-111111111111'
 where id = 'c1111111-1111-4111-8111-111111111111';
update public.profiles set member_id = 'd2222222-2222-4222-8222-222222222222'
 where id = 'c2222222-2222-4222-8222-222222222222';
update public.profiles set role = 'admin'
 where id = 'c4444444-4444-4444-8444-444444444444';

insert into public.membership_applications (id, full_name, contact_number, email) values
  ('e1111111-1111-4111-8111-111111111111', 'Fake Isolation Applicant', '0917 000 0003',
   'iso.applicant@example.test');

-- Preconditions: there IS data a leak could expose.
select ok((select count(*) from public.members) >= 2, 'precondition: several members exist');
select ok((select count(*) from public.profiles) >= 4, 'precondition: several profiles exist');
select ok((select count(*) from public.membership_applications) >= 1,
  'precondition: an application exists');
select ok((select count(*) from public.audit_logs) >= 1, 'precondition: audit rows exist');
select is((select count(*)::int from public.system_settings), 1,
  'precondition: the settings row exists');
select ok((select count(*) from public.member_notes) >= 2, 'precondition: member notes exist');

-- Notes are admin-only: no notes column on members; member_notes is RLS-protected and audited.
select hasnt_column('public', 'members', 'notes', 'members has no member-readable notes column');
select has_table('public', 'member_notes', 'member_notes table exists');
select col_is_pk('public', 'member_notes', 'member_id', 'member_notes.member_id is the primary key');
select fk_ok('public', 'member_notes', 'member_id', 'public', 'members', 'id',
  'member_notes.member_id references members.id');
select has_trigger('public', 'member_notes', 'audit_log_change', 'member_notes is audited');
select ok(not has_table_privilege('anon', 'public.member_notes', 'select'),
  'anon has no SELECT on member_notes');
select ok(not has_table_privilege('authenticated', 'public.member_notes', 'insert')
          and not has_table_privilege('authenticated', 'public.member_notes', 'update')
          and not has_table_privilege('authenticated', 'public.member_notes', 'delete')
          and not has_table_privilege('authenticated', 'public.member_notes', 'truncate'),
  'authenticated cannot write member_notes directly (only via set_member_notes)');
select is_definer('public', 'set_member_notes', array['uuid', 'text'],
  'set_member_notes is SECURITY DEFINER');
select ok(
  (select proconfig @> array['search_path=""']
     from pg_proc where oid = 'public.set_member_notes(uuid,text)'::regprocedure),
  'set_member_notes pins search_path to empty');
select ok(not has_function_privilege('anon', 'public.set_member_notes(uuid,text)', 'execute'),
  'anon may not execute set_member_notes');

-- RLS is on for every table checked here.
select ok(
  (select bool_and(c.relrowsecurity) from pg_class c
    where c.oid in ('public.members'::regclass, 'public.profiles'::regclass,
                    'public.membership_applications'::regclass, 'public.audit_logs'::regclass,
                    'public.system_settings'::regclass, 'public.member_notes'::regclass)),
  'RLS enabled on members, profiles, membership_applications, audit_logs, system_settings, '
  'member_notes');

-- ===========================================================================
-- Member A
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"c1111111-1111-4111-8111-111111111111","role":"authenticated"}';

select results_eq($$select id from public.members$$,
  $$values ('d1111111-1111-4111-8111-111111111111'::uuid)$$,
  'A: members returns only A''s own row');
select is((select count(*)::int from public.members
            where id = 'd2222222-2222-4222-8222-222222222222'), 0,
  'A: selecting B''s member id explicitly returns 0 rows');
select is((select count(*)::int from public.members where member_code = 'ISO-9000002'), 0,
  'A: selecting B''s member code returns 0 rows');
select is((select count(*)::int from public.members where email = 'iso.member.b@example.test'), 0,
  'A: selecting B''s email returns 0 rows');
select results_eq($$select id, member_id from public.profiles$$,
  $$values ('c1111111-1111-4111-8111-111111111111'::uuid,
            'd1111111-1111-4111-8111-111111111111'::uuid)$$,
  'A: profiles returns only A''s own profile');
select is((select count(*)::int from public.profiles
            where id = 'c2222222-2222-4222-8222-222222222222'), 0,
  'A: selecting B''s profile id returns 0 rows');
select is((select count(*)::int from public.profiles
            where member_id = 'd2222222-2222-4222-8222-222222222222'), 0,
  'A: selecting the profile linked to B''s member returns 0 rows');
select is((select count(*)::int from public.profiles where role = 'admin'), 0,
  'A: cannot enumerate admin profiles');
select is((select count(*)::int from public.membership_applications), 0,
  'A: sees no membership applications');
select is((select count(*)::int from public.membership_applications
            where id = 'e1111111-1111-4111-8111-111111111111'), 0,
  'A: selecting an application id explicitly returns 0 rows');
select is((select count(*)::int from public.audit_logs), 0, 'A: sees no audit log rows');
select is((select count(*)::int from public.audit_logs
            where record_id = 'd1111111-1111-4111-8111-111111111111'), 0,
  'A: sees no audit rows even about their own member record');
select results_eq($$select id, org_name from public.system_settings$$,
  $$values (true, 'Savings & Lending'::text)$$,
  'A: system_settings returns only the single organisation-wide row (no personal data)');

select is((select count(*)::int from public.member_notes), 0, 'A: reads no member notes at all');
select is((select count(*)::int from public.member_notes
            where member_id = 'd1111111-1111-4111-8111-111111111111'), 0,
  'A: cannot read the notes about themselves');
select is((select count(*)::int from public.member_notes
            where member_id = 'd2222222-2222-4222-8222-222222222222'), 0,
  'A: cannot read the notes about B');
select is((select count(*)::int from public.members m
             join public.member_notes n on n.member_id = m.id), 0,
  'A: members → member_notes join yields nothing');
select throws_ok(
  $$select public.set_member_notes('d1111111-1111-4111-8111-111111111111', 'self note')$$,
  '42501', null, 'A: cannot call set_member_notes');
select throws_ok(
  $$insert into public.member_notes (member_id, notes)
    values ('d1111111-1111-4111-8111-111111111111', 'x')$$,
  '42501', null, 'A: cannot insert member_notes');

select is(public.current_member_id(), 'd1111111-1111-4111-8111-111111111111'::uuid,
  'A: current_member_id() is A''s member');
select ok(not public.is_admin(), 'A: is_admin() is false');

-- Embedded read used by the portal (profiles → members) stays inside A's rows.
select results_eq(
  $$select m.member_code from public.profiles p join public.members m on m.id = p.member_id$$,
  $$values ('ISO-9000001'::text)$$,
  'A: profiles → members join yields only A''s member');

-- Writes are refused (silently filtered by RLS or denied).
update public.members set full_name = 'Hacked by A'
 where id in ('d1111111-1111-4111-8111-111111111111', 'd2222222-2222-4222-8222-222222222222');
update public.profiles set role = 'admin' where id = 'c1111111-1111-4111-8111-111111111111';
update public.profiles set member_id = 'd2222222-2222-4222-8222-222222222222'
 where id = 'c1111111-1111-4111-8111-111111111111';
update public.system_settings set org_name = 'Hacked by A';
select ok(not public.is_admin(), 'A: cannot promote own profile to admin');
select is(public.current_member_id(), 'd1111111-1111-4111-8111-111111111111'::uuid,
  'A: cannot re-link own profile to B''s member');
select throws_ok(
  $$insert into public.members (full_name) values ('Fake Intruder')$$,
  '42501', null, 'A: cannot insert members');
select throws_ok(
  $$delete from public.members where id = 'd2222222-2222-4222-8222-222222222222'$$,
  '42501', null, 'A: cannot delete members');
-- DELETE on profiles is granted (admin policy) but RLS filters every row for a member.
delete from public.profiles where id = 'c2222222-2222-4222-8222-222222222222';
select throws_ok(
  $$insert into public.audit_logs (action, table_name, record_id) values ('INSERT', 'x', 'y')$$,
  '42501', null, 'A: cannot write audit_logs');

-- Admin-only RPCs.
select throws_ok(
  $$select public.reject_application('e1111111-1111-4111-8111-111111111111', 'member says no')$$,
  '42501', null, 'A: cannot call reject_application');
select throws_ok($$select public.next_member_code()$$,
  '42501', null, 'A: cannot call next_member_code');
select throws_ok(
  $$select public.finalize_application_approval('e1111111-1111-4111-8111-111111111111',
      'c1111111-1111-4111-8111-111111111111', null, 'c1111111-1111-4111-8111-111111111111')$$,
  '42501', null, 'A: cannot call finalize_application_approval');

-- ===========================================================================
-- Member B (symmetric)
-- ===========================================================================
set local request.jwt.claims = '{"sub":"c2222222-2222-4222-8222-222222222222","role":"authenticated"}';

select results_eq($$select id from public.members$$,
  $$values ('d2222222-2222-4222-8222-222222222222'::uuid)$$,
  'B: members returns only B''s own row');
select is((select count(*)::int from public.members
            where id = 'd1111111-1111-4111-8111-111111111111'), 0,
  'B: selecting A''s member id explicitly returns 0 rows');
select results_eq($$select id from public.profiles$$,
  $$values ('c2222222-2222-4222-8222-222222222222'::uuid)$$,
  'B: profiles returns only B''s own profile');
select is((select count(*)::int from public.profiles
            where id = 'c1111111-1111-4111-8111-111111111111'), 0,
  'B: selecting A''s profile id returns 0 rows');
select is((select count(*)::int from public.membership_applications), 0,
  'B: sees no membership applications');
select is((select count(*)::int from public.audit_logs), 0, 'B: sees no audit log rows');
select is((select count(*)::int from public.member_notes), 0, 'B: reads no member notes at all');
select is((select count(*)::int from public.system_settings), 1,
  'B: sees only the single organisation-wide settings row');
select throws_ok(
  $$select public.reject_application('e1111111-1111-4111-8111-111111111111', 'member says no')$$,
  '42501', null, 'B: cannot call reject_application');
select throws_ok($$select public.next_member_code()$$,
  '42501', null, 'B: cannot call next_member_code');

-- ===========================================================================
-- Signed-in user with no linked member
-- ===========================================================================
set local request.jwt.claims = '{"sub":"c3333333-3333-4333-8333-333333333333","role":"authenticated"}';

select is((select count(*)::int from public.members), 0, 'unlinked user: sees no members');
select results_eq($$select id from public.profiles$$,
  $$values ('c3333333-3333-4333-8333-333333333333'::uuid)$$,
  'unlinked user: sees only own profile');
select is(public.current_member_id(), null::uuid, 'unlinked user: current_member_id() is null');

-- ===========================================================================
-- Anonymous
-- ===========================================================================
reset role;
set local request.jwt.claims = '{"role":"anon"}';
set local role anon;

select throws_ok($$select count(*) from public.members$$, '42501', null, 'anon: no members');
select throws_ok($$select count(*) from public.profiles$$, '42501', null, 'anon: no profiles');
select throws_ok($$select count(*) from public.membership_applications$$, '42501', null,
  'anon: cannot read applications');
select throws_ok($$select count(*) from public.audit_logs$$, '42501', null, 'anon: no audit_logs');
select throws_ok($$select count(*) from public.system_settings$$, '42501', null,
  'anon: no system_settings');
select throws_ok($$select count(*) from public.member_notes$$, '42501', null,
  'anon: no member_notes');
select throws_ok($$select public.reject_application('e1111111-1111-4111-8111-111111111111', 'x')$$,
  '42501', null, 'anon: cannot call reject_application');
select throws_ok($$select public.next_member_code()$$, '42501', null,
  'anon: cannot call next_member_code');

-- ===========================================================================
-- Admin: reads and writes notes; the change is audited
-- ===========================================================================
reset role;
set local request.jwt.claims = '{"sub":"c4444444-4444-4444-8444-444444444444","role":"authenticated"}';
set local role authenticated;

select results_eq(
  $$select notes from public.member_notes
     where member_id in ('d1111111-1111-4111-8111-111111111111',
                         'd2222222-2222-4222-8222-222222222222')
     order by member_id$$,
  $$values ('Admin note about A'::text), ('Admin note about B'::text)$$,
  'admin reads every member''s notes');
select is(
  public.set_member_notes('d1111111-1111-4111-8111-111111111111', '  Updated note about A  '),
  'Updated note about A', 'admin sets notes (trimmed)');
select is((select notes from public.member_notes
            where member_id = 'd1111111-1111-4111-8111-111111111111'),
  'Updated note about A', 'admin sees the updated notes');
select results_eq(
  $$select actor_id, actor_role, action, old_data ->> 'notes', new_data ->> 'notes',
           changed_fields
      from public.audit_logs
     where table_name = 'public.member_notes'
       and record_id = 'd1111111-1111-4111-8111-111111111111'
       and action = 'UPDATE'$$,
  $$values ('c4444444-4444-4444-8444-444444444444'::uuid, 'admin'::text, 'UPDATE'::text,
            'Admin note about A'::text, 'Updated note about A'::text, array['notes']::text[])$$,
  'notes change is audited with the admin as actor');
select is(public.set_member_notes('d2222222-2222-4222-8222-222222222222', E' \t '), null::text,
  'blank notes clear to NULL');
select throws_ok(
  $$select public.set_member_notes('d2222222-2222-4222-8222-222222222222', repeat('x', 1001))$$,
  '22023', null, 'notes longer than 1000 characters are rejected');
select throws_ok(
  $$select public.set_member_notes('d9999999-9999-4999-8999-999999999999', 'x')$$,
  'P0002', null, 'notes for an unknown member are rejected');

-- ===========================================================================
-- Nothing the members tried above changed anything (as postgres)
-- ===========================================================================
reset role;
set local request.jwt.claims = '';

select results_eq(
  $$select full_name from public.members
     where id in ('d1111111-1111-4111-8111-111111111111', 'd2222222-2222-4222-8222-222222222222')
     order by member_code$$,
  $$values ('Fake Isolation A'::text), ('Fake Isolation B'::text)$$,
  'member UPDATEs of members (own and other) had no effect');
select results_eq(
  $$select role::text, member_id from public.profiles
     where id = 'c1111111-1111-4111-8111-111111111111'$$,
  $$values ('member'::text, 'd1111111-1111-4111-8111-111111111111'::uuid)$$,
  'A''s profile role and member link are unchanged');
select is((select count(*)::int from public.member_notes
            where member_id = 'd1111111-1111-4111-8111-111111111111'
              and notes = 'Updated note about A'), 1,
  'member set_member_notes / insert attempts left only the admin''s change');
select is((select org_name from public.system_settings), 'Savings & Lending',
  'member UPDATE of system_settings had no effect');
select is((select status::text from public.membership_applications
            where id = 'e1111111-1111-4111-8111-111111111111'), 'pending',
  'application still pending after member reject attempts');
select is((select count(*)::int from public.members
            where id = 'd2222222-2222-4222-8222-222222222222'), 1,
  'B''s member row still exists');
select is((select count(*)::int from public.profiles
            where id = 'c2222222-2222-4222-8222-222222222222'), 1,
  'A''s DELETE of B''s profile had no effect');

select * from finish();
rollback;
