-- S21 · Loan review: approve / reject (spec §4 M4 workflow 3, §6; decisions D2 revised, D5,
-- D14, D17, D18).
--
--   * profiles.linked_member_id   — D18 identity link: an ADMIN profile's personal member record
--                                   (the same member is separately linked to the admin's own
--                                   member-role login via profiles.member_id). Admin profiles
--                                   only (check). Written only by set_admin_member_link().
--   * system_settings.require_second_admin_for_admin_loans (default OFF, D18 optional rule).
--   * loans.self_approved         — true when the reviewing admin reviewed a loan of their own
--                                   member record. Computed by a trigger from reviewed_by at the
--                                   pending → approved|rejected transition (so not even the table
--                                   owner can forge it) and immutable afterwards. Exposed in
--                                   loan_details. (Set on a self-REJECTED loan too: it then means
--                                   "self-reviewed"; the D18 audit trail is the same.)
--   * public.is_self_loan(loan)   — is the caller reviewing their own loan?
--   * public.approve_loan(...)    — admins: pending → approved with bounded terms; snapshots the
--                                   rate (default: member rate) and day-count convention (D14).
--   * public.reject_loan(...)     — admins: pending → rejected; remarks required.
--   * public.set_admin_member_link(admin_profile, member) — admins; audited via profiles.
--     Set-once by self (while empty); replacing needs a DIFFERENT admin; never cleared; target
--     member must have no open loan and no loan reviewed by that admin. approve/reject REQUIRE
--     the reviewing admin to be linked (D18: the admin has a separate member account), so a
--     self review can never go unflagged.
--
-- D5: no loan limits — the approved principal may be any amount in 1 .. 1e14 centavos (it may
-- differ from the requested amount). D2 revised / D17: simple daily interest on the outstanding
-- principal; the term only drives reminders. Rates are parsed from exact decimal TEXT
-- (≤ 2 integer digits, ≤ 4 decimals) so nothing is silently rounded into numeric(7,4).
--
-- D18: the single admin MAY approve/reject their own loan; such loans are flagged
-- self_approved and every change is audited (loans + profiles + system_settings are audited,
-- actor = auth.uid()). When require_second_admin_for_admin_loans is ON, a self review is refused
-- (by the functions with a clear message, and again by the trigger for every role); a different
-- admin may review. A second admin is never required by default.
--
-- Money rules: approval/rejection is NOT money — no ledger row, no balance change. Release (S22)
-- is the first money movement. Nothing is deleted.

-- ---------------------------------------------------------------------------
-- D18 identity link on admin profiles
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column linked_member_id uuid null unique references public.members (id) on delete restrict;

alter table public.profiles
  add constraint profiles_linked_member_admin_only
    check (linked_member_id is null or role = 'admin');

comment on column public.profiles.linked_member_id is
  'D18: for ADMIN profiles only — the admin''s personal member record (also linked to the '
  'admin''s separate member-role login via profiles.member_id). Used to flag self-approved '
  'loans. Write only via set_admin_member_link().';

-- No API role may write the link directly (S04 column grants do not include it).
revoke insert (linked_member_id), update (linked_member_id)
  on table public.profiles from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- D18 optional rule
-- ---------------------------------------------------------------------------
alter table public.system_settings
  add column require_second_admin_for_admin_loans boolean not null default false;

comment on column public.system_settings.require_second_admin_for_admin_loans is
  'D18 (default OFF): when ON, an admin may not approve/reject (or, from S22, release) a loan '
  'of their own member record; a different admin must do it.';

grant update (require_second_admin_for_admin_loans) on table public.system_settings
  to authenticated;  -- RLS policy system_settings_update_admin still applies (admins only)

-- ---------------------------------------------------------------------------
-- loans.self_approved
-- ---------------------------------------------------------------------------
alter table public.loans
  add column self_approved boolean not null default false;

comment on column public.loans.self_approved is
  'D18 "Self-Approved Loan": the reviewing admin (reviewed_by) is linked to the borrower '
  '(linked_member_id or member_id). Set by trigger at review; immutable afterwards.';

-- Internal: is profile p_profile_id the borrower p_member_id (own login or D18 admin link)?
create function public.profile_is_borrower(p_profile_id uuid, p_member_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select p.linked_member_id = p_member_id or p.member_id = p_member_id
      from public.profiles p
     where p.id = p_profile_id
  ), false);
$$;

comment on function public.profile_is_borrower(uuid, uuid) is
  'Internal (D18): true iff the profile''s linked_member_id or member_id is the member.';

create function public.loans_self_approved_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.self_approved then
      raise exception 'a new loan cannot be marked self-approved' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.status = 'pending' and new.status <> 'pending' then
    -- Review transition: the flag is derived from the reviewer, never taken from input.
    new.self_approved := public.profile_is_borrower(new.reviewed_by, new.member_id);
    if new.self_approved and exists (
      select 1 from public.system_settings s
       where s.id and s.require_second_admin_for_admin_loans
    ) then
      raise exception 'loan %: a different administrator must review a loan of the reviewing '
        'administrator''s own member record (require_second_admin_for_admin_loans is on)',
        old.loan_code using errcode = '42501';
    end if;
  elsif new.self_approved is distinct from old.self_approved then
    raise exception 'loan % self-approved flag cannot be changed', old.loan_code
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger loans_self_approved_guard
  before insert or update on public.loans
  for each row execute function public.loans_self_approved_guard();

-- ---------------------------------------------------------------------------
-- is_self_loan
-- ---------------------------------------------------------------------------
create function public.is_self_loan(p_loan_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select public.profile_is_borrower((select auth.uid()), l.member_id)
      from public.loans l
     where l.id = p_loan_id
  ), false);
$$;

comment on function public.is_self_loan(uuid) is
  'D18: true iff the calling user''s linked_member_id (admin) or own member_id is the loan''s '
  'borrower. Only ever reveals "this loan is yours".';

-- ---------------------------------------------------------------------------
-- Shared review checks (internal)
-- ---------------------------------------------------------------------------
create function public.loan_review_require_allowed(p_loan public.loans)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_self boolean := public.profile_is_borrower(auth.uid(), p_loan.member_id);
begin
  -- D18: every reviewing admin must have declared their personal member record first, so a
  -- review can never happen while the admin is "unlinked" (no unflagged self review).
  if not exists (
    select 1 from public.profiles p
     where p.id = auth.uid() and p.linked_member_id is not null
  ) then
    raise exception 'link your personal member record in Settings before reviewing loans'
      using errcode = '42501';
  end if;
  if p_loan.status <> 'pending' then
    raise exception 'loan % is %: only pending loans can be reviewed', p_loan.loan_code,
      p_loan.status using errcode = '22023';
  end if;
  if v_self and exists (
    select 1 from public.system_settings s where s.id and s.require_second_admin_for_admin_loans
  ) then
    raise exception 'loan % belongs to your own member record: a different administrator must '
      'review it (Settings: require a second admin for admin loans)', p_loan.loan_code
      using errcode = '42501';
  end if;
  return v_self;
end;
$$;

comment on function public.loan_review_require_allowed(public.loans) is
  'Internal: raises unless the loan is pending and the D18 rule allows the caller to review it; '
  'returns whether it is a self loan.';

-- Trim any whitespace; blank → null.
create function public.loan_review_clean_remarks(p_remarks text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(p_remarks, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
$$;

-- ---------------------------------------------------------------------------
-- approve_loan
-- ---------------------------------------------------------------------------
create function public.approve_loan(
  p_loan_id uuid,
  p_principal_centavos bigint,
  p_monthly_rate_percent text default null,
  p_term_months integer default null,
  p_remarks text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
  v_settings public.system_settings%rowtype;
  v_rate_text text := btrim(p_monthly_rate_percent);
  v_rate numeric(7, 4);
  v_term integer;
  v_remarks text := public.loan_review_clean_remarks(p_remarks);
  v_self boolean;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'only administrators can approve loans' using errcode = '42501';
  end if;
  if p_loan_id is null or p_principal_centavos is null then
    raise exception 'the loan and the principal are required' using errcode = '22004';
  end if;

  select l.* into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found then
    raise exception 'loan not found' using errcode = '22023';
  end if;
  v_self := public.loan_review_require_allowed(v_loan);

  -- D5: no limit vs the requested amount or savings; data sanity only.
  if p_principal_centavos <= 0 then
    raise exception 'the principal must be greater than zero' using errcode = '22023';
  end if;
  if p_principal_centavos > 100000000000000 then
    raise exception 'the principal exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;

  select s.* into v_settings from public.system_settings s where s.id;
  if not found then
    raise exception 'system_settings row is missing';
  end if;

  if v_rate_text is null or v_rate_text = '' then
    v_rate := v_settings.member_interest_rate_monthly;  -- D2: default member rate
  elsif v_rate_text !~ '^[0-9]{1,2}(\.[0-9]{1,4})?$' then
    raise exception 'the monthly rate must be a percentage from 0 to below 100 with at most 4 decimal places'
      using errcode = '22023';
  else
    v_rate := v_rate_text::numeric(7, 4);
  end if;

  v_term := coalesce(p_term_months, (
    select a.requested_term_months from public.loan_applications a
     where a.id = v_loan.application_id
  ));
  if v_term < 1 or v_term > 120 then
    raise exception 'the loan term must be between 1 and 120 months' using errcode = '22023';
  end if;

  if char_length(v_remarks) > 500 then
    raise exception 'the remarks must be at most 500 characters' using errcode = '22023';
  end if;

  update public.loans
     set status = 'approved',
         principal_centavos = p_principal_centavos,
         monthly_rate_percent = v_rate,
         day_count_convention = v_settings.day_count_convention,  -- D14 snapshot
         term_months = v_term,
         reviewed_by = auth.uid(),
         reviewed_at = now(),
         review_remarks = v_remarks,
         self_approved = v_self  -- recomputed by loans_self_approved_guard
   where id = v_loan.id;

  return v_loan.id;
end;
$$;

comment on function public.approve_loan(uuid, bigint, text, integer, text) is
  'Admins only. pending → approved: principal 1..1e14 centavos (D5), monthly rate as exact '
  'decimal text (default: settings member rate, D2), term 1..120 (default: requested), day-count '
  'convention snapshotted (D14); flags self_approved (D18). No ledger effect.';

-- ---------------------------------------------------------------------------
-- reject_loan
-- ---------------------------------------------------------------------------
create function public.reject_loan(p_loan_id uuid, p_remarks text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_loan public.loans%rowtype;
  v_remarks text := public.loan_review_clean_remarks(p_remarks);
  v_self boolean;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'only administrators can reject loans' using errcode = '42501';
  end if;
  if p_loan_id is null then
    raise exception 'the loan is required' using errcode = '22004';
  end if;

  select l.* into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found then
    raise exception 'loan not found' using errcode = '22023';
  end if;
  v_self := public.loan_review_require_allowed(v_loan);

  if v_remarks is null or v_remarks !~ '[^[:space:]]' then
    raise exception 'a reason (remarks) is required to reject a loan' using errcode = '22023';
  end if;
  if char_length(v_remarks) > 500 then
    raise exception 'the remarks must be at most 500 characters' using errcode = '22023';
  end if;

  update public.loans
     set status = 'rejected',
         reviewed_by = auth.uid(),
         reviewed_at = now(),
         review_remarks = v_remarks,
         self_approved = v_self
   where id = v_loan.id;

  return v_loan.id;
end;
$$;

comment on function public.reject_loan(uuid, text) is
  'Admins only. pending → rejected with required remarks; same D18 flag/second-admin rule.';

-- ---------------------------------------------------------------------------
-- set_admin_member_link (D18)
-- ---------------------------------------------------------------------------
create function public.set_admin_member_link(p_admin_profile_id uuid, p_member_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'only administrators can link an admin to a member record'
      using errcode = '42501';
  end if;
  if p_admin_profile_id is null then
    raise exception 'the admin profile is required' using errcode = '22004';
  end if;

  select p.* into v_profile from public.profiles p where p.id = p_admin_profile_id for update;
  if not found or v_profile.role <> 'admin' then
    raise exception 'only an administrator profile can be linked to a personal member record'
      using errcode = '22023';
  end if;
  -- D18: a link is never cleared (an unlinked admin cannot review anyway, but clearing would
  -- hide who the admin is as a borrower).
  if p_member_id is null then
    raise exception 'an administrator''s personal member record can never be cleared; a '
      'different administrator may replace it' using errcode = '42501';
  end if;
  if not exists (select 1 from public.members m where m.id = p_member_id) then
    raise exception 'member not found' using errcode = '22023';
  end if;
  if v_profile.linked_member_id is not distinct from p_member_id then
    return;
  end if;
  -- Set-once by self: an admin may set their OWN link only while it is empty. Replacing an
  -- existing link (or setting another admin's) is done by a DIFFERENT admin.
  if v_profile.id = auth.uid() and v_profile.linked_member_id is not null then
    raise exception 'your personal member record is already linked: only a different '
      'administrator can change it' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.profiles p
     where p.linked_member_id = p_member_id and p.id <> v_profile.id
  ) then
    raise exception 'that member record is already linked to another administrator'
      using errcode = '23505';
  end if;
  -- Link guard on the target: never link to a member with an open loan, or with any loan this
  -- admin reviewed (history can never be relabelled as "not self").
  if exists (
    select 1 from public.loans l
     where l.member_id = p_member_id
       and (l.status not in ('rejected', 'fully_paid') or l.reviewed_by = v_profile.id)
  ) then
    raise exception 'that member record has an open loan or a loan reviewed by this '
      'administrator: it cannot be linked' using errcode = '42501';
  end if;
  -- Nor move a link away from a member whose loan still awaits review or release.
  if v_profile.linked_member_id is not null and exists (
    select 1 from public.loans l
     where l.member_id = v_profile.linked_member_id and l.status in ('pending', 'approved')
  ) then
    raise exception 'the currently linked member record has a pending or approved loan: the '
      'link cannot change until it is released or rejected' using errcode = '42501';
  end if;

  update public.profiles set linked_member_id = p_member_id where id = v_profile.id;
end;
$$;

comment on function public.set_admin_member_link(uuid, uuid) is
  'Admins only (D18): sets an admin profile''s personal member record. Own link: set once while '
  'empty; replacing needs a different admin; never cleared. Target must have no open loan and no '
  'loan reviewed by that admin. Audited (profiles). Reviews require the link.';

-- ---------------------------------------------------------------------------
-- loan_details: + reviewed_by, self_approved (appended; security_invoker kept)
-- ---------------------------------------------------------------------------
create or replace view public.loan_details
with (security_invoker = true)
as
select
  l.id,
  l.loan_code,
  l.application_id,
  a.application_code,
  l.member_id,
  m.member_code,
  m.full_name as borrower_name,
  l.status,
  a.requested_amount_centavos,
  a.requested_term_months,
  a.purpose,
  a.submitted_by_admin,
  a.submitted_at,
  l.principal_centavos,
  l.monthly_rate_percent,
  'daily_outstanding'::text as interest_method,
  l.day_count_convention,
  l.term_months,
  l.loan_date,
  l.due_date,
  l.reviewed_at,
  l.review_remarks,
  l.released_at,
  l.created_at,
  l.updated_at,
  l.reviewed_by,
  l.self_approved
from public.loans l
join public.loan_applications a on a.id = l.application_id
join public.members m on m.id = l.member_id;

comment on view public.loan_details is
  'Loan + application + borrower (spec M4 fields). interest_method is always daily_outstanding '
  '(D2 revised); self_approved = D18 Self-Approved Loan. Balances are derived later (S24). '
  'security_invoker.';

revoke all on table public.loan_details from public, anon, authenticated, service_role;
grant select on table public.loan_details to authenticated;

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------
revoke execute on function public.approve_loan(uuid, bigint, text, integer, text)
  from public, anon, service_role;
grant execute on function public.approve_loan(uuid, bigint, text, integer, text) to authenticated;

revoke execute on function public.reject_loan(uuid, text) from public, anon, service_role;
grant execute on function public.reject_loan(uuid, text) to authenticated;

revoke execute on function public.set_admin_member_link(uuid, uuid)
  from public, anon, service_role;
grant execute on function public.set_admin_member_link(uuid, uuid) to authenticated;

revoke execute on function public.is_self_loan(uuid) from public, anon, service_role;
grant execute on function public.is_self_loan(uuid) to authenticated;

revoke execute on function public.profile_is_borrower(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.loans_self_approved_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_review_require_allowed(public.loans)
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_review_clean_remarks(text)
  from public, anon, authenticated, service_role;
