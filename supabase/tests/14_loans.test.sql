-- S20 · Loan application + loan status machine.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end. The LA-/LN- code sequences only lose numbers (gaps); no setval.
begin;

select plan(198);

-- ===========================================================================
-- Structure
-- ===========================================================================
select has_type('public', 'loan_status', 'loan_status type exists');
select enum_has_labels('public', 'loan_status',
  array['pending', 'approved', 'released', 'active', 'partially_paid', 'fully_paid', 'overdue',
        'rejected'],
  'loan_status has the M4 statuses in order');
select has_table('public', 'loan_applications', 'loan_applications exists');
select has_table('public', 'loans', 'loans exists');
select has_view('public', 'loan_details', 'loan_details view exists');
select columns_are('public', 'loan_applications',
  array['id', 'application_code', 'member_id', 'requested_amount_centavos',
        'requested_term_months', 'purpose', 'submitted_by', 'submitted_by_admin', 'submitted_at'],
  'loan_applications columns');
select columns_are('public', 'loans',
  array['id', 'loan_code', 'application_id', 'member_id', 'status', 'principal_centavos',
        'monthly_rate_percent', 'day_count_convention', 'term_months', 'loan_date', 'due_date',
        'reviewed_by', 'reviewed_at', 'review_remarks', 'released_by', 'released_at',
        'created_at', 'updated_at', 'self_approved',  -- self_approved: S21 (D18)
        'self_released'],  -- self_released: S22 (D18)
  'loans columns');
select col_type_is('public', 'loan_applications', 'requested_amount_centavos', 'bigint',
  'requested amount is bigint centavos (D1)');
select col_type_is('public', 'loans', 'principal_centavos', 'bigint',
  'principal is bigint centavos (D1)');
select col_type_is('public', 'loans', 'monthly_rate_percent', 'numeric(7,4)',
  'monthly rate is numeric(7,4)');
select col_type_is('public', 'loans', 'status', 'loan_status', 'loans.status is loan_status');
select col_default_is('public', 'loans', 'status', 'pending', 'loan status defaults to pending');
select col_default_is('public', 'loan_applications', 'submitted_by_admin', 'false',
  'submitted_by_admin defaults to false');
select col_is_null('public', 'loans', 'principal_centavos', 'principal is null until approval');
select col_is_unique('public', 'loans', 'application_id', 'one loan per application');
select col_is_unique('public', 'loans', 'loan_code', 'loan_code unique');
select col_is_unique('public', 'loan_applications', 'application_code', 'application_code unique');
select fk_ok('public', 'loans', 'application_id', 'public', 'loan_applications', 'id',
  'loans.application_id references loan_applications');
select fk_ok('public', 'loans', 'member_id', 'public', 'members', 'id',
  'loans.member_id references members');
select fk_ok('public', 'loan_applications', 'member_id', 'public', 'members', 'id',
  'loan_applications.member_id references members');
select ok((select relrowsecurity from pg_class where oid = 'public.loan_applications'::regclass),
  'RLS enabled on loan_applications');
select ok((select relrowsecurity from pg_class where oid = 'public.loans'::regclass),
  'RLS enabled on loans');
select ok((select reloptions @> array['security_invoker=true'] from pg_class
            where oid = 'public.loan_details'::regclass),
  'loan_details is security_invoker');
select has_trigger('public', 'loan_applications', 'audit_log_change',
  'loan_applications are audited');
select has_trigger('public', 'loans', 'audit_log_change', 'loans are audited');

select is_definer('public', 'submit_loan_application', array['bigint', 'integer', 'text'],
  'submit_loan_application is SECURITY DEFINER');
select is_definer('public', 'admin_create_loan_application',
  array['uuid', 'bigint', 'integer', 'text'], 'admin_create_loan_application is SECURITY DEFINER');
select ok((select proconfig @> array['search_path=""'] from pg_proc
            where oid = 'public.submit_loan_application(bigint, integer, text)'::regprocedure),
  'submit_loan_application pins search_path to empty');
select ok((select proconfig @> array['search_path=""'] from pg_proc
            where oid = 'public.admin_create_loan_application(uuid, bigint, integer, text)'::regprocedure),
  'admin_create_loan_application pins search_path to empty');
select ok(has_function_privilege('authenticated',
  'public.submit_loan_application(bigint, integer, text)', 'execute'),
  'authenticated may execute submit_loan_application');
select ok(has_function_privilege('authenticated',
  'public.admin_create_loan_application(uuid, bigint, integer, text)', 'execute'),
  'authenticated may execute admin_create_loan_application (admin check inside)');
select ok(not has_function_privilege('anon',
  'public.submit_loan_application(bigint, integer, text)', 'execute')
  and not has_function_privilege('anon',
  'public.admin_create_loan_application(uuid, bigint, integer, text)', 'execute'),
  'anon may not execute either function');
select ok(not has_function_privilege('service_role',
  'public.submit_loan_application(bigint, integer, text)', 'execute')
  and not has_function_privilege('service_role',
  'public.admin_create_loan_application(uuid, bigint, integer, text)', 'execute'),
  'service_role may not execute either function');
select ok(not has_function_privilege('authenticated',
  'public.create_loan_application_record(uuid, bigint, integer, text, uuid, boolean)', 'execute'),
  'the internal creation path is not callable by authenticated');
select ok(not has_table_privilege('authenticated', 'public.loan_applications',
  'insert, update, delete, truncate')
  and not has_table_privilege('authenticated', 'public.loans', 'insert, update, delete, truncate'),
  'authenticated has no direct write on applications/loans');
select ok(not has_table_privilege('service_role', 'public.loan_applications',
  'insert, update, delete, truncate')
  and not has_table_privilege('service_role', 'public.loans', 'insert, update, delete, truncate'),
  'service_role has no direct write on applications/loans');
select ok(not has_table_privilege('anon', 'public.loan_applications', 'select')
  and not has_table_privilege('anon', 'public.loans', 'select')
  and not has_table_privilege('anon', 'public.loan_details', 'select'),
  'anon cannot select applications, loans or loan_details');
select ok(not has_sequence_privilege('authenticated', 'public.loan_code_seq', 'usage')
  and not has_sequence_privilege('authenticated', 'public.loan_application_code_seq', 'usage'),
  'authenticated cannot use the LA-/LN- code sequences');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('e1111111-1111-4111-8111-111111111111', 'ln.admin@example.test'),
  ('e2222222-2222-4222-8222-222222222222', 'ln.member.a@example.test'),
  ('e3333333-3333-4333-8333-333333333333', 'ln.member.b@example.test'),
  ('e4444444-4444-4444-8444-444444444444', 'ln.member.s@example.test'),
  ('e5555555-5555-4555-8555-555555555555', 'ln.member.i@example.test'),
  ('e6666666-6666-4666-8666-666666666666', 'ln.nobody@example.test');
update public.profiles set role = 'admin' where id = 'e1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status) values
  ('ea000000-0000-4000-8000-00000000000a', 'LNA-9000001', 'Fake Loan Member A', 'active'),
  ('eb000000-0000-4000-8000-00000000000b', 'LNB-9000002', 'Fake Loan Member B', 'active'),
  ('ec000000-0000-4000-8000-00000000000c', 'LNS-9000003', 'Fake Loan Suspended', 'suspended'),
  ('ed000000-0000-4000-8000-00000000000d', 'LNI-9000004', 'Fake Loan Inactive', 'inactive');
update public.profiles set member_id = 'ea000000-0000-4000-8000-00000000000a'
 where id = 'e2222222-2222-4222-8222-222222222222';
update public.profiles set member_id = 'eb000000-0000-4000-8000-00000000000b'
 where id = 'e3333333-3333-4333-8333-333333333333';
update public.profiles set member_id = 'ec000000-0000-4000-8000-00000000000c'
 where id = 'e4444444-4444-4444-8444-444444444444';
update public.profiles set member_id = 'ed000000-0000-4000-8000-00000000000d'
 where id = 'e5555555-5555-4555-8555-555555555555';

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon, service_role;

-- Zero-effect snapshot: balances, member totals, ledger and contributions (owner: all rows).
create temporary table _snap on commit drop as
select
  (select coalesce(string_agg(b::text, '|' order by b.account_id), '')
     from public.account_balances b) as balances,
  (select coalesce(string_agg(t::text, '|' order by t.member_id), '')
     from public.member_contribution_totals t) as totals,
  (select count(*) from public.financial_transactions) as ledger_rows,
  (select count(*) from public.contributions) as contribution_rows;

-- ===========================================================================
-- Member A applies
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e2222222-2222-4222-8222-222222222222","role":"authenticated"}';

select lives_ok(
  $$insert into _ids select 'a1', public.submit_loan_application(2500050, 6, '  Fake capital  ')$$,
  'member A applies for a loan');
select ok(exists (
  select 1 from public.loans l join public.loan_applications a on a.id = l.application_id
   where l.id = (select id from _ids where k = 'a1')
     and l.status = 'pending'
     and l.member_id = 'ea000000-0000-4000-8000-00000000000a'
     and a.member_id = 'ea000000-0000-4000-8000-00000000000a'
     and a.requested_amount_centavos = 2500050 and a.requested_term_months = 6
     and a.purpose = 'Fake capital'
     and a.submitted_by = 'e2222222-2222-4222-8222-222222222222'
     and not a.submitted_by_admin
     and l.loan_code ~ '^LN-[0-9]{6}$' and a.application_code ~ '^LA-[0-9]{6}$'),
  'a pending loan with A''s own member_id, trimmed purpose, LA-/LN- codes');
select ok(exists (
  select 1 from public.loans l where l.id = (select id from _ids where k = 'a1')
     and l.principal_centavos is null and l.monthly_rate_percent is null
     and l.day_count_convention is null and l.term_months is null and l.loan_date is null
     and l.due_date is null and l.reviewed_by is null and l.released_by is null),
  'approval and release fields are empty on a pending loan');
-- D5: no amount limit (beyond the 1e14 sanity cap) and no count limit.
select lives_ok(
  $$insert into _ids select 'a2', public.submit_loan_application(100000000000000, 120, 'Big')$$,
  'the 1e14 cap and a 120-month term are accepted (D5: no loan limits)');
select lives_ok(
  $$insert into _ids select 'a3', public.submit_loan_application(1, 1, 'x')$$,
  'a third open application is accepted (D5: no count limit), 1 centavo, 1 month');
select ok((select count(*) from public.loan_details ld
            where ld.id = (select id from _ids where k = 'a1')
              and ld.interest_method = 'daily_outstanding'
              and ld.borrower_name = 'Fake Loan Member A'
              and ld.member_code = 'LNA-9000001'
              and ld.requested_amount_centavos = 2500050
              and not ld.submitted_by_admin) = 1,
  'loan_details shows borrower, request and interest_method = daily_outstanding');

-- The borrower can never be chosen by a member.
select throws_ok(
  $$select public.submit_loan_application(
      p_member_id => 'eb000000-0000-4000-8000-00000000000b'::uuid,
      p_amount_centavos => 100, p_term_months => 1, p_purpose => 'x')$$,
  '42883', null, 'submit has no member parameter (another member id cannot be passed)');
select throws_ok(
  $$select public.admin_create_loan_application('eb000000-0000-4000-8000-00000000000b', 100, 1,
      'x')$$,
  '42501', null, 'a member cannot use the admin path to apply for another member');
select throws_ok(
  $$select public.admin_create_loan_application('ea000000-0000-4000-8000-00000000000a', 100, 1,
      'x')$$,
  '42501', null, 'a member cannot use the admin path even for themselves');
select throws_ok(
  $$insert into public.loan_applications
      (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
    values ('eb000000-0000-4000-8000-00000000000b', 100, 1, 'x',
            'e2222222-2222-4222-8222-222222222222')$$,
  '42501', null, 'member cannot INSERT an application directly');
select throws_ok(
  $$insert into public.loans (application_id, member_id)
    values ((select application_id from public.loans limit 1),
            'ea000000-0000-4000-8000-00000000000a')$$,
  '42501', null, 'member cannot INSERT a loan directly');
select throws_ok(
  $$update public.loans set status = 'approved' where id = (select id from _ids where k = 'a1')$$,
  '42501', null, 'member cannot UPDATE their loan');
select throws_ok(
  $$delete from public.loans where id = (select id from _ids where k = 'a1')$$,
  '42501', null, 'member cannot DELETE their loan');
select throws_ok(
  $$delete from public.loan_applications$$,
  '42501', null, 'member cannot DELETE applications');

-- Bounds
select throws_ok($$select public.submit_loan_application(0, 6, 'x')$$,
  '22023', null, 'amount 0 rejected');
select throws_ok($$select public.submit_loan_application(-100, 6, 'x')$$,
  '22023', null, 'negative amount rejected');
select throws_ok($$select public.submit_loan_application(100000000000001, 6, 'x')$$,
  '22023', null, 'amount over the 1e14 cap rejected');
select throws_ok($$select public.submit_loan_application(null, 6, 'x')$$,
  '22004', null, 'missing amount rejected');
select throws_ok($$select public.submit_loan_application(100, 0, 'x')$$,
  '22023', null, 'term 0 rejected');
select throws_ok($$select public.submit_loan_application(100, 121, 'x')$$,
  '22023', null, 'term 121 rejected');
select throws_ok($$select public.submit_loan_application(100, null, 'x')$$,
  '22004', null, 'missing term rejected');
select throws_ok($$select public.submit_loan_application(100, 6, null)$$,
  '22004', null, 'missing purpose rejected');
select throws_ok($$select public.submit_loan_application(100, 6, E'  \t ')$$,
  '22023', null, 'whitespace-only purpose rejected');
select throws_ok($$select public.submit_loan_application(100, 6, repeat('x', 501))$$,
  '22023', null, 'purpose over 500 characters rejected');
select lives_ok(
  $$insert into _ids select 'a4', public.submit_loan_application(100, 6, repeat('y', 500))$$,
  'a 500-character purpose is accepted');

select is((select count(*)::int from public.loans
            where member_id = 'ea000000-0000-4000-8000-00000000000a'), 4,
  'member A reads own 4 loans');
select is((select count(*)::int from public.loan_applications
            where member_id = 'ea000000-0000-4000-8000-00000000000a'), 4,
  'member A reads own 4 applications');

-- ===========================================================================
-- Member B
-- ===========================================================================
set local request.jwt.claims = '{"sub":"e3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select is((select count(*)::int from public.loans
            where member_id = 'ea000000-0000-4000-8000-00000000000a'), 0,
  'member B cannot read A''s loans');
select is((select count(*)::int from public.loans where id = (select id from _ids where k = 'a1')),
  0, 'member B cannot read A''s loan by id');
select is((select count(*)::int from public.loan_applications
            where member_id = 'ea000000-0000-4000-8000-00000000000a'), 0,
  'member B cannot read A''s applications');
select is((select count(*)::int from public.loan_details
            where member_id = 'ea000000-0000-4000-8000-00000000000a'), 0,
  'member B cannot read A''s loan_details');
select lives_ok(
  $$insert into _ids select 'b1', public.submit_loan_application(500000, 3, 'Fake fees')$$,
  'member B applies');
select is((select array_agg(distinct member_id) from public.loans),
  array['eb000000-0000-4000-8000-00000000000b'::uuid], 'member B sees only own loans');
select is((select array_agg(distinct member_id) from public.loan_details),
  array['eb000000-0000-4000-8000-00000000000b'::uuid], 'member B sees only own loan_details');

-- Member A still sees only their own.
set local request.jwt.claims = '{"sub":"e2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is((select count(*)::int from public.loan_details
            where member_id <> 'ea000000-0000-4000-8000-00000000000a'), 0,
  'member A reads no one else''s loan_details');
select is((select count(*)::int from public.loan_applications
            where member_id <> 'ea000000-0000-4000-8000-00000000000a'), 0,
  'member A reads no one else''s applications');

-- ===========================================================================
-- Non-active / non-member callers (D16: members only; active only)
-- ===========================================================================
set local request.jwt.claims = '{"sub":"e4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select throws_ok($$select public.submit_loan_application(100, 6, 'x')$$,
  '42501', null, 'a suspended member cannot apply');
set local request.jwt.claims = '{"sub":"e5555555-5555-4555-8555-555555555555","role":"authenticated"}';
select throws_ok($$select public.submit_loan_application(100, 6, 'x')$$,
  '42501', null, 'an inactive member cannot apply');
set local request.jwt.claims = '{"sub":"e6666666-6666-4666-8666-666666666666","role":"authenticated"}';
select throws_ok($$select public.submit_loan_application(100, 6, 'x')$$,
  '42501', null, 'a user without a member record cannot apply (no non-member borrowers, D16)');
select is((select count(*)::int from public.loans), 0,
  'a user without a member record reads no loans');

-- ===========================================================================
-- Admin
-- ===========================================================================
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.submit_loan_application(100, 6, 'x')$$,
  '42501', null, 'an admin without a member record cannot use the member path');
select lives_ok(
  $$insert into _ids select 'adm1', public.admin_create_loan_application(
      'eb000000-0000-4000-8000-00000000000b', 750025, 12, ' Entered by treasurer ')$$,
  'admin creates an application on member B''s behalf');
select ok(exists (
  select 1 from public.loan_details ld join public.loan_applications a on a.id = ld.application_id
   where ld.id = (select id from _ids where k = 'adm1')
     and ld.status = 'pending' and ld.member_id = 'eb000000-0000-4000-8000-00000000000b'
     and ld.submitted_by_admin and a.submitted_by = 'e1111111-1111-4111-8111-111111111111'
     and ld.requested_amount_centavos = 750025 and ld.requested_term_months = 12
     and ld.purpose = 'Entered by treasurer'),
  'admin-created: pending, member B, submitted_by_admin = true, submitted_by = admin');
select throws_ok(
  $$select public.admin_create_loan_application('ed000000-0000-4000-8000-00000000000d', 100, 6,
      'x')$$,
  '42501', null, 'admin cannot create an application for an inactive member');
select throws_ok(
  $$select public.admin_create_loan_application('ec000000-0000-4000-8000-00000000000c', 100, 6,
      'x')$$,
  '42501', null, 'admin cannot create an application for a suspended member');
select throws_ok(
  $$select public.admin_create_loan_application('ee000000-0000-4000-8000-0000000000ee', 100, 6,
      'x')$$,
  '22023', null, 'admin cannot create an application for an unknown member');
select throws_ok(
  $$select public.admin_create_loan_application(null, 100, 6, 'x')$$,
  '22004', null, 'the member is required on the admin path');
select throws_ok(
  $$select public.admin_create_loan_application('eb000000-0000-4000-8000-00000000000b', 0, 6,
      'x')$$,
  '22023', null, 'the admin path validates the amount too');
select is((select count(*)::int from public.loans where id in (select id from _ids)), 6,
  'admin reads all 6 loans');
select is((select count(*)::int from public.loan_details where id in (select id from _ids)), 6,
  'admin reads all 6 loan_details rows');
select throws_ok(
  $$update public.loans set status = 'rejected' where id = (select id from _ids where k = 'b1')$$,
  '42501', null, 'admin cannot UPDATE loans directly (review arrives in S21 via a function)');
reset role;

-- anon
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select public.submit_loan_application(100, 6, 'x')$$,
  '42501', null, 'anon cannot apply');
select throws_ok(
  $$select public.admin_create_loan_application('ea000000-0000-4000-8000-00000000000a', 100, 6,
      'x')$$,
  '42501', null, 'anon cannot use the admin path');
select throws_ok($$select count(*) from public.loans$$, '42501', null, 'anon cannot read loans');
select throws_ok($$select count(*) from public.loan_applications$$,
  '42501', null, 'anon cannot read applications');
select throws_ok($$select count(*) from public.loan_details$$,
  '42501', null, 'anon cannot read loan_details');
reset role;

-- service_role
set local role service_role;
select throws_ok(
  $$insert into public.loan_applications
      (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
    values ('ea000000-0000-4000-8000-00000000000a', 100, 1, 'x',
            'e2222222-2222-4222-8222-222222222222')$$,
  '42501', null, 'service_role cannot INSERT applications');
select throws_ok($$delete from public.loans$$, '42501', null, 'service_role cannot DELETE loans');
select throws_ok($$select public.submit_loan_application(100, 6, 'x')$$,
  '42501', null, 'service_role cannot call submit_loan_application');
reset role;

-- ===========================================================================
-- Zero balance effect (as the owner: every row visible)
-- ===========================================================================
set local request.jwt.claims = '';
select is(
  (select coalesce(string_agg(b::text, '|' order by b.account_id), '')
     from public.account_balances b),
  (select balances from _snap), 'account_balances identical after applications');
select is(
  (select coalesce(string_agg(t::text, '|' order by t.member_id), '')
     from public.member_contribution_totals t),
  (select totals from _snap), 'member_contribution_totals identical after applications');
select is((select count(*) from public.financial_transactions), (select ledger_rows from _snap),
  'no ledger row created by loan applications');
select is((select count(*) from public.contributions), (select contribution_rows from _snap),
  'no contributions row created by loan applications');
select is((select count(*)::int from public.loans
            where id in (select id from _ids) and status = 'pending'), 6,
  'all 6 loans are pending');

-- ===========================================================================
-- Owner-level guards (BEFORE triggers apply to every role)
-- ===========================================================================
select throws_ok(
  $$with a as (
      insert into public.loan_applications
        (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
      values ('ea000000-0000-4000-8000-00000000000a', 100, 1, 'x',
              'e2222222-2222-4222-8222-222222222222')
      returning id)
    insert into public.loans (application_id, member_id, status)
    select id, 'ea000000-0000-4000-8000-00000000000a', 'approved' from a$$,
  '42501', null, 'even the owner cannot insert a non-pending loan');
select throws_ok(
  $$with a as (
      insert into public.loan_applications
        (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
      values ('ea000000-0000-4000-8000-00000000000a', 100, 1, 'x',
              'e2222222-2222-4222-8222-222222222222')
      returning id)
    insert into public.loans (application_id, member_id)
    select id, 'eb000000-0000-4000-8000-00000000000b' from a$$,
  '23514', null, 'a loan must belong to the member of its application');
select throws_ok(
  $$insert into public.loans (application_id, member_id)
    select application_id, member_id from public.loans
     where id = (select id from _ids where k = 'a1')$$,
  '23505', null, 'an application cannot have a second loan');
select throws_ok(
  $$insert into public.loan_applications
      (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
    values ('ea000000-0000-4000-8000-00000000000a', 100, 1, 'x',
            'e3333333-3333-4333-8333-333333333333')$$,
  '42501', null, 'a member-submitted application must come from that member''s own profile');
select throws_ok(
  $$insert into public.loan_applications
      (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by,
       submitted_by_admin)
    values ('ea000000-0000-4000-8000-00000000000a', 100, 1, 'x',
            'e3333333-3333-4333-8333-333333333333', true)$$,
  '42501', null, 'an admin-submitted application must come from an admin');
select throws_ok(
  $$insert into public.loan_applications
      (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
    values ('ea000000-0000-4000-8000-00000000000a', 100, 1, E' \t\n ',
            'e2222222-2222-4222-8222-222222222222')$$,
  '23514', null, 'table check: purpose must not be blank');
select throws_ok(
  $$insert into public.loan_applications
      (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
    values ('ea000000-0000-4000-8000-00000000000a', 100000000000001, 1, 'x',
            'e2222222-2222-4222-8222-222222222222')$$,
  '23514', null, 'table check: requested amount cap');
set constraints public.loan_applications_have_loan immediate;
select throws_ok(
  $$insert into public.loan_applications
      (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
    values ('ea000000-0000-4000-8000-00000000000a', 100, 1, 'x',
            'e2222222-2222-4222-8222-222222222222')$$,
  '23514', null, 'an application without its loan is rejected (atomic application + loan)');
set constraints public.loan_applications_have_loan deferred;
select throws_ok(
  $$update public.loan_applications set requested_amount_centavos = 999
     where id = (select application_id from public.loans
                  where id = (select id from _ids where k = 'a1'))$$,
  '42501', null, 'owner cannot change an application');
select throws_ok(
  $$delete from public.loan_applications
     where id = (select application_id from public.loans
                  where id = (select id from _ids where k = 'a1'))$$,
  '42501', null, 'owner cannot delete an application');
select throws_ok($$truncate public.loan_applications cascade$$,
  '42501', null, 'owner cannot truncate applications');
select throws_ok($$delete from public.loans where id = (select id from _ids where k = 'a1')$$,
  '42501', null, 'owner cannot delete a loan');
-- cascade: since S22 loan_reminder_schedule / loan_state reference loans (FK check precedes triggers)
select throws_ok($$truncate public.loans cascade$$, '42501', null, 'owner cannot truncate loans');

-- ===========================================================================
-- Status machine (table-driven; owner level, so only the trigger can refuse)
-- ===========================================================================
-- A fresh application + pending loan for member A.
create function pg_temp.new_loan()
returns uuid
language plpgsql
as $$
declare
  v_app uuid;
  v_loan uuid;
begin
  insert into public.loan_applications
    (member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by)
  values ('ea000000-0000-4000-8000-00000000000a', 100000, 6, 'Fake transition probe',
          'e2222222-2222-4222-8222-222222222222')
  returning id into v_app;
  insert into public.loans (application_id, member_id)
  values (v_app, 'ea000000-0000-4000-8000-00000000000a')
  returning id into v_loan;
  return v_loan;
end;
$$;

-- Moves a loan to p_to, filling the fields that status requires (as S21/S22 will).
create function pg_temp.move(p_id uuid, p_to public.loan_status)
returns void
language plpgsql
as $$
begin
  update public.loans set
    status = p_to,
    principal_centavos = case when p_to = 'approved' then 100000 else principal_centavos end,
    monthly_rate_percent = case when p_to = 'approved' then 5 else monthly_rate_percent end,
    day_count_convention = case when p_to = 'approved' then 'actual_days_in_month'
                                else day_count_convention end,
    term_months = case when p_to = 'approved' then 6 else term_months end,
    reviewed_by = case when p_to in ('approved', 'rejected')
                       then 'e1111111-1111-4111-8111-111111111111'::uuid else reviewed_by end,
    reviewed_at = case when p_to in ('approved', 'rejected') then now() else reviewed_at end,
    review_remarks = case when p_to = 'rejected' then 'Fake reason' else review_remarks end,
    loan_date = case when p_to = 'released' then date '2026-05-01' else loan_date end,
    due_date = case when p_to = 'released' then date '2026-11-01' else due_date end,
    released_by = case when p_to = 'released'
                       then 'e1111111-1111-4111-8111-111111111111'::uuid else released_by end,
    released_at = case when p_to = 'released' then now() else released_at end
  where id = p_id;
end;
$$;

-- A fresh loan walked to p_status along the canonical path.
create function pg_temp.loan_in(p_status public.loan_status)
returns uuid
language plpgsql
as $$
declare
  v_id uuid := pg_temp.new_loan();
  v_step public.loan_status;
begin
  foreach v_step in array (case p_status
      when 'pending' then array[]::public.loan_status[]
      when 'approved' then array['approved']::public.loan_status[]
      when 'rejected' then array['rejected']::public.loan_status[]
      when 'released' then array['approved', 'released']::public.loan_status[]
      when 'active' then array['approved', 'released', 'active']::public.loan_status[]
      else array['approved', 'released', 'active', p_status]::public.loan_status[]
    end)
  loop
    perform pg_temp.move(v_id, v_step);
  end loop;
  if (select status from public.loans where id = v_id) <> p_status then
    raise exception 'fixture did not reach %', p_status;
  end if;
  return v_id;
end;
$$;

-- 'ok' when the transition succeeds, 'invalid' when the status machine refuses it.
create function pg_temp.try_move(p_from public.loan_status, p_to public.loan_status)
returns text
language plpgsql
as $$
declare
  v_id uuid := pg_temp.loan_in(p_from);
begin
  begin
    perform pg_temp.move(v_id, p_to);
  exception when others then
    if sqlstate = '23514' and sqlerrm like 'invalid loan status transition%' then
      return 'invalid';
    end if;
    return sqlstate || ': ' || sqlerrm;
  end;
  if (select status from public.loans where id = v_id) <> p_to then
    return 'not moved';
  end if;
  return 'ok';
end;
$$;

-- The expected machine, written out independently of the implementation.
create temporary table _allowed (f public.loan_status, t public.loan_status) on commit drop;
insert into _allowed values
  ('pending', 'approved'), ('pending', 'rejected'),
  ('approved', 'released'),
  ('released', 'active'),
  ('active', 'partially_paid'), ('active', 'fully_paid'), ('active', 'overdue'),
  ('partially_paid', 'partially_paid'), ('partially_paid', 'fully_paid'),
  ('partially_paid', 'overdue'),
  ('overdue', 'partially_paid'), ('overdue', 'fully_paid'), ('overdue', 'active');

-- 64 tests: every (from, to) pair.
select is(
  pg_temp.try_move(f, t),
  case when exists (select 1 from _allowed a where a.f = s.f and a.t = s.t)
       then 'ok' else 'invalid' end,
  format('transition %s -> %s', f, t))
from (
  select f, t
    from unnest(enum_range(null::public.loan_status)) f
   cross join unnest(enum_range(null::public.loan_status)) t
) s
order by f, t;

select is(
  (select count(*)::int from unnest(enum_range(null::public.loan_status)) x(f)
    cross join unnest(enum_range(null::public.loan_status)) y(t)
    where public.loan_status_transition_allowed(x.f, y.t)
      <> exists (select 1 from _allowed a where a.f = x.f and a.t = y.t)),
  0, 'loan_status_transition_allowed matches the expected machine exactly');
select is(
  (select count(*)::int from unnest(enum_range(null::public.loan_status)) t
    where pg_temp.try_move('rejected', t) = 'ok'
       or pg_temp.try_move('fully_paid', t) = 'ok'),
  0, 'rejected and fully_paid are terminal (no transition out)');

-- Frozen fields
select lives_ok($$insert into _ids select 'ap', pg_temp.loan_in('approved')$$,
  'fixture: an approved loan');
select throws_ok(
  $$update public.loans set status = 'released', principal_centavos = 999999,
      loan_date = date '2026-05-01', due_date = date '2026-11-01',
      released_by = 'e1111111-1111-4111-8111-111111111111', released_at = now()
     where id = (select id from _ids where k = 'ap')$$,
  '42501', null, 'approval terms (principal) are frozen once approved');
select throws_ok(
  $$update public.loans set status = 'released', monthly_rate_percent = 4,
      loan_date = date '2026-05-01', due_date = date '2026-11-01',
      released_by = 'e1111111-1111-4111-8111-111111111111', released_at = now()
     where id = (select id from _ids where k = 'ap')$$,
  '42501', null, 'approval terms (rate) are frozen once approved');
select throws_ok(
  $$update public.loans set status = 'released', day_count_convention = 'thirty_day',
      loan_date = date '2026-05-01', due_date = date '2026-11-01',
      released_by = 'e1111111-1111-4111-8111-111111111111', released_at = now()
     where id = (select id from _ids where k = 'ap')$$,
  '42501', null, 'approval terms (day-count convention) are frozen once approved');
select throws_ok(
  $$update public.loans set status = 'released', term_months = 7,
      loan_date = date '2026-05-01', due_date = date '2026-11-01',
      released_by = 'e1111111-1111-4111-8111-111111111111', released_at = now()
     where id = (select id from _ids where k = 'ap')$$,
  '42501', null, 'approval terms (term) are frozen once approved');
select throws_ok(
  $$update public.loans set principal_centavos = 999999
     where id = (select id from _ids where k = 'ap')$$,
  '23514', null, 'an approved loan cannot be edited in place (approved -> approved is invalid)');
select lives_ok($$insert into _ids select 'ac', pg_temp.loan_in('active')$$,
  'fixture: an active loan');
select throws_ok(
  $$update public.loans set status = 'overdue', due_date = date '2027-01-01'
     where id = (select id from _ids where k = 'ac')$$,
  '42501', null, 'release fields (due date) are frozen once released');
select throws_ok(
  $$update public.loans set status = 'overdue', review_remarks = 'changed'
     where id = (select id from _ids where k = 'ac')$$,
  '42501', null, 'review remarks are frozen after review');
select throws_ok(
  $$update public.loans set status = 'overdue', member_id = 'eb000000-0000-4000-8000-00000000000b'
     where id = (select id from _ids where k = 'ac')$$,
  '42501', null, 'a loan cannot be moved to another member');
select throws_ok(
  $$update public.loans set status = 'approved'
     where id = (select id from _ids where k = 'b1')$$,
  '23514', null, 'approving requires the approval terms (status/field check)');
select throws_ok(
  $$update public.loans set status = 'rejected',
      reviewed_by = 'e1111111-1111-4111-8111-111111111111', reviewed_at = now()
     where id = (select id from _ids where k = 'b1')$$,
  '23514', null, 'rejecting requires a reason (status/field check)');
select throws_ok(
  $$update public.loans set status = 'approved', principal_centavos = 0, monthly_rate_percent = 5,
      day_count_convention = 'actual_days_in_month', term_months = 6,
      reviewed_by = 'e1111111-1111-4111-8111-111111111111', reviewed_at = now()
     where id = (select id from _ids where k = 'b1')$$,
  '23514', null, 'table check: the approved principal must be positive');

-- ===========================================================================
-- Audit
-- ===========================================================================
select is((select count(*)::int from public.audit_logs l
            where l.table_name = 'public.loans' and l.action = 'INSERT'
              and l.record_id in (select id::text from _ids where k in ('a1', 'a2', 'a3', 'a4',
                                                                       'b1', 'adm1'))), 6,
  'one INSERT audit row per loan created through the functions');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loan_applications' and l.action = 'INSERT'
     and l.record_id = (select application_id::text from public.loans
                         where id = (select id from _ids where k = 'a1'))
     and l.actor_id = 'e2222222-2222-4222-8222-222222222222' and l.actor_role = 'member'
     and l.new_data ->> 'requested_amount_centavos' = '2500050'),
  'the application audit row names the applying member and captures the amount');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loan_applications' and l.action = 'INSERT'
     and l.record_id = (select application_id::text from public.loans
                         where id = (select id from _ids where k = 'adm1'))
     and l.actor_id = 'e1111111-1111-4111-8111-111111111111' and l.actor_role = 'admin'
     and (l.new_data ->> 'submitted_by_admin')::boolean),
  'the admin-created application audit row names the admin');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'ap')
     and l.old_data ->> 'status' = 'pending' and l.new_data ->> 'status' = 'approved'
     and 'status' = any (l.changed_fields)),
  'a status transition is audited with old and new status');

select * from finish();
rollback;
