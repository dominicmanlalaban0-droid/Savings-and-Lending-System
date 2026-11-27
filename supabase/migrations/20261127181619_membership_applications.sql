-- S09 · Membership applications (spec §4 M2 registration workflow, step 1–2).
--
--   * public.membership_applications — a prospective member submits name, contact number,
--     email and optional notes from the public /apply page (no account needed). Spec M2:
--     "Do not collect a complete residential address" → there is deliberately NO address column.
--   * Every application starts 'pending'. anon/authenticated may only INSERT the four applicant
--     columns (column grants); status / review fields cannot be supplied (permission denied),
--     and the RLS insert policy re-checks the row is pending and unreviewed.
--   * Nobody but admins can read applications. anon and members have no SELECT, so the client
--     must insert with `Prefer: return=minimal` (supabase-js `.insert()` without `.select()`).
--   * Admins may update the review columns only (status, review_remarks, member_id);
--     reviewed_by / reviewed_at are stamped by trigger. A decision is final.
--   * Nobody may DELETE (no privilege, no policy, plus a statement trigger for the owner).
--   * Audited via audit.attach().
--
-- Abuse protection (choice): a DB-level rate limit in a BEFORE INSERT trigger, because the
-- endpoint is public and the anon key is public, so any client-side check can be bypassed.
--   1. One pending application per email: a new application is refused while the same
--      (lower-cased) email already has a pending one. A partial unique index backs this up.
--   2. Global flood limit: a new application is refused when 20 or more applications were
--      submitted in the last 10 minutes (i.e. at most 20 per rolling 10 minutes).
-- Both checks run under a transaction-scoped advisory lock, so concurrent submissions are
-- serialised and cannot slip past the counts. The global limit is deliberately coarse:
-- per-IP limits would need the client IP, which the database cannot trust (forwarded
-- headers are spoofable). The trade-off — a flood can delay genuine applicants for up to
-- 10 minutes — is acceptable for a small cooperative; captcha is out of scope (S09).
-- Error codes for the client: duplicate pending → 23505 (HTTP 409);
-- rate limited → PT429 (PostgREST maps PTxxx to that HTTP status, here 429).

-- ---------------------------------------------------------------------------
-- Type + table
-- ---------------------------------------------------------------------------
create type public.application_status as enum ('pending', 'approved', 'rejected');

create table public.membership_applications (
  id uuid primary key default gen_random_uuid(),
  full_name text not null
    constraint membership_applications_full_name_length
      check (full_name = btrim(full_name) and char_length(full_name) between 2 and 120),
  -- PH-style numbers: optional leading '+', digits, spaces and dashes; 7–20 characters with
  -- at least 7 digits, starting and ending with a digit (e.g. '+63 917 123 4567', '0917-123-4567').
  contact_number text not null
    constraint membership_applications_contact_number_format
      check (
        char_length(contact_number) between 7 and 20
        and contact_number ~ '^\+?[0-9]([0-9 -]*[0-9])?$'
        and char_length(regexp_replace(contact_number, '[^0-9]', '', 'g')) >= 7
      ),
  -- Basic format check; always stored lower-cased (the trigger normalises it).
  email text not null
    constraint membership_applications_email_format
      check (
        email = lower(btrim(email))
        and char_length(email) <= 254
        and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      ),
  notes text null
    constraint membership_applications_notes_length check (char_length(notes) <= 1000),
  status public.application_status not null default 'pending',
  submitted_at timestamptz not null default now(),
  reviewed_by uuid null,
  reviewed_at timestamptz null,
  review_remarks text null
    constraint membership_applications_review_remarks_length
      check (char_length(review_remarks) <= 1000),
  member_id uuid null references public.members (id),
  -- Review fields belong to a decision; a pending application has none.
  constraint membership_applications_review_consistent
    check (
      (status = 'pending' and reviewed_by is null and reviewed_at is null)
      or (status <> 'pending' and reviewed_at is not null)
    ),
  -- Only an approved application can be linked to a member record.
  constraint membership_applications_member_requires_approval
    check (member_id is null or status = 'approved')
);

comment on table public.membership_applications is
  'Public membership applications (spec §4 M2). Insert-only for anon/authenticated (applicant '
  'columns), admin-only read/review, never deleted. No residential address is collected.';
comment on column public.membership_applications.email is
  'Applicant email, lower-cased. At most one pending application per email.';
comment on column public.membership_applications.reviewed_by is
  'auth.uid() of the admin who decided; set by trigger.';

-- Backstop for the "one pending application per email" rule (race-free even without the lock).
create unique index membership_applications_one_pending_per_email
  on public.membership_applications (email)
  where status = 'pending';

create index membership_applications_submitted_at_idx
  on public.membership_applications (submitted_at);
create index membership_applications_status_idx
  on public.membership_applications (status, submitted_at);

-- ---------------------------------------------------------------------------
-- BEFORE INSERT: normalise + abuse protection (SECURITY DEFINER: the counts must see rows
-- the anonymous caller cannot SELECT).
-- ---------------------------------------------------------------------------
create function public.membership_applications_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.full_name := btrim(new.full_name);
  new.contact_number := btrim(new.contact_number);
  new.email := lower(btrim(new.email));
  new.notes := nullif(btrim(new.notes), '');
  -- Server clock only: a caller can never backdate a submission to dodge the rate limit.
  new.submitted_at := now();

  -- Serialise application inserts so concurrent submissions cannot both pass the checks.
  perform pg_advisory_xact_lock(hashtext('public.membership_applications'));

  if new.status = 'pending' and exists (
    select 1 from public.membership_applications a
     where a.email = new.email and a.status = 'pending'
  ) then
    raise exception 'an application for this email is already pending'
      using errcode = '23505',
            constraint = 'membership_applications_one_pending_per_email';
  end if;

  if (
    select count(*) from public.membership_applications a
     where a.submitted_at > now() - interval '10 minutes'
  ) >= 20 then
    raise exception 'too many applications right now; please try again in a few minutes'
      using errcode = 'PT429';
  end if;

  return new;
end;
$$;

create trigger membership_applications_before_insert
  before insert on public.membership_applications
  for each row execute function public.membership_applications_before_insert();

-- ---------------------------------------------------------------------------
-- BEFORE UPDATE: applicant data is immutable, reviewer is stamped, decisions are final.
-- ---------------------------------------------------------------------------
create function public.membership_applications_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
     or new.full_name is distinct from old.full_name
     or new.contact_number is distinct from old.contact_number
     or new.email is distinct from old.email
     or new.notes is distinct from old.notes
     or new.submitted_at is distinct from old.submitted_at then
    raise exception 'applicant details of a membership application cannot be changed'
      using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    if old.status <> 'pending' then
      raise exception 'membership application has already been %', old.status
        using errcode = '42501';
    end if;
    if new.status <> 'pending' then
      new.reviewed_by := auth.uid();
      new.reviewed_at := now();
    end if;
  else
    new.reviewed_by := old.reviewed_by;
    new.reviewed_at := old.reviewed_at;
  end if;

  return new;
end;
$$;

create trigger membership_applications_before_update
  before update on public.membership_applications
  for each row execute function public.membership_applications_before_update();

create function public.membership_applications_prevent_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'membership applications cannot be deleted' using errcode = '42501';
end;
$$;

create trigger membership_applications_no_delete
  before delete or truncate on public.membership_applications
  for each statement execute function public.membership_applications_prevent_delete();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.membership_applications enable row level security;

create policy membership_applications_insert_public on public.membership_applications
  for insert to anon, authenticated
  with check (
    status = 'pending'
    and reviewed_by is null
    and reviewed_at is null
    and review_remarks is null
    and member_id is null
  );

create policy membership_applications_select_admin on public.membership_applications
  for select to authenticated
  using ((select public.is_admin()));

create policy membership_applications_update_admin on public.membership_applications
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on table public.membership_applications
  from public, anon, authenticated, service_role;
grant insert (full_name, contact_number, email, notes)
  on table public.membership_applications to anon, authenticated;
grant select on table public.membership_applications to authenticated;  -- RLS: admins only
grant update (status, review_remarks, member_id)
  on table public.membership_applications to authenticated;             -- RLS: admins only

revoke execute on function public.membership_applications_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.membership_applications_before_update()
  from public, anon, authenticated, service_role;
revoke execute on function public.membership_applications_prevent_delete()
  from public, anon, authenticated, service_role;

select audit.attach('public.membership_applications');
