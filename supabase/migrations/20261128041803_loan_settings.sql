-- S19 · Loan settings aligned with the revised interest decisions (D2 revised, D14–D17).
--
--   * Interest is simple, daily, on the outstanding principal only (D2 revised, D17):
--     default_interest_method may only be 'daily_outstanding'; interest_compounding is
--     pinned to false by a check.
--   * Separate member / non-member monthly rates (D2: 5% / 10% per month; D16: non-member
--     rate stored for later use).
--   * Configurable day-count convention (D14), default 'actual_days_in_month'. The pure
--     engine in src/lib/loans/interest.ts implements all three values.
--   * default_interest_rate_monthly (S08) is DEPRECATED: it is kept only for compatibility,
--     is no longer client-updatable, and a trigger keeps it equal to
--     member_interest_rate_monthly.
--
-- Rates are numeric percentages per month (never floats). The settings row update below runs
-- through the existing audit trigger (actor null = migration).

-- ---------------------------------------------------------------------------
-- Interest method: only daily accrual on the outstanding principal (D2 revised)
-- ---------------------------------------------------------------------------
alter table public.system_settings
  drop constraint system_settings_interest_method_valid;

alter table public.system_settings
  add column member_interest_rate_monthly numeric(7, 4) not null default 5
    constraint system_settings_member_interest_rate_range
      check (member_interest_rate_monthly >= 0 and member_interest_rate_monthly < 100),
  add column nonmember_interest_rate_monthly numeric(7, 4) not null default 10
    constraint system_settings_nonmember_interest_rate_range
      check (nonmember_interest_rate_monthly >= 0 and nonmember_interest_rate_monthly < 100),
  add column day_count_convention text not null default 'actual_days_in_month'
    constraint system_settings_day_count_convention_valid
      check (day_count_convention in ('actual_days_in_month', 'actual_365', 'thirty_day')),
  add column interest_compounding boolean not null default false
    constraint system_settings_interest_compounding_off check (not interest_compounding);

-- ---------------------------------------------------------------------------
-- Deprecated S08 rate stays in sync with the member rate (DB-owned from now on)
-- ---------------------------------------------------------------------------
create function public.system_settings_sync_legacy_rate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.default_interest_rate_monthly := new.member_interest_rate_monthly;
  return new;
end;
$$;

create trigger system_settings_sync_legacy_rate
  before insert or update on public.system_settings
  for each row execute function public.system_settings_sync_legacy_rate();

revoke execute on function public.system_settings_sync_legacy_rate()
  from public, anon, authenticated, service_role;

-- Move the single row onto the revised method (audited; the trigger syncs the legacy rate).
update public.system_settings set default_interest_method = 'daily_outstanding';

alter table public.system_settings
  alter column default_interest_method set default 'daily_outstanding',
  add constraint system_settings_interest_method_valid
    check (default_interest_method = 'daily_outstanding');

comment on column public.system_settings.default_interest_method is
  'Interest method (D2 revised): always ''daily_outstanding'' = simple interest accrued daily '
  'on the outstanding principal. Not client-updatable.';
comment on column public.system_settings.default_interest_rate_monthly is
  'DEPRECATED (S19): mirror of member_interest_rate_monthly, kept in sync by trigger '
  'system_settings_sync_legacy_rate. Read member_/nonmember_interest_rate_monthly instead.';
comment on column public.system_settings.member_interest_rate_monthly is
  'Loan interest rate for members, percent per month (D2: 5).';
comment on column public.system_settings.nonmember_interest_rate_monthly is
  'Loan interest rate for non-members, percent per month (D2: 10). Stored for later; '
  'members-only lending for now (D16).';
comment on column public.system_settings.day_count_convention is
  'Daily-rate convention (D14): actual_days_in_month = monthly rate / days in that calendar '
  'month (default); actual_365 = monthly rate x 12 / 365; thirty_day = monthly rate / 30.';
comment on column public.system_settings.interest_compounding is
  'Always false (D17): simple interest; unpaid interest never earns interest.';

-- ---------------------------------------------------------------------------
-- Privileges: admins edit the new rates/convention (RLS policy from S08 still applies);
-- method, compounding and the deprecated rate are not client-updatable.
-- ---------------------------------------------------------------------------
revoke update (default_interest_rate_monthly, default_interest_method)
  on table public.system_settings from authenticated;
grant update (member_interest_rate_monthly, nonmember_interest_rate_monthly, day_count_convention)
  on table public.system_settings to authenticated;
