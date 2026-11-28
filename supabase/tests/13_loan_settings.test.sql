-- S19 · Loan settings: member/non-member rates, day-count convention, no compounding,
-- daily_outstanding method only, deprecated legacy rate kept in sync, privileges, audit.
begin;

select plan(38);

-- ===========================================================================
-- Structure and seeded defaults (D2 revised, D14, D16, D17)
-- ===========================================================================
select col_type_is('public', 'system_settings', 'member_interest_rate_monthly', 'numeric(7,4)',
  'member rate is numeric(7,4)');
select col_type_is('public', 'system_settings', 'nonmember_interest_rate_monthly', 'numeric(7,4)',
  'non-member rate is numeric(7,4)');
select col_type_is('public', 'system_settings', 'day_count_convention', 'text',
  'day_count_convention is text');
select col_type_is('public', 'system_settings', 'interest_compounding', 'boolean',
  'interest_compounding is boolean');
select col_not_null('public', 'system_settings', 'member_interest_rate_monthly', 'member rate not null');
select col_not_null('public', 'system_settings', 'nonmember_interest_rate_monthly', 'non-member rate not null');
select col_not_null('public', 'system_settings', 'day_count_convention', 'convention not null');
select col_not_null('public', 'system_settings', 'interest_compounding', 'compounding not null');
select col_default_is('public', 'system_settings', 'member_interest_rate_monthly', '5',
  'member rate defaults to 5');
select col_default_is('public', 'system_settings', 'nonmember_interest_rate_monthly', '10',
  'non-member rate defaults to 10');
select col_default_is('public', 'system_settings', 'day_count_convention', 'actual_days_in_month',
  'convention defaults to actual_days_in_month');
select col_default_is('public', 'system_settings', 'interest_compounding', 'false',
  'compounding defaults to false');
select col_default_is('public', 'system_settings', 'default_interest_method', 'daily_outstanding',
  'method defaults to daily_outstanding');
select has_trigger('public', 'system_settings', 'system_settings_sync_legacy_rate',
  'legacy rate sync trigger attached');
select has_trigger('public', 'system_settings', 'audit_log_change', 'audit trigger still attached');

select results_eq(
  $$select member_interest_rate_monthly, nonmember_interest_rate_monthly, day_count_convention,
           interest_compounding, default_interest_method, default_interest_rate_monthly
      from public.system_settings$$,
  $$values (5::numeric, 10::numeric, 'actual_days_in_month'::text, false, 'daily_outstanding'::text,
            5::numeric)$$,
  'seeded row carries the revised loan defaults');
select results_eq(
  $$select member_interest_rate_monthly::text, nonmember_interest_rate_monthly::text
      from public.system_settings$$,
  $$values ('5.0000'::text, '10.0000'::text)$$,
  'rates read back as exact decimal text');

select ok(
  (select count(*) = 1 from public.audit_logs
    where table_name = 'public.system_settings' and actor_id is null
      and new_data ->> 'default_interest_method' = 'daily_outstanding'),
  'the migration''s method change is in the audit log');

-- Privileges
select ok(has_column_privilege('authenticated', 'public.system_settings',
  'member_interest_rate_monthly', 'update'), 'member rate is client-updatable (RLS: admin)');
select ok(has_column_privilege('authenticated', 'public.system_settings',
  'nonmember_interest_rate_monthly', 'update'), 'non-member rate is client-updatable');
select ok(has_column_privilege('authenticated', 'public.system_settings',
  'day_count_convention', 'update'), 'convention is client-updatable');
select ok(not has_column_privilege('authenticated', 'public.system_settings',
  'interest_compounding', 'update'), 'compounding is not client-updatable');
select ok(not has_column_privilege('authenticated', 'public.system_settings',
  'default_interest_method', 'update'), 'method is not client-updatable');
select ok(not has_column_privilege('authenticated', 'public.system_settings',
  'default_interest_rate_monthly', 'update'), 'deprecated rate is not client-updatable');

-- ===========================================================================
-- Fixtures
-- ===========================================================================
set local request.jwt.claims = '';
insert into auth.users (id, email) values
  ('91111111-1111-4111-8111-111111111111', 'loan-settings-admin@example.test'),
  ('92222222-2222-4222-8222-222222222222', 'loan-settings-member@example.test');
update public.profiles set role = 'admin' where id = '91111111-1111-4111-8111-111111111111';

-- ===========================================================================
-- Member cannot change loan settings
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"92222222-2222-4222-8222-222222222222","role":"authenticated"}';
update public.system_settings set member_interest_rate_monthly = 1, day_count_convention = 'thirty_day';
select results_eq(
  $$select member_interest_rate_monthly, day_count_convention from public.system_settings$$,
  $$values (5::numeric, 'actual_days_in_month'::text)$$,
  'member UPDATE of loan settings changes nothing (RLS)');
reset role;

-- ===========================================================================
-- Admin: valid updates persist; checks reject invalid values
-- ===========================================================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"91111111-1111-4111-8111-111111111111","role":"authenticated"}';

select lives_ok(
  $$update public.system_settings
       set member_interest_rate_monthly = '4.5', nonmember_interest_rate_monthly = '99.9999',
           day_count_convention = 'actual_365'$$,
  'admin can update rates (as decimal strings) and convention');
select results_eq(
  $$select member_interest_rate_monthly::text, nonmember_interest_rate_monthly::text,
           day_count_convention, default_interest_rate_monthly::text
      from public.system_settings$$,
  $$values ('4.5000'::text, '99.9999'::text, 'actual_365'::text, '4.5000'::text)$$,
  'update persisted exactly; deprecated rate synced to the member rate');
select lives_ok($$update public.system_settings set day_count_convention = 'thirty_day'$$,
  'thirty_day convention accepted');

select throws_ok($$update public.system_settings set member_interest_rate_monthly = -0.0001$$,
  '23514', null, 'negative member rate rejected');
select throws_ok($$update public.system_settings set member_interest_rate_monthly = 100$$,
  '23514', null, 'member rate of 100% rejected');
select throws_ok($$update public.system_settings set nonmember_interest_rate_monthly = -1$$,
  '23514', null, 'negative non-member rate rejected');
select throws_ok($$update public.system_settings set nonmember_interest_rate_monthly = 100$$,
  '23514', null, 'non-member rate of 100% rejected');
select throws_ok($$update public.system_settings set day_count_convention = 'actual_360'$$,
  '23514', null, 'unknown convention rejected');
select throws_ok($$update public.system_settings set interest_compounding = true$$,
  '42501', null, 'admin cannot switch on compounding via the API');
select throws_ok($$update public.system_settings set default_interest_rate_monthly = 3$$,
  '42501', null, 'admin cannot write the deprecated rate');
reset role;
set local request.jwt.claims = '';

-- Even the owner cannot bypass the checks.
select throws_ok($$update public.system_settings set interest_compounding = true$$,
  '23514', null, 'compounding = true violates the check (D17)');
select throws_ok($$update public.system_settings set default_interest_method = 'flat'$$,
  '23514', null, 'flat method violates the check (D2 revised)');

select ok(
  (select changed_fields @> array['member_interest_rate_monthly', 'nonmember_interest_rate_monthly',
                                  'day_count_convention', 'default_interest_rate_monthly']
     from public.audit_logs
    where table_name = 'public.system_settings'
      and actor_id = '91111111-1111-4111-8111-111111111111'
    order by id limit 1),
  'admin loan-settings change is audited with the changed fields');

select * from finish();
rollback;
