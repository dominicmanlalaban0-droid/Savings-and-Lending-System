-- S32 · Profit-sharing calculation, preliminary report & approval (spec §4 M7; D7, D9, D18, D20,
-- D21, D23, D24). Users are simulated with `set local role` + `set local request.jwt.claims`;
-- everything is rolled back. No setval; explicit dates only. The seed has no 2023–2025 rows, so
-- seed members are listed with "No eligible contribution" and receive 0.
--
-- Fixture members (codes sort A < B < C < D < E < F; all joined 2022-01-01 except F):
--   A PSA-9700001 — admin1's own member record (D18)      B PSB-9700002
--   C PSC-9700003 — set INACTIVE                          D PSD-9700004 — below the minimum
--   E PSE-9700005 — a withdrawal and a reversal            F PSF-9700006 — joined 2023-07-01 (late)
-- Verified postings (centavos):
--   2023-01-01 A +1,000,000  B +1,000,000  C +500,000  D +50,000  E +600,000
--   2023-07-01 F +300,000      2023-10-02 E withdrawal −100,000
--   2024-02-01 E +250,000      2024-04-01 F +400,000   2024-05-05 D +60,000
--   2024-06-01 A +200,000  E +150,000 (REVERSED by a reversal dated 2024-06-11)
--   2024-09-30 B +100,000      2025-01-01 B +100,000   2025-06-30 E +33,333 (on the cutoff)
--   2025-08-01 A withdrawal −50,000 (after the cutoff)   + a PENDING A +999,999 (2025-03-01)
-- Rules everywhere: require_active, joined_before 2023-07-01; min 1,000.00 (2025: 2,000.00).
--
-- PP-2023 · average_daily_balance, 2023-01-01..2023-12-31 (N = 365), D = 99,999:
--   units (centavo-days) A = B = 365,000,000; E = 600,000·365 − 100,000·91 = 209,900,000;
--   D 18,250,000 (ADB 50,000 < 100,000); F 300,000·184 = 55,200,000 (late); C inactive.
--   U = 939,900,000 → floors A 38,833 B 38,833 E 22,331 (Σ 99,997, leftover 2);
--   remainders A = B = 498,300,000 < E 883,200,000 → E +1, then the A/B tie → A (lowest code).
--   Final A 38,834  B 38,833  E 22,332.
-- PP-2024 · contributions_in_period, D = 100,000: A 200,000  B 100,000  E 250,000 (150,000
--   reversed in-period)  D 60,000 (< min)  F 400,000 (late) → weights 4/11, 2/11, 5/11;
--   floors 36,363 / 18,181 / 45,454; remainders 350,000 / 450,000 / 300,000 → B +1, A +1.
--   Final A 36,364  B 18,182  E 45,454 (never an equal split).
-- PP-2025 · savings_balance_at_cutoff, cutoff 2025-06-30, D = 1,000,000:
--   A 1,200,000  B 1,200,000  E 783,333  D 110,000 (< 200,000)  F 700,000 (late)  C 500,000
--   U = 3,183,333 → floors 376,963 / 376,963 / 246,073, leftover 1 → A/B tie → A.
--   Run 2 (exclude E): A = B = 500,000. Run 3 (+ include D): U = 2,510,000 → floors 478,087 /
--   478,087 / 43,824, remainders 1,630,000 / 1,630,000 / 1,760,000, leftover 2 → D +1, A +1.
begin;

select plan(123);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_table('public', 'profit_share_runs', 'profit_share_runs exists');
select has_table('public', 'profit_share_lines', 'profit_share_lines exists');
select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.profit_share_runs'::regclass,
                          'public.profit_share_lines'::regclass)),
  'RLS is enabled on both tables');
select has_trigger('public', 'profit_share_runs', 'audit_log_change', 'runs are audited');
select has_trigger('public', 'profit_share_lines', 'audit_log_change', 'lines are audited');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.oid in (
              'public.eligible_contribution(uuid, uuid)'::regprocedure,
              'public.calculate_profit_shares(uuid, text)'::regprocedure,
              'public.set_profit_share_override(uuid, uuid, text, text)'::regprocedure,
              'public.approve_profit_share_run(uuid)'::regprocedure)),
  'every S32 RPC is SECURITY DEFINER with an empty search_path');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute')
                           and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array[
               'public.eligible_contribution(uuid, uuid)',
               'public.calculate_profit_shares(uuid, text)',
               'public.set_profit_share_override(uuid, uuid, text, text)',
               'public.approve_profit_share_run(uuid)']) f),
  'S32 RPCs: authenticated only (admin checked inside)');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array[
               'public.profit_share_build(uuid, uuid, jsonb, text)',
               'public.profit_eligible_units(uuid, public.profit_basis, date, date)',
               'public.member_status_at(uuid, date)',
               'public.profit_ratio(numeric, numeric)',
               'public.profit_share_lock_period(uuid)',
               'public.profit_share_evaluate(uuid, jsonb)',
               'public.profit_share_run_is_current(uuid)',
               'public.profit_share_runs_verify()']) f),
  'internal helpers are not executable by API roles');
select ok(has_table_privilege('authenticated', 'public.profit_share_runs', 'select')
  and not has_table_privilege('authenticated', 'public.profit_share_runs', 'insert, update, delete, truncate')
  and not has_table_privilege('authenticated', 'public.profit_share_lines', 'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.profit_share_runs', 'select')
  and not has_table_privilege('anon', 'public.profit_share_lines', 'select'),
  'tables: select for authenticated only (RLS + is_admin decide); no API writes');
select is((select array_agg(e::text order by e::text)
             from unnest(enum_range(null::public.profit_basis)) e),
  array['average_daily_balance', 'contributions_in_period', 'savings_balance_at_cutoff'],
  'D20: no equal-split basis exists');
select ok((select column_default from information_schema.columns
            where table_schema = 'public' and table_name = 'profit_sharing_periods'
              and column_name = 'basis') like '''savings_balance_at_cutoff''::%',
  'D20: the default basis is contribution-weighted (savings balance at cutoff), never equal');
select ok(pg_get_functiondef('public.profit_eligible_units(uuid, public.profit_basis, date, date)'::regprocedure)
            ~ 'c\.kind in \(''contribution'', ''withdrawal''\)'
          and pg_get_functiondef('public.profit_eligible_units(uuid, public.profit_basis, date, date)'::regprocedure)
            ~ 'c\.status = ''verified''',
  'D23: eligible units read only verified regular contributions / withdrawals (credits excluded)');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;
create temporary table _counts (k text primary key, n bigint not null) on commit drop;
grant select, insert on _counts to authenticated;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('52111111-1111-4111-8111-111111111111', 'ps.admin@example.test'),
  ('52222222-2222-4222-8222-222222222222', 'ps.admin2@example.test'),
  ('52333333-3333-4333-8333-333333333333', 'ps.member@example.test');
update public.profiles set role = 'admin'
 where id in ('52111111-1111-4111-8111-111111111111', '52222222-2222-4222-8222-222222222222');
insert into public.members (id, member_code, full_name, status, date_joined) values
  ('52a00000-0000-4000-8000-00000000000a', 'PSA-9700001', 'Fake PS Alpha', 'active', '2022-01-01'),
  ('52a00000-0000-4000-8000-00000000000b', 'PSB-9700002', 'Fake PS Bravo', 'active', '2022-01-01'),
  ('52a00000-0000-4000-8000-00000000000c', 'PSC-9700003', 'Fake PS Charlie', 'active', '2022-01-01'),
  ('52a00000-0000-4000-8000-00000000000d', 'PSD-9700004', 'Fake PS Delta', 'active', '2022-01-01'),
  ('52a00000-0000-4000-8000-00000000000e', 'PSE-9700005', 'Fake PS Echo', 'active', '2022-01-01'),
  ('52a00000-0000-4000-8000-00000000000f', 'PSF-9700006', 'Fake PS Foxtrot', 'active', '2023-07-01');
update public.profiles set linked_member_id = '52a00000-0000-4000-8000-00000000000a'
 where id = '52111111-1111-4111-8111-111111111111';
update public.profiles set member_id = '52a00000-0000-4000-8000-00000000000b'
 where id = '52333333-3333-4333-8333-333333333333';
insert into public.financial_accounts (id, name, type) values
  ('52f00000-0000-4000-8000-000000000001', 'Fake PS Cash', 'cash');

create function pg_temp.m(p text) returns uuid language sql immutable as $$
  select ('52a00000-0000-4000-8000-00000000000' || lower(p))::uuid;
$$;
grant execute on function pg_temp.m(text) to authenticated, anon;

set local role authenticated;
set local request.jwt.claims = '{"sub":"52111111-1111-4111-8111-111111111111","role":"authenticated"}';
create function pg_temp.c(p_m text, p_date date, p_amt bigint, p_kind text default 'contribution')
returns uuid language sql as $$
  select public.record_contribution(pg_temp.m(p_m), p_date, p_amt, 'cash',
    '52f00000-0000-4000-8000-000000000001', null, null, p_kind::public.contribution_kind);
$$;
select pg_temp.c('a', '2023-01-01', 1000000);
select pg_temp.c('b', '2023-01-01', 1000000);
select pg_temp.c('c', '2023-01-01', 500000);
select pg_temp.c('d', '2023-01-01', 50000);
select pg_temp.c('e', '2023-01-01', 600000);
select pg_temp.c('f', '2023-07-01', 300000);
select pg_temp.c('e', '2023-10-02', 100000, 'withdrawal');
select pg_temp.c('e', '2024-02-01', 250000);
select pg_temp.c('f', '2024-04-01', 400000);
select pg_temp.c('d', '2024-05-05', 60000);
select pg_temp.c('a', '2024-06-01', 200000);
insert into _ids values ('e_rev', pg_temp.c('e', '2024-06-01', 150000));
select pg_temp.c('b', '2024-09-30', 100000);
select pg_temp.c('b', '2025-01-01', 100000);
select pg_temp.c('e', '2025-06-30', 33333);
select pg_temp.c('a', '2025-08-01', 50000, 'withdrawal');
reset role;
set local request.jwt.claims = '';

-- E's 2024-06-01 contribution is reversed on 2024-06-11 (owner insert reproducing
-- reverse_contribution_internal with an explicit booking date).
select set_config('app.reverse_contribution', (select id::text from _ids where k = 'e_rev'), true);
insert into _ids values ('e_rev_c', gen_random_uuid());
with t as (
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, description, category,
    recorded_by, member_id, approval_status, approved_by, approved_at, reverses_transaction_id,
    source_table, source_id
  )
  select date '2024-06-11', 'reversal', 'out', 150000, c.account_id, 'Fake PS reversal', 'none',
         '52111111-1111-4111-8111-111111111111', c.member_id, 'approved',
         '52111111-1111-4111-8111-111111111111', now(), c.ledger_transaction_id,
         'public.contributions', (select id from _ids where k = 'e_rev_c')
    from public.contributions c where c.id = (select id from _ids where k = 'e_rev')
  returning id)
insert into _ids select 'e_rev_t', t.id from t;
insert into public.contributions (
  id, member_id, txn_date, amount_centavos, kind, payment_method, account_id, status,
  verified_by, verified_at, remarks, ledger_transaction_id, reverses_contribution_id, recorded_by
)
select (select id from _ids where k = 'e_rev_c'), c.member_id, date '2024-06-11', 150000,
       'contribution', 'cash', c.account_id, 'verified', '52111111-1111-4111-8111-111111111111',
       now(), 'Fake PS reversal', (select id from _ids where k = 'e_rev_t'), c.id,
       '52111111-1111-4111-8111-111111111111'
  from public.contributions c where c.id = (select id from _ids where k = 'e_rev');
select set_config('app.reverse_contribution', '', true);
-- A pending contribution never counts.
insert into public.contributions (member_id, txn_date, amount_centavos, kind, payment_method,
  account_id, status, recorded_by)
values (pg_temp.m('a'), '2025-03-01', 999999, 'contribution', 'cash',
  '52f00000-0000-4000-8000-000000000001', 'pending', '52111111-1111-4111-8111-111111111111');
update public.members set status = 'inactive' where id = pg_temp.m('c');

-- Periods (draft) for 2023, 2024, 2025.
set local role authenticated;
set local request.jwt.claims = '{"sub":"52111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('p23', public.create_profit_period(2023, p_basis => 'average_daily_balance',
  p_eligibility_rules => '{"require_active": true, "min_eligible_centavos": 100000, "joined_before": "2023-07-01"}'));
insert into _ids values ('p24', public.create_profit_period(2024, p_basis => 'contributions_in_period',
  p_eligibility_rules => '{"require_active": true, "min_eligible_centavos": 100000, "joined_before": "2023-07-01"}'));
insert into _ids values ('p25', public.create_profit_period(2025, p_cutoff_date => '2025-06-30',
  p_eligibility_rules => '{"require_active": true, "min_eligible_centavos": 200000, "joined_before": "2023-07-01"}'));

create function pg_temp.p(pk text) returns uuid language sql as $$
  select id from _ids where _ids.k = pk;
$$;
create function pg_temp.ec(p_m text, p_k text) returns text language sql as $$
  select public.eligible_contribution(pg_temp.m(p_m), pg_temp.p(p_k))::text;
$$;

-- ===========================================================================
-- eligible_contribution per basis (works on a draft period too)
-- ===========================================================================
select is(array[pg_temp.ec('a', 'p25'), pg_temp.ec('b', 'p25'), pg_temp.ec('c', 'p25'),
                pg_temp.ec('d', 'p25'), pg_temp.ec('e', 'p25'), pg_temp.ec('f', 'p25')],
  array['1200000', '1200000', '500000', '110000', '783333', '700000'],
  'balance at cutoff: net of the withdrawal and reversal, cutoff-day row in, later withdrawal and pending out');
select is(array[pg_temp.ec('a', 'p24'), pg_temp.ec('b', 'p24'), pg_temp.ec('d', 'p24'),
                pg_temp.ec('e', 'p24'), pg_temp.ec('f', 'p24')],
  array['200000', '100000', '60000', '250000', '400000'],
  'contributions in period: only in-period contributions, net of the in-period reversal');
select is(array[pg_temp.ec('a', 'p23'), pg_temp.ec('d', 'p23'), pg_temp.ec('e', 'p23'),
                pg_temp.ec('f', 'p23')],
  array['1000000', '50000', '575068.493150684931506849315068493151',
        '151232.876712328767123287671232876712'],
  'average daily balance: Σ end-of-day balances ÷ 365 (30 decimals, half-up)');
reset role;
select is(public.profit_eligible_units(pg_temp.m('e'), 'average_daily_balance', '2023-01-01',
            '2023-12-31')::text, '209900000',
  'average daily balance units are exact centavo-days (600,000·365 − 100,000·91)');
set local role authenticated;
select is(pg_temp.ec('a', 'p23'), '1000000', 'eligible_contribution on a draft period');

-- ===========================================================================
-- Approve net profit and reserve; status gate
-- ===========================================================================
select throws_ok($$select public.calculate_profit_shares(pg_temp.p('p25'))$$, '55000', null,
  'a draft period cannot be calculated');
select public.approve_net_profit(pg_temp.p('p23'), 120000, 'Fake: audited figure');
select throws_ok($$select public.calculate_profit_shares(pg_temp.p('p23'))$$, '55000', null,
  'a period without an approved reserve cannot be calculated');
select public.approve_reserve(pg_temp.p('p23'), 'fixed', '20001');
select public.approve_net_profit(pg_temp.p('p24'), 125000, 'Fake: audited figure');
select public.approve_reserve(pg_temp.p('p24'), 'percent', '20');
select public.approve_net_profit(pg_temp.p('p25'), 1250000, 'Fake: audited figure');
select public.approve_reserve(pg_temp.p('p25'), 'percent', '20');
select is((select array_agg(distributable_profit_centavos::text order by period_code)
             from public.profit_sharing_periods
            where id in (pg_temp.p('p23'), pg_temp.p('p24'), pg_temp.p('p25'))),
  array['99999', '100000', '1000000'], 'distributable profits 99,999 / 100,000 / 1,000,000');

create function pg_temp.shares(p_run uuid) returns text[] language sql as $$
  select array_agg(l.member_code || ':' || l.final_share_centavos order by l.member_code)
    from public.profit_share_lines l
   where l.run_id = p_run and l.member_code like 'PS%-97%';
$$;
create function pg_temp.col(p_run uuid, p_col text) returns text[] language plpgsql as $$
declare v text[];
begin
  execute format('select array_agg(l.%I::text order by l.member_code) from public.profit_share_lines l '
                 'where l.run_id = $1 and l.member_code like ''PS%%-97%%''', p_col)
    into v using p_run;
  return v;
end $$;

-- ===========================================================================
-- PP-2023 · average_daily_balance
-- ===========================================================================
insert into _ids values ('r23', public.calculate_profit_shares(pg_temp.p('p23'), 'Fake first run'));
select is((select status::text from public.profit_sharing_periods where id = pg_temp.p('p23')),
  'calculated', 'reserve_approved → calculated');
select is((select row(r.run_no, r.status, r.basis::text, r.basis_days, r.distributable_centavos,
                      r.total_eligible_units::text, r.eligible_count, r.notes)::text
             from public.profit_share_runs r where r.id = pg_temp.p('r23')),
  row(1, 'preliminary', 'average_daily_balance', 365, 99999::bigint, '939900000', 3,
      'Fake first run')::text,
  '2023 run: preliminary #1, N = 365, U = 939,900,000 centavo-days, 3 eligible');
select is(pg_temp.col(pg_temp.p('r23'), 'eligibility_status'),
  array['eligible', 'eligible', 'ineligible', 'ineligible', 'eligible', 'ineligible'],
  '2023 eligibility: A B E eligible; C D F not');
select is(pg_temp.col(pg_temp.p('r23'), 'weight'),
  array['0.38833918501968294499414831365', '0.38833918501968294499414831365', '0', '0',
        '0.223321629960634110011703372699', '0'],
  '2023 exact weights 3650/9399, 3650/9399, 2099/9399 (30 decimals)');
select is(pg_temp.col(pg_temp.p('r23'), 'floor_share_centavos'),
  array['38833', '38833', '0', '0', '22331', '0'], '2023 floors');
select is(pg_temp.col(pg_temp.p('r23'), 'share_remainder'),
  array['498300000', '498300000', '0', '0', '883200000', '0'], '2023 exact remainders');
select is(pg_temp.col(pg_temp.p('r23'), 'rounding_adjustment_centavos'),
  array['1', '0', '0', '0', '1', '0'],
  '2023 rounding: E (largest remainder) +1, then the A/B tie goes to the lowest code A');
select is(pg_temp.shares(pg_temp.p('r23')),
  array['PSA-9700001:38834', 'PSB-9700002:38833', 'PSC-9700003:0', 'PSD-9700004:0',
        'PSE-9700005:22332', 'PSF-9700006:0'], '2023 final shares');
select is((select l.raw_share::text from public.profit_share_lines l
            where l.run_id = pg_temp.p('r23') and l.member_id = pg_temp.m('a')),
  '38833.530162783274816469837216725184', '2023 raw share of A = 99,999·3650/9399 (30 decimals)');

create function pg_temp.reason(p_run uuid, p_m text) returns text language sql as $$
  select l.ineligibility_reason from public.profit_share_lines l
   where l.run_id = p_run and l.member_id = pg_temp.m(p_m);
$$;
select is(pg_temp.reason(pg_temp.p('r23'), 'c'), 'Not active at cutoff (inactive)',
  'inactive member: reason');
select is(pg_temp.reason(pg_temp.p('r23'), 'd'),
  'Below the minimum eligible amount (1,000.00)', 'below-minimum member: reason');
select is(pg_temp.reason(pg_temp.p('r23'), 'f'), 'Joined 2023-07-01, not before 2023-07-01',
  'late-joined member: reason');
select ok((select bool_and(l.ineligibility_reason like '%No eligible contribution'
                           and l.final_share_centavos = 0)
             from public.profit_share_lines l
            where l.run_id = pg_temp.p('r23') and l.member_code not like 'PS%-97%'),
  'every other member is listed with "No eligible contribution" and 0');
select is((select r.member_count from public.profit_share_runs r where r.id = pg_temp.p('r23')),
  (select count(*)::integer from public.members), 'one line per member');

-- Reconciliation invariants (every run so far)
create function pg_temp.reconciles(p_run uuid) returns boolean language sql as $$
  select sum(l.final_share_centavos) = r.distributable_centavos
     and sum(l.rounding_adjustment_centavos) = r.distributable_centavos - sum(l.floor_share_centavos)
     and bool_and(l.rounding_adjustment_centavos in (0, 1))
     and sum(l.eligible_amount) filter (where l.eligibility_status = 'eligible') = r.total_eligible
    from public.profit_share_lines l join public.profit_share_runs r on r.id = l.run_id
   where l.run_id = p_run
   group by r.distributable_centavos, r.total_eligible;
$$;
select ok(pg_temp.reconciles(pg_temp.p('r23')),
  '2023: Σ final = distributable; adjustments are 0/1 and Σ = distributable − Σ floors');

-- ===========================================================================
-- PP-2024 · contributions_in_period
-- ===========================================================================
insert into _ids values ('r24', public.calculate_profit_shares(pg_temp.p('p24')));
select is(pg_temp.col(pg_temp.p('r24'), 'eligible_amount'),
  array['200000', '100000', '0', '60000', '250000', '400000'], '2024 eligible amounts');
select is(pg_temp.col(pg_temp.p('r24'), 'weight'),
  array['0.363636363636363636363636363636', '0.181818181818181818181818181818', '0', '0',
        '0.454545454545454545454545454545', '0'], '2024 weights 4/11, 2/11, 5/11');
select is(pg_temp.col(pg_temp.p('r24'), 'rounding_adjustment_centavos'),
  array['1', '1', '0', '0', '0', '0'], '2024 rounding: remainders B > A > E, leftover 2');
select is(pg_temp.shares(pg_temp.p('r24')),
  array['PSA-9700001:36364', 'PSB-9700002:18182', 'PSC-9700003:0', 'PSD-9700004:0',
        'PSE-9700005:45454', 'PSF-9700006:0'], '2024 final shares');
select ok(pg_temp.reconciles(pg_temp.p('r24')), '2024 reconciles');
select is((select count(distinct l.final_share_centavos)::integer from public.profit_share_lines l
            where l.run_id = pg_temp.p('r24') and l.eligibility_status = 'eligible'), 3,
  'D20: shares follow contributions, never an equal split');
select is(pg_temp.reason(pg_temp.p('r24'), 'c'),
  'Not active at cutoff (inactive); No eligible contribution', 'every failing reason is listed');

-- ===========================================================================
-- PP-2025 · savings_balance_at_cutoff, overrides, re-runs, approval
-- ===========================================================================
insert into _ids values ('r25a', public.calculate_profit_shares(pg_temp.p('p25')));
select is(pg_temp.col(pg_temp.p('r25a'), 'eligible_amount'),
  array['1200000', '1200000', '500000', '110000', '783333', '700000'], '2025 eligible amounts');
select is(pg_temp.shares(pg_temp.p('r25a')),
  array['PSA-9700001:376964', 'PSB-9700002:376963', 'PSC-9700003:0', 'PSD-9700004:0',
        'PSE-9700005:246073', 'PSF-9700006:0'], '2025 run 1 shares (A/B tie → A)');
select is(pg_temp.reason(pg_temp.p('r25a'), 'd'), 'Below the minimum eligible amount (2,000.00)',
  '2025 below-minimum reason');
select ok(pg_temp.reconciles(pg_temp.p('r25a')), '2025 run 1 reconciles');

-- Overrides
select throws_ok($$select public.set_profit_share_override(pg_temp.p('r25a'), pg_temp.m('e'), 'exclude', '  ')$$,
  '22023', null, 'an override requires a reason');
select throws_ok($$select public.set_profit_share_override(pg_temp.p('r25a'), pg_temp.m('e'), 'bogus', 'x')$$,
  '22023', null, 'unknown override action refused');
select throws_ok($$select public.set_profit_share_override(pg_temp.p('r25a'), (select l.member_id from public.profit_share_lines l where l.run_id = pg_temp.p('r25a') and l.eligible_units = 0 limit 1), 'include', 'Fake')$$,
  '22023', null, 'include cannot admit a member with no eligible contribution');
select throws_ok($$select public.set_profit_share_override(pg_temp.p('r25a'), pg_temp.m('e'), 'clear', 'Fake')$$,
  '22023', null, 'clear needs an existing override');
insert into _ids values ('r25b', public.set_profit_share_override(pg_temp.p('r25a'), pg_temp.m('e'),
  'exclude', ' Fake: membership under review '));
select is((select status from public.profit_share_runs where id = pg_temp.p('r25a')), 'superseded',
  'the override re-run supersedes run 1 (kept)');
select is((select run_no from public.profit_share_runs where id = pg_temp.p('r25b')), 2, 'run 2');
select is((select row(l.eligibility_status, l.admin_override, l.override_reason,
                      l.ineligibility_reason)::text
             from public.profit_share_lines l
            where l.run_id = pg_temp.p('r25b') and l.member_id = pg_temp.m('e')),
  row('ineligible', 'exclude', 'Fake: membership under review',
      'Excluded by administrator: Fake: membership under review')::text,
  'excluded member: override and reason recorded on the line');
select is(pg_temp.shares(pg_temp.p('r25b')),
  array['PSA-9700001:500000', 'PSB-9700002:500000', 'PSC-9700003:0', 'PSD-9700004:0',
        'PSE-9700005:0', 'PSF-9700006:0'], 'run 2 shares without E');
select throws_ok($$select public.set_profit_share_override(pg_temp.p('r25a'), pg_temp.m('d'), 'include', 'Fake')$$,
  '55000', null, 'a superseded run takes no override');

insert into _ids values ('r25c', public.set_profit_share_override(pg_temp.p('r25b'), pg_temp.m('d'),
  'include', 'Fake: board waived the minimum'));
select is(array_remove(pg_temp.col(pg_temp.p('r25c'), 'admin_override'), null),
  array['include', 'exclude'], 'run 3 carries the exclusion of E and adds the inclusion of D');
select is(pg_temp.col(pg_temp.p('r25c'), 'rounding_adjustment_centavos'),
  array['1', '0', '0', '1', '0', '0'], 'run 3 rounding: D (largest remainder) then A (tie with B)');
select is(pg_temp.shares(pg_temp.p('r25c')),
  array['PSA-9700001:478088', 'PSB-9700002:478087', 'PSC-9700003:0', 'PSD-9700004:43825',
        'PSE-9700005:0', 'PSF-9700006:0'], 'run 3 shares');
select ok(pg_temp.reconciles(pg_temp.p('r25c')), 'run 3 reconciles');

-- Plain re-calculation carries the overrides.
insert into _ids values ('r25d', public.calculate_profit_shares(pg_temp.p('p25')));
select is(pg_temp.shares(pg_temp.p('r25d')), pg_temp.shares(pg_temp.p('r25c')),
  're-calculation carries the overrides (same shares)');
select is((select array_agg(status order by run_no) from public.profit_share_runs
            where period_id = pg_temp.p('p25')),
  array['superseded', 'superseded', 'superseded', 'preliminary'],
  'superseded runs are kept; exactly one live run');
reset role;
select is(public.profit_period_has_shares(pg_temp.p('p25')), true,
  'S31 hook reports shares (Option B refused)');
set local role authenticated;

-- Clearing an override
insert into _ids values ('r25e', public.set_profit_share_override(pg_temp.p('r25d'), pg_temp.m('e'),
  'clear', 'Fake: review closed'));
select is(array_remove(pg_temp.col(pg_temp.p('r25e'), 'admin_override'), null), array['include'],
  'clear removes only that override');
insert into _ids values ('r25f', public.set_profit_share_override(pg_temp.p('r25e'), pg_temp.m('e'),
  'exclude', 'Fake: membership under review'));
select is(pg_temp.shares(pg_temp.p('r25f')), pg_temp.shares(pg_temp.p('r25c')),
  're-excluding gives the run 3 shares again');

-- Approval (D18 / D24)
select throws_ok($$select public.approve_profit_share_run(pg_temp.p('r25c'))$$, '55000', null,
  'a superseded run cannot be approved');
insert into _counts
select 'ledger', count(*) from public.financial_transactions
union all select 'contrib', count(*) from public.contributions;
select is(public.approve_profit_share_run(pg_temp.p('r25f')), true,
  'D18: admin1 approves while their own member record (A) gets a share → self-approved');
select is((select row(r.status, r.approved_by, r.self_approved)::text
             from public.profit_share_runs r where r.id = pg_temp.p('r25f')),
  row('approved', '52111111-1111-4111-8111-111111111111'::uuid, true)::text,
  'run approved, approver and self-approval flag recorded');
select is((select status::text from public.profit_sharing_periods where id = pg_temp.p('p25')),
  'approved', 'calculated → approved ("Approved – Ready to Post")');
select is((select count(*) from public.financial_transactions),
  (select n from _counts where k = 'ledger'), 'D24: approval writes no ledger row');
select is((select count(*) from public.contributions),
  (select n from _counts where k = 'contrib'), 'D24: approval writes no contribution row');
select is((select count(*) from public.profit_share_credits k
             where k.run_id = pg_temp.p('r25f')
                or k.member_id in (select l.member_id from public.profit_share_lines l
                                    where l.run_id = pg_temp.p('r25f'))),
  0::bigint, 'D24: approval created no Profit-Sharing Credit for the run or its members (S33)');
select throws_ok($$select public.approve_profit_share_run(pg_temp.p('r25f'))$$, '55000', null,
  'a run is approved once');
select throws_ok($$select public.calculate_profit_shares(pg_temp.p('p25'))$$, '55000', null,
  'no re-calculation after the final approval');
select throws_ok($$select public.set_profit_share_override(pg_temp.p('r25f'), pg_temp.m('b'), 'exclude', 'x')$$,
  '55000', null, 'no override after the final approval');

-- 2024 approved by admin2 (no member link) → not self-approved.
set local request.jwt.claims = '{"sub":"52222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is(public.approve_profit_share_run(pg_temp.p('r24')), false,
  'admin2 (no own share) approves 2024 → not self-approved');
set local request.jwt.claims = '{"sub":"52111111-1111-4111-8111-111111111111","role":"authenticated"}';

-- No eligible members
reset role;
set local request.jwt.claims = '';
insert into public.profit_sharing_periods (period_code, name, period_start, period_end,
  cutoff_date, calculation_date, created_by)
values ('PP-2021', 'Fake empty year', '2021-01-01', '2021-12-31', '2021-12-31', '2021-12-31',
  '52111111-1111-4111-8111-111111111111');
set local role authenticated;
set local request.jwt.claims = '{"sub":"52111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids select 'p21', id from public.profit_sharing_periods where period_code = 'PP-2021';
select public.approve_net_profit(pg_temp.p('p21'), 1000, 'Fake');
select public.approve_reserve(pg_temp.p('p21'), 'fixed', '0');
select throws_matching($$select public.calculate_profit_shares(pg_temp.p('p21'))$$,
  'no eligible members', 'total eligible = 0 → "no eligible members"');
select is((select status::text from public.profit_sharing_periods where id = pg_temp.p('p21')),
  'reserve_approved', 'the failed calculation changed nothing');

-- ===========================================================================
-- Immutability (owner included) and period transitions
-- ===========================================================================
reset role;
set local request.jwt.claims = '';
select throws_ok($$update public.profit_share_runs set notes = 'x' where id = pg_temp.p('r25f')$$,
  '42501', null, 'owner cannot update an approved run');
select throws_ok($$update public.profit_share_runs set status = 'preliminary', approved_by = null, approved_at = null, self_approved = false where id = pg_temp.p('r25f')$$,
  '42501', null, 'owner cannot un-approve a run');
select throws_ok($$update public.profit_share_runs set notes = 'x' where id = pg_temp.p('r25a')$$,
  '42501', null, 'owner cannot update a superseded run');
select throws_ok($$update public.profit_share_runs set notes = 'x' where id = pg_temp.p('r23')$$,
  '42501', null, 'owner cannot update a preliminary run outside the RPCs');
select throws_ok($$update public.profit_share_lines set final_share_centavos = final_share_centavos + 1 where run_id = pg_temp.p('r25f')$$,
  '42501', null, 'owner cannot update a line');
select throws_ok($$delete from public.profit_share_lines where run_id = pg_temp.p('r25a')$$,
  '42501', null, 'owner cannot delete lines');
select throws_ok($$delete from public.profit_share_runs where id = pg_temp.p('r25a')$$,
  '42501', null, 'owner cannot delete runs');
select throws_ok($$truncate public.profit_share_lines$$, '42501', null, 'no truncate (lines)');
select throws_ok($$insert into public.profit_share_lines (run_id, member_id, member_code, member_name, date_joined, status_at_cutoff, eligibility_status, eligible_amount, eligible_units, weight, raw_share, floor_share_centavos, share_remainder, rounding_adjustment_centavos, final_share_centavos) values (pg_temp.p('r25f'), pg_temp.m('c'), 'X', 'X', '2022-01-01', 'active', 'eligible', 1, 1, 1, 1, 1, 0, 0, 1)$$,
  '42501', null, 'owner cannot add a line to an approved run');
select throws_ok($$insert into public.profit_share_runs (period_id, run_no, basis, rules, basis_days, net_profit_centavos, reserve_centavos, distributable_centavos, total_eligible, total_eligible_units, eligible_count, member_count, calculated_by) values (pg_temp.p('p25'), 7, 'savings_balance_at_cutoff', '{}', 1, 1250000, 250000, 1000000, 1, 1, 1, 1, '52111111-1111-4111-8111-111111111111')$$,
  '42501', null, 'owner cannot insert a run outside calculate_profit_shares');
select throws_ok($$update public.profit_sharing_periods set status = 'calculated' where id = pg_temp.p('p21')$$,
  '42501', null, 'reserve_approved → calculated needs a run created in the transaction');
select throws_ok($$update public.profit_sharing_periods set status = 'approved' where id = pg_temp.p('p23')$$,
  '42501', null, 'calculated → approved needs a run approved in the transaction');
select throws_ok($$update public.profit_sharing_periods set status = 'reserve_approved' where id = pg_temp.p('p23')$$,
  '42501', null, 'calculated cannot go back to reserve_approved');
select throws_ok($$update public.profit_sharing_periods set status = 'posted' where id = pg_temp.p('p25')$$,
  '42501', null, 'approved cannot move to posted in S32');
select throws_ok($$update public.profit_sharing_periods set distributable_profit_centavos = 1 where id = pg_temp.p('p25')$$,
  '42501', null, 'approved period figures are immutable');

-- The deferred check accepts the real runs, and rejects a forged one (owner with the marker).
select lives_ok($$set constraints all immediate$$,
  'every run written so far reconciles at commit (deferred verification)');
select throws_ok($$truncate public.profit_share_runs cascade$$, '42501', null, 'no truncate (runs)');
set constraints all deferred;
select throws_ok($$
  do $do$
  declare v_run uuid := gen_random_uuid();
  begin
    perform set_config('app.profit_share_build', (select id::text from _ids where k = 'p23'), true);
    update public.profit_share_runs set status = 'superseded', superseded_at = now()
     where id = (select id from _ids where k = 'r23');
    insert into public.profit_share_runs (id, period_id, run_no, basis, rules, basis_days,
      net_profit_centavos, reserve_centavos, distributable_centavos, total_eligible,
      total_eligible_units, eligible_count, member_count, calculated_by)
    select v_run, r.period_id, 2, r.basis, r.rules, r.basis_days, r.net_profit_centavos,
           r.reserve_centavos, r.distributable_centavos, 1, 1, 1, r.member_count, r.calculated_by
      from public.profit_share_runs r where r.id = (select id from _ids where k = 'r23');
    insert into public.profit_share_lines (run_id, member_id, member_code, member_name,
      date_joined, status_at_cutoff, eligibility_status, ineligibility_reason, eligible_amount,
      eligible_units, weight, raw_share, floor_share_centavos, share_remainder,
      rounding_adjustment_centavos, final_share_centavos)
    select v_run, l.member_id, l.member_code, l.member_name, l.date_joined, l.status_at_cutoff,
           case when l.member_code = 'PSF-9700006' then 'eligible' else 'ineligible' end,
           case when l.member_code = 'PSF-9700006' then null else 'Fake' end,
           case when l.member_code = 'PSF-9700006' then 1 else 0 end,
           case when l.member_code = 'PSF-9700006' then 1 else 0 end,
           case when l.member_code = 'PSF-9700006' then 1 else 0 end,
           case when l.member_code = 'PSF-9700006' then 99999 else 0 end,
           case when l.member_code = 'PSF-9700006' then 99999 else 0 end, 0, 0,
           case when l.member_code = 'PSF-9700006' then 99999 else 0 end
      from public.profit_share_lines l where l.run_id = (select id from _ids where k = 'r23');
    set constraints public.profit_share_runs_verify immediate;
  end $do$
$$, '23514', null, 'a forged run (all to one member) fails the commit-time verification');

-- ===========================================================================
-- Stale runs are never approved (re-check at approval)
-- ===========================================================================
-- Pending rows and changes dated after the cutoff leave PP-2023's run current.
insert into public.contributions (member_id, txn_date, amount_centavos, kind, payment_method,
  account_id, status, recorded_by)
values (pg_temp.m('b'), '2023-05-01', 777777, 'contribution', 'cash',
  '52f00000-0000-4000-8000-000000000001', 'pending', '52111111-1111-4111-8111-111111111111');
set local role authenticated;
set local request.jwt.claims = '{"sub":"52111111-1111-4111-8111-111111111111","role":"authenticated"}';
select pg_temp.c('b', '2024-01-15', 12345);
reset role;
set local request.jwt.claims = '';
select is(public.profit_share_run_is_current(pg_temp.p('r23')), true,
  'a pending row and a contribution dated after the cutoff do not make the run stale');
-- A new member makes it stale (member set changed) — rolled back by the exception block.
select throws_ok($$
  do $do$ begin
    insert into public.members (member_code, full_name, status, date_joined)
    values ('PSG-9700007', 'Fake PS Golf', 'active', '2022-01-01');
    if not public.profit_share_run_is_current((select id from _ids where k = 'r23')) then
      raise exception 'stale' using errcode = 'P0001';
    end if;
  end $do$ $$, 'P0001', 'stale', 'a member added after the calculation makes the run stale');
-- The auditor's scenario: a large verified contribution dated before the cutoff.
set local role authenticated;
set local request.jwt.claims = '{"sub":"52111111-1111-4111-8111-111111111111","role":"authenticated"}';
select pg_temp.c('a', '2023-06-01', 99999999);
select throws_matching($$select public.approve_profit_share_run(pg_temp.p('r23'))$$,
  'books changed since calculation — recalculate first',
  'a stale run (contribution dated before the cutoff, recorded after the calculation) is refused');
select is((select status from public.profit_share_runs where id = pg_temp.p('r23')), 'preliminary',
  'the refused approval changed nothing');
insert into _ids values ('r23b', public.calculate_profit_shares(pg_temp.p('p23')));
select ok((select l.eligible_units > 365000000 from public.profit_share_lines l
            where l.run_id = pg_temp.p('r23b') and l.member_id = pg_temp.m('a')),
  'the recalculation picks up the new contribution');
select is(public.approve_profit_share_run(pg_temp.p('r23b')), true,
  'recalculate then approve succeeds (pending and after-cutoff rows do not block it)');
select is((select status::text from public.profit_sharing_periods where id = pg_temp.p('p23')),
  'approved', 'PP-2023 approved after the recalculation');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- Status at cutoff from the audit log
-- ===========================================================================
insert into public.audit_logs (occurred_at, action, table_name, record_id, new_data)
values (timestamptz '2024-12-31 23:59:59+08', 'UPDATE', 'public.members',
        pg_temp.m('d')::text, '{"status": "suspended"}');
select is(public.member_status_at(pg_temp.m('d'), '2024-12-31'), 'suspended'::public.member_status,
  'status at cutoff = last audited status by the end of the cutoff day (Manila)');
select is(public.member_status_at(pg_temp.m('d'), '2024-12-30'), 'active'::public.member_status,
  'no audit row by then → current status');
select is(public.member_status_at(pg_temp.m('c'), '2025-06-30'), 'inactive'::public.member_status,
  'inactive member (record audited after the cutoff) → current status');
select is(public.member_status_at(pg_temp.m('d'), '2025-01-01'), 'suspended'::public.member_status,
  'later dates keep the audited status until the next audit row');

-- ===========================================================================
-- Audit rows
-- ===========================================================================
select ok((select count(*) from public.audit_logs
            where table_name = 'public.profit_share_runs' and action = 'INSERT') >= 8,
  'every run insert is audited');
select ok(exists (select 1 from public.audit_logs
                   where table_name = 'public.profit_share_runs' and action = 'UPDATE'
                     and record_id = pg_temp.p('r25f')::text
                     and changed_fields @> array['approved_at', 'approved_by', 'status']
                     and actor_id = '52111111-1111-4111-8111-111111111111'),
  'the approval is audited with the approving admin');
select ok(exists (select 1 from public.audit_logs
                   where table_name = 'public.profit_share_runs' and action = 'UPDATE'
                     and record_id = pg_temp.p('r25a')::text
                     and new_data ->> 'status' = 'superseded'),
  'the supersession is audited');
select ok((select count(*) from public.audit_logs
            where table_name = 'public.profit_share_lines'
              and record_id like pg_temp.p('r25f')::text || ',%') = (select count(*) from public.profit_share_lines where run_id = pg_temp.p('r25f')),
  'every line insert is audited (composite key run,member)');
select ok(exists (select 1 from public.audit_logs
                   where table_name = 'public.profit_sharing_periods' and action = 'UPDATE'
                     and record_id = pg_temp.p('p25')::text
                     and new_data ->> 'status' = 'approved'),
  'the period status change is audited');

-- ===========================================================================
-- Members and anon are denied
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"52333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok($$select public.eligible_contribution(pg_temp.m('b'), pg_temp.p('p25'))$$,
  '42501', null, 'member: eligible_contribution refused (even their own)');
select throws_ok($$select public.calculate_profit_shares(pg_temp.p('p23'))$$, '42501', null,
  'member: calculate refused');
select throws_ok($$select public.set_profit_share_override(pg_temp.p('r23'), pg_temp.m('b'), 'include', 'x')$$,
  '42501', null, 'member: override refused');
select throws_ok($$select public.approve_profit_share_run(pg_temp.p('r23'))$$, '42501', null,
  'member: approve refused');
select is((select count(*)::integer from public.profit_share_runs), 0, 'member: sees no runs');
select is((select count(*)::integer from public.profit_share_lines), 0,
  'member: sees no lines (own line comes in S33)');
select throws_ok($$insert into public.profit_share_runs (period_id) values (pg_temp.p('p23'))$$,
  '42501', null, 'member: cannot insert runs');
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select count(*) from public.profit_share_runs$$, '42501', null,
  'anon: runs not readable');
select throws_ok($$select count(*) from public.profit_share_lines$$, '42501', null,
  'anon: lines not readable');
select throws_ok($$select public.calculate_profit_shares('00000000-0000-4000-8000-000000000000')$$,
  '42501', null, 'anon: calculate refused');
select throws_ok($$select public.approve_profit_share_run('00000000-0000-4000-8000-000000000000')$$,
  '42501', null, 'anon: approve refused');

-- ===========================================================================
-- Property-style: random weights → Σ exact (the internal build is exercised above; here the
-- allocation core is checked over 200 random unit vectors with the same SQL expressions).
-- ===========================================================================
reset role;
set local request.jwt.claims = '';
select setseed(0.42);
select ok((
  with t as (
    select g as trial, (random() * 1e12)::bigint::numeric as d from generate_series(1, 200) g
  ), w as (
    select t.trial, t.d, i, ((random() * 1e9)::bigint + 1)::numeric as u
      from t cross join generate_series(1, 1 + (t.trial % 9)) i
  ), tot as (
    select trial, sum(u) as uu from w group by trial
  ), a as (
    select w.trial, w.d, w.i, div(w.d * w.u, tot.uu) as fl, mod(w.d * w.u, tot.uu) as rem
      from w join tot using (trial)
  ), k as (
    select trial, max(d) - sum(fl) as leftover, count(*) as n from a group by trial
  ), o as (
    select a.*, row_number() over (partition by a.trial order by a.rem desc, a.i) as rn from a
  ), f as (
    select o.trial, o.d, o.fl + case when o.rn <= k.leftover then 1 else 0 end as fin, k.leftover,
           k.n
      from o join k using (trial)
  )
  select bool_and(ok) from (
    select f.trial, sum(f.fin) = max(f.d) and max(f.leftover) < max(f.n) and min(f.leftover) >= 0
             as ok
      from f group by f.trial) s),
  'property: 200 random weight vectors → Σ shares = distributable exactly, leftover < n');

select * from finish();
rollback;
