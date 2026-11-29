-- S33 · D25 savings components & withdrawal allocation. Users are simulated with `set local
-- role` + `set local request.jwt.claims`; everything is rolled back. No setval; explicit dates,
-- except withdrawals around the credits' posting day (Manila today + n, via pg_temp.td).
--
-- Members (centavos):  V PCV-9900001  X PCX-9900002  W PCW-9900003  Z PCZ-9900004
--   V 2018-01-10 +100,000, 2018-06-01 withdrawal −60,000 (no credits yet → 100 % eligible)
--   X 2019-01-10 +1,000,000 (₱10,000 — the owner's example)    Z 2019-01-10 +1,000,000
--   W 2019-01-10 +600,000, 2019-06-01 withdrawal −100,000 (100 % eligible)
-- PP-2018 (only V has a balance): D = 60,000 → V credit 60,000.
-- PP-2019: U = V 40,000 + X 1,000,000 + Z 1,000,000 + W 500,000 = 2,540,000; D = 127,000 →
--   V 2,000  X 50,000 (₱500)  Z 50,000  W 25,000.
-- PP-2021 (approved, never posted): D = 254 → V 4  X 100  Z 100  W 50.
begin;
-- S33a (D26): withdrawals here are dated a few days after the credits' posting day (real Manila
-- today); a test-only clock 10 days ahead keeps them "actual" (not future). Cleared below for
-- the auditor's probe.
select set_config('app.manila_today_override',
                  ((now() at time zone 'Asia/Manila')::date + 10)::text, true);

select plan(56);

select has_table('public', 'withdrawal_allocations', 'withdrawal_allocations exists');
select ok((select relrowsecurity from pg_class where oid = 'public.withdrawal_allocations'::regclass),
  'RLS is enabled');
select has_trigger('public', 'withdrawal_allocations', 'audit_log_change', 'allocations are audited');
select ok(has_table_privilege('authenticated', 'public.withdrawal_allocations', 'select')
  and not has_table_privilege('authenticated', 'public.withdrawal_allocations', 'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.withdrawal_allocations', 'select'),
  'select for authenticated only (RLS decides); no API writes');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute'))
             from unnest(array['public.member_eligible_balance_centavos(uuid)',
                               'public.member_credit_balance_centavos(uuid)']) f),
  'component balance helpers are internal');

-- ===========================================================================
-- Fixture
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated;
create temporary table _snap (k text primary key, v text) on commit drop;
grant select, insert on _snap to authenticated;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('54111111-1111-4111-8111-111111111111', 'pc.admin@example.test'),
  ('54333333-3333-4333-8333-333333333333', 'pc.member.x@example.test');
update public.profiles set role = 'admin' where id = '54111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status, date_joined) values
  ('54a00000-0000-4000-8000-00000000000a', 'PCV-9900001', 'Fake PC Victor', 'active', '2017-01-01'),
  ('54a00000-0000-4000-8000-00000000000b', 'PCX-9900002', 'Fake PC Xray', 'active', '2017-01-01'),
  ('54a00000-0000-4000-8000-00000000000c', 'PCW-9900003', 'Fake PC Whiskey', 'active', '2017-01-01'),
  ('54a00000-0000-4000-8000-00000000000d', 'PCZ-9900004', 'Fake PC Zulu', 'active', '2017-01-01');
update public.profiles set member_id = '54a00000-0000-4000-8000-00000000000b'
 where id = '54333333-3333-4333-8333-333333333333';
insert into public.financial_accounts (id, name, type) values
  ('54f00000-0000-4000-8000-000000000001', 'Fake PC Cash', 'cash');

create function pg_temp.m(p text) returns uuid language sql immutable as $$
  select ('54a00000-0000-4000-8000-00000000000'
          || case p when 'v' then 'a' when 'x' then 'b' when 'w' then 'c' else 'd' end)::uuid;
$$;
-- Manila today + n days (credits are posted on the Manila date of posting).
create function pg_temp.td(n integer) returns date language sql stable as $$
  select (now() at time zone 'Asia/Manila')::date + n;
$$;
create function pg_temp.p(pk text) returns uuid language sql stable as $$
  select id from _ids where _ids.k = pk;
$$;
create function pg_temp.c(p_m text, p_date date, p_amt bigint, p_kind text default 'contribution')
returns uuid language sql as $$
  select public.record_contribution(pg_temp.m(p_m), p_date, p_amt, 'cash',
    '54f00000-0000-4000-8000-000000000001', null, null, p_kind::public.contribution_kind);
$$;
-- (from credits, from eligible, credits after, eligible after, total after)
create function pg_temp.alloc(p_id uuid) returns text language sql stable as $$
  select row(a.from_profit_credits_centavos, a.from_other_noneligible_centavos,
             a.from_eligible_centavos, a.credits_balance_after, a.eligible_balance_after,
             a.total_savings_after)::text
    from public.withdrawal_allocations a where a.contribution_id = p_id;
$$;
-- (eligible balance, credit balance, total savings) from the view
create function pg_temp.parts(p_m text) returns text language sql stable as $$
  select row(t.eligible_balance_centavos, t.profit_share_credit_balance_centavos,
             t.total_savings_centavos)::text
    from public.member_contribution_totals t where t.member_id = pg_temp.m(p_m);
$$;
create function pg_temp.units(p_m text) returns numeric language sql stable security definer as $$
  select public.profit_eligible_units(pg_temp.m(p_m), 'savings_balance_at_cutoff', '2000-01-01',
                                      '2999-12-31');
$$;
create function pg_temp.lines_md5(p_run uuid) returns text language sql stable as $$
  select md5(string_agg(row(l.*)::text, '|' order by l.member_id))
    from public.profit_share_lines l where l.run_id = p_run;
$$;
grant execute on function pg_temp.m(text), pg_temp.td(integer), pg_temp.p(text), pg_temp.c(text, date, bigint, text),
  pg_temp.alloc(uuid), pg_temp.parts(text), pg_temp.units(text), pg_temp.lines_md5(uuid)
  to authenticated;

set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
select pg_temp.c('v', '2018-01-10', 100000);
insert into _ids values ('v_contrib', (select id from public.contributions
  where member_id = pg_temp.m('v') and kind = 'contribution'));
insert into _ids values ('v_w', pg_temp.c('v', '2018-06-01', 60000, 'withdrawal'));
select pg_temp.c('x', '2019-01-10', 1000000);
select pg_temp.c('z', '2019-01-10', 1000000);
select pg_temp.c('w', '2019-01-10', 600000);
insert into _ids values ('w_w', pg_temp.c('w', '2019-06-01', 100000, 'withdrawal'));

select is(pg_temp.alloc(pg_temp.p('w_w')),
  row(0::bigint, 0::bigint, 100000::bigint, 0::numeric, 500000::numeric, 500000::numeric)::text,
  'a withdrawal with no credits available is 100 % eligible; balances after recorded');
select is(pg_temp.units('w'),
  (select sum(c.amount_centavos::numeric * case c.kind when 'contribution' then 1 else -1 end)
     from public.contributions c where c.member_id = pg_temp.m('w') and c.status = 'verified'),
  'without credits the eligible base equals the pre-D25 rule (contributions − withdrawals)');

insert into _ids values ('p18', public.create_profit_period(2018));
insert into _ids values ('p19', public.create_profit_period(2019));
insert into _ids values ('p21', public.create_profit_period(2021));
insert into _ids values ('p27', public.create_profit_period(2027));
select public.approve_net_profit(pg_temp.p('p18'), 60000, 'Fake: audited figure');
select public.approve_reserve(pg_temp.p('p18'), 'fixed', '0');
insert into _ids values ('r18', public.calculate_profit_shares(pg_temp.p('p18')));
select public.approve_profit_share_run(pg_temp.p('r18'));
select public.post_profit_share_distribution(pg_temp.p('r18'), 'PP-2018');
select public.approve_net_profit(pg_temp.p('p19'), 127000, 'Fake: audited figure');
select public.approve_reserve(pg_temp.p('p19'), 'fixed', '0');
insert into _ids values ('r19', public.calculate_profit_shares(pg_temp.p('p19')));
select is((select array_agg(l.member_code || ':' || l.eligible_units || ':' || l.final_share_centavos
                            order by l.member_code)
             from public.profit_share_lines l
            where l.run_id = pg_temp.p('r19') and l.member_code like 'PC%-99%'),
  array['PCV-9900001:40000:2000', 'PCW-9900003:500000:25000', 'PCX-9900002:1000000:50000',
        'PCZ-9900004:1000000:50000'],
  'PP-2019 base excludes V''s 60,000 credit; shares V 2,000 X 50,000 Z 50,000 W 25,000');
select public.approve_profit_share_run(pg_temp.p('r19'));
select public.post_profit_share_distribution(pg_temp.p('r19'), 'PP-2019');
select public.approve_net_profit(pg_temp.p('p21'), 254, 'Fake: audited figure');
select public.approve_reserve(pg_temp.p('p21'), 'fixed', '0');
insert into _ids values ('r21', public.calculate_profit_shares(pg_temp.p('p21')));
select public.approve_profit_share_run(pg_temp.p('r21'));
reset role;
insert into _snap values ('r19', pg_temp.lines_md5(pg_temp.p('r19'))),
                         ('r21', pg_temp.lines_md5(pg_temp.p('r21')));
select ok(public.profit_share_run_is_current(pg_temp.p('r21')),
  'the approved (not posted) PP-2021 run is current under the D25 eligible-base rule');

-- ===========================================================================
-- The owner's example (X: ₱10,000 contributions + ₱500 credit)
-- ===========================================================================
select is(pg_temp.parts('x'), row(1000000::numeric, 50000::numeric, 1050000::numeric)::text,
  'X before: eligible 1,000,000 + credit 50,000 = total 1,050,000');
set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('x_w1', pg_temp.c('x', pg_temp.td(0), 50000, 'withdrawal'));
select is(pg_temp.alloc(pg_temp.p('x_w1')),
  row(50000::bigint, 0::bigint, 0::bigint, 0::numeric, 1000000::numeric, 1000000::numeric)::text,
  'withdraw 500 on the credit''s posting day → all from the credit: credit 0, eligible 10,000, total 10,000');
insert into _ids values ('x_w2', pg_temp.c('x', pg_temp.td(1), 50000, 'withdrawal'));
select is(pg_temp.alloc(pg_temp.p('x_w2')),
  row(0::bigint, 0::bigint, 50000::bigint, 0::numeric, 950000::numeric, 950000::numeric)::text,
  'withdraw 500 more → from eligible: eligible 9,500');
reset role;
select is(pg_temp.parts('x'), row(950000::numeric, 0::numeric, 950000::numeric)::text,
  'X view: eligible 950,000, credit 0, total 950,000');
select is((select row(t.total_contributions_centavos, t.total_withdrawals_centavos,
                      t.total_profit_share_credits_centavos, t.total_adjustments_centavos)::text
             from public.member_contribution_totals t where t.member_id = pg_temp.m('x')),
  row(1000000::numeric, 100000::numeric, 50000::numeric, 0::numeric)::text,
  'separate totals: contributions, withdrawals, credits, adjustments');
select is(pg_temp.units('x'), 950000::numeric,
  'the next base reflects it: only the eligible 50,000 reduces X''s base (not 100,000)');
set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
select is(public.eligible_contribution(pg_temp.m('x'), pg_temp.p('p27'))::text, '950000',
  'next-period eligible contribution of X = 9,500.00');
reset role;
select is(public.profit_eligible_units(pg_temp.m('x'), 'average_daily_balance', pg_temp.td(-1),
            pg_temp.td(2)), 3900000::numeric,
  'average daily balance per-day path: 10,000 · 10,000 · 9,500 · 9,500 (credits never counted)');

-- ===========================================================================
-- Larger than the credits; D9 limit; history unchanged
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into _ids values ('z_w', pg_temp.c('z', pg_temp.td(1), 80000, 'withdrawal'));
select is(pg_temp.alloc(pg_temp.p('z_w')),
  row(50000::bigint, 0::bigint, 30000::bigint, 0::numeric, 970000::numeric, 970000::numeric)::text,
  'a withdrawal dated after the credit, larger than it: 50,000 from credits + 30,000 from eligible');
select throws_ok($$select pg_temp.c('z', pg_temp.td(3), 970001, 'withdrawal')$$, '22023', null,
  'D9: a withdrawal above total savings is still refused');
reset role;
select is(pg_temp.lines_md5(pg_temp.p('r19')), (select v from _snap where k = 'r19'),
  'the posted PP-2019 lines are unchanged by later withdrawals');
select is(pg_temp.lines_md5(pg_temp.p('r21')), (select v from _snap where k = 'r21'),
  'the approved PP-2021 lines are unchanged');
select ok(public.profit_share_run_is_current(pg_temp.p('r21')),
  'withdrawals dated after the cutoff do not make the approved PP-2021 run stale');

-- ===========================================================================
-- Reversals
-- ===========================================================================
create function pg_temp.credit_of(p_m text, p_run text) returns uuid language sql stable as $$
  select k.id from public.profit_share_credits k
   where k.member_id = pg_temp.m(p_m) and k.run_id = pg_temp.p(p_run)
     and k.reverses_credit_id is null;
$$;
grant execute on function pg_temp.credit_of(text, text) to authenticated;
set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_ok($$select public.reverse_profit_share_credit(pg_temp.credit_of('x', 'r19'), 'Fake')$$,
  '22023',
  'cannot reverse credit ' || (select credit_code from public.profit_share_credits
                                where id = pg_temp.credit_of('x', 'r19'))
    || ' (50000 centavos): the member''s remaining profit-sharing credit balance is only 0 centavos (credits already withdrawn)',
  'a credit reversal after the credit was withdrawn is refused (never taken from eligible)');
insert into _ids values ('z_w_rev', public.reverse_contribution(pg_temp.p('z_w'), 'Fake correction'));
reset role;
select is(pg_temp.parts('z'), row(1000000::numeric, 50000::numeric, 1050000::numeric)::text,
  'a withdrawal reversal restores exactly its components (credit 50,000, eligible 1,000,000)');
select is(pg_temp.units('z'), 1000000::numeric,
  'the restored eligible part is back in the base (and only that part)');
select is((select t.total_adjustments_centavos from public.member_contribution_totals t
            where t.member_id = pg_temp.m('z')), 80000::numeric,
  'the correction is shown as an adjustment (+80,000)');
set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok($$select public.reverse_profit_share_credit(pg_temp.credit_of('z', 'r19'), 'Fake')$$,
  'with the credit balance restored, the credit can be reversed');
reset role;
select is(pg_temp.parts('z'), row(1000000::numeric, 0::numeric, 1000000::numeric)::text,
  'Z after the credit reversal: eligible untouched');
select is(pg_temp.parts('v'), row(40000::numeric, 62000::numeric, 102000::numeric)::text,
  'V: eligible 40,000 + credits 62,000 = 102,000');
set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
select throws_like($$select public.reverse_contribution(pg_temp.p('v_contrib'), 'Fake')$$,
  '%eligible contribution balance negative%',
  'a contribution reversal cannot exceed the eligible balance even when total savings would cover it');
insert into _ids values ('v_w2', pg_temp.c('v', pg_temp.td(1), 102000, 'withdrawal'));
select is(pg_temp.alloc(pg_temp.p('v_w2')),
  row(62000::bigint, 0::bigint, 40000::bigint, 0::numeric, 0::numeric, 0::numeric)::text,
  'withdrawing everything empties both components (no negative balance)');
select throws_ok($$select pg_temp.c('v', pg_temp.td(2), 1, 'withdrawal')$$, '22023', null,
  'nothing more can be withdrawn');
reset role;

-- ===========================================================================
-- Invariants, immutability, visibility, audit
-- ===========================================================================
select ok((select bool_and(t.eligible_balance_centavos >= 0
                           and t.profit_share_credit_balance_centavos >= 0
                           and t.total_savings_centavos
                               = t.eligible_balance_centavos + t.profit_share_credit_balance_centavos)
             from public.member_contribution_totals t),
  'no negative component; eligible + credits = total savings for every member');
select ok((select bool_and(public.member_savings_centavos(m.id)
                           = public.member_eligible_balance_centavos(m.id)
                             + public.member_credit_balance_centavos(m.id))
             from public.members m),
  'member_savings_centavos = eligible balance + credit balance for every member');
select ok(not exists (
    select 1 from public.contributions c
     where c.kind = 'withdrawal' and c.status = 'verified' and c.reverses_contribution_id is null
       and not exists (select 1 from public.withdrawal_allocations a where a.contribution_id = c.id)),
  'every verified withdrawal (seed included) has an allocation');
select throws_ok($$update public.withdrawal_allocations set from_eligible_centavos = 0$$, '42501',
  null, 'allocations cannot be updated (owner)');
select throws_ok($$delete from public.withdrawal_allocations$$, '42501', null,
  'allocations cannot be deleted (owner)');
select throws_ok($$truncate public.withdrawal_allocations$$, '42501', null,
  'allocations cannot be truncated (owner)');
select throws_ok($$insert into public.withdrawal_allocations (contribution_id, member_id,
    amount_centavos, from_profit_credits_centavos, from_eligible_centavos, credits_balance_after,
    eligible_balance_after, total_savings_after)
  values (pg_temp.p('x_w1'), pg_temp.m('x'), 50000, 0, 50000, 0, 0, 0)$$, '42501', null,
  'allocations are written only by the posting path (owner)');
set local role authenticated;
set local request.jwt.claims = '{"sub":"54333333-3333-4333-8333-333333333333","role":"authenticated"}';
select is((select array_agg(a.contribution_id order by a.amount_centavos, a.from_eligible_centavos)
             from public.withdrawal_allocations a),
  array[pg_temp.p('x_w1'), pg_temp.p('x_w2')],
  'member X sees only their own allocations');
select is(pg_temp.parts('x'), row(950000::numeric, 0::numeric, 950000::numeric)::text,
  'member X reads their own component balances');
select is((select count(*) from public.member_contribution_totals), 1::bigint,
  'member X reads only their own totals row');
reset role;
set local role anon;
set local request.jwt.claims = '';
select throws_ok($$select * from public.withdrawal_allocations$$, '42501', null,
  'anon cannot read allocations');
reset role;
select is((select count(*) from public.audit_logs a
            where a.table_name = 'public.withdrawal_allocations' and a.action = 'INSERT'
              and a.record_id in (select contribution_id::text from public.withdrawal_allocations
                                   where member_id in (pg_temp.m('v'), pg_temp.m('x'),
                                                       pg_temp.m('w'), pg_temp.m('z')))),
  6::bigint, 'every allocation of the fixture is audited (6 withdrawals)');
select is((select a.new_data ->> 'from_profit_credits_centavos' from public.audit_logs a
            where a.table_name = 'public.withdrawal_allocations'
              and a.record_id = pg_temp.p('x_w1')::text),
  '50000', 'the audit row carries the split');

-- ===========================================================================
-- D25 as-of rule: back-dated withdrawals and credit reversals vs later splits
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
-- The auditor's case: dated inside the approved-not-posted PP-2021, before X's credit existed.
insert into _ids values ('x_back', pg_temp.c('x', '2021-06-01', 50000, 'withdrawal'));
select is(pg_temp.alloc(pg_temp.p('x_back')),
  row(0::bigint, 0::bigint, 50000::bigint, 0::numeric, 950000::numeric, 950000::numeric)::text,
  'a withdrawal dated before the credit was posted takes nothing from it (0 credits, 50,000 eligible)');
select throws_ok($$select * from public.post_profit_share_distribution(pg_temp.p('r21'), 'PP-2021')$$,
  '55000', 'books changed since calculation — the approved distribution of PP-2021 cannot be posted (run 1)',
  'the back-dated withdrawal makes the approved PP-2021 run stale');
reset role;
select ok(not public.profit_share_run_is_current(pg_temp.p('r21')),
  'profit_share_run_is_current(r21) is false');
select is(public.profit_eligible_units(pg_temp.m('x'), 'savings_balance_at_cutoff', '2021-01-01',
            '2021-12-31'), 950000::numeric, 'X''s 2021 base is now 950,000');
select is(pg_temp.parts('x'), row(900000::numeric, 0::numeric, 900000::numeric)::text,
  'X now: eligible 900,000, credit 0');
select ok(public.member_credit_balance_as_of(pg_temp.m('x'), '2021-12-31') = 0
          and public.member_eligible_balance_as_of(pg_temp.m('x'), '2021-12-31') = 950000,
  'X balances as of 2021-12-31: credit 0, eligible 950,000');
set local role authenticated;
set local request.jwt.claims = '{"sub":"54111111-1111-4111-8111-111111111111","role":"authenticated"}';
-- S33a (D26): the auditor's probe — a withdrawal dated after the real Manila today — is now
-- refused outright (real clock restored).
select set_config('app.manila_today_override', '', true);
select throws_like($$select pg_temp.c('w', pg_temp.td(5), 10000, 'withdrawal')$$,
  'future-dated actual transactions are not allowed%',
  'D26: a future-dated withdrawal is refused (the S33 auditor''s probe is impossible)');
-- W: a withdrawal dated today relies on W's credit; reversing the credit now would invalidate it.
insert into _ids values ('w_fut', pg_temp.c('w', pg_temp.td(0), 10000, 'withdrawal'));
select is(pg_temp.alloc(pg_temp.p('w_fut')),
  row(10000::bigint, 0::bigint, 0::bigint, 15000::numeric, 500000::numeric, 515000::numeric)::text,
  'W''s later withdrawal is taken from the credit (15,000 credit left)');
select throws_ok($$select public.reverse_profit_share_credit(pg_temp.credit_of('w', 'r19'), 'Fake')$$,
  '22023', null,
  'a credit reversal that would invalidate a later withdrawal''s recorded split is refused');
select throws_ok($$select pg_temp.c('w', '2019-07-01', 500001, 'withdrawal')$$, '22023', null,
  'a back-dated withdrawal above the eligible balance on its date is refused (no credit then)');
reset role;
select ok((select bool_and(public.member_credit_balance_as_of(m.id, d) >= 0
                           and public.member_eligible_balance_as_of(m.id, d) >= 0)
             from public.members m
             cross join (values (date '2018-12-31'), (date '2019-12-31'), (date '2021-06-01'),
                                (pg_temp.td(0)), (pg_temp.td(5)), ('infinity'::date)) v(d)),
  'no component balance is negative on any checked date');

select * from finish();
rollback;
