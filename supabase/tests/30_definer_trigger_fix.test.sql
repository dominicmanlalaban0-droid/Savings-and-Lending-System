-- S32-FIX · Commit-time (deferred) trigger functions must work when the transaction is driven
-- by the API role. A DEFERRABLE INITIALLY DEFERRED trigger fires at COMMIT as the session role
-- (`authenticated` over PostgREST), not as the SECURITY DEFINER RPC that queued it. pgTAP runs
-- everything in one owner transaction, so here the queued commit-time checks are fired
-- explicitly with `set constraints <name> immediate` WHILE `set local role authenticated` with
-- admin JWT claims is active — exactly what COMMIT does for an API call. Before the fix,
-- profit_share_runs_verify raised 42501 (permission denied for function profit_ratio) there.
-- Everything is rolled back.
begin;

select plan(30);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.oid in (
              'public.financial_transactions_check_contribution_link()'::regprocedure,
              'public.financial_transactions_check_loan_release_link()'::regprocedure,
              'public.financial_transactions_check_loan_repayment_link()'::regprocedure,
              'public.loan_applications_have_loan()'::regprocedure,
              'public.loan_repayments_check_allocated()'::regprocedure,
              'public.loans_check_release_complete()'::regprocedure,
              'public.profit_share_runs_verify()'::regprocedure,
              'public.profit_share_runs_verify_posting()'::regprocedure,
              'public.repayment_allocations_check_applied()'::regprocedure)),
  'every fixed commit-time trigger function is SECURITY DEFINER with an empty search_path');
select is((select count(*)::int
             from pg_trigger t join pg_proc p on p.oid = t.tgfoid
             join pg_namespace n on n.oid = p.pronamespace
            where not t.tgisinternal and t.tgdeferrable and n.nspname in ('public', 'audit')
              and not (p.prosecdef and p.proconfig @> array['search_path=""'])),
  0, 'sweep: no deferrable trigger in public/audit runs as the caller');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute')
                           and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array[
               'public.financial_transactions_check_contribution_link()',
               'public.financial_transactions_check_loan_release_link()',
               'public.financial_transactions_check_loan_repayment_link()',
               'public.loan_applications_have_loan()',
               'public.loan_repayments_check_allocated()',
               'public.loans_check_release_complete()',
               'public.profit_share_runs_verify()',
               'public.profit_share_runs_verify_posting()',
               'public.repayment_allocations_check_applied()']) f),
  'the trigger functions are not executable by API roles');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array[
               'public.profit_ratio(numeric, numeric)',
               'public.profit_eligible_units(uuid, public.profit_basis, date, date)',
               'public.loan_posting_active(uuid)',
               'public.fund_transfer_check(jsonb)']) f),
  'internal helpers stay revoked from authenticated and anon');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('5f111111-1111-4111-8111-111111111111', 'dt.admin@example.test'),
  ('5f222222-2222-4222-8222-222222222222', 'dt.member@example.test');
update public.profiles set role = 'admin' where id = '5f111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status, date_joined) values
  ('5fa00000-0000-4000-8000-00000000000a', 'DTA-9700001', 'Fake DT Alpha', 'active', '2018-01-01'),
  ('5fa00000-0000-4000-8000-00000000000b', 'DTB-9700002', 'Fake DT Bravo', 'active', '2018-01-01');
-- D18: an admin must link a personal member record before reviewing / releasing loans.
update public.profiles set linked_member_id = '5fa00000-0000-4000-8000-00000000000a'
 where id = '5f111111-1111-4111-8111-111111111111';
update public.profiles set member_id = '5fa00000-0000-4000-8000-00000000000b'
 where id = '5f222222-2222-4222-8222-222222222222';
insert into public.financial_accounts (id, name, type) values
  ('5ff00000-0000-4000-8000-000000000001', 'Fake DT Cash', 'cash');

create function pg_temp.p(pk text) returns uuid language sql stable as $$
  select id from _ids where _ids.k = pk;
$$;
create function pg_temp.as_admin() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5f111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
$$;
create function pg_temp.as_member() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5f222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
$$;
grant execute on function pg_temp.p(text), pg_temp.as_admin(), pg_temp.as_member()
  to authenticated;

-- Fires the queued commit-time checks NOW, as the current role (what COMMIT does), then
-- returns them to deferred so later RPC statements queue them again.
create function pg_temp.fire_commit_checks() returns void language plpgsql as $$
begin
  set constraints
    public.financial_transactions_contribution_link,
    public.financial_transactions_loan_release_link,
    public.financial_transactions_loan_repayment_link,
    public.financial_transactions_fund_transfer_link,
    public.fund_transfers_pair,
    public.loan_applications_have_loan,
    public.loan_repayments_allocated,
    public.loans_release_complete,
    public.profit_share_runs_verify,
    public.profit_share_runs_verify_posting,
    public.repayment_allocations_applied
    immediate;
  set constraints
    public.financial_transactions_contribution_link,
    public.financial_transactions_loan_release_link,
    public.financial_transactions_loan_repayment_link,
    public.financial_transactions_fund_transfer_link,
    public.fund_transfers_pair,
    public.loan_applications_have_loan,
    public.loan_repayments_allocated,
    public.loans_release_complete,
    public.profit_share_runs_verify,
    public.profit_share_runs_verify_posting,
    public.repayment_allocations_applied
    deferred;
end $$;
grant execute on function pg_temp.fire_commit_checks() to authenticated;

-- ===========================================================================
-- Contributions (financial_transactions_check_contribution_link)
-- ===========================================================================
set local role authenticated;
select pg_temp.as_admin();
select is(current_user::text, 'authenticated', 'checks below run as the API role');
insert into _ids values ('c_a', public.record_contribution('5fa00000-0000-4000-8000-00000000000a',
  '2019-03-01', 600000, 'cash', '5ff00000-0000-4000-8000-000000000001'));
insert into _ids values ('c_b', public.record_contribution('5fa00000-0000-4000-8000-00000000000b',
  '2019-03-01', 400000, 'cash', '5ff00000-0000-4000-8000-000000000001'));
select is((select count(*)::int from pg_trigger t
            where t.tgname = 'financial_transactions_contribution_link'), 1,
  'the contribution link check is a constraint trigger');
select lives_ok($$select pg_temp.fire_commit_checks()$$,
  'admin JWT: contribution commit-time checks pass as authenticated');

-- ===========================================================================
-- Loans: apply (member) → approve → release → repay
-- ===========================================================================
select pg_temp.as_member();
insert into _ids values ('loan', public.submit_loan_application(50000, 3, 'Fake DT loan'));
select lives_ok($$select pg_temp.fire_commit_checks()$$,
  'member JWT: loan_applications_have_loan passes as authenticated');
select pg_temp.as_admin();
select lives_ok($$select public.approve_loan(pg_temp.p('loan'), 50000, null, null, 'Fake')$$,
  'admin approves the loan');
select lives_ok($$select public.release_loan(pg_temp.p('loan'), '5ff00000-0000-4000-8000-000000000001')$$,
  'admin releases the loan');
select lives_ok($$select pg_temp.fire_commit_checks()$$,
  'admin JWT: loans_check_release_complete + loan release link pass as authenticated');
select lives_ok($$select public.record_loan_repayment(pg_temp.p('loan'), 10000,
    (now() at time zone 'Asia/Manila')::date, 'cash', '5ff00000-0000-4000-8000-000000000001')$$,
  'admin records a repayment');
select lives_ok($$select pg_temp.fire_commit_checks()$$,
  'admin JWT: repayment allocated / applied / ledger link checks pass as authenticated');
select is((select status::text from public.loans where id = pg_temp.p('loan')), 'partially_paid',
  'the repayment was applied');

-- ===========================================================================
-- Profit sharing: period → net profit → reserve → calculate → approve → post
-- ===========================================================================
insert into _ids values ('per', public.create_profit_period(2019));
select lives_ok($$select public.approve_net_profit(pg_temp.p('per'), 100001, 'Fake: audited')$$,
  'admin approves the net profit (override)');
select lives_ok($$select public.approve_reserve(pg_temp.p('per'), 'fixed', '1')$$,
  'admin approves the reserve');
insert into _ids values ('run', public.calculate_profit_shares(pg_temp.p('per'), 'Fake DT'));
select lives_ok($$select pg_temp.fire_commit_checks()$$,
  'admin JWT: profit_share_runs_verify (profit_ratio, profit_eligible_units) passes as authenticated');
select is((select row(r.status, r.distributable_centavos::text)::text
             from public.profit_share_runs r where r.id = pg_temp.p('run')),
  row('preliminary', '100000')::text, 'the run is preliminary with distributable 100,000');
select is((select array_agg(l.final_share_centavos order by l.member_code)
             from public.profit_share_lines l
            where l.run_id = pg_temp.p('run') and l.final_share_centavos > 0),
  array[60000::bigint, 40000], 'shares 60,000 / 40,000 (exact)');
select is(public.approve_profit_share_run(pg_temp.p('run')), true,
  'admin approves the run (D18 self-approved: the admin''s member A has a share)');
select lives_ok($$select pg_temp.fire_commit_checks()$$,
  'admin JWT: commit-time checks after approval pass as authenticated');
select is((select x.status from public.post_profit_share_distribution(pg_temp.p('run'), 'PP-2019') x),
  'posted', 'admin posts the distribution with the confirm code');
select lives_ok($$select pg_temp.fire_commit_checks()$$,
  'admin JWT: profit_share_runs_verify_posting passes as authenticated');
select is((select sum(k.amount_centavos)::bigint from public.profit_share_credits k
            where k.run_id = pg_temp.p('run')),
  100000::bigint, 'Σ credits = distributable');

-- ===========================================================================
-- Member JWT is still refused at the RPC level; helpers still not callable
-- ===========================================================================
select pg_temp.as_member();
select throws_ok($$select public.calculate_profit_shares(pg_temp.p('per'))$$, '42501', null,
  'member JWT: calculate_profit_shares is refused (42501)');
select throws_ok($$select public.approve_profit_share_run(pg_temp.p('run'))$$, '42501', null,
  'member JWT: approve_profit_share_run is refused (42501)');
select throws_ok($$select * from public.post_profit_share_distribution(pg_temp.p('run'), 'PP-2019')$$,
  '42501', null, 'member JWT: post_profit_share_distribution is refused (42501)');
select throws_ok($$select public.profit_ratio(1, 3)$$, '42501', null,
  'member JWT: profit_ratio is not executable');
select pg_temp.as_admin();
select throws_ok($$select public.profit_ratio(1, 3)$$, '42501', null,
  'admin JWT: profit_ratio is not executable either (internal helper)');
select throws_ok($$select public.profit_eligible_units('5fa00000-0000-4000-8000-00000000000a',
    'savings_balance_at_cutoff', '2019-01-01', '2019-12-31')$$, '42501', null,
  'admin JWT: profit_eligible_units is not executable (internal helper)');
reset role;

select * from finish();
rollback;
