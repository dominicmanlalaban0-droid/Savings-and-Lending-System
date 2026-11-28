-- S16 · Verification queue (spec §4 M1 "Pending Payment Confirmations", §4 M3; decisions D1,
-- D9, D12, D13).
--
--   * public.post_verified_contribution(...)   — INTERNAL (no API role may execute it). The one
--                                                posting path shared by record_contribution()
--                                                and verify_payment_submission(): validates,
--                                                posts the APPROVED ledger row (txn_type
--                                                'contribution', source_table
--                                                'public.contributions', source_id = the new
--                                                contribution) and inserts the VERIFIED
--                                                contribution linked to it. Body moved verbatim
--                                                from S14's record_contribution (same checks,
--                                                same error messages).
--   * public.record_contribution(...)          — replaced (same signature, grants and
--                                                behaviour): admin check, then the shared path.
--   * public.verify_payment_submission(...)    — admin-only. ONE transaction: lock the
--                                                submission FOR UPDATE, require pending, require
--                                                an ACTIVE member (D13), post the contribution +
--                                                ledger row through the shared path (amount and
--                                                member come from the submission, never from
--                                                parameters), then mark the submission verified,
--                                                linked, reviewed_by/reviewed_at stamped.
--   * public.reject_payment_submission(...)    — admin-only. Remarks required; status rejected;
--                                                no contribution, no ledger row.
--   * public.pending_payment_confirmations_count() — admin-only dashboard KPI (spec M1).
--
-- Decided exactly once:
--   * Both review functions take the submission row lock (SELECT … FOR UPDATE) BEFORE reading
--     its status. Under READ COMMITTED a concurrent second caller blocks on that lock; when the
--     first commits, PostgreSQL re-reads the locked row (EvalPlanQual) so the second caller sees
--     status verified/rejected and raises. If the first rolls back, the second sees pending
--     and proceeds — still exactly one decision. These functions must not raise the isolation
--     level (S14 note); under REPEATABLE READ/SERIALIZABLE the second caller gets a
--     serialization failure instead, which is also safe.
--   * Belt and braces, independent of the lock: S15's BEFORE UPDATE trigger refuses any change
--     to a non-pending submission (every role, incl. the owner), and contribution_id is UNIQUE.
--
-- Money rules (AGENTS.md): the contribution and its ledger row are created only by the shared
-- posting path; S14's orphan guard (contribution ledger rows need a linked contribution), link
-- check (amount/account/date/member/direction/source must match) and D12 overdraft guard (a
-- contribution is an inflow, so it never overdraws) all still apply. A rejected submission
-- has no financial effect. Pending submissions never touch balances.
--
-- No new tables: RLS and audit triggers already exist on contribution_payment_submissions (S15)
-- and contributions (S14); the review UPDATE and the contribution INSERT are audited there.

-- ---------------------------------------------------------------------------
-- Shared internal posting path (moved from S14 record_contribution)
-- ---------------------------------------------------------------------------
create function public.post_verified_contribution(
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
      || v_code || ' (' || v_member.member_code || ')'
      || coalesce(' · ' || p_description_note, ''),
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

comment on function public.post_verified_contribution(uuid, uuid, date, bigint,
  public.payment_method, uuid, text, text, public.contribution_kind, text) is
  'INTERNAL (not executable by API roles). Shared S14 posting path: validates and atomically '
  'inserts the approved contribution ledger row and the verified contribution linked to it. '
  'Callers (record_contribution, verify_payment_submission) enforce is_admin().';

-- ---------------------------------------------------------------------------
-- record_contribution: same signature/grants/behaviour, now via the shared path
-- ---------------------------------------------------------------------------
create or replace function public.record_contribution(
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
begin
  if not public.is_admin() then
    raise exception 'only administrators can record contributions' using errcode = '42501';
  end if;
  return public.post_verified_contribution(
    auth.uid(), p_member_id, p_txn_date, p_amount_centavos, p_payment_method, p_account_id,
    p_reference_no, p_remarks, p_kind, null
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Review helpers
-- ---------------------------------------------------------------------------
-- Trims every kind of whitespace (btrim only trims spaces); '' / whitespace-only → null.
create function public.payment_review_remarks(p_remarks text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
           when p_remarks is null or p_remarks !~ '[^[:space:]]' then null
           else regexp_replace(p_remarks, '^[[:space:]]+|[[:space:]]+$', '', 'g')
         end;
$$;

-- ---------------------------------------------------------------------------
-- verify_payment_submission (admins only)
-- ---------------------------------------------------------------------------
create function public.verify_payment_submission(
  p_submission_id uuid,
  p_account_id uuid,
  p_txn_date date default null,
  p_remarks text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_sub public.contribution_payment_submissions%rowtype;
  v_member public.members%rowtype;
  v_account uuid;
  v_remarks text := public.payment_review_remarks(p_remarks);
  v_contribution_id uuid;
begin
  if not public.is_admin() then
    raise exception 'only administrators can verify payment confirmations' using errcode = '42501';
  end if;
  if p_submission_id is null then
    raise exception 'payment confirmation is required' using errcode = '22004';
  end if;
  if v_remarks is not null and char_length(v_remarks) > 500 then
    raise exception 'remarks must be at most 500 characters' using errcode = '22023';
  end if;

  -- The row lock serialises concurrent reviews of the same submission (see header).
  select * into v_sub
    from public.contribution_payment_submissions s
   where s.id = p_submission_id
     for update;
  if not found then
    raise exception 'payment confirmation not found' using errcode = '22023';
  end if;
  if v_sub.status <> 'pending' then
    raise exception 'payment confirmation % is already %', v_sub.submission_code, v_sub.status
      using errcode = '55000';
  end if;

  -- D13: contributions need an active member. Lock the member row (the shared path re-checks
  -- under the same lock) so the status cannot change underneath us.
  select * into v_member
    from public.members m
   where m.id = v_sub.member_id
     for no key update;
  if v_member.status <> 'active' then
    raise exception 'member % is % and cannot receive contributions; reject this payment confirmation instead',
      v_member.member_code, v_member.status using errcode = '22023';
  end if;

  v_account := coalesce(p_account_id, v_sub.account_hint);
  if v_account is null then
    raise exception 'choose the fund location that received the payment' using errcode = '22004';
  end if;

  -- Amount, member, method and reference come from the submission, never from parameters.
  v_contribution_id := public.post_verified_contribution(
    v_uid,
    v_sub.member_id,
    coalesce(p_txn_date, v_sub.paid_on),
    v_sub.amount_centavos,
    v_sub.payment_method,
    v_account,
    v_sub.reference_no,
    v_remarks,
    'contribution',
    'payment confirmation ' || v_sub.submission_code
  );

  update public.contribution_payment_submissions
     set status = 'verified',
         reviewed_by = v_uid,
         reviewed_at = now(),
         review_remarks = v_remarks,
         contribution_id = v_contribution_id
   where id = v_sub.id;

  return v_contribution_id;
end;
$$;

comment on function public.verify_payment_submission(uuid, uuid, date, text) is
  'Admins only. Atomically turns a PENDING payment confirmation into a verified contribution '
  '(+ approved ledger receipt) of the submission''s member and amount, and marks it verified. '
  'Fund location defaults to the member''s hint, date to paid_on. Returns the contribution id.';

-- ---------------------------------------------------------------------------
-- reject_payment_submission (admins only)
-- ---------------------------------------------------------------------------
create function public.reject_payment_submission(
  p_submission_id uuid,
  p_remarks text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_sub public.contribution_payment_submissions%rowtype;
  v_remarks text := public.payment_review_remarks(p_remarks);
begin
  if not public.is_admin() then
    raise exception 'only administrators can reject payment confirmations' using errcode = '42501';
  end if;
  if p_submission_id is null then
    raise exception 'payment confirmation is required' using errcode = '22004';
  end if;
  if v_remarks is null then
    raise exception 'remarks are required to reject a payment confirmation' using errcode = '22004';
  end if;
  if char_length(v_remarks) > 500 then
    raise exception 'remarks must be at most 500 characters' using errcode = '22023';
  end if;

  select * into v_sub
    from public.contribution_payment_submissions s
   where s.id = p_submission_id
     for update;
  if not found then
    raise exception 'payment confirmation not found' using errcode = '22023';
  end if;
  if v_sub.status <> 'pending' then
    raise exception 'payment confirmation % is already %', v_sub.submission_code, v_sub.status
      using errcode = '55000';
  end if;

  update public.contribution_payment_submissions
     set status = 'rejected',
         reviewed_by = auth.uid(),
         reviewed_at = now(),
         review_remarks = v_remarks
   where id = v_sub.id;
end;
$$;

comment on function public.reject_payment_submission(uuid, text) is
  'Admins only. Rejects a PENDING payment confirmation with required remarks. No financial effect.';

-- ---------------------------------------------------------------------------
-- pending_payment_confirmations_count (admins only; dashboard KPI, spec M1)
-- ---------------------------------------------------------------------------
create function public.pending_payment_confirmations_count()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can view the verification queue' using errcode = '42501';
  end if;
  return (
    select count(*)::integer
      from public.contribution_payment_submissions s
     where s.status = 'pending'
  );
end;
$$;

comment on function public.pending_payment_confirmations_count() is
  'Admins only. Number of payment confirmations awaiting review (dashboard KPI, spec M1).';

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke execute on function public.post_verified_contribution(uuid, uuid, date, bigint,
  public.payment_method, uuid, text, text, public.contribution_kind, text)
  from public, anon, authenticated, service_role;
revoke execute on function public.payment_review_remarks(text)
  from public, anon, authenticated, service_role;

revoke execute on function public.verify_payment_submission(uuid, uuid, date, text)
  from public, anon, service_role;
grant execute on function public.verify_payment_submission(uuid, uuid, date, text)
  to authenticated;

revoke execute on function public.reject_payment_submission(uuid, text)
  from public, anon, service_role;
grant execute on function public.reject_payment_submission(uuid, text) to authenticated;

revoke execute on function public.pending_payment_confirmations_count()
  from public, anon, service_role;
grant execute on function public.pending_payment_confirmations_count() to authenticated;
