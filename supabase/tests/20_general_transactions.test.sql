-- S27 · Receipts, disbursements, deposits, withdrawals (D6 category ↔ type rules, admin RPC,
-- approve/reject/reverse, D12, general_transactions view, income_expense_summary) and the S25
-- run_overdue_evaluation scheduler hardening.
-- Users are simulated with `set local role` + `set local request.jwt.claims`; everything is
-- rolled back. Owner-inserted fixtures carry explicit TX-97xxxx codes; RPC rows draw from the
-- sequence (a gap is the only non-rollbackable effect; no setval). Every fixture date is in
-- April 2026 (before "today"); reversal rows are dated today (Manila), so summaries that must
-- include them run up to today.
begin;

select plan(111);

-- ===========================================================================
-- Structure, privileges
-- ===========================================================================
select has_trigger('public', 'financial_transactions', 'financial_transactions_type_category_rules',
  'category ↔ type trigger exists');
select is((select tgtype & 2 = 0 and tgtype & 4 = 4 from pg_trigger
            where tgname = 'financial_transactions_type_category_rules'
              and tgrelid = 'public.financial_transactions'::regclass),
  true, 'the category ↔ type trigger is AFTER INSERT (not deferrable)');
select is((select tgdeferrable from pg_trigger
            where tgname = 'financial_transactions_type_category_rules'
              and tgrelid = 'public.financial_transactions'::regclass),
  false, 'the category ↔ type trigger is not deferrable');
select has_trigger('public', 'financial_transactions', 'audit_log_change',
  'financial_transactions is still audited');
select has_function('public', 'record_general_transaction',
  array['txn_type', 'txn_category', 'bigint', 'uuid', 'date', 'text', 'text', 'boolean'],
  'record_general_transaction exists');
select has_view('public', 'general_transactions', 'general_transactions view exists');
select has_function('public', 'income_expense_summary', array['date', 'date'],
  'income_expense_summary exists');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.oid in ('public.record_general_transaction(public.txn_type, public.txn_category, bigint, uuid, date, text, text, boolean)'::regprocedure,
                            'public.income_expense_summary(date, date)'::regprocedure,
                            'public.run_overdue_evaluation(date)'::regprocedure)),
  'new RPCs are SECURITY DEFINER with an empty search_path');
select ok((select c.reloptions @> array['security_invoker=true'] from pg_class c
            where c.oid = 'public.general_transactions'::regclass),
  'general_transactions is security_invoker');
select ok(has_function_privilege('authenticated',
    'public.record_general_transaction(public.txn_type, public.txn_category, bigint, uuid, date, text, text, boolean)', 'execute')
  and not has_function_privilege('anon',
    'public.record_general_transaction(public.txn_type, public.txn_category, bigint, uuid, date, text, text, boolean)', 'execute')
  and not has_function_privilege('service_role',
    'public.record_general_transaction(public.txn_type, public.txn_category, bigint, uuid, date, text, text, boolean)', 'execute'),
  'record_general_transaction: authenticated only (admin checked inside)');
select ok(has_function_privilege('authenticated', 'public.income_expense_summary(date, date)', 'execute')
  and not has_function_privilege('anon', 'public.income_expense_summary(date, date)', 'execute')
  and not has_function_privilege('service_role', 'public.income_expense_summary(date, date)', 'execute'),
  'income_expense_summary: authenticated only (admin checked inside)');
select ok(not has_function_privilege('authenticated',
    'public.financial_transactions_type_category_rules()', 'execute')
  and not has_function_privilege('anon', 'public.financial_transactions_type_category_rules()', 'execute'),
  'the trigger function is not executable by API roles');
select ok(has_table_privilege('authenticated', 'public.general_transactions', 'select')
  and not has_table_privilege('authenticated', 'public.general_transactions', 'insert, update, delete')
  and not has_table_privilege('anon', 'public.general_transactions', 'select')
  and not has_table_privilege('service_role', 'public.general_transactions', 'select'),
  'general_transactions: select for authenticated only (RLS + is_admin decide)');

-- Grandfathering / seed: every existing general row already satisfies the rules.
select is((select count(*)::int from public.financial_transactions t
            where (t.txn_type = 'receipt' and (t.direction <> 'in'
                     or t.category not in ('fee', 'penalty', 'other_income')))
               or (t.txn_type = 'disbursement' and (t.direction <> 'out'
                     or t.category not in ('operating', 'bank_charge', 'other_expense')))
               or (t.txn_type = 'deposit' and (t.direction <> 'in' or t.category <> 'none'))
               or (t.txn_type = 'withdrawal' and (t.direction <> 'out' or t.category <> 'none'))),
  0, 'seeded rows satisfy the D6 category ↔ type rules');
select ok((select count(*) from public.financial_transactions
            where txn_type in ('receipt', 'disbursement', 'deposit')) >= 3,
  'the seed has general rows (so the check above is not vacuous)');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('2a111111-1111-4111-8111-111111111111', 'gt.admin@example.test'),
  ('2a222222-2222-4222-8222-222222222222', 'gt.member@example.test');
update public.profiles set role = 'admin' where id = '2a111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, email) values
  ('2a333333-3333-4333-8333-333333333333', 'GT-9000001', 'Fake GT Member',
   'gt.member@example.test'),
  ('2a444444-4444-4444-8444-444444444444', 'GT-9000002', 'Fake GT Treasurer',
   'gt.treasurer@example.test');
update public.profiles set member_id = '2a333333-3333-4333-8333-333333333333'
 where id = '2a222222-2222-4222-8222-222222222222';
update public.profiles set linked_member_id = '2a444444-4444-4444-8444-444444444444'
 where id = '2a111111-1111-4111-8111-111111111111';

insert into public.financial_accounts (id, name, type) values
  ('2af00000-0000-4000-8000-000000000001', 'GT Vault (fake)', 'cash'),
  ('2af00000-0000-4000-8000-000000000002', 'GT Small (fake)', 'cash'),
  ('2af00000-0000-4000-8000-000000000003', 'GT Owner (fake)', 'cash');

-- ===========================================================================
-- Owner inserts: rules hold for every role, including the table owner
-- ===========================================================================
create function pg_temp.owner_insert(p_code text, p_type text, p_dir text, p_cat text)
returns void language sql as $$
  insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
    amount_centavos, account_id, description, category, recorded_by)
  values (p_code, date '2026-04-02', p_type::public.txn_type, p_dir::public.txn_direction, 100,
    '2af00000-0000-4000-8000-000000000003', 'owner probe', p_cat::public.txn_category,
    '2a111111-1111-4111-8111-111111111111');
$$;

select throws_like($$select pg_temp.owner_insert('TX-970001', 'receipt', 'in', 'none')$$,
  '%receipt is money in with an income category%', 'owner: receipt with category none refused');
select throws_like($$select pg_temp.owner_insert('TX-970002', 'receipt', 'in', 'loan_interest')$$,
  '%receipt is money in with an income category%',
  'owner: receipt with loan_interest refused (interest only via loan allocations)');
select throws_like($$select pg_temp.owner_insert('TX-970003', 'receipt', 'out', 'none')$$,
  '%receipt is money in%', 'owner: receipt as money out refused');
select throws_like($$select pg_temp.owner_insert('TX-970004', 'disbursement', 'out', 'none')$$,
  '%disbursement is money out with an expense category%',
  'owner: disbursement with category none refused');
select throws_like($$select pg_temp.owner_insert('TX-970005', 'disbursement', 'in', 'none')$$,
  '%disbursement is money out%', 'owner: disbursement as money in refused');
select throws_like($$select pg_temp.owner_insert('TX-970006', 'deposit', 'in', 'other_income')$$,
  '%deposit is money in with category none%', 'owner: deposit with an income category refused');
select throws_like($$select pg_temp.owner_insert('TX-970007', 'deposit', 'out', 'none')$$,
  '%deposit is money in%', 'owner: deposit as money out refused');
select throws_like($$select pg_temp.owner_insert('TX-970008', 'withdrawal', 'out', 'operating')$$,
  '%withdrawal is money out with category none%',
  'owner: withdrawal with an expense category refused');
select throws_like($$select pg_temp.owner_insert('TX-970009', 'withdrawal', 'in', 'none')$$,
  '%withdrawal is money out%', 'owner: withdrawal as money in refused');
select throws_ok($$select pg_temp.owner_insert('TX-970010', 'disbursement', 'out', 'fee')$$,
  '23514', null, 'owner: disbursement with an income category refused (S13 check)');
select lives_ok($$select pg_temp.owner_insert('TX-970011', 'receipt', 'in', 'fee')$$,
  'owner: receipt with fee accepted');
select lives_ok($$select pg_temp.owner_insert('TX-970012', 'receipt', 'in', 'penalty')$$,
  'owner: receipt with penalty accepted');
select lives_ok($$select pg_temp.owner_insert('TX-970013', 'disbursement', 'out', 'bank_charge')$$,
  'owner: (pending) disbursement with bank_charge accepted');
select lives_ok($$select pg_temp.owner_insert('TX-970014', 'deposit', 'in', 'none')$$,
  'owner: deposit with none accepted');
select lives_ok($$select pg_temp.owner_insert('TX-970015', 'withdrawal', 'out', 'none')$$,
  'owner: (pending) withdrawal with none accepted');
select lives_ok($$select pg_temp.owner_insert('TX-970016', 'transfer', 'in', 'none')$$,
  'owner: other types keep their existing rules (transfer with none)');
select lives_ok($$select pg_temp.owner_insert('TX-970017', 'adjustment', 'in', 'fee')$$,
  'owner: other types keep their existing rules (adjustment with an income category)');

-- Summary-exclusion probes on the owner account, approved, in April: a transfer and an
-- adjustment carrying an income category must never reach the income/expense summary.
insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, category, recorded_by, approval_status, approved_by,
  approved_at)
values
  ('TX-970020', date '2026-04-03', 'adjustment', 'in', 99999, '2af00000-0000-4000-8000-000000000003',
   'approved adjustment (excluded)', 'fee', '2a111111-1111-4111-8111-111111111111', 'approved',
   '2a111111-1111-4111-8111-111111111111', now()),
  ('TX-970021', date '2026-04-03', 'transfer', 'in', 88888, '2af00000-0000-4000-8000-000000000003',
   'approved transfer in (excluded)', 'none', '2a111111-1111-4111-8111-111111111111', 'approved',
   '2a111111-1111-4111-8111-111111111111', now()),
  ('TX-970022', date '2026-03-31', 'receipt', 'in', 4444, '2af00000-0000-4000-8000-000000000003',
   'approved fee before the range (excluded)', 'fee', '2a111111-1111-4111-8111-111111111111',
   'approved', '2a111111-1111-4111-8111-111111111111', now());
insert into public.financial_transactions (txn_code, txn_date, txn_type, direction,
  amount_centavos, account_id, description, category, recorded_by, approval_status, approved_by,
  approved_at)
values
  ('TX-970023', date '2026-03-15', 'disbursement', 'out', 3333,
   '2af00000-0000-4000-8000-000000000003', 'approved expense before the range (excluded)',
   'operating', '2a111111-1111-4111-8111-111111111111', 'approved',
   '2a111111-1111-4111-8111-111111111111', now());

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;

-- ===========================================================================
-- Admin: record_general_transaction
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"2a111111-1111-4111-8111-111111111111","role":"authenticated"}';

create function pg_temp.rec(p_k text, p_type text, p_cat text, p_amt bigint, p_acct text,
  p_date date, p_approve boolean)
returns void language sql as $$
  insert into _ids select p_k, public.record_general_transaction(p_type::public.txn_type,
    p_cat::public.txn_category, p_amt,
    case p_acct when 'vault' then '2af00000-0000-4000-8000-000000000001'::uuid
                else '2af00000-0000-4000-8000-000000000002'::uuid end,
    p_date, 'GT ' || p_k, 'REF-' || p_k, p_approve);
$$;

-- Vault (April): deposit 100000; receipts fee 5000 ✓, penalty 2000 (pending→approved),
-- other_income 3000 ✓ (later reversed), fee 7000 (pending forever); disbursements operating
-- 10000 ✓, bank_charge 500 (pending→rejected), other_expense 700 ✓ (later reversed);
-- withdrawal 20000 ✓.
select lives_ok($$select pg_temp.rec('dep', 'deposit', 'none', 100000, 'vault', '2026-04-01', true)$$,
  'admin: deposit (none) approved at entry');
select lives_ok($$select pg_temp.rec('fee', 'receipt', 'fee', 5000, 'vault', '2026-04-05', true)$$,
  'admin: receipt (fee) approved at entry');
select lives_ok($$select pg_temp.rec('pen', 'receipt', 'penalty', 2000, 'vault', '2026-04-06', false)$$,
  'admin: receipt (penalty) recorded pending');
select lives_ok($$select pg_temp.rec('oth', 'receipt', 'other_income', 3000, 'vault', '2026-04-07', true)$$,
  'admin: receipt (other_income) approved at entry');
select lives_ok($$select pg_temp.rec('fee2', 'receipt', 'fee', 7000, 'vault', '2026-04-08', false)$$,
  'admin: a second receipt (fee) left pending');
select lives_ok($$select pg_temp.rec('ops', 'disbursement', 'operating', 10000, 'vault', '2026-04-09', true)$$,
  'admin: disbursement (operating) approved at entry');
select lives_ok($$select pg_temp.rec('bnk', 'disbursement', 'bank_charge', 500, 'vault', '2026-04-10', false)$$,
  'admin: disbursement (bank_charge) recorded pending');
select lives_ok($$select pg_temp.rec('oex', 'disbursement', 'other_expense', 700, 'vault', '2026-04-11', true)$$,
  'admin: disbursement (other_expense) approved at entry');
select lives_ok($$select pg_temp.rec('wd', 'withdrawal', 'none', 20000, 'vault', '2026-04-12', true)$$,
  'admin: withdrawal (none) approved at entry');

select is((select array_agg(t.direction::text || ':' || t.approval_status::text order by k)
             from _ids i join public.financial_transactions t on t.id = i.id),
  array['out:pending', 'in:approved', 'in:approved', 'in:pending', 'out:approved', 'out:approved',
        'in:approved', 'in:pending', 'out:approved'],
  'direction derived from the type; status pending or approved per p_approve '
  '(order: bnk dep fee fee2 oex ops oth pen wd)');
select is((select row(t.recorded_by, t.approved_by, t.reference_no, t.member_id)::text
             from public.financial_transactions t where t.id = (select id from _ids where k = 'fee')),
  row('2a111111-1111-4111-8111-111111111111'::uuid, '2a111111-1111-4111-8111-111111111111'::uuid,
      'REF-fee', null::uuid)::text,
  'recorded_by / approved_by stamped with the caller; reference kept; no member');

-- Invalid combinations through the RPC
select throws_like($$select pg_temp.rec('x1', 'receipt', 'loan_interest', 100, 'vault', '2026-04-05', false)$$,
  '%income category%', 'RPC: receipt with loan_interest refused');
select throws_like($$select pg_temp.rec('x2', 'receipt', 'none', 100, 'vault', '2026-04-05', false)$$,
  '%income category%', 'RPC: receipt with none refused');
select throws_ok($$select pg_temp.rec('x3', 'disbursement', 'fee', 100, 'vault', '2026-04-05', false)$$,
  '23514', null, 'RPC: disbursement with an income category refused');
select throws_like($$select pg_temp.rec('x4', 'disbursement', 'none', 100, 'vault', '2026-04-05', false)$$,
  '%expense category%', 'RPC: disbursement with none refused');
select throws_like($$select pg_temp.rec('x5', 'deposit', 'other_income', 100, 'vault', '2026-04-05', false)$$,
  '%deposit is money in with category none%', 'RPC: deposit with an income category refused');
select throws_ok($$select pg_temp.rec('x6', 'withdrawal', 'operating', 100, 'vault', '2026-04-05', false)$$,
  '23514', null, 'RPC: withdrawal with an expense category refused');
select throws_ok($$select pg_temp.rec('x7', 'transfer', 'none', 100, 'vault', '2026-04-05', false)$$,
  '22023', null, 'RPC: transfers are not recorded here (S28)');
select throws_ok($$select pg_temp.rec('x8', 'contribution', 'none', 100, 'vault', '2026-04-05', false)$$,
  '22023', null, 'RPC: contributions are not recorded here');
select throws_ok($$select pg_temp.rec('x9', 'receipt', 'fee', 100, 'vault',
    ((now() at time zone 'Asia/Manila')::date + 1), false)$$,
  '22023', null, 'RPC: a future transaction date is refused');
select throws_ok($$select pg_temp.rec('x10', 'receipt', 'fee', 0, 'vault', '2026-04-05', false)$$,
  '22023', null, 'RPC: amount 0 refused');
select is((select count(*)::int from _ids where k like 'x%'), 0, 'no refused call left a row');

-- ===========================================================================
-- Approve / reject (once only; reason required)
-- ===========================================================================
select lives_ok($$select public.approve_transaction((select id from _ids where k = 'pen'))$$,
  'pending receipt approved');
select throws_ok($$select public.approve_transaction((select id from _ids where k = 'pen'))$$,
  '55000', null, 'approving twice is refused');
select throws_ok($$select public.reject_transaction((select id from _ids where k = 'pen'), 'late')$$,
  '55000', null, 'rejecting an approved row is refused');
select throws_ok($$select public.reject_transaction((select id from _ids where k = 'bnk'), '   ')$$,
  '22023', null, 'reject requires a reason');
select lives_ok($$select public.reject_transaction((select id from _ids where k = 'bnk'), 'duplicate')$$,
  'pending disbursement rejected with a reason');
select throws_ok($$select public.reject_transaction((select id from _ids where k = 'bnk'), 'again')$$,
  '55000', null, 'rejecting twice is refused');
select throws_ok($$select public.approve_transaction((select id from _ids where k = 'bnk'))$$,
  '55000', null, 'approving a rejected row is refused');
select is((select rejection_reason from public.financial_transactions
            where id = (select id from _ids where k = 'bnk')), 'duplicate', 'rejection reason kept');

-- ===========================================================================
-- Reverse approved rows (S13 semantics)
-- ===========================================================================
select throws_ok($$select public.reverse_transaction((select id from _ids where k = 'oth'), '  ')$$,
  '22023', null, 'reversal requires a reason');
select lives_ok($$insert into _ids select 'oth_r',
    public.reverse_transaction((select id from _ids where k = 'oth'), 'entered in error')$$,
  'approved receipt reversed');
select is((select row(t.txn_type, t.direction, t.category, t.amount_centavos, t.approval_status)::text
             from public.financial_transactions t where t.id = (select id from _ids where k = 'oth_r')),
  '(reversal,out,other_income,3000,approved)',
  'the reversal is approved, opposite direction, same category and amount');
select throws_ok($$select public.reverse_transaction((select id from _ids where k = 'oth'), 'again')$$,
  '55000', null, 'a row is reversed at most once');
select throws_ok($$select public.reverse_transaction((select id from _ids where k = 'fee2'), 'x')$$,
  '55000', null, 'a pending row cannot be reversed');
select throws_ok($$select public.reverse_transaction((select id from _ids where k = 'bnk'), 'x')$$,
  '55000', null, 'a rejected row cannot be reversed');
select lives_ok($$insert into _ids select 'oex_r',
    public.reverse_transaction((select id from _ids where k = 'oex'), 'refunded')$$,
  'approved disbursement reversed');
select is((select balance_centavos from public.account_balances
            where account_id = '2af00000-0000-4000-8000-000000000001'),
  (100000 + 5000 + 2000 + 3000 - 3000 - 10000 - 700 + 700 - 20000)::numeric,
  'vault balance = approved rows only, reversals netted');

-- ===========================================================================
-- D12 on the small account
-- ===========================================================================
select lives_ok($$select pg_temp.rec('s_dep', 'deposit', 'none', 1000, 'small', '2026-04-15', true)$$,
  'D12 setup: deposit 1000');
select lives_ok($$select pg_temp.rec('s_fee', 'receipt', 'fee', 500, 'small', '2026-04-15', true)$$,
  'D12 setup: fee receipt 500 (balance 1500)');
select throws_like($$select pg_temp.rec('s_big', 'disbursement', 'operating', 1501, 'small', '2026-04-16', true)$$,
  'insufficient funds%', 'D12: an approved-at-entry disbursement beyond the balance is refused');
select throws_like($$select pg_temp.rec('s_wbig', 'withdrawal', 'none', 1501, 'small', '2026-04-16', true)$$,
  'insufficient funds%', 'D12: an approved-at-entry withdrawal beyond the balance is refused');
select lives_ok($$select pg_temp.rec('s_ops', 'disbursement', 'operating', 1200, 'small', '2026-04-16', true)$$,
  'D12: disbursement 1200 within the balance (balance 300)');
select lives_ok($$select pg_temp.rec('s_pend', 'disbursement', 'operating', 400, 'small', '2026-04-17', false)$$,
  'D12: a pending outflow beyond the balance can be recorded');
select throws_like($$select public.approve_transaction((select id from _ids where k = 's_pend'))$$,
  'insufficient funds%', 'D12: approving an outflow beyond the balance is refused');
select is((select approval_status::text from public.financial_transactions
            where id = (select id from _ids where k = 's_pend')), 'pending',
  'D12: the refused approval leaves the row pending');
select throws_like($$select public.reverse_transaction((select id from _ids where k = 's_fee'), 'error')$$,
  'insufficient funds%', 'D12: reversing a receipt into overdraft is refused');
select is((select balance_centavos from public.account_balances
            where account_id = '2af00000-0000-4000-8000-000000000002'), 300::numeric,
  'D12: the small account never went negative');

-- ===========================================================================
-- income_expense_summary
-- ===========================================================================
create temporary table _sum on commit drop as
select * from public.income_expense_summary(date '2026-04-01',
  (now() at time zone 'Asia/Manila')::date);
select is((select array_agg(s.kind || ':' || s.category::text order by s.n)
             from public.income_expense_summary(date '2026-04-01', date '2026-04-30')
                  with ordinality as s(kind, category, a, r, net, ac, rc, n)),
  array['income:fee', 'income:penalty', 'income:other_income',
        'expense:operating', 'expense:bank_charge', 'expense:other_expense'],
  'summary: one row per D6 receipt/disbursement category, income first (loan_interest excluded)');
select is((select row(approved_centavos, reversed_centavos, net_centavos, approved_count)::text
             from _sum where category = 'fee'),
  '(5500,0,5500,2)',
  'summary fee: approved receipts only (pending fee, adjustment and pre-range fee excluded)');
select is((select net_centavos from _sum where category = 'penalty'), 2000::numeric,
  'summary penalty: the approved-after-pending receipt counts');
select is((select row(approved_centavos, reversed_centavos, net_centavos, reversed_count)::text
             from _sum where category = 'other_income'),
  '(3000,3000,0,1)', 'summary other_income: the reversal row subtracts');
select is((select net_centavos from _sum where category = 'operating'), 11200::numeric,
  'summary operating: approved disbursements (pending/refused and pre-range excluded)');
select is((select row(approved_centavos, net_centavos)::text from _sum where category = 'bank_charge'),
  '(0,0)', 'summary bank_charge: the rejected disbursement counts zero');
select is((select row(approved_centavos, reversed_centavos, net_centavos)::text
             from _sum where category = 'other_expense'),
  '(700,700,0)', 'summary other_expense: the reversed disbursement nets to zero');
select is((select sum(net_centavos) from _sum where kind = 'income'), 7500::numeric,
  'summary: transfers, deposits and adjustments never count as income');
select is((select pg_typeof(net_centavos)::text from _sum limit 1), 'numeric',
  'summary amounts are exact numeric');
select is((select sum(net_centavos) from public.income_expense_summary(date '2026-04-01',
             date '2026-04-30') where category = 'other_income'), 3000::numeric,
  'summary: a reversal dated outside the range does not net inside it');
select throws_ok($$select * from public.income_expense_summary(date '2026-05-01', date '2026-04-01')$$,
  '22023', null, 'summary: from after to is refused');

-- ===========================================================================
-- general_transactions view
-- ===========================================================================
select is((select count(*)::int from public.general_transactions
            where account_id in ('2af00000-0000-4000-8000-000000000001',
                                 '2af00000-0000-4000-8000-000000000002')),
  (select count(*)::int from _ids), 'view: every recorded row (incl. reversals) on the GT accounts');
select is((select count(*)::int from public.general_transactions
            where txn_type not in ('receipt', 'disbursement', 'deposit', 'withdrawal', 'reversal')),
  0, 'view: only the four types and their reversals (no transfer/adjustment/contribution/loan)');
select is((select count(*)::int from public.general_transactions
            where txn_code in ('TX-970016', 'TX-970017', 'TX-970020', 'TX-970021')),
  0, 'view: owner transfer and adjustment rows are excluded');
select is((select row(account_name, category, approval_status, recorded_by_name, approved_by_name,
                      reversed_by_txn_code is not null)::text
             from public.general_transactions where id = (select id from _ids where k = 'oth')),
  '("GT Vault (fake)",other_income,approved,"Fake GT Treasurer","Fake GT Treasurer",t)',
  'view: account name, category, status, recorded/approved by and the reversal link');
select is((select row(txn_type, base_type, reverses_txn_code is not null)::text
             from public.general_transactions where id = (select id from _ids where k = 'oth_r')),
  '(reversal,receipt,t)', 'view: a reversal row carries its original''s type');
select is((select amount_centavos from public.general_transactions
            where id = (select id from _ids where k = 'dep')), 100000::bigint,
  'view: amounts are exact bigint centavos');

-- ===========================================================================
-- Audit
-- ===========================================================================
select is((select count(*)::int from public.audit_logs l
            where l.table_name = 'public.financial_transactions' and l.action = 'INSERT'
              and l.record_id in (select id::text from _ids)),
  (select count(*)::int from _ids), 'audit: one INSERT row per recorded transaction');
select ok(exists (select 1 from public.audit_logs l
                   where l.table_name = 'public.financial_transactions' and l.action = 'UPDATE'
                     and l.record_id = (select id::text from _ids where k = 'bnk')
                     and l.actor_id = '2a111111-1111-4111-8111-111111111111'),
  'audit: the rejection is logged with the admin as actor');
reset role;

-- ===========================================================================
-- Member / anon
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"2a222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is((select count(*)::int from public.general_transactions), 0,
  'member: general_transactions shows nothing');
select throws_ok($$select pg_temp.rec('m1', 'receipt', 'fee', 100, 'vault', '2026-04-05', false)$$,
  '42501', null, 'member: cannot record a general transaction');
select throws_ok($$select * from public.income_expense_summary(date '2026-04-01', date '2026-04-30')$$,
  '42501', null, 'member: cannot read the income/expense summary');
select throws_ok($$select public.approve_transaction((select id from _ids where k = 'fee2'))$$,
  '42501', null, 'member: cannot approve');
select throws_ok($$select public.reject_transaction((select id from _ids where k = 'fee2'), 'x')$$,
  '42501', null, 'member: cannot reject');
select throws_ok($$select public.reverse_transaction((select id from _ids where k = 'fee'), 'x')$$,
  '42501', null, 'member: cannot reverse');
reset role;
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.general_transactions$$,
  '42501', null, 'anon: cannot read general_transactions');
select throws_ok($$select * from public.income_expense_summary(date '2026-04-01', date '2026-04-30')$$,
  '42501', null, 'anon: cannot call income_expense_summary');
select throws_ok($$select public.record_general_transaction('receipt', 'fee', 100,
    '2af00000-0000-4000-8000-000000000001', date '2026-04-05', 'anon')$$,
  '42501', null, 'anon: cannot call record_general_transaction');
reset role;

-- ===========================================================================
-- S25 hardening: run_overdue_evaluation scheduler path requires the postgres session/role
-- ===========================================================================
set local request.jwt.claims = '';
set local role authenticated;
select throws_ok($$select * from public.run_overdue_evaluation(date '2026-06-30')$$,
  '42501', null, 'authenticated with empty JWT claims cannot act as the scheduler');
reset role;
set local role authenticated;
set local request.jwt.claims = '{}';
select throws_ok($$select * from public.run_overdue_evaluation(date '2026-06-30')$$,
  '42501', null, 'authenticated with claims lacking role/sub cannot act as the scheduler');
reset role;
set local request.jwt.claims = '';
select lives_ok($$select * from public.run_overdue_evaluation(date '2026-06-30')$$,
  'the scheduler role (postgres, no JWT) may run the check for any date');

select * from finish();
rollback;
