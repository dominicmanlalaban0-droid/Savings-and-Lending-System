-- S08 · System settings (spec §3 A, §4 M4/M7, §8 table 13).
--
--   * public.system_settings — exactly one row (id boolean pk = true) holding the
--     organisation's configurable rules, seeded with the answered decisions D1–D7.
--   * Readable by every signed-in user (members need currency/locale); writable by admins
--     only (RLS + column grants); nobody may INSERT or DELETE (no privilege, no policy,
--     plus a statement trigger that refuses DELETE/TRUNCATE even for the owner).
--   * updated_at / updated_by are DB-owned (BEFORE UPDATE trigger); every change is audited.
--   * Member code generation (S04) now reads prefix/digits from the settings row for NEW
--     members only; existing codes are immutable (S04 trigger) and unchanged.
--
-- Rates are numeric percentages (never floats): default_interest_rate_monthly = % per month (D2).

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------
create table public.system_settings (
  id boolean primary key default true
    constraint system_settings_single_row check (id),
  org_name text not null
    constraint system_settings_org_name_valid
      check (btrim(org_name) <> '' and char_length(org_name) <= 120),
  -- D1: money is stored as PHP centavos everywhere; the currency is therefore fixed.
  currency text not null default 'PHP'
    constraint system_settings_currency_php check (currency = 'PHP'),
  locale text not null default 'en-PH'
    constraint system_settings_locale_format check (locale ~ '^[a-z]{2}-[A-Z]{2}$'),
  -- Letters only (+ optional trailing '-'): codes stay unambiguous, so a prefix or digit
  -- change can never produce a code that collides with an existing one.
  member_code_prefix text not null default 'M-'
    constraint system_settings_member_code_prefix_format
      check (member_code_prefix ~ '^[A-Z]{1,6}-?$'),
  member_code_digits int not null default 6
    constraint system_settings_member_code_digits_range
      check (member_code_digits between 4 and 10),
  -- D2: percent per month.
  default_interest_rate_monthly numeric(7, 4) not null default 0
    constraint system_settings_interest_rate_range
      check (default_interest_rate_monthly >= 0 and default_interest_rate_monthly < 100),
  default_interest_method text not null default 'flat'
    constraint system_settings_interest_method_valid
      check (default_interest_method in ('flat', 'diminishing')),
  -- D3: penalty -> interest -> principal. Must be a permutation of the three buckets.
  allocation_order text[] not null default '{penalty,interest,principal}'
    constraint system_settings_allocation_order_permutation
      check (
        array_ndims(allocation_order) = 1
        and cardinality(allocation_order) = 3
        and allocation_order @> array['penalty', 'interest', 'principal']
      ),
  -- D4: 5-day grace period, no penalty.
  grace_period_days int not null default 5
    constraint system_settings_grace_period_range check (grace_period_days between 0 and 365),
  penalty_enabled boolean not null default false,
  penalty_rate_monthly numeric(7, 4) not null default 0
    constraint system_settings_penalty_rate_range
      check (penalty_rate_monthly >= 0 and penalty_rate_monthly < 100),
  -- A disabled penalty must not carry a rate that later code could pick up by mistake.
  constraint system_settings_penalty_rate_requires_enabled
    check (penalty_enabled or penalty_rate_monthly = 0),
  reserve_percent numeric(5, 2) not null default 0
    constraint system_settings_reserve_percent_range
      check (reserve_percent >= 0 and reserve_percent <= 100),
  updated_at timestamptz not null default now(),
  updated_by uuid null
);

comment on table public.system_settings is
  'Organisation-wide configurable rules (spec §8 table 13). Exactly one row (id = true). '
  'Admin-only updates, audited; no INSERT/DELETE through the API.';
comment on column public.system_settings.default_interest_rate_monthly is
  'Default loan interest rate, percent per month (D2).';
comment on column public.system_settings.allocation_order is
  'Repayment allocation order (D3); always a permutation of penalty, interest, principal.';
comment on column public.system_settings.updated_by is
  'auth.uid() of the last updater; set by trigger, null for migrations.';

-- Seed the single row with the answered decisions (D1 PHP/en-PH, D2 flat/% per month,
-- D3 penalty->interest->principal, D4 5-day grace + no penalty, D7 rounding is in code).
insert into public.system_settings (id, org_name) values (true, 'Savings & Lending');

-- ---------------------------------------------------------------------------
-- Triggers: updated_at / updated_by are DB-owned; deletion is impossible.
-- ---------------------------------------------------------------------------
create function public.system_settings_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.id := old.id;  -- the single row stays the single row
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

create trigger system_settings_stamp
  before update on public.system_settings
  for each row execute function public.system_settings_stamp();

create function public.system_settings_prevent_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'system_settings row cannot be deleted' using errcode = '42501';
end;
$$;

create trigger system_settings_no_delete
  before delete or truncate on public.system_settings
  for each statement execute function public.system_settings_prevent_delete();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.system_settings enable row level security;

create policy system_settings_select_authenticated on public.system_settings
  for select to authenticated
  using (true);

create policy system_settings_update_admin on public.system_settings
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- ---------------------------------------------------------------------------
-- Privileges: no INSERT/DELETE/TRUNCATE for anyone; id, currency, updated_* not updatable.
-- ---------------------------------------------------------------------------
revoke all on table public.system_settings from public, anon, authenticated, service_role;
grant select on table public.system_settings to authenticated;
grant update (
  org_name, locale, member_code_prefix, member_code_digits,
  default_interest_rate_monthly, default_interest_method, allocation_order,
  grace_period_days, penalty_enabled, penalty_rate_monthly, reserve_percent
) on table public.system_settings to authenticated;

revoke execute on function public.system_settings_stamp()
  from public, anon, authenticated, service_role;
revoke execute on function public.system_settings_prevent_delete()
  from public, anon, authenticated, service_role;

select audit.attach('public.system_settings');

-- ---------------------------------------------------------------------------
-- Member code generation reads prefix/digits from settings (new members only).
-- ---------------------------------------------------------------------------
-- Allow codes up to the 10-digit maximum the settings permit.
alter sequence public.member_code_seq as bigint maxvalue 9999999999;

create function public.next_member_code()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_prefix text;
  v_digits int;
  v_n text;
begin
  -- Callable by API users (it is a column default), but only admins create members:
  -- a signed-in non-admin must not be able to burn Member ID numbers via /rpc.
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'only admins can allocate member codes' using errcode = '42501';
  end if;

  select s.member_code_prefix, s.member_code_digits
    into v_prefix, v_digits
    from public.system_settings s
   where s.id;
  if not found then
    raise exception 'system_settings row is missing';
  end if;

  v_n := nextval('public.member_code_seq')::text;
  -- Never let lpad() silently truncate a wider number into a duplicate-looking code.
  if char_length(v_n) > v_digits then
    raise exception 'member code number % does not fit in % digits; increase member_code_digits',
      v_n, v_digits;
  end if;
  return v_prefix || lpad(v_n, v_digits, '0');
end;
$$;

comment on function public.next_member_code() is
  'Next Member ID: settings prefix + zero-padded sequence number (settings digits). '
  'Used as the members.member_code default.';

alter table public.members
  alter column member_code set default public.next_member_code();

-- Same shape as system_settings_member_code_prefix_format + 4..10 digits. Existing M-000123
-- codes satisfy it; malformed codes are still rejected.
alter table public.members drop constraint members_member_code_format;
alter table public.members add constraint members_member_code_format
  check (member_code ~ '^[A-Z]{1,6}-?[0-9]{4,10}$');

-- The default runs with the inserting role's privileges: they need EXECUTE on the generator,
-- but no longer direct USAGE on the sequence (closes the S04 "gaps via nextval" note).
revoke execute on function public.next_member_code() from public, anon;
grant execute on function public.next_member_code() to authenticated, service_role;
revoke usage on sequence public.member_code_seq from authenticated, service_role;
