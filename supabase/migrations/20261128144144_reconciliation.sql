-- S29 · Account reconciliation (spec §4 M6 "Account reconciliation"; §11 "Financial balances
-- reconcile with actual funds"; decisions D1, D12).
--
--   * public.account_balance_as_of(p_account_id, p_as_of) — exact numeric centavos: Σ approved
--     IN − Σ approved OUT of the fund location with txn_date ≤ p_as_of. Pending and rejected
--     rows contribute zero; reversal rows (approved, opposite direction) are included on their
--     own date. Admin-only for API roles (members/anon refused); used internally by the
--     reconciliation trigger, RPC and view.
--   * public.account_reconciliations — one IMMUTABLE row per count: the treasurer's counted cash
--     or statement balance (counted_balance_centavos, bigint ≥ 0, D1) for a fund location on a
--     date (as_of_date ≤ today in Asia/Manila), the ledger balance as of that date snapshotted at
--     record time (ledger_balance_centavos, numeric, verified against account_balance_as_of by a
--     trigger for every role), variance_centavos = counted − ledger (generated), status
--     'reconciled' (variance = 0) or 'variance' (generated), notes (required when variance ≠ 0).
--     A later re-count for the same account and date links to the previous latest record via
--     supersedes_id (unique → a linear chain; a partial unique index allows only one first count
--     per account/date). History is kept: no UPDATE / DELETE / TRUNCATE for any role, including
--     the table owner. RLS admin-only; no API writes; audited.
--   * public.record_reconciliation(p_account_id, p_as_of, p_counted_centavos, p_notes) — admin
--     only, SECURITY DEFINER, search_path ''. Locks the fund location row (serialises re-counts
--     of the same account), snapshots the ledger balance as of the date, links supersedes_id to
--     the latest prior record for the same account+date, inserts, returns the id.
--     It NEVER posts a ledger entry: a variance is corrected separately, by an ordinary admin
--     entry (S27 receipt/disbursement/deposit/withdrawal, S13 adjustment/reversal) that goes
--     through approval and D12 like any other movement, followed by a re-count.
--   * public.latest_reconciliations — view (security_invoker, admin-only): one row per fund
--     location (accounts never reconciled have null reconciliation columns) with the current
--     approved ledger balance, the latest reconciliation (latest as_of_date, then the chain tip)
--     and changed_since_reconciliation = account_balance_as_of(account, as_of_date) recomputed
--     now ≠ the snapshot (e.g. a back-dated entry approved after the count, or a reversal dated
--     on/before the count date).
--
-- Money: counted amounts are bigint centavos in [0, 1e17] (1e14 per-transaction ledger cap ×
-- 1000, a sanity bound); ledger snapshots and variances are exact numeric (integers, checked).

-- ---------------------------------------------------------------------------
-- account_balance_as_of
-- ---------------------------------------------------------------------------
create function public.account_balance_as_of(p_account_id uuid, p_as_of date)
returns numeric
language plpgsql
stable
set search_path = ''
as $$
declare
  v_balance numeric;
begin
  -- API roles must be admins (SECURITY INVOKER: called from the definer RPC / trigger the
  -- current_user is the owner and this check does not apply).
  if current_user in ('anon', 'authenticated', 'service_role') and not public.is_admin() then
    raise exception 'only administrators can read fund location balances'
      using errcode = '42501';
  end if;
  if p_account_id is null or p_as_of is null then
    raise exception 'account and as-of date are required' using errcode = '22004';
  end if;
  if not exists (select 1 from public.financial_accounts a where a.id = p_account_id) then
    raise exception 'fund location not found' using errcode = '22023';
  end if;

  select coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'in'), 0)
       - coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'out'), 0)
    into v_balance
    from public.financial_transactions t
   where t.account_id = p_account_id
     and t.approval_status = 'approved'
     and t.txn_date <= p_as_of;

  return v_balance;
end;
$$;

comment on function public.account_balance_as_of(uuid, date) is
  'Exact ledger balance (numeric centavos) of a fund location as of a date: Σ approved IN − '
  'Σ approved OUT with txn_date ≤ p_as_of (pending/rejected excluded, reversals included on '
  'their own date). Admins only for API roles.';

-- ---------------------------------------------------------------------------
-- account_reconciliations
-- ---------------------------------------------------------------------------
create sequence public.reconciliation_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.account_reconciliations (
  id uuid primary key default gen_random_uuid(),
  recon_code text not null unique
    default ('RC-' || lpad(nextval('public.reconciliation_code_seq')::text, 6, '0'))
    constraint account_reconciliations_code_format check (recon_code ~ '^RC-[0-9]{6}$'),
  account_id uuid not null references public.financial_accounts (id) on delete restrict,
  as_of_date date not null
    constraint account_reconciliations_as_of_sane check (as_of_date >= date '2000-01-01'),
  counted_balance_centavos bigint not null
    constraint account_reconciliations_counted_range
      check (counted_balance_centavos >= 0 and counted_balance_centavos <= 100000000000000000),
  ledger_balance_centavos numeric not null
    constraint account_reconciliations_ledger_integral
      check (ledger_balance_centavos = trunc(ledger_balance_centavos)),
  variance_centavos numeric not null
    generated always as (counted_balance_centavos::numeric - ledger_balance_centavos) stored,
  status text not null
    generated always as (
      case when counted_balance_centavos::numeric = ledger_balance_centavos
           then 'reconciled' else 'variance' end
    ) stored
    constraint account_reconciliations_status_valid check (status in ('reconciled', 'variance')),
  notes text null
    constraint account_reconciliations_notes_valid
      check (notes is null or (btrim(notes) <> '' and char_length(notes) <= 1000)),
  recorded_by uuid not null references public.profiles (id) on delete restrict,
  recorded_at timestamptz not null default now(),
  supersedes_id uuid null unique
    references public.account_reconciliations (id) on delete restrict,

  constraint account_reconciliations_notes_on_variance check (
    counted_balance_centavos::numeric = ledger_balance_centavos or notes is not null
  ),
  constraint account_reconciliations_not_self check (supersedes_id is null or supersedes_id <> id)
);

alter sequence public.reconciliation_code_seq owned by public.account_reconciliations.recon_code;

-- Only one first count per account/date: together with unique supersedes_id → a linear chain.
create unique index account_reconciliations_first_count_uniq
  on public.account_reconciliations (account_id, as_of_date)
  where supersedes_id is null;

create index account_reconciliations_account_date_idx
  on public.account_reconciliations (account_id, as_of_date desc, recorded_at desc);

comment on table public.account_reconciliations is
  'Immutable history of fund location reconciliations (spec M6): counted cash / statement balance '
  'vs the ledger balance as of a date. Re-counts supersede (link to) the earlier record; nothing is '
  'ever updated or deleted. Never posts ledger entries. Write only via record_reconciliation().';
comment on column public.account_reconciliations.ledger_balance_centavos is
  'account_balance_as_of(account_id, as_of_date) at record time (snapshot; verified on insert).';
comment on column public.account_reconciliations.variance_centavos is
  'counted − ledger: positive = more money counted than the ledger shows; negative = shortage.';
comment on column public.account_reconciliations.supersedes_id is
  'For a re-count: the previous latest record for the same account and date (kept in history).';

-- ---------------------------------------------------------------------------
-- Guards (every role, including the table owner)
-- ---------------------------------------------------------------------------
create function public.account_reconciliations_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_prev public.account_reconciliations%rowtype;
  v_ledger numeric;
begin
  if new.as_of_date > v_today then
    raise exception 'reconciliation date % is in the future (today is %)', new.as_of_date, v_today
      using errcode = '22023';
  end if;

  v_ledger := public.account_balance_as_of(new.account_id, new.as_of_date);
  if new.ledger_balance_centavos is distinct from v_ledger then
    raise exception 'ledger balance snapshot % does not match the ledger balance % as of %',
      new.ledger_balance_centavos, v_ledger, new.as_of_date using errcode = '23514';
  end if;

  if new.supersedes_id is null then
    if exists (
      select 1 from public.account_reconciliations r
       where r.account_id = new.account_id and r.as_of_date = new.as_of_date
    ) then
      raise exception 'a re-count must supersede the latest reconciliation of this account and date'
        using errcode = '23514';
    end if;
  else
    select * into v_prev from public.account_reconciliations r where r.id = new.supersedes_id;
    if v_prev.id is null then
      raise exception 'superseded reconciliation not found' using errcode = '23503';
    end if;
    if v_prev.account_id <> new.account_id or v_prev.as_of_date <> new.as_of_date then
      raise exception 'a re-count supersedes a reconciliation of the same account and date'
        using errcode = '23514';
    end if;
    if exists (
      select 1 from public.account_reconciliations r where r.supersedes_id = v_prev.id
    ) then
      raise exception 'reconciliation % is already superseded', v_prev.recon_code
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create trigger account_reconciliations_before_insert
  before insert on public.account_reconciliations
  for each row execute function public.account_reconciliations_before_insert();

create function public.account_reconciliations_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'public.account_reconciliations is immutable: % is not allowed (record a re-count instead)',
    tg_op using errcode = '42501';
end;
$$;

create trigger account_reconciliations_no_update
  before update on public.account_reconciliations
  for each row execute function public.account_reconciliations_immutable();

create trigger account_reconciliations_no_delete
  before delete on public.account_reconciliations
  for each row execute function public.account_reconciliations_immutable();

create trigger account_reconciliations_no_truncate
  before truncate on public.account_reconciliations
  for each statement execute function public.account_reconciliations_immutable();

-- ---------------------------------------------------------------------------
-- record_reconciliation
-- ---------------------------------------------------------------------------
create function public.record_reconciliation(
  p_account_id uuid,
  p_as_of date,
  p_counted_centavos bigint,
  p_notes text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_notes text := nullif(btrim(p_notes), '');
  v_ledger numeric;
  v_prev uuid;
  v_id uuid;
begin
  if not public.is_admin() then
    raise exception 'only administrators can record reconciliations' using errcode = '42501';
  end if;
  if p_account_id is null or p_as_of is null or p_counted_centavos is null then
    raise exception 'fund location, date and counted balance are required'
      using errcode = '22004';
  end if;
  if p_as_of > v_today then
    raise exception 'reconciliation date % is in the future (today is %)', p_as_of, v_today
      using errcode = '22023';
  end if;
  if p_counted_centavos < 0 or p_counted_centavos > 100000000000000000 then
    raise exception 'counted balance must be between 0 and 1e17 centavos' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 1000 then
    raise exception 'notes must be at most 1000 characters' using errcode = '22023';
  end if;

  -- Serialise counts of the same fund location (chain tip lookup + insert).
  perform 1 from public.financial_accounts a where a.id = p_account_id for update;
  if not found then
    raise exception 'fund location not found' using errcode = '22023';
  end if;

  v_ledger := public.account_balance_as_of(p_account_id, p_as_of);
  if p_counted_centavos::numeric <> v_ledger and v_notes is null then
    raise exception 'notes are required when the counted balance differs from the ledger (variance %)',
      p_counted_centavos::numeric - v_ledger using errcode = '22023';
  end if;

  select r.id into v_prev
    from public.account_reconciliations r
   where r.account_id = p_account_id and r.as_of_date = p_as_of
     and not exists (
       select 1 from public.account_reconciliations s where s.supersedes_id = r.id
     );

  insert into public.account_reconciliations (
    account_id, as_of_date, counted_balance_centavos, ledger_balance_centavos, notes,
    recorded_by, supersedes_id
  ) values (
    p_account_id, p_as_of, p_counted_centavos, v_ledger, v_notes, v_uid, v_prev
  )
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.record_reconciliation(uuid, date, bigint, text) is
  'Admins only. Records a counted / statement balance for a fund location as of a date (≤ today '
  'Manila): snapshots the ledger balance as of that date, computes the variance, links a re-count '
  'to the latest prior record for the same account and date. Notes required on a variance. '
  'Never posts a ledger entry: correct a variance with a separate receipt / disbursement / '
  'deposit / withdrawal / adjustment, then re-count.';

-- ---------------------------------------------------------------------------
-- latest_reconciliations view (admin-only)
-- ---------------------------------------------------------------------------
create view public.latest_reconciliations
with (security_invoker = true)
as
select
  a.id as account_id,
  a.name as account_name,
  a.type as account_type,
  a.is_active,
  b.balance_centavos as current_balance_centavos,
  r.id as reconciliation_id,
  r.recon_code,
  r.as_of_date,
  r.counted_balance_centavos,
  r.ledger_balance_centavos,
  r.variance_centavos,
  r.status,
  r.notes,
  r.recorded_by,
  rm.full_name as recorded_by_name,
  r.recorded_at,
  r.supersedes_id,
  case when r.id is not null
       then public.account_balance_as_of(a.id, r.as_of_date) end as ledger_balance_now_centavos,
  case when r.id is not null
       then public.account_balance_as_of(a.id, r.as_of_date) <> r.ledger_balance_centavos
  end as changed_since_reconciliation
from public.financial_accounts a
join public.account_balances b on b.account_id = a.id
left join lateral (
  select x.*
    from public.account_reconciliations x
   where x.account_id = a.id
     and not exists (
       select 1 from public.account_reconciliations s where s.supersedes_id = x.id
     )
   order by x.as_of_date desc, x.recorded_at desc, x.recon_code desc
   limit 1
) r on true
left join public.profiles rp on rp.id = r.recorded_by
left join public.members rm on rm.id = coalesce(rp.linked_member_id, rp.member_id)
where (select public.is_admin());

comment on view public.latest_reconciliations is
  'Admin-only: one row per fund location with the current approved ledger balance and its latest '
  'reconciliation (null when never reconciled). changed_since_reconciliation = the ledger balance '
  'as of the reconciliation date, recomputed now, differs from the snapshot (back-dated entries).';

-- ---------------------------------------------------------------------------
-- Row level security & privileges
-- ---------------------------------------------------------------------------
alter table public.account_reconciliations enable row level security;

create policy account_reconciliations_admin_select on public.account_reconciliations
  for select to authenticated
  using ((select public.is_admin()));

revoke all on table public.account_reconciliations, public.latest_reconciliations
  from public, anon, authenticated, service_role;
revoke all on sequence public.reconciliation_code_seq
  from public, anon, authenticated, service_role;
grant select on table public.account_reconciliations to authenticated;
grant select on table public.latest_reconciliations to authenticated;

revoke execute on function public.account_balance_as_of(uuid, date)
  from public, anon, service_role;
grant execute on function public.account_balance_as_of(uuid, date) to authenticated;
revoke execute on function public.record_reconciliation(uuid, date, bigint, text)
  from public, anon, service_role;
grant execute on function public.record_reconciliation(uuid, date, bigint, text) to authenticated;

revoke execute on function public.account_reconciliations_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.account_reconciliations_immutable()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
select audit.attach('public.account_reconciliations');
