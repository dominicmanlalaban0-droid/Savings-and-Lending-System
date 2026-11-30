-- S37b · Automatic reminders (D29 "Reminders", D30, D35; D19, D27): settings, the single source
-- reminder_items, the daily runner run_daily_reminders (stages, de-duplication, switches, lead
-- days, admin digest, zero financial effect), the read RPCs my_reminders / member_reminders and
-- the pg_cron job, and the D35 rules (reactivation, active-only digest, the three loan follow-up
-- notices). Every day is set explicitly with the test override app.manila_today_override
-- (honoured only for postgres sessions); the runner is called as the job would (no JWT).
-- Everything is rolled back.
--
-- Fixture: members A, B, C, D (inactive), E (suspended), L — all joined 2026-01-01, default D27
-- schedule (₱500 on the 15th and the last day of the month, grace 5 days), so items fall due on
-- 2026-02-15 (grace → 02-20) and 2026-02-28 (February's last day; grace → 03-05).
-- Loans L1, L2 of member L: ₱10,000 at 5 % / month (actual_days_in_month), term 3, released
-- 2026-01-15 → reminder dates 02-15, 03-15, 04-15. D19 obligation(02-15) = 52,419 centavos
-- (golden fixture F1). L2 pays ₱1,000 on 02-15 (covers it); L1 pays nothing.
begin;

select plan(144);

select set_config('app.manila_today_override', '2026-01-15', true);

-- ===========================================================================
-- Structure, settings, privileges
-- ===========================================================================
select has_function('public', 'reminder_items', array['date', 'uuid'],
  'reminder_items(date, uuid) exists (no include-inactive flag: the digest is active-only, D35)');
select has_function('public', 'run_daily_reminders', array['date'],
  'run_daily_reminders(date) exists');
select has_function('public', 'my_reminders', array[]::text[], 'my_reminders() exists');
select has_function('public', 'member_reminders', array['uuid'], 'member_reminders(uuid) exists');
select is((select row(reminders_enabled, contribution_reminders_enabled, loan_reminders_enabled,
                      admin_schedule_digest_enabled, contribution_lead_days, loan_lead_days,
                      reminder_timezone)::text
             from public.system_settings where id),
  '(t,t,t,t,3,3,Asia/Manila)', 'settings defaults: all switches on, lead days 3, Asia/Manila');
select ok((select bool_and(has_column_privilege('authenticated', 'public.system_settings', c, 'update'))
             from unnest(array['reminders_enabled', 'contribution_reminders_enabled',
               'loan_reminders_enabled', 'admin_schedule_digest_enabled',
               'contribution_lead_days', 'loan_lead_days']) c)
  and not has_column_privilege('authenticated', 'public.system_settings', 'reminder_timezone', 'update')
  and not has_column_privilege('anon', 'public.system_settings', 'loan_lead_days', 'update'),
  'admins edit the reminder settings through column grants (RLS: admin only); time zone fixed');
select throws_ok($$update public.system_settings set contribution_lead_days = 15 where id$$,
  '23514', null, 'contribution lead days limited to 0–14');
select throws_ok($$update public.system_settings set loan_lead_days = -1 where id$$,
  '23514', null, 'loan lead days limited to 0–14');
select throws_ok($$update public.system_settings set reminder_timezone = 'UTC' where id$$,
  '23514', null, 'reminder time zone is Asia/Manila only (no per-member time zones)');
select is((select count(*)::int
             from unnest(array['public.reminder_items(date, uuid)',
                               'public.run_daily_reminders(date)',
                               'public.reminder_status_label(text)',
                               'public.reminder_days(integer)']) f,
                  unnest(array['anon', 'authenticated', 'service_role', 'public']) r
            where r <> 'public' and has_function_privilege(r, f, 'execute')),
  0, 'runner, source and text helpers are not executable by any API role');
select ok(has_function_privilege('authenticated', 'public.my_reminders()', 'execute')
  and has_function_privilege('authenticated', 'public.member_reminders(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.my_reminders()', 'execute')
  and not has_function_privilege('anon', 'public.member_reminders(uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.my_reminders()', 'execute'),
  'read RPCs: authenticated only');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.oid in ('public.reminder_items(date, uuid)'::regprocedure,
                            'public.run_daily_reminders(date)'::regprocedure,
                            'public.my_reminders()'::regprocedure,
                            'public.member_reminders(uuid)'::regprocedure)),
  'reminder functions are SECURITY DEFINER with an empty search_path');
select is((select count(*)::int from pg_proc p
            where p.oid in ('public.reminder_items(date, uuid)'::regprocedure,
                            'public.run_daily_reminders(date)'::regprocedure,
                            'public.my_reminders()'::regprocedure,
                            'public.member_reminders(uuid)'::regprocedure)
              and (p.prosrc ~* '(insert\s+into|update\s+public|delete\s+from|truncate)'
                   or p.prosrc ~* 'perform\s+public\.(record|verify|approve|post|release|reverse|calculate|reject|evaluate|adjust)')),
  0, 'reminder functions write nothing themselves (notifications only via notify helpers)');
select ok(not exists (select 1 from pg_available_extensions
                       where name = 'pg_cron' and installed_version is not null)
  or exists (select 1 from cron.job where jobname = 'reminders-daily'
               and schedule = '15 16 * * *'
               and command = 'select public.run_daily_reminders()'),
  'pg_cron (when installed): job reminders-daily at 16:15 UTC = 00:15 Asia/Manila');
select throws_ok($$select * from public.run_daily_reminders('2026-01-16')$$, '22023', null,
  'the runner only runs for Manila today');
-- D35(1) status history: internal, append-only, audited, written by a definer trigger.
select has_table('public', 'member_reactivations', 'member_reactivations exists');
select ok((select relrowsecurity from pg_class where oid = 'public.member_reactivations'::regclass),
  'RLS enabled on member_reactivations');
select is((select count(*)::int
             from unnest(array['anon', 'authenticated', 'service_role']) r,
                  unnest(array['select', 'insert', 'update', 'delete']) pr
            where has_table_privilege(r, 'public.member_reactivations', pr)),
  0, 'member_reactivations: no API privileges');
select ok(exists (select 1 from pg_trigger t where t.tgrelid = 'public.member_reactivations'::regclass
                    and t.tgfoid = 'audit.log_change()'::regprocedure),
  'member_reactivations is audited');
select ok((select p.prosecdef and p.proconfig @> array['search_path=""'] from pg_proc p
            where p.oid = 'public.members_record_reactivation()'::regprocedure)
  and exists (select 1 from pg_trigger t where t.tgrelid = 'public.members'::regclass
                and t.tgname = 'members_record_reactivation'),
  'members_record_reactivation: SECURITY DEFINER trigger on members (empty search_path)');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select on _ids to authenticated, anon;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('5d111111-1111-4111-8111-111111111111', 'rm.admin@example.test'),
  ('5d222222-2222-4222-8222-222222222222', 'rm.a@example.test'),
  ('5d333333-3333-4333-8333-333333333333', 'rm.b@example.test'),
  ('5d444444-4444-4444-8444-444444444444', 'rm.c@example.test'),
  ('5d555555-5555-4555-8555-555555555555', 'rm.d@example.test'),
  ('5d666666-6666-4666-8666-666666666666', 'rm.e@example.test'),
  ('5d777777-7777-4777-8777-777777777777', 'rm.l@example.test');
update public.profiles set role = 'admin' where id = '5d111111-1111-4111-8111-111111111111';
insert into public.members (id, full_name, status, date_joined) values
  ('5da00000-0000-4000-8000-00000000000a', 'Fake RM Alpha', 'active', '2026-01-01'),
  ('5da00000-0000-4000-8000-00000000000b', 'Fake RM Bravo', 'active', '2026-01-01'),
  ('5da00000-0000-4000-8000-00000000000c', 'Fake RM Charlie', 'active', '2026-01-01'),
  ('5da00000-0000-4000-8000-00000000000d', 'Fake RM Delta', 'inactive', '2026-01-01'),
  ('5da00000-0000-4000-8000-00000000000e', 'Fake RM Echo', 'suspended', '2026-01-01'),
  ('5da00000-0000-4000-8000-00000000000f', 'Fake RM Lima', 'active', '2026-01-01'),
  ('5da00000-0000-4000-8000-000000000010', 'Fake RM Admin Person', 'active', '2026-01-01');
update public.profiles set linked_member_id = '5da00000-0000-4000-8000-000000000010'
 where id = '5d111111-1111-4111-8111-111111111111';
update public.profiles p set member_id = v.m
  from (values ('5d222222-2222-4222-8222-222222222222'::uuid, '5da00000-0000-4000-8000-00000000000a'::uuid),
               ('5d333333-3333-4333-8333-333333333333', '5da00000-0000-4000-8000-00000000000b'),
               ('5d444444-4444-4444-8444-444444444444', '5da00000-0000-4000-8000-00000000000c'),
               ('5d555555-5555-4555-8555-555555555555', '5da00000-0000-4000-8000-00000000000d'),
               ('5d666666-6666-4666-8666-666666666666', '5da00000-0000-4000-8000-00000000000e'),
               ('5d777777-7777-4777-8777-777777777777', '5da00000-0000-4000-8000-00000000000f'))
       as v(p, m)
 where p.id = v.p;
insert into public.financial_accounts (id, name, type) values
  ('5df00000-0000-4000-8000-000000000001', 'Fake RM Cash', 'cash');
insert into public.financial_transactions (
  txn_date, txn_type, direction, amount_centavos, account_id, description, recorded_by,
  approval_status, approved_by, approved_at
) values (date '2020-01-01', 'deposit', 'in', 100000000, '5df00000-0000-4000-8000-000000000001',
  'Fake opening balance', '5d111111-1111-4111-8111-111111111111', 'approved',
  '5d111111-1111-4111-8111-111111111111', now());

set local role authenticated;
set local request.jwt.claims = '{"sub":"5d111111-1111-4111-8111-111111111111","role":"authenticated"}';
create temporary table _loans on commit drop as
select k, public.admin_create_loan_application('5da00000-0000-4000-8000-00000000000f',
         1000000, 3, 'Fake reminder loan') as id
  from (values ('L1'), ('L2')) v(k);
reset role;
set local request.jwt.claims = '';
insert into _ids select k, id from _loans;
update public.loans
   set status = 'approved', principal_centavos = a.requested_amount_centavos,
       monthly_rate_percent = 5, day_count_convention = 'actual_days_in_month',
       term_months = a.requested_term_months,
       reviewed_by = '5d111111-1111-4111-8111-111111111111',
       reviewed_at = timestamptz '2026-01-10 09:00:00+08'
  from _ids i, public.loan_applications a
 where public.loans.id = i.id and a.id = public.loans.application_id;
set local role authenticated;
set local request.jwt.claims = '{"sub":"5d111111-1111-4111-8111-111111111111","role":"authenticated"}';
select count(public.release_loan(i.id, '5df00000-0000-4000-8000-000000000001', date '2026-01-15'))
  from _ids i where i.k in ('L1', 'L2');
reset role;
set local request.jwt.claims = '';

-- Helpers (temporary; dropped at rollback).
create function pg_temp.p(pk text) returns uuid language sql stable as $$
  select id from _ids where _ids.k = pk;
$$;
grant execute on function pg_temp.p(text) to authenticated, anon;
create function pg_temp.day(d text) returns void language sql as $$
  select set_config('app.manila_today_override', d, true);
$$;
create function pg_temp.run() returns integer language sql as $$
  select r.member_notifications from public.run_daily_reminders() r;
$$;
create function pg_temp.mid(k text) returns uuid language sql immutable as $$
  select ('5da00000-0000-4000-8000-00000000000' || lower(k))::uuid;
$$;
create function pg_temp.pid(k text) returns uuid language sql immutable as $$
  select case k when 'A' then '5d222222-2222-4222-8222-222222222222'
                when 'B' then '5d333333-3333-4333-8333-333333333333'
                when 'C' then '5d444444-4444-4444-8444-444444444444'
                when 'D' then '5d555555-5555-4555-8555-555555555555'
                when 'E' then '5d666666-6666-4666-8666-666666666666'
                when 'L' then '5d777777-7777-4777-8777-777777777777'
                when 'admin' then '5d111111-1111-4111-8111-111111111111' end::uuid;
$$;
-- Schedule item id of member k due on d (generated by the runner).
create function pg_temp.item(k text, d date) returns uuid language sql stable as $$
  select id from public.contribution_schedule_items
   where member_id = pg_temp.mid(k) and due_date = d;
$$;
create function pg_temp.ck(k text, d date, stage text) returns text language sql stable as $$
  select 'contrib_reminder:' || pg_temp.item(k, d) || ':' || stage;
$$;
create function pg_temp.lk(loan text, d text, stage text) returns text language sql stable as $$
  select 'loan_reminder:' || pg_temp.p(loan) || ':' || d || ':' || stage;
$$;
create function pg_temp.n(who text, key text) returns integer language sql stable as $$
  select count(*)::int from public.notifications
   where recipient_profile_id = pg_temp.pid(who) and event_key = key;
$$;
create function pg_temp.body(who text, key text) returns text language sql stable as $$
  select body from public.notifications
   where recipient_profile_id = pg_temp.pid(who) and event_key = key;
$$;
create function pg_temp.meta(who text, key text) returns text language sql stable as $$
  select concat_ws('|', audience, category, severity, link_path, entity_ref, status_label)
    from public.notifications where recipient_profile_id = pg_temp.pid(who) and event_key = key;
$$;
-- All contribution reminders of a member / of one item.
create function pg_temp.creminders(who text) returns integer language sql stable as $$
  select count(*)::int from public.notifications
   where recipient_profile_id = pg_temp.pid(who) and event_key like 'contrib_reminder:%';
$$;
create function pg_temp.citem(k text, d date) returns integer language sql stable as $$
  select count(*)::int from public.notifications
   where recipient_profile_id = pg_temp.pid(k)
     and event_key like 'contrib_reminder:' || pg_temp.item(k, d) || ':%';
$$;
create function pg_temp.reminders_total() returns integer language sql stable as $$
  select count(*)::int from public.notifications
   where event_key ~ '^(contrib_reminder|loan_reminder|admin_schedule_digest):';
$$;
-- loan_quote as the admin (the RPC checks the caller).
create function pg_temp.quote(loan text, d date) returns record language plpgsql as $$
declare v record;
begin
  perform set_config('request.jwt.claims',
    '{"sub":"5d111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
  select q.principal_outstanding_centavos, q.unpaid_interest_total_centavos, q.payoff_centavos
    into v from public.loan_quote(pg_temp.p(loan), d) q;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.peso(c bigint) returns text language sql immutable as $$
  select public.notification_peso(c);
$$;
create function pg_temp.snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'totals', (select jsonb_agg(to_jsonb(t) order by t.member_id) from public.member_contribution_totals t),
    'balances', (select jsonb_agg(to_jsonb(b) order by b.account_id) from public.account_balances b),
    'ledger', (select jsonb_agg(to_jsonb(f) order by f.id) from public.financial_transactions f),
    'contributions', (select jsonb_agg(to_jsonb(c) order by c.id) from public.contributions c),
    'loans', (select jsonb_agg(to_jsonb(l) order by l.id) from public.loans l),
    'loan_state', (select jsonb_agg(to_jsonb(s) order by s.loan_id) from public.loan_state s),
    'repayments', (select jsonb_agg(to_jsonb(r) order by r.id) from public.loan_repayments r),
    'allocations', (select jsonb_agg(to_jsonb(a) order by a.id) from public.contribution_schedule_allocations a),
    'loan_balances', (select jsonb_agg(to_jsonb(b) order by b.loan_id) from public.loan_balances b),
    'evaluations', (select count(*) from public.loan_overdue_evaluations)
  );
$$;
create function pg_temp.contrib(k text, d date, amount bigint) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform set_config('request.jwt.claims',
    '{"sub":"5d111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
  v := public.record_contribution(pg_temp.mid(k), d, amount, 'cash',
    '5df00000-0000-4000-8000-000000000001');
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
-- my_reminders() as a member (API role).
create function pg_temp.as_member(who text) returns void language sql as $$
  select set_config('request.jwt.claims',
    format('{"sub":"%s","role":"authenticated"}', pg_temp.pid(who)), true);
$$;
grant execute on function pg_temp.as_member(text), pg_temp.pid(text), pg_temp.mid(text),
  pg_temp.item(text, date) to authenticated, anon;

select is((select count(*)::int from public.loans where id in (pg_temp.p('L1'), pg_temp.p('L2'))
             and status = 'active'), 2, 'fixture: L1 and L2 released on 2026-01-15');
-- Tracking items of the inactive (D) and suspended (E) members exist (admin schedule views
-- create them); the runner itself only generates them for active members.
do $$
begin
  perform public.ensure_contribution_schedule_internal(pg_temp.mid('D'), '2027-01-15');
  perform public.ensure_contribution_schedule_internal(pg_temp.mid('E'), '2027-01-15');
end;
$$;

-- ===========================================================================
-- 2026-02-12: lead stage (3 days before 02-15) for contributions and loans
-- ===========================================================================
select pg_temp.day('2026-02-12');
create temporary table _snap0 on commit drop as select pg_temp.snapshot() as s;
select ok(pg_temp.run() > 0, '02-12: the runner creates reminders');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-15', 'lead')), 1,
  'contribution lead notice 3 days before the due date');
select is(pg_temp.meta('A', pg_temp.ck('A', '2026-02-15', 'lead')),
  'member|schedules|info|/portal/contributions|SCH-20260215|Unpaid',
  'lead notice: schedules category, link, item ref, official status Unpaid');
select matches(pg_temp.body('A', pg_temp.ck('A', '2026-02-15', 'lead')),
  'contribution of ₱500\.00 is due on Feb 15, 2026\. Status: Unpaid; amount still due: ₱500\.00\. The grace period ends on Feb 20, 2026',
  'lead notice: amount, due date, status, grace end');
select is(pg_temp.n('L', pg_temp.lk('L1', '2026-02-15', 'lead')), 1,
  'loan lead notice 3 days before the reminder date');
select is((select row(r.principal_outstanding_centavos, r.accrued_interest_centavos,
                      r.total_outstanding_centavos, r.amount_due_centavos)::text
             from public.reminder_items('2026-02-12', pg_temp.mid('F')) r
            where r.entity_id = pg_temp.p('L1')),
  (select row(b.principal_outstanding_centavos, q.unpaid_interest_total_centavos,
              q.payoff_centavos, d.unpaid_interest_total_centavos)::text
     from public.loan_balances b,
          pg_temp.quote('L1', '2026-02-12') as q(principal_outstanding_centavos bigint,
            unpaid_interest_total_centavos bigint, payoff_centavos bigint),
          pg_temp.quote('L1', '2026-02-15') as d(principal_outstanding_centavos bigint,
            unpaid_interest_total_centavos bigint, payoff_centavos bigint)
    where b.loan_id = pg_temp.p('L1')),
  'loan row: principal = loan_balances, interest/total = loan_quote(today), due = quote(date)');
select is((select r.amount_due_centavos from public.reminder_items('2026-02-12', pg_temp.mid('F')) r
            where r.entity_id = pg_temp.p('L1')),
  public.loan_interest_obligation(pg_temp.p('L1'), '2026-02-15'),
  'amount due by the reminder date = the D19 obligation (52,419 golden F1)');
select matches(pg_temp.body('L', pg_temp.lk('L1', '2026-02-15', 'lead')),
  '^Loan LN-\d+ reminder date: Feb 15, 2026\. Amount due by then: ₱524\.19\. Outstanding principal: ₱10,000\.00; accrued interest to Feb 12, 2026: ₱[0-9.,]+; total outstanding: ₱10,[0-9.,]+\.$',
  'loan lead notice: ref, date, amount due, principal, accrued interest, total outstanding');
select is(pg_temp.meta('L', pg_temp.lk('L1', '2026-02-15', 'lead')),
  'member|loans|info|/portal/loans/' || pg_temp.p('L1') || '|'
    || (select loan_code from public.loans where id = pg_temp.p('L1')) || '|Active',
  'loan lead notice: loans category, link to the loan, loan code');
select is(pg_temp.creminders('D') + pg_temp.creminders('E'), 0,
  'inactive and suspended members get no contribution reminders (D30)');
select is((select s from _snap0), pg_temp.snapshot(),
  'zero financial effect: balances, ledger, contributions, allocations, loans, loan_state unchanged');

-- ===========================================================================
-- 2026-02-15: due today; re-run same day → no duplicates; L2 then covers its obligation
-- ===========================================================================
select pg_temp.day('2026-02-15');
select ok(pg_temp.run() > 0, '02-15: reminders created');
select is(pg_temp.run(), 0, 're-running the same day creates nothing');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-15', 'due_today')), 1, 'due-today notice');
select is(pg_temp.meta('A', pg_temp.ck('A', '2026-02-15', 'due_today')),
  'member|schedules|action|/portal/contributions|SCH-20260215|Unpaid', 'due-today: action');
select matches(pg_temp.body('A', pg_temp.ck('A', '2026-02-15', 'due_today')),
  'is due today \(Feb 15, 2026\)\. Status: Unpaid; amount still due: ₱500\.00\. It can still be paid until the grace period ends on Feb 20, 2026',
  'due-today wording');
select is(pg_temp.n('L', pg_temp.lk('L1', '2026-02-15', 'due_today'))
          + pg_temp.n('L', pg_temp.lk('L2', '2026-02-15', 'due_today')), 2,
  'loan notices on the reminder date (both loans)');
select is((select count(*)::int from public.reminder_items('2026-02-15', null) r
            where r.member_id = pg_temp.mid('A') and r.kind = 'contribution'
              and r.due_date = '2026-02-15' and r.reminder_status = 'due_today'
              and r.days_to_due = 0 and r.stage = 'due_today'), 1,
  'source: reminder_status due_today, 0 days to due');

select lives_ok($$select pg_temp.quote('L2', '2026-02-15')$$, 'quote helper works');
set local role authenticated;
set local request.jwt.claims = '{"sub":"5d111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok($$select public.record_loan_repayment(pg_temp.p('L2'), 100000, '2026-02-15', 'cash',
    '5df00000-0000-4000-8000-000000000001')$$, 'L2 pays ₱1,000 on the reminder date');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- 2026-02-16: first grace day; covered obligation → no after-date notice
-- ===========================================================================
select pg_temp.day('2026-02-16');
select ok(pg_temp.run() > 0, '02-16: reminders created');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-15', 'grace')), 1, 'grace notice (first day)');
select matches(pg_temp.body('A', pg_temp.ck('A', '2026-02-15', 'grace')),
  'due on Feb 15, 2026 is not fully paid\. Status: Unpaid; amount still due: ₱500\.00\. The grace period ends on Feb 20, 2026 \(5 days left\)\. After that the item becomes Overdue and can no longer be paid\.',
  'grace wording: remaining days and the expiry warning');
select is((select r.days_left_in_grace from public.reminder_items('2026-02-16', pg_temp.mid('A')) r
            where r.due_date = '2026-02-15'), 4, 'source: days left in grace after today');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-15', 'due_today')), 1,
  'next day: the due-today notice is not duplicated');
select is(pg_temp.n('L', pg_temp.lk('L1', '2026-02-15', 'grace')), 1,
  'loan after-date notice while the obligation is not covered');
select matches(pg_temp.body('L', pg_temp.lk('L1', '2026-02-15', 'grace')),
  'reminder date: Feb 15, 2026\. The amount due for that date is not yet covered\. Amount due: ₱524\.19, by Feb 20, 2026',
  'loan after-date: amount due = D19 shortfall, grace end');
select is((select count(*)::int from public.notifications
            where event_key like 'loan_reminder:' || pg_temp.p('L2') || ':2026-02-15:%'
              and event_key not like '%:lead' and event_key not like '%:due_today'), 0,
  'covered obligation (L2) → no after-date notice');
select is((select count(*)::int from public.reminder_items('2026-02-16', null) r
            where r.entity_id = pg_temp.p('L2') and r.due_date = '2026-02-15'), 0,
  'covered obligation → no after-date row in the source');

-- ===========================================================================
-- 2026-02-20: last grace day; 2026-02-21: overdue + admin digest
-- ===========================================================================
select pg_temp.day('2026-02-20');
select ok(pg_temp.run() > 0, '02-20: reminders created');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-15', 'grace_last_day')), 1,
  'grace day 5: "last day" notice');
select matches(pg_temp.body('A', pg_temp.ck('A', '2026-02-15', 'grace_last_day')),
  '^Today \(Feb 20, 2026\) is the last day of the grace period for your contribution due on Feb 15, 2026\.',
  'last-day wording');
select is(pg_temp.n('L', pg_temp.lk('L1', '2026-02-15', 'grace_last_day')), 1,
  'loan: last grace day notice');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-15', 'grace')), 1, 'grace notice not repeated');

select pg_temp.day('2026-02-21');
create temporary table _snap1 on commit drop as select pg_temp.snapshot() as s;
select ok(pg_temp.run() > 0, '02-21: reminders created');
select is((select s from _snap1), pg_temp.snapshot(), '02-21 run: zero financial effect');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-15', 'overdue')), 1,
  'after the grace period: overdue notice');
select is(pg_temp.meta('A', pg_temp.ck('A', '2026-02-15', 'overdue')),
  'member|schedules|info|/portal/contributions|SCH-20260215|Overdue',
  'overdue notice: official status Overdue (info — nothing to pay on this item)');
select matches(pg_temp.body('A', pg_temp.ck('A', '2026-02-15', 'overdue')),
  'This item can no longer be paid and stays on your record as Overdue\. Your next contribution payment will be applied to your next eligible schedule item\.',
  'overdue notice: can no longer be paid; next payment → next eligible item');
select ok(pg_temp.body('A', pg_temp.ck('A', '2026-02-15', 'overdue'))
          !~* '(still be paid|pay (it|this|now)|please pay|amount still due)',
  'overdue notice never encourages paying the expired item');
select is((select official_status || '/' || reminder_status
             from public.reminder_items('2026-02-21', pg_temp.mid('A')) r
            where r.due_date = '2026-02-15'),
  (select status from public.contribution_schedule_item_details
    where id = pg_temp.item('A', '2026-02-15')) || '/overdue',
  'source: official status = contribution_schedule_item_details.status');
select is(pg_temp.n('L', pg_temp.lk('L1', '2026-02-15', 'overdue')), 1, 'loan overdue notice');
select matches(pg_temp.body('L', pg_temp.lk('L1', '2026-02-15', 'overdue')),
  'Amount due now: ' || replace(pg_temp.peso((select interest_shortfall_centavos
     from public.loan_overdue_assess(pg_temp.p('L1'), '2026-02-21'))), '.', '\.'),
  'loan overdue: amount due = D19 interest shortfall (loan_overdue_assess)');
select matches(pg_temp.body('admin', 'admin_schedule_digest:2026-02-21'),
  format('due within 3 days \(incl\. today\): %s\. In grace period: %s\. Newly overdue \(grace ended yesterday\): %s\. Loans with an uncovered amount due after a reminder date: %s\.',
    (select count(*) from public.contribution_schedule_item_details d
      join public.members m on m.id = d.member_id and m.status = 'active'
      where d.amount_allocated_centavos < d.amount_due_centavos
        and d.due_date between '2026-02-21' and '2026-02-24'),
    (select count(*) from public.contribution_schedule_item_details d
      join public.members m on m.id = d.member_id and m.status = 'active'
      where d.amount_allocated_centavos < d.amount_due_centavos
        and d.due_date < '2026-02-21' and d.grace_until >= '2026-02-21'),
    (select count(*) from public.contribution_schedule_item_details d
      join public.members m on m.id = d.member_id and m.status = 'active'
      where d.status = 'overdue' and d.grace_until = '2026-02-20'),
    (select count(*) from public.loans l
      where l.status in ('active', 'partially_paid', 'overdue', 'released')
        and exists (select 1 from public.loan_state s where s.loan_id = l.id)
        and (select o.interest_shortfall_centavos from public.loan_overdue_assess(l.id, '2026-02-21') o) > 0)),
  'admin digest: counts of items due soon / in grace / newly overdue (ACTIVE members, D35) and loans');
select is((select count(*)::int from public.contribution_schedule_item_details d
            where d.status = 'overdue' and d.grace_until = '2026-02-20'
              and d.member_id in (pg_temp.mid('D'), pg_temp.mid('E'))), 2,
  'fixture: the inactive and suspended members also have items that became overdue today');
select ok(pg_temp.body('admin', 'admin_schedule_digest:2026-02-21') !~
    format('Newly overdue \(grace ended yesterday\): %s\.',
      (select count(*) from public.contribution_schedule_item_details d
        where d.status = 'overdue' and d.grace_until = '2026-02-20')),
  'digest excludes the inactive/suspended members'' items (all-members count is not used, D35)');
select is(pg_temp.meta('admin', 'admin_schedule_digest:2026-02-21'),
  'admin|schedules|info|/admin/contributions|Daily digest', 'digest metadata');
select is((select count(*)::int from public.notifications
            where event_key = 'admin_schedule_digest:2026-02-21'),
  (select count(*)::int from public.profiles p join auth.users u on u.id = p.id
    where p.role = 'admin' and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= now())),
  'one digest per active admin');
select is(pg_temp.run(), 0, 're-run: no duplicate stage notices');
select is((select count(*)::int from public.notifications
            where event_key = 'admin_schedule_digest:2026-02-21'
              and recipient_profile_id = pg_temp.pid('admin')), 1, 're-run: no duplicate digest');

select pg_temp.day('2026-02-22');
select lives_ok($$select pg_temp.run()$$, '02-22 run');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-15', 'overdue'))
          + pg_temp.n('L', pg_temp.lk('L1', '2026-02-15', 'overdue')), 2,
  'next day: overdue notices are not duplicated');

-- ===========================================================================
-- 2026-02-25: switches and lead days (Feb last-day item due 02-28)
-- ===========================================================================
select pg_temp.day('2026-02-25');
update public.system_settings set contribution_reminders_enabled = false where id;
select lives_ok($$select pg_temp.run()$$, 'run with contribution reminders off');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-28', 'lead')), 0,
  'contribution switch off → no contribution reminder');
update public.system_settings set contribution_reminders_enabled = true where id;
select ok(pg_temp.run() > 0, 'switch on again → the day''s reminders are created');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-28', 'lead')), 1,
  'February last-day item: lead notice on 02-25 (3 days before 02-28)');
select matches(pg_temp.body('A', pg_temp.ck('A', '2026-02-28', 'lead')), 'is due on Feb 28, 2026',
  'February item due on the last day of the month');
select is(pg_temp.n('B', pg_temp.ck('B', '2026-02-28', 'lead')), 1, 'B: lead notice too');

-- 2026-02-26: master switch off → nothing (no digest either); B pays the 02-28 item in advance.
select pg_temp.day('2026-02-26');
update public.system_settings set reminders_enabled = false where id;
create temporary table _before_off on commit drop as select pg_temp.reminders_total() as n;
select is((select row(member_notifications, admin_notifications)::text
             from public.run_daily_reminders()), '(0,0)', 'master switch off → runner does nothing');
select is(pg_temp.reminders_total(), (select n from _before_off), 'master switch off → no reminders');
update public.system_settings set reminders_enabled = true where id;
select ok(pg_temp.contrib('B', '2026-02-26', 50000) is not null, 'B pays ₱500 on 02-26');
select is((select status from public.contribution_schedule_item_details
            where id = pg_temp.item('B', '2026-02-28')), 'paid_in_advance',
  'B''s 02-28 item is Paid in Advance');

select pg_temp.day('2026-02-27');
select ok(pg_temp.contrib('C', '2026-02-27', 20000) is not null, 'C pays ₱200 on 02-27 (partial)');
select lives_ok($$select pg_temp.run()$$, '02-27 run');

-- ===========================================================================
-- 2026-02-28: Feb last-day due date; paid item stops; partial keeps reminding
-- ===========================================================================
select pg_temp.day('2026-02-28');
select ok(pg_temp.run() > 0, '02-28: reminders created');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-28', 'due_today')), 1,
  'February last-day item: due-today notice on 02-28');
select is(pg_temp.citem('B', '2026-02-28'), 1,
  'payment before the due date stops later stages (only the earlier lead notice exists)');
select is((select count(*)::int from public.reminder_items('2026-02-28', pg_temp.mid('B')) r
            where r.entity_id = pg_temp.item('B', '2026-02-28')), 0,
  'a fully paid item has no reminder row');
select is(pg_temp.meta('C', pg_temp.ck('C', '2026-02-28', 'due_today')),
  'member|schedules|action|/portal/contributions|SCH-20260228|Partially Paid',
  'partial payment: still reminded, official status Partially Paid');
select matches(pg_temp.body('C', pg_temp.ck('C', '2026-02-28', 'due_today')),
  'Status: Partially Paid \(₱200\.00 of ₱500\.00 already applied\); amount still due: ₱300\.00\.',
  'partial payment: reminder states the remaining amount');
select is(pg_temp.creminders('D') + pg_temp.creminders('E'), 0,
  'inactive / suspended: still no contribution reminders');

-- my_reminders as the members (API role).
set local role authenticated;
select pg_temp.as_member('C');
select is((select count(*)::int from public.my_reminders() r where r.member_id <> pg_temp.mid('C')),
  0, 'my_reminders: only the caller''s rows');
select is((select row(r.amount_due_centavos, r.official_status, r.reminder_status, r.days_to_due)::text
             from public.my_reminders() r where r.entity_id = pg_temp.item('C', '2026-02-28')),
  '(30000,partially_paid,due_today,0)', 'my_reminders: partial item with the remaining amount');
select ok((select bool_and(r.due_date >= coalesce(lag, r.due_date)) from (
             select r.due_date, lag(r.due_date) over () as lag from public.my_reminders() r) r),
  'my_reminders: nearest first (due date order)');
select pg_temp.as_member('E');
select is((select count(*)::int from public.my_reminders() r where r.kind = 'contribution'), 0,
  'suspended member: no contribution rows on the dashboard (D30)');
select pg_temp.as_member('L');
select is((select string_agg(r.entity_ref || ':' || r.due_date || ':' || r.reminder_status, ',' order by r.entity_ref, r.due_date)
             from public.my_reminders() r where r.kind = 'loan'),
  (select l1.loan_code || ':2026-02-15:overdue,' || l1.loan_code || ':2026-03-15:upcoming,'
          || l2.loan_code || ':2026-03-15:upcoming'
     from public.loans l1, public.loans l2 where l1.id = pg_temp.p('L1') and l2.id = pg_temp.p('L2')),
  'loan rows: L1 uncovered obligation + next date; L2 (covered) next date only');
select throws_ok($$select * from public.member_reminders(pg_temp.mid('A'))$$, '42501', null,
  'members cannot call member_reminders');
select pg_temp.as_member('admin');
select ok((select count(*) > 0 and bool_and(r.member_id = pg_temp.mid('A'))
             from public.member_reminders(pg_temp.mid('A')) r),
  'admin: member_reminders returns the member''s rows');
reset role;
set local request.jwt.claims = '';
set local role anon;
select throws_ok($$select * from public.my_reminders()$$, '42501', null,
  'anon cannot call my_reminders');
reset role;
set local role authenticated;
select pg_temp.as_member('admin');
select throws_ok($$select * from public.run_daily_reminders()$$, '42501', null,
  'API roles cannot execute the runner');
select throws_ok($$select * from public.reminder_items(public.manila_today())$$, '42501', null,
  'API roles cannot execute the source');
reset role;
set local request.jwt.claims = '';

-- ===========================================================================
-- 2026-03-01: reactivation; 2026-03-07: missed days → overdue only
-- ===========================================================================
select pg_temp.day('2026-03-01');
update public.members set status = 'active' where id = pg_temp.mid('D');
select ok(pg_temp.run() > 0, '03-01: reminders created');
select is(pg_temp.n('D', pg_temp.ck('D', '2026-02-28', 'grace')), 1,
  'reactivated member: reminders resume (grace notice for the still-eligible item)');
select is(pg_temp.creminders('D'), 1,
  'reactivated member: passed stages and long-expired items are not back-filled');
select is(pg_temp.creminders('E'), 0, 'suspended member: none');
select is((select string_agg(previous_status || '@' || reactivated_on, ',')
             from public.member_reactivations where member_id = pg_temp.mid('D')),
  'inactive@2026-03-01', 'reactivation recorded with Manila today and the previous status');
set local role authenticated;
select pg_temp.as_member('D');
select ok((select count(*) > 0 from public.my_reminders() r where r.kind = 'contribution'),
  'reactivated member: dashboard rows are back');
reset role;
set local request.jwt.claims = '';

-- No runs 03-02 … 03-06 (job down). 03-07: the 02-28 items ended their grace on 03-05.
-- E (suspended since before 02-28) is reactivated by the admin on 03-07, i.e. after that item
-- became overdue (D35(1)).
select pg_temp.day('2026-03-07');
set local role authenticated;
set local request.jwt.claims = '{"sub":"5d111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok($$update public.members set status = 'active' where id = pg_temp.mid('E')$$,
  'admin reactivates E through the API role');
reset role;
set local request.jwt.claims = '';
select is((select string_agg(previous_status || '@' || reactivated_on, ',')
             from public.member_reactivations where member_id = pg_temp.mid('E')),
  'suspended@2026-03-07', 'admin reactivation recorded by the definer trigger');
select throws_ok($$update public.member_reactivations set reactivated_on = '2026-01-01'$$,
  '42501', null, 'member_reactivations is append-only');
select ok(pg_temp.run() > 0, '03-07: reminders created');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-28', 'overdue')), 1,
  'missed days: the overdue notice is still sent once (always-active member still gets it)');
select is(pg_temp.n('E', pg_temp.ck('E', '2026-02-28', 'overdue')), 0,
  'D35: reactivated member gets no overdue notice for an item that expired while suspended');
select is(pg_temp.creminders('E'), 0, 'D35: reactivated E: no back-filled contribution notices');
select is((select count(*)::int from public.reminder_items('2026-03-07', pg_temp.mid('E')) r
            where r.kind = 'contribution' and r.grace_until < '2026-03-07'), 0,
  'D35: items that expired before the reactivation are not in the source');
select is((select string_agg(r.due_date || ':' || r.reminder_status, ',' order by r.due_date)
             from public.reminder_items('2026-03-07', pg_temp.mid('E')) r
            where r.kind = 'contribution'),
  '2026-03-15:upcoming,2026-03-31:upcoming',
  'D35: reactivated E: still-payable items remain (dashboard source)');
select is(pg_temp.n('D', pg_temp.ck('D', '2026-02-28', 'overdue')), 1,
  'D35: an item still in grace at reactivation (D, 03-01) gets its overdue notice when it expires');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-02-28', 'grace_last_day')), 0,
  'missed days: the missed last-day notice is not back-filled');
select is(pg_temp.citem('A', '2026-02-28'), 4,
  'A''s February last-day item: lead, due today, grace, overdue (no burst)');
select is((select string_agg(split_part(event_key, ':', 4), ',' order by split_part(event_key, ':', 4))
             from public.notifications
            where event_key like 'loan_reminder:' || pg_temp.p('L1') || ':2026-02-15:%'),
  'due_today,grace,grace_last_day,lead,overdue',
  'D35(3): loan 02-15 notices: lead, on the date, and exactly three follow-ups '
  '(day after, last grace day, overdue) — no others');

-- ===========================================================================
-- Lead-days settings (2026-03-10 / 03-12)
-- ===========================================================================
select pg_temp.day('2026-03-10');
update public.system_settings set loan_lead_days = 5 where id;
select lives_ok($$select pg_temp.run()$$, '03-10 run with loan lead days 5');
select is(pg_temp.n('L', pg_temp.lk('L1', '2026-03-15', 'lead')), 1,
  'loan lead days honoured (5 days before 03-15)');
select matches(pg_temp.body('L', pg_temp.lk('L1', '2026-03-15', 'lead')), 'reminder in 5 days|Amount due by then',
  'loan lead notice for the next reminder date');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-03-15', 'lead')), 0,
  'contribution lead still 3 days → nothing on 03-10');

select pg_temp.day('2026-03-12');
update public.system_settings
   set contribution_lead_days = 0, admin_schedule_digest_enabled = false where id;
select lives_ok($$select pg_temp.run()$$, '03-12 run with contribution lead days 0, digest off');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-03-15', 'lead')), 0,
  'contribution lead days 0 → no lead notice');
select is((select count(*)::int from public.notifications
            where event_key = 'admin_schedule_digest:2026-03-12'), 0, 'digest switch off → no digest');
update public.system_settings set contribution_lead_days = 1 where id;
select pg_temp.day('2026-03-14');
select lives_ok($$select pg_temp.run()$$, '03-14 run with contribution lead days 1');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-03-15', 'lead')), 1,
  'contribution lead days 1 → lead notice the day before');
select is(pg_temp.n('E', pg_temp.ck('E', '2026-03-15', 'lead')), 1,
  'D35: reactivated E still gets reminders for payable items');
select is((select count(*)::int from public.audit_logs
            where table_name = 'public.system_settings'
              and changed_fields && array['contribution_lead_days', 'loan_lead_days',
                                          'reminders_enabled', 'contribution_reminders_enabled',
                                          'admin_schedule_digest_enabled']) >= 5, true,
  'reminder settings changes are audited');

select pg_temp.day('2026-03-15');
update public.system_settings set loan_reminders_enabled = false where id;
select lives_ok($$select pg_temp.run()$$, '03-15 run with loan reminders off');
select is(pg_temp.n('L', pg_temp.lk('L1', '2026-03-15', 'due_today')), 0,
  'loan switch off → no loan reminder');
select is(pg_temp.n('A', pg_temp.ck('A', '2026-03-15', 'due_today')), 1,
  'loan switch off does not stop contribution reminders');

-- ===========================================================================
-- D35(4) fixed dashboard windows (read-only checks; no runner): expired items stay 30 days after
-- the grace ended; upcoming items are listed up to 31 days ahead.
-- A's 02-15 item: grace_until G = 02-20 → G+30 = 03-22, G+31 = 03-23. A's 04-30 item: today+32
-- on 03-29, today+31 on 03-30.
-- ===========================================================================
select pg_temp.day('2026-03-22');
select is((select r.reminder_status from public.reminder_items('2026-03-22', pg_temp.mid('A')) r
            where r.entity_id = pg_temp.item('A', '2026-02-15')),
  'overdue', 'D35(4): expired item still in the source on grace end + 30 days');
set local role authenticated;
select pg_temp.as_member('A');
select is((select count(*)::int from public.my_reminders() r
            where r.entity_id = pg_temp.item('A', '2026-02-15')),
  1, 'D35(4): my_reminders still shows the expired item on grace end + 30 days');
reset role;
set local request.jwt.claims = '';
select pg_temp.day('2026-03-23');
select is((select count(*)::int from public.reminder_items('2026-03-23', pg_temp.mid('A')) r
            where r.entity_id = pg_temp.item('A', '2026-02-15')),
  0, 'D35(4): expired item gone from the source on grace end + 31 days');
set local role authenticated;
select pg_temp.as_member('A');
select is((select count(*)::int from public.my_reminders() r
            where r.entity_id = pg_temp.item('A', '2026-02-15')),
  0, 'D35(4): my_reminders no longer shows it on grace end + 31 days');
reset role;
set local request.jwt.claims = '';

select pg_temp.day('2026-03-29');
select ok(pg_temp.item('A', '2026-04-30') is not null, 'fixture: A''s 04-30 item exists');
select is((select count(*)::int from public.reminder_items('2026-03-29', pg_temp.mid('A')) r
            where r.entity_id = pg_temp.item('A', '2026-04-30')),
  0, 'D35(4): an item due today + 32 days is not listed');
set local role authenticated;
select pg_temp.as_member('A');
select is((select count(*)::int from public.my_reminders() r
            where r.entity_id = pg_temp.item('A', '2026-04-30')),
  0, 'D35(4): my_reminders does not list an item due today + 32 days');
reset role;
set local request.jwt.claims = '';
select pg_temp.day('2026-03-30');
select is((select r.reminder_status || ':' || r.days_to_due
             from public.reminder_items('2026-03-30', pg_temp.mid('A')) r
            where r.entity_id = pg_temp.item('A', '2026-04-30')),
  'upcoming:31', 'D35(4): an item due today + 31 days is listed (upcoming)');
set local role authenticated;
select pg_temp.as_member('A');
select is((select count(*)::int from public.my_reminders() r
            where r.entity_id = pg_temp.item('A', '2026-04-30')),
  1, 'D35(4): my_reminders lists an item due today + 31 days');
reset role;
set local request.jwt.claims = '';
select * from finish();
rollback;
