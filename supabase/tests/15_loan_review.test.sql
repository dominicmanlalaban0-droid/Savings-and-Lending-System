-- S21 · Loan review (approve / reject) + D18 self-approval controls.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end. Code sequences only lose numbers (gaps); no setval.
begin;

select plan(134);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_column('public', 'profiles', 'linked_member_id', 'profiles.linked_member_id exists');
select fk_ok('public', 'profiles', 'linked_member_id', 'public', 'members', 'id',
  'profiles.linked_member_id references members');
select col_is_unique('public', 'profiles', 'linked_member_id',
  'a member record is linked to at most one admin');
select col_is_null('public', 'profiles', 'linked_member_id', 'linked_member_id is optional');
select has_column('public', 'system_settings', 'require_second_admin_for_admin_loans',
  'system_settings.require_second_admin_for_admin_loans exists');
select col_not_null('public', 'system_settings', 'require_second_admin_for_admin_loans',
  'require_second_admin_for_admin_loans is not null');
select col_default_is('public', 'system_settings', 'require_second_admin_for_admin_loans',
  'false', 'D18: a second admin is not required by default');
select is((select require_second_admin_for_admin_loans from public.system_settings), false,
  'the seeded settings row has the rule OFF');
select has_column('public', 'loans', 'self_approved', 'loans.self_approved exists');
select col_not_null('public', 'loans', 'self_approved', 'self_approved is not null');
select col_default_is('public', 'loans', 'self_approved', 'false', 'self_approved defaults false');
select has_column('public', 'loan_details', 'self_approved', 'loan_details exposes self_approved');
select has_column('public', 'loan_details', 'reviewed_by', 'loan_details exposes reviewed_by');
select ok((select reloptions @> array['security_invoker=true'] from pg_class
            where oid = 'public.loan_details'::regclass),
  'loan_details is still security_invoker');

select is_definer('public', 'approve_loan', array['uuid', 'bigint', 'text', 'integer', 'text'],
  'approve_loan is SECURITY DEFINER');
select is_definer('public', 'reject_loan', array['uuid', 'text'], 'reject_loan is SECURITY DEFINER');
select is_definer('public', 'set_admin_member_link', array['uuid', 'uuid'],
  'set_admin_member_link is SECURITY DEFINER');
select is_definer('public', 'is_self_loan', array['uuid'], 'is_self_loan is SECURITY DEFINER');
select is((select count(*)::int from pg_proc
            where oid in ('public.approve_loan(uuid, bigint, text, integer, text)'::regprocedure,
                          'public.reject_loan(uuid, text)'::regprocedure,
                          'public.set_admin_member_link(uuid, uuid)'::regprocedure,
                          'public.is_self_loan(uuid)'::regprocedure,
                          'public.profile_is_borrower(uuid, uuid)'::regprocedure,
                          'public.loans_self_approved_guard()'::regprocedure,
                          'public.loan_review_require_allowed(public.loans)'::regprocedure,
                          'public.loan_review_clean_remarks(text)'::regprocedure)
              and proconfig @> array['search_path=""']),
  8, 'every S21 function pins search_path to empty');
select ok(has_function_privilege('authenticated',
    'public.approve_loan(uuid, bigint, text, integer, text)', 'execute')
  and has_function_privilege('authenticated', 'public.reject_loan(uuid, text)', 'execute')
  and has_function_privilege('authenticated', 'public.set_admin_member_link(uuid, uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.is_self_loan(uuid)', 'execute'),
  'authenticated may execute the review RPCs (admin check inside)');
select ok(not has_function_privilege('anon',
    'public.approve_loan(uuid, bigint, text, integer, text)', 'execute')
  and not has_function_privilege('anon', 'public.reject_loan(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.set_admin_member_link(uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.is_self_loan(uuid)', 'execute'),
  'anon may not execute any review RPC');
select ok(not has_function_privilege('service_role',
    'public.approve_loan(uuid, bigint, text, integer, text)', 'execute')
  and not has_function_privilege('service_role', 'public.reject_loan(uuid, text)', 'execute')
  and not has_function_privilege('service_role', 'public.set_admin_member_link(uuid, uuid)',
    'execute'),
  'service_role may not execute the review RPCs');
select ok(not has_function_privilege('authenticated', 'public.profile_is_borrower(uuid, uuid)',
    'execute')
  and not has_function_privilege('authenticated', 'public.loans_self_approved_guard()', 'execute')
  and not has_function_privilege('authenticated',
    'public.loan_review_require_allowed(public.loans)', 'execute')
  and not has_function_privilege('authenticated', 'public.loan_review_clean_remarks(text)',
    'execute'),
  'internal helpers are not callable by authenticated');
select ok(not has_column_privilege('authenticated', 'public.profiles', 'linked_member_id', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'linked_member_id', 'insert')
  and not has_column_privilege('service_role', 'public.profiles', 'linked_member_id', 'update'),
  'no API role may write linked_member_id directly');
select ok(has_column_privilege('authenticated', 'public.system_settings',
    'require_second_admin_for_admin_loans', 'update'),
  'authenticated may update the D18 setting column (RLS: admins only)');
select ok(not has_table_privilege('authenticated', 'public.loans', 'update'),
  'authenticated still has no direct UPDATE on loans');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('f1111111-1111-4111-8111-111111111111', 'rv.admin.a@example.test'),
  ('f2222222-2222-4222-8222-222222222222', 'rv.admin.b@example.test'),
  ('f3333333-3333-4333-8333-333333333333', 'rv.member.x@example.test'),
  ('f4444444-4444-4444-8444-444444444444', 'rv.admin.a.member@example.test'),
  ('f5555555-5555-4555-8555-555555555555', 'rv.admin.d@example.test'),
  ('f6666666-6666-4666-8666-666666666666', 'rv.admin.e@example.test');
update public.profiles set role = 'admin'
 where id in ('f1111111-1111-4111-8111-111111111111', 'f2222222-2222-4222-8222-222222222222',
              'f5555555-5555-4555-8555-555555555555', 'f6666666-6666-4666-8666-666666666666');
insert into public.members (id, member_code, full_name, status) values
  ('fa000000-0000-4000-8000-00000000000a', 'RVA-9100001', 'Fake Admin A Person', 'active'),
  ('fb000000-0000-4000-8000-00000000000b', 'RVX-9100002', 'Fake Review Member X', 'active'),
  ('fd000000-0000-4000-8000-00000000000d', 'RVD-9100003', 'Fake Admin D Person', 'active'),
  ('fe000000-0000-4000-8000-00000000000e', 'RVE-9100004', 'Fake Unlinked Member', 'active'),
  ('f7000000-0000-4000-8000-000000000007', 'RVB-9100005', 'Fake Admin B Person', 'active'),
  ('f8000000-0000-4000-8000-000000000008', 'RVF-9100006', 'Fake Fresh Member F', 'active'),
  ('f9000000-0000-4000-8000-000000000009', 'RVG-9100007', 'Fake Member G', 'active');
-- Admin A's separate member login is linked to A's personal member record (member_id).
update public.profiles set member_id = 'fa000000-0000-4000-8000-00000000000a'
 where id = 'f4444444-4444-4444-8444-444444444444';
update public.profiles set member_id = 'fb000000-0000-4000-8000-00000000000b'
 where id = 'f3333333-3333-4333-8333-333333333333';
-- Admin D's own profile carries D's member record directly (the "own member_id" path).
update public.profiles set member_id = 'fd000000-0000-4000-8000-00000000000d'
 where id = 'f5555555-5555-4555-8555-555555555555';
-- D18: every reviewing admin has a personal member link (B and D set up by the owner; A via
-- the RPC below; E stays unlinked until later).
update public.profiles set linked_member_id = 'f7000000-0000-4000-8000-000000000007'
 where id = 'f2222222-2222-4222-8222-222222222222';
update public.profiles set linked_member_id = 'fd000000-0000-4000-8000-00000000000d'
 where id = 'f5555555-5555-4555-8555-555555555555';

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon, service_role;

-- ===========================================================================
-- D18 identity link: admin profiles only
-- ===========================================================================
select throws_ok(
  $$update public.profiles set linked_member_id = 'fe000000-0000-4000-8000-00000000000e'
     where id = 'f3333333-3333-4333-8333-333333333333'$$,
  '23514', null, 'linked_member_id is refused on a member profile (check), even for the owner');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111',
      'fa000000-0000-4000-8000-00000000000a')$$,
  '42501', null, 'anon cannot call set_admin_member_link');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x1'), 100)$$,
  '42501', null, 'anon cannot call approve_loan');
select throws_ok($$select public.reject_loan((select id from _ids where k = 'x1'), 'no')$$,
  '42501', null, 'anon cannot call reject_loan');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"f3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111',
      'fb000000-0000-4000-8000-00000000000b')$$,
  '42501', 'only administrators can link an admin to a member record',
  'a member cannot call set_admin_member_link');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x1'), 100)$$,
  '42501', 'only administrators can approve loans', 'a member cannot approve (even their own loan)');
select throws_ok($$select public.reject_loan((select id from _ids where k = 'x1'), 'no')$$,
  '42501', 'only administrators can reject loans', 'a member cannot reject');
update public.system_settings set require_second_admin_for_admin_loans = true where id;
select is((select require_second_admin_for_admin_loans from public.system_settings), false,
  'a member cannot change the D18 setting (RLS: no row updated)');

set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$update public.profiles set linked_member_id = 'fa000000-0000-4000-8000-00000000000a'
     where id = 'f1111111-1111-4111-8111-111111111111'$$,
  '42501', null, 'even an admin cannot write linked_member_id directly');
select throws_ok(
  $$select public.set_admin_member_link('f3333333-3333-4333-8333-333333333333',
      'fb000000-0000-4000-8000-00000000000b')$$,
  '22023', 'only an administrator profile can be linked to a personal member record',
  'a member profile cannot be given a link');
select throws_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111',
      'f0000000-0000-4000-8000-000000000000')$$,
  '22023', 'member not found', 'unknown member is refused');
select lives_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111',
      'fa000000-0000-4000-8000-00000000000a')$$,
  'admin A links their admin profile to their personal member record');
reset role;
select is((select linked_member_id from public.profiles
            where id = 'f1111111-1111-4111-8111-111111111111'),
  'fa000000-0000-4000-8000-00000000000a'::uuid, 'the link is stored');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.profiles' and l.action = 'UPDATE'
     and l.record_id = 'f1111111-1111-4111-8111-111111111111'
     and l.actor_id = 'f1111111-1111-4111-8111-111111111111' and l.actor_role = 'admin'
     and 'linked_member_id' = any (l.changed_fields)
     and l.new_data ->> 'linked_member_id' = 'fa000000-0000-4000-8000-00000000000a'),
  'the link change is audited with actor = admin A');

set local role authenticated;
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
set local request.jwt.claims = '{"sub":"f6666666-6666-4666-8666-666666666666","role":"authenticated"}';
select throws_ok(
  $$select public.set_admin_member_link('f6666666-6666-4666-8666-666666666666',
      'fa000000-0000-4000-8000-00000000000a')$$,
  '23505', 'that member record is already linked to another administrator',
  'a member record cannot be linked to two admins');
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
-- Auditor's bypass, step 1: the admin can never clear their link.
select throws_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111', null)$$,
  '42501', null, 'bypass step 1: admin A cannot clear their own link');
select throws_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111',
      'f8000000-0000-4000-8000-000000000008')$$,
  '42501', 'your personal member record is already linked: only a different administrator can change it',
  'set-once: admin A cannot relink themselves');
reset role;
select is((select linked_member_id from public.profiles where id = 'f1111111-1111-4111-8111-111111111111'),
  'fa000000-0000-4000-8000-00000000000a'::uuid, 'A''s link is unchanged');
set local role authenticated;

-- Pending loans, created by admin B on members' behalf (S20 path).
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
insert into _ids
select k, public.admin_create_loan_application(m::uuid, amt, term, 'Fake review fixture')
  from (values
    ('x1', 'fb000000-0000-4000-8000-00000000000b', 2500050::bigint, 6),
    ('x2', 'fb000000-0000-4000-8000-00000000000b', 100000::bigint, 3),
    ('x3', 'fb000000-0000-4000-8000-00000000000b', 100000::bigint, 12),
    ('x4', 'fb000000-0000-4000-8000-00000000000b', 100000::bigint, 7),
    ('x5', 'fb000000-0000-4000-8000-00000000000b', 100000::bigint, 2),
    ('a1', 'fa000000-0000-4000-8000-00000000000a', 900000::bigint, 4),
    ('a2', 'fa000000-0000-4000-8000-00000000000a', 900000::bigint, 4),
    ('a3', 'fa000000-0000-4000-8000-00000000000a', 900000::bigint, 4),
    ('a4', 'fa000000-0000-4000-8000-00000000000a', 900000::bigint, 4),
    ('a5', 'fa000000-0000-4000-8000-00000000000a', 900000::bigint, 4),
    ('a6', 'fa000000-0000-4000-8000-00000000000a', 900000::bigint, 4),
    ('d1', 'fd000000-0000-4000-8000-00000000000d', 300000::bigint, 1),
    ('g1', 'f9000000-0000-4000-8000-000000000009', 300000::bigint, 1)
  ) as v(k, m, amt, term);
set local request.jwt.claims = '';

reset role;
-- Zero-effect snapshot (owner: all rows).
create temporary table _snap on commit drop as
select
  (select coalesce(string_agg(b::text, '|' order by b.account_id), '')
     from public.account_balances b) as balances,
  (select coalesce(string_agg(t::text, '|' order by t.member_id), '')
     from public.member_contribution_totals t) as totals,
  (select count(*) from public.financial_transactions) as ledger_rows,
  (select count(*) from public.contributions) as contribution_rows;


-- ===========================================================================
-- is_self_loan
-- ===========================================================================
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is(public.is_self_loan((select id from _ids where k = 'a1')), true,
  'admin A: a loan of A''s linked member record is a self loan');
select is(public.is_self_loan((select id from _ids where k = 'x1')), false,
  'admin A: member X''s loan is not a self loan');
select is(public.is_self_loan('f0000000-0000-4000-8000-000000000000'), false,
  'unknown loan → false');
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is(public.is_self_loan((select id from _ids where k = 'a1')), false,
  'admin B: A''s loan is not B''s self loan');
set local request.jwt.claims = '{"sub":"f4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select is(public.is_self_loan((select id from _ids where k = 'a1')), true,
  'A''s member login: own member_id path → self loan');
set local request.jwt.claims = '{"sub":"f5555555-5555-4555-8555-555555555555","role":"authenticated"}';
select is(public.is_self_loan((select id from _ids where k = 'd1')), true,
  'admin D: a loan of D''s own member_id is a self loan');

-- ===========================================================================
-- Bounds (admin A on member X's pending loan x2)
-- ===========================================================================
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x2'), null)$$,
  '22004', null, 'principal is required');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x2'), 0)$$,
  '22023', 'the principal must be greater than zero', 'principal 0 refused');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x2'), -1)$$,
  '22023', 'the principal must be greater than zero', 'negative principal refused');
select throws_ok(
  $$select public.approve_loan((select id from _ids where k = 'x2'), 100000000000001)$$,
  '22023', null, 'principal above 1e14 refused');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x2'), 100, '100')$$,
  '22023', null, 'rate 100 refused');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x2'), 100, '-1')$$,
  '22023', null, 'negative rate refused');
select throws_ok(
  $$select public.approve_loan((select id from _ids where k = 'x2'), 100, '5.12345')$$,
  '22023', null, 'a 5-decimal rate is refused (never silently rounded)');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x2'), 100, 'abc')$$,
  '22023', null, 'a non-numeric rate is refused');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x2'), 100, '5e1')$$,
  '22023', null, 'an exponent rate is refused');
select throws_ok(
  $$select public.approve_loan((select id from _ids where k = 'x2'), 100, null, 0)$$,
  '22023', 'the loan term must be between 1 and 120 months', 'term 0 refused');
select throws_ok(
  $$select public.approve_loan((select id from _ids where k = 'x2'), 100, null, 121)$$,
  '22023', 'the loan term must be between 1 and 120 months', 'term 121 refused');
select throws_ok(
  $$select public.approve_loan((select id from _ids where k = 'x2'), 100, null, null,
      repeat('r', 501))$$,
  '22023', 'the remarks must be at most 500 characters', 'remarks > 500 refused');
select throws_ok(
  $$select public.approve_loan('f0000000-0000-4000-8000-000000000000', 100)$$,
  '22023', 'loan not found', 'unknown loan refused');
select is((select status::text from public.loans where id = (select id from _ids where k = 'x2')),
  'pending', 'refused approvals leave the loan pending');

-- ===========================================================================
-- Approve: explicit terms (x1, non-self)
-- ===========================================================================
reset role;
set local request.jwt.claims = '';
update public.system_settings set day_count_convention = 'thirty_day' where id;
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is(public.approve_loan((select id from _ids where k = 'x1'), 2000000, ' 3.5 ', 9, '  ok  '),
  (select id from _ids where k = 'x1'), 'admin A approves x1 with explicit terms');
reset role;
select ok(exists (
  select 1 from public.loans l where l.id = (select id from _ids where k = 'x1')
     and l.status = 'approved' and l.principal_centavos = 2000000
     and l.monthly_rate_percent = 3.5 and l.term_months = 9
     and l.day_count_convention = 'thirty_day'
     and l.reviewed_by = 'f1111111-1111-4111-8111-111111111111'
     and l.reviewed_at is not null and l.review_remarks = 'ok'
     and not l.self_approved
     and l.loan_date is null and l.released_by is null),
  'approved with principal (D5: may differ from requested), rate, term, convention, reviewer, trimmed remarks; not self');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'x1')
     and l.actor_id = 'f1111111-1111-4111-8111-111111111111' and l.actor_role = 'admin'
     and l.old_data ->> 'status' = 'pending' and l.new_data ->> 'status' = 'approved'
     and l.new_data ->> 'self_approved' = 'false'),
  'the approval is audited with actor = admin A');

-- Defaults: rate from settings (D2), term from the application, convention snapshot (D14).
update public.system_settings
   set member_interest_rate_monthly = 4.25, day_count_convention = 'actual_365' where id;
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok(
  $$select public.approve_loan((select id from _ids where k = 'x3'), 100000000000000)$$,
  'the 1e14 principal cap is accepted with default rate and term');
select lives_ok(
  $$select public.approve_loan((select id from _ids where k = 'x5'), 100, '0')$$,
  'a 0% rate is accepted');
reset role;
select ok(exists (
  select 1 from public.loans l where l.id = (select id from _ids where k = 'x3')
     and l.monthly_rate_percent = 4.25 and l.term_months = 12
     and l.day_count_convention = 'actual_365' and l.review_remarks is null),
  'default rate = settings member rate, default term = requested term, convention snapshotted');
update public.system_settings
   set member_interest_rate_monthly = 5, day_count_convention = 'actual_days_in_month' where id;
select ok(exists (
  select 1 from public.loans l where l.id = (select id from _ids where k = 'x3')
     and l.monthly_rate_percent = 4.25 and l.day_count_convention = 'actual_365'),
  'later settings changes never alter an approved loan');
select is((select monthly_rate_percent from public.loans where id = (select id from _ids where k = 'x5')),
  0.0000::numeric, 'rate 0 stored');

-- Non-pending loans cannot be reviewed again.
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x1'), 100)$$,
  '22023', null, 'an approved loan cannot be approved again');
select throws_ok($$select public.reject_loan((select id from _ids where k = 'x1'), 'late')$$,
  '22023', null, 'an approved loan cannot be rejected');

-- ===========================================================================
-- Reject (x4): remarks required
-- ===========================================================================
select throws_ok($$select public.reject_loan((select id from _ids where k = 'x4'), null)$$,
  '22023', 'a reason (remarks) is required to reject a loan', 'null remarks refused');
select throws_ok($$select public.reject_loan((select id from _ids where k = 'x4'), '   ')$$,
  '22023', 'a reason (remarks) is required to reject a loan', 'blank remarks refused');
select throws_ok($$select public.reject_loan((select id from _ids where k = 'x4'), E'\t\n ')$$,
  '22023', 'a reason (remarks) is required to reject a loan', 'whitespace-only remarks refused');
select throws_ok($$select public.reject_loan((select id from _ids where k = 'x4'), repeat('r', 501))$$,
  '22023', 'the remarks must be at most 500 characters', 'remarks > 500 refused');
select is(public.reject_loan((select id from _ids where k = 'x4'), E'  Too risky\n'),
  (select id from _ids where k = 'x4'), 'admin A rejects x4 with remarks');
reset role;
select ok(exists (
  select 1 from public.loans l where l.id = (select id from _ids where k = 'x4')
     and l.status = 'rejected' and l.review_remarks = 'Too risky'
     and l.reviewed_by = 'f1111111-1111-4111-8111-111111111111' and l.reviewed_at is not null
     and l.principal_centavos is null and l.monthly_rate_percent is null
     and not l.self_approved),
  'rejected with trimmed remarks and reviewer, no terms, not self');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'x4')
     and l.actor_id = 'f1111111-1111-4111-8111-111111111111'
     and l.new_data ->> 'status' = 'rejected'),
  'the rejection is audited with actor = admin A');
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.reject_loan((select id from _ids where k = 'x4'), 'again')$$,
  '22023', null, 'a rejected loan cannot be rejected again');
select throws_ok($$select public.approve_loan((select id from _ids where k = 'x4'), 100)$$,
  '22023', null, 'a rejected loan cannot be approved');

-- ===========================================================================
-- D18: self loans (rule OFF) are allowed and flagged
-- ===========================================================================
select lives_ok($$select public.approve_loan((select id from _ids where k = 'a1'), 900000)$$,
  'rule OFF: admin A may approve their own loan');
select lives_ok($$select public.reject_loan((select id from _ids where k = 'a2'), 'Self: withdrawn')$$,
  'rule OFF: admin A may reject their own loan');
set local request.jwt.claims = '{"sub":"f5555555-5555-4555-8555-555555555555","role":"authenticated"}';
select lives_ok($$select public.approve_loan((select id from _ids where k = 'd1'), 300000)$$,
  'admin D approves a loan of D''s own member_id');
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok($$select public.reject_loan((select id from _ids where k = 'g1'), 'Declined')$$,
  'admin A rejects member G''s loan');
reset role;
select is((select self_approved from public.loans where id = (select id from _ids where k = 'a1')),
  true, 'A''s own approved loan is flagged self_approved');
select is((select self_approved from public.loans where id = (select id from _ids where k = 'a2')),
  true, 'A''s own rejected loan is flagged (self-reviewed)');
select is((select self_approved from public.loans where id = (select id from _ids where k = 'd1')),
  true, 'D''s own-member_id loan is flagged self_approved');
select is((select self_approved from public.loan_details where id = (select id from _ids where k = 'a1')),
  true, 'loan_details shows the flag');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'a1')
     and l.actor_id = 'f1111111-1111-4111-8111-111111111111' and l.actor_role = 'admin'
     and l.new_data ->> 'self_approved' = 'true' and l.new_data ->> 'status' = 'approved'
     and 'self_approved' = any (l.changed_fields)),
  'the self-approval is audited: actor = admin A, self_approved = true');

-- The flag is derived from the reviewer, never from input — even for the owner.
update public.loans
   set status = 'approved', principal_centavos = 900000, monthly_rate_percent = 5,
       day_count_convention = 'actual_days_in_month', term_months = 4,
       reviewed_by = 'f1111111-1111-4111-8111-111111111111', reviewed_at = now(),
       self_approved = false
 where id = (select id from _ids where k = 'a3');
select is((select self_approved from public.loans where id = (select id from _ids where k = 'a3')),
  true, 'an owner UPDATE cannot approve a self loan without the flag');

-- Immutable afterwards (every role, incl. the owner). An otherwise VALID transition
-- (approved -> released) proves the S21 guard itself refuses the flag change.
select throws_ok(
  $$update public.loans
       set status = 'released', loan_date = date '2026-12-01', due_date = date '2027-04-01',
           released_by = 'f2222222-2222-4222-8222-222222222222', released_at = now(),
           self_approved = false
     where id = (select id from _ids where k = 'a1')$$,
  '42501', 'loan ' || (select loan_code from public.loans where id = (select id from _ids where k = 'a1'))
    || ' self-approved flag cannot be changed',
  'owner cannot clear self_approved (on a valid approved -> released update)');
select throws_ok(
  $$update public.loans
       set status = 'released', loan_date = date '2026-12-01', due_date = date '2027-09-01',
           released_by = 'f2222222-2222-4222-8222-222222222222', released_at = now(),
           self_approved = true
     where id = (select id from _ids where k = 'x1')$$,
  '42501', 'loan ' || (select loan_code from public.loans where id = (select id from _ids where k = 'x1'))
    || ' self-approved flag cannot be changed',
  'owner cannot set self_approved on a non-self loan (on a valid approved -> released update)');
select throws_ok(
  $$update public.loans set self_approved = false where id = (select id from _ids where k = 'a2')$$,
  null, null, 'owner cannot clear the flag on a rejected loan');
select throws_ok(
  $$update public.loans set self_approved = true where id = (select id from _ids where k = 'x2')$$,
  null, null, 'owner cannot flag a pending loan');
select is((select string_agg(self_approved::text, ',' order by k) from public.loans l
             join _ids i on i.id = l.id where i.k in ('a1', 'a2', 'x1', 'x2')),
  'true,true,false,false', 'flags unchanged after the refused updates');
select throws_ok(
  $$insert into public.loans (application_id, member_id, self_approved)
    select l.application_id, l.member_id, true from public.loans l
     where l.id = (select id from _ids where k = 'x2')$$,
  '42501', 'a new loan cannot be marked self-approved', 'a loan cannot be inserted flagged');

-- The link cannot be moved away while the linked member has a pending/approved loan.
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111', null)$$,
  '42501', null, 'admin A cannot unlink (never cleared)');
select throws_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111',
      'fe000000-0000-4000-8000-00000000000e')$$,
  '42501', null, 'admin A cannot relink themselves (set-once)');
select lives_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111',
      'fa000000-0000-4000-8000-00000000000a')$$,
  'setting the same link again is a no-op');

-- ===========================================================================
-- D18: rule ON — a different admin must review an admin's loan
-- ===========================================================================
select lives_ok(
  $$update public.system_settings set require_second_admin_for_admin_loans = true where id$$,
  'admin A turns the rule ON');
reset role;
select is((select require_second_admin_for_admin_loans from public.system_settings), true,
  'the rule is ON');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.system_settings' and l.action = 'UPDATE'
     and l.actor_id = 'f1111111-1111-4111-8111-111111111111'
     and 'require_second_admin_for_admin_loans' = any (l.changed_fields)),
  'the setting change is audited with actor = admin A');

set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.approve_loan((select id from _ids where k = 'a4'), 900000)$$,
  '42501', null, 'rule ON: admin A cannot approve their own loan');
select throws_ok($$select public.reject_loan((select id from _ids where k = 'a5'), 'Self')$$,
  '42501', null, 'rule ON: admin A cannot reject their own loan');
select lives_ok($$select public.approve_loan((select id from _ids where k = 'x2'), 100000)$$,
  'rule ON: admin A may still approve a non-self loan');
set local request.jwt.claims = '{"sub":"f4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select throws_ok($$select public.approve_loan((select id from _ids where k = 'a4'), 900000)$$,
  '42501', 'only administrators can approve loans',
  'A''s member login cannot approve either');
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select lives_ok($$select public.approve_loan((select id from _ids where k = 'a4'), 900000)$$,
  'rule ON: a different admin (B) approves A''s loan');
select lives_ok($$select public.reject_loan((select id from _ids where k = 'a5'), 'Declined by B')$$,
  'rule ON: a different admin (B) rejects A''s loan');
reset role;
select ok(exists (
  select 1 from public.loans l where l.id = (select id from _ids where k = 'a4')
     and l.status = 'approved' and not l.self_approved
     and l.reviewed_by = 'f2222222-2222-4222-8222-222222222222'),
  'B''s approval of A''s loan is not self-approved');
select ok(exists (
  select 1 from public.loans l where l.id = (select id from _ids where k = 'a5')
     and l.status = 'rejected' and not l.self_approved
     and l.reviewed_by = 'f2222222-2222-4222-8222-222222222222'),
  'B''s rejection of A''s loan is not self-reviewed');
-- Defence in depth: the trigger refuses a self review for every role while the rule is ON.
select throws_ok(
  $$update public.loans
       set status = 'approved', principal_centavos = 900000, monthly_rate_percent = 5,
           day_count_convention = 'actual_days_in_month', term_months = 4,
           reviewed_by = 'f1111111-1111-4111-8111-111111111111', reviewed_at = now()
     where id = (select id from _ids where k = 'a6')$$,
  '42501', null, 'rule ON: even an owner UPDATE cannot self-approve');
select is((select status::text from public.loans where id = (select id from _ids where k = 'a6')),
  'pending', 'the refused loan stays pending');

-- ===========================================================================
-- D18: mandatory link, set-once, link guard on the target
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"f6666666-6666-4666-8666-666666666666","role":"authenticated"}';
select throws_ok($$select public.approve_loan((select id from _ids where k = 'a6'), 900000)$$,
  '42501', 'link your personal member record in Settings before reviewing loans',
  'an unlinked admin cannot approve');
select throws_ok($$select public.reject_loan((select id from _ids where k = 'a6'), 'no')$$,
  '42501', 'link your personal member record in Settings before reviewing loans',
  'an unlinked admin cannot reject');
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select lives_ok(
  $$select public.set_admin_member_link('f6666666-6666-4666-8666-666666666666',
      'fe000000-0000-4000-8000-00000000000e')$$,
  'a different admin (B) may set admin E''s link');
set local request.jwt.claims = '{"sub":"f6666666-6666-4666-8666-666666666666","role":"authenticated"}';
select throws_ok(
  $$select public.set_admin_member_link('f6666666-6666-4666-8666-666666666666',
      'f8000000-0000-4000-8000-000000000008')$$,
  '42501', null, 'admin E cannot relink themselves');
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select lives_ok(
  $$select public.set_admin_member_link('f6666666-6666-4666-8666-666666666666',
      'f8000000-0000-4000-8000-000000000008')$$,
  'a different admin (B) may relink admin E');
select throws_ok(
  $$select public.set_admin_member_link('f6666666-6666-4666-8666-666666666666',
      'fb000000-0000-4000-8000-00000000000b')$$,
  '42501', 'that member record has an open loan or a loan reviewed by this administrator: it cannot be linked',
  'link guard: a member with an open loan cannot be linked');
select throws_ok(
  $$select public.set_admin_member_link('f1111111-1111-4111-8111-111111111111',
      'f9000000-0000-4000-8000-000000000009')$$,
  '42501', 'that member record has an open loan or a loan reviewed by this administrator: it cannot be linked',
  'link guard: a member with a loan reviewed by that admin cannot be linked to them');
select lives_ok(
  $$select public.set_admin_member_link('f6666666-6666-4666-8666-666666666666',
      'f9000000-0000-4000-8000-000000000009')$$,
  'a member whose only loan is terminal and reviewed by someone else may be linked');
select throws_ok(
  $$select public.set_admin_member_link('f6666666-6666-4666-8666-666666666666', null)$$,
  '42501', null, 'no admin may clear a link');
reset role;
select is((select linked_member_id from public.profiles where id = 'f6666666-6666-4666-8666-666666666666'),
  'f9000000-0000-4000-8000-000000000009'::uuid, 'E''s link is G after the different-admin relinks');

-- Auditor's bypass, step 3: even if A were unlinked (forced by the owner here), the review fails.
update public.profiles set linked_member_id = null where id = 'f1111111-1111-4111-8111-111111111111';
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.approve_loan((select id from _ids where k = 'a6'), 900000)$$,
  '42501', 'link your personal member record in Settings before reviewing loans',
  'bypass step 3: an unlinked admin A cannot approve their own loan');
reset role;
update public.profiles set linked_member_id = 'fa000000-0000-4000-8000-00000000000a'
 where id = 'f1111111-1111-4111-8111-111111111111';

-- ===========================================================================
-- Zero money effect; audit coverage
-- ===========================================================================
set local request.jwt.claims = '';
select is(
  (select coalesce(string_agg(b::text, '|' order by b.account_id), '')
     from public.account_balances b),
  (select balances from _snap), 'account_balances identical after approvals/rejections');
select is(
  (select coalesce(string_agg(t::text, '|' order by t.member_id), '')
     from public.member_contribution_totals t),
  (select totals from _snap), 'member contribution totals identical');
select is((select count(*) from public.financial_transactions), (select ledger_rows from _snap),
  'no ledger row created by loan review');
select is((select count(*) from public.contributions), (select contribution_rows from _snap),
  'no contribution row created by loan review');
select is(
  (select count(*)::int from public.loans l
    where l.id in (select id from _ids) and l.status <> 'pending'
      and not exists (
        select 1 from public.audit_logs a
         where a.table_name = 'public.loans' and a.action = 'UPDATE'
           and a.record_id = l.id::text and a.old_data ->> 'status' = 'pending'
           and a.new_data ->> 'status' = l.status::text)),
  0, 'every reviewed loan has its review audit row');
select is(
  (select count(*)::int from public.loans l where l.id in (select id from _ids)
      and l.status <> 'pending'),
  12, 'twelve fixture loans were reviewed');

-- Members still see only their own loans (and the flag on them).
set local role authenticated;
set local request.jwt.claims = '{"sub":"f4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select is((select count(*)::int from public.loan_details
            where member_id <> 'fa000000-0000-4000-8000-00000000000a'), 0,
  'A''s member login reads only A''s personal loans');
select is((select count(*)::int from public.loan_details where self_approved), 3,
  'A''s member login sees the flag on its self-reviewed loans (a1, a2, a3)');
reset role;

select * from finish();
rollback;
