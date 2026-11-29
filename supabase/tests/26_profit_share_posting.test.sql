-- S33 · Profit-share posting (D23/D24) & profit-share views. Users are simulated with
-- `set local role` + `set local request.jwt.claims`; everything is rolled back. No setval;
-- explicit dates only, except posted_on (the Manila date of posting) and D's withdrawal, dated that
-- same day so the credit is available to it (D25 as-of rule).
--
-- Fixture members (codes sort A < B < C < D):
--   A PTA-9800001 — admin1's own member record (D18)   B PTB-9800002 — member user 1
--   C PTC-9800003 — no contribution in 2020            D PTD-9800004 — member user 2
-- Verified contributions 2020-01-15: A 600,000  B 300,000  D 100,000 (centavos).
-- PP-2020 · savings balance at cutoff, D = 100,001: U = 1,000,000; floors 60,000 / 30,000 /
--   10,000, remainders 600,000 / 300,000 / 100,000, leftover 1 → A. Final A 60,001  B 30,000
--   D 10,000 (Σ = 100,001).
-- PP-2021 · D = 50,000. Run 1: 30,000 / 15,000 / 5,000 (approved, then made stale by C's
--   1,000 contribution dated 2021-06-01 → posting refused → approval withdrawn). Run 2:
--   U = 1,001,000; floors A 29,970 B 14,985 C 49 D 4,995 (Σ 49,999), remainders 30,000 / 15,000 /
--   951,000 / 5,000 → C +1. Final A 29,970  B 14,985  C 50  D 4,995 (Σ 50,000).
begin;

select plan(86);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_table('public', 'profit_share_credits', 'profit_share_credits exists');
select ok((select relrowsecurity from pg_class where oid = 'public.profit_share_credits'::regclass),
  'RLS is enabled on profit_share_credits');
select has_trigger('public', 'profit_share_credits', 'audit_log_change', 'credits are audited');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.oid in (
              'public.post_profit_share_distribution(uuid, text)'::regprocedure,
              'public.profit_share_posting_summary(uuid)'::regprocedure,
              'public.reverse_profit_share_credit(uuid, text)'::regprocedure,
              'public.supersede_approved_profit_share_run(uuid, text)'::regprocedure,
              'public.my_profit_share_credits()'::regprocedure)),
  'every S33 RPC is SECURITY DEFINER with an empty search_path');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute')
                           and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array[
               'public.post_profit_share_distribution(uuid, text)',
               'public.profit_share_posting_summary(uuid)',
               'public.reverse_profit_share_credit(uuid, text)',
               'public.supersede_approved_profit_share_run(uuid, text)',
               'public.my_profit_share_credits()']) f),
  'S33 RPCs: authenticated only (admin / own member checked inside)');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array[
               'public.member_profit_share_credits_centavos(uuid)',
               'public.member_savings_centavos(uuid)',
               'public.profit_share_credits_before_insert()',
               'public.profit_share_runs_verify_posting()']) f),
  'internal helpers are not executable by API roles');
select ok(has_table_privilege('authenticated', 'public.profit_share_credits', 'select')
  and not has_table_privilege('authenticated', 'public.profit_share_credits', 'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.profit_share_credits', 'select')
  and not has_table_privilege('service_role', 'public.profit_share_credits', 'insert, update, delete'),
  'credits: select for authenticated only (RLS decides); no API writes');
select has_column('public', 'member_contribution_totals', 'total_profit_share_credits_centavos',
  'member_contribution_totals exposes the credits total');
select ok(pg_get_functiondef('public.approve_profit_share_run(uuid)'::regprocedure)
            !~ 'profit_share_credits'
          and not exists (select 1 from pg_trigger t
                           where t.tgrelid in ('public.profit_share_runs'::regclass,
                                               'public.profit_sharing_periods'::regclass)
                             and pg_get_triggerdef(t.oid) ~ 'post_profit_share'),
  'D24: approval never posts (no credit write in approval, no posting trigger)');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;
create temporary table _n (k text primary key, n numeric not null) on commit drop;
grant select, insert on _n to authenticated;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('53111111-1111-4111-8111-111111111111', 'pt.admin@example.test'),
  ('53333333-3333-4333-8333-333333333333', 'pt.member.b@example.test'),
  ('53444444-4444-4444-8444-444444444444', 'pt.member.d@example.test');
update public.profiles set role = 'admin' where id = '53111111-1111-4111-8111-111111111111';
insert into public.members (id, member_code, full_name, status, date_joined) values
  ('53a00000-0000-4000-8000-00000000000a', 'PTA-9800001', 'Fake PT Alpha', 'active', '2019-01-01'),
  ('53a00000-0000-4000-8000-00000000000b', 'PTB-9800002', 'Fake PT Bravo', 'active', '2019-01-01'),
  ('53a00000-0000-4000-8000-00000000000c', 'PTC-9800003', 'Fake PT Charlie', 'active', '2019-01-01'),
  ('53a00000-0000-4000-8000-00000000000d', 'PTD-9800004', 'Fake PT Delta', 'active', '2019-01-01');
update public.profiles set linked_member_id = '53a00000-0000-4000-8000-00000000000a'
 where id = '53111111-1111-4111-8111-111111111111';
update public.profiles set member_id = '53a00000-0000-4000-8000-00000000000b'
 where id = '53333333-3333-4333-8333-333333333333';
update public.profiles set member_id = '53a00000-0000-4000-8000-00000000000d'
 where id = '53444444-4444-4444-8444-444444444444';
insert into public.financial_accounts (id, name, type) values
  ('53f00000-0000-4000-8000-000000000001', 'Fake PT Cash', 'cash');

create function pg_temp.m(p text) returns uuid language sql immutable as $$
  select ('53a00000-0000-4000-8000-00000000000' || lower(p))::uuid;
$$;
create function pg_temp.p(pk text) returns uuid language sql stable as $$
  select id from _ids where _ids.k = pk;
$$;
create function pg_temp.as_admin() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"53111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
$$;
create function pg_temp.as_b() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"53333333-3333-4333-8333-333333333333","role":"authenticated"}', true);
$$;
create function pg_temp.as_d() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"53444444-4444-4444-8444-444444444444","role":"authenticated"}', true);
$$;
create function pg_temp.c(p_m text, p_date date, p_amt bigint, p_kind text default 'contribution')
returns uuid language sql as $$
  select public.record_contribution(pg_temp.m(p_m), p_date, p_amt, 'cash',
    '53f00000-0000-4000-8000-000000000001', null, null, p_kind::public.contribution_kind);
$$;
create function pg_temp.credits(p_run uuid) returns text[] language sql stable as $$
  select array_agg(m.member_code || ':' || k.amount_centavos order by m.member_code)
    from public.profit_share_credits k join public.members m on m.id = k.member_id
   where k.run_id = p_run and k.reverses_credit_id is null;
$$;
create function pg_temp.savings_metric() returns numeric language sql stable as $$
  select (public.admin_dashboard_metrics()).total_savings_centavos::numeric;
$$;
grant execute on function pg_temp.m(text), pg_temp.p(text), pg_temp.as_admin(), pg_temp.as_b(),
  pg_temp.as_d(), pg_temp.c(text, date, bigint, text), pg_temp.credits(uuid),
  pg_temp.savings_metric() to authenticated, anon;

set local role authenticated;
select pg_temp.as_admin();
select pg_temp.c('a', '2020-01-15', 600000);
select pg_temp.c('b', '2020-01-15', 300000);
select pg_temp.c('d', '2020-01-15', 100000);
insert into _ids values ('p20', public.create_profit_period(2020));
insert into _ids values ('p21', public.create_profit_period(2021));
insert into _ids values ('p27', public.create_profit_period(2027));
select public.approve_net_profit(pg_temp.p('p20'), 100001, 'Fake: audited figure');
select public.approve_reserve(pg_temp.p('p20'), 'fixed', '0');
insert into _ids values ('r20', public.calculate_profit_shares(pg_temp.p('p20')));

-- ===========================================================================
-- Gates: approved run, explicit confirmation, admin only
-- ===========================================================================
select throws_ok($$select * from public.post_profit_share_distribution(pg_temp.p('r20'), 'PP-2020')$$,
  '55000', null, 'a preliminary (not approved) run cannot be posted');
select is(public.approve_profit_share_run(pg_temp.p('r20')), true,
  'final approval (self-approved: admin1''s member A has a share)');
select is((select count(*) from public.profit_share_credits k where k.run_id = pg_temp.p('r20')),
  0::bigint, 'D24: approval alone creates no credit');
select is((select row(r.status, p.status::text)::text from public.profit_share_runs r
             join public.profit_sharing_periods p on p.id = r.period_id
            where r.id = pg_temp.p('r20')),
  row('approved', 'approved')::text, 'after approval: Approved – Ready to Post, not posted');
select is((select row(s.period_code, s.period_start, s.period_end, s.net_profit_centavos,
                      s.reserve_centavos, s.distributable_centavos, s.eligible_member_count,
                      s.credited_member_count, s.total_distribution_centavos,
                      s.total_to_credit_centavos, s.posted_credit_count, s.already_posted,
                      s.books_current, s.own_credit_centavos)::text
             from public.profit_share_posting_summary(pg_temp.p('r20')) s),
  row('PP-2020', date '2020-01-01', date '2020-12-31', '100001', '0', '100001', 3, 3, '100001',
      '100001', 0, false, true, '60001')::text,
  'D24 summary: period, net profit, reserve, distributable, eligible members, totals, own credit');
select throws_ok($$select * from public.post_profit_share_distribution(pg_temp.p('r20'), 'PP-2021')$$,
  '22023', null, 'a wrong confirmation code is refused');
select throws_ok($$select * from public.post_profit_share_distribution(pg_temp.p('r20'), null)$$,
  '22023', null, 'a missing confirmation code is refused');
select throws_ok($$select pg_temp.c('d', (now() at time zone 'Asia/Manila')::date, 105000, 'withdrawal')$$, '22023', null,
  'before posting, D cannot withdraw more than the contributions (100,000)');

select pg_temp.as_b();
select throws_ok($$select * from public.post_profit_share_distribution(pg_temp.p('r20'), 'PP-2020')$$,
  '42501', null, 'a member cannot post');
select throws_ok($$select * from public.profit_share_posting_summary(pg_temp.p('r20'))$$,
  '42501', null, 'a member cannot read the posting summary');
select throws_ok($$select public.supersede_approved_profit_share_run(pg_temp.p('r20'), 'x')$$,
  '42501', null, 'a member cannot withdraw an approval');
reset role;
select pg_temp.as_admin();
insert into _n values ('savings_before', pg_temp.savings_metric());
insert into _n values ('units_a_before',
  public.profit_eligible_units(pg_temp.m('a'), 'savings_balance_at_cutoff', '2000-01-01', '2999-12-31'));
insert into _n values ('adb_a_before',
  public.profit_eligible_units(pg_temp.m('a'), 'average_daily_balance', '2026-01-01', '2027-12-31'));

-- ===========================================================================
-- Forced failure mid-post rolls everything back
-- ===========================================================================
create function public._s33_fail_credit() returns trigger language plpgsql as $$
begin
  if new.member_id = '53a00000-0000-4000-8000-00000000000b' then
    raise exception 'forced failure while crediting B';
  end if;
  return new;
end $$;
create trigger _s33_fail before insert on public.profit_share_credits
  for each row execute function public._s33_fail_credit();
set local role authenticated;
select throws_ok($$select * from public.post_profit_share_distribution(pg_temp.p('r20'), 'PP-2020')$$,
  'P0001', 'forced failure while crediting B', 'a failure after the first credit aborts the posting');
reset role;
select is((select count(*) from public.profit_share_credits), 0::bigint,
  'rollback: no credit survives (not even A''s, inserted before the failure)');
select is((select row(r.status, p.status::text)::text from public.profit_share_runs r
             join public.profit_sharing_periods p on p.id = r.period_id
            where r.id = pg_temp.p('r20')),
  row('approved', 'approved')::text, 'rollback: run and period are still approved');
drop trigger _s33_fail on public.profit_share_credits;
drop function public._s33_fail_credit();

-- ===========================================================================
-- Post Distribution
-- ===========================================================================
set local role authenticated;
select pg_temp.as_admin();
select is((select row(x.period_code, x.status, x.already_posted, x.credit_count,
                      x.total_credited_centavos, x.posting_self_approved)::text
             from public.post_profit_share_distribution(pg_temp.p('r20'), ' PP-2020 ') x),
  row('PP-2020', 'posted', false, 3, '100001', true)::text,
  'posting: 3 credits totalling 100,001; D18 self flag (admin1''s member A is credited)');
select is(pg_temp.credits(pg_temp.p('r20')),
  array['PTA-9800001:60001', 'PTB-9800002:30000', 'PTD-9800004:10000'],
  'exactly one credit per eligible member with the exact final share (C and seed members: none)');
select is((select sum(k.amount_centavos) from public.profit_share_credits k
            where k.run_id = pg_temp.p('r20')),
  (select distributable_centavos::numeric from public.profit_share_runs where id = pg_temp.p('r20')),
  'Σ credits = distributable');
select ok((select bool_and(k.credit_code ~ '^PSC-[0-9]{6,}$'
                           and k.posted_on = (now() at time zone 'Asia/Manila')::date
                           and k.posted_by = '53111111-1111-4111-8111-111111111111'
                           and k.period_id = pg_temp.p('p20') and k.reason is null)
             from public.profit_share_credits k where k.run_id = pg_temp.p('r20')),
  'credits carry code, Manila posting date, posting admin, period and batch');
select is((select array_agg(k.self_posted order by k.amount_centavos desc)
             from public.profit_share_credits k where k.run_id = pg_temp.p('r20')),
  array[true, false, false], 'D18: only A''s credit is flagged self-posted');
select is((select row(r.status, r.posted_by, r.posted_at = now(), r.posting_self_approved)::text
             from public.profit_share_runs r where r.id = pg_temp.p('r20')),
  row('posted', '53111111-1111-4111-8111-111111111111'::uuid, true, true)::text,
  'run → posted with posted_by / posted_at / posting_self_approved');
select is((select status::text from public.profit_sharing_periods where id = pg_temp.p('p20')),
  'posted', 'period → posted');
select is((select row(x.status, x.already_posted, x.credit_count, x.total_credited_centavos)::text
             from public.post_profit_share_distribution(pg_temp.p('r20'), 'PP-2020') x),
  row('posted', true, 3, '100001')::text, 'a second post returns the existing result');
select is((select count(*) from public.profit_share_credits), 3::bigint,
  'the second post created no duplicate');
select is((select row(s.already_posted, s.posted_credit_count, s.posted_credit_total_centavos,
                      s.books_current)::text
             from public.profit_share_posting_summary(pg_temp.p('r20')) s),
  row(true, 3, '100001', null::boolean)::text, 'summary after posting: already posted');
select throws_ok($$select public.supersede_approved_profit_share_run(pg_temp.p('r20'), 'Fake')$$,
  '55000', null, 'a posted run can never be superseded');
reset role;

-- ===========================================================================
-- Immutability (owner included)
-- ===========================================================================
select throws_ok($$update public.profit_share_credits set amount_centavos = 1$$, '42501', null,
  'credits cannot be updated (owner)');
select throws_ok($$delete from public.profit_share_credits$$, '42501', null,
  'credits cannot be deleted (owner)');
select throws_ok($$truncate public.profit_share_credits$$, '42501', null,
  'credits cannot be truncated (owner)');
select throws_ok($$update public.profit_share_runs set notes = 'x' where id = pg_temp.p('r20')$$,
  '42501', null, 'the posted run is immutable (owner)');
select throws_ok($$update public.profit_sharing_periods set status = 'approved' where id = pg_temp.p('p20')$$,
  '42501', null, 'the posted period cannot go back (owner)');
select throws_ok($$insert into public.profit_share_credits (credit_code, run_id, period_id, member_id,
    amount_centavos, posted_on, posted_by)
  values ('PSC-999999', pg_temp.p('r20'), pg_temp.p('p20'), pg_temp.m('c'), 1, current_date,
    '53111111-1111-4111-8111-111111111111')$$,
  '42501', null, 'no credit can be inserted outside the posting function (owner)');
select set_config('app.profit_share_post', pg_temp.p('r20')::text, true);
select throws_ok($$insert into public.profit_share_credits (credit_code, run_id, period_id, member_id,
    amount_centavos, posted_on, posted_by, posted_at, self_posted)
  values ('PSC-999998', pg_temp.p('r20'), pg_temp.p('p20'), pg_temp.m('b'), 30000,
    (now() at time zone 'Asia/Manila')::date, '53111111-1111-4111-8111-111111111111', now(), false)$$,
  '23505', null, 'a duplicate credit for the same member and batch is impossible (unique)');
select set_config('app.profit_share_post', '', true);

-- ===========================================================================
-- Savings integration (D9 + D23)
-- ===========================================================================
select is((select row(t.total_contributions_centavos, t.total_withdrawals_centavos,
                      t.total_profit_share_credits_centavos, t.total_savings_centavos)::text
             from public.member_contribution_totals t where t.member_id = pg_temp.m('d')),
  row(100000::numeric, 0::numeric, 10000::numeric, 110000::numeric)::text,
  'D totals: contributions 100,000 (unchanged), credits 10,000, savings 110,000');
select is((select t.total_savings_centavos from public.member_contribution_totals t
            where t.member_id = pg_temp.m('a')), 660001::numeric, 'A savings include the credit');
select is(public.member_savings_centavos(pg_temp.m('d')), 110000::numeric,
  'member_savings_centavos includes the credit');
select is(pg_temp.savings_metric(), (select n + 100001 from _n where k = 'savings_before'),
  'dashboard Total Savings increased by exactly the credits');
select is(pg_temp.savings_metric(),
  (select coalesce(sum(c.amount_centavos::numeric
            * case c.kind when 'contribution' then 1 else -1 end
            * case when c.reverses_contribution_id is null then 1 else -1 end), 0)
     from public.contributions c where c.status = 'verified')
  + (select coalesce(sum(k.amount_centavos::numeric
            * case when k.reverses_credit_id is null then 1 else -1 end), 0)
       from public.profit_share_credits k),
  'dashboard Total Savings = contributions − withdrawals + net credits (independent sum)');
select is(public.profit_eligible_units(pg_temp.m('a'), 'savings_balance_at_cutoff', '2000-01-01',
            '2999-12-31'), (select n from _n where k = 'units_a_before'),
  'eligible base (balance) excludes credits even with a cutoff after the posting');
select is(public.profit_eligible_units(pg_temp.m('a'), 'average_daily_balance', '2026-01-01',
            '2027-12-31'), (select n from _n where k = 'adb_a_before'),
  'eligible base (average daily balance) excludes credits');
set local role authenticated;
select pg_temp.as_admin();
select is(public.eligible_contribution(pg_temp.m('a'), pg_temp.p('p27'))::text, '600000',
  'next-year eligible contribution of A excludes the 60,001 credit');
select lives_ok($$select pg_temp.c('d', (now() at time zone 'Asia/Manila')::date, 105000, 'withdrawal')$$,
  'D withdraws 105,000 (draws on the credit) through a normal withdrawal');
reset role;
select is(public.member_savings_centavos(pg_temp.m('d')), 5000::numeric,
  'D savings after the withdrawal: 110,000 − 105,000');

-- ===========================================================================
-- Reversal (correction)
-- ===========================================================================
create function pg_temp.credit_of(p_m text) returns uuid language sql stable as $$
  select k.id from public.profit_share_credits k
   where k.run_id = pg_temp.p('r20') and k.member_id = pg_temp.m(p_m)
     and k.reverses_credit_id is null;
$$;
grant execute on function pg_temp.credit_of(text) to authenticated;
set local role authenticated;
select pg_temp.as_admin();
select throws_ok($$select public.reverse_profit_share_credit(pg_temp.credit_of('d'), 'Fake')$$,
  '22023', null, 'D9: a reversal cannot push savings below zero (5,000 < 10,000)');
select throws_ok($$select public.reverse_profit_share_credit(pg_temp.credit_of('b'), '   ')$$,
  '22023', null, 'a reversal requires a reason');
insert into _ids values ('rev_b',
  public.reverse_profit_share_credit(pg_temp.credit_of('b'), 'Fake correction'));
reset role;
select is((select row(k.amount_centavos, k.reverses_credit_id = pg_temp.credit_of('b'), k.reason,
                      k.run_id = pg_temp.p('r20'), k.member_id = pg_temp.m('b'), k.self_posted)::text
             from public.profit_share_credits k where k.id = pg_temp.p('rev_b')),
  row(30000::bigint, true, 'Fake correction', true, true, false)::text,
  'the reversal mirrors the original (same amount, batch, member) with its reason');
select is((select row(t.total_profit_share_credits_centavos, t.total_savings_centavos)::text
             from public.member_contribution_totals t where t.member_id = pg_temp.m('b')),
  row(0::numeric, 300000::numeric)::text, 'B: the reversal nets the credit out');
select is(pg_temp.savings_metric(), (select n + 100001 - 30000 - 105000 from _n where k = 'savings_before'),
  'dashboard Total Savings reflects the credit reversal and the withdrawal');
select is((select row(k.amount_centavos, k.reverses_credit_id, k.reason)::text
             from public.profit_share_credits k where k.id = pg_temp.credit_of('b')),
  row(30000::bigint, null::uuid, null::text)::text, 'the original credit is unchanged');
select is((select status from public.profit_share_runs where id = pg_temp.p('r20')), 'posted',
  'the posted batch stays posted');
set local role authenticated;
select pg_temp.as_admin();
select throws_ok($$select public.reverse_profit_share_credit(pg_temp.credit_of('b'), 'again')$$,
  '55000', null, 'a credit is reversed at most once');
select throws_ok($$select public.reverse_profit_share_credit(pg_temp.p('rev_b'), 'again')$$,
  '55000', null, 'a reversal cannot be reversed');

-- ===========================================================================
-- Member / anon visibility
-- ===========================================================================
select pg_temp.as_b();
select is((select array_agg(k.amount_centavos order by k.reverses_credit_id nulls first)
             from public.profit_share_credits k),
  array[30000::bigint, 30000::bigint], 'member B sees only their own credit and its reversal');
select is((select array_agg(row(x.period_code, x.amount_centavos, x.eligible_amount, x.total_eligible,
                                x.weight, x.distributable_centavos, x.rounding_adjustment_centavos,
                                x.final_share_centavos, x.reverses_credit_id is null)::text
                            order by x.reverses_credit_id nulls first)
             from public.my_profit_share_credits() x),
  array[row('PP-2020', '30000', '300000', '1000000', '0.3', '100001', '0', '30000', true)::text,
        row('PP-2020', '30000', '300000', '1000000', '0.3', '100001', '0', '30000', false)::text],
  'my_profit_share_credits: own rows with the D20 breakdown (weight 30%)');
select is((select t.total_profit_share_credits_centavos from public.member_contribution_totals t),
  0::numeric, 'member B reads only their own totals row (credits net 0)');
select throws_ok($$select public.reverse_profit_share_credit(pg_temp.credit_of('b'), 'x')$$,
  '42501', null, 'a member cannot reverse credits');
select throws_ok($$insert into public.profit_share_credits (credit_code) values ('PSC-1')$$,
  '42501', null, 'a member cannot insert credits');
select pg_temp.as_d();
select is((select array_agg(m.member_code || ':' || k.amount_centavos)
             from public.profit_share_credits k join public.members m on m.id = k.member_id),
  array['PTD-9800004:10000'], 'member D sees only their own credit');
select is((select count(*) from public.my_profit_share_credits()), 1::bigint,
  'member D: one own row in my_profit_share_credits');
reset role;
set local role anon;
set local request.jwt.claims = '';
select throws_ok($$select * from public.profit_share_credits$$, '42501', null,
  'anon cannot read credits');
select throws_ok($$select * from public.my_profit_share_credits()$$, '42501', null,
  'anon cannot call my_profit_share_credits');
reset role;

-- ===========================================================================
-- Stale books after approval → refused → withdraw approval → recalc → approve → post
-- ===========================================================================
set local role authenticated;
select pg_temp.as_admin();
select public.approve_net_profit(pg_temp.p('p21'), 50000, 'Fake: audited figure');
select public.approve_reserve(pg_temp.p('p21'), 'fixed', '0');
insert into _ids values ('r21a', public.calculate_profit_shares(pg_temp.p('p21')));
select is((select array_agg(l.member_code || ':' || l.eligible_units || ':' || l.final_share_centavos
                            order by l.member_code)
             from public.profit_share_lines l
            where l.run_id = pg_temp.p('r21a') and l.member_code like 'PT%-98%'),
  array['PTA-9800001:600000:30000', 'PTB-9800002:300000:15000', 'PTC-9800003:0:0',
        'PTD-9800004:100000:5000'],
  'next-period calculation uses contributions only (credits never in the eligible base)');
select public.approve_profit_share_run(pg_temp.p('r21a'));
select pg_temp.c('c', '2021-06-01', 1000);
select throws_ok($$select * from public.post_profit_share_distribution(pg_temp.p('r21a'), 'PP-2021')$$,
  '55000', 'books changed since calculation — the approved distribution of PP-2021 cannot be posted (run 1)',
  'stale books refuse posting');
select is((select count(*) from public.profit_share_credits k where k.period_id = pg_temp.p('p21')),
  0::bigint, 'the refused posting wrote nothing');
select throws_ok($$select public.supersede_approved_profit_share_run(pg_temp.p('r21a'), ' ')$$,
  '22023', null, 'withdrawing an approval requires a reason');
select is(public.supersede_approved_profit_share_run(pg_temp.p('r21a'), 'Fake: late contribution'),
  true, 'approval withdrawn (D18 self flag: A had a share)');
reset role;
select is((select row(r.status, r.superseded_by, r.supersede_reason, r.supersede_self_approved,
                      r.approved_by is not null, r.superseded_at = now())::text
             from public.profit_share_runs r where r.id = pg_temp.p('r21a')),
  row('superseded', '53111111-1111-4111-8111-111111111111'::uuid, 'Fake: late contribution',
      true, true, true)::text,
  'the withdrawn run is kept: superseded with who / why, approval details preserved');
select is((select count(*) from public.profit_share_lines where run_id = pg_temp.p('r21a')),
  (select member_count::bigint from public.profit_share_runs where id = pg_temp.p('r21a')),
  'the withdrawn run keeps its lines');
select is((select status::text from public.profit_sharing_periods where id = pg_temp.p('p21')),
  'reserve_approved', 'the period returns to reserve_approved');
select throws_ok($$update public.profit_share_runs set supersede_reason = 'x' where id = pg_temp.p('r21a')$$,
  '42501', null, 'the withdrawn run is immutable (owner)');
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('r21b', public.calculate_profit_shares(pg_temp.p('p21')));
select is((select row(r.run_no, r.status)::text from public.profit_share_runs r
            where r.id = pg_temp.p('r21b')),
  row(2, 'preliminary')::text, 'recalculation creates run #2');
select public.approve_profit_share_run(pg_temp.p('r21b'));
select is((select row(x.status, x.already_posted, x.credit_count, x.total_credited_centavos)::text
             from public.post_profit_share_distribution(pg_temp.p('r21b'), 'PP-2021') x),
  row('posted', false, 4, '50000')::text, 'the recalculated, re-approved run posts');
select is(pg_temp.credits(pg_temp.p('r21b')),
  array['PTA-9800001:29970', 'PTB-9800002:14985', 'PTC-9800003:50', 'PTD-9800004:4995'],
  'run #2 credits: exact largest-remainder shares (C +1)');
select throws_ok($$select public.supersede_approved_profit_share_run(pg_temp.p('r21b'), 'Fake')$$,
  '55000', null, 'the posted run #2 cannot be superseded');
reset role;

-- ===========================================================================
-- Audit
-- ===========================================================================
select is((select count(*) from public.audit_logs a
            where a.table_name = 'public.profit_share_credits' and a.action = 'INSERT'),
  (select count(*) from public.profit_share_credits), 'every credit / reversal insert is audited');
select is((select count(*) from public.audit_logs a
            where a.table_name = 'public.profit_share_runs' and a.action = 'UPDATE'
              and a.record_id = pg_temp.p('r20')::text and a.new_data ->> 'status' = 'posted'
              and a.actor_id = '53111111-1111-4111-8111-111111111111'),
  1::bigint, 'the posting is audited with the posting admin');
select is((select count(*) from public.audit_logs a
            where a.table_name = 'public.profit_share_runs' and a.action = 'UPDATE'
              and a.record_id = pg_temp.p('r21a')::text
              and a.new_data ->> 'status' = 'superseded'
              and a.new_data ->> 'supersede_reason' = 'Fake: late contribution'),
  1::bigint, 'the withdrawn approval is audited with its reason');
select is((select count(*) from public.audit_logs a
            where a.table_name = 'public.profit_sharing_periods' and a.action = 'UPDATE'
              and a.record_id = pg_temp.p('p21')::text
              and a.old_data ->> 'status' = 'approved'
              and a.new_data ->> 'status' = 'reserve_approved'),
  1::bigint, 'the period return to reserve_approved is audited');

select * from finish();
rollback;
