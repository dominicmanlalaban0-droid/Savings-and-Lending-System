-- S05 · Audit log (spec §6 "Audit logging", §8 table 14 "Audit Logs").
--
--   * public.audit_logs        — append-only record of every INSERT/UPDATE/DELETE on business tables
--   * audit.log_change()       — generic AFTER ROW trigger function (SECURITY DEFINER) that writes it
--   * audit.attach(regclass)   — attaches log_change() to a table; every later business table
--                                MUST call it in its creating migration (see docs/audit.md)
--   * attached to public.members and public.profiles
--   * S04 follow-up: members can no longer be hard-deleted by API roles; deactivate with
--     status = 'inactive' instead (FKs from financial tables are `on delete restrict`).
--
-- Append-only model:
--   1. No API role (anon, authenticated, service_role) holds INSERT/UPDATE/DELETE/TRUNCATE on
--      audit_logs. Rows are written only by audit.log_change(), which runs as the table owner.
--   2. BEFORE UPDATE/DELETE (row) and BEFORE TRUNCATE (statement) triggers raise for every role,
--      the owner included (belt and braces).
--   3. RLS: only admins may SELECT; there are no write policies.

-- ---------------------------------------------------------------------------
-- Private schema for audit machinery (not exposed through the API)
-- ---------------------------------------------------------------------------
create schema audit;
revoke all on schema audit from public, anon, authenticated, service_role;

comment on schema audit is
  'Audit trigger machinery. Not exposed via PostgREST; functions are callable by the owner only.';

-- ---------------------------------------------------------------------------
-- audit_logs
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_id uuid null,
  actor_role text,
  action text not null constraint audit_logs_action_check
    check (action in ('INSERT', 'UPDATE', 'DELETE')),
  table_name text not null,
  record_id text,
  old_data jsonb,
  new_data jsonb,
  changed_fields text[]
);

comment on table public.audit_logs is
  'Append-only audit trail written by audit.log_change(). Never updated, deleted or truncated.';
comment on column public.audit_logs.actor_id is
  'auth.uid() of the caller that made the change; null for migrations, seeds and system jobs.';
comment on column public.audit_logs.actor_role is
  'Application role of the actor (admin/member) when known, else the JWT role claim, '
  'else the database session user.';
comment on column public.audit_logs.table_name is 'Schema-qualified table name, e.g. public.members.';
comment on column public.audit_logs.record_id is
  'Primary key of the changed row as text (composite keys joined with a comma).';
comment on column public.audit_logs.changed_fields is
  'UPDATE only: columns whose value changed (updated_at is ignored).';

create index audit_logs_table_record_idx on public.audit_logs (table_name, record_id);
create index audit_logs_occurred_at_idx on public.audit_logs (occurred_at);

-- ---------------------------------------------------------------------------
-- Append-only guard (fires for every role, including the table owner)
-- ---------------------------------------------------------------------------
create function audit.prevent_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'public.audit_logs is append-only: % is not allowed', tg_op
    using errcode = '42501';
end;
$$;

create trigger audit_logs_no_update_delete
  before update or delete on public.audit_logs
  for each row execute function audit.prevent_mutation();

create trigger audit_logs_no_truncate
  before truncate on public.audit_logs
  for each statement execute function audit.prevent_mutation();

-- ---------------------------------------------------------------------------
-- Generic audit trigger function
--   TG_ARGV = primary-key column names (supplied by audit.attach); defaults to 'id'.
-- ---------------------------------------------------------------------------
create function audit.log_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_row jsonb;
  v_changed text[];
  v_actor uuid;
  v_role text;
  v_record_id text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_old := to_jsonb(old);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new := to_jsonb(new);
  end if;

  if tg_op = 'UPDATE' then
    -- updated_at is bumped by a BEFORE trigger on every UPDATE, so it is not a real change.
    select coalesce(array_agg(n.key order by n.key), '{}'::text[])
      into v_changed
      from jsonb_each(v_new) as n
     where n.key <> 'updated_at'
       and n.value is distinct from (v_old -> n.key);

    if cardinality(v_changed) = 0 then
      return null;  -- no-op update: nothing to audit
    end if;
  end if;

  v_row := coalesce(v_new, v_old);
  if tg_nargs > 0 then
    select string_agg(v_row ->> a.col, ',' order by a.ord)
      into v_record_id
      from unnest(tg_argv) with ordinality as a(col, ord);
  else
    v_record_id := v_row ->> 'id';
  end if;

  v_actor := auth.uid();
  v_role := coalesce(
    (select p.role::text from public.profiles p where p.id = v_actor),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    session_user::text
  );

  insert into public.audit_logs
    (actor_id, actor_role, action, table_name, record_id, old_data, new_data, changed_fields)
  values
    (v_actor, v_role, tg_op, tg_table_schema || '.' || tg_table_name, v_record_id,
     v_old, v_new, v_changed);

  return null;  -- AFTER trigger: return value ignored
end;
$$;

comment on function audit.log_change() is
  'Generic AFTER INSERT/UPDATE/DELETE row trigger writing public.audit_logs. Attach with audit.attach().';

-- ---------------------------------------------------------------------------
-- audit.attach(table): (re)create the audit trigger on a table, keyed by its primary key
-- ---------------------------------------------------------------------------
create function audit.attach(p_table regclass)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_pk text[];
begin
  if p_table = 'public.audit_logs'::regclass then
    raise exception 'audit.attach: refusing to audit the audit log itself';
  end if;

  select array_agg(a.attname::text order by k.ord)
    into v_pk
    from pg_catalog.pg_index i
    cross join lateral unnest(i.indkey::int2[]) with ordinality as k(attnum, ord)
    join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
   where i.indrelid = p_table and i.indisprimary;

  if v_pk is null then
    raise exception 'audit.attach: table % has no primary key', p_table;
  end if;

  execute format('drop trigger if exists audit_log_change on %s', p_table);
  execute format(
    'create trigger audit_log_change after insert or update or delete on %s '
    'for each row execute function audit.log_change(%s)',
    p_table,
    (select string_agg(quote_literal(c), ', ') from unnest(v_pk) as c)
  );
end;
$$;

comment on function audit.attach(regclass) is
  'Attach audit.log_change() to a business table. Call in the migration that creates the table.';

-- ---------------------------------------------------------------------------
-- Row level security + privileges on audit_logs
-- ---------------------------------------------------------------------------
alter table public.audit_logs enable row level security;

create policy audit_logs_admin_select on public.audit_logs
  for select to authenticated
  using ((select public.is_admin()));

revoke all on table public.audit_logs from public, anon, authenticated, service_role;
revoke all on sequence public.audit_logs_id_seq from public, anon, authenticated, service_role;
grant select on table public.audit_logs to authenticated, service_role;

revoke execute on function audit.log_change() from public, anon, authenticated, service_role;
revoke execute on function audit.attach(regclass) from public, anon, authenticated, service_role;
revoke execute on function audit.prevent_mutation() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Attach to existing business tables
-- ---------------------------------------------------------------------------
select audit.attach('public.members');
select audit.attach('public.profiles');

-- ---------------------------------------------------------------------------
-- S04 follow-up: no hard DELETE of members through the API.
-- Replace the admin FOR ALL policy with SELECT/INSERT/UPDATE-only policies and revoke the
-- DELETE privilege. Deactivate a member with status = 'inactive' (audited).
-- ---------------------------------------------------------------------------
drop policy members_admin_all on public.members;

create policy members_admin_select on public.members
  for select to authenticated
  using ((select public.is_admin()));

create policy members_admin_insert on public.members
  for insert to authenticated
  with check ((select public.is_admin()));

create policy members_admin_update on public.members
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

revoke delete on table public.members from public, anon, authenticated, service_role;
