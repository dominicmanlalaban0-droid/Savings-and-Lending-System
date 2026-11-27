-- S06 · Authentication & role routing: first-login password change.
--
-- public.complete_password_change() lets a signed-in user clear ONLY their own
-- profiles.must_change_password flag, after the client has changed the password with
-- supabase.auth.updateUser({ password }).
--
-- Why an RPC and not a policy (S04 finance-auditor note): authenticated holds column UPDATE on
-- profiles(role, must_change_password, member_id) and the admin-only policy is the only write
-- policy. A permissive "update own profile" policy would let a member rewrite their own role or
-- member link. This function touches exactly one column of exactly one row (auth.uid()'s) and
-- can only set it to false. No profiles policy or grant is added or changed here.
--
-- The UPDATE goes through public.profiles, so the S05 audit trigger records it with
-- actor_id = auth.uid() and changed_fields = {must_change_password}.

create function public.complete_password_change()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'complete_password_change: not authenticated'
      using errcode = '42501';
  end if;

  if not exists (select 1 from public.profiles p where p.id = v_uid) then
    raise exception 'complete_password_change: no profile for the calling user'
      using errcode = 'P0002';
  end if;

  -- Only the caller's row, only this column, only true -> false (no-op when already false,
  -- so no empty audit rows are produced).
  update public.profiles
     set must_change_password = false
   where id = v_uid
     and must_change_password;
end;
$$;

comment on function public.complete_password_change() is
  'Clears must_change_password on the calling user''s own profile (auth.uid()). '
  'Call after supabase.auth.updateUser({password}). Audited via the profiles audit trigger.';

revoke execute on function public.complete_password_change() from public, anon, service_role;
grant execute on function public.complete_password_change() to authenticated;
