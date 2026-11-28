-- S28 · Fund transfers (spec §4 M6: "Fund transfers between accounts must not be counted as
-- income or expenses"; decisions D1, D6, D12).
--
--   * public.fund_transfers — one row per movement of money between two of the organisation's
--     fund locations (Cash ↔ Bank ↔ E-Wallet ↔ Other). Each row owns exactly two ledger rows:
--     an OUT leg on the source and an IN leg on the destination, same amount (bigint centavos,
--     D1), same date, same approval status, category 'none' (D6: never income or expense),
--     source_table 'public.fund_transfers' / source_id = transfer id, linked both ways
--     (out_transaction_id / in_transaction_id). Pending → approved | rejected once, both legs
--     together; immutable afterwards. A reversal is itself a fund_transfers row
--     (reverses_transfer_id, unique → at most once) with swapped accounts whose two legs are
--     'reversal' ledger rows of the original legs (OUT leg = reversal of the original IN leg,
--     IN leg = reversal of the original OUT leg). A reversal cannot be reversed.
--   * record_fund_transfer / approve_fund_transfer / reject_fund_transfer /
--     reverse_fund_transfer — admin-only SECURITY DEFINER RPCs, each one transaction. Both
--     fund-location rows are locked first, in uuid order (deterministic → no deadlock between
--     concurrent transfers A→B and B→A). D12: the S14 overdraft guard refuses the OUT leg when
--     it becomes approved beyond the source balance (record with p_approve, approve, and the
--     destination outflow of a reversal). An exact balance is allowed.
--   * fund_transfer_details — view (security_invoker, admin-only) for the UI.
--
-- Ledger guards (earlier migrations are not edited; record_transaction is replaced):
--   (a) record_transaction(...'transfer'...) is refused (22023): the type is reserved for
--       record_fund_transfer().
--   (b) BEFORE INSERT: a ledger row with source public.fund_transfers, or the reversal of a
--       transfer leg, is accepted only inside a fund-transfer RPC (transaction-local marker
--       app.fund_transfer = the transfer id). So reverse_transaction() on a single leg → 55000.
--   (c) BEFORE UPDATE: a transfer leg (type 'transfer' or source public.fund_transfers) may be
--       approved/rejected only inside approve_/reject_fund_transfer() (marker) → a single-leg
--       approve_transaction()/reject_transaction() is refused (42501).
--   (d) DEFERRED (commit-time) pair checks, both tables: every 'transfer' ledger row and every
--       row with source public.fund_transfers belongs to exactly one fund_transfers row whose
--       two legs match it (accounts, opposite directions, equal amount/date/status, category
--       none, exactly two legs). So an owner-inserted orphan transfer row (or a single-leg
--       status change) cannot commit. These are deferred rather than immediate so that rows
--       inserted inside rolled-back test transactions before this slice (S27 fixtures) keep
--       working; nothing orphaned can ever be committed.
--
-- Income/expense: income_expense_summary (S27) and general_transactions only read receipt /
-- disbursement types (and their reversals), so transfer legs and their reversal legs are
-- excluded by type; every leg is category 'none' (S13 check + pair check).
--
-- Approve requires both fund locations to be active (money moves at approval); a reversal does
-- not (a mistake must stay correctable after a location is deactivated).
--
-- Security: RLS on fund_transfers (admin-only SELECT; members and anon see nothing); no API
-- role has INSERT/UPDATE/DELETE/TRUNCATE; BEFORE triggers make it immutable once decided for
-- every role, including the owner; no DELETE/TRUNCATE ever. Audited (audit.attach).

-- ---------------------------------------------------------------------------
-- fund_transfers
-- ---------------------------------------------------------------------------
create sequence public.fund_transfer_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.fund_transfers (
  id uuid primary key default gen_random_uuid(),
  transfer_code text not null unique
    default ('TF-' || lpad(nextval('public.fund_transfer_code_seq')::text, 6, '0'))
    constraint fund_transfers_code_format check (transfer_code ~ '^TF-[0-9]{6}$'),
  from_account_id uuid not null references public.financial_accounts (id) on delete restrict,
  to_account_id uuid not null references public.financial_accounts (id) on delete restrict,
  amount_centavos bigint not null
    constraint fund_transfers_amount_positive check (amount_centavos > 0)
    constraint fund_transfers_amount_cap check (amount_centavos <= 100000000000000),
  transfer_date date not null,
  reference_no text null
    constraint fund_transfers_reference_no_valid
      check (reference_no is null or (btrim(reference_no) <> '' and char_length(reference_no) <= 100)),
  description text null
    constraint fund_transfers_description_valid
      check (description is null or (btrim(description) <> '' and char_length(description) <= 500)),
  out_transaction_id uuid not null unique
    references public.financial_transactions (id) on delete restrict,
  in_transaction_id uuid not null unique
    references public.financial_transactions (id) on delete restrict,
  status public.approval_status not null default 'pending',
  recorded_by uuid not null references public.profiles (id) on delete restrict,
  approved_by uuid null references public.profiles (id) on delete restrict,
  approved_at timestamptz null,
  rejected_by uuid null references public.profiles (id) on delete restrict,
  rejected_at timestamptz null,
  rejection_reason text null,
  reverses_transfer_id uuid null unique
    references public.fund_transfers (id) on delete restrict,
  created_at timestamptz not null default now(),

  constraint fund_transfers_accounts_differ check (from_account_id <> to_account_id),
  constraint fund_transfers_legs_differ check (out_transaction_id <> in_transaction_id),
  constraint fund_transfers_approval_fields check (
    case status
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
  constraint fund_transfers_reversal_approved check (
    reverses_transfer_id is null or status = 'approved'
  ),
  constraint fund_transfers_not_self_reversal check (
    reverses_transfer_id is null or reverses_transfer_id <> id
  )
);

alter sequence public.fund_transfer_code_seq owned by public.fund_transfers.transfer_code;

create index fund_transfers_date_idx on public.fund_transfers (transfer_date);

comment on table public.fund_transfers is
  'Fund transfers between the organisation''s fund locations (spec M6). Each row owns an OUT and '
  'an IN ledger leg (category none: never income or expense). Immutable once approved/rejected; '
  'corrections are reversal transfers. Write only via record_/approve_/reject_/reverse_fund_transfer().';
comment on column public.fund_transfers.transfer_code is
  'Human-readable Transfer ID (TF-000123), generated by the DB.';
comment on column public.fund_transfers.reverses_transfer_id is
  'For a reversal transfer: the approved original it cancels (at most one reversal each).';

-- ---------------------------------------------------------------------------
-- Pair check (used immediately on insert and again at commit)
-- ---------------------------------------------------------------------------
-- Takes the row as jsonb (not the composite type) so PostgREST does not expose it as a
-- computed field of fund_transfers.
create function public.fund_transfer_check(p_row jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  p public.fund_transfers := jsonb_populate_record(null::public.fund_transfers, p_row);
  v_out public.financial_transactions%rowtype;
  v_in public.financial_transactions%rowtype;
  v_orig public.fund_transfers%rowtype;
begin
  select * into v_out from public.financial_transactions t where t.id = p.out_transaction_id;
  select * into v_in from public.financial_transactions t where t.id = p.in_transaction_id;
  if v_out.id is null or v_in.id is null then
    raise exception 'fund transfer %: both ledger legs must exist', p.transfer_code
      using errcode = '23503';
  end if;

  if v_out.source_table is distinct from 'public.fund_transfers'
     or v_in.source_table is distinct from 'public.fund_transfers'
     or v_out.source_id is distinct from p.id or v_in.source_id is distinct from p.id
     or v_out.direction <> 'out' or v_in.direction <> 'in'
     or v_out.account_id <> p.from_account_id or v_in.account_id <> p.to_account_id
     or v_out.amount_centavos <> p.amount_centavos or v_in.amount_centavos <> p.amount_centavos
     or v_out.txn_date <> p.transfer_date or v_in.txn_date <> p.transfer_date
     or v_out.approval_status <> p.status or v_in.approval_status <> p.status
     or v_out.category <> 'none' or v_in.category <> 'none'
     or v_out.member_id is not null or v_in.member_id is not null then
    raise exception 'fund transfer %: the ledger legs must be an OUT from the source and an IN to '
      'the destination with the same amount, date and status, category none', p.transfer_code
      using errcode = '23514';
  end if;

  if (
    select count(*) from public.financial_transactions t
     where t.source_table = 'public.fund_transfers' and t.source_id = p.id
  ) <> 2 then
    raise exception 'fund transfer %: exactly two ledger legs are allowed', p.transfer_code
      using errcode = '23514';
  end if;

  if p.reverses_transfer_id is null then
    if v_out.txn_type <> 'transfer' or v_in.txn_type <> 'transfer'
       or v_out.reverses_transaction_id is not null or v_in.reverses_transaction_id is not null then
      raise exception 'fund transfer %: both legs must be of type transfer', p.transfer_code
        using errcode = '23514';
    end if;
  else
    select * into v_orig from public.fund_transfers f where f.id = p.reverses_transfer_id;
    if v_orig.id is null then
      raise exception 'reversed fund transfer not found' using errcode = '23503';
    end if;
    if v_orig.reverses_transfer_id is not null then
      raise exception 'a fund transfer reversal cannot itself be reversed' using errcode = '23514';
    end if;
    if v_orig.status <> 'approved' then
      raise exception 'only an approved fund transfer can be reversed (status %)', v_orig.status
        using errcode = '23514';
    end if;
    if p.from_account_id <> v_orig.to_account_id or p.to_account_id <> v_orig.from_account_id
       or p.amount_centavos <> v_orig.amount_centavos
       or v_out.txn_type <> 'reversal' or v_in.txn_type <> 'reversal'
       or v_out.reverses_transaction_id is distinct from v_orig.in_transaction_id
       or v_in.reverses_transaction_id is distinct from v_orig.out_transaction_id then
      raise exception 'fund transfer %: a reversal swaps the accounts and reverses both legs of %',
        p.transfer_code, v_orig.transfer_code using errcode = '23514';
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- fund_transfers guards
-- ---------------------------------------------------------------------------
create function public.fund_transfers_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'rejected' then
    raise exception 'a fund transfer cannot be inserted as rejected' using errcode = '23514';
  end if;
  if new.reverses_transfer_id is not null then
    -- Lock the original so a concurrent reversal waits (and then hits the unique key).
    perform 1 from public.fund_transfers f where f.id = new.reverses_transfer_id for update;
  end if;
  perform public.fund_transfer_check(to_jsonb(new));
  return new;
end;
$$;

create trigger fund_transfers_before_insert
  before insert on public.fund_transfers
  for each row execute function public.fund_transfers_before_insert();

create function public.fund_transfers_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_decision_fields constant text[] := array[
    'status', 'approved_by', 'approved_at', 'rejected_by', 'rejected_at', 'rejection_reason'
  ];
begin
  if old.status <> 'pending' then
    raise exception 'fund transfer % is % and cannot be changed', old.transfer_code, old.status
      using errcode = '42501';
  end if;
  if new.status not in ('approved', 'rejected') then
    raise exception 'a pending fund transfer may only be approved or rejected'
      using errcode = '42501';
  end if;
  if (to_jsonb(new) - v_decision_fields) is distinct from (to_jsonb(old) - v_decision_fields) then
    raise exception 'only the approval decision of a pending fund transfer may change'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger fund_transfers_before_update
  before update on public.fund_transfers
  for each row execute function public.fund_transfers_before_update();

create trigger fund_transfers_no_delete
  before delete on public.fund_transfers
  for each row execute function public.ledger_prevent_delete();

create trigger fund_transfers_no_truncate
  before truncate on public.fund_transfers
  for each statement execute function public.ledger_prevent_delete();

-- Commit-time: the transfer row still matches its legs (e.g. after a status change).
-- The pair-check trigger functions are SECURITY DEFINER: a deferred trigger fires at COMMIT as
-- the session role (authenticated), which has no EXECUTE on fund_transfer_check() and whose RLS
-- must not hide rows from the check. They cannot be called directly (trigger functions).
create function public.fund_transfers_check_pair()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fund_transfers%rowtype;
begin
  select * into v_row from public.fund_transfers f where f.id = new.id;
  perform public.fund_transfer_check(to_jsonb(v_row));
  return null;
end;
$$;

create constraint trigger fund_transfers_pair
  after insert or update on public.fund_transfers
  deferrable initially deferred
  for each row execute function public.fund_transfers_check_pair();

-- ---------------------------------------------------------------------------
-- Ledger guards
-- ---------------------------------------------------------------------------
create function public.financial_transactions_fund_transfer_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_marker text := coalesce(current_setting('app.fund_transfer', true), '');
  v_is_leg_reversal boolean := false;
begin
  if tg_op = 'UPDATE' then
    if old.txn_type = 'transfer' or old.source_table is not distinct from 'public.fund_transfers'
    then
      if old.source_id is null or v_marker <> old.source_id::text then
        raise exception 'ledger transaction % is one leg of a fund transfer; approve or reject the '
          'fund transfer instead', old.txn_code using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  if new.reverses_transaction_id is not null then
    select (t.txn_type = 'transfer' or t.source_table is not distinct from 'public.fund_transfers')
      into v_is_leg_reversal
      from public.financial_transactions t
     where t.id = new.reverses_transaction_id;
    if coalesce(v_is_leg_reversal, false)
       and (new.source_table is distinct from 'public.fund_transfers'
            or new.source_id is null or v_marker <> new.source_id::text) then
      raise exception 'this ledger transaction is one leg of a fund transfer; reverse the fund '
        'transfer instead (reverse_fund_transfer)' using errcode = '55000';
    end if;
  end if;

  if new.source_table is not distinct from 'public.fund_transfers' then
    if new.txn_type not in ('transfer', 'reversal')
       or (new.txn_type = 'reversal') <> coalesce(v_is_leg_reversal, false)
       or new.source_id is null or v_marker <> new.source_id::text then
      raise exception 'fund transfer ledger rows are posted only by record_fund_transfer() / '
        'reverse_fund_transfer()' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger financial_transactions_fund_transfer_guard
  before insert or update on public.financial_transactions
  for each row execute function public.financial_transactions_fund_transfer_guard();

-- Commit-time: every transfer ledger row belongs to exactly one fund transfer that matches it.
create function public.financial_transactions_check_fund_transfer_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fund_transfers%rowtype;
  v_count integer;
begin
  select count(*)::integer into v_count
    from public.fund_transfers f
   where f.out_transaction_id = new.id or f.in_transaction_id = new.id;
  select * into v_row
    from public.fund_transfers f
   where f.out_transaction_id = new.id or f.in_transaction_id = new.id
   limit 1;
  if v_count <> 1 or v_row.id is distinct from new.source_id
     or new.source_table is distinct from 'public.fund_transfers' then
    raise exception 'ledger transaction % has no fund transfer linked to it', new.txn_code
      using errcode = '23503';
  end if;
  perform public.fund_transfer_check(to_jsonb(v_row));
  return null;
end;
$$;

create constraint trigger financial_transactions_fund_transfer_link
  after insert or update on public.financial_transactions
  deferrable initially deferred
  for each row
  when (new.txn_type = 'transfer' or new.source_table = 'public.fund_transfers')
  execute function public.financial_transactions_check_fund_transfer_link();

-- ---------------------------------------------------------------------------
-- record_transaction: 'transfer' is reserved for record_fund_transfer() (otherwise unchanged)
-- ---------------------------------------------------------------------------
create or replace function public.record_transaction(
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
  if p_txn_type = 'transfer' then
    raise exception 'use record_fund_transfer() to move money between fund locations'
      using errcode = '22023';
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

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Locks both fund locations in uuid order (deterministic → no deadlock) and returns how many of
-- them are active.
create function public.fund_transfer_lock_accounts(p_a uuid, p_b uuid)
returns integer
language sql
volatile
set search_path = ''
as $$
  with locked as (
    select a.id, a.is_active
      from public.financial_accounts a
     where a.id in (p_a, p_b)
     order by a.id
       for no key update
  )
  select count(*)::integer from locked where is_active;
$$;

-- ---------------------------------------------------------------------------
-- record_fund_transfer
-- ---------------------------------------------------------------------------
create function public.record_fund_transfer(
  p_from uuid,
  p_to uuid,
  p_amount_centavos bigint,
  p_date date,
  p_reference_no text default null,
  p_description text default null,
  p_approve boolean default true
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
  v_approve boolean := coalesce(p_approve, true);
  v_status public.approval_status;
  v_reference text := nullif(btrim(p_reference_no), '');
  v_description text := nullif(btrim(p_description), '');
  v_from_name text;
  v_to_name text;
  v_id uuid := gen_random_uuid();
  v_code text;
  v_out uuid;
  v_in uuid;
begin
  if not public.is_admin() then
    raise exception 'only administrators can transfer funds' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_amount_centavos is null or p_date is null then
    raise exception 'source, destination, amount and date are required' using errcode = '22004';
  end if;
  if p_from = p_to then
    raise exception 'the source and destination fund locations must differ'
      using errcode = '22023';
  end if;
  if p_amount_centavos <= 0 then
    raise exception 'amount must be greater than zero' using errcode = '22023';
  end if;
  if p_amount_centavos > 100000000000000 then
    raise exception 'amount exceeds the maximum of 100000000000000 centavos (PHP 1,000,000,000,000.00)'
      using errcode = '22023';
  end if;
  if p_date > v_today then
    raise exception 'transfer date % is in the future (today is %)', p_date, v_today
      using errcode = '22023';
  end if;
  if char_length(v_reference) > 100 then
    raise exception 'reference number is too long (max 100 characters)' using errcode = '22023';
  end if;
  if char_length(v_description) > 500 then
    raise exception 'description is too long (max 500 characters)' using errcode = '22023';
  end if;

  if public.fund_transfer_lock_accounts(p_from, p_to) <> 2 then
    raise exception 'financial account not found or inactive' using errcode = '22023';
  end if;
  select a.name into v_from_name from public.financial_accounts a where a.id = p_from;
  select a.name into v_to_name from public.financial_accounts a where a.id = p_to;

  v_status := case when v_approve then 'approved'::public.approval_status
                   else 'pending'::public.approval_status end;
  v_code := 'TF-' || lpad(nextval('public.fund_transfer_code_seq')::text, 6, '0');

  perform set_config('app.fund_transfer', v_id::text, true);

  -- OUT leg first: when approved, the D12 overdraft guard checks the source balance.
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, approval_status, approved_by, approved_at, source_table, source_id
  ) values (
    p_date, 'transfer', 'out', p_amount_centavos, p_from, v_reference,
    left(v_code || ' transfer to ' || v_to_name || coalesce(': ' || v_description, ''), 500),
    'none', v_uid, v_status,
    case when v_approve then v_uid end, case when v_approve then now() end,
    'public.fund_transfers', v_id
  )
  returning id into v_out;

  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, approval_status, approved_by, approved_at, source_table, source_id
  ) values (
    p_date, 'transfer', 'in', p_amount_centavos, p_to, v_reference,
    left(v_code || ' transfer from ' || v_from_name || coalesce(': ' || v_description, ''), 500),
    'none', v_uid, v_status,
    case when v_approve then v_uid end, case when v_approve then now() end,
    'public.fund_transfers', v_id
  )
  returning id into v_in;

  insert into public.fund_transfers (
    id, transfer_code, from_account_id, to_account_id, amount_centavos, transfer_date,
    reference_no, description, out_transaction_id, in_transaction_id, status, recorded_by,
    approved_by, approved_at
  ) values (
    v_id, v_code, p_from, p_to, p_amount_centavos, p_date, v_reference, v_description, v_out,
    v_in, v_status, v_uid,
    case when v_approve then v_uid end, case when v_approve then now() end
  );

  perform set_config('app.fund_transfer', '', true);
  return v_id;
end;
$$;

comment on function public.record_fund_transfer(uuid, uuid, bigint, date, text, text, boolean) is
  'Admins only. One transaction: an OUT ledger leg on the source, an IN leg on the destination '
  '(type transfer, category none, same amount/date) and the fund_transfers row, linked both ways; '
  'approved now (default) or pending. D12: an approved transfer cannot overdraw the source.';

-- ---------------------------------------------------------------------------
-- approve_fund_transfer / reject_fund_transfer
-- ---------------------------------------------------------------------------
create function public.approve_fund_transfer(p_transfer_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.fund_transfers%rowtype;
begin
  if not public.is_admin() then
    raise exception 'only administrators can approve fund transfers' using errcode = '42501';
  end if;

  select * into v_row from public.fund_transfers f where f.id = p_transfer_id for update;
  if not found then
    raise exception 'fund transfer not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'pending' then
    raise exception 'fund transfer % is already %', v_row.transfer_code, v_row.status
      using errcode = '55000';
  end if;
  if public.fund_transfer_lock_accounts(v_row.from_account_id, v_row.to_account_id) <> 2 then
    raise exception 'financial account not found or inactive' using errcode = '22023';
  end if;

  perform set_config('app.fund_transfer', v_row.id::text, true);
  -- OUT leg first: the D12 overdraft guard checks the source balance.
  update public.financial_transactions
     set approval_status = 'approved', approved_by = v_uid, approved_at = now()
   where id = v_row.out_transaction_id;
  update public.financial_transactions
     set approval_status = 'approved', approved_by = v_uid, approved_at = now()
   where id = v_row.in_transaction_id;
  update public.fund_transfers
     set status = 'approved', approved_by = v_uid, approved_at = now()
   where id = v_row.id;
  perform set_config('app.fund_transfer', '', true);
end;
$$;

create function public.reject_fund_transfer(p_transfer_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(p_reason), '');
  v_row public.fund_transfers%rowtype;
begin
  if not public.is_admin() then
    raise exception 'only administrators can reject fund transfers' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'a rejection reason is required' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'the rejection reason is too long (max 500 characters)'
      using errcode = '22023';
  end if;

  select * into v_row from public.fund_transfers f where f.id = p_transfer_id for update;
  if not found then
    raise exception 'fund transfer not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'pending' then
    raise exception 'fund transfer % is already %', v_row.transfer_code, v_row.status
      using errcode = '55000';
  end if;
  perform public.fund_transfer_lock_accounts(v_row.from_account_id, v_row.to_account_id);

  perform set_config('app.fund_transfer', v_row.id::text, true);
  update public.financial_transactions
     set approval_status = 'rejected', rejected_by = v_uid, rejected_at = now(),
         rejection_reason = v_reason
   where id in (v_row.out_transaction_id, v_row.in_transaction_id);
  update public.fund_transfers
     set status = 'rejected', rejected_by = v_uid, rejected_at = now(), rejection_reason = v_reason
   where id = v_row.id;
  perform set_config('app.fund_transfer', '', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- reverse_fund_transfer
-- ---------------------------------------------------------------------------
create function public.reverse_fund_transfer(p_transfer_id uuid, p_reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_reason text := nullif(btrim(p_reason), '');
  v_orig public.fund_transfers%rowtype;
  v_id uuid := gen_random_uuid();
  v_code text;
  v_description text;
  v_out uuid;
  v_in uuid;
begin
  if not public.is_admin() then
    raise exception 'only administrators can reverse fund transfers' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'a reversal reason is required' using errcode = '22023';
  end if;

  select * into v_orig from public.fund_transfers f where f.id = p_transfer_id for update;
  if not found then
    raise exception 'fund transfer not found' using errcode = 'P0002';
  end if;
  if v_orig.reverses_transfer_id is not null then
    raise exception 'a fund transfer reversal cannot itself be reversed' using errcode = '55000';
  end if;
  if v_orig.status <> 'approved' then
    raise exception 'only an approved fund transfer can be reversed (status %)', v_orig.status
      using errcode = '55000';
  end if;
  if exists (select 1 from public.fund_transfers r where r.reverses_transfer_id = v_orig.id) then
    raise exception 'fund transfer % has already been reversed', v_orig.transfer_code
      using errcode = '55000';
  end if;
  perform public.fund_transfer_lock_accounts(v_orig.from_account_id, v_orig.to_account_id);

  v_code := 'TF-' || lpad(nextval('public.fund_transfer_code_seq')::text, 6, '0');
  v_description := left('Reversal of ' || v_orig.transfer_code || ': ' || v_reason, 500);

  perform set_config('app.fund_transfer', v_id::text, true);

  -- OUT leg = reversal of the original IN leg (money leaves the destination; D12 applies).
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, approval_status, approved_by, approved_at, reverses_transaction_id,
    source_table, source_id
  ) values (
    v_today, 'reversal', 'out', v_orig.amount_centavos, v_orig.to_account_id,
    v_orig.transfer_code, left(v_code || ' ' || v_description, 500), 'none', v_uid,
    'approved', v_uid, now(), v_orig.in_transaction_id, 'public.fund_transfers', v_id
  )
  returning id into v_out;

  -- IN leg = reversal of the original OUT leg (money returns to the source).
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, approval_status, approved_by, approved_at, reverses_transaction_id,
    source_table, source_id
  ) values (
    v_today, 'reversal', 'in', v_orig.amount_centavos, v_orig.from_account_id,
    v_orig.transfer_code, left(v_code || ' ' || v_description, 500), 'none', v_uid,
    'approved', v_uid, now(), v_orig.out_transaction_id, 'public.fund_transfers', v_id
  )
  returning id into v_in;

  insert into public.fund_transfers (
    id, transfer_code, from_account_id, to_account_id, amount_centavos, transfer_date,
    reference_no, description, out_transaction_id, in_transaction_id, status, recorded_by,
    approved_by, approved_at, reverses_transfer_id
  ) values (
    v_id, v_code, v_orig.to_account_id, v_orig.from_account_id, v_orig.amount_centavos, v_today,
    v_orig.transfer_code, v_description, v_out, v_in, 'approved', v_uid, v_uid, now(), v_orig.id
  );

  perform set_config('app.fund_transfer', '', true);
  return v_id;
end;
$$;

comment on function public.reverse_fund_transfer(uuid, text) is
  'Admins only. Atomically reverses both legs of an approved, not-yet-reversed fund transfer as '
  'a new approved reversal transfer (accounts swapped, dated today Manila). D12 applies to the '
  'destination outflow. A reversal cannot be reversed.';

-- ---------------------------------------------------------------------------
-- fund_transfer_details view (admin-only)
-- ---------------------------------------------------------------------------
create view public.fund_transfer_details
with (security_invoker = true)
as
select
  f.id,
  f.transfer_code,
  f.transfer_date,
  f.from_account_id,
  fa.name as from_account_name,
  f.to_account_id,
  ta.name as to_account_name,
  f.amount_centavos,
  f.reference_no,
  f.description,
  f.status,
  f.recorded_by,
  rm.full_name as recorded_by_name,
  f.created_at,
  f.approved_by,
  am.full_name as approved_by_name,
  f.approved_at,
  f.rejected_at,
  f.rejection_reason,
  f.reverses_transfer_id,
  o.transfer_code as reverses_transfer_code,
  r.id as reversed_by_transfer_id,
  r.transfer_code as reversed_by_transfer_code,
  f.out_transaction_id,
  ot.txn_code as out_txn_code,
  f.in_transaction_id,
  it.txn_code as in_txn_code
from public.fund_transfers f
join public.financial_accounts fa on fa.id = f.from_account_id
join public.financial_accounts ta on ta.id = f.to_account_id
join public.financial_transactions ot on ot.id = f.out_transaction_id
join public.financial_transactions it on it.id = f.in_transaction_id
left join public.fund_transfers o on o.id = f.reverses_transfer_id
left join public.fund_transfers r on r.reverses_transfer_id = f.id
left join public.profiles rp on rp.id = f.recorded_by
left join public.members rm on rm.id = coalesce(rp.linked_member_id, rp.member_id)
left join public.profiles ap on ap.id = f.approved_by
left join public.members am on am.id = coalesce(ap.linked_member_id, ap.member_id)
where (select public.is_admin());

comment on view public.fund_transfer_details is
  'Admin-only list of fund transfers (and reversal transfers) with fund location names, ledger '
  'codes, status and recorded/approved by. security_invoker + is_admin(): members and anon see nothing.';

-- ---------------------------------------------------------------------------
-- Row level security & privileges
-- ---------------------------------------------------------------------------
alter table public.fund_transfers enable row level security;

create policy fund_transfers_admin_select on public.fund_transfers
  for select to authenticated
  using ((select public.is_admin()));

revoke all on table public.fund_transfers, public.fund_transfer_details
  from public, anon, authenticated, service_role;
revoke all on sequence public.fund_transfer_code_seq
  from public, anon, authenticated, service_role;
grant select on table public.fund_transfers to authenticated;
grant select on table public.fund_transfer_details to authenticated;

revoke execute on function public.record_fund_transfer(uuid, uuid, bigint, date, text, text, boolean)
  from public, anon, service_role;
revoke execute on function public.approve_fund_transfer(uuid) from public, anon, service_role;
revoke execute on function public.reject_fund_transfer(uuid, text) from public, anon, service_role;
revoke execute on function public.reverse_fund_transfer(uuid, text) from public, anon, service_role;
grant execute on function public.record_fund_transfer(uuid, uuid, bigint, date, text, text, boolean)
  to authenticated;
grant execute on function public.approve_fund_transfer(uuid) to authenticated;
grant execute on function public.reject_fund_transfer(uuid, text) to authenticated;
grant execute on function public.reverse_fund_transfer(uuid, text) to authenticated;

revoke execute on function public.fund_transfer_check(jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function public.fund_transfer_lock_accounts(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.fund_transfers_before_insert()
  from public, anon, authenticated, service_role;
revoke execute on function public.fund_transfers_before_update()
  from public, anon, authenticated, service_role;
revoke execute on function public.fund_transfers_check_pair()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_fund_transfer_guard()
  from public, anon, authenticated, service_role;
revoke execute on function public.financial_transactions_check_fund_transfer_link()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
select audit.attach('public.fund_transfers');
