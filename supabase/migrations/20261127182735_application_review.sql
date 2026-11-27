-- S10 · Application review & account creation (spec §4 M2 registration workflow steps 3–6, §6).
--
-- Decisions on membership applications go ONLY through two functions:
--
--   * public.finalize_application_approval(p_application_id, p_user_id, p_remarks, p_admin_id)
--       Called by the approve-application Edge Function with the service-role key, after the
--       function has (a) verified the caller's JWT, (b) checked is_admin() with the caller's own
--       token and (c) created the auth user with a one-time temporary password. In ONE
--       transaction it locks the application, requires it to be pending, inserts the members row
--       (DB-generated member_code), links the new user's profile (member_id,
--       must_change_password = true) and marks the application approved with the member link.
--       EXECUTE: service_role only. p_admin_id is the verified caller's auth.uid(), re-checked
--       here to be an admin, and is recorded as reviewed_by.
--       The temporary password never reaches the database (auth stores only its hash).
--
--   * public.reject_application(p_application_id, p_remarks)
--       Admins only (is_admin() of the caller's JWT); remarks are required. reviewed_by = auth.uid().
--
-- Direct UPDATE of membership_applications by authenticated users is withdrawn (column grants
-- and the admin UPDATE policy from S09 are dropped), so an admin can no longer mark an
-- application approved without a member record, link it to an arbitrary member, or reject it
-- without remarks. After a decision the whole row is immutable — status, member_id, remarks,
-- reviewer — even for the table owner (closes S09 auditor note 3).
--
-- Audit: the members INSERT, profiles UPDATE and membership_applications UPDATE are written by
-- the existing audit triggers in the same transaction. Rows written by the Edge Function have
-- actor_role 'service_role'; the approving admin is in membership_applications.reviewed_by.

-- ---------------------------------------------------------------------------
-- Table-level invariants for decided applications
-- ---------------------------------------------------------------------------
alter table public.membership_applications
  add constraint membership_applications_approved_has_member
    check (status <> 'approved' or member_id is not null),
  add constraint membership_applications_rejected_has_remarks
    check (status <> 'rejected' or char_length(btrim(coalesce(review_remarks, ''))) > 0),
  add constraint membership_applications_decided_has_reviewer
    check (status = 'pending' or reviewed_by is not null);

-- One member per application, at most.
create unique index membership_applications_member_id_key
  on public.membership_applications (member_id)
  where member_id is not null;

-- ---------------------------------------------------------------------------
-- BEFORE UPDATE: applicant data immutable; a decided row is immutable; reviewer stamped.
-- Replaces the S09 version.
-- ---------------------------------------------------------------------------
create or replace function public.membership_applications_before_update()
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

  -- A decision is final: nothing about a decided application may change afterwards.
  if old.status <> 'pending' then
    if new.status is distinct from old.status
       or new.member_id is distinct from old.member_id
       or new.review_remarks is distinct from old.review_remarks
       or new.reviewed_by is distinct from old.reviewed_by
       or new.reviewed_at is distinct from old.reviewed_at then
      raise exception 'membership application has already been %', old.status
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.status <> 'pending' then
    -- reviewed_by: the signed-in caller (reject_application), or the verified admin passed
    -- explicitly by finalize_application_approval (service-role call, no auth.uid()).
    new.reviewed_by := coalesce(auth.uid(), new.reviewed_by);
    new.reviewed_at := now();
  else
    new.reviewed_by := old.reviewed_by;
    new.reviewed_at := old.reviewed_at;
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Withdraw direct review UPDATEs (decisions go through the functions below)
-- ---------------------------------------------------------------------------
drop policy membership_applications_update_admin on public.membership_applications;
revoke update on table public.membership_applications from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- finalize_application_approval: service_role only (approve-application Edge Function)
-- ---------------------------------------------------------------------------
create function public.finalize_application_approval(
  p_application_id uuid,
  p_user_id uuid,
  p_remarks text,
  p_admin_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_app public.membership_applications%rowtype;
  v_user_email text;
  v_user_signed_in timestamptz;
  v_profile public.profiles%rowtype;
  v_remarks text := nullif(btrim(p_remarks), '');
  v_member_id uuid;
  v_member_code text;
begin
  if p_application_id is null or p_user_id is null or p_admin_id is null then
    raise exception 'finalize_application_approval: application, user and admin are required'
      using errcode = '22004';
  end if;

  if not exists (
    select 1 from public.profiles p where p.id = p_admin_id and p.role = 'admin'
  ) then
    raise exception 'finalize_application_approval: reviewer is not an admin'
      using errcode = '42501';
  end if;

  select * into v_app
    from public.membership_applications a
   where a.id = p_application_id
     for update;
  if not found then
    raise exception 'membership application not found' using errcode = 'P0002';
  end if;
  if v_app.status <> 'pending' then
    raise exception 'membership application has already been %', v_app.status
      using errcode = '55000';
  end if;

  -- The account must be the freshly created login for THIS applicant: same email, never used,
  -- a plain member profile that is not linked to any member yet.
  select u.email, u.last_sign_in_at into v_user_email, v_user_signed_in
    from auth.users u
   where u.id = p_user_id;
  if not found then
    raise exception 'finalize_application_approval: auth user not found' using errcode = 'P0002';
  end if;
  if lower(coalesce(v_user_email, '')) <> v_app.email then
    raise exception 'finalize_application_approval: user email does not match the application'
      using errcode = '22023';
  end if;
  if v_user_signed_in is not null then
    raise exception 'finalize_application_approval: user account is not new'
      using errcode = '55000';
  end if;

  select * into v_profile from public.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception 'finalize_application_approval: profile not found' using errcode = 'P0002';
  end if;
  if v_profile.role <> 'member' or v_profile.member_id is not null then
    raise exception 'finalize_application_approval: profile is not an unlinked member profile'
      using errcode = '55000';
  end if;

  insert into public.members (full_name, contact_number, email, status)
  values (v_app.full_name, v_app.contact_number, v_app.email, 'active')
  returning id, member_code into v_member_id, v_member_code;

  update public.profiles
     set member_id = v_member_id,
         must_change_password = true
   where id = p_user_id;

  update public.membership_applications
     set status = 'approved',
         member_id = v_member_id,
         review_remarks = v_remarks,
         reviewed_by = p_admin_id
   where id = p_application_id;

  return jsonb_build_object(
    'member_id', v_member_id,
    'member_code', v_member_code,
    'email', v_app.email
  );
end;
$$;

comment on function public.finalize_application_approval(uuid, uuid, text, uuid) is
  'Approves a pending membership application in one transaction: creates the member, links the '
  'new auth user''s profile (must_change_password = true) and marks the application approved. '
  'service_role only (approve-application Edge Function). Never receives the password.';

revoke execute on function public.finalize_application_approval(uuid, uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.finalize_application_approval(uuid, uuid, text, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- reject_application: admins only, remarks required
-- ---------------------------------------------------------------------------
create function public.reject_application(p_application_id uuid, p_remarks text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status public.application_status;
  v_remarks text := nullif(btrim(p_remarks), '');
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'reject_application: only admins can reject applications'
      using errcode = '42501';
  end if;
  if v_remarks is null then
    raise exception 'reject_application: remarks are required' using errcode = '22023';
  end if;

  select a.status into v_status
    from public.membership_applications a
   where a.id = p_application_id
     for update;
  if not found then
    raise exception 'membership application not found' using errcode = 'P0002';
  end if;
  if v_status <> 'pending' then
    raise exception 'membership application has already been %', v_status
      using errcode = '55000';
  end if;

  update public.membership_applications
     set status = 'rejected',
         review_remarks = v_remarks
   where id = p_application_id;
end;
$$;

comment on function public.reject_application(uuid, text) is
  'Rejects a pending membership application with required remarks. Admins only; '
  'reviewed_by = auth.uid(). Audited via the membership_applications audit trigger.';

revoke execute on function public.reject_application(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.reject_application(uuid, text) to authenticated;
