-- S37a · In-app notifications (D28/D29): table, RLS, read RPCs, de-duplication, admin fan-out,
-- every wired event, and zero financial effect. Events are driven through the real RPCs as the
-- API role (`set local role authenticated` with JWT claims, or `anon` for the public
-- application form), so the SECURITY DEFINER trigger path is exercised. Everything is rolled
-- back.
begin;

select plan(151);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_table('public', 'notifications', 'notifications table exists');
select ok((select relrowsecurity from pg_class where oid = 'public.notifications'::regclass),
  'RLS is enabled on notifications');
select ok(has_table_privilege('authenticated', 'public.notifications', 'select')
          and not has_table_privilege('authenticated', 'public.notifications', 'insert')
          and not has_table_privilege('authenticated', 'public.notifications', 'update')
          and not has_table_privilege('authenticated', 'public.notifications', 'delete')
          and not has_table_privilege('authenticated', 'public.notifications', 'truncate'),
  'authenticated: SELECT only (no insert/update/delete/truncate)');
select ok(not has_table_privilege('anon', 'public.notifications', 'select')
          and not has_table_privilege('anon', 'public.notifications', 'insert')
          and not has_table_privilege('service_role', 'public.notifications', 'insert')
          and not has_table_privilege('service_role', 'public.notifications', 'update')
          and not has_table_privilege('service_role', 'public.notifications', 'delete'),
  'anon and service_role have no access');
select has_trigger('public', 'notifications', 'audit_log_change', 'notifications are audited');
select is((select pg_get_triggerdef(t.oid) ~ 'AFTER INSERT ON' from pg_trigger t
            where t.tgrelid = 'public.notifications'::regclass and t.tgname = 'audit_log_change'),
  true, 'audit is narrowed to inserts (read flags are not audited, documented)');
select col_is_unique('public', 'notifications', array['recipient_profile_id', 'event_key'],
  'unique (recipient_profile_id, event_key)');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute')
                           and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array[
               'public.notify(uuid, public.app_role, public.notification_category, public.notification_severity, text, text, text, text, uuid, text, text, text)',
               'public.notify_admins(public.notification_category, public.notification_severity, text, text, text, text, uuid, text, text, text)',
               'public.notify_member(uuid, public.notification_category, public.notification_severity, text, text, text, text, uuid, text, text, text)',
               'public.notification_peso(numeric)', 'public.notification_date(date)',
               'public.notification_member_label(uuid)',
               'public.membership_applications_notify()',
               'public.contribution_payment_submissions_notify()',
               'public.contributions_notify()', 'public.loans_notify()',
               'public.loan_repayment_submissions_notify()',
               'public.repayment_allocations_notify()', 'public.profit_share_runs_notify()',
               'public.profit_share_credits_notify()',
               'public.auth_users_notify_password_changed()',
               'public.members_notify_status()']) f),
  'notify helpers and notification trigger functions are not executable by API roles');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array['public.mark_notification_read(uuid)',
               'public.mark_all_notifications_read(public.notification_category)']) f),
  'read RPCs: authenticated only');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and (p.proname like '%\_notify' or p.proname like 'notify%'
                   or p.proname in ('auth_users_notify_password_changed', 'members_notify_status',
                                    'mark_notification_read', 'mark_all_notifications_read'))),
  'writers, trigger functions and read RPCs are SECURITY DEFINER with an empty search_path');
-- Informational only: no notification function writes anything but public.notifications.
select is((select count(*)::int from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and (p.proname like '%\_notify' or p.proname like 'notify%'
                   or p.proname in ('auth_users_notify_password_changed', 'members_notify_status',
                                    'mark_notification_read', 'mark_all_notifications_read'))
              and (regexp_replace(p.prosrc, '(insert into|update) public\.notifications', '', 'gi')
                     ~* '(insert into|update|delete from)\s+(public|auth)\.'
                   or p.prosrc ~* 'perform\s+public\.(record|verify|approve|post|release|reverse|calculate|reject)')),
  0, 'notification functions write only to public.notifications (no financial side effects)');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('5c111111-1111-4111-8111-111111111111', 'nt.admin@example.test'),
  ('5c222222-2222-4222-8222-222222222222', 'nt.member1@example.test'),
  ('5c333333-3333-4333-8333-333333333333', 'nt.banned.admin@example.test'),
  ('5c444444-4444-4444-8444-444444444444', 'nt.member2@example.test'),
  ('5c555555-5555-4555-8555-555555555555', 'nt.spare@example.test');
update auth.users set banned_until = now() + interval '10 years'
 where id = '5c333333-3333-4333-8333-333333333333';
update public.profiles set role = 'admin'
 where id in ('5c111111-1111-4111-8111-111111111111', '5c333333-3333-4333-8333-333333333333');
insert into public.members (id, full_name, status, date_joined) values
  ('5ca00000-0000-4000-8000-00000000000a', 'Fake NT Xray', 'active', '2018-01-01'),
  ('5ca00000-0000-4000-8000-00000000000b', 'Fake NT Yankee', 'active', '2018-01-01'),
  ('5ca00000-0000-4000-8000-00000000000c', 'Fake NT Zulu (admin own)', 'active', '2018-01-01');
update public.profiles set member_id = '5ca00000-0000-4000-8000-00000000000a'
 where id = '5c222222-2222-4222-8222-222222222222';
update public.profiles set member_id = '5ca00000-0000-4000-8000-00000000000b'
 where id = '5c444444-4444-4444-8444-444444444444';
update public.profiles set linked_member_id = '5ca00000-0000-4000-8000-00000000000c'
 where id = '5c111111-1111-4111-8111-111111111111';
insert into public.financial_accounts (id, name, type) values
  ('5cf00000-0000-4000-8000-000000000001', 'Fake NT Cash', 'cash');

create function pg_temp.p(pk text) returns uuid language sql stable as $$
  select id from _ids where _ids.k = pk;
$$;
create function pg_temp.as_admin() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5c111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
$$;
create function pg_temp.as_m1() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5c222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
$$;
create function pg_temp.as_m2() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5c444444-4444-4444-8444-444444444444","role":"authenticated"}', true);
$$;
grant execute on function pg_temp.p(text), pg_temp.as_admin(), pg_temp.as_m1(), pg_temp.as_m2()
  to authenticated, anon;

-- Owner-side readers (bypass RLS on purpose).
create function pg_temp.n(p_recipient uuid, p_key text) returns integer language sql stable as $$
  select count(*)::int from public.notifications
   where recipient_profile_id = p_recipient and event_key = p_key;
$$;
create function pg_temp.r(p_recipient uuid, p_key text) returns text language sql stable as $$
  select concat_ws('|', audience, category, severity, link_path, entity_ref, status_label)
    from public.notifications where recipient_profile_id = p_recipient and event_key = p_key;
$$;
create function pg_temp.body(p_recipient uuid, p_key text) returns text language sql stable as $$
  select body from public.notifications
   where recipient_profile_id = p_recipient and event_key = p_key;
$$;
-- Active admins = role admin, not deleted, not banned (seed admin + nt.admin).
create function pg_temp.active_admins() returns integer language sql stable as $$
  select count(*)::int from public.profiles p join auth.users u on u.id = p.id
   where p.role = 'admin' and u.deleted_at is null
     and (u.banned_until is null or u.banned_until <= now());
$$;
create function pg_temp.admin_rows(p_key text) returns integer language sql stable as $$
  select count(*)::int from public.notifications where audience = 'admin' and event_key = p_key;
$$;
create function pg_temp.snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'totals', (select jsonb_agg(to_jsonb(t) order by t.member_id) from public.member_contribution_totals t),
    'balances', (select jsonb_agg(to_jsonb(b) order by b.account_id) from public.account_balances b),
    'ledger', (select count(*) from public.financial_transactions),
    'contributions', (select count(*) from public.contributions),
    'loans', (select jsonb_agg(jsonb_build_array(l.id, l.status) order by l.id) from public.loans l),
    'loan_state', (select jsonb_agg(to_jsonb(s) order by s.loan_id) from public.loan_state s),
    'repayments', (select count(*) from public.loan_repayments),
    'credits', (select count(*) from public.profit_share_credits),
    'allocations', (select count(*) from public.contribution_schedule_allocations)
  );
$$;


select is(pg_temp.active_admins(), 2, 'fixture: two active admins (seed + nt.admin), one banned');

-- ===========================================================================
-- Membership application (anon) → admins; approval → the new member account
-- ===========================================================================
set local role anon;
insert into public.membership_applications (full_name, contact_number, email)
values ('Fake NT Applicant', '0917 000 0001', 'nt.applicant@example.test');
reset role;
insert into _ids select 'app', id from public.membership_applications
  where email = 'nt.applicant@example.test';
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'application_submitted:' || pg_temp.p('app')),
  'admin|membership|action|/admin/applications|Pending decision',
  'anon application → admin notification (membership, action, link)');
select is(pg_temp.admin_rows('application_submitted:' || pg_temp.p('app')), 2,
  'fan-out: every active admin receives it exactly once');
select is(pg_temp.n('5c333333-3333-4333-8333-333333333333'::uuid, 'application_submitted:' || pg_temp.p('app')), 0,
  'a banned admin receives nothing');

insert into auth.users (id, email) values
  ('5c666666-6666-4666-8666-666666666666', 'nt.applicant@example.test');
select lives_ok($$select public.finalize_application_approval(pg_temp.p('app'),
    '5c666666-6666-4666-8666-666666666666', 'Welcome', '5c111111-1111-4111-8111-111111111111')$$,
  'application approved (service-role path)');
select is(pg_temp.r('5c666666-6666-4666-8666-666666666666', 'application_approved:' || pg_temp.p('app')),
  'member|membership|info|/portal/profile|'
    || (select m.member_code from public.members m
         join public.membership_applications a on a.member_id = m.id
        where a.id = pg_temp.p('app')) || '|Approved',
  'approval → the new member account is notified with its Member ID');

-- ===========================================================================
-- Contributions: direct posting + D27 outcomes (advance, late → next schedule)
-- ===========================================================================
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('c2019x', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2019-03-01', 600000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
insert into _ids values ('c2019y', public.record_contribution('5ca00000-0000-4000-8000-00000000000b',
  '2019-03-01', 400000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
insert into _ids values ('c2025', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2025-02-10', 100000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
reset role;
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_posted:' || pg_temp.p('c2025')),
  'member|contributions|info|/portal/contributions|'
    || (select contribution_code from public.contributions where id = pg_temp.p('c2025'))
    || '|Verified & posted',
  'direct posting → member "contribution posted"');
select is((select string_agg(d.status, ',' order by d.due_date)
             from public.contribution_schedule_item_details d
            where d.member_id = '5ca00000-0000-4000-8000-00000000000a' and d.due_date in ('2025-02-15', '2025-02-28')),
  'paid,paid', 'official status today: both items the Feb 2025 payment covered are paid');
select is(pg_temp.n('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_schedule:' || pg_temp.p('c2025')), 0,
  'every touched item officially paid → no schedule notice (the posted notice covers it); '
  'never "Paid in Advance" for items whose due date has passed');
insert into _ids select 'jan31', id from public.contribution_schedule_items
  where member_id = '5ca00000-0000-4000-8000-00000000000a' and due_date = '2025-01-31';
select is(pg_temp.n('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_late_allocated:' || pg_temp.p('jan31')), 1,
  'D27: late payment → "applied to the next eligible schedule"');
select matches(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_late_allocated:' || pg_temp.p('jan31')),
  'item due Jan 31, 2025 ended \(Feb 5, 2025\)\. That item stays Unpaid/Overdue and can no longer be paid\..*starting with the item due Feb 15, 2025',
  'late body: the expired item stays overdue (never shown as paid) and the next item is named');
select is((select count(*)::int from public.notifications
            where event_key like '%:' || pg_temp.p('c2025') and audience = 'admin'), 0,
  'direct postings raise no admin notification');

-- Past receipt with a leftover on a later item: the leftover item's OFFICIAL status today is
-- overdue (grace ended, not fully paid) → worded as overdue, never "still due".
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('cadv', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2025-03-01', 75000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
insert into _ids values ('cpart', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2025-03-20', 10000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
reset role;
select is((select string_agg(d.due_date || '=' || d.amount_allocated_centavos || '=' || d.status, ','
                             order by d.due_date)
             from public.contribution_schedule_item_details d
            where d.member_id = '5ca00000-0000-4000-8000-00000000000a' and d.due_date between '2025-03-15' and '2025-03-31'),
  '2025-03-15=50000=paid,2025-03-31=35000=overdue',
  'fixture: official statuses Mar 15 paid, Mar 31 overdue (₱350 of ₱500)');
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_schedule:' || pg_temp.p('cadv')),
  'member|schedules|info|/portal/contributions|'
    || (select contribution_code from public.contributions where id = pg_temp.p('cadv'))
    || '|Paid / Overdue',
  'status label = the official statuses of the items described');
select matches(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_schedule:' || pg_temp.p('cadv')),
  '1 item\(s\) due Mar 15, 2025: paid\. Item due Mar 31, 2025: ₱250\.00 applied; Overdue — this item''s grace period has ended; it can no longer be paid\.',
  'wording follows the official status (paid; overdue → can no longer be paid)');
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_schedule:' || pg_temp.p('cpart')),
  'member|schedules|info|/portal/contributions|'
    || (select contribution_code from public.contributions where id = pg_temp.p('cpart'))
    || '|Overdue', 'leftover on an overdue item is labelled Overdue');
select ok(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_schedule:' || pg_temp.p('cpart')) !~* 'still due|advance',
  'an overdue item is never described as still due or paid in advance');

-- Late notice at most once per missed item: two payments after Apr 30 2025 expired unpaid
-- both land on May 15 (partially), but only one late notice exists (keyed by the missed item).
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('clate1', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2025-05-10', 20000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
insert into _ids values ('clate2', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2025-05-11', 20000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
reset role;
insert into _ids select 'apr30', id from public.contribution_schedule_items
  where member_id = '5ca00000-0000-4000-8000-00000000000a' and due_date = '2025-04-30';
select is(pg_temp.n('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_late_allocated:' || pg_temp.p('apr30')), 1,
  'missed Apr 30 item → one late notice');
select is((select count(*)::int from public.notifications
            where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'::uuid and event_key like 'contribution_late_allocated:%'
              and body ~ 'item due Apr 30, 2025'), 1,
  'a second payment after the same missed item does not repeat the late notice');
select matches(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_late_allocated:' || pg_temp.p('apr30')),
  'received on May 10, 2025', 'the late notice comes from the first payment');

-- ===========================================================================
-- D33: contribution reversed / corrected (adjusted)
-- ===========================================================================
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('crev', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2025-06-01', 30000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
insert into _ids values ('crevr', public.reverse_contribution(pg_temp.p('crev'), 'Fake: duplicate entry'));
insert into _ids values ('cadj', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2025-06-03', 50000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
insert into _ids values ('cadjn', public.adjust_contribution(pg_temp.p('cadj'), 40000,
  '5cf00000-0000-4000-8000-000000000001', '2025-06-04', 'Fake: wrong amount'));
reset role;
insert into _ids select 'cadjr', id from public.contributions
  where reverses_contribution_id = pg_temp.p('cadj');
create function pg_temp.code(pk text) returns text language sql stable as $$
  select contribution_code from public.contributions where id = pg_temp.p(pk);
$$;
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_corrected:' || pg_temp.p('crev')),
  'member|contributions|info|/portal/contributions|' || pg_temp.code('crev') || '|Reversed',
  'reversal → member "Contribution corrected / reversed"');
select is(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_corrected:' || pg_temp.p('crev')),
  'Your contribution ' || pg_temp.code('crev') || ' of ₱300.00 (dated Jun 1, 2025) was reversed by '
    || pg_temp.code('crevr') || ' on ' || to_char(public.manila_today(), 'Mon FMDD, YYYY')
    || '. Corrected amount: none — the original no '
    || 'longer counts in your savings. Its schedule allocations were reversed and your schedule '
    || 'items re-evaluated, so earlier notices about how it was applied (e.g. "Advance payment '
    || 'applied") no longer apply. Reason: Fake: duplicate entry',
  'reversal notice: original amount and code, reversal code, no corrected amount, reason');
select is((select title from public.notifications where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'::uuid
            and event_key = 'contribution_corrected:' || pg_temp.p('crev')),
  'Contribution corrected / reversed', 'D33 title');
select is((select count(*)::int from public.notifications
            where event_key like '%:' || pg_temp.p('crevr')), 0,
  'the reversal row itself raises no other notice');
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_corrected:' || pg_temp.p('cadj')),
  'member|contributions|info|/portal/contributions|' || pg_temp.code('cadj') || '|Corrected',
  'adjustment → one "corrected" notice keyed by the original');
select is(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_corrected:' || pg_temp.p('cadj')),
  'Your contribution ' || pg_temp.code('cadj') || ' of ₱500.00 (dated Jun 3, 2025) was corrected: '
    || 'reversed by ' || pg_temp.code('cadjr') || ' and replaced by ' || pg_temp.code('cadjn')
    || ' of ₱400.00 (dated Jun 4, 2025). Corrected amount: ₱400.00. The original''s schedule '
    || 'allocations were reversed and your schedule items re-evaluated with the corrected amount, '
    || 'so earlier notices about how the original was applied (e.g. "Advance payment applied") no '
    || 'longer apply. Reason: Fake: wrong amount',
  'adjust notice: original, reversal, replacement codes and amounts, reason');
select is((select count(*)::int from public.notifications
            where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'::uuid
              and (event_key like '%:' || pg_temp.p('cadjn') or event_key like '%:' || pg_temp.p('cadjr'))), 0,
  'the replacement gets no separate "posted"/advance notice (never an unexplained deposit)');
select is((select count(*)::int from public.notifications
            where event_key = 'contribution_corrected:' || pg_temp.p('cadj')), 1,
  'exactly one correction notice per corrected contribution');
select is(public.notify_member('5ca00000-0000-4000-8000-00000000000a', 'contributions', 'info',
    'contribution_corrected:' || pg_temp.p('cadj'), 'again', 'again'), 0,
  'the correction notice is deduplicated by event_key');
select is(coalesce(current_setting('app.notify_adjust', true), ''), '',
  'the adjust marker is cleared after the RPC');

-- ===========================================================================
-- Payment confirmations: submitted / verified / rejected
-- ===========================================================================
set local role authenticated;
select pg_temp.as_m2();
insert into _ids values ('ps1', public.submit_contribution_payment(50000, '2025-03-03', 'cash',
  'NT-REF-1', '5cf00000-0000-4000-8000-000000000001'));
insert into _ids values ('ps2', public.submit_contribution_payment(70000, '2025-03-04', 'cash',
  'NT-REF-2', '5cf00000-0000-4000-8000-000000000001'));
reset role;
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'payment_submitted:' || pg_temp.p('ps1')),
  'admin|contributions|action|/admin/payments|'
    || (select submission_code from public.contribution_payment_submissions where id = pg_temp.p('ps1'))
    || '|Pending verification',
  'submission → admin "awaiting verification" (action)');
select is(pg_temp.admin_rows('payment_submitted:' || pg_temp.p('ps1')), 2,
  'submission fans out to every active admin');
select is(pg_temp.r('5c444444-4444-4444-8444-444444444444'::uuid, 'payment_received:' || pg_temp.p('ps1')),
  'member|contributions|info|/portal/payments|'
    || (select submission_code from public.contribution_payment_submissions where id = pg_temp.p('ps1'))
    || '|Pending verification',
  'submission → member "received"');
select matches(pg_temp.body('5c444444-4444-4444-8444-444444444444'::uuid, 'payment_received:' || pg_temp.p('ps1')),
  'pending verification and is not yet counted in your savings',
  'pending is never presented as completed');

set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('ps1c', public.verify_payment_submission(pg_temp.p('ps1'),
  '5cf00000-0000-4000-8000-000000000001'));
select lives_ok($$select public.reject_payment_submission(pg_temp.p('ps2'), 'Fake: no deposit found')$$,
  'admin rejects the second confirmation');
reset role;
select is(pg_temp.r('5c444444-4444-4444-8444-444444444444'::uuid, 'payment_verified:' || pg_temp.p('ps1')),
  'member|contributions|info|/portal/contributions|'
    || (select submission_code from public.contribution_payment_submissions where id = pg_temp.p('ps1'))
    || '|Verified & posted',
  'verified → member "verified & posted"');
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'payment_verified:' || pg_temp.p('ps1')),
  'admin|contributions|info|/admin/payments|'
    || (select submission_code from public.contribution_payment_submissions where id = pg_temp.p('ps1'))
    || '|Verified',
  'verified → admin notification');
set local role authenticated;
select pg_temp.as_m2();
insert into _ids values ('ps3', public.submit_contribution_payment(30000, '2025-03-10', 'cash',
  'NT-REF-3', '5cf00000-0000-4000-8000-000000000001'));
select pg_temp.as_admin();
insert into _ids values ('ps3c', public.verify_payment_submission(pg_temp.p('ps3'),
  '5cf00000-0000-4000-8000-000000000001', '2025-03-12'));
reset role;
select is((select txn_date::text from public.contributions where id = pg_temp.p('ps3c')), '2025-03-12',
  'fixture: admin verified with a different actual receipt date');
select matches(pg_temp.body('5c444444-4444-4444-8444-444444444444'::uuid, 'payment_verified:' || pg_temp.p('ps3')),
  'posted to your savings with receipt date Mar 12, 2025 \(you reported paying on Mar 10, 2025\)',
  'member verified notice shows the posted receipt date chosen by the admin');
select matches(pg_temp.body('5c111111-1111-4111-8111-111111111111'::uuid, 'payment_verified:' || pg_temp.p('ps3')),
  'with receipt date Mar 12, 2025 \(reported paid on Mar 10, 2025\)',
  'admin verified notice shows the posted receipt date');
select is(pg_temp.n('5c444444-4444-4444-8444-444444444444'::uuid, 'contribution_posted:' || pg_temp.p('ps3c')), 0,
  'marker: the verified confirmation raises no separate "contribution posted"');
select is(coalesce(current_setting('app.notify_submission', true), ''), '',
  'the submission marker is cleared after the RPC');
select ok(pg_get_functiondef('public.verify_payment_submission(uuid, uuid, date, text)'::regprocedure)
            ~ 'app\.notify_submission'
          and pg_get_functiondef('public.adjust_contribution(uuid, bigint, uuid, date, text)'::regprocedure)
            ~ 'app\.notify_adjust',
  'deterministic markers (no ledger-text parsing)');
select is(pg_temp.n('5c444444-4444-4444-8444-444444444444'::uuid, 'contribution_posted:' || pg_temp.p('ps1c')), 0,
  'a verified confirmation does not also raise "contribution posted" (no duplicate)');
select is(pg_temp.r('5c444444-4444-4444-8444-444444444444'::uuid, 'payment_rejected:' || pg_temp.p('ps2')),
  'member|contributions|action|/portal/payments|'
    || (select submission_code from public.contribution_payment_submissions where id = pg_temp.p('ps2'))
    || '|Rejected',
  'rejected → member notification (action)');
select matches(pg_temp.body('5c444444-4444-4444-8444-444444444444'::uuid, 'payment_rejected:' || pg_temp.p('ps2')),
  'Reason: Fake: no deposit found', 'rejection carries the reason');
select is(pg_temp.admin_rows('payment_rejected:' || pg_temp.p('ps2')), 2,
  'rejected → every active admin');

-- D33: reversal of a savings WITHDRAWAL → kind-specific wording.
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('wd', public.record_contribution('5ca00000-0000-4000-8000-00000000000a',
  '2025-06-05', 10000, 'cash', '5cf00000-0000-4000-8000-000000000001', null, null, 'withdrawal'));
insert into _ids values ('wdr', public.reverse_contribution(pg_temp.p('wd'), 'Fake: recorded twice'));
reset role;
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_corrected:' || pg_temp.p('wd')),
  'member|withdrawals|info|/portal/contributions|' || pg_temp.code('wd') || '|Reversed',
  'withdrawal reversal → withdrawals category');
select is(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'contribution_corrected:' || pg_temp.p('wd')),
  'Your savings withdrawal ' || pg_temp.code('wd') || ' of ₱100.00 (dated Jun 5, 2025) was reversed by '
    || pg_temp.code('wdr') || ' on ' || to_char(public.manila_today(), 'Mon FMDD, YYYY')
    || '. Corrected amount: none — the withdrawal no longer counts, and ₱100.00 is back in your '
    || 'savings. Reason: Fake: recorded twice',
  'withdrawal reversal says the amount is back in savings');

-- ===========================================================================
-- D27 outcome worded from the OFFICIAL status, with the test clock (app.manila_today_override,
-- honoured only for postgres sessions) at 2025-08-01: receipts in the past and on the same day.
-- ===========================================================================
set local app.manila_today_override = '2025-08-01';
create function pg_temp.official(p_member uuid, p_from date, p_to date) returns text
language sql stable as $$
  select string_agg(d.due_date || '=' || d.status, ',' order by d.due_date)
    from public.contribution_schedule_item_details d
   where d.member_id = p_member and d.due_date between p_from and p_to;
$$;
set local role authenticated;
select pg_temp.as_admin();
-- (a) past receipt, partial: Jul 15 gets ₱200 but its grace ended Jul 20 → officially overdue.
insert into _ids values ('ya', public.record_contribution('5ca00000-0000-4000-8000-00000000000b', '2025-07-10', 20000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
reset role;
select is(pg_temp.official('5ca00000-0000-4000-8000-00000000000b', '2025-07-15', '2025-07-15'), '2025-07-15=overdue',
  '(a) official status of the touched item: overdue');
select is((select status_label from public.notifications where recipient_profile_id = '5c444444-4444-4444-8444-444444444444'::uuid
            and event_key = 'contribution_schedule:' || pg_temp.p('ya')),
  'Overdue', '(a) label equals the official status');
select matches(pg_temp.body('5c444444-4444-4444-8444-444444444444'::uuid, 'contribution_schedule:' || pg_temp.p('ya')),
  'status as of Aug 1, 2025\): Item due Jul 15, 2025: ₱200\.00 applied; Overdue — this item''s grace period has ended; it can no longer be paid\.',
  '(a) overdue wording: can no longer be paid');
select ok(pg_temp.body('5c444444-4444-4444-8444-444444444444'::uuid, 'contribution_schedule:' || pg_temp.p('ya')) !~* 'still due|advance|partially',
  '(a) never "still due", "partially paid" or "advance" for an overdue item');
select is((select title from public.notifications where recipient_profile_id = '5c444444-4444-4444-8444-444444444444'::uuid
            and event_key = 'contribution_schedule:' || pg_temp.p('ya')),
  'Payment applied to your schedule', '(a) title is neutral (no advance)');

-- (b) past receipt, full: Jul 31 (due passed) = paid, Aug 15 (due ahead) = paid_in_advance.
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('yb', public.record_contribution('5ca00000-0000-4000-8000-00000000000b', '2025-07-25', 100000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
reset role;
select is(pg_temp.official('5ca00000-0000-4000-8000-00000000000b', '2025-07-31', '2025-08-15'),
  '2025-07-31=paid,2025-08-15=paid_in_advance', '(b) official statuses: paid, paid_in_advance');
select is(pg_temp.r('5c444444-4444-4444-8444-444444444444'::uuid, 'contribution_schedule:' || pg_temp.p('yb')),
  'member|schedules|info|/portal/contributions|' || pg_temp.code('yb') || '|Paid / Paid in advance',
  '(b) label equals the official statuses');
select matches(pg_temp.body('5c444444-4444-4444-8444-444444444444'::uuid, 'contribution_schedule:' || pg_temp.p('yb')),
  '\): 1 item\(s\) due Jul 31, 2025: paid\. 1 item\(s\) due Aug 15, 2025: Paid in Advance\.',
  '(b) only the item officially paid in advance is called Paid in Advance');
select is((select title from public.notifications where recipient_profile_id = '5c444444-4444-4444-8444-444444444444'::uuid
            and event_key = 'contribution_schedule:' || pg_temp.p('yb')),
  'Advance payment applied', '(b) title reflects the official paid_in_advance item');

-- (c) same-day receipt: Aug 31 fully covered ahead of time, Sep 15 partly (grace still open).
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('yc', public.record_contribution('5ca00000-0000-4000-8000-00000000000b', '2025-08-01', 75000, 'cash', '5cf00000-0000-4000-8000-000000000001'));
reset role;
select is(pg_temp.official('5ca00000-0000-4000-8000-00000000000b', '2025-08-31', '2025-09-15'),
  '2025-08-31=paid_in_advance,2025-09-15=partially_paid',
  '(c) official statuses: paid_in_advance, partially_paid');
select is(pg_temp.r('5c444444-4444-4444-8444-444444444444'::uuid, 'contribution_schedule:' || pg_temp.p('yc')),
  'member|schedules|info|/portal/contributions|' || pg_temp.code('yc')
    || '|Paid in advance / Partially paid', '(c) label equals the official statuses');
select matches(pg_temp.body('5c444444-4444-4444-8444-444444444444'::uuid, 'contribution_schedule:' || pg_temp.p('yc')),
  '\): 1 item\(s\) due Aug 31, 2025: Paid in Advance\. Item due Sep 15, 2025: ₱250\.00 applied; partially paid, ₱250\.00 still due \(grace period ends Sep 20, 2025\)\.',
  '(c) partially paid: amount applied, amount still due, grace end');
set local app.manila_today_override = '';

-- ===========================================================================
-- Loans: apply → approve → release → repay; repayment confirmation; rejection
-- ===========================================================================
set local role authenticated;
select pg_temp.as_m1();
insert into _ids values ('loan', public.submit_loan_application(50000, 3, 'Fake NT loan'));
select pg_temp.as_m2();
insert into _ids values ('loan2', public.submit_loan_application(30000, 2, 'Fake NT loan 2'));
reset role;
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'loan_application_submitted:' || pg_temp.p('loan')),
  'admin|loans|action|/admin/loans/' || pg_temp.p('loan') || '/review|'
    || (select a.application_code from public.loans l join public.loan_applications a
          on a.id = l.application_id where l.id = pg_temp.p('loan')) || '|Pending approval',
  'loan application → admin (action, review link, LA code)');
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'loan_application_submitted:' || pg_temp.p('loan')),
  'member|loans|info|/portal/loans/' || pg_temp.p('loan') || '|'
    || (select a.application_code from public.loans l join public.loan_applications a
          on a.id = l.application_id where l.id = pg_temp.p('loan')) || '|Pending review',
  'loan application → member "submitted"');

set local role authenticated;
select pg_temp.as_admin();
select lives_ok($$select public.approve_loan(pg_temp.p('loan'), 50000, null, null, 'Fake')$$,
  'admin approves the loan');
reset role;
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'loan_approved:' || pg_temp.p('loan')),
  'admin|loans|action|/admin/loans/' || pg_temp.p('loan') || '|'
    || (select loan_code from public.loans where id = pg_temp.p('loan'))
    || '|Approved – awaiting release',
  'approved → admin "awaiting disbursement" (action)');
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'loan_approved:' || pg_temp.p('loan')),
  'member|loans|info|/portal/loans/' || pg_temp.p('loan') || '|'
    || (select loan_code from public.loans where id = pg_temp.p('loan'))
    || '|Approved – awaiting release',
  'approved → member');
select matches(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'loan_approved:' || pg_temp.p('loan')),
  'It has not been released yet', 'approval is never presented as a disbursement');

set local role authenticated;
select pg_temp.as_admin();
select lives_ok($$select public.release_loan(pg_temp.p('loan'), '5cf00000-0000-4000-8000-000000000001')$$,
  'admin releases the loan');
select lives_ok($$select public.record_loan_repayment(pg_temp.p('loan'), 10000,
    (now() at time zone 'Asia/Manila')::date, 'cash', '5cf00000-0000-4000-8000-000000000001')$$,
  'admin records a repayment');
select lives_ok($$select public.reject_loan(pg_temp.p('loan2'), 'Fake: incomplete')$$,
  'admin rejects the second loan');
reset role;
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'loan_released:' || pg_temp.p('loan')),
  'member|loans|info|/portal/loans/' || pg_temp.p('loan') || '|'
    || (select loan_code from public.loans where id = pg_temp.p('loan')) || '|Released',
  'released → member disbursement confirmation');
insert into _ids select 'rp', id from public.loan_repayments where loan_id = pg_temp.p('loan');
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'repayment_posted:' || pg_temp.p('rp')),
  'member|loans|info|/portal/loans/' || pg_temp.p('loan') || '|'
    || (select repayment_code from public.loan_repayments where id = pg_temp.p('rp'))
    || '|Verified & posted',
  'repayment posted → member');
select matches(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'repayment_posted:' || pg_temp.p('rp')),
  'Outstanding principal is now ₱'
    || to_char((select principal_after from public.repayment_allocations
                 where repayment_id = pg_temp.p('rp')) / 100.0, 'FM999,999,990.00')
    || '; unpaid interest as of .* is ₱',
  'repayment notice carries the updated outstanding principal and unpaid interest');
select is(pg_temp.r('5c444444-4444-4444-8444-444444444444'::uuid, 'loan_rejected:' || pg_temp.p('loan2')),
  'member|loans|info|/portal/loans/' || pg_temp.p('loan2') || '|'
    || (select a.application_code from public.loans l join public.loan_applications a
          on a.id = l.application_id where l.id = pg_temp.p('loan2')) || '|Rejected',
  'rejected loan → member');
select matches(pg_temp.body('5c444444-4444-4444-8444-444444444444'::uuid, 'loan_rejected:' || pg_temp.p('loan2')), 'Reason: Fake: incomplete',
  'loan rejection carries the reason');

set local role authenticated;
select pg_temp.as_m1();
insert into _ids values ('rs', public.submit_loan_repayment(pg_temp.p('loan'), 5000,
  (now() at time zone 'Asia/Manila')::date, 'cash'));
reset role;
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'repayment_submitted:' || pg_temp.p('rs')),
  'admin|loans|action|/admin/loan-payments|'
    || (select submission_code from public.loan_repayment_submissions where id = pg_temp.p('rs'))
    || '|Pending verification',
  'repayment confirmation → admin "awaiting verification"');
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'repayment_received:' || pg_temp.p('rs')),
  'member|loans|info|/portal/loans/' || pg_temp.p('loan') || '|'
    || (select submission_code from public.loan_repayment_submissions where id = pg_temp.p('rs'))
    || '|Pending verification',
  'repayment confirmation → member "received"');
set local role authenticated;
select pg_temp.as_admin();
select lives_ok($$select public.reject_loan_repayment_submission(pg_temp.p('rs'), 'Fake: duplicate')$$,
  'admin rejects the repayment confirmation');
reset role;
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'repayment_rejected:' || pg_temp.p('rs')),
  'member|loans|action|/portal/loans/' || pg_temp.p('loan') || '|'
    || (select submission_code from public.loan_repayment_submissions where id = pg_temp.p('rs'))
    || '|Rejected',
  'rejected repayment confirmation → member (action)');

-- ===========================================================================
-- Profit sharing: calculate → approve ("Approved – Ready to Post") → post → credits
-- ===========================================================================
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('per', public.create_profit_period(2019));
select lives_ok($$select public.approve_net_profit(pg_temp.p('per'), 100001, 'Fake: audited')$$,
  'net profit approved');
select lives_ok($$select public.approve_reserve(pg_temp.p('per'), 'fixed', '1')$$,
  'reserve approved');
insert into _ids values ('run', public.calculate_profit_shares(pg_temp.p('per'), 'Fake NT'));
reset role;
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'profit_run_calculated:' || pg_temp.p('run')),
  'admin|profit_sharing|action|/admin/profit-sharing/' || pg_temp.p('per') || '|PP-2019|Awaiting review',
  'calculated → admin "awaiting review"');
set local role authenticated;
select pg_temp.as_admin();
select is(public.approve_profit_share_run(pg_temp.p('run')), false,
  'run approved (not self-approved: the admin''s own member has no share)');
reset role;
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'profit_run_approved:' || pg_temp.p('run')),
  'admin|profit_sharing|action|/admin/profit-sharing/' || pg_temp.p('per')
    || '/distribution|PP-2019|Approved – Ready to Post',
  'approved → admin "Approved – Ready to Post"');
select matches(pg_temp.body('5c111111-1111-4111-8111-111111111111'::uuid, 'profit_run_approved:' || pg_temp.p('run')),
  'NOT posted: no member has been credited yet', 'D24: approval is never presented as posting');
select is((select count(*)::int from public.notifications where event_key like 'profit_credit_posted:%'
             and recipient_profile_id in ('5c222222-2222-4222-8222-222222222222'::uuid, '5c444444-4444-4444-8444-444444444444'::uuid)), 0,
  'no member credit notification before posting');
set local role authenticated;
select pg_temp.as_admin();
select is((select x.status from public.post_profit_share_distribution(pg_temp.p('run'), 'PP-2019') x),
  'posted', 'distribution posted');
reset role;
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'profit_run_posted:' || pg_temp.p('run')),
  'admin|profit_sharing|info|/admin/profit-sharing/' || pg_temp.p('per') || '/distribution|PP-2019|Posted',
  'posted → admin');
insert into _ids select 'cr1', id from public.profit_share_credits
  where run_id = pg_temp.p('run') and member_id = '5ca00000-0000-4000-8000-00000000000a';
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'profit_credit_posted:' || pg_temp.p('cr1')),
  'member|profit_sharing|info|/portal/profit-share|'
    || (select credit_code from public.profit_share_credits where id = pg_temp.p('cr1')) || '|Posted',
  'credit → member notification with the credit code');
select matches(pg_temp.body('5c222222-2222-4222-8222-222222222222'::uuid, 'profit_credit_posted:' || pg_temp.p('cr1')),
  'credit of ₱600\.00 for .*\(financial year 2019\)',
  'credit notice carries amount and year');
select is((select count(*)::int from public.notifications n
             join public.profit_share_credits c on n.event_key = 'profit_credit_posted:' || c.id
            where c.run_id = pg_temp.p('run')),
  (select count(*)::int from public.profit_share_credits c
     join public.profiles p on p.member_id = c.member_id and p.role = 'member'
    where c.run_id = pg_temp.p('run')),
  'exactly one credit notification per credited member with an account');

-- ===========================================================================
-- Account & security: password changed; member status changed (admin via API role)
-- ===========================================================================
update auth.users set encrypted_password = 'fake-hash-1' where id = '5c222222-2222-4222-8222-222222222222'::uuid;
select is(pg_temp.r('5c222222-2222-4222-8222-222222222222'::uuid, 'password_changed:' || '5c222222-2222-4222-8222-222222222222'::uuid || ':' || md5('fake-hash-1')),
  'member|account|info|/portal/profile|Changed', 'password change → member notification');
update auth.users set encrypted_password = 'fake-hash-1', updated_at = now() where id = '5c222222-2222-4222-8222-222222222222'::uuid;
select is((select count(*)::int from public.notifications
            where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'::uuid and event_key like 'password_changed:%'), 1,
  'an update that does not change the password raises nothing');
update auth.users set encrypted_password = 'fake-hash-2' where id = '5c111111-1111-4111-8111-111111111111'::uuid;
select is(pg_temp.r('5c111111-1111-4111-8111-111111111111'::uuid, 'password_changed:' || '5c111111-1111-4111-8111-111111111111'::uuid || ':' || md5('fake-hash-2')),
  'admin|account|info|/admin|Changed', 'admin password change → admin-area notification');

set local role authenticated;
select pg_temp.as_admin();
update public.members set status = 'suspended' where id = '5ca00000-0000-4000-8000-00000000000b';
reset role;
select is((select concat_ws('|', category, severity, link_path, status_label) from public.notifications
            where recipient_profile_id = '5c444444-4444-4444-8444-444444444444'::uuid and event_key like 'account_status:%:suspended:%'),
  'account|action|/portal/profile|Suspended',
  'status change by an admin through the API role → member notification');

-- ===========================================================================
-- De-duplication and robustness
-- ===========================================================================
select is(public.notify_admins('contributions', 'action', 'payment_submitted:' || pg_temp.p('ps1'),
    'again', 'again'), 0, 're-raising the same event inserts nothing (event_key)');
select is(pg_temp.n('5c111111-1111-4111-8111-111111111111'::uuid, 'payment_submitted:' || pg_temp.p('ps1')), 1, 'still exactly one row');
select is(public.notify_member('5ca00000-0000-4000-8000-00000000000c', 'account', 'info',
    'probe:zulu', 'x', 'x'), 0, 'a member without an account is skipped silently');
select is(public.notify(null, 'member', 'account', 'info', 'probe:null', 'x', 'x'), 0,
  'missing recipient → no row, no error');
select is(public.notify('5c999999-9999-4999-8999-999999999999', 'member', 'account', 'info',
    'probe:unknown', 'x', 'x'), 0, 'unknown recipient → no row, no error');
select is(public.notify('5c222222-2222-4222-8222-222222222222'::uuid, 'member', 'account', 'info', 'probe:link', null, null, null, null,
    null, '/admin/members'), 1, 'null title/body and a foreign-area link are tolerated');
select is((select concat_ws('|', title, body, coalesce(link_path, 'null')) from public.notifications
            where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'::uuid and event_key = 'probe:link'),
  'Notification||null', 'defaults applied and the foreign-area link dropped');

-- ===========================================================================
-- Visibility (RLS)
-- ===========================================================================
set local role authenticated;
select pg_temp.as_m1();
select is((select count(*)::int from public.notifications),
  (select count(*)::int from public.notifications where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'::uuid),
  'member 1 sees exactly their own notifications');
select is((select count(*)::int from public.notifications
            where recipient_profile_id <> '5c222222-2222-4222-8222-222222222222'::uuid or audience <> 'member'), 0,
  'member 1 sees no other user''s and no admin notifications');
select pg_temp.as_m2();
select is((select count(*)::int from public.notifications where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'::uuid), 0,
  'member 2 cannot see member 1''s notifications');
select ok((select count(*) from public.notifications) > 0, 'member 2 sees their own');
select pg_temp.as_admin();
select is((select count(*)::int from public.notifications where recipient_profile_id <> '5c111111-1111-4111-8111-111111111111'::uuid), 0,
  'admin sees only rows addressed to them');
select ok((select count(*) from public.notifications where audience = 'admin') > 0
          and (select count(*) from public.notifications where audience = 'member') = 0,
  'admin sees admin notifications only');
reset role;
set local role anon;
set local request.jwt.claims = '';
select throws_ok($$select count(*) from public.notifications$$, '42501', null,
  'anon cannot read notifications');
select throws_ok($$select public.mark_all_notifications_read()$$, '42501', null,
  'anon cannot call mark_all_notifications_read');
reset role;

-- ===========================================================================
-- No API writes except the read RPCs; immutability for the owner too
-- ===========================================================================
set local role authenticated;
select pg_temp.as_m1();
select throws_ok($$insert into public.notifications (recipient_profile_id, audience, category,
    severity, event_key, title) values ('5c222222-2222-4222-8222-222222222222', 'member',
    'account', 'info', 'probe:forged', 'Forged')$$, '42501', null, 'member cannot INSERT');
select throws_ok($$update public.notifications set read_at = now()$$, '42501', null,
  'member cannot UPDATE directly (only via the RPCs)');
select throws_ok($$delete from public.notifications$$, '42501', null, 'member cannot DELETE');
select throws_ok($$truncate public.notifications$$, '42501', null, 'member cannot TRUNCATE');
select pg_temp.as_admin();
select throws_ok($$insert into public.notifications (recipient_profile_id, audience, category,
    severity, event_key, title) values ('5c111111-1111-4111-8111-111111111111', 'admin',
    'system', 'critical', 'probe:forged', 'Forged')$$, '42501', null, 'admin cannot INSERT');
select throws_ok($$update public.notifications set title = 'x'$$, '42501', null,
  'admin cannot UPDATE');
select throws_ok($$delete from public.notifications$$, '42501', null, 'admin cannot DELETE');
reset role;
select throws_ok($$update public.notifications set title = 'Changed'
    where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'$$, '42501', null,
  'owner: content is immutable');
select throws_ok($$delete from public.notifications
    where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'$$, '42501', null,
  'owner: notifications cannot be deleted');
select throws_ok($$truncate public.notifications$$, '42501', null,
  'owner: notifications cannot be truncated');

-- ===========================================================================
-- Mark read / mark all read (incl. by category) — and zero financial effect
-- ===========================================================================
create temporary table _snap on commit drop as select pg_temp.snapshot() as s;
insert into _ids select 'm1loan', id from public.notifications
  where recipient_profile_id = '5c222222-2222-4222-8222-222222222222'::uuid and event_key = 'loan_approved:' || pg_temp.p('loan');
insert into _ids select 'm2any', id from public.notifications
  where recipient_profile_id = '5c444444-4444-4444-8444-444444444444'::uuid order by created_at limit 1;

set local role authenticated;
select pg_temp.as_m1();
select is(public.mark_notification_read(pg_temp.p('m1loan')), true, 'mark read: own notification');
select isnt((select read_at from public.notifications where id = pg_temp.p('m1loan')), null,
  'read_at is set');
select is(public.mark_notification_read(pg_temp.p('m1loan')), false, 'marking again reports already read');
select throws_ok($$select public.mark_notification_read(pg_temp.p('m2any'))$$, 'P0002', null,
  'another member''s notification cannot be marked (not found)');
select is(public.mark_all_notifications_read('loans'),
  (select count(*)::int from public.notifications where category = 'loans' and read_at is null),
  'mark all read by category returns the number marked');
select is((select count(*)::int from public.notifications where category = 'loans' and read_at is null),
  0, 'no unread loan notifications remain');
select ok((select count(*) from public.notifications where category <> 'loans' and read_at is null) > 0,
  'other categories stay unread');
select is(public.mark_all_notifications_read(),
  (select count(*)::int from public.notifications where read_at is null),
  'mark all read (all categories)');
select is((select count(*)::int from public.notifications where read_at is null), 0,
  'member 1 has no unread notifications');
select pg_temp.as_m2();
select ok((select count(*) from public.notifications where read_at is null) > 0,
  'member 2''s notifications are untouched');
reset role;
select is((select count(*)::int from public.audit_logs where table_name = 'public.notifications'
            and action = 'UPDATE'), 0, 'read flags are not audited (documented choice)');
select ok((select count(*) from public.audit_logs where table_name = 'public.notifications'
            and action = 'INSERT') > 0, 'notification inserts are audited');
select is(pg_temp.snapshot(), (select s from _snap),
  'notifications and read flags cause zero financial effect (snapshot unchanged)');
select is(public.notify_admins('financial', 'critical', 'probe:snapshot', 'Probe', 'Probe'), 2,
  'a direct notification fans out');
select is(pg_temp.snapshot(), (select s from _snap),
  'raising notifications changes no balance, ledger, loan or credit');

-- ===========================================================================
-- Ordering metadata and profile cascade
-- ===========================================================================
select is((select array_agg(e::text order by e) from unnest(enum_range(null::public.notification_severity)) e),
  array['critical', 'action', 'info'], 'severity sorts critical, action, info');
select is((select is_unread from public.notifications where id = pg_temp.p('m1loan')), false,
  'is_unread follows read_at');
update auth.users set encrypted_password = 'fake-hash-3'
 where id = '5c555555-5555-4555-8555-555555555555';
select is((select count(*)::int from public.notifications
            where recipient_profile_id = '5c555555-5555-4555-8555-555555555555'), 1,
  'spare account has a notification');
delete from auth.users where id = '5c555555-5555-4555-8555-555555555555';
select is((select count(*)::int from public.notifications
            where recipient_profile_id = '5c555555-5555-4555-8555-555555555555'), 0,
  'removing a profile cascades its notifications (the only allowed delete)');
select is((select count(*)::int from public.notifications
            where recipient_profile_id = '5c333333-3333-4333-8333-333333333333'::uuid), 0, 'the banned admin never received anything');

select * from finish();
rollback;
