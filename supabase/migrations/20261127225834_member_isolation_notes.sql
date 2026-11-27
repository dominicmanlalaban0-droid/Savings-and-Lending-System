-- S12 · Member isolation: member notes are ADMIN-ONLY (owner decision, S12 attempt 2).
--
-- Problem: `members_select_own` lets a member read their own `members` row, including the
-- admin-authored `notes` column (`GET /members?select=*`). A column grant cannot hide it,
-- because admins and members share the `authenticated` role.
--
-- Fix:
--   * public.member_notes(member_id pk → members, notes, created_at, updated_at) holds the
--     notes. RLS: SELECT for admins only. No direct INSERT/UPDATE/DELETE for any API role.
--   * Writes go through public.set_member_notes(member_id, notes): SECURITY DEFINER,
--     search_path = '', admins only (checked inside), trims, blank → NULL, ≤ 1000 chars.
--   * Audited via audit.attach (the data move below is audited too, actor = migration).
--   * Existing members.notes values are copied, then members.notes is dropped (its column
--     grants go with it). Earlier migrations are not edited.

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------
create table public.member_notes (
  member_id uuid primary key references public.members (id) on delete restrict,
  notes text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.member_notes is
  'Admin-only notes about a member (moved out of members in S12 so members cannot read them).';

create trigger member_notes_set_updated_at
  before update on public.member_notes
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security & privileges
-- ---------------------------------------------------------------------------
alter table public.member_notes enable row level security;

create policy member_notes_admin_select on public.member_notes
  for select to authenticated
  using ((select public.is_admin()));

revoke all on table public.member_notes from public, anon, authenticated, service_role;
grant select on table public.member_notes to authenticated;  -- RLS: admins only

select audit.attach('public.member_notes');

-- ---------------------------------------------------------------------------
-- Move existing data, then drop the member-readable column
-- ---------------------------------------------------------------------------
insert into public.member_notes (member_id, notes)
select m.id, nullif(btrim(m.notes, E' \t\r\n'), '')
  from public.members m
 where nullif(btrim(m.notes, E' \t\r\n'), '') is not null;

alter table public.members drop column notes;

-- New rows are limited like the UI; NOT VALID so long legacy notes never block the migration.
alter table public.member_notes add constraint member_notes_notes_valid
  check (notes is null or (btrim(notes, E' \t\r\n') <> '' and char_length(notes) <= 1000))
  not valid;

-- ---------------------------------------------------------------------------
-- set_member_notes: the only write path (admins only)
-- ---------------------------------------------------------------------------
create function public.set_member_notes(p_member_id uuid, p_notes text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_notes text := nullif(btrim(p_notes, E' \t\r\n'), '');
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'set_member_notes: only admins can change member notes'
      using errcode = '42501';
  end if;
  if char_length(v_notes) > 1000 then
    raise exception 'set_member_notes: notes must be at most 1000 characters'
      using errcode = '22023';
  end if;
  if not exists (select 1 from public.members m where m.id = p_member_id) then
    raise exception 'member not found' using errcode = 'P0002';
  end if;

  insert into public.member_notes as n (member_id, notes)
  values (p_member_id, v_notes)
  on conflict (member_id) do update
    set notes = excluded.notes
    where n.notes is distinct from excluded.notes;

  return v_notes;
end;
$$;

comment on function public.set_member_notes(uuid, text) is
  'Sets (upserts) the admin-only notes for a member; blank clears them. Admins only. Audited.';

revoke execute on function public.set_member_notes(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.set_member_notes(uuid, text) to authenticated;
