-- S18 · Contribution reversal / adjustment (spec §6 "corrections via reversal or adjustment";
-- decisions D1, D9, D12, D13).
--
--   * public.reverse_contribution(id, reason)  — admin-only. ONE transaction: lock the original
--                                                contribution FOR UPDATE; it must be verified,
--                                                not already reversed and not itself a reversal;
--                                                insert the linked reversing ledger row (S13
--                                                reversal semantics) and the linked reversing
--                                                contribution (verified). Returns the reversing
--                                                contribution id.
--   * public.adjust_contribution(id, amount, account, date, reason)
--                                              — admin-only. ONE transaction: reverse the
--                                                original exactly as above, then record the
--                                                replacement through the shared S16 posting path
--                                                (post_verified_contribution) with remarks that
--                                                reference the original. Returns the new id.
--
-- Modelling choice (documented once, used everywhere):
--   The reversing contribution has the SAME kind, member, amount, account and payment method as
--   the original, and `reverses_contribution_id` = the original. Its effect is NEGATED in every
--   total: signed amount = (+1 contribution / −1 withdrawal) × (−1 if it is a reversal). So a
--   reversed contribution and its reversal net to zero inside total_contributions (and likewise
--   inside total_withdrawals), never "contribution + withdrawal". The original row is never
--   updated (byte-identical); "reversed by" is derived through the unique
--   reverses_contribution_id link. The reversal is dated the day it is made (Asia/Manila), like
--   S13 reverse_transaction, so period summaries show it in the month it was booked.
--
--   The reversing LEDGER row is a normal S13 reversal (txn_type 'reversal', opposite direction,
--   same amount/account/category, approved, reverses_transaction_id = original ledger row) that
--   additionally carries source_table 'public.contributions' / source_id = the reversing
--   contribution, so S14's deferred link check proves the pair at commit.
--
-- Guards replaced here (S13/S14/S16 migrations are not edited):
--   * financial_transactions_contribution_guard (S14): a reversal of a contribution's ledger row
--     is accepted ONLY from reverse_contribution() — it must carry source public.contributions
--     and the transaction-local marker `app.reverse_contribution` that only that path sets (to
--     the original contribution id, cleared again before returning). reverse_transaction() on
--     such a row is still rejected (55000), for every role.
--   * contributions_before_insert (S14): reverses_contribution_id may be non-null only under the
--     same marker, only as a VERIFIED row, and only mirroring a verified, non-reversal original
--     (same member, kind, amount, account); otherwise 0A000 as before.
--   * contributions_check_ledger_link (S14): a reversing contribution must link exactly the S13
--     reversal of the original's ledger row (opposite direction, same amount/account/member,
--     same date as the reversing contribution, sourced from it).
--   * post_verified_contribution (S16): the D9 withdrawal check now uses the netted savings
--     helper (a reversed contribution no longer counts as savings).
--   * View member_contribution_totals: same columns; reversals are netted. contribution_details
--     needs no change (it already exposes reverses_contribution_id; "reversed by" is derived
--     from that unique link).
--
-- Money rules: D12 — the reversal of a contribution is an outflow from the fund location and is
-- refused by the S14 overdraft guard when the balance is insufficient (record a correcting
-- inflow first); the reversal of a withdrawal is an inflow and is always allowed. D9 — the
-- reversal of a contribution may not push the member's savings below zero (checked under the
-- member row lock); the reversal of a withdrawal restores savings. D13 — reversals are
-- corrections and are allowed for any member status; an adjustment's replacement follows D13
-- for its kind (a contribution replacement needs an active member).
-- Note: adjust reverses FIRST, so the original must be reversible on its own (D9/D12) before
-- the replacement is recorded.
--
-- No new tables (RLS and audit triggers already exist on contributions and the ledger; every
-- inserted row is audited there).

-- ---------------------------------------------------------------------------
-- Netted savings (D9) — internal helper
-- ---------------------------------------------------------------------------
create function public.member_savings_centavos(p_member_id uuid)
returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(
           c.amount_centavos::numeric
           * case c.kind when 'contribution' then 1 else -1 end
           * case when c.reverses_contribution_id is null then 1 else -1 end), 0)
    from public.contributions c
   where c.member_id = p_member_id
     and c.status = 'verified';
$$;

comment on function public.member_savings_centavos(uuid) is
  'INTERNAL. D9 savings of a member: verified contributions − verified withdrawals, with '
  'reversal rows negated (a reversed row and its reversal net to zero).';

-- ---------------------------------------------------------------------------
-- Shared posting path (S16): same signature and behaviour, netted D9 check
-- ---------------------------------------------------------------------------
create or replace function public.post_verified_contribution(
  p_actor uuid,
  p_member_id uuid,
  p_txn_date date,
  p_amount_centavos bigint,
  p_payment_method public.payment_method,
  p_account_id uuid,
  p_reference_no text,
  p_remarks text,
  p_kind public.contribution_kind,
  p_description_note text default null
)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_kind public.contribution_kind := coalesce(p_kind, 'contribution');
  v_member public.members%rowtype;
  v_savings numeric;
  v_id uuid := gen_random_uuid();
  v_code text;
  v_txn_id uuid;
begin
  if p_actor is null then
    raise exception 'an authenticated actor is required' using errcode = '42501';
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
    -- S18: netted (reversed rows and their reversals cancel out).
    v_savings := public.member_savings_centavos(p_member_id);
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
    left(case v_kind when 'contribution' then 'Contribution ' else 'Savings withdrawal ' end
      || v_code || ' (' || v_member.member_code || ')'
      || coalesce(' · ' || p_description_note, ''), 500),
    'none',
    p_actor,
    p_member_id,
    'approved',
    p_actor,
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
    p_account_id, nullif(btrim(p_reference_no), ''), 'verified', p_actor, now(),
    nullif(btrim(p_remarks), ''), v_txn_id, p_actor
  );

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Ledger guard (replaces S14's): contribution ledger rows reversed only via reverse_contribution
-- ---------------------------------------------------------------------------
create or replace function public.financial_transactions_contribution_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_orig_source_table text;
  v_orig_source_id uuid;
begin
  if new.reverses_transaction_id is not null then
    select t.source_table, t.source_id into v_orig_source_table, v_orig_source_id
      from public.financial_transactions t
     where t.id = new.reverses_transaction_id;
    if v_orig_source_table is not distinct from 'public.contributions' then
      -- Only reverse_contribution() sets the marker (to the original contribution id) and
      -- links the reversal to the reversing contribution it inserts in the same transaction.
      if new.txn_type <> 'reversal'
         or new.source_table is distinct from 'public.contributions'
         or new.source_id is null
         or coalesce(current_setting('app.reverse_contribution', true), '')
              <> v_orig_source_id::text then
        raise exception 'this ledger transaction belongs to a contribution; reverse the contribution instead'
          using errcode = '55000';
      end if;
      return new;
    end if;
  end if;

  if (new.txn_type = 'contribution')
     <> (new.source_table is not distinct from 'public.contributions') then
    raise exception 'ledger rows of type contribution are posted only by record_contribution() '
      '(and only they may have source public.contributions)' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Contribution ↔ ledger link check (replaces S14's): handles reversing contributions
-- ---------------------------------------------------------------------------
create or replace function public.contributions_check_ledger_link(p_row public.contributions)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_txn public.financial_transactions%rowtype;
  v_direction public.txn_direction := 'in';
  v_type public.txn_type := 'contribution';
  v_reverses uuid := null;
begin
  if p_row.kind = 'withdrawal' then
    v_direction := 'out';
  end if;
  if p_row.reverses_contribution_id is not null then
    -- The reversing contribution is backed by the S13 reversal of the original's ledger row.
    v_type := 'reversal';
    v_direction := case v_direction when 'in' then 'out'::public.txn_direction
                                    else 'in'::public.txn_direction end;
    select c.ledger_transaction_id into v_reverses
      from public.contributions c
     where c.id = p_row.reverses_contribution_id;
    if v_reverses is null then
      raise exception 'the reversed contribution has no ledger transaction' using errcode = '23514';
    end if;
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
     or v_txn.txn_type <> v_type
     or v_txn.reverses_transaction_id is distinct from v_reverses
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

-- ---------------------------------------------------------------------------
-- Contribution insert guard (replaces S14's): reversals only via reverse_contribution()
-- ---------------------------------------------------------------------------
create or replace function public.contributions_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_orig public.contributions%rowtype;
begin
  if new.reverses_contribution_id is not null then
    if new.status <> 'verified'
       or coalesce(current_setting('app.reverse_contribution', true), '')
            <> new.reverses_contribution_id::text then
      raise exception 'contribution reversals are created only by reverse_contribution()'
        using errcode = '0A000';
    end if;
    select * into v_orig
      from public.contributions c
     where c.id = new.reverses_contribution_id;
    if not found then
      raise exception 'reversed contribution not found' using errcode = '23503';
    end if;
    if v_orig.status <> 'verified' then
      raise exception 'only a verified contribution can be reversed (status %)', v_orig.status
        using errcode = '23514';
    end if;
    if v_orig.reverses_contribution_id is not null then
      raise exception 'a contribution reversal cannot itself be reversed' using errcode = '23514';
    end if;
    if new.member_id <> v_orig.member_id
       or new.kind <> v_orig.kind
       or new.amount_centavos <> v_orig.amount_centavos
       or new.account_id <> v_orig.account_id then
      raise exception 'a contribution reversal must have the same member, kind, amount and fund '
        'location as the original' using errcode = '23514';
    end if;
  end if;
  if new.status = 'verified' then
    perform public.contributions_check_ledger_link(new);
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- View member_contribution_totals (security_invoker; same columns). contribution_details is
-- unchanged: it already exposes reverses_contribution_id, from which clients derive
-- "is reversal" and "reversed by" (the link is unique), so its S14 shape stays as tested.
-- ---------------------------------------------------------------------------
-- D9, netted (S18): a reversal row counts with the opposite sign of its kind, so a reversed
-- original and its reversal net to zero within the same column. Exact numeric sums.
create or replace view public.member_contribution_totals
with (security_invoker = true)
as
select
  m.id as member_id,
  m.member_code,
  m.full_name as member_name,
  coalesce(sum(c.amount_centavos::numeric
               * case when c.reverses_contribution_id is null then 1 else -1 end) filter (
    where c.status = 'verified' and c.kind = 'contribution'), 0)
    as total_contributions_centavos,
  coalesce(sum(c.amount_centavos::numeric
               * case when c.reverses_contribution_id is null then 1 else -1 end) filter (
    where c.status = 'verified' and c.kind = 'withdrawal'), 0)
    as total_withdrawals_centavos,
  coalesce(sum(c.amount_centavos::numeric
               * case when c.reverses_contribution_id is null then 1 else -1 end) filter (
    where c.status = 'verified' and c.kind = 'contribution'), 0)
  - coalesce(sum(c.amount_centavos::numeric
               * case when c.reverses_contribution_id is null then 1 else -1 end) filter (
    where c.status = 'verified' and c.kind = 'withdrawal'), 0)
    as total_savings_centavos,
  count(c.id) filter (where c.status = 'verified')::integer as verified_count,
  count(c.id) filter (where c.status = 'pending')::integer as pending_count
from public.members m
left join public.contributions c on c.member_id = m.id
group by m.id, m.member_code, m.full_name;

comment on view public.member_contribution_totals is
  'Per member (D9): total_contributions = Σ verified contributions, total_withdrawals = Σ verified '
  'withdrawals, total_savings = difference; reversal rows (S18) count negatively so a reversed '
  'row and its reversal net to zero. Exact numeric centavos. Pending/rejected count zero.';

-- ---------------------------------------------------------------------------
-- Internal reversal path (shared by reverse_contribution and adjust_contribution)
-- ---------------------------------------------------------------------------
create function public.reverse_contribution_internal(
  p_actor uuid,
  p_contribution_id uuid,
  p_reason text
)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_reason text := public.payment_review_remarks(p_reason);
  v_orig public.contributions%rowtype;
  v_member public.members%rowtype;
  v_orig_txn public.financial_transactions%rowtype;
  v_savings numeric;
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_id uuid := gen_random_uuid();
  v_code text;
  v_txn_id uuid;
begin
  if p_actor is null then
    raise exception 'an authenticated actor is required' using errcode = '42501';
  end if;
  if p_contribution_id is null then
    raise exception 'contribution is required' using errcode = '22004';
  end if;
  if v_reason is null then
    raise exception 'a reason is required to reverse a contribution' using errcode = '22004';
  end if;
  if char_length(v_reason) > 400 then
    raise exception 'the reason must be at most 400 characters' using errcode = '22023';
  end if;

  -- Lock the original: a concurrent second reversal waits here, then (new statement snapshot)
  -- sees the first one's reversal row and fails. The unique reverses_contribution_id and the
  -- unique ledger reverses_transaction_id are the backstop.
  select * into v_orig
    from public.contributions c
   where c.id = p_contribution_id
     for update;
  if not found then
    raise exception 'contribution not found' using errcode = '22023';
  end if;
  if v_orig.reverses_contribution_id is not null then
    raise exception 'contribution % is itself a reversal and cannot be reversed',
      v_orig.contribution_code using errcode = '55000';
  end if;
  if v_orig.status <> 'verified' then
    raise exception 'only a verified contribution can be reversed (% is %)',
      v_orig.contribution_code, v_orig.status using errcode = '55000';
  end if;
  if exists (
    select 1 from public.contributions r where r.reverses_contribution_id = v_orig.id
  ) then
    raise exception 'contribution % has already been reversed', v_orig.contribution_code
      using errcode = '55000';
  end if;

  -- D9: serialise with every other savings change of this member (same lock as the posting
  -- path), then make sure reversing a contribution leaves savings >= 0.
  select * into v_member
    from public.members m
   where m.id = v_orig.member_id
     for no key update;
  if v_orig.kind = 'contribution' then
    v_savings := public.member_savings_centavos(v_orig.member_id);
    if v_savings < v_orig.amount_centavos::numeric then
      raise exception 'reversing contribution % (% centavos) would make the member''s savings negative (savings balance % centavos); reverse the later withdrawal first',
        v_orig.contribution_code, v_orig.amount_centavos, v_savings using errcode = '22023';
    end if;
  end if;

  select * into v_orig_txn
    from public.financial_transactions t
   where t.id = v_orig.ledger_transaction_id;

  v_code := 'CT-' || lpad(nextval('public.contribution_code_seq')::text, 6, '0');

  -- The marker lets the S14/S18 guards accept exactly this reversal; cleared before returning.
  perform set_config('app.reverse_contribution', v_orig.id::text, true);

  -- 1) The S13 reversal of the original ledger row (opposite direction, same amount/account/
  --    category, approved). D12: the overdraft guard refuses it when it is an outflow larger
  --    than the fund location's balance.
  insert into public.financial_transactions (
    txn_date, txn_type, direction, amount_centavos, account_id, reference_no, description,
    category, recorded_by, member_id, approval_status, approved_by, approved_at,
    reverses_transaction_id, source_table, source_id
  ) values (
    v_today,
    'reversal',
    case v_orig_txn.direction when 'in' then 'out'::public.txn_direction
                              else 'in'::public.txn_direction end,
    v_orig_txn.amount_centavos,
    v_orig_txn.account_id,
    v_orig_txn.txn_code,
    left('Reversal of ' || v_orig_txn.txn_code || ' (contribution ' || v_orig.contribution_code
      || ', reversed by ' || v_code || ', ' || v_member.member_code || '): ' || v_reason, 500),
    v_orig_txn.category,
    p_actor,
    v_orig.member_id,
    'approved',
    p_actor,
    now(),
    v_orig_txn.id,
    'public.contributions',
    v_id
  )
  returning id into v_txn_id;

  -- 2) The reversing contribution (verified, same kind; negated in every total).
  insert into public.contributions (
    id, contribution_code, member_id, txn_date, amount_centavos, kind, payment_method,
    account_id, reference_no, status, verified_by, verified_at, remarks, ledger_transaction_id,
    reverses_contribution_id, recorded_by
  ) values (
    v_id, v_code, v_orig.member_id, v_today, v_orig.amount_centavos, v_orig.kind,
    v_orig.payment_method, v_orig.account_id, v_orig.contribution_code, 'verified', p_actor,
    now(), left('Reversal of ' || v_orig.contribution_code || ': ' || v_reason, 500),
    v_txn_id, v_orig.id, p_actor
  );

  perform set_config('app.reverse_contribution', '', true);
  return v_id;
end;
$$;

comment on function public.reverse_contribution_internal(uuid, uuid, text) is
  'INTERNAL (not executable by API roles). Atomically reverses a verified contribution: linked '
  'S13 ledger reversal + linked reversing contribution. Callers enforce is_admin().';

-- ---------------------------------------------------------------------------
-- reverse_contribution (admins only)
-- ---------------------------------------------------------------------------
create function public.reverse_contribution(p_contribution_id uuid, p_reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can reverse contributions' using errcode = '42501';
  end if;
  return public.reverse_contribution_internal(auth.uid(), p_contribution_id, p_reason);
end;
$$;

comment on function public.reverse_contribution(uuid, text) is
  'Admins only. Reverses a verified contribution or savings withdrawal (reason required): '
  'inserts a linked reversing contribution and a linked S13 ledger reversal in one transaction. '
  'D12: reversing a contribution fails if the fund location balance is insufficient (record a '
  'correcting inflow first). D9: reversing a contribution may not make savings negative. '
  'Returns the reversing contribution id.';

-- ---------------------------------------------------------------------------
-- adjust_contribution (admins only)
-- ---------------------------------------------------------------------------
create function public.adjust_contribution(
  p_contribution_id uuid,
  p_new_amount_centavos bigint,
  p_new_account_id uuid,
  p_new_txn_date date,
  p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := public.payment_review_remarks(p_reason);
  v_orig public.contributions%rowtype;
  v_reversal_id uuid;
  v_reversal_code text;
begin
  if not public.is_admin() then
    raise exception 'only administrators can adjust contributions' using errcode = '42501';
  end if;
  if p_new_amount_centavos is null or p_new_account_id is null or p_new_txn_date is null then
    raise exception 'new amount, fund location and date are required' using errcode = '22004';
  end if;

  -- 1) Reverse the original (locks it; all reversal checks apply).
  v_reversal_id := public.reverse_contribution_internal(v_uid, p_contribution_id, p_reason);

  select * into v_orig from public.contributions c where c.id = p_contribution_id;
  select c.contribution_code into v_reversal_code
    from public.contributions c where c.id = v_reversal_id;

  -- 2) The replacement through the shared posting path (D9/D12/D13 for its kind apply).
  return public.post_verified_contribution(
    v_uid,
    v_orig.member_id,
    p_new_txn_date,
    p_new_amount_centavos,
    v_orig.payment_method,
    p_new_account_id,
    v_orig.reference_no,
    left('Adjustment of ' || v_orig.contribution_code || ' (reversed by ' || v_reversal_code
      || '): ' || v_reason, 500),
    v_orig.kind,
    'adjustment of ' || v_orig.contribution_code
  );
end;
$$;

comment on function public.adjust_contribution(uuid, bigint, uuid, date, text) is
  'Admins only. In one transaction reverses a verified contribution/withdrawal and records the '
  'corrected replacement (same member, kind and payment method; new amount, fund location and '
  'date) whose remarks reference the original. Returns the replacement contribution id.';

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke execute on function public.member_savings_centavos(uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.reverse_contribution_internal(uuid, uuid, text)
  from public, anon, authenticated, service_role;

revoke execute on function public.reverse_contribution(uuid, text)
  from public, anon, service_role;
grant execute on function public.reverse_contribution(uuid, text) to authenticated;

revoke execute on function public.adjust_contribution(uuid, bigint, uuid, date, text)
  from public, anon, service_role;
grant execute on function public.adjust_contribution(uuid, bigint, uuid, date, text)
  to authenticated;
