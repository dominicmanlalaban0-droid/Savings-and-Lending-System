-- Local development seed data. Applied by `npm run db:reset` after migrations.
-- FAKE DATA ONLY: never put real member names, contact details or balances here.
-- Later slices add rows as their tables are created.

-- ---------------------------------------------------------------------------
-- S04 · auth users (LOCAL ONLY). Every account's password is `password123`.
-- profiles rows are created automatically by the on_auth_user_created trigger.
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
values
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000a001',
   'authenticated', 'authenticated', 'admin@example.test',
   extensions.crypt('password123', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000b001',
   'authenticated', 'authenticated', 'member.one@example.test',
   extensions.crypt('password123', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000b002',
   'authenticated', 'authenticated', 'member.two@example.test',
   extensions.crypt('password123', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');

insert into auth.identities (
  id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
)
select gen_random_uuid(), u.id, u.id::text, 'email',
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
       now(), now(), now()
from auth.users u
where u.email in ('admin@example.test', 'member.one@example.test', 'member.two@example.test');

-- ---------------------------------------------------------------------------
-- S04 · members (obviously fake people) and profile links
-- ---------------------------------------------------------------------------
insert into public.members (id, full_name, contact_number, email, date_joined)
values
  ('00000000-0000-4000-8000-0000000c0001', 'Test Member One', '+00 000 000 0001',
   'member.one@example.test', '2026-01-05'),
  ('00000000-0000-4000-8000-0000000c0002', 'Test Member Two', '+00 000 000 0002',
   'member.two@example.test', '2026-02-10');

-- S12 · admin-only notes live in member_notes (members cannot read them).
insert into public.member_notes (member_id, notes)
values
  ('00000000-0000-4000-8000-0000000c0001', 'Seed data (fake).'),
  ('00000000-0000-4000-8000-0000000c0002', 'Seed data (fake).');

update public.profiles set role = 'admin'
where id = '00000000-0000-4000-8000-00000000a001';

update public.profiles set member_id = '00000000-0000-4000-8000-0000000c0001'
where id = '00000000-0000-4000-8000-00000000b001';

update public.profiles set member_id = '00000000-0000-4000-8000-0000000c0002'
where id = '00000000-0000-4000-8000-00000000b002';

-- ---------------------------------------------------------------------------
-- S13 · fund locations and a few FAKE ledger rows (amounts in centavos).
-- (S14: txn_type 'contribution' is reserved for record_contribution(), so the opening rows
-- are plain deposits/receipts; real contributions are seeded further below.
-- S27: categories follow the D6 type rules — receipt = income category, deposit = none.)
-- Only the last 4 digits of the (fake) bank account number are stored.
-- ---------------------------------------------------------------------------
insert into public.financial_accounts (id, name, type, institution, account_number_last4)
values
  ('00000000-0000-4000-8000-0000000fa001', 'Cash on Hand', 'cash', null, null),
  ('00000000-0000-4000-8000-0000000fa002', 'Bank – Demo Savings ****1234', 'bank',
   'Demo Bank (fake)', '1234'),
  ('00000000-0000-4000-8000-0000000fa003', 'GCash Demo', 'e_wallet', 'GCash', null);

insert into public.financial_transactions (
  id, txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
  category, recorded_by, member_id, approval_status, approved_by, approved_at
)
values
  ('00000000-0000-4000-8000-0000000fb001', '2026-01-05', 'deposit', 'in', 150000,
   '00000000-0000-4000-8000-0000000fa001', 'OR-0001', 'Seed: fake opening cash deposit',
   'none', '00000000-0000-4000-8000-00000000a001', null,
   'approved', '00000000-0000-4000-8000-00000000a001', now()),
  ('00000000-0000-4000-8000-0000000fb002', '2026-01-10', 'deposit', 'in', 100000,
   '00000000-0000-4000-8000-0000000fa002', 'DEP-0001', 'Seed: fake bank deposit',
   'none', '00000000-0000-4000-8000-00000000a001', null,
   'approved', '00000000-0000-4000-8000-00000000a001', now()),
  ('00000000-0000-4000-8000-0000000fb003', '2026-01-31', 'disbursement', 'out', 1500,
   '00000000-0000-4000-8000-0000000fa002', null, 'Seed: fake monthly bank charge',
   'bank_charge', '00000000-0000-4000-8000-00000000a001', null,
   'approved', '00000000-0000-4000-8000-00000000a001', now()),
  ('00000000-0000-4000-8000-0000000fb004', '2026-02-10', 'receipt', 'in', 50050,
   '00000000-0000-4000-8000-0000000fa003', 'GC-REF-0001', 'Seed: fake pending e-wallet receipt',
   'other_income', '00000000-0000-4000-8000-00000000a001', null,
   'pending', null, null);

-- ---------------------------------------------------------------------------
-- S14 · a few FAKE verified contributions (amounts in centavos), recorded through
-- record_contribution() as the seed admin so each one posts its approved ledger row
-- atomically (and gets audited), exactly as in the app.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', false);

select public.record_contribution('00000000-0000-4000-8000-0000000c0001', '2026-02-01', 100000,
  'cash', '00000000-0000-4000-8000-0000000fa001', 'OR-0101', 'Seed: fake monthly contribution');
select public.record_contribution('00000000-0000-4000-8000-0000000c0001', '2026-03-01', 100000,
  'bank_transfer', '00000000-0000-4000-8000-0000000fa002', 'BT-0102', null);
select public.record_contribution('00000000-0000-4000-8000-0000000c0001', '2026-03-20', 25000,
  'cash', '00000000-0000-4000-8000-0000000fa001', 'OR-0103', 'Seed: fake savings withdrawal',
  'withdrawal');
select public.record_contribution('00000000-0000-4000-8000-0000000c0002', '2026-02-15', 50000,
  'e_wallet', '00000000-0000-4000-8000-0000000fa003', 'GC-REF-0102', null);
select public.record_contribution('00000000-0000-4000-8000-0000000c0002', '2026-03-15', 75050,
  'cash', '00000000-0000-4000-8000-0000000fa001', null, 'Seed: fake contribution');

select set_config('request.jwt.claims', '', false);

-- ---------------------------------------------------------------------------
-- S15 · a few FAKE pending payment confirmations, submitted through
-- submit_contribution_payment() as each seed member (no receipt; zero balance effect).
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000b001","role":"authenticated"}', false);
select public.submit_contribution_payment(100000, '2026-04-01', 'bank_transfer', 'BT-0401',
  '00000000-0000-4000-8000-0000000fa002', 'Seed: fake April contribution', null);

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000b002","role":"authenticated"}', false);
select public.submit_contribution_payment(75050, '2026-04-05', 'e_wallet', 'GC-REF-0401',
  '00000000-0000-4000-8000-0000000fa003', null, null);

select set_config('request.jwt.claims', '', false);

-- ---------------------------------------------------------------------------
-- S20 · a few FAKE loan applications (pending loans; no ledger effect), created through
-- submit_loan_application() as each seed member and admin_create_loan_application() as the
-- seed admin, exactly as in the app.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000b001","role":"authenticated"}', false);
select public.submit_loan_application(2500000, 6, 'Seed: fake small business capital');

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000b002","role":"authenticated"}', false);
select public.submit_loan_application(1000050, 3, 'Seed: fake school fees');

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', false);
select public.admin_create_loan_application('00000000-0000-4000-8000-0000000c0002', 500000, 12,
  'Seed: fake application entered by the treasurer');

select set_config('request.jwt.claims', '', false);

-- ---------------------------------------------------------------------------
-- S21 · D18: the seed admin's PERSONAL membership. A separate member-role login
-- (admin.member@example.test, password `password123`) is linked to the fake member
-- "Admin Person (Test)" via profiles.member_id; the admin profile is linked to the same member
-- via set_admin_member_link() (audited). That member applies for a loan, so reviewing it as the
-- seed admin exercises the Self-Approved Loan flag.
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
values
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000a002',
   'authenticated', 'authenticated', 'admin.member@example.test',
   extensions.crypt('password123', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');

insert into auth.identities (
  id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
)
select gen_random_uuid(), u.id, u.id::text, 'email',
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
       now(), now(), now()
from auth.users u
where u.email = 'admin.member@example.test';

insert into public.members (id, full_name, contact_number, email, date_joined)
values
  ('00000000-0000-4000-8000-0000000c0003', 'Admin Person (Test)', '+00 000 000 0003',
   'admin.member@example.test', '2026-01-05');

update public.profiles set member_id = '00000000-0000-4000-8000-0000000c0003'
where id = '00000000-0000-4000-8000-00000000a002';

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', false);
select public.set_admin_member_link('00000000-0000-4000-8000-00000000a001',
  '00000000-0000-4000-8000-0000000c0003');

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a002","role":"authenticated"}', false);
select public.submit_loan_application(1500000, 6,
  'Seed: fake personal loan of the treasurer (D18)');

select set_config('request.jwt.claims', '', false);

-- ---------------------------------------------------------------------------
-- S22 · one FAKE released loan: the seed admin creates, approves and releases a small loan for
-- member one through the app functions (admin_create_loan_application → approve_loan →
-- release_loan), so the loan_release ledger outflow, reminder schedule and interest state exist
-- exactly as in the app. Released from Cash on Hand (D12: within its balance), dated today.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', false);
select public.release_loan(l.id, '00000000-0000-4000-8000-0000000fa001', null, 'OR-LR-0001',
         'Seed: fake loan release')
  from (
    select public.approve_loan(
             public.admin_create_loan_application('00000000-0000-4000-8000-0000000c0001',
               200000, 3, 'Seed: fake emergency loan (released)'),
             200000, null, null, 'Seed: fake approval') as id
  ) l;
select set_config('request.jwt.claims', '', false);

-- ---------------------------------------------------------------------------
-- S23 · on the released seed loan (released today, so 0 days of interest have accrued): the
-- seed admin records one FAKE repayment through record_loan_repayment() (ledger receipt +
-- interest-first allocation + loan_state + partially_paid), and member one submits one FAKE
-- pending repayment confirmation through submit_loan_repayment() (zero effect until verified).
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', false);
select public.record_loan_repayment(l.id, 50000, (now() at time zone 'Asia/Manila')::date,
         'cash', '00000000-0000-4000-8000-0000000fa001', 'OR-RP-0001',
         'Seed: fake first repayment')
  from public.loans l
 where l.member_id = '00000000-0000-4000-8000-0000000c0001' and l.status = 'active';

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000b001","role":"authenticated"}', false);
select public.submit_loan_repayment(l.id, 30000, (now() at time zone 'Asia/Manila')::date,
         'e_wallet', 'GC-RP-0001', '00000000-0000-4000-8000-0000000fa003',
         'Seed: fake repayment confirmation', null)
  from public.loans l
 where l.member_id = '00000000-0000-4000-8000-0000000c0001' and l.status = 'partially_paid';
select set_config('request.jwt.claims', '', false);

-- ---------------------------------------------------------------------------
-- S28 · one FAKE approved fund transfer (Cash on Hand → GCash Demo) and one FAKE pending one
-- (Bank → Cash on Hand), recorded through record_fund_transfer() as the seed admin, so each
-- posts its OUT/IN ledger pair atomically (category none: never income or expense).
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', false);
select public.record_fund_transfer('00000000-0000-4000-8000-0000000fa001',
  '00000000-0000-4000-8000-0000000fa003', 20000, '2026-03-25', 'TF-REF-0001',
  'Seed: fake cash to e-wallet transfer', true);
select public.record_fund_transfer('00000000-0000-4000-8000-0000000fa002',
  '00000000-0000-4000-8000-0000000fa001', 15000, '2026-03-26', null,
  'Seed: fake pending bank to cash transfer', false);
select set_config('request.jwt.claims', '', false);

-- ---------------------------------------------------------------------------
-- S29 · FAKE reconciliations recorded through record_reconciliation() as the seed admin (no
-- ledger entry is ever posted): Cash on Hand counted exactly at its ledger balance today
-- (reconciled), and GCash Demo counted 10.00 short on 2026-03-31 (variance, with notes).
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-00000000a001","role":"authenticated"}', false);
select public.record_reconciliation('00000000-0000-4000-8000-0000000fa001',
  (now() at time zone 'Asia/Manila')::date,
  public.account_balance_as_of('00000000-0000-4000-8000-0000000fa001',
    (now() at time zone 'Asia/Manila')::date)::bigint,
  null);
select public.record_reconciliation('00000000-0000-4000-8000-0000000fa003', '2026-03-31',
  greatest(public.account_balance_as_of('00000000-0000-4000-8000-0000000fa003', '2026-03-31')
           - 1000, 0)::bigint,
  'Seed: fake count, wallet statement 10.00 short (fee not yet recorded)');
select set_config('request.jwt.claims', '', false);
