-- S33 · Profit-share posting & profit-share views (spec §4 M7, §5 "View annual profit share";
-- decisions D9, D13, D18, D20, D23, D24). Earlier migrations are not edited; functions and views
-- are overridden with create or replace, constraints are dropped and re-added.
--
--   * D24: approval and posting are separate. approve_profit_share_run (S32) only marks the run
--     "Approved – Ready to Post". Posting happens ONLY through
--     public.post_profit_share_distribution(p_run_id, p_confirm_code): an explicit admin action
--     whose confirmation is the period code typed by the admin (p_confirm_code = period_code).
--     There is no trigger, job or schedule that posts (never automatic).
--       - requires an approved run of an approved period, the right confirmation code, books
--         unchanged since the calculation (profit_share_run_is_current, under share locks on
--         contributions / members, as at approval) and Σ final shares = distributable;
--       - in ONE transaction: run → posted (posted_by / posted_at / posting_self_approved), one
--         Profit-Sharing Credit per line with a final share > 0, period → posted; a deferred
--         constraint trigger re-verifies at commit that the credits match the lines exactly;
--       - idempotent: a second call on a posted run returns the existing result
--         (already_posted = true) and writes nothing; the partial unique index
--         (run_id, member_id) of original credits makes duplicates impossible; any error rolls
--         the whole posting back (single statement / transaction).
--       - D18: posting_self_approved (run) / self_posted (credit) are set — and re-derived by the
--         guards, so they cannot be forged — when the posting admin's linked member receives a
--         credit.
--   * public.profit_share_credits — the D23 Profit-Sharing Credit: its own record (never a
--     contribution kind, never a loan transaction), linked to the run (batch), the period
--     (financial year) and the member; credit_code PSC-000001…; posted_on (Asia/Manila date of
--     posting) / posted_by / posted_at. Immutable for every role including the table owner (no
--     UPDATE / DELETE / TRUNCATE); rows are inserted only by the posting / reversal functions
--     (BEFORE INSERT guard with transaction-local markers). RLS: admins read all, a member reads
--     only their own credits; no API writes. Audited.
--       - One original credit per (run, member): a partial unique index on (run_id, member_id)
--         WHERE reverses_credit_id IS NULL — the reversal row of a credit carries the same run /
--         member, so the uniqueness is on originals; reverses_credit_id is itself unique (a
--         credit is reversed at most once) and a reversal cannot be reversed.
--   * Ledger treatment (documented decision): posting writes NO financial_transactions row. The
--     distributed profit is already in the fund locations — it was booked when the interest /
--     income was received (S13/S23/S27 ledger rows) — so crediting it to members moves no cash
--     and must not change any fund balance (a ledger row would double count it or need a fake
--     counter-account). The credit changes only the members' claim on the funds (their savings).
--     When a member later takes the money out, that is a normal savings withdrawal
--     (record_contribution kind 'withdrawal'): a real cash outflow posted to the ledger and
--     guarded by D12 (fund balance) and D9 (savings balance, which now includes credits).
--   * Savings (D9 + D23): current savings = verified contributions − verified withdrawals
--     (reversals netted, S18) + Profit-Sharing Credits (net of credit reversals).
--       - public.member_savings_centavos() is replaced accordingly, so every savings check (the
--         D9 withdrawal limit in post_verified_contribution, the S18 reversal check) may draw on
--         credits.
--       - public.member_contribution_totals keeps its columns (total_savings now includes the
--         credits) and adds total_profit_share_credits_centavos (last column). There is no
--         separate adjustments total: S18 adjustments are a reversal + a replacement row and are
--         netted inside contributions / withdrawals.
--       - admin_dashboard_metrics (S30): Total Savings includes the credits (same signature).
--       - Eligible contribution bases (S32 profit_eligible_units) read only
--         contributions of kind contribution / withdrawal: credits are never part of a future
--         eligible base (no change needed; proven in pgTAP).
--   * public.reverse_profit_share_credit(p_credit_id, p_reason) — admin-only correction (D23/D24):
--     a linked reversal row (same run / period / member / amount, reason required), counted
--     negatively; D9: refused when it would push the member's savings below zero (checked under
--     the member row lock). The original credit and the posted run never change.
--   * public.profit_share_posting_summary(p_run_id) — admin, read-only: the D24 confirmation
--     summary (financial year / period, net profit, reserve, distributable, eligible members,
--     members to credit, total distribution, total to credit, already_posted, books_current,
--     the posting admin's own credit for the D18 warning).
--   * public.my_profit_share_credits() — member, read-only (SECURITY DEFINER, filtered by
--     current_member_id()): the caller's own credits / reversals with the period and the D20
--     breakdown of their line (eligible amount, total eligible, weight, net profit, reserve,
--     distributable, calculated share, rounding adjustment, final share).
--   * D25 savings components: public.withdrawal_allocations records, for every withdrawal, the
--     part taken from profit-sharing credits (first), other non-eligible components (none yet)
--     and eligible contributions, plus each component balance and total savings after it.
--     profit_eligible_units (S32) subtracts only the eligible part; credit reversals need a
--     sufficient credit balance; contribution reversals a sufficient eligible balance. Existing
--     withdrawals are backfilled as 100 % eligible. Details in the D25 section below.
--   * public.supersede_approved_profit_share_run(p_run_id, p_reason) — admin-only "Withdraw
--     approval & recalculate" for an approved, never-posted run (e.g. books changed after the
--     approval, so posting is refused): run → superseded (kept with its lines, approval details,
--     superseded_by / supersede_reason / D18 supersede_self_approved), period → reserve_approved,
--     then calculate_profit_shares / approve_profit_share_run again. Posted runs can never be
--     superseded.
--   * Runs gain status 'posted'; the run / period workflow triggers admit exactly
--     approved → posted inside post_profit_share_distribution. Posted runs and periods are
--     immutable (corrections only via credit reversals).

-- ---------------------------------------------------------------------------
-- Runs: posting columns, status 'posted'
-- ---------------------------------------------------------------------------
alter table public.profit_share_runs
  add column posted_by uuid null references public.profiles (id) on delete restrict,
  add column posted_at timestamptz null,
  add column posting_self_approved boolean not null default false,
  -- Withdrawn approval (supersede_approved_profit_share_run): who, why, D18 flag.
  add column superseded_by uuid null references public.profiles (id) on delete restrict,
  add column supersede_reason text null
    constraint profit_share_runs_supersede_reason_valid
      check (supersede_reason is null
             or (supersede_reason ~ '[^[:space:]]' and char_length(supersede_reason) <= 500)),
  add column supersede_self_approved boolean not null default false;

create index profit_share_runs_posted_by_idx on public.profit_share_runs (posted_by);
create index profit_share_runs_superseded_by_idx on public.profit_share_runs (superseded_by);

alter table public.profit_share_runs drop constraint profit_share_runs_status;
alter table public.profit_share_runs add constraint profit_share_runs_status
  check (status in ('preliminary', 'approved', 'posted', 'superseded'));

alter table public.profit_share_runs drop constraint profit_share_runs_decision;
alter table public.profit_share_runs add constraint profit_share_runs_decision check (
  case status
    when 'preliminary' then
      approved_by is null and approved_at is null and not self_approved
      and superseded_at is null
      and posted_by is null and posted_at is null and not posting_self_approved
      and superseded_by is null and supersede_reason is null and not supersede_self_approved
    when 'approved' then
      approved_by is not null and approved_at is not null and superseded_at is null
      and posted_by is null and posted_at is null and not posting_self_approved
      and superseded_by is null and supersede_reason is null and not supersede_self_approved
    when 'posted' then
      approved_by is not null and approved_at is not null and superseded_at is null
      and posted_by is not null and posted_at is not null and posted_at >= approved_at
      and superseded_by is null and supersede_reason is null and not supersede_self_approved
    else
      superseded_at is not null
      and posted_by is null and posted_at is null and not posting_self_approved
      and (
        -- a preliminary run superseded by a recalculation (S32)
        (approved_by is null and approved_at is null and not self_approved
         and superseded_by is null and supersede_reason is null and not supersede_self_approved)
        -- an approved, never-posted run whose approval was withdrawn with a reason (S33)
        or (approved_by is not null and approved_at is not null
            and superseded_by is not null and supersede_reason is not null
            and superseded_at >= approved_at))
  end
);

comment on table public.profit_share_runs is
  'Profit-sharing calculations (spec M7, D20, D24). preliminary → approved → posted, '
  'preliminary → superseded (recalculation) or approved → superseded (withdrawn approval with a '
  'reason, never once posted); posted and superseded runs are immutable for every role; never '
  'deleted.';

-- Run guard (replaces S32's): the S32 transitions plus approved → posted.
create or replace function public.profit_share_runs_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_old jsonb := to_jsonb(old);
  v_new jsonb := to_jsonb(new);
begin
  if old.status = 'preliminary' and new.status = 'superseded'
     and coalesce(current_setting('app.profit_share_build', true), '') = old.period_id::text
     and new.superseded_at = now()
     and (v_new - array['status', 'superseded_at']) = (v_old - array['status', 'superseded_at'])
  then
    return new;
  end if;
  if old.status = 'preliminary' and new.status = 'approved'
     and coalesce(current_setting('app.profit_share_approve', true), '') = old.id::text
     and new.approved_at = now()
     and new.approved_by is not null
     and new.self_approved = public.profit_share_self_approved(old.id, new.approved_by)
     and (v_new - array['status', 'approved_by', 'approved_at', 'self_approved'])
         = (v_old - array['status', 'approved_by', 'approved_at', 'self_approved'])
  then
    return new;
  end if;
  -- S33 (D24): approved → posted, only inside post_profit_share_distribution.
  if old.status = 'approved' and new.status = 'posted'
     and coalesce(current_setting('app.profit_share_post', true), '') = old.id::text
     and new.posted_at = now()
     and new.posted_by is not null
     and new.posting_self_approved = public.profit_share_self_approved(old.id, new.posted_by)
     and (v_new - array['status', 'posted_by', 'posted_at', 'posting_self_approved'])
         = (v_old - array['status', 'posted_by', 'posted_at', 'posting_self_approved'])
  then
    return new;
  end if;
  -- S33: approved (never posted) → superseded, only inside supersede_approved_profit_share_run.
  if old.status = 'approved' and new.status = 'superseded'
     and coalesce(current_setting('app.profit_share_supersede', true), '') = old.id::text
     and new.superseded_at = now()
     and new.superseded_by is not null
     and new.supersede_reason is not null
     and new.supersede_self_approved
         = public.profit_share_self_approved(old.id, new.superseded_by)
     and (v_new - array['status', 'superseded_at', 'superseded_by', 'supersede_reason',
                        'supersede_self_approved'])
         = (v_old - array['status', 'superseded_at', 'superseded_by', 'supersede_reason',
                          'supersede_self_approved'])
  then
    return new;
  end if;
  raise exception 'profit-share run % of this period is % and cannot be changed', old.run_no,
    old.status using errcode = '42501';
end;
$$;

-- S31 hook: a posted run is a share too.
create or replace function public.profit_period_has_shares(p_period_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.profit_share_runs r
     where r.period_id = p_period_id and r.status in ('preliminary', 'approved', 'posted'));
$$;

-- ---------------------------------------------------------------------------
-- profit_share_credits
-- ---------------------------------------------------------------------------
create sequence public.profit_share_credit_code_seq as bigint start with 1 minvalue 1 no cycle;

create table public.profit_share_credits (
  id uuid primary key default gen_random_uuid(),
  credit_code text not null unique
    constraint profit_share_credits_code_format check (credit_code ~ '^PSC-[0-9]{6,}$'),
  run_id uuid not null references public.profit_share_runs (id) on delete restrict,
  period_id uuid not null references public.profit_sharing_periods (id) on delete restrict,
  member_id uuid not null references public.members (id) on delete restrict,
  amount_centavos bigint not null
    constraint profit_share_credits_amount_positive check (amount_centavos > 0),
  posted_on date not null,
  posted_by uuid not null references public.profiles (id) on delete restrict,
  posted_at timestamptz not null default now(),
  -- D18: the posting / reversing admin's own (linked) member record is the one credited.
  self_posted boolean not null default false,
  reverses_credit_id uuid null unique
    references public.profit_share_credits (id) on delete restrict,
  reason text null,

  constraint profit_share_credits_reason check (
    (reverses_credit_id is null) = (reason is null)
    and (reason is null or (reason ~ '[^[:space:]]' and char_length(reason) <= 500))
  ),
  constraint profit_share_credits_not_self_reversal check (reverses_credit_id <> id)
);

-- One original credit per member per batch (D23 idempotency).
create unique index profit_share_credits_one_per_member
  on public.profit_share_credits (run_id, member_id) where reverses_credit_id is null;
create index profit_share_credits_member_idx on public.profit_share_credits (member_id);
create index profit_share_credits_period_idx on public.profit_share_credits (period_id);
create index profit_share_credits_posted_by_idx on public.profit_share_credits (posted_by);

comment on table public.profit_share_credits is
  'D23 Profit-Sharing Credits posted to members'' savings by post_profit_share_distribution '
  '(D24); reversals (reverses_credit_id + reason) by reverse_profit_share_credit. Not a '
  'contribution, not a loan transaction, no ledger row (the profit is already in the funds). '
  'Immutable, never deleted; members read their own rows only.';

-- Signed amount of a credit row: an original counts +, its reversal −.
create function public.profit_share_credit_signed(p_amount bigint, p_reverses uuid)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select p_amount::numeric * case when p_reverses is null then 1 else -1 end;
$$;

-- Net Profit-Sharing Credits of a member (internal).
create function public.member_profit_share_credits_centavos(p_member_id uuid)
returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(public.profit_share_credit_signed(k.amount_centavos, k.reverses_credit_id)), 0)
    from public.profit_share_credits k
   where k.member_id = p_member_id;
$$;

comment on function public.member_profit_share_credits_centavos(uuid) is
  'INTERNAL. D23: Σ Profit-Sharing Credits of a member, reversals negated.';

-- ---------------------------------------------------------------------------
-- Guards (BEFORE triggers fire for every role, including the table owner)
-- ---------------------------------------------------------------------------
create function public.profit_share_credits_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_r public.profit_share_runs%rowtype;
  v_o public.profit_share_credits%rowtype;
begin
  if new.reverses_credit_id is null then
    select * into v_r from public.profit_share_runs where id = new.run_id;
    if coalesce(current_setting('app.profit_share_post', true), '') <> new.run_id::text
       or not found
       or v_r.status <> 'posted'
       or v_r.posted_at <> now()
       or new.posted_at <> now()
       or new.posted_by is distinct from v_r.posted_by
       or new.period_id <> v_r.period_id
       or new.posted_on <> (v_r.posted_at at time zone 'Asia/Manila')::date
       or new.reason is not null
       or new.self_posted <> public.profile_is_borrower(v_r.posted_by, new.member_id)
       or not exists (
         select 1 from public.profit_share_lines l
          where l.run_id = new.run_id
            and l.member_id = new.member_id
            and l.eligibility_status = 'eligible'
            and l.final_share_centavos > 0
            and l.final_share_centavos = new.amount_centavos)
    then
      raise exception 'Profit-Sharing Credits are created only by post_profit_share_distribution() '
        'for an eligible line of the run being posted' using errcode = '42501';
    end if;
    return new;
  end if;

  select * into v_o from public.profit_share_credits where id = new.reverses_credit_id;
  if coalesce(current_setting('app.profit_share_reverse', true), '')
       <> new.reverses_credit_id::text
     or not found
     or v_o.reverses_credit_id is not null
     or new.run_id <> v_o.run_id
     or new.period_id <> v_o.period_id
     or new.member_id <> v_o.member_id
     or new.amount_centavos <> v_o.amount_centavos
     or new.posted_at <> now()
     or new.posted_on <> (now() at time zone 'Asia/Manila')::date
     or new.self_posted <> public.profile_is_borrower(new.posted_by, new.member_id)
  then
    raise exception 'Profit-Sharing Credit reversals are created only by '
      'reverse_profit_share_credit() and mirror the original credit' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger profit_share_credits_before_insert
  before insert on public.profit_share_credits
  for each row execute function public.profit_share_credits_before_insert();

create function public.profit_share_credits_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Profit-Sharing Credits are immutable: % is not allowed (correct with '
    'reverse_profit_share_credit)', tg_op using errcode = '42501';
end;
$$;

create trigger profit_share_credits_no_update
  before update on public.profit_share_credits
  for each row execute function public.profit_share_credits_immutable();
create trigger profit_share_credits_no_delete
  before delete on public.profit_share_credits
  for each row execute function public.profit_share_credits_immutable();
create trigger profit_share_credits_no_truncate
  before truncate on public.profit_share_credits
  for each statement execute function public.profit_share_credits_immutable();

-- At commit: a run that became posted has exactly one credit per line with a final share > 0,
-- each equal to that share, and Σ credits = distributable.
create function public.profit_share_runs_verify_posting()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_r public.profit_share_runs%rowtype;
  v_ok boolean;
begin
  select * into v_r from public.profit_share_runs where id = new.id;
  if v_r.status <> 'posted' then
    return null;
  end if;
  with l as (
    select l.member_id, l.final_share_centavos
      from public.profit_share_lines l
     where l.run_id = v_r.id and l.final_share_centavos > 0
  ), k as (
    select k.member_id, k.amount_centavos
      from public.profit_share_credits k
     where k.run_id = v_r.id and k.reverses_credit_id is null
  )
  select not exists (
           select 1 from l full join k on k.member_id = l.member_id
            where l.member_id is null or k.member_id is null
               or l.final_share_centavos <> k.amount_centavos)
     and (select coalesce(sum(k.amount_centavos), 0) from k) = v_r.distributable_centavos
    into v_ok;
  if not coalesce(v_ok, false) then
    raise exception 'posted profit-share run % does not reconcile with its credits', v_r.run_no
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create constraint trigger profit_share_runs_verify_posting
  after update on public.profit_share_runs
  deferrable initially deferred
  for each row
  when (old.status = 'approved' and new.status = 'posted')
  execute function public.profit_share_runs_verify_posting();

revoke execute on function public.profit_share_credit_signed(bigint, uuid),
  public.member_profit_share_credits_centavos(uuid),
  public.profit_share_credits_before_insert(),
  public.profit_share_credits_immutable(),
  public.profit_share_runs_verify_posting()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Period workflow trigger (replaces S32's; same rules plus approved → posted)
-- ---------------------------------------------------------------------------
create or replace function public.profit_sharing_periods_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_identity constant text[] := array['id', 'period_code', 'created_by', 'created_at'];
  v_config constant text[] := array['name', 'period_start', 'period_end', 'cutoff_date',
    'calculation_date', 'basis', 'eligibility_rules'];
  v_stage1 constant text[] := array['computed_net_profit_centavos',
    'override_net_profit_centavos', 'override_reason', 'approved_net_profit_centavos',
    'profit_approved_by', 'profit_approved_at'];
  v_stage2 constant text[] := array['reserve_mode', 'reserve_value', 'approved_reserve_centavos',
    'distributable_profit_centavos', 'reserve_approved_by', 'reserve_approved_at'];
  v_old jsonb := to_jsonb(old);
  v_new jsonb := to_jsonb(new);
  v_marker text := nullif(current_setting('app.profit_adjustment', true), '');
  k text;
begin
  foreach k in array v_identity loop
    if v_old -> k is distinct from v_new -> k then
      raise exception 'profit period % : % cannot be changed', old.period_code, k
        using errcode = '42501';
    end if;
  end loop;

  -- An approved adjustment of this period, approved in this very transaction, whose original
  -- values are the current row and whose restated values are the new row (config unchanged).
  if v_marker is not null and exists (
    select 1 from public.profit_period_adjustments a
     where a.id::text = v_marker
       and a.period_id = old.id
       and a.status = 'approved'
       and a.approved_at = now()
       and a.original_values = public.profit_period_snapshot(to_jsonb(old))
       and a.restated_values = public.profit_period_snapshot(to_jsonb(new))
  ) then
    foreach k in array v_config loop
      if v_old -> k is distinct from v_new -> k then
        raise exception 'an adjustment does not change the period configuration'
          using errcode = '42501';
      end if;
    end loop;
    return new;
  end if;

  if old.status = 'draft' and new.status in ('draft', 'profit_approved') then
    if new.status = 'profit_approved' then
      foreach k in array v_config loop
        if v_old -> k is distinct from v_new -> k then
          raise exception 'the configuration cannot change while approving the net profit'
            using errcode = '42501';
        end if;
      end loop;
    end if;
    return new; -- stage consistency is enforced by the CHECK constraints
  end if;

  if old.status = 'profit_approved' and new.status = 'reserve_approved' then
    foreach k in array v_config || v_stage1 loop
      if v_old -> k is distinct from v_new -> k then
        raise exception 'profit period % : % is approved and cannot be changed (use an '
          'adjustment)', old.period_code, k using errcode = '42501';
      end if;
    end loop;
    return new;
  end if;

  if old.status = new.status and old.status <> 'draft' then
    foreach k in array v_config || v_stage1 || v_stage2 loop
      if v_old -> k is distinct from v_new -> k then
        raise exception 'profit period % is % : % cannot be changed (use an adjustment)',
          old.period_code, old.status, k using errcode = '42501';
      end if;
    end loop;
    return new;
  end if;

  -- S32: reserve_approved → calculated (first preliminary run, created in this transaction) and
  -- calculated → approved (a run approved in this transaction). Nothing else may change.
  if (old.status = 'reserve_approved' and new.status = 'calculated' and exists (
        select 1 from public.profit_share_runs r
         where r.period_id = old.id and r.status = 'preliminary' and r.calculated_at = now()))
     or (old.status = 'calculated' and new.status = 'approved' and exists (
        select 1 from public.profit_share_runs r
         where r.period_id = old.id and r.status = 'approved' and r.approved_at = now()))
     -- S33 (D24): approved → posted (a run posted in this transaction).
     or (old.status = 'approved' and new.status = 'posted' and exists (
        select 1 from public.profit_share_runs r
         where r.period_id = old.id and r.status = 'posted' and r.posted_at = now()))
     -- S33: approved → reserve_approved (the approved run was withdrawn in this transaction and
     -- no live run remains), so the shares can be recalculated and approved again.
     or (old.status = 'approved' and new.status = 'reserve_approved'
         and coalesce(current_setting('app.profit_share_supersede', true), '') <> ''
         and exists (
           select 1 from public.profit_share_runs r
            where r.period_id = old.id and r.status = 'superseded'
              and r.superseded_by is not null and r.superseded_at = now()
              and r.id::text = current_setting('app.profit_share_supersede', true))
         and not exists (
           select 1 from public.profit_share_runs r
            where r.period_id = old.id and r.status <> 'superseded')) then
    foreach k in array v_config || v_stage1 || v_stage2 loop
      if v_old -> k is distinct from v_new -> k then
        raise exception 'profit period % : % cannot change with the profit-share calculation',
          old.period_code, k using errcode = '42501';
      end if;
    end loop;
    return new;
  end if;

  raise exception 'profit period % cannot move from % to % (approve stages in order; corrections '
    'only via an approved adjustment)', old.period_code, old.status, new.status
    using errcode = '42501';
end;
$$;

-- ---------------------------------------------------------------------------
-- D25 · Savings components & withdrawal allocation
-- ---------------------------------------------------------------------------
-- Components of a member's savings:
--   eligible regular contributions  = Σ verified contributions (reversals netted)
--                                     − Σ the ELIGIBLE part of verified withdrawals;
--   profit-sharing credits          = Σ credits (credit reversals netted)
--                                     − Σ the CREDIT part of verified withdrawals (never eligible);
--   other non-eligible credits      = none exist yet; the column is kept (always 0) so a future
--                                     classification has its own place.
-- Every withdrawal gets one immutable public.withdrawal_allocations row, written atomically by
-- post_verified_contribution (record_contribution and the verification queue both use it) under
-- the member-row lock: non-eligible components first (credits, then other), then eligible
-- contributions; it records each part, each component balance after and the total savings after.
-- The split is AS OF the withdrawal's txn_date: only credits posted on or before that date (net of
-- credit reversals and earlier credit-sourced withdrawals) can be drawn — never more than the
-- lowest credit balance on any later date — and the eligible balance must stay >= 0 on that date
-- and every later one (member_component_floor). A back-dated withdrawal inside an approved period
-- therefore reduces the eligible units (the run becomes stale: "recalculate first"); it is also
-- flagged late-posted (D22). Credit reversals and contribution reversals use the same floor, so
-- they never invalidate a later withdrawal's recorded split.
-- A withdrawal reversal (S18, a mirrored reversing row) restores exactly the recorded parts: it is
-- counted with the opposite sign of its original's allocation, on its own date. Withdrawals made
-- before this migration had no credits to draw on, so they are backfilled as 100 % eligible
-- (backfilled = true); a verified withdrawal without an allocation row (only possible through a
-- direct owner insert) is likewise read as 100 % eligible. Contribution reversals may not push
-- the eligible balance below zero; credit reversals may not push the credit balance below zero
-- (they never take from eligible contributions). Approved / posted runs keep their stored lines;
-- the new eligible-base rule equals the old one for every pre-existing withdrawal (all eligible),
-- so no run becomes stale merely because of the new semantics.
create table public.withdrawal_allocations (
  contribution_id uuid primary key references public.contributions (id) on delete restrict,
  member_id uuid not null references public.members (id) on delete restrict,
  amount_centavos bigint not null
    constraint withdrawal_allocations_amount_positive check (amount_centavos > 0),
  from_profit_credits_centavos bigint not null
    constraint withdrawal_allocations_credits_nonneg check (from_profit_credits_centavos >= 0),
  from_other_noneligible_centavos bigint not null default 0
    constraint withdrawal_allocations_other_nonneg check (from_other_noneligible_centavos >= 0),
  from_eligible_centavos bigint not null
    constraint withdrawal_allocations_eligible_nonneg check (from_eligible_centavos >= 0),
  credits_balance_after numeric not null
    constraint withdrawal_allocations_credits_after check (credits_balance_after >= 0),
  other_noneligible_balance_after numeric not null default 0
    constraint withdrawal_allocations_other_after check (other_noneligible_balance_after >= 0),
  eligible_balance_after numeric not null
    constraint withdrawal_allocations_eligible_after check (eligible_balance_after >= 0),
  total_savings_after numeric not null
    constraint withdrawal_allocations_total_after check (total_savings_after >= 0),
  backfilled boolean not null default false,
  created_at timestamptz not null default now(),

  constraint withdrawal_allocations_parts check (
    from_profit_credits_centavos + from_other_noneligible_centavos + from_eligible_centavos
      = amount_centavos
  ),
  constraint withdrawal_allocations_after check (
    total_savings_after
      = credits_balance_after + other_noneligible_balance_after + eligible_balance_after
  )
);

create index withdrawal_allocations_member_idx on public.withdrawal_allocations (member_id);

comment on table public.withdrawal_allocations is
  'D25: how each savings withdrawal was taken from the savings components (profit-sharing '
  'credits first, then other non-eligible, then eligible contributions) and the component '
  'balances / total savings right after it. One row per withdrawal; immutable; audited.';

-- Eligible part of a contribution row (signed, D25): contributions count fully; withdrawals (and
-- their reversals, mirrored) count only the eligible part of the original's allocation.
create function public.contribution_eligible_signed(
  p_kind public.contribution_kind, p_amount bigint, p_reverses uuid, p_eligible_part bigint
)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case p_kind when 'contribution' then p_amount::numeric
                     else -coalesce(p_eligible_part, p_amount)::numeric end
         * case when p_reverses is null then 1 else -1 end;
$$;

-- Component balances AS OF a date (D25, internal). One rule everywhere: a row counts on its own
-- date — contributions / withdrawals (and their reversals) on txn_date, credits / credit
-- reversals on posted_on. The current balance is the balance as of 'infinity' (every row).
-- Eligible: contributions − the eligible part of withdrawals.
create function public.member_eligible_balance_as_of(p_member_id uuid, p_date date)
returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(public.contribution_eligible_signed(c.kind, c.amount_centavos,
                    c.reverses_contribution_id, a.from_eligible_centavos)), 0)
    from public.contributions c
    left join public.withdrawal_allocations a
      on a.contribution_id = coalesce(c.reverses_contribution_id, c.id)
   where c.member_id = p_member_id
     and c.status = 'verified'
     and c.kind in ('contribution', 'withdrawal')
     and c.txn_date <= p_date;
$$;

-- Credits: credits posted (net of credit reversals) − the credit part of withdrawals.
create function public.member_credit_balance_as_of(p_member_id uuid, p_date date)
returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce((
           select sum(public.profit_share_credit_signed(k.amount_centavos, k.reverses_credit_id))
             from public.profit_share_credits k
            where k.member_id = p_member_id and k.posted_on <= p_date), 0)
       - coalesce((
           select sum(a.from_profit_credits_centavos::numeric
                      * case when c.reverses_contribution_id is null then 1 else -1 end)
             from public.contributions c
             join public.withdrawal_allocations a
               on a.contribution_id = coalesce(c.reverses_contribution_id, c.id)
            where c.member_id = p_member_id
              and c.status = 'verified'
              and c.kind = 'withdrawal'
              and c.txn_date <= p_date), 0);
$$;

-- The lowest credit / eligible balance on any day from p_date on (the balances only change on
-- event dates, so p_date and every later event date are enough). A new outflow dated p_date may
-- take at most these amounts without making any later balance — and so any later withdrawal's
-- recorded split — negative.
create function public.member_component_floor(
  p_member_id uuid, p_date date, out min_credit numeric, out min_eligible numeric
)
language sql
stable
set search_path = ''
as $$
  with ev as (
    select p_date as d
    union
    select k.posted_on from public.profit_share_credits k
     where k.member_id = p_member_id and k.posted_on > p_date
    union
    select c.txn_date from public.contributions c
     where c.member_id = p_member_id and c.status = 'verified' and c.txn_date > p_date
  )
  select min(public.member_credit_balance_as_of(p_member_id, ev.d)),
         min(public.member_eligible_balance_as_of(p_member_id, ev.d))
    from ev;
$$;

create function public.member_eligible_balance_centavos(p_member_id uuid)
returns numeric
language sql
stable
set search_path = ''
as $$
  select public.member_eligible_balance_as_of(p_member_id, 'infinity'::date);
$$;

create function public.member_credit_balance_centavos(p_member_id uuid)
returns numeric
language sql
stable
set search_path = ''
as $$
  select public.member_credit_balance_as_of(p_member_id, 'infinity'::date);
$$;

comment on function public.member_eligible_balance_as_of(uuid, date) is
  'INTERNAL. D25 eligible regular contribution balance at the end of p_date (contributions − '
  'eligible part of withdrawals, reversals netted, each row on its txn_date).';
comment on function public.member_credit_balance_as_of(uuid, date) is
  'INTERNAL. D25 profit-sharing credit balance at the end of p_date (credits on posted_on − credit '
  'part of withdrawals on txn_date, reversals netted). Never eligible.';
comment on function public.member_component_floor(uuid, date) is
  'INTERNAL. D25: lowest credit / eligible balance on p_date or any later event date.';
comment on function public.member_eligible_balance_centavos(uuid) is
  'INTERNAL. D25 current eligible balance (= as of infinity).';
comment on function public.member_credit_balance_centavos(uuid) is
  'INTERNAL. D25 current profit-sharing credit balance (= as of infinity).';

-- Guards: allocations are written only with their withdrawal; immutable for every role.
create function public.withdrawal_allocations_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_c public.contributions%rowtype;
begin
  select * into v_c from public.contributions where id = new.contribution_id;
  if coalesce(current_setting('app.withdrawal_allocation', true), '')
       <> new.contribution_id::text
     or not found
     or v_c.kind <> 'withdrawal'
     or v_c.status <> 'verified'
     or v_c.reverses_contribution_id is not null
     or new.member_id <> v_c.member_id
     or new.amount_centavos <> v_c.amount_centavos
  then
    raise exception 'withdrawal allocations are written only with their withdrawal by '
      'post_verified_contribution()' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger withdrawal_allocations_before_insert
  before insert on public.withdrawal_allocations
  for each row execute function public.withdrawal_allocations_before_insert();

create function public.withdrawal_allocations_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'withdrawal allocations are immutable: % is not allowed', tg_op
    using errcode = '42501';
end;
$$;

create trigger withdrawal_allocations_no_update
  before update on public.withdrawal_allocations
  for each row execute function public.withdrawal_allocations_immutable();
create trigger withdrawal_allocations_no_delete
  before delete on public.withdrawal_allocations
  for each row execute function public.withdrawal_allocations_immutable();
create trigger withdrawal_allocations_no_truncate
  before truncate on public.withdrawal_allocations
  for each statement execute function public.withdrawal_allocations_immutable();

alter table public.withdrawal_allocations enable row level security;
create policy withdrawal_allocations_admin_select on public.withdrawal_allocations
  for select to authenticated
  using ((select public.is_admin()));
create policy withdrawal_allocations_member_select on public.withdrawal_allocations
  for select to authenticated
  using (member_id = (select public.current_member_id()));
revoke all on table public.withdrawal_allocations from public, anon, authenticated, service_role;
grant select on table public.withdrawal_allocations to authenticated;
select audit.attach('public.withdrawal_allocations');

-- Backfill: every existing verified withdrawal is 100 % eligible (no credits existed). Balances
-- after are the member's eligible balance in posting order (created_at, then code).
do $backfill$
declare
  w record;
  v_after numeric;
begin
  for w in
    select c.* from public.contributions c
     where c.kind = 'withdrawal' and c.status = 'verified' and c.reverses_contribution_id is null
       and not exists (select 1 from public.withdrawal_allocations a where a.contribution_id = c.id)
     order by c.created_at, c.contribution_code
  loop
    select coalesce(sum(x.amount_centavos::numeric
                        * case x.kind when 'contribution' then 1 else -1 end
                        * case when x.reverses_contribution_id is null then 1 else -1 end), 0)
      into v_after
      from public.contributions x
     where x.member_id = w.member_id and x.status = 'verified'
       and (x.created_at, x.contribution_code) <= (w.created_at, w.contribution_code);
    perform set_config('app.withdrawal_allocation', w.id::text, true);
    insert into public.withdrawal_allocations (
      contribution_id, member_id, amount_centavos, from_profit_credits_centavos,
      from_eligible_centavos, credits_balance_after, eligible_balance_after,
      total_savings_after, backfilled
    ) values (
      w.id, w.member_id, w.amount_centavos, 0, w.amount_centavos, 0, greatest(v_after, 0),
      greatest(v_after, 0), true
    );
  end loop;
  perform set_config('app.withdrawal_allocation', '', true);
end
$backfill$;

-- Contribution reversals may not push the eligible balance below zero (D25: never eligible >
-- available eligible funds, never taken from credits). Runs under the member-row lock taken by
-- reverse_contribution_internal before it inserts the reversing row.
create function public.contributions_eligible_reversal_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_elig numeric;
begin
  if new.reverses_contribution_id is not null and new.kind = 'contribution'
     and new.status = 'verified' then
    -- On the reversal's date and every later date (later withdrawals keep their splits).
    select f.min_eligible into v_elig
      from public.member_component_floor(new.member_id, new.txn_date) f;
    if v_elig < new.amount_centavos::numeric then
      raise exception 'reversing this contribution (% centavos) would make the member''s eligible '
        'contribution balance negative (eligible balance % centavos); reverse the later '
        'withdrawal first', new.amount_centavos, v_elig using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

create trigger contributions_eligible_reversal_guard
  before insert on public.contributions
  for each row execute function public.contributions_eligible_reversal_guard();

-- Shared posting path (S16/S18): same signature and behaviour + the D25 allocation.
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
  v_credits numeric;
  v_eligible numeric;
  v_from_credits bigint := 0;
  v_from_eligible bigint := 0;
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
  -- balance check and the allocation below cannot be raced.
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
    -- D9 on total savings (contributions − withdrawals + credits, reversals netted).
    v_savings := public.member_savings_centavos(p_member_id);
    if p_amount_centavos::numeric > v_savings then
      raise exception 'withdrawal of % centavos exceeds the member''s savings balance of % centavos',
        p_amount_centavos, v_savings using errcode = '22023';
    end if;
    -- D25: profit-sharing credits first, then eligible contributions — AS OF the withdrawal's
    -- txn_date: only credits posted on or before that date (net of reversals and of earlier
    -- credit-sourced withdrawals) can be drawn, and never more than the lowest credit balance on
    -- any later date (so no later withdrawal's recorded split is invalidated). The rest comes
    -- from eligible contributions, which must likewise stay ≥ 0 on that date and every later one.
    select f.min_credit, f.min_eligible into v_credits, v_eligible
      from public.member_component_floor(p_member_id, p_txn_date) f;
    v_credits := greatest(v_credits, 0);
    v_from_credits := least(p_amount_centavos::numeric, v_credits)::bigint;
    v_from_eligible := p_amount_centavos - v_from_credits;
    if v_from_eligible::numeric > v_eligible then
      raise exception 'withdrawal of % centavos dated % exceeds the savings available on that date '
        '(profit-sharing credits %, eligible contributions % centavos)', p_amount_centavos,
        p_txn_date, v_credits, greatest(v_eligible, 0) using errcode = '22023';
    end if;
    -- Balances at the end of the withdrawal's date, after this withdrawal (read before the
    -- withdrawal row itself is inserted).
    v_credits := public.member_credit_balance_as_of(p_member_id, p_txn_date) - v_from_credits;
    v_eligible := public.member_eligible_balance_as_of(p_member_id, p_txn_date) - v_from_eligible;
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

  -- 3) D25: the withdrawal's component split and the balances right after it.
  if v_kind = 'withdrawal' then
    perform set_config('app.withdrawal_allocation', v_id::text, true);
    insert into public.withdrawal_allocations (
      contribution_id, member_id, amount_centavos, from_profit_credits_centavos,
      from_eligible_centavos, credits_balance_after, eligible_balance_after, total_savings_after
    ) values (
      v_id, p_member_id, p_amount_centavos, v_from_credits, v_from_eligible,
      v_credits, v_eligible, v_credits + v_eligible
    );
    perform set_config('app.withdrawal_allocation', '', true);
  end if;

  return v_id;
end;
$$;

-- Eligible units (S32, same signature): withdrawals reduce the base only by their ELIGIBLE part
-- (D25); a withdrawal reversal restores exactly that part on its own date. Credits never count.
create or replace function public.profit_eligible_units(
  p_member uuid, p_basis public.profit_basis, p_start date, p_cutoff date
)
returns numeric
language sql
stable
set search_path = ''
as $$
  with c as (
    select public.contribution_eligible_signed(c.kind, c.amount_centavos,
             c.reverses_contribution_id, a.from_eligible_centavos) as signed_amt,
           c.kind,
           c.txn_date
      from public.contributions c
      left join public.withdrawal_allocations a
        on a.contribution_id = coalesce(c.reverses_contribution_id, c.id)
     where c.member_id = p_member
       and c.status = 'verified'
       -- D23 / whitelist: only regular contributions and savings withdrawals.
       and c.kind in ('contribution', 'withdrawal')
       and c.txn_date <= p_cutoff
  )
  select coalesce(case p_basis
    when 'savings_balance_at_cutoff' then
      (select sum(c.signed_amt) from c)
    when 'contributions_in_period' then
      (select sum(c.signed_amt) from c
        where c.kind = 'contribution' and c.txn_date >= p_start)
    else
      -- a row dated t adds signed_amt to the end-of-day balance of every day max(t, start)…cutoff
      (select sum(c.signed_amt * ((p_cutoff - greatest(c.txn_date, p_start)) + 1)) from c)
  end, 0);
$$;

revoke execute on function public.contribution_eligible_signed(public.contribution_kind, bigint,
    uuid, bigint),
  public.member_eligible_balance_centavos(uuid),
  public.member_credit_balance_centavos(uuid),
  public.member_eligible_balance_as_of(uuid, date),
  public.member_credit_balance_as_of(uuid, date),
  public.member_component_floor(uuid, date),
  public.withdrawal_allocations_before_insert(),
  public.withdrawal_allocations_immutable(),
  public.contributions_eligible_reversal_guard(),
  public.profit_eligible_units(uuid, public.profit_basis, date, date)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Savings (D9 + D23)
-- ---------------------------------------------------------------------------
-- Replaces S18's helper (same signature): every savings check now sees the credits, so a member
-- may withdraw a Profit-Sharing Credit through a normal savings withdrawal.
create or replace function public.member_savings_centavos(p_member_id uuid)
returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce((
           select sum(c.amount_centavos::numeric
                      * case c.kind when 'contribution' then 1 else -1 end
                      * case when c.reverses_contribution_id is null then 1 else -1 end)
             from public.contributions c
            where c.member_id = p_member_id
              and c.status = 'verified'
              and c.kind in ('contribution', 'withdrawal')), 0)
       + public.member_profit_share_credits_centavos(p_member_id);
$$;

comment on function public.member_savings_centavos(uuid) is
  'INTERNAL. D9 + D23 current savings of a member: verified contributions − verified '
  'withdrawals (reversal rows negated) + Profit-Sharing Credits (credit reversals negated).';

-- Same columns as S18 (total_savings now includes the credits) + the credits total (last).
create or replace view public.member_contribution_totals
with (security_invoker = true)
as
select
  m.id as member_id,
  m.member_code,
  m.full_name as member_name,
  c.total_contributions_centavos,
  c.total_withdrawals_centavos,
  c.total_contributions_centavos - c.total_withdrawals_centavos + k.total_credits_centavos
    as total_savings_centavos,
  c.verified_count,
  c.pending_count,
  k.total_credits_centavos as total_profit_share_credits_centavos,
  -- Corrections (S18 reversal rows, signed by their effect on savings) — informational: they are
  -- already netted inside total_contributions / total_withdrawals.
  c.total_adjustments_centavos,
  -- D25 component balances: eligible contributions + profit-sharing credits = total savings.
  c.total_contributions_centavos - c.withdrawn_eligible_centavos as eligible_balance_centavos,
  k.total_credits_centavos - c.withdrawn_credits_centavos as profit_share_credit_balance_centavos
from public.members m
cross join lateral (
  select
    coalesce(sum(x.amount_centavos::numeric
                 * case when x.reverses_contribution_id is null then 1 else -1 end) filter (
      where x.status = 'verified' and x.kind = 'contribution'), 0)
      as total_contributions_centavos,
    coalesce(sum(x.amount_centavos::numeric
                 * case when x.reverses_contribution_id is null then 1 else -1 end) filter (
      where x.status = 'verified' and x.kind = 'withdrawal'), 0)
      as total_withdrawals_centavos,
    count(x.id) filter (where x.status = 'verified')::integer as verified_count,
    count(x.id) filter (where x.status = 'pending')::integer as pending_count,
    coalesce(sum(x.amount_centavos::numeric
                 * case x.kind when 'contribution' then -1 else 1 end) filter (
      where x.status = 'verified' and x.reverses_contribution_id is not null), 0)
      as total_adjustments_centavos,
    coalesce(sum(coalesce(wa.from_eligible_centavos, x.amount_centavos)::numeric
                 * case when x.reverses_contribution_id is null then 1 else -1 end) filter (
      where x.status = 'verified' and x.kind = 'withdrawal'), 0)
      as withdrawn_eligible_centavos,
    coalesce(sum(coalesce(wa.from_profit_credits_centavos, 0)::numeric
                 * case when x.reverses_contribution_id is null then 1 else -1 end) filter (
      where x.status = 'verified' and x.kind = 'withdrawal'), 0)
      as withdrawn_credits_centavos
  from public.contributions x
  left join public.withdrawal_allocations wa
    on wa.contribution_id = coalesce(x.reverses_contribution_id, x.id)
  where x.member_id = m.id
) c
cross join lateral (
  select coalesce(sum(y.amount_centavos::numeric
                      * case when y.reverses_credit_id is null then 1 else -1 end), 0)
           as total_credits_centavos
  from public.profit_share_credits y
  where y.member_id = m.id
) k;

comment on view public.member_contribution_totals is
  'Per member (D9, D23): total_contributions = Σ verified contributions, total_withdrawals = Σ '
  'verified withdrawals (S18 reversal rows count negatively), total_profit_share_credits = Σ '
  'Profit-Sharing Credits net of credit reversals, total_savings = contributions − withdrawals + '
  'credits; D25 component balances eligible_balance + profit_share_credit_balance = '
  'total_savings; total_adjustments = signed S18 corrections (already netted). Exact numeric '
  'centavos. Pending/rejected count zero. security_invoker: members see their own row only.';

-- ---------------------------------------------------------------------------
-- Dashboard (S30): Total Savings includes the credits (same signature and columns)
-- ---------------------------------------------------------------------------
create or replace function public.admin_dashboard_metrics(
  p_as_of date default ((now() at time zone 'Asia/Manila')::date)
)
returns table (
  as_of date,
  total_members integer,
  active_members integer,
  total_contributions_centavos text,
  total_savings_centavos text,
  total_loans_released_centavos text,
  outstanding_principal_centavos text,
  outstanding_interest_centavos text,
  total_collections_centavos text,
  available_funds_centavos text,
  cash_balance_centavos text,
  bank_balance_centavos text,
  e_wallet_balance_centavos text,
  pending_payment_confirmations integer,
  pending_loan_applications integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'Asia/Manila')::date);
  v_last_posting date;
  v_contrib numeric;
  v_withdraw numeric;
  v_credits numeric;
  v_repaid numeric;
begin
  if not public.is_admin() then
    raise exception 'only administrators can view the dashboard metrics' using errcode = '42501';
  end if;

  select max(s.accrued_from) into v_last_posting
    from public.loans l
    join public.loan_state s on s.loan_id = l.id
   where l.status in ('released', 'active', 'partially_paid', 'overdue');
  if v_last_posting is not null and v_as_of < v_last_posting then
    raise exception 'the as-of date % is before the last posting date % of an open loan',
      v_as_of, v_last_posting using errcode = '22023';
  end if;

  select
    coalesce(sum(c.amount_centavos::numeric
                 * case when c.reverses_contribution_id is null then 1 else -1 end)
             filter (where c.kind = 'contribution'), 0),
    coalesce(sum(c.amount_centavos::numeric
                 * case when c.reverses_contribution_id is null then 1 else -1 end)
             filter (where c.kind = 'withdrawal'), 0)
    into v_contrib, v_withdraw
    from public.contributions c
   where c.status = 'verified';

  select coalesce(sum(r.amount_centavos::numeric), 0) into v_repaid
    from public.loan_repayments r
   where r.status = 'verified';

  as_of := v_as_of;
  select count(*)::integer, (count(*) filter (where m.status = 'active'))::integer
    into total_members, active_members
    from public.members m;
  total_contributions_centavos := v_contrib::text;
  -- S33 (D23): current savings include the Profit-Sharing Credits (net of their reversals).
  select coalesce(sum(k.amount_centavos::numeric
                      * case when k.reverses_credit_id is null then 1 else -1 end), 0)
    into v_credits
    from public.profit_share_credits k;
  total_savings_centavos := (v_contrib - v_withdraw + v_credits)::text;
  total_collections_centavos := (v_contrib + v_repaid)::text;

  select coalesce(sum(l.principal_centavos::numeric), 0)::text
    into total_loans_released_centavos
    from public.loans l
   where l.status in ('released', 'active', 'partially_paid', 'overdue', 'fully_paid');

  select coalesce(sum(s.principal_outstanding_centavos::numeric), 0)::text,
         coalesce(sum(q.unpaid_interest_after::numeric), 0)::text
    into outstanding_principal_centavos, outstanding_interest_centavos
    from public.loans l
    join public.loan_state s on s.loan_id = l.id
    cross join lateral public.loans_compute_payment(
      s.principal_outstanding_centavos, s.unpaid_interest_centavos,
      s.interest_carry_num, s.interest_carry_den, s.accrued_from, v_as_of, 0,
      l.monthly_rate_percent, l.day_count_convention) q
   where l.status in ('released', 'active', 'partially_paid', 'overdue');

  with bal as (
    select a.type,
           coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'in'), 0)
         - coalesce(sum(t.amount_centavos::numeric) filter (where t.direction = 'out'), 0) as b
      from public.financial_accounts a
      left join public.financial_transactions t
        on t.account_id = a.id and t.approval_status = 'approved'
     where a.is_active
     group by a.id, a.type
  )
  select coalesce(sum(b), 0)::text,
         coalesce(sum(b) filter (where type = 'cash'), 0)::text,
         coalesce(sum(b) filter (where type = 'bank'), 0)::text,
         coalesce(sum(b) filter (where type = 'e_wallet'), 0)::text
    into available_funds_centavos, cash_balance_centavos, bank_balance_centavos,
         e_wallet_balance_centavos
    from bal;

  pending_payment_confirmations :=
    (select count(*)::integer from public.contribution_payment_submissions s
      where s.status = 'pending')
    + (select count(*)::integer from public.loan_repayment_submissions s
        where s.status = 'pending');
  pending_loan_applications :=
    (select count(*)::integer from public.loans l where l.status = 'pending');

  return next;
end;
$$;

comment on function public.admin_dashboard_metrics(date) is
  'Admins only, read-only. Spec M1 key indicators from verified/approved rows only; money as '
  'exact integer centavo text. Total Savings = contributions − withdrawals + Profit-Sharing '
  'Credits (D9, D23; reversals netted). Outstanding interest = Σ loan_quote(open loan, p_as_of) '
  'unpaid interest total (D15, per loan). Definitions: see the S30 / S33 migration headers.';

-- ---------------------------------------------------------------------------
-- D24 confirmation summary (admin, read-only)
-- ---------------------------------------------------------------------------
create function public.profit_share_posting_summary(p_run_id uuid)
returns table (
  run_id uuid,
  run_no integer,
  run_status text,
  period_id uuid,
  period_code text,
  period_name text,
  period_start date,
  period_end date,
  period_status public.profit_period_status,
  net_profit_centavos text,
  reserve_centavos text,
  distributable_centavos text,
  eligible_member_count integer,
  credited_member_count integer,
  total_distribution_centavos text,
  total_to_credit_centavos text,
  posted_credit_count integer,
  posted_credit_total_centavos text,
  already_posted boolean,
  books_current boolean,
  posted_by uuid,
  posted_at timestamptz,
  posting_self_approved boolean,
  own_credit_centavos text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_r public.profit_share_runs%rowtype;
  v_p public.profit_sharing_periods%rowtype;
begin
  select * into v_r from public.profit_share_runs r where r.id = p_run_id;
  if not found then
    raise exception 'profit-share run not found' using errcode = 'P0002';
  end if;
  select * into v_p from public.profit_sharing_periods p where p.id = v_r.period_id;

  run_id := v_r.id;
  run_no := v_r.run_no;
  run_status := v_r.status;
  period_id := v_p.id;
  period_code := v_p.period_code;
  period_name := v_p.name;
  period_start := v_p.period_start;
  period_end := v_p.period_end;
  period_status := v_p.status;
  net_profit_centavos := v_r.net_profit_centavos::text;
  reserve_centavos := v_r.reserve_centavos::text;
  distributable_centavos := v_r.distributable_centavos::text;
  select count(*) filter (where l.eligibility_status = 'eligible')::integer,
         count(*) filter (where l.final_share_centavos > 0)::integer,
         coalesce(sum(l.final_share_centavos::numeric), 0)::text,
         coalesce(sum(l.final_share_centavos::numeric) filter (where l.final_share_centavos > 0),
                  0)::text,
         coalesce(sum(l.final_share_centavos::numeric) filter (
           where l.final_share_centavos > 0 and public.profile_is_borrower(v_uid, l.member_id)),
           0)::text
    into eligible_member_count, credited_member_count, total_distribution_centavos,
         total_to_credit_centavos, own_credit_centavos
    from public.profit_share_lines l
   where l.run_id = v_r.id;
  select count(*)::integer, coalesce(sum(k.amount_centavos::numeric), 0)::text
    into posted_credit_count, posted_credit_total_centavos
    from public.profit_share_credits k
   where k.run_id = v_r.id and k.reverses_credit_id is null;
  already_posted := v_r.status = 'posted';
  books_current := case when v_r.status in ('preliminary', 'approved')
                        then public.profit_share_run_is_current(v_r.id) end;
  posted_by := v_r.posted_by;
  posted_at := v_r.posted_at;
  posting_self_approved := v_r.posting_self_approved;
  return next;
end;
$$;

comment on function public.profit_share_posting_summary(uuid) is
  'Admins only, read-only. D24 confirmation summary of a profit-share run: financial year / '
  'period, net profit, reserve allocation, distributable profit, eligible members, members to '
  'credit, total distribution, total to credit, already posted (credits posted), books_current '
  '(null once posted) and the signed-in admin''s own credit (D18). Money as integer text.';

-- ---------------------------------------------------------------------------
-- Post Distribution (D24) — admin-only, explicit confirmation, atomic, idempotent
-- ---------------------------------------------------------------------------
create function public.post_profit_share_distribution(p_run_id uuid, p_confirm_code text)
returns table (
  run_id uuid,
  period_id uuid,
  period_code text,
  status text,
  already_posted boolean,
  credit_count integer,
  total_credited_centavos text,
  posted_by uuid,
  posted_at timestamptz,
  posting_self_approved boolean
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_r public.profit_share_runs%rowtype;
  v_p public.profit_sharing_periods%rowtype;
  v_already boolean;
  v_sum numeric;
  v_self boolean;
  v_line record;
begin
  if p_run_id is null then
    raise exception 'a profit-share run is required' using errcode = '22004';
  end if;
  select * into v_r from public.profit_share_runs r where r.id = p_run_id;
  if not found then
    raise exception 'profit-share run not found' using errcode = 'P0002';
  end if;
  -- Same lock order as approve_profit_share_run: period, then run.
  select * into v_p from public.profit_sharing_periods p where p.id = v_r.period_id for update;
  select * into v_r from public.profit_share_runs r where r.id = p_run_id for update;

  -- Explicit confirmation: the admin types the period code.
  if p_confirm_code is null or btrim(p_confirm_code) <> v_p.period_code then
    raise exception 'confirmation code does not match: type the period code % to post',
      v_p.period_code using errcode = '22023';
  end if;

  v_already := v_r.status = 'posted';
  if not v_already then
    if v_r.status <> 'approved' or v_p.status <> 'approved' then
      raise exception 'only an approved distribution ("Approved – Ready to Post") can be posted: '
        'run % is %, period % is %', v_r.run_no, v_r.status, v_p.period_code, v_p.status
        using errcode = '55000';
    end if;
    if v_p.distributable_profit_centavos <> v_r.distributable_centavos::numeric then
      raise exception 'the distributable profit of % changed since the approval', v_p.period_code
        using errcode = '55000';
    end if;

    -- Same books as the check below until commit (as at approval).
    lock table public.contributions, public.members in share mode;
    if not public.profit_share_run_is_current(p_run_id) then
      raise exception 'books changed since calculation — the approved distribution of % cannot '
        'be posted (run %)', v_p.period_code, v_r.run_no using errcode = '55000';
    end if;
    select coalesce(sum(l.final_share_centavos::numeric), 0) into v_sum
      from public.profit_share_lines l where l.run_id = p_run_id;
    if v_sum <> v_r.distributable_centavos::numeric then
      raise exception 'final shares (%) do not sum to the distributable profit (%)', v_sum,
        v_r.distributable_centavos using errcode = '23514';
    end if;

    v_self := public.profit_share_self_approved(p_run_id, v_uid);
    perform set_config('app.profit_share_post', p_run_id::text, true);
    update public.profit_share_runs r
       set status = 'posted', posted_by = v_uid, posted_at = now(),
           posting_self_approved = v_self
     where r.id = p_run_id;
    for v_line in
      select l.member_id, l.final_share_centavos
        from public.profit_share_lines l
       where l.run_id = p_run_id and l.eligibility_status = 'eligible'
         and l.final_share_centavos > 0
       order by l.member_code collate "C"
    loop
      insert into public.profit_share_credits (
        credit_code, run_id, period_id, member_id, amount_centavos, posted_on, posted_by,
        posted_at, self_posted
      ) values (
        'PSC-' || lpad(nextval('public.profit_share_credit_code_seq')::text, 6, '0'),
        p_run_id, v_r.period_id, v_line.member_id, v_line.final_share_centavos,
        (now() at time zone 'Asia/Manila')::date, v_uid, now(),
        public.profile_is_borrower(v_uid, v_line.member_id)
      );
    end loop;
    perform set_config('app.profit_share_post', '', true);
    update public.profit_sharing_periods p set status = 'posted' where p.id = v_r.period_id;
    select * into v_r from public.profit_share_runs r where r.id = p_run_id;
  end if;

  run_id := v_r.id;
  period_id := v_r.period_id;
  period_code := v_p.period_code;
  status := v_r.status;
  already_posted := v_already;
  select count(*)::integer, coalesce(sum(k.amount_centavos::numeric), 0)::text
    into credit_count, total_credited_centavos
    from public.profit_share_credits k
   where k.run_id = p_run_id and k.reverses_credit_id is null;
  posted_by := v_r.posted_by;
  posted_at := v_r.posted_at;
  posting_self_approved := v_r.posting_self_approved;
  return next;
end;
$$;

comment on function public.post_profit_share_distribution(uuid, text) is
  'Admins only (D23/D24). "Post Distribution": p_confirm_code must equal the period code. '
  'Requires an approved run of an approved period whose books are unchanged since the '
  'calculation; in one transaction creates one Profit-Sharing Credit per member with a final '
  'share > 0 (Σ = distributable), run and period → posted. Idempotent: on a posted run returns '
  'the existing result (already_posted = true) without writing. D18: posting_self_approved when '
  'the posting admin''s own member record is credited. No ledger row (see migration header).';

-- ---------------------------------------------------------------------------
-- Credit reversal (admin-only correction)
-- ---------------------------------------------------------------------------
create function public.reverse_profit_share_credit(p_credit_id uuid, p_reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_reason text := case when p_reason ~ '[^[:space:]]' then btrim(p_reason, E' \t\r\n') end;
  v_o public.profit_share_credits%rowtype;
  v_savings numeric;
  v_id uuid := gen_random_uuid();
begin
  if v_reason is null then
    raise exception 'a reversal requires a reason' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'the reason is at most 500 characters' using errcode = '22023';
  end if;
  select * into v_o from public.profit_share_credits k where k.id = p_credit_id;
  if not found then
    raise exception 'Profit-Sharing Credit not found' using errcode = 'P0002';
  end if;
  if v_o.reverses_credit_id is not null then
    raise exception 'credit % is itself a reversal and cannot be reversed', v_o.credit_code
      using errcode = '55000';
  end if;
  -- Member row lock: serialises with withdrawals (post_verified_contribution) and other reversals.
  perform 1 from public.members m where m.id = v_o.member_id for no key update;
  select * into v_o from public.profit_share_credits k where k.id = p_credit_id for share;
  if exists (select 1 from public.profit_share_credits k where k.reverses_credit_id = v_o.id) then
    raise exception 'credit % is already reversed', v_o.credit_code using errcode = '55000';
  end if;
  -- D9 / D25: a credit reversal takes only from the profit-sharing credit balance (never from
  -- eligible contributions): refused when credits were already withdrawn.
  -- Checked as of the reversal date AND every later date, so no later withdrawal's recorded
  -- credit part is invalidated.
  select greatest(f.min_credit, 0) into v_savings
    from public.member_component_floor(v_o.member_id, (now() at time zone 'Asia/Manila')::date) f;
  if v_o.amount_centavos::numeric > v_savings then
    raise exception 'cannot reverse credit % (% centavos): the member''s remaining '
      'profit-sharing credit balance is only % centavos (credits already withdrawn)',
      v_o.credit_code, v_o.amount_centavos, v_savings using errcode = '22023';
  end if;

  perform set_config('app.profit_share_reverse', v_o.id::text, true);
  insert into public.profit_share_credits (
    id, credit_code, run_id, period_id, member_id, amount_centavos, posted_on, posted_by,
    posted_at, self_posted, reverses_credit_id, reason
  ) values (
    v_id, 'PSC-' || lpad(nextval('public.profit_share_credit_code_seq')::text, 6, '0'),
    v_o.run_id, v_o.period_id, v_o.member_id, v_o.amount_centavos,
    (now() at time zone 'Asia/Manila')::date, v_uid, now(),
    public.profile_is_borrower(v_uid, v_o.member_id), v_o.id, left(v_reason, 500)
  );
  perform set_config('app.profit_share_reverse', '', true);
  return v_id;
end;
$$;

comment on function public.reverse_profit_share_credit(uuid, text) is
  'Admins only. Reverses a Profit-Sharing Credit with a linked reversal row (same run, period, '
  'member and amount; reason required; counted negatively). The original credit and the posted '
  'run never change. D9/D25: refused when the remaining credit balance is below the amount. D18: '
  'self_posted when the admin''s own member record is affected. Returns the reversal id.';

-- ---------------------------------------------------------------------------
-- Withdraw an approval (never posted) so a stale distribution can be recalculated
-- ---------------------------------------------------------------------------
create function public.supersede_approved_profit_share_run(p_run_id uuid, p_reason text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_reason text := case when p_reason ~ '[^[:space:]]' then btrim(p_reason, E' \t\r\n') end;
  v_r public.profit_share_runs%rowtype;
  v_p public.profit_sharing_periods%rowtype;
  v_self boolean;
begin
  if v_reason is null then
    raise exception 'withdrawing an approval requires a reason' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'the reason is at most 500 characters' using errcode = '22023';
  end if;
  select * into v_r from public.profit_share_runs r where r.id = p_run_id;
  if not found then
    raise exception 'profit-share run not found' using errcode = 'P0002';
  end if;
  -- Same lock order as approval / posting: period, then run.
  select * into v_p from public.profit_sharing_periods p where p.id = v_r.period_id for update;
  select * into v_r from public.profit_share_runs r where r.id = p_run_id for update;
  if v_r.status <> 'approved' or v_p.status <> 'approved' then
    raise exception 'only an approved, not yet posted distribution can be withdrawn: run % is % '
      '(posted distributions are corrected only with reverse_profit_share_credit)', v_r.run_no,
      v_r.status using errcode = '55000';
  end if;
  if exists (select 1 from public.profit_share_credits k where k.run_id = p_run_id) then
    raise exception 'run % has credits and cannot be withdrawn', v_r.run_no
      using errcode = '55000';
  end if;

  v_self := public.profit_share_self_approved(p_run_id, v_uid);
  perform set_config('app.profit_share_supersede', p_run_id::text, true);
  update public.profit_share_runs r
     set status = 'superseded', superseded_at = now(), superseded_by = v_uid,
         supersede_reason = left(v_reason, 500), supersede_self_approved = v_self
   where r.id = p_run_id;
  update public.profit_sharing_periods p set status = 'reserve_approved' where p.id = v_r.period_id;
  perform set_config('app.profit_share_supersede', '', true);
  return v_self;
end;
$$;

comment on function public.supersede_approved_profit_share_run(uuid, text) is
  'Admins only. "Withdraw approval & recalculate": an approved, never-posted run → superseded '
  '(kept permanently with its lines, approval details, who / when / reason) and its period → '
  'reserve_approved so the shares can be recalculated and approved again. Reason required. '
  'D18: returns / records supersede_self_approved when the admin''s own member record had a '
  'share > 0. Posted runs can never be superseded.';

-- ---------------------------------------------------------------------------
-- Member view: my profit share (read-only, own rows only)
-- ---------------------------------------------------------------------------
create function public.my_profit_share_credits()
returns table (
  credit_id uuid,
  credit_code text,
  reverses_credit_id uuid,
  reason text,
  amount_centavos text,
  posted_on date,
  period_code text,
  period_name text,
  period_start date,
  period_end date,
  cutoff_date date,
  basis public.profit_basis,
  net_profit_centavos text,
  reserve_centavos text,
  distributable_centavos text,
  total_eligible text,
  eligible_amount text,
  weight text,
  raw_share text,
  rounding_adjustment_centavos text,
  final_share_centavos text
)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, k.credit_code, k.reverses_credit_id, k.reason, k.amount_centavos::text,
         k.posted_on, p.period_code, p.name, p.period_start, p.period_end, p.cutoff_date,
         r.basis, r.net_profit_centavos::text, r.reserve_centavos::text,
         r.distributable_centavos::text, r.total_eligible::text, l.eligible_amount::text,
         l.weight::text, l.raw_share::text, l.rounding_adjustment_centavos::text,
         l.final_share_centavos::text
    from public.profit_share_credits k
    join public.profit_share_runs r on r.id = k.run_id
    join public.profit_sharing_periods p on p.id = k.period_id
    join public.profit_share_lines l on l.run_id = k.run_id and l.member_id = k.member_id
   where k.member_id = public.current_member_id()
     and public.current_member_id() is not null
   order by k.posted_at desc, k.credit_code desc;
$$;

comment on function public.my_profit_share_credits() is
  'The caller''s own Profit-Sharing Credits and credit reversals (via profiles.member_id; none '
  'for an unlinked account) with the period and the D20 breakdown of their line. Read-only.';

-- ---------------------------------------------------------------------------
-- Row level security & privileges
-- ---------------------------------------------------------------------------
alter table public.profit_share_credits enable row level security;

create policy profit_share_credits_admin_select on public.profit_share_credits
  for select to authenticated
  using ((select public.is_admin()));
create policy profit_share_credits_member_select on public.profit_share_credits
  for select to authenticated
  using (member_id = (select public.current_member_id()));

revoke all on table public.profit_share_credits from public, anon, authenticated, service_role;
grant select on table public.profit_share_credits to authenticated;
revoke all on sequence public.profit_share_credit_code_seq
  from public, anon, authenticated, service_role;

revoke execute on function public.profit_share_posting_summary(uuid),
  public.post_profit_share_distribution(uuid, text),
  public.reverse_profit_share_credit(uuid, text),
  public.supersede_approved_profit_share_run(uuid, text),
  public.my_profit_share_credits()
  from public, anon, service_role;
grant execute on function public.profit_share_posting_summary(uuid),
  public.post_profit_share_distribution(uuid, text),
  public.reverse_profit_share_credit(uuid, text),
  public.supersede_approved_profit_share_run(uuid, text),
  public.my_profit_share_credits()
  to authenticated;

select audit.attach('public.profit_share_credits');
