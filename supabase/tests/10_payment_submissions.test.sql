-- S15 · Member payment confirmation submission.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end. Only submit_contribution_payment() draws from the PS- code sequence
-- (a gap is the only non-rollbackable effect; no setval is used).
begin;

select plan(101);

-- ===========================================================================
-- Structure
-- ===========================================================================
select has_table('public', 'contribution_payment_submissions', 'submissions table exists');
select columns_are('public', 'contribution_payment_submissions',
  array['id', 'submission_code', 'member_id', 'amount_centavos', 'paid_on', 'payment_method',
        'reference_no', 'account_hint', 'member_note', 'receipt_path', 'status', 'reviewed_by',
        'reviewed_at', 'review_remarks', 'contribution_id', 'submitted_by', 'submitted_at'],
  'submission columns');
select col_type_is('public', 'contribution_payment_submissions', 'amount_centavos', 'bigint',
  'amount is bigint centavos (D1)');
select col_type_is('public', 'contribution_payment_submissions', 'status', 'contribution_status',
  'status uses contribution_status');
select col_default_is('public', 'contribution_payment_submissions', 'status',
  'pending', 'status defaults to pending');
select col_not_null('public', 'contribution_payment_submissions', 'member_id', 'member_id not null');
select col_not_null('public', 'contribution_payment_submissions', 'submitted_by',
  'submitted_by not null');
select col_is_unique('public', 'contribution_payment_submissions', 'submission_code',
  'submission_code unique');
select col_is_unique('public', 'contribution_payment_submissions', 'contribution_id',
  'a contribution backs at most one submission');
select fk_ok('public', 'contribution_payment_submissions', 'member_id', 'public', 'members', 'id',
  'member_id references members');
select fk_ok('public', 'contribution_payment_submissions', 'account_hint',
  'public', 'financial_accounts', 'id', 'account_hint references financial_accounts');
select fk_ok('public', 'contribution_payment_submissions', 'contribution_id',
  'public', 'contributions', 'id', 'contribution_id references contributions');
select ok((select relrowsecurity from pg_class
            where oid = 'public.contribution_payment_submissions'::regclass),
  'RLS enabled on submissions');
select has_trigger('public', 'contribution_payment_submissions', 'audit_log_change',
  'submissions are audited');

select is_definer('public', 'submit_contribution_payment',
  array['bigint', 'date', 'payment_method', 'text', 'uuid', 'text', 'text'],
  'submit_contribution_payment is SECURITY DEFINER');
select ok(
  (select proconfig @> array['search_path=""'] from pg_proc
    where oid = 'public.submit_contribution_payment(bigint, date, public.payment_method, text, uuid, text, text)'::regprocedure),
  'submit_contribution_payment pins search_path to empty');
select ok(has_function_privilege('authenticated',
  'public.submit_contribution_payment(bigint, date, public.payment_method, text, uuid, text, text)',
  'execute'), 'authenticated may execute submit_contribution_payment');
select ok(not has_function_privilege('anon',
  'public.submit_contribution_payment(bigint, date, public.payment_method, text, uuid, text, text)',
  'execute'), 'anon may not execute submit_contribution_payment');
select ok(not has_function_privilege('service_role',
  'public.submit_contribution_payment(bigint, date, public.payment_method, text, uuid, text, text)',
  'execute'), 'service_role may not execute submit_contribution_payment');
select ok(not has_function_privilege('anon', 'public.payment_fund_locations()', 'execute'),
  'anon may not list fund locations');
select ok(not has_table_privilege('authenticated', 'public.contribution_payment_submissions',
  'insert, update, delete, truncate'), 'authenticated has no direct write on submissions');
select ok(not has_table_privilege('service_role', 'public.contribution_payment_submissions',
  'insert, update, delete, truncate'), 'service_role has no direct write on submissions');
select ok(not has_table_privilege('anon', 'public.contribution_payment_submissions', 'select'),
  'anon cannot select submissions');
select ok(not has_sequence_privilege('authenticated', 'public.payment_submission_code_seq',
  'usage'), 'authenticated cannot use the PS- code sequence');

-- D8 · storage bucket and policies
select ok(exists (
  select 1 from storage.buckets b
   where b.id = 'payment-receipts' and b.public = false and b.file_size_limit <= 5242880
     and b.allowed_mime_types @> array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
     and array_length(b.allowed_mime_types, 1) = 4),
  'payment-receipts is private, ≤ 5 MB, jpeg/png/webp/pdf only');
select ok(exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                   and policyname = 'payment_receipts_insert_own' and cmd = 'INSERT'
                   and with_check like '%foldername%auth.uid()%'),
  'storage insert policy restricts to the caller''s uid prefix');
select ok(exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                   and policyname = 'payment_receipts_select_own' and cmd = 'SELECT'
                   and qual like '%foldername%auth.uid()%'),
  'storage select policy restricts to the caller''s uid prefix');
select ok(exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                   and policyname = 'payment_receipts_admin_select' and cmd = 'SELECT'
                   and qual like '%is_admin()%'),
  'storage admin select policy exists');
select is((select count(*)::int from pg_policies
            where schemaname = 'storage' and tablename = 'objects'
              and cmd in ('UPDATE', 'DELETE', 'ALL')
              and coalesce(qual, '') || coalesce(with_check, '') like '%payment-receipts%'),
  0, 'no UPDATE/DELETE/ALL storage policy touches payment-receipts');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('f1111111-1111-4111-8111-111111111111', 'ps.admin@example.test'),
  ('f2222222-2222-4222-8222-222222222222', 'ps.member.a@example.test'),
  ('f3333333-3333-4333-8333-333333333333', 'ps.member.b@example.test'),
  ('f4444444-4444-4444-8444-444444444444', 'ps.member.s@example.test'),
  ('f5555555-5555-4555-8555-555555555555', 'ps.member.i@example.test'),
  ('f6666666-6666-4666-8666-666666666666', 'ps.nobody@example.test');
update public.profiles set role = 'admin' where id = 'f1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status) values
  ('fa000000-0000-4000-8000-00000000000a', 'PSA-9000001', 'Fake PS Member A', 'active'),
  ('fb000000-0000-4000-8000-00000000000b', 'PSB-9000002', 'Fake PS Member B', 'active'),
  ('fc000000-0000-4000-8000-00000000000c', 'PSS-9000003', 'Fake PS Suspended', 'suspended'),
  ('fd000000-0000-4000-8000-00000000000d', 'PSI-9000004', 'Fake PS Inactive', 'inactive');
update public.profiles set member_id = 'fa000000-0000-4000-8000-00000000000a'
 where id = 'f2222222-2222-4222-8222-222222222222';
update public.profiles set member_id = 'fb000000-0000-4000-8000-00000000000b'
 where id = 'f3333333-3333-4333-8333-333333333333';
update public.profiles set member_id = 'fc000000-0000-4000-8000-00000000000c'
 where id = 'f4444444-4444-4444-8444-444444444444';
update public.profiles set member_id = 'fd000000-0000-4000-8000-00000000000d'
 where id = 'f5555555-5555-4555-8555-555555555555';
insert into public.financial_accounts (id, name, type, is_active) values
  ('ff000000-0000-4000-8000-000000000001', 'PS Vault (fake)', 'cash', true),
  ('ff000000-0000-4000-8000-000000000002', 'PS Closed Vault (fake)', 'cash', false);
-- An already uploaded receipt of member A (created as the owner; the storage API normally
-- does this) and one of member B.
insert into storage.objects (bucket_id, name, owner_id) values
  ('payment-receipts',
   'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-000000000001.png',
   'f2222222-2222-4222-8222-222222222222'),
  ('payment-receipts',
   'f3333333-3333-4333-8333-333333333333/b0000000-0000-4000-8000-000000000001.jpg',
   'f3333333-3333-4333-8333-333333333333');

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon, service_role;

-- Zero-effect snapshot: balances, member totals, ledger and contributions (as the owner, all rows).
create temporary table _snap on commit drop as
select
  (select coalesce(string_agg(b::text, '|' order by b.account_id), '')
     from public.account_balances b) as balances,
  (select coalesce(string_agg(t::text, '|' order by t.member_id), '')
     from public.member_contribution_totals t) as totals,
  (select count(*) from public.financial_transactions) as ledger_rows,
  (select count(*) from public.contributions) as contribution_rows;

-- ===========================================================================
-- Member A submits
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';

select ok((select count(*) from public.payment_fund_locations()
            where id = 'ff000000-0000-4000-8000-000000000001') = 1
       and (select count(*) from public.payment_fund_locations()
             where id = 'ff000000-0000-4000-8000-000000000002') = 0,
  'a member can list active fund locations (inactive hidden)');

select lives_ok(
  $$insert into _ids select 's1', public.submit_contribution_payment(
      150000, current_date, 'bank_transfer', '  BT-777  ',
      'ff000000-0000-4000-8000-000000000001', '  April dues  ',
      'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-000000000001.png')$$,
  'member A submits a payment confirmation with a receipt');
select ok(exists (
  select 1 from public.contribution_payment_submissions s
   where s.id = (select id from _ids where k = 's1')
     and s.member_id = 'fa000000-0000-4000-8000-00000000000a'
     and s.status = 'pending' and s.amount_centavos = 150000
     and s.payment_method = 'bank_transfer' and s.reference_no = 'BT-777'
     and s.member_note = 'April dues'
     and s.account_hint = 'ff000000-0000-4000-8000-000000000001'
     and s.submitted_by = 'f2222222-2222-4222-8222-222222222222'
     and s.reviewed_by is null and s.reviewed_at is null and s.contribution_id is null
     and s.submission_code ~ '^PS-[0-9]{6}$'),
  'the row is pending, A''s own member_id, trimmed, PS- code, unreviewed');
select lives_ok(
  $$insert into _ids select 's2', public.submit_contribution_payment(1, current_date - 3, 'cash')$$,
  'member A submits a minimal confirmation (1 centavo, no extras)');
select lives_ok(
  $$insert into _ids select 's3', public.submit_contribution_payment(
      100000000000000, current_date + 1, 'e_wallet', null, null, null, null)$$,
  'the 1e14 cap and tomorrow (Manila today) are accepted');

-- There is no member parameter: another member id cannot be supplied.
select throws_ok(
  $$select public.submit_contribution_payment(
      p_member_id => 'fb000000-0000-4000-8000-00000000000b'::uuid,
      p_amount_centavos => 100, p_paid_on => current_date, p_payment_method => 'cash')$$,
  '42883', null, 'submit has no member parameter (another member id cannot be passed)');
select throws_ok(
  $$insert into public.contribution_payment_submissions
      (member_id, amount_centavos, paid_on, payment_method)
    values ('fb000000-0000-4000-8000-00000000000b', 100, current_date, 'cash')$$,
  '42501', null, 'member cannot INSERT directly (even for another member)');

-- Amount / date bounds
select throws_ok($$select public.submit_contribution_payment(0, current_date, 'cash')$$,
  '22023', null, 'amount 0 rejected');
select throws_ok($$select public.submit_contribution_payment(-5, current_date, 'cash')$$,
  '22023', null, 'negative amount rejected');
select throws_ok(
  $$select public.submit_contribution_payment(100000000000001, current_date, 'cash')$$,
  '22023', null, 'amount over the 1e14 cap rejected');
select throws_ok($$select public.submit_contribution_payment(null, current_date, 'cash')$$,
  '22004', null, 'missing amount rejected');
select throws_ok($$select public.submit_contribution_payment(100, current_date + 2, 'cash')$$,
  '22023', null, 'a future payment date rejected');
select throws_ok($$select public.submit_contribution_payment(100, date '1999-12-31', 'cash')$$,
  '22023', null, 'an implausibly old payment date rejected');
select throws_ok(
  $$select public.submit_contribution_payment(100, current_date, 'cash', repeat('x', 101))$$,
  '23514', null, 'reference number over 100 characters rejected');
select throws_ok(
  $$select public.submit_contribution_payment(100, current_date, 'cash', null, null,
      repeat('x', 501))$$,
  '23514', null, 'note over 500 characters rejected');
select throws_ok(
  $$select public.submit_contribution_payment(100, current_date, 'cash', null,
      'ff000000-0000-4000-8000-000000000002')$$,
  '22023', null, 'an inactive fund location hint rejected');

-- Receipt path
select throws_ok(
  $$select public.submit_contribution_payment(100, current_date, 'cash', null, null, null,
      'f3333333-3333-4333-8333-333333333333/b0000000-0000-4000-8000-000000000001.jpg')$$,
  '42501', null, 'a receipt under another user''s prefix rejected');
select throws_ok(
  $$select public.submit_contribution_payment(100, current_date, 'cash', null, null, null,
      'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-0000000000ff.png')$$,
  '22023', null, 'a receipt that was never uploaded rejected');
select throws_ok(
  $$select public.submit_contribution_payment(100, current_date, 'cash', null, null, null,
      'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-000000000001.png')$$,
  '23505', null, 'a receipt can back only one submission');

-- Members cannot edit or delete (no privilege; owner-level guards are tested below).
select throws_ok(
  $$update public.contribution_payment_submissions set amount_centavos = 999
     where id = (select id from _ids where k = 's1')$$,
  '42501', null, 'member cannot UPDATE own submission');
select throws_ok(
  $$delete from public.contribution_payment_submissions
     where id = (select id from _ids where k = 's1')$$,
  '42501', null, 'member cannot DELETE own submission');

-- Storage policies, member A
select lives_ok(
  $$insert into storage.objects (bucket_id, name, owner_id) values ('payment-receipts',
      'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-000000000002.webp',
      'f2222222-2222-4222-8222-222222222222')$$,
  'member A may upload under their own prefix');
select throws_ok(
  $$insert into storage.objects (bucket_id, name, owner_id) values ('payment-receipts',
      'f3333333-3333-4333-8333-333333333333/a0000000-0000-4000-8000-000000000003.png',
      'f2222222-2222-4222-8222-222222222222')$$,
  '42501', null, 'member A may not upload under B''s prefix');
select throws_ok(
  $$insert into storage.objects (bucket_id, name, owner_id) values ('payment-receipts',
      'f2222222-2222-4222-8222-222222222222/../f3333333-3333-4333-8333-333333333333/x.png',
      'f2222222-2222-4222-8222-222222222222')$$,
  '42501', null, 'member A may not upload an arbitrary nested name');
select is((select count(*)::int from storage.objects where bucket_id = 'payment-receipts'), 2,
  'member A sees only their own receipt objects');
select is((select count(*)::int from storage.objects
            where name like 'f3333333-3333-4333-8333-333333333333/%'), 0,
  'member A cannot see B''s receipt object');
update storage.objects set metadata = '{"x":1}'::jsonb
 where name = 'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-000000000001.png';
reset role;
select ok((select metadata is distinct from '{"x":1}'::jsonb from storage.objects
            where name = 'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-000000000001.png'),
  'member A cannot UPDATE their receipt object (no update policy)');
set local role authenticated;
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
set local storage.allow_delete_query = 'true';
delete from storage.objects
 where name = 'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-000000000001.png';
reset role;
set local storage.allow_delete_query = 'false';
select is((select count(*)::int from storage.objects
            where name = 'f2222222-2222-4222-8222-222222222222/a0000000-0000-4000-8000-000000000001.png'),
  1, 'member A cannot DELETE their receipt object (no delete policy)');

-- ===========================================================================
-- Member B
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"f3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select is((select count(*)::int from public.contribution_payment_submissions
            where member_id = 'fa000000-0000-4000-8000-00000000000a'), 0,
  'member B cannot read A''s submissions');
select is((select count(*)::int from public.contribution_payment_submissions
            where id = (select id from _ids where k = 's1')), 0,
  'member B cannot read A''s submission by id');
select lives_ok(
  $$insert into _ids select 'b1', public.submit_contribution_payment(5000, current_date, 'cash')$$,
  'member B submits');
select is((select array_agg(distinct member_id) from public.contribution_payment_submissions),
  array['fb000000-0000-4000-8000-00000000000b'::uuid], 'member B sees only own submissions');
select is((select count(*)::int from storage.objects
            where name like 'f2222222-2222-4222-8222-222222222222/%'), 0,
  'member B cannot see A''s receipt objects');
select is((select count(*)::int from storage.objects where bucket_id = 'payment-receipts'), 1,
  'member B sees exactly their own receipt object');

-- Member A sees only own rows
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is((select count(*)::int from public.contribution_payment_submissions
            where member_id = 'fa000000-0000-4000-8000-00000000000a'), 3,
  'member A reads own 3 submissions');
select is((select count(*)::int from public.contribution_payment_submissions
            where member_id <> 'fa000000-0000-4000-8000-00000000000a'), 0,
  'member A reads no one else''s submissions');

-- ===========================================================================
-- Non-active / non-member callers (D13)
-- ===========================================================================
set local request.jwt.claims = '{"sub":"f4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select throws_ok($$select public.submit_contribution_payment(100, current_date, 'cash')$$,
  '42501', null, 'a suspended member cannot submit');
select throws_ok(
  $$insert into storage.objects (bucket_id, name, owner_id) values ('payment-receipts',
      'f4444444-4444-4444-8444-444444444444/c0000000-0000-4000-8000-000000000001.png',
      'f4444444-4444-4444-8444-444444444444')$$,
  '42501', null, 'a suspended member cannot upload a receipt');
set local request.jwt.claims = '{"sub":"f5555555-5555-4555-8555-555555555555","role":"authenticated"}';
select throws_ok($$select public.submit_contribution_payment(100, current_date, 'cash')$$,
  '42501', null, 'an inactive member cannot submit');
set local request.jwt.claims = '{"sub":"f6666666-6666-4666-8666-666666666666","role":"authenticated"}';
select throws_ok($$select public.submit_contribution_payment(100, current_date, 'cash')$$,
  '42501', null, 'a user without a member record cannot submit');
select throws_ok($$select * from public.payment_fund_locations()$$,
  '42501', null, 'a user without a member record cannot list fund locations');
select is((select count(*)::int from public.contribution_payment_submissions), 0,
  'a user without a member record reads no submissions');

-- Admin (not linked to a member) cannot submit on anyone's behalf, but reads all.
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.submit_contribution_payment(100, current_date, 'cash')$$,
  '42501', null, 'an admin without a member record cannot submit');
select is((select count(*)::int from public.contribution_payment_submissions
            where id in (select id from _ids)), 4, 'admin reads all submissions');
select is((select count(*)::int from storage.objects
            where bucket_id = 'payment-receipts'
              and (name like 'f2222222-2222-4222-8222-222222222222/%'
                   or name like 'f3333333-3333-4333-8333-333333333333/%')), 3,
  'admin reads every receipt object');
select throws_ok(
  $$update public.contribution_payment_submissions set status = 'rejected',
      reviewed_by = 'f1111111-1111-4111-8111-111111111111', reviewed_at = now(),
      review_remarks = 'x' where id = (select id from _ids where k = 's2')$$,
  '42501', null, 'admin cannot UPDATE directly either (review arrives in S16 via a function)');
select ok((select count(*) from public.payment_fund_locations()) >= 1,
  'admin can list fund locations');

reset role;

-- anon
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select public.submit_contribution_payment(100, current_date, 'cash')$$,
  '42501', null, 'anon cannot submit');
select throws_ok($$select count(*) from public.contribution_payment_submissions$$,
  '42501', null, 'anon cannot read submissions');
select is((select count(*)::int from storage.objects where bucket_id = 'payment-receipts'), 0,
  'anon sees no receipt objects');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('payment-receipts',
      'f2222222-2222-4222-8222-222222222222/d0000000-0000-4000-8000-000000000001.png')$$,
  '42501', null, 'anon cannot upload receipts');
reset role;

-- service_role cannot write the table directly
set local role service_role;
select throws_ok(
  $$insert into public.contribution_payment_submissions
      (member_id, amount_centavos, paid_on, payment_method, submitted_by)
    values ('fa000000-0000-4000-8000-00000000000a', 100, current_date, 'cash',
            'f2222222-2222-4222-8222-222222222222')$$,
  '42501', null, 'service_role cannot INSERT submissions');
select throws_ok(
  $$delete from public.contribution_payment_submissions$$,
  '42501', null, 'service_role cannot DELETE submissions');
reset role;

-- ===========================================================================
-- Zero balance effect (as the owner: every row visible)
-- ===========================================================================
set local request.jwt.claims = '';
select is(
  (select coalesce(string_agg(b::text, '|' order by b.account_id), '')
     from public.account_balances b),
  (select balances from _snap), 'account_balances identical after submissions');
select is(
  (select coalesce(string_agg(t::text, '|' order by t.member_id), '')
     from public.member_contribution_totals t),
  (select totals from _snap), 'member_contribution_totals identical after submissions');
select is((select count(*) from public.financial_transactions), (select ledger_rows from _snap),
  'no ledger row created by submissions');
select is((select count(*) from public.contributions), (select contribution_rows from _snap),
  'no contributions row created by submissions');
select is((select count(*)::int from public.contribution_payment_submissions
            where id in (select id from _ids) and status = 'pending'), 4,
  'all 4 submissions are pending');

-- ===========================================================================
-- Owner-level guards (BEFORE triggers apply to every role)
-- ===========================================================================
select throws_ok(
  $$insert into public.contribution_payment_submissions
      (member_id, amount_centavos, paid_on, payment_method, status, submitted_by,
       reviewed_by, reviewed_at, review_remarks)
    values ('fa000000-0000-4000-8000-00000000000a', 100, current_date, 'cash', 'rejected',
            'f2222222-2222-4222-8222-222222222222', 'f1111111-1111-4111-8111-111111111111',
            now(), 'x')$$,
  '42501', null, 'even the owner cannot insert a non-pending submission');
select throws_ok(
  $$insert into public.contribution_payment_submissions
      (member_id, amount_centavos, paid_on, payment_method, submitted_by, receipt_path)
    values ('fa000000-0000-4000-8000-00000000000a', 100, current_date, 'cash',
            'f2222222-2222-4222-8222-222222222222',
            'f3333333-3333-4333-8333-333333333333/b0000000-0000-4000-8000-000000000001.jpg')$$,
  '23514', null, 'table check: receipt_path must sit under the submitter''s prefix');
select throws_ok(
  $$insert into public.contribution_payment_submissions
      (member_id, amount_centavos, paid_on, payment_method, submitted_by)
    values ('fa000000-0000-4000-8000-00000000000a', 100000000000001, current_date, 'cash',
            'f2222222-2222-4222-8222-222222222222')$$,
  '23514', null, 'table check: amount cap');
select throws_ok(
  $$insert into public.contribution_payment_submissions
      (member_id, amount_centavos, paid_on, payment_method, submitted_by)
    values ('fa000000-0000-4000-8000-00000000000a', 100, current_date + 2, 'cash',
            'f2222222-2222-4222-8222-222222222222')$$,
  '23514', null, 'table check: paid_on not in the future');
select throws_ok(
  $$update public.contribution_payment_submissions set amount_centavos = 999
     where id = (select id from _ids where k = 's1')$$,
  '42501', null, 'owner cannot change the amount of a submission');
select throws_ok(
  $$update public.contribution_payment_submissions
       set member_id = 'fb000000-0000-4000-8000-00000000000b'
     where id = (select id from _ids where k = 's1')$$,
  '42501', null, 'owner cannot move a submission to another member');
select throws_ok(
  $$update public.contribution_payment_submissions set status = 'verified',
      reviewed_by = 'f1111111-1111-4111-8111-111111111111', reviewed_at = now(),
      contribution_id = (select c.id from public.contributions c limit 1)
     where id = (select id from _ids where k = 's1')$$,
  '23514', null, 'verifying requires a verified contribution of the same member and amount');
select throws_ok(
  $$update public.contribution_payment_submissions set status = 'rejected',
      reviewed_by = 'f1111111-1111-4111-8111-111111111111', reviewed_at = now()
     where id = (select id from _ids where k = 's2')$$,
  '23514', null, 'rejecting requires a reason');
select lives_ok(
  $$update public.contribution_payment_submissions set status = 'rejected',
      reviewed_by = 'f1111111-1111-4111-8111-111111111111', reviewed_at = now(),
      review_remarks = 'No matching deposit'
     where id = (select id from _ids where k = 's2')$$,
  'the single review transition pending → rejected is allowed (S16 path)');
select throws_ok(
  $$update public.contribution_payment_submissions set review_remarks = 'changed'
     where id = (select id from _ids where k = 's2')$$,
  '42501', null, 'a reviewed submission is frozen');
select throws_ok(
  $$delete from public.contribution_payment_submissions
     where id = (select id from _ids where k = 's3')$$,
  '42501', null, 'owner cannot delete a submission');
select throws_ok(
  $$truncate public.contribution_payment_submissions cascade$$,
  '42501', null, 'owner cannot truncate submissions');

-- ===========================================================================
-- Audit
-- ===========================================================================
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.contribution_payment_submissions' and action = 'INSERT'
              and record_id in (select id::text from _ids)), 4,
  'one INSERT audit row per submission');
select ok(exists (
  select 1 from public.audit_logs l
   where l.table_name = 'public.contribution_payment_submissions' and l.action = 'INSERT'
     and l.record_id = (select id::text from _ids where k = 's1')
     and l.actor_id = 'f2222222-2222-4222-8222-222222222222' and l.actor_role = 'member'
     and l.new_data ->> 'status' = 'pending'
     and l.new_data ->> 'amount_centavos' = '150000'),
  'the audit row names the submitting member and captures the pending row');

select * from finish();
rollback;
