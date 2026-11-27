-- S14 · Admin records a contribution (spec §4 M3, §6; decisions D1, D9, D12, D13).
--
--   * public.contributions               — member contributions and savings withdrawals (D9),
--                                          integer centavos (D1: bigint, > 0; the sign lives in
--                                          `kind`), status pending → verified | rejected.
--   * public.record_contribution(...)     — admin-only. In ONE transaction: posts one APPROVED
--                                          ledger row (S13 financial_transactions, txn_type
--                                          'contribution', direction in/out, category 'none',
--                                          member_id, source_table/source_id) and inserts the
--                                          contribution as VERIFIED, linked to that ledger row.
--   * public.contribution_details         — view: contribution + member code/name + fund location.
--   * public.member_contribution_totals   — view: per member Σ verified contributions,
--                                          Σ verified withdrawals and savings = difference (D9).
--
-- Money rules (AGENTS.md):
--   1. bigint centavos, 0 < amount <= 1e14 (same cap as the ledger). Aggregates are exact numeric.
--   2. Official totals count VERIFIED rows only; pending/rejected contribute zero.
--   3. Append-only: verified and rejected rows can never be updated; no row can ever be deleted
--      or truncated (BEFORE triggers fire for every role, including the table owner).
--      Corrections are reversal rows (S18; the reverses_contribution_id column exists now).
--   4. The ledger post and the contribution insert happen in one function call / transaction.
--      The ledger row is inserted directly by this SECURITY DEFINER function (not through
--      record_transaction()) because source_table/source_id must be set at insert time: ledger
--      rows are immutable once approved. Every S13 ledger trigger/check still applies.
--   5. Totals are derived by the view, never stored.
--   A BEFORE INSERT/UPDATE trigger proves, for every role, that a verified contribution is linked
--   to an approved ledger row with the same amount, account, date, member and matching direction
--   whose source is this contribution. Conversely, ledger txn_type 'contribution' is reserved
--   for rows posted by record_contribution() (source public.contributions, checked at insert),
--   and a deferred constraint trigger checks at commit that such a row is linked back by its
--   contribution. A ledger row produced by a contribution cannot be reversed with
--   reverse_transaction() (that would desync savings from the fund balance); contribution
--   reversals arrive in S18.
--   D12: no approved outflow may overdraw a fund location (central ledger trigger, see below).
--   D13: withdrawals may be recorded for inactive/suspended members; contributions need an
--   active member.
--
-- Security: RLS — admins read all; a member reads only their own contributions; anon nothing.
-- No API role has INSERT/UPDATE/DELETE/TRUNCATE; writes only via record_contribution().
-- Audited (audit.attach).

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.contribution_status as enum ('pending', 'verified', 'rejected');

-- D9: a savings withdrawal is recorded in the same table with kind = 'withdrawal'.
create type public.contribution_kind as enum ('contribution', 'withdrawal');

create type public.payment_method as enum ('cash', 'bank_transfer', 'e_wallet', 'other');

-- ---------------------------------------------------------------------------
-- contributions
-- ---------------------------------------------------------------------------
-- maxvalue + no cycle: when the 6-digit space runs out inserts fail loudly (same as member_code).
create sequence public.contribution_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.contributions (
  id uuid primary key default gen_random_uuid(),
  contribution_code text not null unique
    default ('CT-' || lpad(nextval('public.contribution_code_seq')::text, 6, '0'))
    constraint contributions_code_format check (contribution_code ~ '^CT-[0-9]{6}$'),
  member_id uuid not null references public.members (id) on delete restrict,
  txn_date date not null,
  amount_centavos bigint not null
    constraint contributions_amount_positive check (amount_centavos > 0)
    constraint contributions_amount_cap check (amount_centavos <= 100000000000000),
  kind public.contribution_kind not null default 'contribution',
  payment_method public.payment_method not null,
  account_id uuid not null references public.financial_accounts (id) on delete restrict,
  reference_no text null
    constraint contributions_reference_no_valid
      check (reference_no is null or (btrim(reference_no) <> '' and char_length(reference_no) <= 100)),
  status public.contribution_status not null,
  verified_by uuid null references public.profiles (id) on delete restrict,
  verified_at timestamptz null,
  remarks text null
    constraint contributions_remarks_valid
      check (remarks is null or (btrim(remarks) <> '' and char_length(remarks) <= 500)),
  ledger_transaction_id uuid null unique
    references public.financial_transactions (id) on delete restrict,
  reverses_contribution_id uuid null unique
    references public.contributions (id) on delete restrict,
  recorded_by uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),

  -- Verified ⇔ verifier, timestamp and ledger link are present.
  constraint contributions_status_fields check (
    case status
      when 'verified' then
        verified_by is not null and verified_at is not null and ledger_transaction_id is not null
      else
        verified_by is null and verified_at is null and ledger_transaction_id is null
    end
  ),
  constraint contributions_not_self_reversal check (
    reverses_contribution_id is null or reverses_contribution_id <> id
  )
);

alter sequence public.contribution_code_seq owned by public.contributions.contribution_code;

create index contributions_member_idx on public.contributions (member_id, status);
create index contributions_txn_date_idx on public.contributions (txn_date);
create index contributions_account_idx on public.contributions (account_id);

comment on table public.contributions is
  'Member contributions and savings withdrawals (spec M3, D9). bigint centavos > 0; sign is kind. '
  'Verified/rejected rows are immutable; never deleted. Write only via record_contribution().';
comment on column public.contributions.contribution_code is
  'Human-readable Transaction ID (CT-000123), generated by the DB.';
comment on column public.contributions.account_id is 'Fund location (spec M3).';
comment on column public.contributions.ledger_transaction_id is
  'The approved ledger row (financial_transactions) posted for this verified contribution.';
comment on column public.contributions.reverses_contribution_id is
  'Reserved for contribution reversals (S18).';

-- ---------------------------------------------------------------------------
-- Guards (BEFORE triggers fire for every role, including the owner)
-- ---------------------------------------------------------------------------
-- A verified contribution must be backed by exactly the ledger row that records it.
create function public.contributions_check_ledger_link(p_row public.contributions)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_txn public.financial_transactions%rowtype;
  v_direction public.txn_direction := 'in';
begin
  if p_row.kind = 'withdrawal' then
    v_direction := 'out';
  end if;
  if p_row.ledger_transaction_id is null then
    raise exception 'a verified contribution must be linked to its ledger transaction'
      using errcode = '23514';
  end if;
  select * into v_txn
    from public.financial_transactions t
   where t.id = p_row.ledger_transaction_id;
  if not found then
    raise exception 'verified contribution must link an existing ledger transaction'
      using errcode = '23503';
  end if;
  if v_txn.approval_status <> 'approved'
     or v_txn.txn_type <> 'contribution'
     or v_txn.category <> 'none'
     or v_txn.amount_centavos <> p_row.amount_centavos
     or v_txn.account_id <> p_row.account_id
     or v_txn.txn_date <> p_row.txn_date
     or v_txn.member_id is distinct from p_row.member_id
     or v_txn.direction <> v_direction
     or v_txn.source_table is distinct from 'public.contributions'
     or v_txn.source_id is distinct from p_row.id then
    raise exception 'ledger transaction % does not match contribution %', v_txn.txn_code,
      p_row.contribution_code using errcode = '23514';
  end if;
end;
$$;

create function public.contributions_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.reverses_contribution_id is not null then
    raise exception 'contribution reversals are not supported yet' using errcode = '0A000';
  end if;
  if new.status = 'verified' then
    perform public.contributions_check_ledger_link(new);
  end if;
  return new;
end;
$$;

create trigger contributions_before_insert
  before insert on public.contributions
  for each row execute function public.contributions_before_insert();

create function public.contributions_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'pending' then
    raise exception 'contribution % is % and cannot be changed', old.contribution_code,
      old.status using errcode = '42501';
  end if;
  if new.id <> old.id
     or new.contribution_code <> old.contribution_code
     or new.recorded_by <> old.recorded_by
     or new.created_at <> old.created_at
     or new.reverses_contribution_id is distinct from old.reverses_contribution_id then
    raise exception 'contribution identity fields cannot be changed' using errcode = '42501';
  end if;
  if new.status = 'verified' then
    perform public.contributions_check_ledger_link(new);
  end if;
  return new;
end;
$$;

create trigger contributions_before_update
  before update on public.contributions
  for each row execute function public.contributions_before_update();

-- Reuse the S13 "permanent" guard: no DELETE, no TRUNCATE, for every role.
create trigger contributions_no_delete
  before delete on public.contributions
  for each row execute function public.ledger_prevent_delete();

create trigger contributions_no_truncate
  before truncate on public.contributions
  for each statement execute function public.ledger_prevent_delete();

-- ---------------------------------------------------------------------------
-- Ledger guards added by S14 (new triggers on the S13 table; S13's migration is not edited)
-- ---------------------------------------------------------------------------
-- (a) txn_type 'contribution' is reserved for rows posted by a contribution: such a row must
--     carry source_table = 'public.contributions' (so record_transaction(...,'contribution',...)
--     and ad-hoc owner inserts are refused), and a ledger row posted by a contribution must not
--     be reversed on its own (the member's savings would still count it). Contribution reversals
--     (S18) will reverse both sides together.
create function public.financial_transactions_contribution_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.txn_type = 'contribution')
     <> (new.source_table is not distinct from 'public.contributions') then
    raise exception 'ledger rows of type contribution are posted only by record_contribution() '
      '(and only they may have source public.contributions)' using errcode = '23514';
  end if;
  if new.reverses_transaction_id is not null and exists (
    select 1 from public.financial_transactions t
     where t.id = new.reverses_transaction_id
       and t.source_table = 'public.contributions'
  ) then
    raise exception 'this ledger transaction belongs to a contribution; reverse the contribution instead'
      using errcode = '55000';
  end if;
  return new;
end;
$$;

create trigger financial_transactions_contribution_guard
  before insert on public.financial_transactions
  for each row execute function public.financial_transactions_contribution_guard();

-- (b) Deferred to commit (record_contribution posts the ledger row first, then the contribution):
--     a ledger row sourced from contributions must be linked back by exactly that contribution.
create function public.financial_transactions_check_contribution_link()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.source_table = 'public.contributions' and not exists (
    select 1 from public.contributions c
     where c.id = new.source_id and c.ledger_transaction_id = new.id
  ) then
    raise exception 'ledger transaction % has no contribution linked to it', new.txn_code
      using errcode = '23503';
  end if;
  return null;
end;
$$;

create constraint trigger financial_transactions_contribution_link
  after insert on public.financial_transactions
  deferrable initially deferred
  for each row
  -- WHEN is evaluated at queue time: only contribution-sourced rows queue a commit-time check
  -- (other rows leave no pending trigger events, e.g. nothing blocks an owner TRUNCATE attempt
  -- from reaching the S13 guard).
  when (new.source_table = 'public.contributions')
  execute function public.financial_transactions_check_contribution_link();

-- (c) D12: no outgoing transaction may overdraw a fund location. Fires whenever a row BECOMES
--     approved with direction 'out' (approved at insert, or pending → approved), for every role
--     and every path (record_transaction, approve_transaction, record_contribution withdrawals).
--     The account row is locked first, so concurrent outflows from one account are serialised
--     and each sees the others' committed rows.
--     Reversals are NOT exempt (owner decision D12, applied literally): the reversal of an 'in'
--     row is an outflow and is guarded like any other; the reversal of an 'out' row is an inflow
--     and needs no guard. Corrective workflow when a mistaken receipt's funds were already paid
--     out (so reversing it would overdraw): first record the correcting inflow (e.g. the money
--     returned, or a transfer in from another fund location), approve it, then reverse the
--     mistaken receipt.
create function public.financial_transactions_overdraft_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_balance numeric;
begin
  if new.approval_status <> 'approved' or new.direction <> 'out' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.approval_status = 'approved' then
    return new;
  end if;

  perform 1 from public.financial_accounts a where a.id = new.account_id for no key update;

  select coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'in'), 0)
       - coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'out'), 0)
    into v_balance
    from public.financial_transactions t
   where t.account_id = new.account_id
     and t.approval_status = 'approved'
     and t.id <> new.id;

  if v_balance < new.amount_centavos::numeric then
    raise exception 'insufficient funds: % centavos out exceeds the fund location balance of % centavos',
      new.amount_centavos, v_balance using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger financial_transactions_overdraft_guard
  before insert or update on public.financial_transactions
  for each row execute function public.financial_transactions_overdraft_guard();

-- ---------------------------------------------------------------------------
-- Views (security_invoker: the caller's RLS on the base tables applies)
-- ---------------------------------------------------------------------------
-- Fund location / ledger code are LEFT JOINed: members cannot read financial_accounts or the
-- ledger (admin-only), so for them those columns are null while their own rows still show.
create view public.contribution_details
with (security_invoker = true)
as
select
  c.id,
  c.contribution_code,
  c.member_id,
  m.member_code,
  m.full_name as member_name,
  c.txn_date,
  c.amount_centavos,
  c.kind,
  c.payment_method,
  c.account_id,
  a.name as account_name,
  c.reference_no,
  c.status,
  c.verified_by,
  c.verified_at,
  c.remarks,
  c.ledger_transaction_id,
  t.txn_code as ledger_txn_code,
  c.reverses_contribution_id,
  c.recorded_by,
  c.created_at
from public.contributions c
join public.members m on m.id = c.member_id
left join public.financial_accounts a on a.id = c.account_id
left join public.financial_transactions t on t.id = c.ledger_transaction_id;

comment on view public.contribution_details is
  'Contributions with member code/name and fund location (spec M3 fields). security_invoker.';

-- D9. Sums are exact numeric (never cast back to bigint; see S13 account_balances).
create view public.member_contribution_totals
with (security_invoker = true)
as
select
  m.id as member_id,
  m.member_code,
  m.full_name as member_name,
  coalesce(sum(c.amount_centavos::numeric) filter (
    where c.status = 'verified' and c.kind = 'contribution'), 0)
    as total_contributions_centavos,
  coalesce(sum(c.amount_centavos::numeric) filter (
    where c.status = 'verified' and c.kind = 'withdrawal'), 0)
    as total_withdrawals_centavos,
  coalesce(sum(c.amount_centavos::numeric) filter (
    where c.status = 'verified' and c.kind = 'contribution'), 0)
  - coalesce(sum(c.amount_centavos::numeric) filter (
    where c.status = 'verified' and c.kind = 'withdrawal'), 0)
    as total_savings_centavos,
  count(c.id) filter (where c.status = 'verified')::integer as verified_count,
  count(c.id) filter (where c.status = 'pending')::integer as pending_count
from public.members m
left join public.contributions c on c.member_id = m.id
group by m.id, m.member_code, m.full_name;

comment on view public.member_contribution_totals is
  'Per member (D9): total_contributions = Σ verified contributions, total_withdrawals = Σ verified '
  'withdrawals, total_savings = difference. Exact numeric centavos. Pending/rejected count zero.';

-- ---------------------------------------------------------------------------
-- record_contribution (admins only)
-- ---------------------------------------------------------------------------
create function public.record_contribution(
  p_member_id uuid,
  p_txn_date date,
  p_amount_centavos bigint,
  p_payment_method public.payment_method,
  p_account_id uuid,
  p_reference_no text default null,
  p_remarks text default null,
  p_kind public.contribution_kind default 'contribution'
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_kind public.contribution_kind := coalesce(p_kind, 'contribution');
  v_member public.members%rowtype;
  v_savings numeric;
  v_id uuid := gen_random_uuid();
  v_code text;
  v_txn_id uuid;
begin
  if not public.is_admin() then
    raise exception 'only administrators can record contributions' using errcode = '42501';
  end if;

  if p_member_id is null or p_txn_date is null or p_amount_centavos is null
     or p_payment_method is null or p_account_id is null then
    raise exception 'member, date, amount, payment method and fund location are required'
      using errcode = '22004';
  end if;
  if p_amount_centavos <= 0 then
    raise exception 'amount must be greater than zero' using errcode = '22023';
  end if;
  if p_amount_centavos > 100000000000000 then
    raise exception 'amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;

  -- Lock the member row: concurrent withdrawals for the same member are serialised, so the
  -- balance check below cannot be raced.
  select * into v_member
    from public.members m
   where m.id = p_member_id
     for no key update;
  if not found then
    raise exception 'member not found' using errcode = '22023';
  end if;
  -- D13: inactive/suspended members may still withdraw their savings; new contributions
  -- require an active member.
  if v_kind = 'contribution' and v_member.status <> 'active' then
    raise exception 'member % is %: only active members can make contributions',
      v_member.member_code, v_member.status using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.financial_accounts a where a.id = p_account_id and a.is_active
  ) then
    raise exception 'fund location not found or inactive' using errcode = '22023';
  end if;

  if v_kind = 'withdrawal' then
    select coalesce(sum(c.amount_centavos::numeric) filter (where c.kind = 'contribution'), 0)
         - coalesce(sum(c.amount_centavos::numeric) filter (where c.kind = 'withdrawal'), 0)
      into v_savings
      from public.contributions c
     where c.member_id = p_member_id
       and c.status = 'verified';
    if p_amount_centavos::numeric > v_savings then
      raise exception 'withdrawal of % centavos exceeds the member''s savings balance of % centavos',
        p_amount_centavos, v_savings using errcode = '22023';
    end if;
  end if;

  v_code := 'CT-' || lpad(nextval('public.contribution_code_seq')::text, 6, '0');

  -- 1) The approved ledger row (S13 ledger: all its triggers and checks apply).
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, member_id, approval_status, approved_by, approved_at,
    source_table, source_id
  ) values (
    p_txn_date,
    'contribution',
    case v_kind when 'contribution' then 'in'::public.txn_direction
                else 'out'::public.txn_direction end,
    p_amount_centavos,
    p_account_id,
    nullif(btrim(p_reference_no), ''),
    case v_kind when 'contribution' then 'Contribution ' else 'Savings withdrawal ' end
      || v_code || ' (' || v_member.member_code || ')',
    'none',
    v_uid,
    p_member_id,
    'approved',
    v_uid,
    now(),
    'public.contributions',
    v_id
  )
  returning id into v_txn_id;

  -- 2) The verified contribution, linked to it (the insert trigger re-checks the link).
  insert into public.contributions (
    id, contribution_code, member_id, txn_date, amount_centavos, kind, payment_method,
    account_id, reference_no, status, verified_by, verified_at, remarks, ledger_transaction_id,
    recorded_by
  ) values (
    v_id, v_code, p_member_id, p_txn_date, p_amount_centavos, v_kind, p_payment_method,
    p_account_id, nullif(btrim(p_reference_no), ''), 'verified', v_uid, now(),
    nullif(btrim(p_remarks), ''), v_txn_id, v_uid
  );

  return v_id;
end;
$$;

comment on function public.record_contribution(uuid, date, bigint, public.payment_method, uuid,
  text, text, public.contribution_kind) is
  'Admins only. Atomically records a VERIFIED contribution (or D9 savings withdrawal, which may '
  'not exceed the member''s verified savings) and its approved ledger row. Returns the contribution id.';

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.contributions enable row level security;

create policy contributions_admin_select on public.contributions
  for select to authenticated
  using ((select public.is_admin()));

create policy contributions_select_own on public.contributions
  for select to authenticated
  using (member_id = (select public.current_member_id()));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on table public.contributions, public.contribution_details,
  public.member_contribution_totals
  from public, anon, authenticated, service_role;
revoke all on sequence public.contribution_code_seq from public, anon, authenticated, service_role;

-- Read only (RLS decides which rows). Writes only via record_contribution().
grant select on table public.contributions to authenticated;
grant select on table public.contribution_details to authenticated;
grant select on table public.member_contribution_totals to authenticated;

revoke execute on function public.record_contribution(uuid, date, bigint, public.payment_method,
  uuid, text, text, public.contribution_kind) from public, anon, service_role;
grant execute on function public.record_contribution(uuid, date, bigint, public.payment_method,
  uuid, text, text, public.contribution_kind) to authenticated;

revoke execute on function public.contributions_check_ledger_link(public.contributions)
  from public, anon, authenticated, service_role;
revoke execute on function public.contributions_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.contributions_before_update()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_contribution_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_check_contribution_link()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_overdraft_guard()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
select audit.attach('public.contributions');
