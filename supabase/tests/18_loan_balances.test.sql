-- S24 · Loan balances (loan_balances), quotes (loan_quote) and statements (loan_statement):
-- derived from the verified repayments' allocations and loan_state, never hand-maintained;
-- quotes are read-only and equal the TS engine (src/lib/loans quote()); paid interest is never
-- shown as unpaid (spec M5 / §11). Users are simulated with `set local role` +
-- `set local request.jwt.claims`; everything is rolled back. No setval.
--
-- Fixture loans F1 / F2 (docs/fixtures/loan-golden.json) are replayed through the internal
-- posting function public.loan_post_repayment() (it takes "today" as a parameter, so the 2028
-- dates of F2 work); F2's release is staged as the owner exactly like S22/S23's tests.
begin;
-- S33a (D26): test-only clock so the owner-staged 2028 golden fixture F2 is not "future".
set local app.manila_today_override = '2030-12-31';

select plan(59);

-- ===========================================================================
-- Quote checkpoints (fixture, postings applied so far, as-of date, interest accrued since the
-- last posting, unpaid interest total, principal outstanding, payoff). The Vitest cross-check
-- src/features/loans/balances-golden.test.ts parses THIS block and recomputes every row with
-- the TS engine (replay of the fixture events + quote()).
-- ===========================================================================
create temporary table _quote (
  fixture text not null,
  after_seq integer not null,
  as_of date not null,
  accrued bigint not null,
  unpaid_total bigint not null,
  principal bigint not null,
  payoff bigint not null,
  primary key (fixture, after_seq, as_of)
) on commit drop;
-- quote:begin
insert into _quote values
  ('F1', 0, '2026-02-01', 27419, 27419, 1000000, 1027419),
  ('F1', 1, '2026-02-15', 0, 0, 852419, 852419),
  ('F1', 1, '2026-03-01', 21311, 21311, 852419, 873730),
  ('F1', 3, '2026-04-25', 14703, 14703, 588132, 602835),
  ('F1', 3, '2026-05-20', 38608, 38608, 588132, 626740),
  ('F1', 4, '2026-06-30', 0, 0, 0, 0),
  ('F2', 0, '2028-02-15', 12875, 12875, 500000, 512875),
  ('F2', 1, '2028-02-29', 0, 14944, 500000, 514944),
  ('F2', 1, '2028-03-31', 25056, 40000, 500000, 540000),
  ('F2', 2, '2028-04-15', 0, 2473, 500000, 502473),
  ('F2', 3, '2028-05-01', 10733, 10733, 402473, 413206),
  ('F2', 3, '2028-06-01', 30856, 30856, 402473, 433329);
-- quote:end

-- Fixture payments (docs/fixtures/loan-golden.json F1 / F2, payment events only).
create temporary table _pay (
  fixture text not null,
  seq integer not null,
  paid_on date not null,
  amount bigint not null,
  primary key (fixture, seq)
) on commit drop;
insert into _pay values
  ('F1', 1, '2026-02-15', 200000), ('F1', 2, '2026-03-15', 300000),
  ('F1', 3, '2026-04-10', 30000), ('F1', 4, '2026-05-20', 626740),
  ('F2', 1, '2028-02-29', 10000), ('F2', 2, '2028-04-15', 50000),
  ('F2', 3, '2028-04-15', 100000);

-- Quotes actually returned (filled while replaying) with the balances at that moment.
create temporary table _got (
  fixture text not null,
  after_seq integer not null,
  as_of date not null,
  accrued bigint not null,
  unpaid_total bigint not null,
  principal bigint not null,
  payoff bigint not null,
  unpaid_posted bigint not null,
  sum_posted bigint not null,
  sum_paid_interest bigint not null,
  primary key (fixture, after_seq, as_of)
) on commit drop;

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_view('public', 'loan_balances', 'loan_balances exists');
select columns_are('public', 'loan_balances',
  array['loan_id', 'loan_code', 'member_id', 'status', 'loan_date', 'principal_centavos',
        'principal_paid_centavos', 'interest_posted_centavos', 'interest_paid_centavos',
        'principal_outstanding_centavos', 'unpaid_interest_posted_centavos', 'last_posted_on',
        'total_paid_centavos', 'repayment_count'],
  'loan_balances columns');
select has_view('public', 'loan_statement', 'loan_statement exists');
select columns_are('public', 'loan_statement',
  array['loan_id', 'loan_code', 'member_id', 'posting_seq', 'repayment_id', 'repayment_code',
        'paid_on', 'amount_centavos', 'payment_method', 'reference_no', 'accrued_from',
        'accrued_to', 'days', 'interest_posted_centavos', 'interest_paid_centavos',
        'principal_paid_centavos', 'unpaid_interest_after_centavos', 'principal_after_centavos'],
  'loan_statement columns');
select ok((select bool_and(c.reloptions @> array['security_invoker=true'])
             from pg_class c
            where c.oid in ('public.loan_balances'::regclass, 'public.loan_statement'::regclass)),
  'both views are security_invoker (RLS of the base tables applies)');
select is((select array_agg(format_type(a.atttypid, a.atttypmod) order by a.attname)
             from pg_attribute a
            where a.attrelid = 'public.loan_balances'::regclass
              and a.attname like '%centavos'),
  array_fill('bigint'::text, array[7]), 'every loan_balances money column is bigint centavos');
select ok((select p.prosecdef and p.provolatile = 's' and p.proconfig @> array['search_path=""']
             from pg_proc p where p.oid = 'public.loan_quote(uuid, date)'::regprocedure),
  'loan_quote is STABLE SECURITY DEFINER with an empty search_path');
select ok(has_function_privilege('authenticated', 'public.loan_quote(uuid, date)', 'execute')
  and not has_function_privilege('anon', 'public.loan_quote(uuid, date)', 'execute')
  and not has_function_privilege('service_role', 'public.loan_quote(uuid, date)', 'execute'),
  'only authenticated may execute loan_quote (ownership checked inside)');
select ok(has_table_privilege('authenticated', 'public.loan_balances', 'select')
  and has_table_privilege('authenticated', 'public.loan_statement', 'select')
  and not has_table_privilege('authenticated', 'public.loan_balances', 'insert, update, delete')
  and not has_table_privilege('authenticated', 'public.loan_statement', 'insert, update, delete')
  and not has_table_privilege('anon', 'public.loan_balances', 'select')
  and not has_table_privilege('anon', 'public.loan_statement', 'select')
  and not has_table_privilege('service_role', 'public.loan_balances', 'select, insert'),
  'views: authenticated read-only; anon / service_role nothing');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('e1111111-1111-4111-8111-111111111111', 'lb.admin.a@example.test'),
  ('e3333333-3333-4333-8333-333333333333', 'lb.member.x@example.test'),
  ('e4444444-4444-4444-8444-444444444444', 'lb.member.y@example.test'),
  ('e6666666-6666-4666-8666-666666666666', 'lb.unlinked@example.test');
update public.profiles set role = 'admin' where id = 'e1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status) values
  ('ea000000-0000-4000-8000-00000000000a', 'LBA-9400001', 'Fake Balance Admin Person', 'active'),
  ('ec000000-0000-4000-8000-00000000000c', 'LBX-9400003', 'Fake Balance Member X', 'active'),
  ('ed000000-0000-4000-8000-00000000000d', 'LBY-9400004', 'Fake Balance Member Y', 'active');
update public.profiles set member_id = 'ec000000-0000-4000-8000-00000000000c'
 where id = 'e3333333-3333-4333-8333-333333333333';
update public.profiles set member_id = 'ed000000-0000-4000-8000-00000000000d'
 where id = 'e4444444-4444-4444-8444-444444444444';
update public.profiles set linked_member_id = 'ea000000-0000-4000-8000-00000000000a'
 where id = 'e1111111-1111-4111-8111-111111111111';

insert into public.financial_accounts (id, name, type) values
  ('ef000000-0000-4000-8000-000000000001', 'Fake Balance Vault', 'cash');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
) values (date '2020-01-01', 'deposit', 'in', 100000000, 'ef000000-0000-4000-8000-000000000001',
  'Fake opening balance', 'e1111111-1111-4111-8111-111111111111', 'approved',
  'e1111111-1111-4111-8111-111111111111', now());

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids
select k, public.admin_create_loan_application(m::uuid, amt, term, 'Fake balance fixture')
  from (values
    ('f1', 'ec000000-0000-4000-8000-00000000000c', 1000000::bigint, 4),
    ('f2', 'ec000000-0000-4000-8000-00000000000c', 500000::bigint, 5),
    ('g', 'ed000000-0000-4000-8000-00000000000d', 100000::bigint, 3),
    ('p', 'ec000000-0000-4000-8000-00000000000c', 100000::bigint, 3)
  ) as v(k, m, amt, term);
-- g (member Y): approved and released today through the app path; no repayment.
select public.approve_loan((select id from _ids where k = 'g'), 100000, '5', null, null);
select public.release_loan((select id from _ids where k = 'g'),
  'ef000000-0000-4000-8000-000000000001');
reset role;
set local request.jwt.claims = '';

-- f1 / f2 (member X, rate 5): approved as owner with an early review date so the fixture
-- release dates are allowed.
update public.loans
   set status = 'approved', principal_centavos = a.requested_amount_centavos,
       monthly_rate_percent = 5, day_count_convention = 'actual_days_in_month',
       term_months = a.requested_term_months,
       reviewed_by = 'e1111111-1111-4111-8111-111111111111',
       reviewed_at = timestamptz '2026-01-10 09:00:00+08'
  from _ids i, public.loan_applications a
 where public.loans.id = i.id and i.k in ('f1', 'f2')
   and a.id = public.loans.application_id;

set local role authenticated;
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.release_loan((select id from _ids where k = 'f1'),
  'ef000000-0000-4000-8000-000000000001', date '2026-01-15');
reset role;
set local request.jwt.claims = '';

-- f2: released on 2028-01-31 (a future date), staged as the owner exactly like release_loan.
update public.loans
   set status = 'released', loan_date = date '2028-01-31', due_date = date '2028-06-30',
       released_by = 'e1111111-1111-4111-8111-111111111111', released_at = now()
 where id = (select id from _ids where k = 'f2');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, category,
  recorded_by, member_id, approval_status, approved_by, approved_at, source_table, source_id
) values (date '2028-01-31', 'loan_release', 'out', 500000,
  'ef000000-0000-4000-8000-000000000001', 'Fake staged release F2', 'none',
  'e1111111-1111-4111-8111-111111111111', 'ec000000-0000-4000-8000-00000000000c', 'approved',
  'e1111111-1111-4111-8111-111111111111', now(), 'public.loans', (select id from _ids where k = 'f2'));
insert into public.loan_reminder_schedule (loan_id, installment_no, due_date)
select (select id from _ids where k = 'f2'), n, (date '2028-01-31' + make_interval(months => n))::date
  from generate_series(1, 5) as n;
insert into public.loan_state (loan_id, principal_outstanding_centavos, unpaid_interest_centavos,
  interest_carry_num, interest_carry_den, accrued_from)
values ((select id from _ids where k = 'f2'), 500000, 0, 0, 1, date '2028-01-31');
update public.loans set status = 'active' where id = (select id from _ids where k = 'f2');

-- Helpers (temporary, dropped at rollback): post fixture payment n; record a quote checkpoint.
create function pg_temp.post(p_fixture text, p_seq integer) returns uuid
language sql as $$
  select public.loan_post_repayment('e1111111-1111-4111-8111-111111111111',
    (select id from _ids where k = lower(p_fixture)), p.amount, p.paid_on, 'cash',
    'ef000000-0000-4000-8000-000000000001', null, null, null, date '2028-12-31')
    from _pay p where p.fixture = p_fixture and p.seq = p_seq;
$$;
create function pg_temp.checkpoint(p_fixture text, p_after integer, p_as_of date) returns void
language sql as $$
  insert into _got
  select p_fixture, p_after, p_as_of, q.interest_accrued_since_last_posting_centavos,
         q.unpaid_interest_total_centavos, q.principal_outstanding_centavos, q.payoff_centavos,
         b.unpaid_interest_posted_centavos, b.interest_posted_centavos, b.interest_paid_centavos
    from public.loan_quote((select id from _ids where k = lower(p_fixture)), p_as_of) q
    join public.loan_balances b on b.loan_id = q.loan_id;
$$;

-- ===========================================================================
-- Replay F1 and F2, quoting (as the admin) at every checkpoint
-- ===========================================================================
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select pg_temp.checkpoint('F1', 0, date '2026-02-01');
insert into _ids values ('f1r1', pg_temp.post('F1', 1));
select pg_temp.checkpoint('F1', 1, date '2026-02-15');
select pg_temp.checkpoint('F1', 1, date '2026-03-01');

-- Paid interest never shown as unpaid (a payment that clears the interest).
select is((select row(interest_posted_centavos, interest_paid_centavos,
                      unpaid_interest_posted_centavos)::text
             from public.loan_balances where loan_id = (select id from _ids where k = 'f1')),
  '(52419,52419,0)', 'F1 #1 cleared the interest: posted 524.19, paid 524.19, unpaid 0');
select is((select unpaid_interest_total_centavos
             from public.loan_quote((select id from _ids where k = 'f1'), date '2026-02-15')),
  0::bigint, 'after a payment that clears interest, unpaid_interest_total excludes it (0)');

-- loan_quote is read-only.
create temporary table _ro on commit drop as
select (select row(s.*)::text from public.loan_state s
         where s.loan_id = (select id from _ids where k = 'f1')) as state,
       (select count(*) from public.repayment_allocations) as allocations,
       (select count(*) from public.financial_transactions) as ledger,
       (select count(*) from public.audit_logs) as audit_rows;
select count(*) from public.loan_quote((select id from _ids where k = 'f1'), date '2026-03-10');
select count(*) from public.loan_quote((select id from _ids where k = 'f1'), date '2027-12-31');
select is((select row(s.*)::text from public.loan_state s
            where s.loan_id = (select id from _ids where k = 'f1')),
  (select state from _ro), 'quoting changes nothing in loan_state');
select is(array[(select count(*) from public.repayment_allocations),
                (select count(*) from public.financial_transactions),
                (select count(*) from public.audit_logs)],
  (select array[allocations, ledger, audit_rows] from _ro),
  'quoting writes no allocation, ledger or audit row');

insert into _ids values ('f1r2', pg_temp.post('F1', 2));
insert into _ids values ('f1r3', pg_temp.post('F1', 3));
select pg_temp.checkpoint('F1', 3, date '2026-04-25');
select pg_temp.checkpoint('F1', 3, date '2026-05-20');
select throws_ok($$select * from public.loan_quote((select id from _ids where k = 'f1'),
    date '2026-04-09')$$,
  '22023', null, 'a quote date before the last posting date is refused');
insert into _ids values ('f1r4', pg_temp.post('F1', 4));
select pg_temp.checkpoint('F1', 4, date '2026-06-30');

select pg_temp.checkpoint('F2', 0, date '2028-02-15');
insert into _ids values ('f2r1', pg_temp.post('F2', 1));
select pg_temp.checkpoint('F2', 1, date '2028-02-29');
select pg_temp.checkpoint('F2', 1, date '2028-03-31');

-- Partial interest payment: unpaid = posted − paid exactly.
select is((select row(interest_posted_centavos, interest_paid_centavos,
                      unpaid_interest_posted_centavos, principal_paid_centavos)::text
             from public.loan_balances where loan_id = (select id from _ids where k = 'f2')),
  '(24944,10000,14944,0)',
  'F2 #1 paid part of the interest: unpaid = 249.44 − 100.00 = 149.44 exactly, no principal');
select is((select unpaid_interest_total_centavos
             from public.loan_quote((select id from _ids where k = 'f2'), date '2028-02-29')),
  14944::bigint, 'after a partial interest payment, unpaid_interest_total = posted − paid');

insert into _ids values ('f2r2', pg_temp.post('F2', 2));
select pg_temp.checkpoint('F2', 2, date '2028-04-15');
insert into _ids values ('f2r3', pg_temp.post('F2', 3));
select pg_temp.checkpoint('F2', 3, date '2028-05-01');
select pg_temp.checkpoint('F2', 3, date '2028-06-01');
set local request.jwt.claims = '';

select results_eq(
  $$select fixture, after_seq, as_of, accrued, unpaid_total, principal, payoff
      from _got order by fixture, after_seq, as_of$$,
  $$select fixture, after_seq, as_of, accrued, unpaid_total, principal, payoff
      from _quote order by fixture, after_seq, as_of$$,
  'loan_quote equals the TS engine quote() at every F1 / F2 checkpoint');
select is((select count(*)::int from _got
            where sum_paid_interest + unpaid_total <> sum_posted + accrued),
  0, 'Σ interest paid + unpaid interest total = Σ interest posted + newly accrued (every checkpoint)');
select is((select count(*)::int from _got where unpaid_total <> unpaid_posted + accrued
                                             or payoff <> unpaid_total + principal),
  0, 'unpaid total = posted unpaid + accrued; payoff = unpaid total + principal');
select is((select payoff from _got where fixture = 'F1' and after_seq = 3
                                     and as_of = date '2026-05-20'),
  (select amount from _pay where fixture = 'F1' and seq = 4),
  'F1: the quote on 2026-05-20 is exactly the fixture payoff payment (626,740)');
select is((select payoff from _got where fixture = 'F2' and as_of = date '2028-06-01'),
  433329::bigint, 'F2: the quote on 2028-06-01 equals the fixture payoff_quote (433,329)');

-- ===========================================================================
-- loan_balances
-- ===========================================================================
select is((select row(principal_centavos, principal_paid_centavos, interest_posted_centavos,
                      interest_paid_centavos, principal_outstanding_centavos,
                      unpaid_interest_posted_centavos, last_posted_on, total_paid_centavos,
                      repayment_count, status::text)::text
             from public.loan_balances where loan_id = (select id from _ids where k = 'f1')),
  '(1000000,1000000,156740,156740,0,0,2026-05-20,1156740,4,fully_paid)',
  'F1 fully paid: principal 10,000.00 all paid; interest 1,567.40 posted and paid; nothing owed');
select is((select row(principal_centavos, principal_paid_centavos, interest_posted_centavos,
                      interest_paid_centavos, principal_outstanding_centavos,
                      unpaid_interest_posted_centavos, last_posted_on, total_paid_centavos,
                      repayment_count)::text
             from public.loan_balances where loan_id = (select id from _ids where k = 'f2')),
  '(500000,97527,62473,62473,402473,0,2028-04-15,160000,3)',
  'F2 after three payments: derived sums and state');
select is((select row(principal_paid_centavos, interest_paid_centavos,
                      principal_outstanding_centavos, unpaid_interest_posted_centavos,
                      total_paid_centavos, repayment_count, last_posted_on = loan_date)::text
             from public.loan_balances where loan_id = (select id from _ids where k = 'g')),
  '(0,0,100000,0,0,0,t)', 'a released loan without repayments: nothing paid, last posting = loan date');
select is((select count(*)::int from public.loan_balances
            where loan_id = (select id from _ids where k = 'p')),
  0, 'an unreleased (pending) loan has no balances row');

-- Consistency over ALL loans (seed + fixtures).
select is((select count(*)::int from public.loan_balances),
  (select count(*)::int from public.loan_state),
  'every released loan (every loan_state) has exactly one balances row');
select is((select count(*)::int from public.loan_balances
            where principal_outstanding_centavos <> principal_centavos - principal_paid_centavos),
  0, 'all loans: principal_outstanding (state) = principal − Σ principal paid (allocations)');
select is((select count(*)::int from public.loan_balances
            where unpaid_interest_posted_centavos
                  <> interest_posted_centavos - interest_paid_centavos),
  0, 'all loans: unpaid interest (state) = Σ interest posted − Σ interest paid');
select is((select count(*)::int from public.loan_balances
            where total_paid_centavos <> principal_paid_centavos + interest_paid_centavos),
  0, 'all loans: Σ amounts paid = Σ principal paid + Σ interest paid');
select is((select count(*)::int from public.loan_balances
            where principal_paid_centavos > principal_centavos
               or interest_paid_centavos > interest_posted_centavos
               or principal_outstanding_centavos < 0 or unpaid_interest_posted_centavos < 0),
  0, 'all loans: nothing overpaid, nothing negative');
select is((select count(*)::int from public.loan_balances b
            where b.repayment_count > 0 and not exists (
              select 1 from public.loan_statement s
               where s.loan_id = b.loan_id and s.posting_seq = b.repayment_count
                 and s.principal_after_centavos = b.principal_outstanding_centavos
                 and s.unpaid_interest_after_centavos = b.unpaid_interest_posted_centavos
                 and s.paid_on = b.last_posted_on)),
  0, 'all loans: the last statement row equals the balances (principal / unpaid / date)');
select ok((select count(*) from public.loan_balances where repayment_count > 0) >= 3,
  'the consistency checks are not vacuous (seed + F1 + F2 have repayments)');
select is((select count(*)::int from public.loan_balances b
            where (b.status = 'fully_paid')
              is distinct from (b.principal_outstanding_centavos = 0
                                and b.unpaid_interest_posted_centavos = 0)),
  0, 'all loans: fully_paid exactly when principal and unpaid interest are 0');
-- At the last posting date nothing new has accrued: the quote is exactly the posted balances.
set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is((select count(*)::int from public.loan_balances b,
                  lateral public.loan_quote(b.loan_id, b.last_posted_on) q
            where q.interest_accrued_since_last_posting_centavos <> 0
               or q.unpaid_interest_total_centavos <> b.unpaid_interest_posted_centavos
               or q.principal_outstanding_centavos <> b.principal_outstanding_centavos),
  0, 'all loans: a quote on the last posting date equals the posted balances');
set local request.jwt.claims = '';

-- ===========================================================================
-- loan_statement
-- ===========================================================================
select results_eq(
  $$select posting_seq, paid_on, amount_centavos, interest_posted_centavos,
           interest_paid_centavos, principal_paid_centavos, unpaid_interest_after_centavos,
           principal_after_centavos, days
      from public.loan_statement where loan_id = (select id from _ids where k = 'f1')$$,
  $$values (1, date '2026-02-15', 200000::bigint, 52419::bigint, 52419::bigint, 147581::bigint,
            0::bigint, 852419::bigint, 31),
           (2, date '2026-03-15', 300000, 40559, 40559, 259441, 0, 592978, 28),
           (3, date '2026-04-10', 30000, 25154, 25154, 4846, 0, 588132, 26),
           (4, date '2026-05-20', 626740, 38608, 38608, 588132, 0, 0, 40)$$,
  'F1 statement: one row per allocation in posting order = golden fixture');
select results_eq(
  $$select posting_seq, interest_posted_centavos, interest_paid_centavos,
           principal_paid_centavos, unpaid_interest_after_centavos, principal_after_centavos
      from public.loan_statement where loan_id = (select id from _ids where k = 'f2')$$,
  $$values (1, 24944::bigint, 10000::bigint, 0::bigint, 14944::bigint, 500000::bigint),
           (2, 37529, 50000, 0, 2473, 500000),
           (3, 0, 2473, 97527, 0, 402473)$$,
  'F2 statement: partial interest, then interest + principal on the same day');
select is((select string_agg(repayment_code, ',' order by posting_seq)
             from public.loan_statement where loan_id = (select id from _ids where k = 'f1')),
  (select string_agg(r.repayment_code, ',' order by r.posting_seq)
     from public.loan_repayments r where r.loan_id = (select id from _ids where k = 'f1')),
  'statement rows carry the repayment codes');
select is((select count(*)::int from public.loan_statement),
  (select count(*)::int from public.loan_repayments),
  'exactly one statement row per verified repayment (pending submissions never appear)');

-- ===========================================================================
-- Who sees / quotes what
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"e3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select set_eq($$select loan_id from public.loan_balances$$,
  $$select id from _ids where k in ('f1', 'f2')$$,
  'member X sees exactly the balances of their own released loans');
select is((select count(*)::int from public.loan_statement
            where member_id <> 'ec000000-0000-4000-8000-00000000000c'),
  0, 'member X sees only their own statement rows');
select is((select count(*)::int from public.loan_statement), 7,
  'member X sees all 7 of their statement rows');
select is((select payoff_centavos from public.loan_quote((select id from _ids where k = 'f2'),
            date '2028-06-01')), 433329::bigint, 'member X can quote their own loan');
select throws_ok($$select * from public.loan_quote((select id from _ids where k = 'g'))$$,
  '42501', 'loan not found or not accessible', 'member X cannot quote member Y''s loan');
select throws_ok($$select * from public.loan_quote(gen_random_uuid())$$,
  '42501', 'loan not found or not accessible',
  'a non-existent loan gives the same error to a member (no existence leak)');
select throws_ok($$select * from public.loan_quote((select id from _ids where k = 'p'))$$,
  '22023', null, 'quoting an own unreleased loan is refused');

set local request.jwt.claims = '{"sub":"e4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select set_eq($$select loan_id from public.loan_balances$$,
  $$select id from _ids where k = 'g'$$, 'member Y sees only their own loan g');
select is((select count(*)::int from public.loan_statement), 0,
  'member Y has no statement rows (and sees none of member X''s)');
select throws_ok($$select * from public.loan_quote((select id from _ids where k = 'f1'),
    date '2026-06-30')$$,
  '42501', 'loan not found or not accessible', 'member Y cannot quote member X''s loan');
select is((select row(as_of = (now() at time zone 'Asia/Manila')::date, days,
                      interest_accrued_since_last_posting_centavos, unpaid_interest_total_centavos,
                      payoff_centavos)::text
             from public.loan_quote((select id from _ids where k = 'g'))),
  '(t,0,0,0,100000)',
  'default as-of is today (Asia/Manila): released today → 0 days, payoff = principal');

set local request.jwt.claims = '{"sub":"e6666666-6666-4666-8666-666666666666","role":"authenticated"}';
select is((select count(*)::int from public.loan_balances), 0,
  'an account without a member sees no balances');
select is((select count(*)::int from public.loan_statement), 0,
  'an account without a member sees no statement rows');
select throws_ok($$select * from public.loan_quote((select id from _ids where k = 'g'))$$,
  '42501', 'loan not found or not accessible', 'an account without a member cannot quote');

set local request.jwt.claims = '{"sub":"e1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select ok((select count(*) from public.loan_balances where loan_id in (select id from _ids)) = 3,
  'the admin sees every released loan''s balances');
select is((select payoff_centavos from public.loan_quote((select id from _ids where k = 'g'))),
  100000::bigint, 'the admin can quote any member''s loan');
select throws_ok($$select * from public.loan_quote(gen_random_uuid())$$,
  'P0002', 'loan not found', 'the admin gets "not found" for a non-existent loan');
select throws_ok($$select * from public.loan_quote(null)$$,
  '22004', null, 'a null loan id is refused');
reset role;

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.loan_balances$$,
  '42501', null, 'anon cannot read loan_balances');
select throws_ok($$select count(*) from public.loan_statement$$,
  '42501', null, 'anon cannot read loan_statement');
select throws_ok($$select * from public.loan_quote((select id from _ids where k = 'g'))$$,
  '42501', null, 'anon cannot call loan_quote');
reset role;
set local request.jwt.claims = '';

select * from finish();
rollback;
