-- S25 · Overdue detection (D19): loan_interest_obligation, the D19 assessment, the status
-- transitions, the repayment hook, run_overdue_evaluation, the evaluation log (immutable, RLS,
-- audited), the maturity setting and the pg_cron job. Every evaluation passes an explicit date
-- (no clock dependence); users are simulated with `set local role` + request.jwt.claims;
-- everything is rolled back. No setval.
--
-- Loans (all 1,000,000 centavos at 5% / month, actual_days_in_month, released 2026-01-15, so the
-- reminders are 02-15, 03-15, 04-15, 05-15 …):
--   a  (term 4) — golden fixture F1's payment path (docs/fixtures/loan-golden.json);
--   b  (term 3) — no payment by reminder #1 + grace → overdue; partial interest → still overdue;
--                 interest + principal → cured (partially_paid);
--   c  (term 2) — interest-only payments: principal outstanding but current; maturity on / off;
--                 cured without principal → active;
--   e  (term 3, member Y) — interest paid on the last grace day → not overdue;
--   f2 (term 5) — golden fixture F2's path (released 2028-01-31, staged like S23/S24).
begin;
-- S33a (D26): test-only clock so the owner-staged 2028 golden fixture F2 is not "future".
set local app.manila_today_override = '2030-12-31';

select plan(92);

-- ===========================================================================
-- Obligation checkpoints on the golden paths (fixture, as-of date, obligation in centavos) and
-- the fixture payments. The Vitest cross-check src/lib/loans/overdue.test.ts parses THESE two
-- blocks and recomputes every obligation with the TS engine (interestObligation()).
-- ===========================================================================
create temporary table _obl (
  fixture text not null,
  as_of date not null,
  obligation bigint not null,
  primary key (fixture, as_of)
) on commit drop;
-- obligation:begin
insert into _obl values
  ('F1', '2026-01-15', 0),
  ('F1', '2026-02-01', 27419),
  ('F1', '2026-02-15', 52419),
  ('F1', '2026-03-15', 92978),
  ('F1', '2026-04-10', 118132),
  ('F1', '2026-04-15', 123033),
  ('F1', '2026-05-15', 151997),
  ('F1', '2026-05-20', 156740),
  ('F1', '2026-06-30', 156740),
  ('F2', '2028-02-29', 24944),
  ('F2', '2028-03-31', 50000),
  ('F2', '2028-04-15', 62473),
  ('F2', '2028-04-30', 72535),
  ('F2', '2028-06-01', 93329);
-- obligation:end
-- payments:begin
create temporary table _pay (fixture text, seq integer, paid_on date, amount bigint) on commit drop;
insert into _pay values
  ('F1', 1, '2026-02-15', 200000), ('F1', 2, '2026-03-15', 300000),
  ('F1', 3, '2026-04-10', 30000), ('F1', 4, '2026-05-20', 626740),
  ('F2', 1, '2028-02-29', 10000), ('F2', 2, '2028-04-15', 50000),
  ('F2', 3, '2028-04-15', 100000);
-- payments:end

create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_table('public', 'loan_overdue_evaluations', 'loan_overdue_evaluations exists');
select columns_are('public', 'loan_overdue_evaluations',
  array['id', 'loan_id', 'member_id', 'evaluated_on', 'source', 'actor_id', 'grace_days',
        'reminder_no', 'due_date', 'grace_ends_on', 'obligation_centavos',
        'interest_paid_by_grace_centavos', 'interest_paid_to_date_centavos',
        'interest_shortfall_centavos', 'maturity_rule_enabled', 'maturity_flag',
        'balance_centavos', 'result', 'reason', 'previous_status', 'new_status', 'created_at'],
  'loan_overdue_evaluations columns');
select is((select array_agg(format_type(a.atttypid, a.atttypmod) order by a.attname)
             from pg_attribute a
            where a.attrelid = 'public.loan_overdue_evaluations'::regclass
              and a.attname like '%centavos'),
  array_fill('bigint'::text, array[5]), 'every evaluation money column is bigint centavos');
select ok((select relrowsecurity from pg_class
            where oid = 'public.loan_overdue_evaluations'::regclass), 'RLS is enabled');
select has_trigger('public', 'loan_overdue_evaluations', 'audit_log_change',
  'evaluations are audited');
select has_column('public', 'system_settings', 'overdue_on_maturity_balance',
  'system_settings.overdue_on_maturity_balance exists');
select is((select overdue_on_maturity_balance from public.system_settings where id), true,
  'the maturity rule defaults to on (D19)');
select ok(has_column_privilege('authenticated', 'public.system_settings',
  'overdue_on_maturity_balance', 'update'), 'admins can edit the maturity rule (RLS: admin only)');
select ok((select p.prosecdef and p.proconfig @> array['search_path=""']
             from pg_proc p where p.oid = 'public.evaluate_loan_overdue(uuid, date)'::regprocedure)
  and (select p.prosecdef and p.proconfig @> array['search_path=""']
             from pg_proc p where p.oid = 'public.run_overdue_evaluation(date)'::regprocedure),
  'evaluate_loan_overdue / run_overdue_evaluation are SECURITY DEFINER with an empty search_path');
select ok(has_function_privilege('authenticated', 'public.run_overdue_evaluation(date)', 'execute')
  and not has_function_privilege('anon', 'public.run_overdue_evaluation(date)', 'execute')
  and not has_function_privilege('service_role', 'public.run_overdue_evaluation(date)', 'execute'),
  'only authenticated may call run_overdue_evaluation (admin checked inside)');
select is((select count(*)::int from unnest(array[
             'public.evaluate_loan_overdue(uuid, date)',
             'public.loan_interest_obligation(uuid, date)',
             'public.loan_overdue_assess(uuid, date)',
             'public.loan_overdue_apply(uuid, date, public.loan_status, text, uuid)',
             'public.loan_post_repayment(uuid, uuid, bigint, date, public.payment_method, uuid, text, text, uuid, date)'
           ]) f, unnest(array['anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, f, 'execute')),
  0, 'internal functions are not executable by any API role');
select ok(has_table_privilege('authenticated', 'public.loan_overdue_evaluations', 'select')
  and not has_table_privilege('authenticated', 'public.loan_overdue_evaluations',
                              'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.loan_overdue_evaluations', 'select')
  and not has_table_privilege('service_role', 'public.loan_overdue_evaluations', 'select, insert'),
  'evaluations: authenticated read-only; anon / service_role nothing');
select ok(not exists (select 1 from pg_available_extensions
                       where name = 'pg_cron' and installed_version is not null)
  or exists (select 1 from cron.job where jobname = 'overdue-daily'
               and schedule = '5 16 * * *'
               and command = 'select public.run_overdue_evaluation()'),
  'pg_cron (when installed): job overdue-daily at 16:05 UTC = 00:05 Asia/Manila');

-- ===========================================================================
-- Fixtures (as postgres)
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('f1111111-1111-4111-8111-111111111111', 'od.admin@example.test'),
  ('f3333333-3333-4333-8333-333333333333', 'od.member.x@example.test'),
  ('f4444444-4444-4444-8444-444444444444', 'od.member.y@example.test');
update public.profiles set role = 'admin' where id = 'f1111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status) values
  ('fa000000-0000-4000-8000-00000000000a', 'ODA-9500001', 'Fake Overdue Admin Person', 'active'),
  ('fc000000-0000-4000-8000-00000000000c', 'ODX-9500003', 'Fake Overdue Member X', 'active'),
  ('fd000000-0000-4000-8000-00000000000d', 'ODY-9500004', 'Fake Overdue Member Y', 'active');
update public.profiles set member_id = 'fc000000-0000-4000-8000-00000000000c'
 where id = 'f3333333-3333-4333-8333-333333333333';
update public.profiles set member_id = 'fd000000-0000-4000-8000-00000000000d'
 where id = 'f4444444-4444-4444-8444-444444444444';
update public.profiles set linked_member_id = 'fa000000-0000-4000-8000-00000000000a'
 where id = 'f1111111-1111-4111-8111-111111111111';
insert into public.financial_accounts (id, name, type) values
  ('ff000000-0000-4000-8000-000000000001', 'Fake Overdue Vault', 'cash');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
) values (date '2020-01-01', 'deposit', 'in', 100000000, 'ff000000-0000-4000-8000-000000000001',
  'Fake opening balance', 'f1111111-1111-4111-8111-111111111111', 'approved',
  'f1111111-1111-4111-8111-111111111111', now());

set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids
select k, public.admin_create_loan_application(m::uuid, amt, term, 'Fake overdue fixture')
  from (values
    ('a', 'fc000000-0000-4000-8000-00000000000c', 1000000::bigint, 4),
    ('b', 'fc000000-0000-4000-8000-00000000000c', 1000000::bigint, 3),
    ('c', 'fc000000-0000-4000-8000-00000000000c', 1000000::bigint, 2),
    ('e', 'fd000000-0000-4000-8000-00000000000d', 1000000::bigint, 3),
    ('f2', 'fc000000-0000-4000-8000-00000000000c', 500000::bigint, 5)
  ) as v(k, m, amt, term);
reset role;
set local request.jwt.claims = '';
-- Approved as the owner with an early review date so the 2026-01-15 release is allowed.
update public.loans
   set status = 'approved', principal_centavos = a.requested_amount_centavos,
       monthly_rate_percent = 5, day_count_convention = 'actual_days_in_month',
       term_months = a.requested_term_months,
       reviewed_by = 'f1111111-1111-4111-8111-111111111111',
       reviewed_at = timestamptz '2026-01-10 09:00:00+08'
  from _ids i, public.loan_applications a
 where public.loans.id = i.id and a.id = public.loans.application_id;
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select count(public.release_loan(i.id, 'ff000000-0000-4000-8000-000000000001', date '2026-01-15'))
  from _ids i where i.k in ('a', 'b', 'c', 'e');
reset role;
set local request.jwt.claims = '';
-- f2: released on 2028-01-31 (a future date), staged as the owner exactly like release_loan
-- (same staging as S23/S24's tests).
update public.loans
   set status = 'released', loan_date = date '2028-01-31', due_date = date '2028-06-30',
       released_by = 'f1111111-1111-4111-8111-111111111111', released_at = now()
 where id = (select id from _ids where k = 'f2');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, category,
  recorded_by, member_id, approval_status, approved_by, approved_at, source_table, source_id
) values (date '2028-01-31', 'loan_release', 'out', 500000,
  'ff000000-0000-4000-8000-000000000001', 'Fake staged release F2', 'none',
  'f1111111-1111-4111-8111-111111111111', 'fc000000-0000-4000-8000-00000000000c', 'approved',
  'f1111111-1111-4111-8111-111111111111', now(), 'public.loans', (select id from _ids where k = 'f2'));
insert into public.loan_reminder_schedule (loan_id, installment_no, due_date)
select (select id from _ids where k = 'f2'), n, (date '2028-01-31' + make_interval(months => n))::date
  from generate_series(1, 5) as n;
insert into public.loan_state (loan_id, principal_outstanding_centavos, unpaid_interest_centavos,
  interest_carry_num, interest_carry_den, accrued_from)
values ((select id from _ids where k = 'f2'), 500000, 0, 0, 1, date '2028-01-31');
update public.loans set status = 'active' where id = (select id from _ids where k = 'f2');

-- Helpers (temporary, dropped at rollback). Postings go through the internal S23 posting
-- function with an explicit "today" (default: the payment date).
create function pg_temp.post(p_k text, p_amount bigint, p_on date, p_today date default null)
returns uuid language sql as $$
  select public.loan_post_repayment('f1111111-1111-4111-8111-111111111111',
    (select id from _ids where k = p_k), p_amount, p_on, 'cash',
    'ff000000-0000-4000-8000-000000000001', null, null, null, coalesce(p_today, p_on));
$$;
create function pg_temp.ev(p_k text, p_on date) returns text language sql as $$
  select e.result || '/' || e.new_status::text
    from public.evaluate_loan_overdue((select id from _ids where k = p_k), p_on) e;
$$;
create function pg_temp.st(p_k text) returns text language sql as $$
  select status::text from public.loans where id = (select id from _ids where k = p_k);
$$;
-- (evaluated_on, reminder_no, obligation, paid_by_grace, paid_to_date, shortfall, maturity_flag,
--  result, reason, previous_status, new_status) of the loan's latest evaluation row.
create function pg_temp.last(p_k text) returns text language sql as $$
  select row(e.evaluated_on, e.reminder_no, e.obligation_centavos,
             e.interest_paid_by_grace_centavos, e.interest_paid_to_date_centavos,
             e.interest_shortfall_centavos, e.maturity_flag, e.result, e.reason,
             e.previous_status, e.new_status)::text
    from public.loan_overdue_evaluations e
   where e.loan_id = (select id from _ids where k = p_k) order by e.id desc limit 1;
$$;
create function pg_temp.nrows(p_k text) returns integer language sql as $$
  select count(*)::integer from public.loan_overdue_evaluations e
   where e.loan_id = (select id from _ids where k = p_k);
$$;
create function pg_temp.obl(p_k text, p_on date) returns bigint language sql as $$
  select public.loan_interest_obligation((select id from _ids where k = p_k), p_on);
$$;

create temporary table _ledger0 on commit drop as
select count(*) as n, coalesce(sum(amount_centavos), 0) as total
  from public.financial_transactions;

-- ===========================================================================
-- Loan a = F1 path, evaluated around each reminder + grace
-- ===========================================================================
select is(pg_temp.obl('a', date '2026-03-15'), 100000::bigint,
  'obligation before any payment: two full calendar-month fractions on 10,000.00 = 1,000.00');
select is(pg_temp.ev('a', date '2026-02-20'), 'not_due/active',
  'reminder #1 (02-15) + 5 days = 02-20 is still within grace: not overdue');
select lives_ok($$select pg_temp.post('a', 200000, date '2026-02-15')$$, 'F1 payment 1 (02-15)');
select is(pg_temp.st('a'), 'partially_paid', 'hook: active → partially_paid (not overdue)');
select is(pg_temp.last('a'),
  '(2026-02-15,,0,0,52419,0,f,not_due,,active,partially_paid)',
  'hook wrote an evaluation as of the payment date (status change active → partially_paid)');
select is(pg_temp.ev('a', date '2026-02-21'), 'current/partially_paid',
  '02-21: reminder #1 grace ended, obligation 524.19 paid on time → current');
select is(pg_temp.last('a'),
  '(2026-02-21,1,52419,52419,52419,0,f,current,,partially_paid,partially_paid)',
  '02-21 evaluation row: reminder 1, obligation = interest paid by grace');
select lives_ok($$select pg_temp.post('a', 300000, date '2026-03-15')$$, 'F1 payment 2 (03-15)');
select is(pg_temp.ev('a', date '2026-03-21'), 'current/partially_paid',
  '03-21: reminder #2 obligation 929.78 covered → current');
select lives_ok($$select pg_temp.post('a', 30000, date '2026-04-10')$$,
  'F1 payment 3 (04-10, early, partial principal)');
select is(pg_temp.ev('a', date '2026-04-20'), 'current/partially_paid',
  '04-20 (last grace day of reminder #3): still current');
select is(pg_temp.ev('a', date '2026-04-21'), 'overdue/overdue',
  '04-21: the interest accrued 04-10 → 04-15 (49.01) was not paid by 04-20 → overdue');
select is(pg_temp.last('a'),
  '(2026-04-21,3,123033,118132,118132,4901,f,overdue,missed_reminder,partially_paid,overdue)',
  'missed reminder #3: obligation 1,230.33, paid 1,181.32, shortfall 49.01');
select is(pg_temp.ev('a', date '2026-05-21'), 'overdue/overdue',
  '05-21: past the final reminder + grace with a balance → overdue (maturity)');
select is(pg_temp.last('a'),
  '(2026-05-21,4,151997,118132,118132,33865,t,overdue,maturity,overdue,overdue)',
  'maturity evaluation row (reason maturity wins over the missed reminder)');
select lives_ok($$select pg_temp.post('a', 626740, date '2026-05-20', date '2026-05-21')$$,
  'F1 payoff (05-20) recorded on 05-21');
select is(pg_temp.st('a'), 'fully_paid', 'overdue → fully_paid by the exact payoff');
select is(pg_temp.nrows('a'), 8, 'no evaluation row for the payoff (fully paid is not evaluated)');
select is(pg_temp.ev('a', date '2026-07-01'), 'skipped/fully_paid',
  'a fully paid loan is never touched');
select is(pg_temp.nrows('a'), 8, 'evaluating a fully paid loan writes nothing');

-- Obligation along the actual principal path = the fixture checkpoints.
select is((select count(*)::int from _obl o
            where o.fixture = 'F1' and pg_temp.obl('a', o.as_of) <> o.obligation),
  0, 'F1: loan_interest_obligation = the checkpoint at every as-of date');
select is(pg_temp.obl('a', date '2026-05-20'),
  (select sum(interest_posted_centavos)::bigint from public.repayment_allocations
    where loan_id = (select id from _ids where k = 'a')),
  'carry-consistent: obligation up to the payoff = Σ interest posted on F1 (1,567.40)');

-- ===========================================================================
-- Loan b: missed reminder, partial interest, cure with principal → partially_paid
-- ===========================================================================
select is(pg_temp.ev('b', date '2026-02-20'), 'not_due/active', 'b: within grace');
select is(pg_temp.ev('b', date '2026-02-21'), 'overdue/overdue',
  'b: nothing paid by reminder #1 + 5 days → overdue');
select is(pg_temp.last('b'),
  '(2026-02-21,1,52419,0,0,52419,f,overdue,missed_reminder,active,overdue)',
  'b: active → overdue, shortfall 524.19');
-- Idempotency: the same evaluation again changes nothing.
create temporary table _idem on commit drop as
select pg_temp.nrows('b') as n_rows,
       (select count(*) from public.audit_logs) as audit_rows,
       (select row(l.*)::text from public.loans l where l.id = (select id from _ids where k = 'b'))
         as loan_row;
select is(pg_temp.ev('b', date '2026-02-21'), 'overdue/overdue', 'b: second run, same day');
select is(pg_temp.ev('b', date '2026-02-22'), 'overdue/overdue', 'b: next day, nothing new');
select is(array[pg_temp.nrows('b')::bigint, (select count(*) from public.audit_logs)],
  (select array[n_rows::bigint, audit_rows] from _idem),
  'idempotent: no new evaluation row and no audit row when nothing changed');
select is((select row(l.*)::text from public.loans l where l.id = (select id from _ids where k = 'b')),
  (select loan_row from _idem), 'idempotent: the loan row is unchanged');

select lives_ok($$select pg_temp.post('b', 20000, date '2026-02-25')$$,
  'b: partial interest payment (200.00) while overdue');
select is(pg_temp.st('b'), 'overdue', 'a partial interest payment leaves the loan overdue');
select is(pg_temp.last('b'),
  '(2026-02-25,1,52419,0,20000,32419,f,overdue,missed_reminder,overdue,overdue)',
  'b: shortfall now 324.19 (logged because interest paid changed)');
select lives_ok($$select pg_temp.post('b', 100000, date '2026-02-26')$$,
  'b: 1,000.00 paid (interest first, rest principal)');
select is(pg_temp.st('b'), 'partially_paid',
  'a payment after overdue cures it: overdue → partially_paid (principal paid)');
select is(pg_temp.last('b'),
  '(2026-02-26,1,52419,0,72062,0,f,current,,overdue,partially_paid)',
  'b: cured — interest paid to date 720.62 ≥ obligation 524.19 (paid by grace stays 0)');

-- ===========================================================================
-- Loan c: interest-only, maturity rule on / off, cure → active
-- ===========================================================================
select lives_ok($$select pg_temp.post('c', 52419, date '2026-02-15')$$,
  'c: interest-only payment of exactly the 02-15 interest');
select is(pg_temp.ev('c', date '2026-02-21'), 'current/partially_paid',
  'principal outstanding (10,000.00) but the interest obligation is covered → NOT overdue');
select is(pg_temp.ev('c', date '2026-03-21'), 'overdue/overdue',
  'c: 03-21 is past the final reminder (03-15) + grace with a balance → overdue');
select is(pg_temp.last('c'),
  '(2026-03-21,2,100000,52419,52419,47581,t,overdue,maturity,partially_paid,overdue)',
  'c: maturity flag on; reminder #2 shortfall 475.81 also recorded');
update public.system_settings set overdue_on_maturity_balance = false where id;
select is(pg_temp.ev('c', date '2026-03-21'), 'overdue/overdue',
  'maturity rule OFF: still overdue for the missed reminder #2');
select is(pg_temp.last('c'),
  '(2026-03-21,2,100000,52419,52419,47581,f,overdue,missed_reminder,overdue,overdue)',
  'maturity rule OFF: reason missed_reminder, maturity flag false (re-logged: reason changed)');
select lives_ok($$select pg_temp.post('c', 47581, date '2026-03-22')$$,
  'c: pays exactly the shortfall (475.81) on 03-22');
select is(pg_temp.st('c'), 'active',
  'maturity rule OFF: cured without any principal paid → overdue → active');
select is(pg_temp.last('c'),
  '(2026-03-22,2,100000,52419,100000,0,f,current,,overdue,active)',
  'c: cured row (interest paid to date = obligation 1,000.00)');
update public.system_settings set overdue_on_maturity_balance = true where id;
select is(pg_temp.ev('c', date '2026-03-22'), 'overdue/overdue',
  'maturity rule ON: the remaining principal after the final reminder + grace → overdue');
select ok(exists (select 1 from public.audit_logs l
   where l.table_name = 'public.system_settings' and l.action = 'UPDATE'
     and 'overdue_on_maturity_balance' = any (l.changed_fields)),
  'changes of the maturity setting are audited');

-- ===========================================================================
-- Loan e: payment on the last grace day prevents overdue
-- ===========================================================================
select lives_ok($$select pg_temp.post('e', 52419, date '2026-02-20')$$,
  'e: interest paid on 02-20 (reminder #1 + 5 days)');
select is(pg_temp.ev('e', date '2026-02-21'), 'current/partially_paid',
  'a payment within the grace period prevents overdue');
select is(pg_temp.last('e'),
  '(2026-02-21,1,52419,52419,52419,0,f,current,,partially_paid,partially_paid)',
  'e: interest paid by grace = obligation');

-- ===========================================================================
-- F2 path (obligation cross-check; postings with "today" 2028-12-31 like S23/S24)
-- ===========================================================================
select lives_ok($$select pg_temp.post('f2', p.amount, p.paid_on, date '2028-12-31')
                    from _pay p where p.fixture = 'F2' order by p.seq$$,
  'F2 payments posted');
select is(pg_temp.st('f2'), 'partially_paid',
  'F2: the hook judges a not-overdue loan as of the payment date (S23 behaviour kept)');
select is((select count(*)::int from _obl o
            where o.fixture = 'F2' and pg_temp.obl('f2', o.as_of) <> o.obligation),
  0, 'F2: loan_interest_obligation = the checkpoint at every as-of date');
select throws_ok($$select public.loan_interest_obligation(
    (select l.id from public.loans l where l.status = 'pending' limit 1), date '2026-02-01')$$,
  '22023', null, 'the obligation of an unreleased loan is refused');

-- ===========================================================================
-- run_overdue_evaluation (scheduler path: no JWT)
-- ===========================================================================
create temporary table _run1 on commit drop as
select * from public.run_overdue_evaluation(date '2026-06-30');
select is((select as_of from _run1), date '2026-06-30', 'run: evaluates as of the given date');
select is(array[pg_temp.st('b'), pg_temp.st('c'), pg_temp.st('e'), pg_temp.st('f2'),
                pg_temp.st('a')],
  array['overdue', 'overdue', 'overdue', 'partially_paid', 'fully_paid'],
  'run 2026-06-30: b and e past maturity → overdue, c stays overdue, f2 not due, a untouched');
select ok((select newly_overdue >= 2 and evaluated >= 4 from _run1),
  'run returns counts (≥ 2 newly overdue, ≥ 4 evaluated)');
select is((select count(*)::int from public.loan_overdue_evaluations e
            where e.source = 'scheduled' and e.evaluated_on = date '2026-06-30'
              and e.loan_id in (select id from _ids where k in ('b', 'e'))),
  2, 'scheduler rows are tagged source = scheduled');
select is((select rows_written from public.run_overdue_evaluation(date '2026-06-30')), 0,
  'run twice the same day: nothing written the second time');
select is((select count(*) || '/' || coalesce(sum(amount_centavos), 0)
             from public.financial_transactions),
  (select (n + 12) || '/' || (total + 200000 + 300000 + 30000 + 626740 + 20000 + 100000
                                  + 52419 + 47581 + 52419 + 10000 + 50000 + 100000)
     from _ledger0),
  'no ledger effect: only the 12 repayments added ledger rows (no penalty, no fee, ever)');
select is((select count(*)::int from public.financial_transactions t
            where t.member_id in ('fc000000-0000-4000-8000-00000000000c',
                                  'fd000000-0000-4000-8000-00000000000d')
              and t.txn_type not in ('loan_release', 'loan_repayment')),
  0, 'no penalty or other charge rows for the borrowers');

-- ===========================================================================
-- Guards
-- ===========================================================================
select throws_ok($$update public.loans set status = 'active'
                    where id = (select id from _ids where k = 'b')$$,
  '42501', null, 'even the owner cannot clear Overdue outside the evaluation');
select throws_ok($$update public.loans set status = 'overdue'
                    where id = (select id from _ids where k = 'f2')$$,
  '42501', null, 'even the owner cannot set Overdue outside the evaluation');
select throws_ok($$insert into public.loan_overdue_evaluations (loan_id, member_id,
    evaluated_on, source, grace_days, obligation_centavos, interest_paid_by_grace_centavos,
    interest_paid_to_date_centavos, interest_shortfall_centavos, maturity_rule_enabled,
    maturity_flag, balance_centavos, result, previous_status, new_status)
  values ((select id from _ids where k = 'f2'), 'fc000000-0000-4000-8000-00000000000c',
    date '2026-01-01', 'manual', 5, 0, 0, 0, 0, true, false, 0, 'current', 'active', 'active')$$,
  '42501', null, 'evaluation rows cannot be inserted directly (even as owner)');
select throws_ok($$update public.loan_overdue_evaluations set result = 'current'
                    where loan_id = (select id from _ids where k = 'b')$$,
  '42501', null, 'evaluation rows are immutable');
select throws_ok($$delete from public.loan_overdue_evaluations
                    where loan_id = (select id from _ids where k = 'b')$$,
  '42501', null, 'evaluation rows cannot be deleted');

-- ===========================================================================
-- Audit
-- ===========================================================================
select is((select count(*)::int from public.audit_logs l
            where l.table_name = 'public.loan_overdue_evaluations' and l.action = 'INSERT'
              and (l.new_data ->> 'loan_id')::uuid in (select id from _ids)),
  (select count(*)::int from public.loan_overdue_evaluations
    where loan_id in (select id from _ids)),
  'every evaluation row is audited');
select ok(exists (select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'b')
     and l.old_data ->> 'status' = 'active' and l.new_data ->> 'status' = 'overdue')
  and exists (select 1 from public.audit_logs l
   where l.table_name = 'public.loans' and l.action = 'UPDATE'
     and l.record_id = (select id::text from _ids where k = 'b')
     and l.old_data ->> 'status' = 'overdue' and l.new_data ->> 'status' = 'partially_paid'),
  'status changes into and out of Overdue are audited');

-- ===========================================================================
-- Who may run / read
-- ===========================================================================
create temporary table _evcount on commit drop as
select count(*)::int as n from public.loan_overdue_evaluations where loan_id in (select id from _ids);
grant select on _evcount to authenticated;
set local role authenticated;
set local request.jwt.claims = '{"sub":"f3333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok($$select * from public.run_overdue_evaluation()$$,
  '42501', null, 'a member cannot run the overdue check');
select throws_ok($$select * from public.evaluate_loan_overdue((select id from _ids where k = 'b'))$$,
  '42501', null, 'a member cannot call evaluate_loan_overdue');
select is((select count(*)::int from public.loan_overdue_evaluations
            where member_id <> 'fc000000-0000-4000-8000-00000000000c'), 0,
  'member X sees no other member''s evaluations');
select ok((select count(*) from public.loan_overdue_evaluations
            where loan_id = (select id from _ids where k = 'b')) > 0,
  'member X sees the evaluations of their own loan');
select is((select row(overdue_reason, overdue_reminder_no, overdue_interest_shortfall_centavos)::text
             from public.loan_details where id = (select id from _ids where k = 'c')),
  '(maturity,2,0)', 'loan_details exposes the overdue reason of the member''s own overdue loan');
select is((select overdue_reason from public.loan_details
            where id = (select id from _ids where k = 'f2')), null,
  'loan_details overdue columns are null for a loan that is not overdue');
set local request.jwt.claims = '{"sub":"f4444444-4444-4444-8444-444444444444","role":"authenticated"}';
select set_eq($$select distinct loan_id from public.loan_overdue_evaluations$$,
  $$select id from _ids where k = 'e'$$, 'member Y sees only the evaluations of loan e');
set local request.jwt.claims = '{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is((select count(*)::int from public.loan_overdue_evaluations
            where loan_id in (select id from _ids)),
  (select n from _evcount), 'the admin sees every evaluation');
select throws_ok($$select * from public.run_overdue_evaluation(date '2026-06-30')$$,
  '22023', null, 'an admin runs the check for today only (no back- or forward-dating)');
select is((select count(*)::int from public.run_overdue_evaluation()), 1,
  'the admin can run the overdue check now (one summary row)');
reset role;
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select * from public.run_overdue_evaluation()$$,
  '42501', null, 'anon cannot run the overdue check');
select throws_ok($$select count(*) from public.loan_overdue_evaluations$$,
  '42501', null, 'anon cannot read evaluations');
reset role;
set local request.jwt.claims = '';

select * from finish();
rollback;
