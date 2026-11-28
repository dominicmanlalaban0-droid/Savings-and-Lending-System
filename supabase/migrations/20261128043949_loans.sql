-- S20 · Loan application (spec §4 M4 workflow 1–2; decisions D1, D2 revised, D5, D14, D16, D17).
--
--   * public.loan_status        — the M4 statuses as an enum.
--   * public.loan_applications  — what the borrower asked for (amount in bigint centavos, D1;
--                                 term in months; purpose). Immutable once submitted.
--   * public.loans              — one loan per application, created PENDING together with the
--                                 application. Approval-time terms (principal, monthly rate,
--                                 day-count convention, term) are filled by S21; release fields
--                                 (loan date, due date) by S22.
--   * public.submit_loan_application(...)       — members: the caller's own member record.
--   * public.admin_create_loan_application(...) — admins: on a member's behalf.
--   * public.loan_details       — security_invoker view: loan + application + borrower code/name
--                                 + interest_method = 'daily_outstanding' (D2 revised).
--
-- Interest model (D2 revised, D14, D17): simple interest accrued daily on the OUTSTANDING
-- PRINCIPAL at a monthly rate; no flat/add-on interest and no amortization schedule. The term
-- and due date only drive reminders/monitoring (S19 reminderDueDates), never interest. The rate
-- (default: system_settings.member_interest_rate_monthly) and the day-count convention are
-- SNAPSHOTTED onto the loan at approval (S21) so later settings changes never alter a loan.
--
-- D5: no limits — no maximum amount vs savings, no maximum number of open loans/applications,
-- no co-makers. The only bounds are data sanity (amount 1 centavo .. 1e14 centavos, term 1..120).
-- D16: borrowers are members only (member_id not null); only ACTIVE members may apply.
--
-- Money rules (AGENTS.md):
--   2. An application / pending loan is NOT money: no ledger row, no contribution, no balance or
--      total changes. Releasing (S22) is the first money movement.
--   3. Nothing is ever deleted or truncated (every role, incl. the owner). Applications never
--      change; a loan changes only through the status machine below, and its approval-time terms
--      are frozen once approved (release fields once released).
--   4. Application + loan are inserted in one function call (one transaction); a deferred
--      constraint trigger proves every application has its loan at commit.
--
-- Status machine (BEFORE UPDATE trigger, applies to every role incl. the table owner):
--   pending        → approved | rejected
--   approved       → released
--   released       → active
--   active         → partially_paid | fully_paid | overdue
--   partially_paid → partially_paid | fully_paid | overdue
--   overdue        → partially_paid | fully_paid | active
--   rejected, fully_paid: terminal. Every other pair (including X → X except
--   partially_paid → partially_paid) raises.
--
-- Security: RLS — a member reads only their own applications/loans; admins read all; anon
-- nothing. No API role (anon, authenticated, service_role) has INSERT/UPDATE/DELETE/TRUNCATE.
-- Both tables audited (audit.attach).

-- ---------------------------------------------------------------------------
-- Status enum
-- ---------------------------------------------------------------------------
create type public.loan_status as enum (
  'pending', 'approved', 'released', 'active', 'partially_paid', 'fully_paid', 'overdue',
  'rejected'
);

comment on type public.loan_status is
  'Loan statuses (spec M4). Transitions are enforced by trigger loans_before_update.';

-- Pure transition table (used by the trigger; also asserted pair-by-pair in pgTAP).
create function public.loan_status_transition_allowed(
  p_from public.loan_status,
  p_to public.loan_status
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case p_from
    when 'pending' then p_to in ('approved', 'rejected')
    when 'approved' then p_to = 'released'
    when 'released' then p_to = 'active'
    when 'active' then p_to in ('partially_paid', 'fully_paid', 'overdue')
    when 'partially_paid' then p_to in ('partially_paid', 'fully_paid', 'overdue')
    when 'overdue' then p_to in ('partially_paid', 'fully_paid', 'active')
    else false -- rejected, fully_paid: terminal
  end;
$$;

comment on function public.loan_status_transition_allowed(public.loan_status, public.loan_status) is
  'True iff a loan may move from p_from to p_to (spec M4 status machine).';

-- ---------------------------------------------------------------------------
-- loan_applications
-- ---------------------------------------------------------------------------
create sequence public.loan_application_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.loan_applications (
  id uuid primary key default gen_random_uuid(),
  application_code text not null unique
    default ('LA-' || lpad(nextval('public.loan_application_code_seq')::text, 6, '0'))
    constraint loan_applications_code_format check (application_code ~ '^LA-[0-9]{6}$'),
  member_id uuid not null references public.members (id) on delete restrict,
  requested_amount_centavos bigint not null
    constraint loan_applications_amount_positive check (requested_amount_centavos > 0)
    constraint loan_applications_amount_cap
      check (requested_amount_centavos <= 100000000000000),
  requested_term_months integer not null
    constraint loan_applications_term_range check (requested_term_months between 1 and 120),
  purpose text not null
    constraint loan_applications_purpose_valid
      check (purpose ~ '[^[:space:]]' and char_length(purpose) <= 500),
  submitted_by uuid not null references public.profiles (id) on delete restrict,
  submitted_by_admin boolean not null default false,
  submitted_at timestamptz not null default now()
);

alter sequence public.loan_application_code_seq
  owned by public.loan_applications.application_code;

create index loan_applications_member_idx on public.loan_applications (member_id, submitted_at);
create index loan_applications_submitted_by_idx on public.loan_applications (submitted_by);

comment on table public.loan_applications is
  'Loan applications (spec M4 workflow 1). Immutable; never deleted. Each has exactly one loan '
  '(public.loans). Write only via submit_loan_application() / admin_create_loan_application().';
comment on column public.loan_applications.requested_amount_centavos is
  'Requested amount in centavos (D1). D5: no limit beyond data sanity; the admin decides.';
comment on column public.loan_applications.requested_term_months is
  'Requested term in months. Under D2 (revised) the term only drives reminders.';
comment on column public.loan_applications.submitted_by_admin is
  'True when an administrator created the application on the member''s behalf.';

-- ---------------------------------------------------------------------------
-- loans
-- ---------------------------------------------------------------------------
create sequence public.loan_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.loans (
  id uuid primary key default gen_random_uuid(),
  loan_code text not null unique
    default ('LN-' || lpad(nextval('public.loan_code_seq')::text, 6, '0'))
    constraint loans_code_format check (loan_code ~ '^LN-[0-9]{6}$'),
  application_id uuid not null unique
    references public.loan_applications (id) on delete restrict,
  member_id uuid not null references public.members (id) on delete restrict,
  status public.loan_status not null default 'pending',

  -- Approval-time terms (S21). Frozen once the loan leaves 'pending'.
  principal_centavos bigint null
    constraint loans_principal_range
      check (principal_centavos is null
             or (principal_centavos > 0 and principal_centavos <= 100000000000000)),
  monthly_rate_percent numeric(7, 4) null
    constraint loans_rate_range
      check (monthly_rate_percent is null
             or (monthly_rate_percent >= 0 and monthly_rate_percent < 100)),
  day_count_convention text null
    constraint loans_day_count_convention_valid
      check (day_count_convention is null
             or day_count_convention in ('actual_days_in_month', 'actual_365', 'thirty_day')),
  term_months integer null
    constraint loans_term_range check (term_months is null or term_months between 1 and 120),
  reviewed_by uuid null references public.profiles (id) on delete restrict,
  reviewed_at timestamptz null,
  review_remarks text null
    constraint loans_review_remarks_valid
      check (review_remarks is null
             or (review_remarks ~ '[^[:space:]]' and char_length(review_remarks) <= 500)),

  -- Release (S22). Frozen once the loan leaves 'approved'.
  loan_date date null
    constraint loans_loan_date_sane check (loan_date is null or loan_date >= date '2000-01-01'),
  due_date date null,
  released_by uuid null references public.profiles (id) on delete restrict,
  released_at timestamptz null,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint loans_due_after_release
    check (due_date is null or loan_date is null or due_date >= loan_date),
  -- Which fields each status requires (pending: none; rejected: a reviewed reason and no terms;
  -- approved: terms; released and later: terms + release).
  constraint loans_status_fields check (
    case status
      when 'pending' then
        principal_centavos is null and monthly_rate_percent is null
        and day_count_convention is null and term_months is null
        and reviewed_by is null and reviewed_at is null and review_remarks is null
        and loan_date is null and due_date is null and released_by is null
        and released_at is null
      when 'rejected' then
        principal_centavos is null and monthly_rate_percent is null
        and day_count_convention is null and term_months is null
        and reviewed_by is not null and reviewed_at is not null and review_remarks is not null
        and loan_date is null and due_date is null and released_by is null
        and released_at is null
      when 'approved' then
        principal_centavos is not null and monthly_rate_percent is not null
        and day_count_convention is not null and term_months is not null
        and reviewed_by is not null and reviewed_at is not null
        and loan_date is null and due_date is null and released_by is null
        and released_at is null
      else
        principal_centavos is not null and monthly_rate_percent is not null
        and day_count_convention is not null and term_months is not null
        and reviewed_by is not null and reviewed_at is not null
        and loan_date is not null and due_date is not null and released_by is not null
        and released_at is not null
    end
  )
);

create index loans_member_idx on public.loans (member_id, status);
create index loans_status_idx on public.loans (status, created_at);
create index loans_reviewed_by_idx on public.loans (reviewed_by);
create index loans_released_by_idx on public.loans (released_by);

comment on table public.loans is
  'Loans (spec M4). Created PENDING with its application; PENDING loans have no balance effect. '
  'Status changes only along the M4 status machine (trigger loans_before_update). Never deleted.';
comment on column public.loans.principal_centavos is
  'Approved principal in centavos (D1), set at approval (S21). Outstanding principal is derived '
  'from repayments (S24), never stored here.';
comment on column public.loans.monthly_rate_percent is
  'Monthly interest rate in percent, snapshotted at approval (D2: default '
  'system_settings.member_interest_rate_monthly). Simple daily interest on the outstanding '
  'principal (D17: no compounding).';
comment on column public.loans.day_count_convention is
  'Daily-rate convention snapshotted from system_settings at approval (D14).';
comment on column public.loans.term_months is
  'Approved term in months; reminders/monitoring only (D2 revised).';
comment on column public.loans.loan_date is 'Release date (S22).';
comment on column public.loans.due_date is
  'Last reminder date (S22); reminders/monitoring only, interest accrues until paid.';

-- ---------------------------------------------------------------------------
-- Guards (BEFORE triggers fire for every role, including the owner)
-- ---------------------------------------------------------------------------

-- Applications: the submitter must match the flag (the member's own profile, or an admin).
create function public.loan_applications_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.submitted_by_admin then
    if not exists (
      select 1 from public.profiles p where p.id = new.submitted_by and p.role = 'admin'
    ) then
      raise exception 'an application marked as admin-submitted must be submitted by an admin'
        using errcode = '42501';
    end if;
  elsif not exists (
    select 1 from public.profiles p where p.id = new.submitted_by and p.member_id = new.member_id
  ) then
    raise exception 'a member can only apply for their own loan' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger loan_applications_before_insert
  before insert on public.loan_applications
  for each row execute function public.loan_applications_before_insert();

create function public.loan_applications_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'loan application % cannot be changed', old.application_code
    using errcode = '42501';
end;
$$;

create trigger loan_applications_no_update
  before update on public.loan_applications
  for each row execute function public.loan_applications_immutable();

create trigger loan_applications_no_delete
  before delete on public.loan_applications
  for each row execute function public.ledger_prevent_delete();

create trigger loan_applications_no_truncate
  before truncate on public.loan_applications
  for each statement execute function public.ledger_prevent_delete();

-- Every application has its loan by commit (application + loan are created atomically).
create function public.loan_applications_have_loan()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from public.loans l where l.application_id = new.id) then
    raise exception 'loan application % has no loan', new.application_code
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create constraint trigger loan_applications_have_loan
  after insert on public.loan_applications
  deferrable initially deferred
  for each row execute function public.loan_applications_have_loan();

-- Loans: always created pending, for the application's own member.
create function public.loans_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'pending' then
    raise exception 'a loan is always created as pending' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.loan_applications a
     where a.id = new.application_id and a.member_id = new.member_id
  ) then
    raise exception 'a loan must belong to the member of its application' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger loans_before_insert
  before insert on public.loans
  for each row execute function public.loans_before_insert();

-- Status machine + frozen fields.
create function public.loans_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id <> old.id
     or new.loan_code <> old.loan_code
     or new.application_id <> old.application_id
     or new.member_id <> old.member_id
     or new.created_at <> old.created_at then
    raise exception 'loan % identity fields cannot be changed', old.loan_code
      using errcode = '42501';
  end if;

  if not public.loan_status_transition_allowed(old.status, new.status) then
    raise exception 'invalid loan status transition % -> % (loan %)', old.status, new.status,
      old.loan_code using errcode = '23514';
  end if;

  -- Approval-time terms are frozen once the loan is no longer pending.
  if old.status <> 'pending' and (
       new.principal_centavos is distinct from old.principal_centavos
       or new.monthly_rate_percent is distinct from old.monthly_rate_percent
       or new.day_count_convention is distinct from old.day_count_convention
       or new.term_months is distinct from old.term_months
       or new.reviewed_by is distinct from old.reviewed_by
       or new.reviewed_at is distinct from old.reviewed_at
       or new.review_remarks is distinct from old.review_remarks) then
    raise exception 'loan % approval terms cannot be changed after review', old.loan_code
      using errcode = '42501';
  end if;

  -- Release fields are frozen once the loan has been released.
  if old.status not in ('pending', 'approved') and (
       new.loan_date is distinct from old.loan_date
       or new.due_date is distinct from old.due_date
       or new.released_by is distinct from old.released_by
       or new.released_at is distinct from old.released_at) then
    raise exception 'loan % release details cannot be changed after release', old.loan_code
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create trigger loans_before_update
  before update on public.loans
  for each row execute function public.loans_before_update();

create trigger loans_set_updated_at
  before update on public.loans
  for each row execute function public.set_updated_at();

create trigger loans_no_delete
  before delete on public.loans
  for each row execute function public.ledger_prevent_delete();

create trigger loans_no_truncate
  before truncate on public.loans
  for each statement execute function public.ledger_prevent_delete();

-- ---------------------------------------------------------------------------
-- Shared creation path (NOT callable by API roles; runs inside the SECURITY DEFINER callers)
-- ---------------------------------------------------------------------------
create function public.create_loan_application_record(
  p_member_id uuid,
  p_amount_centavos bigint,
  p_term_months integer,
  p_purpose text,
  p_submitted_by uuid,
  p_by_admin boolean
)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_member public.members%rowtype;
  -- Trim any whitespace (spaces, tabs, newlines), not only spaces.
  v_purpose text := regexp_replace(p_purpose, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_application_id uuid;
  v_loan_id uuid;
begin
  if p_amount_centavos is null or p_term_months is null or v_purpose is null then
    raise exception 'amount, term and purpose are required' using errcode = '22004';
  end if;
  if p_amount_centavos <= 0 then
    raise exception 'the loan amount must be greater than zero' using errcode = '22023';
  end if;
  if p_amount_centavos > 100000000000000 then
    raise exception 'the loan amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;
  if p_term_months < 1 or p_term_months > 120 then
    raise exception 'the loan term must be between 1 and 120 months' using errcode = '22023';
  end if;
  if v_purpose = '' then
    raise exception 'the loan purpose is required' using errcode = '22023';
  end if;
  if char_length(v_purpose) > 500 then
    raise exception 'the loan purpose must be at most 500 characters' using errcode = '22023';
  end if;

  -- Lock the member row so a concurrent deactivation cannot interleave (D16: active members).
  select m.* into v_member from public.members m where m.id = p_member_id for share;
  if not found then
    raise exception 'member not found' using errcode = '22023';
  end if;
  if v_member.status <> 'active' then
    raise exception 'member % is %: only active members can apply for a loan',
      v_member.member_code, v_member.status using errcode = '42501';
  end if;

  insert into public.loan_applications (
    member_id, requested_amount_centavos, requested_term_months, purpose, submitted_by,
    submitted_by_admin
  ) values (
    v_member.id, p_amount_centavos, p_term_months, v_purpose, p_submitted_by, p_by_admin
  )
  returning id into v_application_id;

  insert into public.loans (application_id, member_id, status)
  values (v_application_id, v_member.id, 'pending')
  returning id into v_loan_id;

  return v_loan_id;
end;
$$;

comment on function public.create_loan_application_record(uuid, bigint, integer, text, uuid,
  boolean) is
  'Internal: validates and inserts an application + its pending loan. Not callable by API roles.';

-- ---------------------------------------------------------------------------
-- submit_loan_application (members)
-- ---------------------------------------------------------------------------
create function public.submit_loan_application(
  p_amount_centavos bigint,
  p_term_months integer,
  p_purpose text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_member_id uuid;
begin
  if v_uid is null then
    raise exception 'sign in to apply for a loan' using errcode = '42501';
  end if;
  -- The borrower is the caller's own member record (never taken from input).
  select p.member_id into v_member_id from public.profiles p where p.id = v_uid;
  if v_member_id is null then
    raise exception 'only members can apply for a loan' using errcode = '42501';
  end if;
  return public.create_loan_application_record(
    v_member_id, p_amount_centavos, p_term_months, p_purpose, v_uid, false
  );
end;
$$;

comment on function public.submit_loan_application(bigint, integer, text) is
  'Active members only. Creates a loan application and its PENDING loan for the caller''s own '
  'member record; returns the loan id. No ledger effect (D5: no amount/count limits).';

-- ---------------------------------------------------------------------------
-- admin_create_loan_application (admins, on a member's behalf)
-- ---------------------------------------------------------------------------
create function public.admin_create_loan_application(
  p_member_id uuid,
  p_amount_centavos bigint,
  p_term_months integer,
  p_purpose text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can create a loan application for a member'
      using errcode = '42501';
  end if;
  if p_member_id is null then
    raise exception 'the member is required' using errcode = '22004';
  end if;
  return public.create_loan_application_record(
    p_member_id, p_amount_centavos, p_term_months, p_purpose, auth.uid(), true
  );
end;
$$;

comment on function public.admin_create_loan_application(uuid, bigint, integer, text) is
  'Admins only. Creates a loan application (submitted_by_admin = true) and its PENDING loan for '
  'an active member; returns the loan id. No ledger effect.';

-- ---------------------------------------------------------------------------
-- loan_details (security_invoker: RLS of loans, loan_applications and members applies)
-- ---------------------------------------------------------------------------
create view public.loan_details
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
  l.updated_at
from public.loans l
join public.loan_applications a on a.id = l.application_id
join public.members m on m.id = l.member_id;

comment on view public.loan_details is
  'Loan + application + borrower (spec M4 fields). interest_method is always daily_outstanding '
  '(D2 revised). Balances are derived later (S24), never stored. security_invoker.';

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.loan_applications enable row level security;
alter table public.loans enable row level security;

create policy loan_applications_admin_select on public.loan_applications
  for select to authenticated
  using ((select public.is_admin()));

create policy loan_applications_select_own on public.loan_applications
  for select to authenticated
  using (member_id = (select public.current_member_id()));

create policy loans_admin_select on public.loans
  for select to authenticated
  using ((select public.is_admin()));

create policy loans_select_own on public.loans
  for select to authenticated
  using (member_id = (select public.current_member_id()));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on table public.loan_applications from public, anon, authenticated, service_role;
revoke all on table public.loans from public, anon, authenticated, service_role;
revoke all on table public.loan_details from public, anon, authenticated, service_role;
revoke all on sequence public.loan_application_code_seq
  from public, anon, authenticated, service_role;
revoke all on sequence public.loan_code_seq from public, anon, authenticated, service_role;

grant select on table public.loan_applications to authenticated;
grant select on table public.loans to authenticated;
grant select on table public.loan_details to authenticated;

revoke execute on function public.submit_loan_application(bigint, integer, text)
  from public, anon, service_role;
grant execute on function public.submit_loan_application(bigint, integer, text) to authenticated;

revoke execute on function public.admin_create_loan_application(uuid, bigint, integer, text)
  from public, anon, service_role;
grant execute on function public.admin_create_loan_application(uuid, bigint, integer, text)
  to authenticated;

revoke execute on function public.create_loan_application_record(uuid, bigint, integer, text,
  uuid, boolean) from public, anon, authenticated, service_role;
revoke execute on function public.loan_status_transition_allowed(public.loan_status,
  public.loan_status) from public, anon, authenticated, service_role;
revoke execute on function public.loan_applications_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_applications_immutable()
  from public, anon, authenticated, service_role;
revoke execute on function public.loan_applications_have_loan()
  from public, anon, authenticated, service_role;
revoke execute on function public.loans_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.loans_before_update()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
select audit.attach('public.loan_applications');
select audit.attach('public.loans');
