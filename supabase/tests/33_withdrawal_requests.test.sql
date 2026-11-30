-- S37c · Member withdrawal requests (D32; D9, D12, D13, D18, D25, D26, D29): table, guards, RLS,
-- member + admin RPCs (driven as the API role with JWT claims), Released ≤ Approved for every
-- role, savings validation at approval / modification / release, zero balance effect before
-- release, release through the shared withdrawal posting path, notifications, audit.
-- Everything is rolled back.
begin;

select plan(145);

-- ===========================================================================
-- Structure & privileges
-- ===========================================================================
select has_table('public', 'withdrawal_requests', 'withdrawal_requests table exists');
select ok((select relrowsecurity from pg_class where oid = 'public.withdrawal_requests'::regclass),
  'RLS is enabled on withdrawal_requests');
select ok(has_table_privilege('authenticated', 'public.withdrawal_requests', 'select')
          and not has_table_privilege('authenticated', 'public.withdrawal_requests', 'insert')
          and not has_table_privilege('authenticated', 'public.withdrawal_requests', 'update')
          and not has_table_privilege('authenticated', 'public.withdrawal_requests', 'delete')
          and not has_table_privilege('authenticated', 'public.withdrawal_requests', 'truncate'),
  'authenticated: SELECT only (no direct API writes)');
select ok(not has_table_privilege('anon', 'public.withdrawal_requests', 'select')
          and not has_table_privilege('anon', 'public.withdrawal_requests', 'insert')
          and not has_table_privilege('service_role', 'public.withdrawal_requests', 'insert')
          and not has_table_privilege('service_role', 'public.withdrawal_requests', 'update'),
  'anon and service_role have no access');
select has_trigger('public', 'withdrawal_requests', 'audit_log_change',
  'withdrawal_requests are audited');
select is((select pg_get_constraintdef(c.oid) from pg_constraint c
            where c.conrelid = 'public.withdrawal_requests'::regclass
              and c.conname = 'withdrawal_requests_released_le_approved'),
  'CHECK (((released_amount_centavos IS NULL) OR ((approved_amount_centavos IS NOT NULL) AND (released_amount_centavos <= approved_amount_centavos))))',
  'D32: table CHECK released ≤ approved exists');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute'))
             from unnest(array[
               'public.submit_withdrawal_request(bigint, date, text)',
               'public.respond_withdrawal_request(uuid, text)',
               'public.cancel_withdrawal_request(uuid)',
               'public.approve_withdrawal_request(uuid, bigint, text)',
               'public.modify_approved_withdrawal(uuid, bigint, text)',
               'public.request_withdrawal_info(uuid, text)',
               'public.reject_withdrawal_request(uuid, text)',
               'public.release_withdrawal_request(uuid, bigint, date, public.payment_method, uuid, text)',
               'public.withdrawal_request_queue(public.withdrawal_request_status, uuid)']) f),
  'request RPCs: authenticated only (anon refused)');
select ok((select bool_and(not has_function_privilege('authenticated', f, 'execute')
                           and not has_function_privilege('anon', f, 'execute')
                           and not has_function_privilege('service_role', f, 'execute'))
             from unnest(array[
               'public.withdrawal_request_available_centavos(uuid, uuid)',
               'public.withdrawal_request_lock_admin(uuid)',
               'public.withdrawal_request_lock_own(uuid)',
               'public.withdrawal_request_lock_member(uuid)',
               'public.withdrawal_request_check_available(public.withdrawal_requests, bigint, text)',
               'public.withdrawal_request_notify_approved(uuid, bigint)',
               'public.withdrawal_requests_before_update()']) f),
  'internal helpers are not executable by API roles');
select ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""'])
             from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('submit_withdrawal_request', 'respond_withdrawal_request',
                'cancel_withdrawal_request', 'approve_withdrawal_request',
                'modify_approved_withdrawal', 'request_withdrawal_info',
                'reject_withdrawal_request', 'release_withdrawal_request',
                'withdrawal_request_queue')),
  'request RPCs are SECURITY DEFINER with an empty search_path');

-- ===========================================================================
-- Fixture (as postgres)
-- ===========================================================================
create temporary table _ids (k text primary key, id uuid not null) on commit drop;
grant select, insert on _ids to authenticated, anon;

set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('5e111111-1111-4111-8111-111111111111', 'wr.admin@example.test'),
  ('5e222222-2222-4222-8222-222222222222', 'wr.member1@example.test'),
  ('5e333333-3333-4333-8333-333333333333', 'wr.member2@example.test'),
  ('5e444444-4444-4444-8444-444444444444', 'wr.adminown@example.test'),
  ('5e555555-5555-4555-8555-555555555555', 'wr.inactive@example.test');
update public.profiles set role = 'admin' where id = '5e111111-1111-4111-8111-111111111111';
insert into public.members (id, full_name, status, date_joined) values
  ('5ea00000-0000-4000-8000-00000000000a', 'Fake WR Xray', 'active', '2018-01-01'),
  ('5ea00000-0000-4000-8000-00000000000b', 'Fake WR Yankee', 'active', '2018-01-01'),
  ('5ea00000-0000-4000-8000-00000000000c', 'Fake WR Zulu (admin own)', 'active', '2018-01-01'),
  ('5ea00000-0000-4000-8000-00000000000d', 'Fake WR Whiskey', 'active', '2018-01-01');
update public.profiles set member_id = '5ea00000-0000-4000-8000-00000000000a'
 where id = '5e222222-2222-4222-8222-222222222222';
update public.profiles set member_id = '5ea00000-0000-4000-8000-00000000000b'
 where id = '5e333333-3333-4333-8333-333333333333';
update public.profiles set member_id = '5ea00000-0000-4000-8000-00000000000c'
 where id = '5e444444-4444-4444-8444-444444444444';
update public.profiles set member_id = '5ea00000-0000-4000-8000-00000000000d'
 where id = '5e555555-5555-4555-8555-555555555555';
-- D18: the admin's personal member record is Zulu (separate member login above).
update public.profiles set linked_member_id = '5ea00000-0000-4000-8000-00000000000c'
 where id = '5e111111-1111-4111-8111-111111111111';
insert into public.financial_accounts (id, name, type) values
  ('5ef00000-0000-4000-8000-000000000001', 'Fake WR Cash', 'cash'),
  ('5ef00000-0000-4000-8000-000000000002', 'Fake WR Empty', 'cash');

create function pg_temp.p(pk text) returns uuid language sql stable as $$
  select id from _ids where _ids.k = pk;
$$;
create function pg_temp.as_admin() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5e111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
$$;
create function pg_temp.as_m1() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5e222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
$$;
create function pg_temp.as_m2() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5e333333-3333-4333-8333-333333333333","role":"authenticated"}', true);
$$;
create function pg_temp.as_m3() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5e444444-4444-4444-8444-444444444444","role":"authenticated"}', true);
$$;
create function pg_temp.as_m4() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"5e555555-5555-4555-8555-555555555555","role":"authenticated"}', true);
$$;
grant execute on function pg_temp.p(text), pg_temp.as_admin(), pg_temp.as_m1(), pg_temp.as_m2(),
  pg_temp.as_m3(), pg_temp.as_m4() to authenticated, anon;

-- Owner-side readers (bypass RLS on purpose).
create function pg_temp.req(pk text) returns public.withdrawal_requests language sql stable as $$
  select * from public.withdrawal_requests where id = pg_temp.p(pk);
$$;
create function pg_temp.n_member(p_key text) returns integer language sql stable as $$
  select count(*)::int from public.notifications where audience = 'member' and event_key = p_key;
$$;
create function pg_temp.n_admin(p_key text) returns integer language sql stable as $$
  select count(*)::int from public.notifications where audience = 'admin' and event_key = p_key;
$$;
create function pg_temp.body(p_key text) returns text language sql stable as $$
  select body from public.notifications where audience = 'member' and event_key = p_key;
$$;
create function pg_temp.active_admins() returns integer language sql stable as $$
  select count(*)::int from public.profiles p join auth.users u on u.id = p.id
   where p.role = 'admin' and u.deleted_at is null
     and (u.banned_until is null or u.banned_until <= now());
$$;
create function pg_temp.savings(p_m uuid) returns numeric language sql stable as $$
  select public.member_savings_centavos(p_m);
$$;
create function pg_temp.snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'totals', (select jsonb_agg(to_jsonb(t) order by t.member_id) from public.member_contribution_totals t),
    'balances', (select jsonb_agg(to_jsonb(b) order by b.account_id) from public.account_balances b),
    'ledger', (select count(*) from public.financial_transactions),
    'contributions', (select count(*) from public.contributions),
    'allocations', (select count(*) from public.withdrawal_allocations),
    'eligible', (select jsonb_agg(public.profit_eligible_units(m.id, 'savings_balance_at_cutoff',
                   '2024-01-01', public.manila_today()) order by m.id) from public.members m),
    'dashboard_savings', (select sum(t.total_savings_centavos) from public.member_contribution_totals t)
  );
$$;

-- Savings (verified): Xray 1000.00, Yankee 500.00, Zulu 300.00, Whiskey 200.00.
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values
  ('cx', public.record_contribution('5ea00000-0000-4000-8000-00000000000a', '2025-01-10', 100000,
    'cash', '5ef00000-0000-4000-8000-000000000001')),
  ('cy', public.record_contribution('5ea00000-0000-4000-8000-00000000000b', '2025-01-10', 50000,
    'cash', '5ef00000-0000-4000-8000-000000000001')),
  ('cz', public.record_contribution('5ea00000-0000-4000-8000-00000000000c', '2025-01-10', 30000,
    'cash', '5ef00000-0000-4000-8000-000000000001')),
  ('cw', public.record_contribution('5ea00000-0000-4000-8000-00000000000d', '2025-01-10', 20000,
    'cash', '5ef00000-0000-4000-8000-000000000001'));
reset role;
update public.members set status = 'inactive' where id = '5ea00000-0000-4000-8000-00000000000d';

create temporary table _snap (k text primary key, v jsonb) on commit drop;
insert into _snap values ('before', pg_temp.snapshot());

-- ===========================================================================
-- Submit (D32: above available savings allowed)
-- ===========================================================================
set local role authenticated;
select pg_temp.as_m1();
select lives_ok($$insert into _ids values ('r1', public.submit_withdrawal_request(500000,
    public.manila_today() + 7, 'School fees'))$$,
  'D32: a member may request more than their available savings');
reset role;
select is((select concat_ws('|', r.status, r.requested_amount_centavos, r.member_id,
                            r.requested_by, r.code ~ '^WR-[0-9]{6}$')
             from pg_temp.req('r1') r),
  'pending|500000|5ea00000-0000-4000-8000-00000000000a|5e222222-2222-4222-8222-222222222222|t',
  'request stored pending with requested amount, own member and requester, WR code');
select is(pg_temp.n_member('withdrawal_request_submitted:' || pg_temp.p('r1')), 1,
  'member notified once: request submitted');
select ok(pg_temp.body('withdrawal_request_submitted:' || pg_temp.p('r1'))
            ~ 'pending review\. Nothing has been deducted',
  'submitted notice says pending, nothing deducted');
select is(pg_temp.n_admin('withdrawal_request_submitted:' || pg_temp.p('r1')),
  pg_temp.active_admins(), 'every active admin notified once: new request awaiting approval');
select is((select concat_ws('|', category, severity, link_path, status_label)
             from public.notifications
            where audience = 'admin' and event_key = 'withdrawal_request_submitted:' || pg_temp.p('r1')
              and recipient_profile_id = '5e111111-1111-4111-8111-111111111111'),
  'withdrawals|action|/admin/withdrawal-requests|Pending approval',
  'admin notice: withdrawals / action / queue link');

set local role authenticated;
select pg_temp.as_m1();
select throws_ok($$select public.submit_withdrawal_request(0)$$, '22023', null,
  'zero amount refused');
select throws_ok($$select public.submit_withdrawal_request(100000000000001)$$, '22023', null,
  'amount above the S13 cap refused');
select throws_ok($$select public.submit_withdrawal_request(100, public.manila_today() - 1)$$,
  '22023', null, 'requested release date in the past refused');
select pg_temp.as_admin();
select throws_ok($$select public.submit_withdrawal_request(100)$$, '42501', null,
  'an admin profile (no member_id) cannot submit');

-- ===========================================================================
-- Admin: approve validation, request info, member response
-- ===========================================================================
select throws_like($$select public.approve_withdrawal_request(pg_temp.p('r1'), 500000, 'full')$$,
  '%exceeds the member''s available savings of 100000 centavos%',
  'approve above available savings refused with a clear error');
select throws_ok($$select public.approve_withdrawal_request(pg_temp.p('r1'), 60000)$$, '22023',
  'a reason is required when the approved amount differs from the requested amount',
  'approve ≠ requested without a reason refused');
select throws_ok($$select public.approve_withdrawal_request(pg_temp.p('r1'), 60000, '   ')$$,
  '22023', null, 'blank reason counts as no reason');
select throws_ok($$select public.request_withdrawal_info(pg_temp.p('r1'), '  ')$$, '22023', null,
  'info request needs a message');
select lives_ok($$select public.request_withdrawal_info(pg_temp.p('r1'),
    'Please confirm what the funds are for')$$, 'admin requests more information');
reset role;
select is((select concat_ws('|', r.status, r.info_round, r.info_request) from pg_temp.req('r1') r),
  'needs_info|1|Please confirm what the funds are for', 'status needs_info with the message');
select is(pg_temp.n_member('withdrawal_info_requested:' || pg_temp.p('r1') || '.1'), 1,
  'member notified once: more information needed');
select ok((select severity = 'action' and body ~ 'Please confirm what the funds are for'
             from public.notifications
            where event_key = 'withdrawal_info_requested:' || pg_temp.p('r1') || '.1'),
  'needs-info notice is an action and carries the message');

-- Member isolation.
set local role authenticated;
select pg_temp.as_m2();
select is((select count(*)::int from public.withdrawal_requests where id = pg_temp.p('r1')), 0,
  'member B cannot see member A''s request');
select throws_ok($$select public.respond_withdrawal_request(pg_temp.p('r1'), 'hijack')$$, '42501',
  'withdrawal request not found', 'member B cannot respond to member A''s request');
select throws_ok($$select public.cancel_withdrawal_request(pg_temp.p('r1'))$$, '42501',
  'withdrawal request not found', 'member B cannot cancel member A''s request');
select pg_temp.as_m1();
select is((select count(*)::int from public.withdrawal_requests), 1,
  'member A sees exactly their own request');
select throws_ok($$select public.approve_withdrawal_request(pg_temp.p('r1'), 1000, 'x')$$,
  '42501', null, 'member cannot approve');
select throws_ok($$select public.request_withdrawal_info(pg_temp.p('r1'), 'x')$$, '42501', null,
  'member cannot request info');
select throws_ok($$select public.reject_withdrawal_request(pg_temp.p('r1'), 'x')$$, '42501', null,
  'member cannot reject');
select throws_ok($$select public.modify_approved_withdrawal(pg_temp.p('r1'), 1000, 'x')$$,
  '42501', null, 'member cannot modify an approval');
select throws_ok($$select public.release_withdrawal_request(pg_temp.p('r1'), 1000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$, '42501', null,
  'member cannot release');
select throws_ok($$select * from public.withdrawal_request_queue()$$, '42501', null,
  'member cannot read the admin queue');
select throws_ok($$update public.withdrawal_requests set status = 'cancelled'
    where id = pg_temp.p('r1')$$, '42501', null, 'member cannot UPDATE the table directly');

select lives_ok($$select public.respond_withdrawal_request(pg_temp.p('r1'),
    'Tuition for next semester')$$, 'member responds');
select throws_ok($$select public.respond_withdrawal_request(pg_temp.p('r1'), 'again')$$, '22023',
  null, 'cannot respond when no information is requested');
reset role;
select is((select concat_ws('|', r.status, r.member_response) from pg_temp.req('r1') r),
  'pending|Tuition for next semester', 'response stored; request back to pending');
select is(pg_temp.n_admin('withdrawal_request_responded:' || pg_temp.p('r1') || '.1'),
  pg_temp.active_admins(), 'admins notified once: member responded (action)');

-- Approve a lower amount with a reason.
set local role authenticated;
select pg_temp.as_admin();
select lives_ok($$select public.approve_withdrawal_request(pg_temp.p('r1'), 60000,
    'Limited to part of available savings')$$, 'admin approves a lower amount with a reason');
select throws_ok($$select public.approve_withdrawal_request(pg_temp.p('r1'), 60000, 'again')$$,
  '22023', null, 'double approval refused');
reset role;
select is((select concat_ws('|', r.status, r.requested_amount_centavos, r.approved_amount_centavos,
                            r.approval_version, r.decision_reason, r.approved_by, r.self_approved)
             from pg_temp.req('r1') r),
  'approved|500000|60000|1|Limited to part of available savings|5e111111-1111-4111-8111-111111111111|f',
  'approved: three amounts kept separately, reason, approver, not self-approved');
select ok(pg_temp.body('withdrawal_approved:' || pg_temp.p('r1') || '.1')
            ~ 'approved for ₱600\.00; you requested ₱5,000\.00 — reason: Limited'
          and pg_temp.body('withdrawal_approved:' || pg_temp.p('r1') || '.1')
            ~ 'Nothing has been deducted from your savings yet',
  'approval notice: approved amount, differs from requested, nothing deducted until release');
select is(pg_temp.n_admin('withdrawal_approved:' || pg_temp.p('r1') || '.1'),
  pg_temp.active_admins(), 'admins notified once: approved awaiting release');

-- ===========================================================================
-- Released ≤ Approved; modify; D26; release
-- ===========================================================================
set local role authenticated;
select pg_temp.as_admin();
select throws_ok($$select public.release_withdrawal_request(pg_temp.p('r1'), 60001,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$, '23514', null,
  'D32: release above the approved amount refused by the RPC (23514)');
select throws_ok($$select public.modify_approved_withdrawal(pg_temp.p('r1'), 80000, ' ')$$,
  '22023', null, 'modification requires a reason');
select throws_like($$select public.modify_approved_withdrawal(pg_temp.p('r1'), 100001, 'more')$$,
  '%exceeds the member''s available savings%', 'modification above available savings refused');
select lives_ok($$select public.modify_approved_withdrawal(pg_temp.p('r1'), 80000,
    'Member confirmed a larger need')$$, 'admin modifies the approved amount');
reset role;
select is((select concat_ws('|', r.status, r.approved_amount_centavos, r.approval_version,
                            r.decision_reason) from pg_temp.req('r1') r),
  'approved|80000|2|Member confirmed a larger need', 'approved amount modified (version 2)');
select ok(exists (select 1 from public.audit_logs a
                   where a.table_name = 'public.withdrawal_requests'
                     and a.record_id = pg_temp.p('r1')::text and a.action = 'UPDATE'
                     and a.old_data ->> 'approved_amount_centavos' = '60000'
                     and a.new_data ->> 'approved_amount_centavos' = '80000'
                     and a.actor_id = '5e111111-1111-4111-8111-111111111111'),
  'audit row records the approved amount change old → new and the admin');
select ok(pg_temp.n_member('withdrawal_approved:' || pg_temp.p('r1') || '.2') = 1
          and pg_temp.body('withdrawal_approved:' || pg_temp.p('r1') || '.2')
            ~ 'previously approved: ₱600\.00',
  'member notified once of the modified approval');

-- Zero effect before release.
select is(pg_temp.snapshot(), (select v from _snap where k = 'before'),
  'no balance / ledger / allocation / eligible / report effect before release');

set local role authenticated;
select pg_temp.as_admin();
select throws_like($$select public.release_withdrawal_request(pg_temp.p('r1'), 80000,
    public.manila_today() + 1, 'cash', '5ef00000-0000-4000-8000-000000000001')$$,
  'future-dated actual transactions are not allowed%', 'D26: future release date refused');
select throws_like($$select public.release_withdrawal_request(pg_temp.p('r1'), 80000,
    public.manila_today() - 1, 'cash', '5ef00000-0000-4000-8000-000000000001')$$,
  '%before the approval date%', 'release dated before the approval refused');
select throws_like($$select public.release_withdrawal_request(pg_temp.p('r1'), 80000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000002')$$,
  'insufficient funds%', 'D12: release from a fund location without enough money refused');
reset role;
select is((pg_temp.req('r1')).status::text, 'approved', 'failed release left the request approved');
select is(pg_temp.snapshot(), (select v from _snap where k = 'before'),
  'failed releases rolled back completely');

set local role authenticated;
select pg_temp.as_admin();
select lives_ok($$insert into _ids values ('c1', public.release_withdrawal_request(pg_temp.p('r1'),
    80000, public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001', 'REL-001'))$$,
  'release of the approved amount (equal is allowed)');
select throws_ok($$select public.release_withdrawal_request(pg_temp.p('r1'), 1000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$, '22023', null,
  'double release refused');
reset role;
select is((select concat_ws('|', r.status, r.requested_amount_centavos, r.approved_amount_centavos,
                            r.released_amount_centavos, r.released_on = public.manila_today(),
                            r.released_contribution_id = pg_temp.p('c1'), r.released_by)
             from pg_temp.req('r1') r),
  'released|500000|80000|80000|t|t|5e111111-1111-4111-8111-111111111111',
  'request released with all three amounts and the linked withdrawal');
select is((select count(*)::int from public.contributions c
            where c.member_id = '5ea00000-0000-4000-8000-00000000000a'
              and c.kind = 'withdrawal'),
  1, 'exactly one withdrawal contribution posted');
select is((select concat_ws('|', c.kind, c.status, c.amount_centavos, c.txn_date = public.manila_today(),
                            c.reference_no, c.account_id)
             from public.contributions c where c.id = pg_temp.p('c1')),
  'withdrawal|verified|80000|t|REL-001|5ef00000-0000-4000-8000-000000000001',
  'the posted withdrawal is verified, dated the release date, with the reference');
select is((select count(*)::int from public.financial_transactions t
            where t.source_table = 'public.contributions' and t.source_id = pg_temp.p('c1')
              and t.direction = 'out' and t.amount_centavos = 80000
              and t.approval_status = 'approved'),
  1, 'exactly one approved outgoing ledger row');
select is((select concat_ws('|', a.amount_centavos, a.from_profit_credits_centavos,
                            a.from_eligible_centavos, a.total_savings_after)
             from public.withdrawal_allocations a where a.contribution_id = pg_temp.p('c1')),
  '80000|0|80000|20000', 'D25 component split recorded with the remaining savings');
select is(pg_temp.savings('5ea00000-0000-4000-8000-00000000000a'), 20000::numeric,
  'remaining savings = 1000.00 − 800.00');
select is(pg_temp.n_member('withdrawal_released:' || pg_temp.p('r1')), 1,
  'member notified once: released');
select ok(pg_temp.body('withdrawal_released:' || pg_temp.p('r1'))
            ~ '₱800\.00 from withdrawal request WR-[0-9]+ was released to you on .*reference REL-001.*Remaining savings: ₱200\.00',
  'released notice: amount, date, reference, remaining savings');
select is((select count(*)::int from public.notifications
            where event_key like 'withdrawal_released:%' and audience = 'member'
              and entity_id = pg_temp.p('r1')), 1, 'no duplicate released notices');

-- ===========================================================================
-- Direct writes: Released ≤ Approved and immutability hold for the table owner too
-- ===========================================================================
set local role authenticated;
select pg_temp.as_m2();
select lives_ok($$insert into _ids values ('r2', public.submit_withdrawal_request(10000))$$,
  'member B submits a request');
select pg_temp.as_admin();
-- An extra 250.00 contribution, reversed after the approval below (savings drop, D36 allows it:
-- a correction is not a withdrawal).
insert into _ids values ('cy2', public.record_contribution('5ea00000-0000-4000-8000-00000000000b',
  public.manila_today(), 25000, 'cash', '5ef00000-0000-4000-8000-000000000001'));
select lives_ok($$select public.approve_withdrawal_request(pg_temp.p('r2'), 10000)$$,
  'approve the full amount without a reason');
-- A real, separately recorded withdrawal of 200.00 (direct admin path stays available).
insert into _ids values ('c2', public.record_contribution('5ea00000-0000-4000-8000-00000000000b',
  public.manila_today(), 20000, 'cash', '5ef00000-0000-4000-8000-000000000001', null, null,
  'withdrawal'));
reset role;
select throws_ok($$update public.withdrawal_requests
     set status = 'released', released_amount_centavos = 20000, released_on = current_date,
         released_contribution_id = pg_temp.p('c2'),
         released_by = '5e111111-1111-4111-8111-111111111111', released_at = now()
   where id = pg_temp.p('r2')$$, '23514',
  'new row for relation "withdrawal_requests" violates check constraint "withdrawal_requests_released_le_approved"',
  'D32: owner UPDATE releasing more than approved violates the table CHECK');
select throws_ok($$update public.withdrawal_requests set requested_amount_centavos = 1
   where id = pg_temp.p('r2')$$, '42501', null,
  'requested amount can never change (owner included)');
select throws_ok($$update public.withdrawal_requests set released_amount_centavos = 1
   where id = pg_temp.p('r1')$$, '42501', null, 'released fields never change once set');
select throws_ok($$update public.withdrawal_requests set status = 'approved'
   where id = pg_temp.p('r1')$$, '42501', null, 'a released request is terminal');
select throws_ok($$delete from public.withdrawal_requests where id = pg_temp.p('r2')$$, '42501',
  null, 'requests cannot be deleted');
select throws_ok($$insert into public.withdrawal_requests (member_id, requested_by,
    requested_amount_centavos, status) values ('5ea00000-0000-4000-8000-00000000000b',
    '5e333333-3333-4333-8333-333333333333', 100, 'approved')$$, '23514', null,
  'a request can only be created pending');
select throws_ok($$update public.withdrawal_requests set status = 'pending'
   where id = pg_temp.p('r2')$$, '42501', null, 'approved → pending is not a legal transition');

-- Release re-checks savings (dropped after approval): Yankee 750.00 − 200.00 (c2) − 250.00 (c3,
-- within available savings) = 300.00, then the 250.00 contribution is reversed → 50.00.
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('c3', public.record_contribution('5ea00000-0000-4000-8000-00000000000b',
  public.manila_today(), 25000, 'cash', '5ef00000-0000-4000-8000-000000000001', null, null,
  'withdrawal'));
insert into _ids values ('cy2r', public.reverse_contribution(pg_temp.p('cy2'), 'Recorded twice'));
select throws_like($$select public.release_withdrawal_request(pg_temp.p('r2'), 10000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$,
  'cannot release: 10000 centavos exceeds the member''s available savings of 5000 centavos%',
  'savings dropped after approval → release refused');
select throws_ok($$select public.reject_withdrawal_request(pg_temp.p('r2'), '  ')$$, '22023', null,
  'rejection needs a non-blank reason');
select lives_ok($$select public.reject_withdrawal_request(pg_temp.p('r2'),
    'Savings no longer cover the approved amount')$$, 'admin rejects the approved request');
select throws_ok($$select public.release_withdrawal_request(pg_temp.p('r2'), 1000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$, '22023', null,
  'release of a rejected request refused');
reset role;
select is((select concat_ws('|', r.status, r.rejection_reason, r.rejected_by)
             from pg_temp.req('r2') r),
  'rejected|Savings no longer cover the approved amount|5e111111-1111-4111-8111-111111111111',
  'rejected with reason and admin');
select ok(pg_temp.n_member('withdrawal_rejected:' || pg_temp.p('r2')) = 1
          and pg_temp.body('withdrawal_rejected:' || pg_temp.p('r2'))
            ~ 'Reason: Savings no longer cover the approved amount',
  'member notified once: rejected with the reason');

-- Cancel; pending / cancelled cannot be released.
set local role authenticated;
select pg_temp.as_m2();
select lives_ok($$insert into _ids values ('r3', public.submit_withdrawal_request(1000))$$,
  'member B submits another request');
select lives_ok($$insert into _ids values ('r4', public.submit_withdrawal_request(2000))$$,
  'and a third');
select pg_temp.as_admin();
select throws_ok($$select public.release_withdrawal_request(pg_temp.p('r4'), 1000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$, '22023', null,
  'release of a pending request refused');
select throws_ok($$select public.modify_approved_withdrawal(pg_temp.p('r4'), 1000, 'x')$$, '22023',
  null, 'modify of a pending request refused');
select throws_ok($$select public.cancel_withdrawal_request(pg_temp.p('r3'))$$, '42501', null,
  'an admin cannot cancel a member request (member action)');
select pg_temp.as_m2();
select lives_ok($$select public.cancel_withdrawal_request(pg_temp.p('r3'))$$,
  'member cancels own pending request');
select throws_ok($$select public.cancel_withdrawal_request(pg_temp.p('r3'))$$, '22023', null,
  'cannot cancel twice');
select pg_temp.as_admin();
select throws_ok($$select public.release_withdrawal_request(pg_temp.p('r3'), 1000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$, '22023', null,
  'release of a cancelled request refused');
select throws_ok($$select public.approve_withdrawal_request(pg_temp.p('r3'), 1000)$$, '22023',
  null, 'approval of a cancelled request refused');
reset role;
select is((pg_temp.req('r3')).status::text, 'cancelled', 'request cancelled');
select is(pg_temp.n_admin('withdrawal_request_cancelled:' || pg_temp.p('r3')),
  pg_temp.active_admins(), 'admins notified once of the cancellation');

-- ===========================================================================
-- Other approved requests reserve savings; queue flags
-- ===========================================================================
set local role authenticated;
select pg_temp.as_m1();
select lives_ok($$insert into _ids values ('r5', public.submit_withdrawal_request(15000))$$,
  'member A requests 150.00 (savings 200.00)');
select lives_ok($$insert into _ids values ('r6', public.submit_withdrawal_request(15000))$$,
  'member A requests another 150.00');
select pg_temp.as_admin();
select lives_ok($$select public.approve_withdrawal_request(pg_temp.p('r5'), 15000)$$,
  'first approved');
select throws_like($$select public.approve_withdrawal_request(pg_temp.p('r6'), 15000)$$,
  '%available savings of 5000 centavos (savings 20000 centavos minus 15000 centavos already approved%',
  'second refused: other approved-not-released requests reserve savings');
select is((select concat_ws('|', q.requested_amount_centavos, q.savings_centavos,
                            q.reserved_by_others_centavos, q.available_centavos,
                            q.exceeds_available, q.member_code is not null)
             from public.withdrawal_request_queue() q where q.id = pg_temp.p('r6')),
  '15000|20000|15000|5000|t|t', 'queue: savings, reserved, available, exceeds flag');
select is((select q.exceeds_available from public.withdrawal_request_queue() q
            where q.id = pg_temp.p('r5')), false, 'queue: the approved request fits');
select is((select count(*)::int from public.withdrawal_request_queue('pending', null) q
            where q.member_id = '5ea00000-0000-4000-8000-00000000000a'), 1,
  'queue status filter');
select is((select count(*)::int from public.withdrawal_request_queue(null,
            '5ea00000-0000-4000-8000-00000000000b')), 3, 'queue member filter');
select is((select q.released_contribution_code ~ '^CT-' and q.released_reference_no = 'REL-001'
             from public.withdrawal_request_queue('released', null) q
            where q.id = pg_temp.p('r1')), true, 'queue shows the posted withdrawal and reference');

-- ===========================================================================
-- D13 inactive member; D18 self-approval
-- ===========================================================================
select pg_temp.as_m4();
select lives_ok($$insert into _ids values ('r7', public.submit_withdrawal_request(5000))$$,
  'D13: an inactive member may request a withdrawal');
select pg_temp.as_admin();
select lives_ok($$select public.approve_withdrawal_request(pg_temp.p('r7'), 5000)$$,
  'approve for the inactive member');
select lives_ok($$select public.release_withdrawal_request(pg_temp.p('r7'), 4000,
    public.manila_today(), 'bank_transfer', '5ef00000-0000-4000-8000-000000000001')$$,
  'D13: release (less than approved) to the inactive member');
reset role;
select is((select concat_ws('|', r.status, r.approved_amount_centavos, r.released_amount_centavos)
             from pg_temp.req('r7') r), 'released|5000|4000', 'released ≤ approved stored');

set local role authenticated;
select pg_temp.as_m3();
select lives_ok($$insert into _ids values ('r8', public.submit_withdrawal_request(10000))$$,
  'admin''s own member account requests a withdrawal');
select pg_temp.as_admin();
select lives_ok($$select public.approve_withdrawal_request(pg_temp.p('r8'), 10000)$$,
  'the admin approves their own request (no second admin required)');
select is((select q.self_approved from public.withdrawal_request_queue() q
            where q.id = pg_temp.p('r8')), true, 'D18: flagged self_approved in the admin queue');
select is((select q.self_approved from public.withdrawal_request_queue() q
            where q.id = pg_temp.p('r5')), false, 'other approvals are not self-approved');

-- ===========================================================================
-- D36 · reservations limit direct admin withdrawals; the request release is unaffected
-- ===========================================================================
-- Zulu: savings 300.00, r8 approved 100.00 (reserved) → available 200.00.
select ok(pg_get_functiondef('public.record_contribution(uuid, date, bigint, public.payment_method, uuid, text, text, public.contribution_kind)'::regprocedure)
            ~ 'withdrawal_reservation_guard'
          and pg_get_functiondef('public.adjust_contribution(uuid, bigint, uuid, date, text)'::regprocedure)
            ~ 'withdrawal_reservation_guard'
          and pg_get_functiondef('public.release_withdrawal_request(uuid, bigint, date, public.payment_method, uuid, text)'::regprocedure)
            !~ 'withdrawal_reservation_guard',
  'D36: direct withdrawal paths use the reservation guard; the request release does not');
select ok(not has_function_privilege('authenticated',
            'public.withdrawal_reservation_guard(uuid, bigint)', 'execute'),
  'the reservation guard is internal');
select throws_like($$select public.record_contribution('5ea00000-0000-4000-8000-00000000000c',
    public.manila_today(), 20001, 'cash', '5ef00000-0000-4000-8000-000000000001', null, null,
    'withdrawal')$$,
  'withdrawal of 20001 centavos exceeds the member''s available savings of 20000 centavos (savings 30000 centavos minus 10000 centavos Pending Approved Withdrawal%',
  'D36: a direct withdrawal cannot consume the Pending Approved Withdrawal reservation');
select lives_ok($$insert into _ids values ('cz2', public.record_contribution(
    '5ea00000-0000-4000-8000-00000000000c', public.manila_today(), 20000, 'cash',
    '5ef00000-0000-4000-8000-000000000001', null, null, 'withdrawal'))$$,
  'D36: a direct withdrawal within savings − reservations is allowed');
select lives_ok($$select public.release_withdrawal_request(pg_temp.p('r8'), 10000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$,
  'D36: the approved request still releases (its own reservation never blocks it)');
reset role;
select is(pg_temp.savings('5ea00000-0000-4000-8000-00000000000c'), 0::numeric,
  'savings fully used: 300.00 − 200.00 direct − 100.00 released');

-- Adjustment of a direct withdrawal (replacement) is limited the same way.
-- Whiskey: savings 160.00 after r7; direct 10.00 → 150.00; r9 approved 100.00 → available 50.00.
set local role authenticated;
select pg_temp.as_admin();
insert into _ids values ('cw2', public.record_contribution('5ea00000-0000-4000-8000-00000000000d',
  public.manila_today(), 1000, 'cash', '5ef00000-0000-4000-8000-000000000001', null, null,
  'withdrawal'));
select pg_temp.as_m4();
insert into _ids values ('r9', public.submit_withdrawal_request(10000));
select pg_temp.as_admin();
select lives_ok($$select public.approve_withdrawal_request(pg_temp.p('r9'), 10000)$$,
  'approve 100.00 for Whiskey (reserved)');
select throws_like($$select public.adjust_contribution(pg_temp.p('cw2'), 6001,
    '5ef00000-0000-4000-8000-000000000001', public.manila_today(), 'correction')$$,
  '%exceeds the member''s available savings of 6000 centavos%',
  'D36: an adjusted withdrawal cannot consume the reservation (whole adjustment rolled back)');
select lives_ok($$select public.adjust_contribution(pg_temp.p('cw2'), 6000,
    '5ef00000-0000-4000-8000-000000000001', public.manila_today(), 'correction')$$,
  'D36: an adjusted withdrawal within available savings is allowed');
select lives_ok($$select public.release_withdrawal_request(pg_temp.p('r9'), 10000,
    public.manila_today(), 'cash', '5ef00000-0000-4000-8000-000000000001')$$,
  'the reserved request still releases after the adjustment');
reset role;
select is(pg_temp.savings('5ea00000-0000-4000-8000-00000000000d'), 0::numeric,
  'Whiskey savings: 160.00 − 60.00 adjusted withdrawal − 100.00 released');

-- ===========================================================================
-- D37 · approve while needs_info needs a reason; reject after approval returns the reservation
-- ===========================================================================
set local role authenticated;
select pg_temp.as_m2();
insert into _ids values ('r10', public.submit_withdrawal_request(1000));
select pg_temp.as_admin();
select lives_ok($$select public.request_withdrawal_info(pg_temp.p('r10'),
    'Which account should receive it?')$$, 'admin asks for information');
select throws_ok($$select public.approve_withdrawal_request(pg_temp.p('r10'), 1000)$$, '22023',
  'a documented reason is required to approve a request that is still awaiting the member''s information',
  'D37: approving from needs_info without a reason refused (even for the requested amount)');
select lives_ok($$select public.approve_withdrawal_request(pg_temp.p('r10'), 1000,
    'Enough information on file')$$, 'D37: approving from needs_info with a documented reason');
reset role;
select is((select concat_ws('|', r.status, r.approved_amount_centavos, r.decision_reason,
                            r.info_request, r.member_response is null)
             from pg_temp.req('r10') r),
  'approved|1000|Enough information on file|Which account should receive it?|t',
  'D37: the unanswered information request stays on the record');
select ok(exists (select 1 from public.audit_logs a
                   where a.table_name = 'public.withdrawal_requests'
                     and a.record_id = pg_temp.p('r10')::text
                     and a.old_data ->> 'status' = 'needs_info'
                     and a.new_data ->> 'status' = 'approved'
                     and a.new_data ->> 'info_request' = 'Which account should receive it?'),
  'D37: the audit history shows approval over the unanswered request');
select is(public.withdrawal_request_available_centavos('5ea00000-0000-4000-8000-00000000000b'),
  4000::numeric, 'D36: Yankee available = 50.00 savings − 10.00 reserved');
set local role authenticated;
select pg_temp.as_admin();
select throws_ok($$select public.reject_withdrawal_request(pg_temp.p('r10'), '')$$, '22023', null,
  'D37: rejecting an approved request needs a reason');
select lives_ok($$select public.reject_withdrawal_request(pg_temp.p('r10'),
    'Member asked to stop')$$, 'D37: approved request rejected before release');
reset role;
select is(public.withdrawal_request_available_centavos('5ea00000-0000-4000-8000-00000000000b'),
  5000::numeric, 'D36: the reservation returns to available savings on rejection');
select is(pg_temp.n_member('withdrawal_rejected:' || pg_temp.p('r10')), 1,
  'D37: member notified of the rejection after approval');
select is((select count(*)::int from public.contributions c
            where c.member_id = '5ea00000-0000-4000-8000-00000000000b'
              and c.remarks like '%' || (pg_temp.req('r10')).code || '%'), 0,
  'D36: the reservation never touched the ledger');
set local role authenticated;
select pg_temp.as_admin();
select throws_ok($$select public.reject_withdrawal_request(pg_temp.p('r1'), 'too late')$$,
  '22023', null, 'D37: a released request cannot be rejected');
select pg_temp.as_m1();
select throws_ok($$select public.cancel_withdrawal_request(pg_temp.p('r1'))$$, '22023', null,
  'D37: a released request cannot be cancelled');
reset role;
select ok(exists (select 1 from public.audit_logs a
                   where a.table_name = 'public.withdrawal_requests'
                     and a.record_id = pg_temp.p('r3')::text
                     and a.new_data ->> 'status' = 'cancelled'),
  'D36: cancellation is audited');
set local role authenticated;
select pg_temp.as_admin();

-- ===========================================================================
-- anon; audit trail
-- ===========================================================================
reset role;
set local role anon;
select throws_ok($$select public.submit_withdrawal_request(100)$$, '42501', null,
  'anon cannot submit');
select throws_ok($$select count(*) from public.withdrawal_requests$$, '42501', null,
  'anon cannot read requests');
select throws_ok($$select public.approve_withdrawal_request(pg_temp.p('r4'), 100)$$, '42501', null,
  'anon cannot approve');
reset role;

select is((select string_agg(a.action || ':' || coalesce(a.new_data ->> 'status', ''), ','
                             order by a.id)
             from public.audit_logs a
            where a.table_name = 'public.withdrawal_requests'
              and a.record_id = pg_temp.p('r1')::text),
  'INSERT:pending,UPDATE:needs_info,UPDATE:pending,UPDATE:approved,UPDATE:approved,UPDATE:released',
  'audit rows for every transition of a request (incl. the amount modification)');
select is((select count(*)::int from public.audit_logs a
            where a.table_name = 'public.withdrawal_requests'
              and a.record_id = pg_temp.p('r2')::text), 3,
  'audit rows: insert, approve, reject');
select is((select count(*)::int from public.withdrawal_requests r
            where r.status not in ('released')
              and exists (select 1 from public.contributions c
                           where c.remarks like '%' || r.code || '%')), 0,
  'no unreleased request ever posted a contribution');

select * from finish();
rollback;
