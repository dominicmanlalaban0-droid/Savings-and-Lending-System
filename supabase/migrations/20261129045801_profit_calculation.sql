-- S32 · Profit-sharing calculation, preliminary report & approval (spec §4 M7; decisions D7,
-- D9, D13, D18, D20, D21, D22, D23). Posting of the approved shares is S33.
--
--   * public.eligible_contribution(p_member, p_period) — admin-only; the member's eligible
--     contribution for the period's basis (D20), counted by txn_date ("booking date", D21):
--       savings_balance_at_cutoff (default) = Σ verified contributions − Σ verified withdrawals
--                       with txn_date ≤ cutoff; a reversal row counts with the opposite sign of its
--                       kind on ITS OWN date (D21: a reversal booked after the cutoff does not
--                       restate the cutoff balance); adjustments (S18) are a reversal + a new
--                       verified row, so they are netted the same way;
--       contributions_in_period = Σ verified contributions (net of contribution reversals) with
--                       period_start ≤ txn_date ≤ cutoff; withdrawals do not reduce it;
--       average_daily_balance = Σ over every day d in [period_start, cutoff] of the savings
--                       balance at the end of d, ÷ the number of days N. The numerator ("units",
--                       integer centavo-days) is exact; the amount is shown rounded half-up at 30
--                       decimals, but weights and shares use the exact integer units (N cancels).
--     Only rows of kind 'contribution' / 'withdrawal' are read (explicit whitelist). D23:
--     Profit-Sharing Credits are posted in S33 as their own record (planned table
--     public.profit_share_credits, never a contribution kind) — they are never read here, so they
--     can never enter an eligible base; any future contribution kind is excluded by the whitelist.
--     Pending / rejected rows count zero. Late-posted contributions (D22) count by their txn_date:
--     a recalculation picks them up; an approved run never changes.
--   * public.profit_share_runs / public.profit_share_lines — one run per calculation (run_no 1, 2,
--     … per period). At most one non-superseded run per period. A run is 'preliminary' until it is
--     approved; recalculating (or changing an override) supersedes it — superseded runs are kept
--     for ever. Lines snapshot member code / name / status at cutoff, the eligibility outcome and
--     reasons, exact eligible amount + units, exact weight and raw share (30 decimals), the
--     largest-remainder floor / remainder / 0-or-1 rounding adjustment and the final share.
--     Lines are insert-only (no UPDATE ever); runs change only preliminary → superseded and
--     preliminary → approved; approved and superseded runs are immutable for every role, the table
--     owner included (BEFORE triggers). No DELETE / TRUNCATE. A deferred constraint trigger
--     re-verifies every new run at commit (Σ final = distributable, Σ adjustments = distributable
--     − Σ floors, floors = ⌊D·u/U⌋, adjustments follow the largest remainder with the lowest member
--     code on ties, totals match the lines, one line per member, units recomputed from the books).
--   * D24: approval and posting are separate. approve_profit_share_run only marks the run and the
--     period approved ("Approved – Ready to Post"); it writes no ledger, contribution or credit
--     row. Posting is S33, after an explicit "Post Distribution" confirmation.
--   * public.calculate_profit_shares(p_period, p_notes) — admin-only. Period must be
--     reserve_approved, or calculated with no approved run. Evaluates eligibility for EVERY member
--     (ineligible members are listed with their reasons and excluded from the pool):
--       require_active  — status at the END of the cutoff day (Asia/Manila), reconstructed from the
--                         append-only audit log (last public.members audit row at or before that
--                         instant); if the member has no audit row by then (record created later,
--                         e.g. back-filled), the current status is used. Documented choice.
--       joined_before   — date_joined must be strictly before the configured date;
--       min_eligible    — eligible amount ≥ min_eligible_centavos (default 1 ⇒ amount > 0);
--       eligible amount must be > 0 in every case.
--     Admin overrides from the current preliminary run are carried over. Shares: D7/D20
--     largest remainder over exact integers — floor_i = ⌊D·u_i/U⌋, remainder r_i = D·u_i mod U,
--     the D − Σ floor leftover centavos go one each to the largest r_i, ties → lowest member code
--     (C collation). Never an equal split: weights are the eligible contributions. Writes a new
--     preliminary run (the previous preliminary → superseded) and sets the period 'calculated'.
--     Total eligible = 0 → error "no eligible members".
--   * public.set_profit_share_override(p_run, p_member, p_action, p_reason) — admin-only, on the
--     current preliminary run; p_action include | exclude | clear, reason required. Recalculates
--     immediately (new preliminary run carrying every override) and returns the new run id.
--     include lifts the active / joined-before / minimum rules but never makes a member with no
--     eligible contribution eligible.
--   * public.approve_profit_share_run(p_run) — admin-only; the current preliminary run of a
--     calculated period → approved, period → approved (in one transaction). Period and run are
--     locked FOR UPDATE and every member is re-evaluated (member set, exact units, status at
--     cutoff, minimum, joined-before, overrides); any difference from the run's lines refuses
--     with "books changed since calculation — recalculate first". D18: self_approved is
--     set (and re-derived by the trigger, so it cannot be forged) when the approving admin's
--     linked member record has a final share > 0. Returns self_approved.
--   * profit_sharing_periods_before_update is replaced to admit exactly reserve_approved →
--     calculated (a preliminary run created in this transaction) and calculated → approved (a run
--     approved in this transaction), with every configuration and stage field unchanged.
--   * profit_period_has_shares (S31 hook) now reports preliminary / approved runs.
--   * RLS admin-only on both tables (members read their own share from S33); no API writes;
--     audited (audit.attach).

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
-- p_num / p_den rounded half-up (D7) at 30 decimal places, trailing zeros trimmed.
create function public.profit_ratio(p_num numeric, p_den numeric)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select trim_scale(public.round_half_up(p_num * 1e30, p_den) * 1e-30);
$$;

-- Number of days the basis divides by: N = cutoff − start + 1 for average_daily_balance, else 1.
create function public.profit_basis_days(
  p_basis public.profit_basis, p_start date, p_cutoff date
)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when p_basis = 'average_daily_balance' then (p_cutoff - p_start) + 1 else 1 end;
$$;

-- Exact integer "units" of a member's eligible contribution: centavos (balance / contributions
-- bases) or centavo-days (average daily balance). eligible amount = units / profit_basis_days.
create function public.profit_eligible_units(
  p_member uuid, p_basis public.profit_basis, p_start date, p_cutoff date
)
returns numeric
language sql
stable
set search_path = ''
as $$
  with c as (
    select c.amount_centavos::numeric
             * case c.kind when 'contribution' then 1 else -1 end
             * case when c.reverses_contribution_id is null then 1 else -1 end as signed_amt,
           c.kind,
           c.txn_date
      from public.contributions c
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

-- Status of a member at the end of p_date (Asia/Manila), from the append-only audit log; the
-- current status when no audit row exists by then.
create function public.member_status_at(p_member uuid, p_date date)
returns public.member_status
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select (a.new_data ->> 'status')::public.member_status
       from public.audit_logs a
      where a.table_name = 'public.members'
        and a.record_id = p_member::text
        and a.action in ('INSERT', 'UPDATE')
        and a.new_data ? 'status'
        and a.occurred_at < ((p_date + 1)::timestamp at time zone 'Asia/Manila')
      order by a.occurred_at desc, a.id desc
      limit 1),
    (select m.status from public.members m where m.id = p_member));
$$;

revoke execute on function public.profit_ratio(numeric, numeric),
  public.profit_basis_days(public.profit_basis, date, date),
  public.profit_eligible_units(uuid, public.profit_basis, date, date),
  public.member_status_at(uuid, date)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- eligible_contribution (admin RPC)
-- ---------------------------------------------------------------------------
create function public.eligible_contribution(p_member uuid, p_period uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_p public.profit_sharing_periods%rowtype;
begin
  if not public.is_admin() then
    raise exception 'only administrators can compute eligible contributions'
      using errcode = '42501';
  end if;
  if p_member is null or p_period is null then
    raise exception 'member and period are required' using errcode = '22004';
  end if;
  select * into v_p from public.profit_sharing_periods where id = p_period;
  if not found then
    raise exception 'profit period not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.members m where m.id = p_member) then
    raise exception 'member not found' using errcode = 'P0002';
  end if;
  return public.profit_ratio(
    public.profit_eligible_units(p_member, v_p.basis, v_p.period_start, v_p.cutoff_date),
    public.profit_basis_days(v_p.basis, v_p.period_start, v_p.cutoff_date));
end;
$$;

comment on function public.eligible_contribution(uuid, uuid) is
  'Admins only. D20 eligible contribution of a member for the period basis, by txn_date, '
  'verified rows only, net of reversals (on their own date) and withdrawals (balance bases); '
  'Profit-Sharing Credits (D23) excluded. average_daily_balance is shown at 30 decimals; shares '
  'use the exact integer centavo-days. Exact numeric (read as text).';

-- ---------------------------------------------------------------------------
-- profit_share_runs
-- ---------------------------------------------------------------------------
create table public.profit_share_runs (
  id uuid primary key default gen_random_uuid(),
  period_id uuid not null references public.profit_sharing_periods (id) on delete restrict,
  run_no integer not null constraint profit_share_runs_run_no_positive check (run_no >= 1),
  status text not null default 'preliminary'
    constraint profit_share_runs_status
      check (status in ('preliminary', 'approved', 'superseded')),
  basis public.profit_basis not null,
  -- Snapshot: eligibility rules, period dates, basis days, status source.
  rules jsonb not null,
  basis_days integer not null constraint profit_share_runs_basis_days check (basis_days >= 1),
  net_profit_centavos bigint not null,
  reserve_centavos bigint not null constraint profit_share_runs_reserve check (reserve_centavos >= 0),
  distributable_centavos bigint not null,
  -- Σ eligible amounts (exact for the centavo bases; 30 decimals for average_daily_balance).
  total_eligible numeric not null,
  -- Σ exact integer units of the eligible members (U).
  total_eligible_units numeric not null,
  eligible_count integer not null,
  member_count integer not null,
  calculated_by uuid not null references public.profiles (id) on delete restrict,
  calculated_at timestamptz not null default now(),
  approved_by uuid null references public.profiles (id) on delete restrict,
  approved_at timestamptz null,
  -- D18: the approving admin's own member record receives a share > 0.
  self_approved boolean not null default false,
  superseded_at timestamptz null,
  notes text null
    constraint profit_share_runs_notes_valid
      check (notes is null or (notes ~ '[^[:space:]]' and char_length(notes) <= 500)),

  constraint profit_share_runs_period_run_no unique (period_id, run_no),
  constraint profit_share_runs_amounts check (
    distributable_centavos >= 0
    and distributable_centavos = net_profit_centavos - reserve_centavos
    and total_eligible > 0 and total_eligible_units > 0
    and total_eligible_units = trunc(total_eligible_units)
    and eligible_count >= 1 and member_count >= eligible_count
  ),
  constraint profit_share_runs_decision check (
    case status
      when 'preliminary' then
        approved_by is null and approved_at is null and not self_approved
        and superseded_at is null
      when 'approved' then
        approved_by is not null and approved_at is not null and superseded_at is null
      else
        approved_by is null and approved_at is null and not self_approved
        and superseded_at is not null
    end
  )
);

-- At most one live (preliminary or approved) run per period.
create unique index profit_share_runs_one_live
  on public.profit_share_runs (period_id) where status <> 'superseded';
create index profit_share_runs_calculated_by_idx on public.profit_share_runs (calculated_by);
create index profit_share_runs_approved_by_idx on public.profit_share_runs (approved_by);

comment on table public.profit_share_runs is
  'Profit-sharing calculations (spec M7, D20). preliminary → approved | superseded; approved and '
  'superseded runs are immutable for every role; never deleted. Write only via '
  'calculate_profit_shares / set_profit_share_override / approve_profit_share_run.';

-- ---------------------------------------------------------------------------
-- profit_share_lines
-- ---------------------------------------------------------------------------
create table public.profit_share_lines (
  run_id uuid not null references public.profit_share_runs (id) on delete restrict,
  member_id uuid not null references public.members (id) on delete restrict,
  member_code text not null,
  member_name text not null,
  date_joined date not null,
  status_at_cutoff public.member_status not null,
  eligibility_status text not null
    constraint profit_share_lines_eligibility check (eligibility_status in ('eligible', 'ineligible')),
  ineligibility_reason text null,
  -- Eligible amount (centavos; average_daily_balance at 30 decimals) and its exact integer units.
  eligible_amount numeric not null,
  eligible_units numeric not null,
  -- Exact ratios at 30 decimals (half-up): weight = u/U; raw_share = D·u/U.
  weight numeric not null,
  raw_share numeric not null,
  floor_share_centavos bigint not null,
  -- D·u mod U: the largest-remainder key (exact integer).
  share_remainder numeric not null,
  rounding_adjustment_centavos bigint not null
    constraint profit_share_lines_adjustment check (rounding_adjustment_centavos in (0, 1)),
  final_share_centavos bigint not null,
  admin_override text null
    constraint profit_share_lines_override check (admin_override in ('include', 'exclude')),
  override_reason text null,

  primary key (run_id, member_id),
  constraint profit_share_lines_reason check (
    (eligibility_status = 'eligible') = (ineligibility_reason is null)
  ),
  constraint profit_share_lines_override_reason check (
    (admin_override is null) = (override_reason is null)
    and (override_reason is null
      or (override_reason ~ '[^[:space:]]' and char_length(override_reason) <= 500))
  ),
  constraint profit_share_lines_units check (
    eligible_units = trunc(eligible_units) and share_remainder = trunc(share_remainder)
    and share_remainder >= 0
  ),
  constraint profit_share_lines_shares check (
    final_share_centavos = floor_share_centavos + rounding_adjustment_centavos
    and floor_share_centavos >= 0
    and case when eligibility_status = 'eligible' then
          eligible_units > 0 and weight > 0
        else
          weight = 0 and raw_share = 0 and floor_share_centavos = 0
          and share_remainder = 0 and rounding_adjustment_centavos = 0
        end
  )
);

create index profit_share_lines_member_idx on public.profit_share_lines (member_id);

comment on table public.profit_share_lines is
  'Per-member lines of a profit-sharing run (D20 report columns). Insert-only, written with '
  'their run; never updated or deleted.';

-- ---------------------------------------------------------------------------
-- Guards (BEFORE triggers fire for every role, including the table owner)
-- ---------------------------------------------------------------------------
create function public.profit_share_self_approved(p_run uuid, p_actor uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.profit_share_lines l
     where l.run_id = p_run
       and l.final_share_centavos > 0
       and public.profile_is_borrower(p_actor, l.member_id));
$$;

create function public.profit_share_runs_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_p public.profit_sharing_periods%rowtype;
begin
  select * into v_p from public.profit_sharing_periods where id = new.period_id;
  if coalesce(current_setting('app.profit_share_build', true), '') <> new.period_id::text
     or new.status <> 'preliminary'
     or new.calculated_at <> now()
     or v_p.status not in ('reserve_approved', 'calculated')
     or new.basis <> v_p.basis
     or new.net_profit_centavos::numeric <> v_p.approved_net_profit_centavos
     or new.reserve_centavos::numeric <> v_p.approved_reserve_centavos
     or new.distributable_centavos::numeric <> v_p.distributable_profit_centavos
     or new.basis_days <> public.profit_basis_days(v_p.basis, v_p.period_start, v_p.cutoff_date)
     or new.run_no <> coalesce((select max(r.run_no) from public.profit_share_runs r
                                 where r.period_id = new.period_id), 0) + 1
     or exists (select 1 from public.profit_share_runs r
                 where r.period_id = new.period_id and r.status = 'approved') then
    raise exception 'profit-share runs are created only by calculate_profit_shares() for a '
      'period with an approved reserve and no approved run' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger profit_share_runs_before_insert
  before insert on public.profit_share_runs
  for each row execute function public.profit_share_runs_before_insert();

create function public.profit_share_runs_before_update()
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
  raise exception 'profit-share run % of this period is % and cannot be changed', old.run_no,
    old.status using errcode = '42501';
end;
$$;

create trigger profit_share_runs_before_update
  before update on public.profit_share_runs
  for each row execute function public.profit_share_runs_before_update();

create function public.profit_share_lines_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profit_share_runs r
     where r.id = new.run_id
       and r.status = 'preliminary'
       and r.calculated_at = now()
       and coalesce(current_setting('app.profit_share_build', true), '') = r.period_id::text
  ) then
    raise exception 'profit-share lines are written only with their run by '
      'calculate_profit_shares()' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger profit_share_lines_before_insert
  before insert on public.profit_share_lines
  for each row execute function public.profit_share_lines_before_insert();

create function public.profit_share_lines_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'profit-share lines are immutable: % is not allowed', tg_op
    using errcode = '42501';
end;
$$;

create trigger profit_share_lines_no_update
  before update on public.profit_share_lines
  for each row execute function public.profit_share_lines_immutable();
create trigger profit_share_lines_no_delete
  before delete on public.profit_share_lines
  for each row execute function public.profit_periods_prevent_delete();
create trigger profit_share_lines_no_truncate
  before truncate on public.profit_share_lines
  for each statement execute function public.profit_periods_prevent_delete();
create trigger profit_share_runs_no_delete
  before delete on public.profit_share_runs
  for each row execute function public.profit_periods_prevent_delete();
create trigger profit_share_runs_no_truncate
  before truncate on public.profit_share_runs
  for each statement execute function public.profit_periods_prevent_delete();

-- At commit: the run and its lines satisfy the D7/D20 allocation exactly.
create function public.profit_share_runs_verify()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_r public.profit_share_runs%rowtype;
  v_ok boolean;
begin
  select * into v_r from public.profit_share_runs where id = new.id;
  with l as (
    select * from public.profit_share_lines where run_id = v_r.id
  ), e as (
    select * from l where eligibility_status = 'eligible'
  )
  select
    (select count(*) from l) = v_r.member_count
    and (select count(*) from e) = v_r.eligible_count
    and (select coalesce(sum(units.u), 0) from (select eligible_units as u from e) units)
        = v_r.total_eligible_units
    and (select coalesce(sum(final_share_centavos), 0) from l) = v_r.distributable_centavos
    and (select coalesce(sum(rounding_adjustment_centavos), 0) from l)
        = v_r.distributable_centavos - (select coalesce(sum(floor_share_centavos), 0) from l)
    and not exists (
      select 1 from e
       where floor_share_centavos::numeric
               <> div(v_r.distributable_centavos::numeric * eligible_units, v_r.total_eligible_units)
          or share_remainder
               <> mod(v_r.distributable_centavos::numeric * eligible_units, v_r.total_eligible_units)
          or weight <> public.profit_ratio(eligible_units, v_r.total_eligible_units)
          or raw_share <> public.profit_ratio(v_r.distributable_centavos::numeric * eligible_units,
                                               v_r.total_eligible_units)
    )
    and not exists (
      select 1 from l
       where eligible_amount <> public.profit_ratio(eligible_units, v_r.basis_days)
    )
    -- one line per member, each with the units recomputed from the books
    and v_r.member_count = (select count(*) from public.members)
    and not exists (
      select 1 from l
       where l.eligible_units <> public.profit_eligible_units(l.member_id, v_r.basis,
               (v_r.rules ->> 'period_start')::date, (v_r.rules ->> 'cutoff_date')::date)
    )
    -- largest remainder: no unadjusted line outranks an adjusted one (ties → lowest code)
    and not exists (
      select 1 from e x join e y on true
       where x.rounding_adjustment_centavos = 1 and y.rounding_adjustment_centavos = 0
         and (y.share_remainder > x.share_remainder
              or (y.share_remainder = x.share_remainder
                  and (y.member_code collate "C") < (x.member_code collate "C")))
    )
    into v_ok;
  if not coalesce(v_ok, false) then
    raise exception 'profit-share run % does not reconcile (Σ shares, rounding or totals)',
      v_r.run_no using errcode = '23514';
  end if;
  return null;
end;
$$;

create constraint trigger profit_share_runs_verify
  after insert on public.profit_share_runs
  deferrable initially deferred
  for each row execute function public.profit_share_runs_verify();

-- ---------------------------------------------------------------------------
-- Period workflow trigger (replaces S31's; same rules plus the S32 transitions)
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
         where r.period_id = old.id and r.status = 'approved' and r.approved_at = now())) then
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

-- S31 hook: shares exist once a preliminary or approved run exists (Option B is then refused).
create or replace function public.profit_period_has_shares(p_period_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.profit_share_runs r
     where r.period_id = p_period_id and r.status in ('preliminary', 'approved'));
$$;

revoke execute on function public.profit_share_self_approved(uuid, uuid),
  public.profit_share_runs_before_insert(),
  public.profit_share_runs_before_update(),
  public.profit_share_lines_before_insert(),
  public.profit_share_lines_immutable(),
  public.profit_share_runs_verify(),
  public.profit_period_has_shares(uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Eligibility evaluation (internal): one jsonb object per member, ordered by member code (C):
-- member_id, member_code, member_name, date_joined, status_at_cutoff, eligible_units,
-- admin_override, override_reason, reasons, eligibility_status, ineligibility_reason.
-- Shared by the calculation and by the staleness check at approval.
-- ---------------------------------------------------------------------------
create function public.profit_share_evaluate(p_period_id uuid, p_overrides jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_p public.profit_sharing_periods%rowtype;
  v_days integer;
  v_min numeric;
  v_jb date;
  v_active boolean;
  v_rows jsonb;
begin
  select * into v_p from public.profit_sharing_periods where id = p_period_id;
  v_days := public.profit_basis_days(v_p.basis, v_p.period_start, v_p.cutoff_date);
  v_min := (v_p.eligibility_rules ->> 'min_eligible_centavos')::numeric;
  v_jb := (v_p.eligibility_rules ->> 'joined_before')::date;
  v_active := (v_p.eligibility_rules ->> 'require_active')::boolean;
  select jsonb_agg(to_jsonb(x) order by x.member_code collate "C")
    into v_rows
    from (
      select m.*,
             case when cardinality(m.reasons) = 0 then 'eligible' else 'ineligible' end
               as eligibility_status,
             nullif(array_to_string(m.reasons, '; '), '') as ineligibility_reason
        from (
          select b.*,
                 array_remove(array[
                   case when b.admin_override = 'exclude'
                        then 'Excluded by administrator: ' || b.override_reason end,
                   case when b.admin_override is distinct from 'include' and v_active
                             and b.status_at_cutoff <> 'active'
                        then 'Not active at cutoff (' || b.status_at_cutoff::text || ')' end,
                   case when b.admin_override is distinct from 'include' and v_jb is not null
                             and b.date_joined >= v_jb
                        then 'Joined ' || to_char(b.date_joined, 'YYYY-MM-DD') || ', not before '
                             || to_char(v_jb, 'YYYY-MM-DD') end,
                   case when b.eligible_units <= 0 then 'No eligible contribution' end,
                   case when b.admin_override is distinct from 'include' and b.eligible_units > 0
                             and b.eligible_units < v_min * v_days
                        then 'Below the minimum eligible amount ('
                             || to_char(v_min / 100, 'FM999,999,999,999,999,990.00') || ')' end
                 ], null) as reasons
            from (
              select mm.id as member_id, mm.member_code, mm.full_name as member_name,
                     mm.date_joined,
                     public.member_status_at(mm.id, v_p.cutoff_date) as status_at_cutoff,
                     public.profit_eligible_units(mm.id, v_p.basis, v_p.period_start,
                                                  v_p.cutoff_date) as eligible_units,
                     p_overrides -> mm.id::text ->> 'action' as admin_override,
                     p_overrides -> mm.id::text ->> 'reason' as override_reason
                from public.members mm
            ) b
        ) m
    ) x;
  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

-- True iff the run's lines still match the books: same member set, same exact units, same
-- eligibility outcome and reasons (status at cutoff, minimum, joined-before, overrides).
create function public.profit_share_run_is_current(p_run uuid)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_r public.profit_share_runs%rowtype;
  v_overrides jsonb;
  v_rows jsonb;
begin
  select * into v_r from public.profit_share_runs where id = p_run;
  select coalesce(jsonb_object_agg(l.member_id::text, jsonb_build_object(
           'action', l.admin_override, 'reason', l.override_reason)), '{}'::jsonb)
    into v_overrides
    from public.profit_share_lines l
   where l.run_id = p_run and l.admin_override is not null;
  v_rows := public.profit_share_evaluate(v_r.period_id, v_overrides);
  return not exists (
    select 1
      from jsonb_to_recordset(v_rows) as e(member_id uuid, eligible_units numeric,
             eligibility_status text, ineligibility_reason text)
      full join (select * from public.profit_share_lines where run_id = p_run) l
        on l.member_id = e.member_id
     where e.member_id is null or l.member_id is null
        or e.eligible_units <> l.eligible_units
        or e.eligibility_status <> l.eligibility_status
        or e.ineligibility_reason is distinct from l.ineligibility_reason);
end;
$$;

revoke execute on function public.profit_share_evaluate(uuid, jsonb),
  public.profit_share_run_is_current(uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Calculation (internal): builds a new preliminary run from the period and the overrides
-- p_overrides = { "<member uuid>": { "action": "include" | "exclude", "reason": "…" }, … }
-- The caller holds the period row lock and has checked the period status.
-- ---------------------------------------------------------------------------
create function public.profit_share_build(
  p_period_id uuid, p_actor uuid, p_overrides jsonb, p_notes text
)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_p public.profit_sharing_periods%rowtype;
  v_days integer;
  v_d numeric;
  v_rows jsonb;
  v_lines jsonb;
  v_u numeric;
  v_eligible integer;
  v_members integer;
  v_total_amount numeric;
  v_sum numeric;
  v_run uuid := gen_random_uuid();
begin
  select * into v_p from public.profit_sharing_periods where id = p_period_id;
  v_days := public.profit_basis_days(v_p.basis, v_p.period_start, v_p.cutoff_date);
  v_d := v_p.distributable_profit_centavos;

  -- 1) Every member: snapshot, status at cutoff, exact units, eligibility with all reasons.
  v_rows := public.profit_share_evaluate(p_period_id, p_overrides);

  select count(*),
         count(*) filter (where r.eligibility_status = 'eligible'),
         coalesce(sum(r.eligible_units) filter (where r.eligibility_status = 'eligible'), 0)
    into v_members, v_eligible, v_u
    from jsonb_to_recordset(coalesce(v_rows, '[]'::jsonb))
         as r(eligibility_status text, eligible_units numeric);
  if v_u <= 0 then
    raise exception 'no eligible members: the total eligible contribution of % is zero',
      v_p.period_code using errcode = '55000';
  end if;

  -- 2) Largest remainder over exact integers: floor = ⌊D·u/U⌋, remainder = D·u mod U; the
  --    leftover centavos go to the largest remainders, ties → lowest member code.
  with r as (
    select x.*,
           case when x.eligibility_status = 'eligible' then div(v_d * x.eligible_units, v_u)
                else 0 end as fl,
           case when x.eligibility_status = 'eligible' then mod(v_d * x.eligible_units, v_u)
                else 0 end as rem
      from jsonb_to_recordset(v_rows) as x(
        member_id uuid, member_code text, member_name text, date_joined date,
        status_at_cutoff public.member_status, eligible_units numeric, admin_override text,
        override_reason text, eligibility_status text, ineligibility_reason text)
  ), k as (
    select v_d - sum(r.fl) as leftover from r
  ), o as (
    select r.*,
           row_number() over (partition by r.eligibility_status
                              order by r.rem desc, r.member_code collate "C") as rn
      from r
  )
  select jsonb_agg(jsonb_build_object(
           'member_id', o.member_id,
           'member_code', o.member_code,
           'member_name', o.member_name,
           'date_joined', o.date_joined,
           'status_at_cutoff', o.status_at_cutoff,
           'eligibility_status', o.eligibility_status,
           'ineligibility_reason', o.ineligibility_reason,
           'eligible_amount', public.profit_ratio(o.eligible_units, v_days),
           'eligible_units', o.eligible_units,
           'weight', case when o.eligibility_status = 'eligible'
                          then public.profit_ratio(o.eligible_units, v_u) else 0 end,
           'raw_share', case when o.eligibility_status = 'eligible'
                             then public.profit_ratio(v_d * o.eligible_units, v_u) else 0 end,
           'floor_share_centavos', o.fl,
           'share_remainder', o.rem,
           'rounding_adjustment_centavos',
             case when o.eligibility_status = 'eligible' and o.rn <= k.leftover then 1 else 0 end,
           'final_share_centavos',
             o.fl + case when o.eligibility_status = 'eligible' and o.rn <= k.leftover
                         then 1 else 0 end,
           'admin_override', o.admin_override,
           'override_reason', o.override_reason
         ) order by o.member_code collate "C")
    into v_lines
    from o cross join k;

  select coalesce(sum(l.final_share_centavos), 0),
         coalesce(sum(l.eligible_amount) filter (where l.eligibility_status = 'eligible'), 0)
    into v_sum, v_total_amount
    from jsonb_to_recordset(v_lines)
         as l(final_share_centavos numeric, eligible_amount numeric, eligibility_status text);
  if v_sum <> v_d then
    raise exception 'internal error: shares (%) do not sum to the distributable profit (%)',
      v_sum, v_d using errcode = 'XX000';
  end if;

  -- 3) Supersede the current preliminary run, write the new run and its lines.
  perform set_config('app.profit_share_build', p_period_id::text, true);
  update public.profit_share_runs
     set status = 'superseded', superseded_at = now()
   where period_id = p_period_id and status = 'preliminary';

  insert into public.profit_share_runs (
    id, period_id, run_no, status, basis, rules, basis_days, net_profit_centavos,
    reserve_centavos, distributable_centavos, total_eligible, total_eligible_units,
    eligible_count, member_count, calculated_by, notes
  ) values (
    v_run, p_period_id,
    coalesce((select max(r.run_no) from public.profit_share_runs r
               where r.period_id = p_period_id), 0) + 1,
    'preliminary', v_p.basis,
    jsonb_build_object(
      'eligibility_rules', v_p.eligibility_rules,
      'period_start', v_p.period_start,
      'period_end', v_p.period_end,
      'cutoff_date', v_p.cutoff_date,
      'calculation_date', v_p.calculation_date,
      'basis', v_p.basis,
      'basis_days', v_days,
      'status_source', 'audit_log_at_end_of_cutoff_day_else_current',
      'tie_break', 'largest_remainder_then_lowest_member_code'),
    v_days, v_p.approved_net_profit_centavos, v_p.approved_reserve_centavos, v_d,
    trim_scale(v_total_amount), v_u, v_eligible, v_members, p_actor,
    case when p_notes ~ '[^[:space:]]' then left(btrim(p_notes, E' \t\r\n'), 500) end
  );

  insert into public.profit_share_lines (
    run_id, member_id, member_code, member_name, date_joined, status_at_cutoff,
    eligibility_status, ineligibility_reason, eligible_amount, eligible_units, weight, raw_share,
    floor_share_centavos, share_remainder, rounding_adjustment_centavos, final_share_centavos,
    admin_override, override_reason
  )
  select v_run, l.member_id, l.member_code, l.member_name, l.date_joined, l.status_at_cutoff,
         l.eligibility_status, l.ineligibility_reason, l.eligible_amount, l.eligible_units,
         l.weight, l.raw_share, l.floor_share_centavos, l.share_remainder,
         l.rounding_adjustment_centavos, l.final_share_centavos, l.admin_override,
         l.override_reason
    from jsonb_to_recordset(v_lines) as l(
      member_id uuid, member_code text, member_name text, date_joined date,
      status_at_cutoff public.member_status, eligibility_status text,
      ineligibility_reason text, eligible_amount numeric, eligible_units numeric, weight numeric,
      raw_share numeric, floor_share_centavos bigint, share_remainder numeric,
      rounding_adjustment_centavos bigint, final_share_centavos bigint, admin_override text,
      override_reason text);

  if v_p.status = 'reserve_approved' then
    update public.profit_sharing_periods set status = 'calculated' where id = p_period_id;
  end if;
  perform set_config('app.profit_share_build', '', true);
  return v_run;
end;
$$;

revoke execute on function public.profit_share_build(uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;

-- Locks the period and checks it can be (re)calculated.
create function public.profit_share_lock_period(p_period_id uuid)
returns public.profit_sharing_periods
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_p public.profit_sharing_periods%rowtype;
begin
  select * into v_p from public.profit_sharing_periods where id = p_period_id for update;
  if not found then
    raise exception 'profit period not found' using errcode = 'P0002';
  end if;
  if v_p.status not in ('reserve_approved', 'calculated') or exists (
    select 1 from public.profit_share_runs r
     where r.period_id = p_period_id and r.status = 'approved'
  ) then
    raise exception 'profit period % is % : shares are calculated after the reserve is approved '
      'and before the final approval', v_p.period_code, v_p.status using errcode = '55000';
  end if;
  return v_p;
end;
$$;

revoke execute on function public.profit_share_lock_period(uuid)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Admin RPCs
-- ---------------------------------------------------------------------------
create function public.calculate_profit_shares(p_period uuid, p_notes text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_overrides jsonb;
begin
  perform public.profit_share_lock_period(p_period);
  if char_length(p_notes) > 500 then
    raise exception 'notes are at most 500 characters' using errcode = '22023';
  end if;
  -- Carry the overrides of the current preliminary run.
  select coalesce(jsonb_object_agg(l.member_id::text, jsonb_build_object(
           'action', l.admin_override, 'reason', l.override_reason)), '{}'::jsonb)
    into v_overrides
    from public.profit_share_runs r
    join public.profit_share_lines l on l.run_id = r.id
   where r.period_id = p_period and r.status = 'preliminary' and l.admin_override is not null;
  return public.profit_share_build(p_period, v_uid, v_overrides, p_notes);
end;
$$;

comment on function public.calculate_profit_shares(uuid, text) is
  'Admins only. Calculates (or re-calculates) the member shares of a reserve-approved period '
  '(D20): eligibility per the period rules (status at cutoff from the audit log), eligible '
  'contributions per basis, exact weights, largest-remainder shares (ties → lowest member code) '
  'summing exactly to the distributable profit. Carries the overrides of the current preliminary '
  'run, supersedes it and returns the new preliminary run id; period → calculated.';

create function public.set_profit_share_override(
  p_run uuid, p_member uuid, p_action text, p_reason text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_reason text := case when p_reason ~ '[^[:space:]]' then btrim(p_reason, E' \t\r\n') end;
  v_r public.profit_share_runs%rowtype;
  v_l public.profit_share_lines%rowtype;
  v_overrides jsonb;
begin
  if p_action is null or p_action not in ('include', 'exclude', 'clear') then
    raise exception 'action must be include, exclude or clear' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'an override requires a reason' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'the override reason is at most 500 characters' using errcode = '22023';
  end if;
  select * into v_r from public.profit_share_runs where id = p_run;
  if not found then
    raise exception 'profit-share run not found' using errcode = 'P0002';
  end if;
  perform public.profit_share_lock_period(v_r.period_id);
  select * into v_r from public.profit_share_runs where id = p_run for update;
  if v_r.status <> 'preliminary' then
    raise exception 'run % is % : overrides apply to the current preliminary run only',
      v_r.run_no, v_r.status using errcode = '55000';
  end if;
  select * into v_l from public.profit_share_lines where run_id = p_run and member_id = p_member;
  if not found then
    raise exception 'the member is not part of this run' using errcode = 'P0002';
  end if;
  if p_action = 'include' and v_l.eligible_units <= 0 then
    raise exception 'member % has no eligible contribution and cannot be included',
      v_l.member_code using errcode = '22023';
  end if;
  if p_action = 'clear' and v_l.admin_override is null then
    raise exception 'member % has no override to clear', v_l.member_code using errcode = '22023';
  end if;
  if p_action = v_l.admin_override then
    raise exception 'member % is already %d', v_l.member_code, p_action using errcode = '22023';
  end if;

  select coalesce(jsonb_object_agg(l.member_id::text, jsonb_build_object(
           'action', l.admin_override, 'reason', l.override_reason)), '{}'::jsonb)
    into v_overrides
    from public.profit_share_lines l
   where l.run_id = p_run and l.admin_override is not null and l.member_id <> p_member;
  if p_action <> 'clear' then
    v_overrides := v_overrides || jsonb_build_object(p_member::text,
      jsonb_build_object('action', p_action, 'reason', left(v_reason, 500)));
  end if;
  return public.profit_share_build(v_r.period_id, v_uid, v_overrides,
    left(case p_action when 'clear' then 'Override cleared for ' else 'Override ' || p_action
         || ' for ' end || v_l.member_code || ': ' || v_reason, 500));
end;
$$;

comment on function public.set_profit_share_override(uuid, uuid, text, text) is
  'Admins only. include / exclude / clear an eligibility override (reason required) on the '
  'current preliminary run; recalculates at once (new preliminary run carrying every override, '
  'the old one superseded) and returns the new run id. include never admits a member whose '
  'eligible contribution is not > 0.';

create function public.approve_profit_share_run(p_run uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_r public.profit_share_runs%rowtype;
  v_p public.profit_sharing_periods%rowtype;
  v_self boolean;
begin
  select * into v_r from public.profit_share_runs where id = p_run;
  if not found then
    raise exception 'profit-share run not found' using errcode = 'P0002';
  end if;
  select * into v_p from public.profit_sharing_periods where id = v_r.period_id for update;
  select * into v_r from public.profit_share_runs where id = p_run for update;
  if v_r.status <> 'preliminary' then
    raise exception 'run % is % : only the current preliminary run can be approved', v_r.run_no,
      v_r.status using errcode = '55000';
  end if;
  if v_p.status <> 'calculated'
     or v_p.distributable_profit_centavos <> v_r.distributable_centavos::numeric then
    raise exception 'profit period % is % : it cannot take a final approval', v_p.period_code,
      v_p.status using errcode = '55000';
  end if;

  -- Block contribution / member writes until this transaction ends, so the check below and the
  -- approval see the same books.
  lock table public.contributions, public.members in share mode;
  -- The books may have changed since the calculation (new / reversed contributions dated on or
  -- before the cutoff, status history, new members): never approve a stale run.
  if not public.profit_share_run_is_current(p_run) then
    raise exception 'books changed since calculation — recalculate first (run % of %)',
      v_r.run_no, v_p.period_code using errcode = '55000';
  end if;
  v_self := public.profit_share_self_approved(p_run, v_uid);
  perform set_config('app.profit_share_approve', p_run::text, true);
  update public.profit_share_runs
     set status = 'approved', approved_by = v_uid, approved_at = now(), self_approved = v_self
   where id = p_run;
  perform set_config('app.profit_share_approve', '', true);
  update public.profit_sharing_periods set status = 'approved' where id = v_r.period_id;
  return v_self;
end;
$$;

comment on function public.approve_profit_share_run(uuid) is
  'Admins only. Final approval (D20): the current preliminary run → approved and the period → '
  'approved, atomically; immutable afterwards. D18: returns / records self_approved when the '
  'approving admin''s own member record receives a share > 0. Posting is S33.';

-- ---------------------------------------------------------------------------
-- Row level security & privileges
-- ---------------------------------------------------------------------------
alter table public.profit_share_runs enable row level security;
alter table public.profit_share_lines enable row level security;

create policy profit_share_runs_admin_select on public.profit_share_runs
  for select to authenticated
  using ((select public.is_admin()));
create policy profit_share_lines_admin_select on public.profit_share_lines
  for select to authenticated
  using ((select public.is_admin()));

revoke all on table public.profit_share_runs, public.profit_share_lines
  from public, anon, authenticated, service_role;
grant select on table public.profit_share_runs, public.profit_share_lines to authenticated;

revoke execute on function public.eligible_contribution(uuid, uuid),
  public.calculate_profit_shares(uuid, text),
  public.set_profit_share_override(uuid, uuid, text, text),
  public.approve_profit_share_run(uuid)
  from public, anon, service_role;
grant execute on function public.eligible_contribution(uuid, uuid),
  public.calculate_profit_shares(uuid, text),
  public.set_profit_share_override(uuid, uuid, text, text),
  public.approve_profit_share_run(uuid)
  to authenticated;

select audit.attach('public.profit_share_runs');
select audit.attach('public.profit_share_lines');
