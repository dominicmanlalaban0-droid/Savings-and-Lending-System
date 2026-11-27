-- S13 · Financial accounts & transaction ledger core (spec §4 M6, §6, §8 tables 10–11, §11).
--
--   * public.financial_accounts      — fund locations (cash / bank / e-wallet / other). Only the
--                                      last 4 digits of an account number are ever stored.
--   * public.financial_transactions  — the append-only money ledger. One row per movement of
--                                      money, integer centavos (D1: bigint, > 0), direction in/out,
--                                      approval status pending → approved | rejected.
--   * public.account_balances        — view (security_invoker): Σ approved in − Σ approved out per
--                                      account. Pending and rejected rows contribute zero.
--
-- Money rules (AGENTS.md):
--   1. bigint centavos only; 0 < amount_centavos <= 100000000000000 (1e14 centavos, about
--      PHP 1 trillion: a technical sanity cap, far below the JS safe-integer limit 2^53, so
--      every single amount round-trips exactly through the API). The sign lives in `direction`.
--   2. Balances count APPROVED rows only.
--   3. Append-only. A BEFORE trigger (fires for every role, including the table owner) rejects:
--        - any UPDATE of an approved or rejected row;
--        - any UPDATE of a pending row other than the single transition to approved/rejected
--          (amount, account, date, direction, type, ... are frozen at insert);
--        - every DELETE and TRUNCATE.
--      Corrections are reversal rows: approved at insert, opposite direction, same amount,
--      account and category as an APPROVED original; an original is reversed at most once
--      (unique reverses_transaction_id) and a reversal can never itself be reversed.
--   4. Every write goes through an admin-only SECURITY DEFINER function, each a single
--      statement/transaction: record_transaction, approve_transaction, reject_transaction,
--      reverse_transaction. API roles have no INSERT/UPDATE/DELETE on the ledger.
--   5. Balances are derived by the view, never stored.
--
-- Security: RLS on both tables (admin-only SELECT; members and anon see nothing). Admins may
-- INSERT/UPDATE financial_accounts (never DELETE — deactivate with is_active = false).
-- Both tables are audited (audit.attach).
--
-- Residual risk (documented, not fixable in SQL): the table owner (postgres, migrations only)
-- can still DISABLE TRIGGER or DROP the table. Keep those credentials out of the app.

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.account_type as enum ('cash', 'bank', 'e_wallet', 'other');

create type public.txn_direction as enum ('in', 'out');

create type public.txn_type as enum (
  'receipt', 'disbursement', 'deposit', 'withdrawal', 'transfer', 'contribution',
  'loan_release', 'loan_repayment', 'adjustment', 'reversal'
);

create type public.approval_status as enum ('pending', 'approved', 'rejected');

-- D6: income categories, expense categories, and 'none' (not income or expense, e.g. transfers,
-- contributions, loan principal).
create type public.txn_category as enum (
  'loan_interest', 'penalty', 'fee', 'other_income',
  'operating', 'bank_charge', 'other_expense',
  'none'
);

-- ---------------------------------------------------------------------------
-- financial_accounts
-- ---------------------------------------------------------------------------
create table public.financial_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique
    constraint financial_accounts_name_valid
      check (btrim(name) <> '' and char_length(name) <= 120),
  type public.account_type not null,
  institution text null
    constraint financial_accounts_institution_valid
      check (institution is null or (btrim(institution) <> '' and char_length(institution) <= 120)),
  account_number_last4 text null
    constraint financial_accounts_last4_format
      check (account_number_last4 is null or account_number_last4 ~ '^[0-9]{4}$'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.financial_accounts is
  'Fund locations (spec M6). Never deleted: deactivate with is_active = false. '
  'Only the last 4 digits of an account number are stored.';

create trigger financial_accounts_set_updated_at
  before update on public.financial_accounts
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- financial_transactions
-- ---------------------------------------------------------------------------
-- maxvalue + no cycle: when the 6-digit space runs out inserts fail loudly (same as member_code).
create sequence public.financial_txn_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.financial_transactions (
  id uuid primary key default gen_random_uuid(),
  txn_code text not null unique
    default ('TX-' || lpad(nextval('public.financial_txn_code_seq')::text, 6, '0'))
    constraint financial_transactions_txn_code_format check (txn_code ~ '^TX-[0-9]{6}$'),
  txn_date date not null,
  txn_type public.txn_type not null,
  direction public.txn_direction not null,
  amount_centavos bigint not null
    constraint financial_transactions_amount_positive check (amount_centavos > 0)
    constraint financial_transactions_amount_cap check (amount_centavos <= 100000000000000),
  account_id uuid not null references public.financial_accounts (id) on delete restrict,
  reference_no text null
    constraint financial_transactions_reference_no_valid
      check (reference_no is null or (btrim(reference_no) <> '' and char_length(reference_no) <= 100)),
  description text not null
    constraint financial_transactions_description_valid
      check (btrim(description) <> '' and char_length(description) <= 500),
  category public.txn_category not null default 'none',
  recorded_by uuid not null references public.profiles (id) on delete restrict,
  recorded_at timestamptz not null default now(),
  approval_status public.approval_status not null default 'pending',
  approved_by uuid null references public.profiles (id) on delete restrict,
  approved_at timestamptz null,
  rejected_by uuid null references public.profiles (id) on delete restrict,
  rejected_at timestamptz null,
  rejection_reason text null,
  reverses_transaction_id uuid null unique
    references public.financial_transactions (id) on delete restrict,
  member_id uuid null references public.members (id) on delete restrict,
  source_table text null,
  source_id uuid null,

  -- Approval fields are tied to the status.
  constraint financial_transactions_approval_fields check (
    case approval_status
      when 'pending' then
        approved_by is null and approved_at is null
        and rejected_by is null and rejected_at is null and rejection_reason is null
      when 'approved' then
        approved_by is not null and approved_at is not null
        and rejected_by is null and rejected_at is null and rejection_reason is null
      when 'rejected' then
        approved_by is null and approved_at is null
        and rejected_by is not null and rejected_at is not null
        and rejection_reason is not null and btrim(rejection_reason) <> ''
        and char_length(rejection_reason) <= 500
    end
  ),
  -- A reversal row is exactly a row that points at an original, and is always approved.
  constraint financial_transactions_reversal_link check (
    (txn_type = 'reversal') = (reverses_transaction_id is not null)
  ),
  constraint financial_transactions_reversal_approved check (
    txn_type <> 'reversal' or approval_status = 'approved'
  ),
  constraint financial_transactions_not_self_reversal check (
    reverses_transaction_id is null or reverses_transaction_id <> id
  ),
  -- D6: income categories only on money in, expense categories only on money out
  -- (reversals carry the original's category with the opposite direction, netting it out).
  constraint financial_transactions_category_direction check (
    txn_type = 'reversal'
    or category = 'none'
    or (category in ('loan_interest', 'penalty', 'fee', 'other_income') and direction = 'in')
    or (category in ('operating', 'bank_charge', 'other_expense') and direction = 'out')
  ),
  -- Spec M6: fund transfers are never income or expense.
  constraint financial_transactions_transfer_no_category check (
    txn_type <> 'transfer' or category = 'none'
  ),
  constraint financial_transactions_source_pair check (
    (source_table is null) = (source_id is null)
    and (source_table is null or source_table ~ '^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$')
  )
);

alter sequence public.financial_txn_code_seq owned by public.financial_transactions.txn_code;

create index financial_transactions_account_idx
  on public.financial_transactions (account_id, approval_status);
create index financial_transactions_txn_date_idx on public.financial_transactions (txn_date);
create index financial_transactions_member_idx
  on public.financial_transactions (member_id) where member_id is not null;
create index financial_transactions_source_idx
  on public.financial_transactions (source_table, source_id) where source_table is not null;

comment on table public.financial_transactions is
  'Append-only money ledger (spec M6, §6). Amounts are bigint centavos > 0; sign is direction. '
  'Approved/rejected rows are immutable; corrections are linked reversal rows. '
  'Write only via record_/approve_/reject_/reverse_transaction().';
comment on column public.financial_transactions.txn_code is
  'Human-readable Transaction ID (TX-000123), generated by the DB.';
comment on column public.financial_transactions.account_id is 'Fund location (spec M6).';
comment on column public.financial_transactions.recorded_by is 'Recorded By (spec M6).';
comment on column public.financial_transactions.reverses_transaction_id is
  'For txn_type = reversal: the approved original this row cancels (at most one reversal each).';
comment on column public.financial_transactions.source_table is
  'Optional link to the business row that produced this entry (set by later posting functions).';

-- ---------------------------------------------------------------------------
-- Immutability guards (BEFORE triggers fire for every role, including the owner)
-- ---------------------------------------------------------------------------
create function public.financial_transactions_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_orig public.financial_transactions%rowtype;
begin
  if new.approval_status = 'rejected' then
    raise exception 'a transaction cannot be inserted as rejected' using errcode = '23514';
  end if;

  if new.reverses_transaction_id is not null then
    -- Lock the original so a concurrent reversal waits (and then hits the unique key).
    select * into v_orig
      from public.financial_transactions t
     where t.id = new.reverses_transaction_id
       for update;
    if not found then
      raise exception 'reversed transaction not found' using errcode = '23503';
    end if;
    if v_orig.txn_type = 'reversal' then
      raise exception 'a reversal cannot itself be reversed' using errcode = '23514';
    end if;
    if v_orig.approval_status <> 'approved' then
      raise exception 'only an approved transaction can be reversed (status %)',
        v_orig.approval_status using errcode = '23514';
    end if;
    if new.direction = v_orig.direction
       or new.amount_centavos <> v_orig.amount_centavos
       or new.account_id <> v_orig.account_id
       or new.category <> v_orig.category then
      raise exception 'a reversal must have the opposite direction and the same amount, account '
        'and category as the original' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create trigger financial_transactions_before_insert
  before insert on public.financial_transactions
  for each row execute function public.financial_transactions_before_insert();

create function public.financial_transactions_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_decision_fields constant text[] := array[
    'approval_status', 'approved_by', 'approved_at', 'rejected_by', 'rejected_at',
    'rejection_reason'
  ];
begin
  if old.approval_status <> 'pending' then
    raise exception 'financial transaction % is % and cannot be changed', old.txn_code,
      old.approval_status using errcode = '42501';
  end if;

  if new.approval_status not in ('approved', 'rejected') then
    raise exception 'a pending transaction may only be approved or rejected' using errcode = '42501';
  end if;

  if (to_jsonb(new) - v_decision_fields) is distinct from (to_jsonb(old) - v_decision_fields) then
    raise exception 'only the approval decision of a pending transaction may change'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create trigger financial_transactions_before_update
  before update on public.financial_transactions
  for each row execute function public.financial_transactions_before_update();

create function public.ledger_prevent_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '%.% is permanent: % is not allowed (use a reversal or deactivate instead)',
    tg_table_schema, tg_table_name, tg_op using errcode = '42501';
end;
$$;

create trigger financial_transactions_no_delete
  before delete on public.financial_transactions
  for each row execute function public.ledger_prevent_delete();

create trigger financial_transactions_no_truncate
  before truncate on public.financial_transactions
  for each statement execute function public.ledger_prevent_delete();

create trigger financial_accounts_no_delete
  before delete on public.financial_accounts
  for each row execute function public.ledger_prevent_delete();

create trigger financial_accounts_no_truncate
  before truncate on public.financial_accounts
  for each statement execute function public.ledger_prevent_delete();

-- ---------------------------------------------------------------------------
-- Balances (derived from approved rows only)
-- ---------------------------------------------------------------------------
-- Sums are NUMERIC and are never cast back to bigint: with the 1e14 per-row cap, ~92k approved
-- rows at the cap would overflow bigint, and an overflow here would make the view unreadable
-- for every account forever (rows cannot be deleted). numeric is exact and unbounded for this
-- purpose. Clients must read these columns as text (they can exceed 2^53).
create view public.account_balances
with (security_invoker = true)
as
select
  a.id as account_id,
  a.name,
  a.type,
  a.is_active,
  coalesce(sum(t.amount_centavos::numeric) filter (
     where t.approval_status = 'approved' and t.direction = 'in'), 0)
   - coalesce(sum(t.amount_centavos::numeric) filter (
     where t.approval_status = 'approved' and t.direction = 'out'), 0)
    as balance_centavos,
  coalesce(sum(t.amount_centavos::numeric) filter (
    where t.approval_status = 'approved' and t.direction = 'in'), 0)
    as approved_in_centavos,
  coalesce(sum(t.amount_centavos::numeric) filter (
    where t.approval_status = 'approved' and t.direction = 'out'), 0)
    as approved_out_centavos,
  count(t.id) filter (where t.approval_status = 'approved')::integer as approved_count,
  count(t.id) filter (where t.approval_status = 'pending')::integer as pending_count,
  count(t.id) filter (where t.approval_status = 'rejected')::integer as rejected_count
from public.financial_accounts a
left join public.financial_transactions t on t.account_id = a.id
group by a.id, a.name, a.type, a.is_active;

comment on view public.account_balances is
  'Per-account balance in centavos (exact numeric) = Σ approved in − Σ approved out. '
  'Pending/rejected rows contribute zero. security_invoker: callers see only what RLS lets them see (admins only).';

-- ---------------------------------------------------------------------------
-- Write functions (admins only)
-- ---------------------------------------------------------------------------
create function public.record_transaction(
  p_txn_date date,
  p_txn_type public.txn_type,
  p_direction public.txn_direction,
  p_amount_centavos bigint,
  p_account_id uuid,
  p_description text,
  p_reference_no text default null,
  p_category public.txn_category default 'none',
  p_member_id uuid default null,
  p_approve boolean default false
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_approve boolean := coalesce(p_approve, false);
begin
  if not public.is_admin() then
    raise exception 'only administrators can record financial transactions'
      using errcode = '42501';
  end if;

  if p_txn_date is null or p_txn_type is null or p_direction is null
     or p_amount_centavos is null or p_account_id is null then
    raise exception 'date, type, direction, amount and account are required'
      using errcode = '22004';
  end if;
  if p_txn_type = 'reversal' then
    raise exception 'use reverse_transaction() to reverse a transaction' using errcode = '22023';
  end if;
  if p_amount_centavos <= 0 then
    raise exception 'amount must be greater than zero' using errcode = '22023';
  end if;
  if p_amount_centavos > 100000000000000 then
    raise exception 'amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;
  if nullif(btrim(p_description), '') is null then
    raise exception 'description is required' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.financial_accounts a where a.id = p_account_id and a.is_active
  ) then
    raise exception 'financial account not found or inactive' using errcode = '22023';
  end if;

  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, member_id, approval_status, approved_by, approved_at
  ) values (
    p_txn_date, p_txn_type, p_direction, p_amount_centavos, p_account_id,
    nullif(btrim(p_reference_no), ''), btrim(p_description),
    coalesce(p_category, 'none'), v_uid, p_member_id,
    case when v_approve then 'approved'::public.approval_status
         else 'pending'::public.approval_status end,
    case when v_approve then v_uid end,
    case when v_approve then now() end
  )
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.record_transaction(date, public.txn_type, public.txn_direction, bigint,
  uuid, text, text, public.txn_category, uuid, boolean) is
  'Admins only. Records a ledger row (pending, or approved by the caller when p_approve). '
  'Reversals go through reverse_transaction().';

create function public.approve_transaction(p_transaction_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status public.approval_status;
begin
  if not public.is_admin() then
    raise exception 'only administrators can approve financial transactions'
      using errcode = '42501';
  end if;

  select t.approval_status into v_status
    from public.financial_transactions t
   where t.id = p_transaction_id
     for update;
  if not found then
    raise exception 'financial transaction not found' using errcode = 'P0002';
  end if;
  if v_status <> 'pending' then
    raise exception 'financial transaction is already %', v_status using errcode = '55000';
  end if;

  update public.financial_transactions
     set approval_status = 'approved', approved_by = auth.uid(), approved_at = now()
   where id = p_transaction_id;
end;
$$;

create function public.reject_transaction(p_transaction_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status public.approval_status;
  v_reason text := nullif(btrim(p_reason), '');
begin
  if not public.is_admin() then
    raise exception 'only administrators can reject financial transactions'
      using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'a rejection reason is required' using errcode = '22023';
  end if;

  select t.approval_status into v_status
    from public.financial_transactions t
   where t.id = p_transaction_id
     for update;
  if not found then
    raise exception 'financial transaction not found' using errcode = 'P0002';
  end if;
  if v_status <> 'pending' then
    raise exception 'financial transaction is already %', v_status using errcode = '55000';
  end if;

  update public.financial_transactions
     set approval_status = 'rejected', rejected_by = auth.uid(), rejected_at = now(),
         rejection_reason = v_reason
   where id = p_transaction_id;
end;
$$;

create function public.reverse_transaction(p_transaction_id uuid, p_reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(p_reason), '');
  v_orig public.financial_transactions%rowtype;
  v_id uuid;
begin
  if not public.is_admin() then
    raise exception 'only administrators can reverse financial transactions'
      using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'a reversal reason is required' using errcode = '22023';
  end if;

  select * into v_orig
    from public.financial_transactions t
   where t.id = p_transaction_id
     for update;
  if not found then
    raise exception 'financial transaction not found' using errcode = 'P0002';
  end if;
  if v_orig.txn_type = 'reversal' then
    raise exception 'a reversal cannot itself be reversed' using errcode = '55000';
  end if;
  if v_orig.approval_status <> 'approved' then
    raise exception 'only an approved transaction can be reversed (status %)',
      v_orig.approval_status using errcode = '55000';
  end if;
  if exists (
    select 1 from public.financial_transactions r where r.reverses_transaction_id = v_orig.id
  ) then
    raise exception 'financial transaction % has already been reversed', v_orig.txn_code
      using errcode = '55000';
  end if;

  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, member_id, approval_status, approved_by, approved_at,
    reverses_transaction_id
  ) values (
    (now() at time zone 'Asia/Manila')::date,
    'reversal',
    case v_orig.direction when 'in' then 'out'::public.txn_direction
                          else 'in'::public.txn_direction end,
    v_orig.amount_centavos,
    v_orig.account_id,
    v_orig.txn_code,
    left('Reversal of ' || v_orig.txn_code || ': ' || v_reason, 500),
    v_orig.category,
    v_uid,
    v_orig.member_id,
    'approved',
    v_uid,
    now(),
    v_orig.id
  )
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.reverse_transaction(uuid, text) is
  'Admins only. Atomically inserts the approved reversal of an approved, not-yet-reversed, '
  'non-reversal transaction (opposite direction, same amount/account/category).';

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.financial_accounts enable row level security;
alter table public.financial_transactions enable row level security;

create policy financial_accounts_admin_select on public.financial_accounts
  for select to authenticated
  using ((select public.is_admin()));

create policy financial_accounts_admin_insert on public.financial_accounts
  for insert to authenticated
  with check ((select public.is_admin()));

create policy financial_accounts_admin_update on public.financial_accounts
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy financial_transactions_admin_select on public.financial_transactions
  for select to authenticated
  using ((select public.is_admin()));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on table public.financial_accounts, public.financial_transactions, public.account_balances
  from public, anon, authenticated, service_role;
revoke all on sequence public.financial_txn_code_seq from public, anon, authenticated, service_role;

-- financial_accounts: admins (RLS) read, create and edit; id/timestamps are DB-owned; no DELETE.
grant select on table public.financial_accounts to authenticated;
grant insert (name, type, institution, account_number_last4, is_active)
  on table public.financial_accounts to authenticated;
grant update (name, type, institution, account_number_last4, is_active)
  on table public.financial_accounts to authenticated;

-- financial_transactions: read only (RLS: admins). Writes only via the functions below.
grant select on table public.financial_transactions to authenticated;

-- account_balances: security_invoker, so the caller's RLS on the base tables applies.
grant select on table public.account_balances to authenticated;

revoke execute on function public.record_transaction(date, public.txn_type, public.txn_direction,
  bigint, uuid, text, text, public.txn_category, uuid, boolean) from public, anon, service_role;
revoke execute on function public.approve_transaction(uuid) from public, anon, service_role;
revoke execute on function public.reject_transaction(uuid, text) from public, anon, service_role;
revoke execute on function public.reverse_transaction(uuid, text) from public, anon, service_role;
grant execute on function public.record_transaction(date, public.txn_type, public.txn_direction,
  bigint, uuid, text, text, public.txn_category, uuid, boolean) to authenticated;
grant execute on function public.approve_transaction(uuid) to authenticated;
grant execute on function public.reject_transaction(uuid, text) to authenticated;
grant execute on function public.reverse_transaction(uuid, text) to authenticated;

revoke execute on function public.financial_transactions_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_before_update()
  from public, anon, authenticated, service_role;
revoke execute on function public.ledger_prevent_delete()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
select audit.attach('public.financial_accounts');
select audit.attach('public.financial_transactions');
