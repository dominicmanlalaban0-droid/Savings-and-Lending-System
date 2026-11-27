-- S13 · Financial accounts & transaction ledger core.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back at the end. Owner-inserted fixtures carry explicit TX-9xxxxx codes; only the
-- function calls under test draw from financial_txn_code_seq (a sequence gap is the only
-- non-rollbackable effect; no setval is used).
begin;

select plan(150);

-- ===========================================================================
-- Structure
-- ===========================================================================
select has_table('public', 'financial_accounts', 'financial_accounts exists');
select has_table('public', 'financial_transactions', 'financial_transactions exists');
select has_view('public', 'account_balances', 'account_balances view exists');

select enum_has_labels('public', 'account_type', array['cash', 'bank', 'e_wallet', 'other'],
  'account_type labels');
select enum_has_labels('public', 'txn_direction', array['in', 'out'], 'txn_direction labels');
select enum_has_labels('public', 'txn_type',
  array['receipt', 'disbursement', 'deposit', 'withdrawal', 'transfer', 'contribution',
        'loan_release', 'loan_repayment', 'adjustment', 'reversal'], 'txn_type labels');
select enum_has_labels('public', 'approval_status', array['pending', 'approved', 'rejected'],
  'approval_status labels');
select enum_has_labels('public', 'txn_category',
  array['loan_interest', 'penalty', 'fee', 'other_income', 'operating', 'bank_charge',
        'other_expense', 'none'], 'txn_category labels (D6)');

select columns_are('public', 'financial_accounts',
  array['id', 'name', 'type', 'institution', 'account_number_last4', 'is_active', 'created_at',
        'updated_at'], 'financial_accounts columns (no full account number)');
select columns_are('public', 'financial_transactions',
  array['id', 'txn_code', 'txn_date', 'txn_type', 'direction', 'amount_centavos', 'account_id',
        'reference_no', 'description', 'category', 'recorded_by', 'recorded_at',
        'approval_status', 'approved_by', 'approved_at', 'rejected_by', 'rejected_at',
        'rejection_reason', 'reverses_transaction_id', 'member_id', 'source_table', 'source_id'],
  'financial_transactions columns (all M6 fields)');
select col_type_is('public', 'financial_transactions', 'amount_centavos', 'bigint',
  'amount is bigint centavos (D1)');
select col_not_null('public', 'financial_transactions', 'amount_centavos', 'amount not null');
select col_type_is('public', 'account_balances', 'balance_centavos', 'numeric',
  'balance is exact numeric centavos (cannot overflow)');
select col_type_is('public', 'account_balances', 'approved_in_centavos', 'numeric',
  'approved_in is exact numeric centavos');
select col_is_unique('public', 'financial_transactions', 'txn_code', 'txn_code unique');
select col_is_unique('public', 'financial_transactions', 'reverses_transaction_id',
  'an original can be reversed at most once (unique)');
select col_is_unique('public', 'financial_accounts', 'name', 'account name unique');
select fk_ok('public', 'financial_transactions', 'account_id', 'public', 'financial_accounts', 'id',
  'account_id references financial_accounts');
select fk_ok('public', 'financial_transactions', 'reverses_transaction_id',
  'public', 'financial_transactions', 'id', 'reverses_transaction_id references the ledger');
select fk_ok('public', 'financial_transactions', 'member_id', 'public', 'members', 'id',
  'member_id references members');
select is(
  (select count(*)::int from information_schema.columns
    where table_schema = 'public' and table_name = 'financial_accounts'
      and column_name ilike '%number%' and column_name <> 'account_number_last4'),
  0, 'no full account number column');
select ok((select relrowsecurity from pg_class where oid = 'public.financial_accounts'::regclass),
  'RLS enabled on financial_accounts');
select ok((select relrowsecurity from pg_class where oid = 'public.financial_transactions'::regclass),
  'RLS enabled on financial_transactions');
select ok(
  (select reloptions @> array['security_invoker=true'] from pg_class
    where oid = 'public.account_balances'::regclass),
  'account_balances is security_invoker');
select has_trigger('public', 'financial_accounts', 'audit_log_change', 'accounts are audited');
select has_trigger('public', 'financial_transactions', 'audit_log_change',
  'transactions are audited');

-- Functions: SECURITY DEFINER, empty search_path, authenticated only
select is_definer('public', 'record_transaction',
  array['date', 'txn_type', 'txn_direction', 'bigint', 'uuid', 'text', 'text', 'txn_category',
        'uuid', 'boolean'], 'record_transaction is SECURITY DEFINER');
select is_definer('public', 'approve_transaction', array['uuid'], 'approve is SECURITY DEFINER');
select is_definer('public', 'reject_transaction', array['uuid', 'text'], 'reject is SECURITY DEFINER');
select is_definer('public', 'reverse_transaction', array['uuid', 'text'],
  'reverse is SECURITY DEFINER');
select is(
  (select count(*)::int from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('record_transaction', 'approve_transaction', 'reject_transaction',
                      'reverse_transaction')
      and proconfig @> array['search_path=""']),
  4, 'all four ledger functions pin search_path to empty');
select is(
  (select count(*)::int from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('record_transaction', 'approve_transaction', 'reject_transaction',
                      'reverse_transaction')
      and has_function_privilege('authenticated', oid, 'execute')),
  4, 'authenticated may execute the four functions (admin check inside)');
select is(
  (select count(*)::int from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('record_transaction', 'approve_transaction', 'reject_transaction',
                      'reverse_transaction')
      and (has_function_privilege('anon', oid, 'execute')
           or has_function_privilege('public', oid, 'execute'))),
  0, 'anon/public may not execute any ledger function');

-- Table privileges
select ok(not has_table_privilege('authenticated', 'public.financial_transactions',
  'insert, update, delete, truncate'), 'authenticated has no direct write on transactions');
select ok(not has_table_privilege('service_role', 'public.financial_transactions',
  'insert, update, delete, truncate'), 'service_role has no direct write on transactions');
select ok(not has_table_privilege('authenticated', 'public.financial_accounts', 'delete, truncate'),
  'authenticated cannot delete accounts');
select ok(not has_table_privilege('service_role', 'public.financial_accounts',
  'insert, update, delete, truncate'), 'service_role has no write on accounts');
select ok(not has_table_privilege('anon', 'public.financial_accounts', 'select'),
  'anon cannot select accounts');
select ok(not has_table_privilege('anon', 'public.financial_transactions', 'select'),
  'anon cannot select transactions');
select ok(not has_table_privilege('anon', 'public.account_balances', 'select'),
  'anon cannot select balances');
select ok(not has_sequence_privilege('authenticated', 'public.financial_txn_code_seq', 'usage'),
  'authenticated cannot use the txn code sequence');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('f1111111-1111-4111-8111-111111111111', 'ledger.admin@example.test'),
  ('f2222222-2222-4222-8222-222222222222', 'ledger.member@example.test');
update public.profiles set role = 'admin' where id = 'f1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, email) values
  ('f3333333-3333-4333-8333-333333333333', 'LED-9000001', 'Fake Ledger Member',
   'ledger.member@example.test');
update public.profiles set member_id = 'f3333333-3333-4333-8333-333333333333'
 where id = 'f2222222-2222-4222-8222-222222222222';

-- An owner-created account + two owner-inserted rows used for immutability checks.
insert into public.financial_accounts (id, name, type) values
  ('fa000000-0000-4000-8000-000000000001', 'Test Vault (fake)', 'cash');
insert into public.financial_transactions (id, txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, recorded_by, approval_status, approved_by, approved_at)
values
  ('fb000000-0000-4000-8000-000000000001', 'TX-900001', '2026-03-01', 'receipt', 'in', 10000,
   'fa000000-0000-4000-8000-000000000001', 'fixture approved', 'f1111111-1111-4111-8111-111111111111',
   'approved', 'f1111111-1111-4111-8111-111111111111', now());
insert into public.financial_transactions (id, txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, recorded_by)
values
  ('fb000000-0000-4000-8000-000000000002', 'TX-900002', '2026-03-02', 'receipt', 'in', 20000,
   'fa000000-0000-4000-8000-000000000001', 'fixture pending', 'f1111111-1111-4111-8111-111111111111');

-- ===========================================================================
-- Constraints (owner, so only constraints/triggers stand in the way)
-- ===========================================================================
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by)
    values ('TX-900010', '2026-03-01', 'receipt', 'in', 0, 'fa000000-0000-4000-8000-000000000001',
      'zero', 'f1111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'amount 0 is rejected');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by)
    values ('TX-900011', '2026-03-01', 'receipt', 'in', -500, 'fa000000-0000-4000-8000-000000000001',
      'negative', 'f1111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'negative amount is rejected');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status)
    values ('TX-900012', '2026-03-01', 'receipt', 'in', 100, 'fa000000-0000-4000-8000-000000000001',
      'approved without approver', 'f1111111-1111-4111-8111-111111111111', 'approved')$$,
  '23514', null, 'approved requires approved_by/approved_at');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, rejected_by,
      rejected_at, rejection_reason)
    values ('TX-900013', '2026-03-01', 'receipt', 'in', 100, 'fa000000-0000-4000-8000-000000000001',
      'born rejected', 'f1111111-1111-4111-8111-111111111111', 'rejected',
      'f1111111-1111-4111-8111-111111111111', now(), 'x')$$,
  '23514', null, 'a row cannot be inserted as rejected');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, category)
    values ('TX-900014', '2026-03-01', 'disbursement', 'out', 100,
      'fa000000-0000-4000-8000-000000000001', 'income going out',
      'f1111111-1111-4111-8111-111111111111', 'loan_interest')$$,
  '23514', null, 'an income category cannot be money out');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, category)
    values ('TX-900015', '2026-03-01', 'transfer', 'out', 100,
      'fa000000-0000-4000-8000-000000000001', 'transfer as expense',
      'f1111111-1111-4111-8111-111111111111', 'operating')$$,
  '23514', null, 'a transfer is never income/expense');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by)
    values ('TX-900016', '2026-03-01', 'receipt', 'in', 100, 'fa000000-0000-4000-8000-000000000001',
      '   ', 'f1111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'description must not be blank');
select throws_ok(
  $$insert into public.financial_accounts (name, type, account_number_last4)
    values ('Full number bank (fake)', 'bank', '1234567890')$$,
  '23514', null, 'account_number_last4 must be exactly 4 digits');

-- Amount cap: 1e14 centavos (owner insert)
insert into public.financial_accounts (id, name, type) values
  ('fa000000-0000-4000-8000-000000000002', 'Cap Vault (fake)', 'cash');
select lives_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, approved_by,
      approved_at)
    values ('TX-800000', '2026-03-01', 'receipt', 'in', 100000000000000,
      'fa000000-0000-4000-8000-000000000002', 'at cap', 'f1111111-1111-4111-8111-111111111111',
      'approved', 'f1111111-1111-4111-8111-111111111111', now())$$,
  'owner insert at the cap (1e14) succeeds');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by)
    values ('TX-800001', '2026-03-01', 'receipt', 'in', 100000000000001,
      'fa000000-0000-4000-8000-000000000002', 'over cap', 'f1111111-1111-4111-8111-111111111111')$$,
  '23514', null, 'owner insert at cap + 1 is rejected');
select lives_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, approved_by,
      approved_at)
    select 'TX-8' || lpad(g::text, 5, '0'), '2026-03-01', 'receipt', 'in', 100000000000000,
      'fa000000-0000-4000-8000-000000000002', 'bulk at cap ' || g,
      'f1111111-1111-4111-8111-111111111111', 'approved',
      'f1111111-1111-4111-8111-111111111111', now()
      from generate_series(10, 108) g$$,
  'owner inserts 99 more approved rows at the cap');

-- Reversal rules enforced for the owner too
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, approved_by,
      approved_at, reverses_transaction_id)
    values ('TX-900020', '2026-03-03', 'reversal', 'in', 10000,
      'fa000000-0000-4000-8000-000000000001', 'same direction',
      'f1111111-1111-4111-8111-111111111111', 'approved',
      'f1111111-1111-4111-8111-111111111111', now(), 'fb000000-0000-4000-8000-000000000001')$$,
  '23514', null, 'reversal must have the opposite direction');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, approved_by,
      approved_at, reverses_transaction_id)
    values ('TX-900021', '2026-03-03', 'reversal', 'out', 9999,
      'fa000000-0000-4000-8000-000000000001', 'wrong amount',
      'f1111111-1111-4111-8111-111111111111', 'approved',
      'f1111111-1111-4111-8111-111111111111', now(), 'fb000000-0000-4000-8000-000000000001')$$,
  '23514', null, 'reversal must have the same amount');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, reverses_transaction_id)
    values ('TX-900022', '2026-03-03', 'reversal', 'out', 10000,
      'fa000000-0000-4000-8000-000000000001', 'pending reversal',
      'f1111111-1111-4111-8111-111111111111', 'fb000000-0000-4000-8000-000000000001')$$,
  '23514', null, 'a reversal must be approved at insert');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, approved_by,
      approved_at, reverses_transaction_id)
    values ('TX-900023', '2026-03-03', 'reversal', 'out', 20000,
      'fa000000-0000-4000-8000-000000000001', 'reverse a pending row',
      'f1111111-1111-4111-8111-111111111111', 'approved',
      'f1111111-1111-4111-8111-111111111111', now(), 'fb000000-0000-4000-8000-000000000002')$$,
  '23514', null, 'a pending original cannot be reversed');
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, approved_by,
      approved_at)
    values ('TX-900024', '2026-03-03', 'reversal', 'out', 10000,
      'fa000000-0000-4000-8000-000000000001', 'unlinked reversal',
      'f1111111-1111-4111-8111-111111111111', 'approved',
      'f1111111-1111-4111-8111-111111111111', now())$$,
  '23514', null, 'a reversal must link an original');

-- ===========================================================================
-- Immutability: owner
-- ===========================================================================
select throws_ok(
  $$update public.financial_transactions set amount_centavos = 1
     where id = 'fb000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'owner cannot UPDATE the amount of an approved row');
select throws_ok(
  $$update public.financial_transactions set description = 'edited'
     where id = 'fb000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'owner cannot UPDATE any field of an approved row');
select throws_ok(
  $$delete from public.financial_transactions where id = 'fb000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'owner cannot DELETE an approved row');
select throws_ok(
  $$delete from public.financial_transactions where id = 'fb000000-0000-4000-8000-000000000002'$$,
  '42501', null, 'owner cannot DELETE a pending row');
select throws_ok($$truncate public.financial_transactions cascade$$,
  '42501', null, 'owner cannot TRUNCATE the ledger');
select throws_ok(
  $$update public.financial_transactions set amount_centavos = 1
     where id = 'fb000000-0000-4000-8000-000000000002'$$,
  '42501', null, 'owner cannot change the amount of a pending row');
select throws_ok(
  $$update public.financial_transactions
       set approval_status = 'approved', approved_by = 'f1111111-1111-4111-8111-111111111111',
           approved_at = now(), account_id = account_id, txn_date = '2026-01-01'
     where id = 'fb000000-0000-4000-8000-000000000002'$$,
  '42501', null, 'approval cannot smuggle in a date change');
select throws_ok(
  $$update public.financial_transactions set direction = 'out'
     where id = 'fb000000-0000-4000-8000-000000000002'$$,
  '42501', null, 'owner cannot change the direction of a pending row');
select throws_ok(
  $$delete from public.financial_accounts where id = 'fa000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'owner cannot DELETE an account');

-- ===========================================================================
-- Immutability: service_role
-- ===========================================================================
set local role service_role;
set local request.jwt.claims = '{"role":"service_role"}';
select throws_ok(
  $$update public.financial_transactions set amount_centavos = 1
     where id = 'fb000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'service_role cannot UPDATE an approved row');
select throws_ok(
  $$delete from public.financial_transactions where id = 'fb000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'service_role cannot DELETE an approved row');
select throws_ok(
  $$select public.record_transaction('2026-03-01', 'receipt', 'in', 100,
      'fa000000-0000-4000-8000-000000000001', 'svc')$$,
  '42501', null, 'service_role cannot execute record_transaction');
reset role;

-- ===========================================================================
-- Admin: accounts + functions
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';

select lives_ok(
  $$insert into public.financial_accounts (name, type, institution, account_number_last4)
    values ('Ledger Test Bank (fake)', 'bank', 'Fake Bank', '9876'),
           ('Ledger Empty Wallet (fake)', 'e_wallet', null, null)$$,
  'admin can create accounts');
select lives_ok(
  $$update public.financial_accounts set institution = 'Fake Bank Renamed'
     where name = 'Ledger Test Bank (fake)'$$,
  'admin can update an account');
select throws_ok(
  $$delete from public.financial_accounts where name = 'Ledger Empty Wallet (fake)'$$,
  '42501', null, 'admin cannot DELETE an account');

-- Admin immutability on the fixture rows
select throws_ok(
  $$update public.financial_transactions set amount_centavos = 1
     where id = 'fb000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'admin cannot UPDATE an approved row directly');
select throws_ok(
  $$delete from public.financial_transactions where id = 'fb000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'admin cannot DELETE an approved row');
select throws_ok(
  $$insert into public.financial_transactions (txn_date, txn_type, direction, amount_centavos,
      account_id, description, recorded_by)
    values ('2026-03-01', 'receipt', 'in', 100, 'fa000000-0000-4000-8000-000000000001', 'direct',
      'f1111111-1111-4111-8111-111111111111')$$,
  '42501', null, 'admin cannot INSERT into the ledger directly');

-- record_transaction validation
select throws_ok(
  $$select public.record_transaction('2026-03-01', 'receipt', 'in', 0,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'), 'zero')$$,
  '22023', 'amount must be greater than zero', 'record_transaction rejects 0');
select throws_ok(
  $$select public.record_transaction('2026-03-01', 'receipt', 'in', -1,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'), 'neg')$$,
  '22023', 'amount must be greater than zero', 'record_transaction rejects negatives');
select throws_ok(
  $$select public.record_transaction('2026-03-01', 'receipt', 'in', 100,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'), '  ')$$,
  '22023', 'description is required', 'record_transaction requires a description');
select throws_ok(
  $$select public.record_transaction('2026-03-01', 'reversal', 'in', 100,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'), 'rev')$$,
  '22023', null, 'record_transaction cannot create reversals');

-- Fixture on 'Ledger Test Bank (fake)':
--   L-A  in  1,000.00 approved      +100000
--   L-B  out   250.50 approved       -25050
--   L-C  in    777.00 pending         0 (then approved later → +77700)
--   L-D  in     10.00 pending → rejected   0
--   L-E  in     50.00 approved → reversed  +5000 - 5000
select lives_ok(
  $$select public.record_transaction('2026-03-05', 'receipt', 'in', 100000,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'),
      'L-A', 'OR-1', 'none', 'f3333333-3333-4333-8333-333333333333', true)$$,
  'admin records an approved receipt');
select lives_ok(
  $$select public.record_transaction('2026-03-06', 'disbursement', 'out', 25050,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'),
      'L-B', null, 'operating', null, true)$$,
  'admin records an approved expense');
select lives_ok(
  $$select public.record_transaction('2026-03-07', 'deposit', 'in', 77700,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'), 'L-C')$$,
  'admin records a pending deposit');
select lives_ok(
  $$select public.record_transaction('2026-03-08', 'receipt', 'in', 1000,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'), 'L-D')$$,
  'admin records another pending receipt');
select lives_ok(
  $$select public.record_transaction('2026-03-09', 'receipt', 'in', 5000,
      (select id from public.financial_accounts where name = 'Ledger Test Bank (fake)'),
      'L-E', null, 'other_income', null, true)$$,
  'admin records an approved income receipt');

select is(
  (select approval_status::text from public.financial_transactions where description = 'L-A'),
  'approved', 'p_approve = true lands approved');
select is(
  (select approved_by from public.financial_transactions where description = 'L-A'),
  'f1111111-1111-4111-8111-111111111111'::uuid, 'approver stamped');
select is(
  (select recorded_by from public.financial_transactions where description = 'L-A'),
  'f1111111-1111-4111-8111-111111111111'::uuid, 'recorded_by is the caller');
select ok(
  (select txn_code ~ '^TX-[0-9]{6}$' from public.financial_transactions where description = 'L-A'),
  'txn_code generated in TX-000000 style');
select is(
  (select approval_status::text from public.financial_transactions where description = 'L-C'),
  'pending', 'default is pending');

-- Pending rows have no balance effect
select is(
  (select balance_centavos from public.account_balances where name = 'Ledger Test Bank (fake)'),
  79950::numeric, 'balance before decisions: approved only (100000 - 25050 + 5000)');

-- reject requires a reason
select throws_ok(
  $$select public.reject_transaction(
      (select id from public.financial_transactions where description = 'L-D'), null)$$,
  '22023', 'a rejection reason is required', 'reject requires a reason (null)');
select throws_ok(
  $$select public.reject_transaction(
      (select id from public.financial_transactions where description = 'L-D'), '   ')$$,
  '22023', 'a rejection reason is required', 'reject requires a reason (blank)');
select lives_ok(
  $$select public.reject_transaction(
      (select id from public.financial_transactions where description = 'L-D'), 'Duplicate entry')$$,
  'admin rejects a pending row with a reason');
select is(
  (select rejection_reason from public.financial_transactions where description = 'L-D'),
  'Duplicate entry', 'rejection reason stored');
select throws_ok(
  $$select public.approve_transaction(
      (select id from public.financial_transactions where description = 'L-D'))$$,
  '55000', null, 'a rejected row cannot be approved');
select throws_ok(
  $$select public.reverse_transaction(
      (select id from public.financial_transactions where description = 'L-D'), 'nope')$$,
  '55000', null, 'a rejected row cannot be reversed');

-- approve once
select throws_ok(
  $$select public.reverse_transaction(
      (select id from public.financial_transactions where description = 'L-C'), 'nope')$$,
  '55000', null, 'a pending row cannot be reversed');
select lives_ok(
  $$select public.approve_transaction(
      (select id from public.financial_transactions where description = 'L-C'))$$,
  'pending → approved works');
select is(
  (select approval_status::text || ':' || approved_by::text
     from public.financial_transactions where description = 'L-C'),
  'approved:f1111111-1111-4111-8111-111111111111', 'approval stamped with the approver');
select throws_ok(
  $$select public.approve_transaction(
      (select id from public.financial_transactions where description = 'L-C'))$$,
  '55000', null, 'double approve fails');
select throws_ok(
  $$select public.reject_transaction(
      (select id from public.financial_transactions where description = 'L-C'), 'too late')$$,
  '55000', null, 'an approved row cannot be rejected');
select throws_ok(
  $$select public.approve_transaction(gen_random_uuid())$$,
  'P0002', null, 'approve of an unknown id fails');

-- reverse
select throws_ok(
  $$select public.reverse_transaction(
      (select id from public.financial_transactions where description = 'L-E'), '  ')$$,
  '22023', 'a reversal reason is required', 'reverse requires a reason');
select lives_ok(
  $$select public.reverse_transaction(
      (select id from public.financial_transactions where description = 'L-E'), 'Wrong account')$$,
  'admin reverses an approved row');
select is(
  (select r.direction::text || ':' || r.amount_centavos || ':' || r.approval_status::text || ':'
          || r.category::text || ':' || (r.account_id = o.account_id)::text
     from public.financial_transactions r
     join public.financial_transactions o on o.id = r.reverses_transaction_id
    where o.description = 'L-E'),
  'out:5000:approved:other_income:true',
  'reversal is approved, opposite direction, same amount/category/account');
select throws_ok(
  $$select public.reverse_transaction(
      (select id from public.financial_transactions where description = 'L-E'), 'again')$$,
  '55000', null, 'reverse twice fails');
select throws_ok(
  $$select public.reverse_transaction(
      (select r.id from public.financial_transactions r
         join public.financial_transactions o on o.id = r.reverses_transaction_id
        where o.description = 'L-E'), 'undo the undo')$$,
  '55000', null, 'a reversal cannot be reversed');

-- Balance math over the fixture
select is(
  (select balance_centavos from public.account_balances where name = 'Ledger Test Bank (fake)'),
  152650::numeric, 'balance = 100000 - 25050 + 77700 + (5000 - 5000); rejected ignored');
select is(
  (select approved_in_centavos || '/' || approved_out_centavos
     from public.account_balances where name = 'Ledger Test Bank (fake)'),
  '182700/30050', 'approved in/out totals');
select is(
  (select approved_count || '/' || pending_count || '/' || rejected_count
     from public.account_balances where name = 'Ledger Test Bank (fake)'),
  '5/0/1', 'counts: 5 approved (incl. reversal), 0 pending, 1 rejected');
select is(
  (select balance_centavos from public.account_balances where name = 'Ledger Empty Wallet (fake)'),
  0::numeric, 'an account with no rows has balance 0');
select is(
  (select balance_centavos from public.account_balances where name = 'Test Vault (fake)'),
  10000::numeric, 'owner fixture account: pending 20000 ignored');

-- Reversal of the owner fixture via function, then owner-level reversal-of-reversal / duplicate
select lives_ok(
  $$select public.reverse_transaction('fb000000-0000-4000-8000-000000000001', 'fixture undo')$$,
  'admin reverses the fixture row');
select is(
  (select balance_centavos from public.account_balances where name = 'Test Vault (fake)'),
  0::numeric, 'reversal nets the account to zero');

-- Amount cap via the function
select throws_ok(
  $$select public.record_transaction('2026-03-10', 'receipt', 'in', 100000000000001,
      'fa000000-0000-4000-8000-000000000002', 'over cap', null, 'none', null, true)$$,
  '22023', 'amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)',
  'record_transaction rejects cap + 1');
select lives_ok(
  $$select public.record_transaction('2026-03-10', 'receipt', 'in', 100000000000000,
      'fa000000-0000-4000-8000-000000000002', 'fn at cap', null, 'none', null, true)$$,
  'record_transaction accepts an amount at the cap');
-- 101 approved rows at the cap = 1.01e16 centavos > 2^53: the view stays exact and readable.
select is(
  (select balance_centavos::text || '/' || approved_in_centavos::text || '/' || approved_count
     from public.account_balances where name = 'Cap Vault (fake)'),
  '10100000000000000/10100000000000000/101',
  'balance view stays readable and exact with many rows at the cap');
select ok(
  (select balance_centavos > 9007199254740991 from public.account_balances
    where name = 'Cap Vault (fake)'),
  'the cap-account balance exceeds 2^53 without error');

-- Inactive accounts take no new rows
select lives_ok(
  $$update public.financial_accounts set is_active = false
     where name = 'Ledger Empty Wallet (fake)'$$,
  'admin can deactivate an account');
select throws_ok(
  $$select public.record_transaction('2026-03-10', 'receipt', 'in', 100,
      (select id from public.financial_accounts where name = 'Ledger Empty Wallet (fake)'), 'x')$$,
  '22023', 'financial account not found or inactive', 'cannot record into an inactive account');

-- Admin-level transition via the approve function cannot touch anything else: checked above by
-- the owner tests (trigger) and the missing UPDATE grant.
reset role;

-- Owner cannot bypass the reversal rules either.
-- (S14 fixture: fund the vault so the D12 overdraft guard, which also covers reversals, does not
-- pre-empt the unique-key check this assertion is about.)
insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, recorded_by, approval_status, approved_by, approved_at)
values ('TX-900029', '2026-03-03', 'receipt', 'in', 10000, 'fa000000-0000-4000-8000-000000000001',
  'S14 fixture: funds for the D12 guard', 'f1111111-1111-4111-8111-111111111111', 'approved',
  'f1111111-1111-4111-8111-111111111111', now());
select throws_ok(
  $$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, approved_by,
      approved_at, reverses_transaction_id)
    values ('TX-900030', '2026-03-03', 'reversal', 'out', 10000,
      'fa000000-0000-4000-8000-000000000001', 'second reversal',
      'f1111111-1111-4111-8111-111111111111', 'approved',
      'f1111111-1111-4111-8111-111111111111', now(), 'fb000000-0000-4000-8000-000000000001')$$,
  '23505', null, 'owner cannot reverse an original a second time (unique)');
select throws_ok(
  format($$insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
      amount_centavos, account_id, description, recorded_by, approval_status, approved_by,
      approved_at, reverses_transaction_id)
    values ('TX-900031', '2026-03-03', 'reversal', 'in', 10000,
      'fa000000-0000-4000-8000-000000000001', 'reverse the reversal',
      'f1111111-1111-4111-8111-111111111111', 'approved',
      'f1111111-1111-4111-8111-111111111111', now(), %L)$$,
    (select id from public.financial_transactions
      where reverses_transaction_id = 'fb000000-0000-4000-8000-000000000001')),
  '23514', 'a reversal cannot itself be reversed', 'owner cannot reverse a reversal');
select throws_ok(
  $$update public.financial_transactions set description = 'x'
     where reverses_transaction_id = 'fb000000-0000-4000-8000-000000000001'$$,
  '42501', null, 'a reversal row is immutable');
select throws_ok(
  $$update public.financial_transactions set rejection_reason = 'x', approval_status = 'rejected',
       rejected_by = 'f1111111-1111-4111-8111-111111111111', rejected_at = now()
     where description = 'L-D'$$,
  '42501', null, 'a rejected row cannot be updated');
select throws_ok(
  $$update public.financial_transactions set approval_status = 'pending'
     where id = 'fb000000-0000-4000-8000-000000000002'$$,
  '42501', null, 'pending → pending is not a valid transition');
select lives_ok(
  $$update public.financial_transactions
       set approval_status = 'approved', approved_by = 'f1111111-1111-4111-8111-111111111111',
           approved_at = now()
     where id = 'fb000000-0000-4000-8000-000000000002'$$,
  'owner: a pending row may transition to approved (decision fields only)');

-- ===========================================================================
-- Member: sees nothing, cannot call anything
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is_empty($$select 1 from public.financial_accounts$$, 'member reads no accounts');
select is_empty($$select 1 from public.financial_transactions$$, 'member reads no transactions');
select is_empty(
  $$select 1 from public.financial_transactions where member_id = 'f3333333-3333-4333-8333-333333333333'$$,
  'member cannot read even rows tagged with their own member id');
select is_empty($$select 1 from public.account_balances$$, 'member reads no balances');
select throws_ok(
  $$select public.record_transaction('2026-03-01', 'receipt', 'in', 100,
      'fa000000-0000-4000-8000-000000000001', 'member')$$,
  '42501', null, 'member cannot record');
select throws_ok(
  $$select public.approve_transaction('fb000000-0000-4000-8000-000000000002')$$,
  '42501', null, 'member cannot approve');
select throws_ok(
  $$select public.reject_transaction('fb000000-0000-4000-8000-000000000002', 'x')$$,
  '42501', null, 'member cannot reject');
select throws_ok(
  $$select public.reverse_transaction('fb000000-0000-4000-8000-000000000001', 'x')$$,
  '42501', null, 'member cannot reverse');
select throws_ok(
  $$insert into public.financial_accounts (name, type) values ('Member account (fake)', 'cash')$$,
  '42501', null, 'member cannot create an account');
select lives_ok(
  $$update public.financial_accounts set is_active = false$$,
  'member UPDATE of accounts runs but matches no rows (RLS)');
reset role;
select is(
  (select count(*)::int from public.financial_accounts
    where name in ('Test Vault (fake)', 'Ledger Test Bank (fake)') and not is_active),
  0, 'member update changed nothing');

-- ===========================================================================
-- Anon: nothing
-- ===========================================================================
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select 1 from public.financial_accounts$$, '42501', null,
  'anon cannot read accounts');
select throws_ok($$select 1 from public.financial_transactions$$, '42501', null,
  'anon cannot read transactions');
select throws_ok($$select 1 from public.account_balances$$, '42501', null,
  'anon cannot read balances');
select throws_ok(
  $$select public.record_transaction('2026-03-01', 'receipt', 'in', 100,
      'fa000000-0000-4000-8000-000000000001', 'anon')$$,
  '42501', null, 'anon cannot record');
select throws_ok(
  $$select public.approve_transaction('fb000000-0000-4000-8000-000000000002')$$,
  '42501', null, 'anon cannot approve');
select throws_ok(
  $$select public.reverse_transaction('fb000000-0000-4000-8000-000000000001', 'x')$$,
  '42501', null, 'anon cannot reverse');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- Audit
-- ===========================================================================
select is(
  (select count(*)::int from public.audit_logs l
     join public.financial_transactions t on l.record_id = t.id::text
    where l.table_name = 'public.financial_transactions' and l.action = 'INSERT'
      and t.description = 'L-A' and l.actor_id = 'f1111111-1111-4111-8111-111111111111'),
  1, 'record_transaction is audited with the admin as actor');
select ok(
  (select bool_and(l.changed_fields @> array['approval_status', 'approved_by', 'approved_at'])
     from public.audit_logs l
     join public.financial_transactions t on l.record_id = t.id::text
    where l.table_name = 'public.financial_transactions' and l.action = 'UPDATE'
      and t.description = 'L-C'),
  'approval is audited (changed approval fields)');
select is(
  (select count(*)::int from public.audit_logs l
     join public.financial_transactions t on l.record_id = t.id::text
    where l.table_name = 'public.financial_transactions' and l.action = 'UPDATE'
      and t.description = 'L-D' and l.new_data ->> 'approval_status' = 'rejected'),
  1, 'rejection is audited');
select is(
  (select count(*)::int from public.audit_logs l
     join public.financial_transactions r on l.record_id = r.id::text
     join public.financial_transactions o on o.id = r.reverses_transaction_id
    where l.table_name = 'public.financial_transactions' and l.action = 'INSERT'
      and o.description = 'L-E'),
  1, 'reversal insert is audited');
select is(
  (select count(*)::int from public.audit_logs
    where table_name = 'public.financial_accounts' and action = 'INSERT'
      and new_data ->> 'name' in ('Ledger Test Bank (fake)', 'Ledger Empty Wallet (fake)')),
  2, 'account creation is audited');
select is(
  (select count(*)::int from public.audit_logs
    where table_name = 'public.financial_accounts' and action = 'UPDATE'
      and new_data ->> 'name' = 'Ledger Empty Wallet (fake)'
      and changed_fields @> array['is_active']),
  1, 'account deactivation is audited');
select is(
  (select count(*)::int from public.audit_logs
    where table_name = 'public.financial_transactions' and action = 'DELETE'),
  0, 'no ledger DELETE was ever audited');

select * from finish();
rollback;
