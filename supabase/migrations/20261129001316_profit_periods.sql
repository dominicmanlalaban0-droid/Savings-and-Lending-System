-- S31 · Financial periods & profit determination (spec §4 M7; decisions D6, D7, D18, D20, D21).
--
--   * public.profit_sharing_periods — one row per financial / profit-sharing period
--     (PP-2026 …; default Jan 1 – Dec 31 of a year). Periods never overlap (exclusion
--     constraint). Workflow (D20): draft → profit_approved → reserve_approved (S31); calculated →
--     approved → posted → closed are reserved for S32. Configuration (dates, basis, eligibility
--     rules) is editable only while draft. Stage fields are immutable once their stage is
--     approved — enforced by a BEFORE UPDATE trigger for every role including the table owner;
--     the only way to change a non-draft period is an approved profit_period_adjustments row
--     (applied inside approve_period_adjustment). No DELETE / TRUNCATE for any role.
--   * public.compute_net_profit(p_start, p_end) — admin-only, exact numeric (D6/D21):
--       loan_interest = Σ repayment_allocations.interest_paid_centavos of repayments paid_on in
--                       the period, minus the interest of repayments whose ledger receipt was
--                       reversed by a reversal row dated in the period (S23 forbids repayment
--                       reversals today, so this term is 0; it keeps D21 if that ever changes);
--       fee / penalty / other_income = Σ approved receipts dated in the period − their reversal
--                       rows dated in the period;
--       operating / bank_charge / other_expense = Σ approved disbursements − their reversals;
--       net_profit = income − expense.
--     Everything counts by its own booking date (a reversal hits the period it is dated in, not
--     the original's, D21). Pending / rejected rows count zero. Transfers, deposits, withdrawals,
--     contributions, loan releases, repayment principal and adjustment rows are excluded by type
--     (S27 advisory: adjustment rows may carry income categories — they are NOT profit).
--   * Admin RPCs (SECURITY DEFINER, search_path ''): create_profit_period,
--     update_profit_period_draft, approve_net_profit (snapshots the computed net profit; optional
--     override with a non-whitespace reason; only after the period has ended), approve_reserve
--     (fixed centavos ≤ net profit, or percent 0–100 rounded half-up to the centavo, D7;
--     distributable = approved net − reserve ≥ 0; a net loss cannot be distributed).
--   * public.profit_period_adjustments — explicit, authorized correction of a non-draft period
--     (D21): kind 'reopen' (back to draft, stage results withdrawn) or 'restatement' (new net
--     profit and/or reserve). Each row preserves the original values, the restated values and
--     the adjustment amount (Δ approved net profit, restatements only), who requested / approved
--     and when; self_approved flags an admin approving their own request (D18: a single admin may
--     do both). Minimal scope: only periods in profit_approved / reserve_approved can be adjusted
--     here; corrections after the S32 final approval / posting are S32 adjustment transactions.
--   * D22 late postings (accept and flag): a financial_transactions row that BECOMES APPROVED
--     (inserted approved, or pending → approved) while dated inside a non-draft period is
--     accepted and recorded in public.late_posted_transactions; pending / rejected rows never
--     are. Booking date = Manila date of approved_at. It is attributed to an OPEN period only:
--     the draft period containing the booking date, else the earliest later draft period, else
--     unassigned until such a period is created / edited / reopened (late_postings_assign()).
--     Attribution is sticky, so an approved snapshot never moves and nothing is counted twice;
--     compute_net_profit and compute_unassigned_late_profit share one rule (profit_lines), so
--     Σ periods + unassigned = all-time net. Option A (resolve_late_posting_current_period)
--     confirms an open target; Option B (resolve_late_posting_restate) attributes the item back
--     to its original period after a reopen adjustment. S32 hook: profit_period_has_shares().
--   * RLS admin-only on both tables (members see their own share from S33); no API writes;
--     audited (audit.attach).
--
-- Money: every amount is exact numeric centavos (integral, checked); |amount| ≤ 1e18.

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.profit_period_status as enum (
  'draft', 'profit_approved', 'reserve_approved', 'calculated', 'approved', 'posted', 'closed'
);

create type public.profit_reserve_mode as enum ('fixed', 'percent');

create type public.profit_basis as enum (
  'savings_balance_at_cutoff', 'contributions_in_period', 'average_daily_balance'
);

-- ---------------------------------------------------------------------------
-- Pure helpers (internal)
-- ---------------------------------------------------------------------------
-- Eligibility rules (D20): exactly the keys require_active (boolean), min_eligible_centavos
-- (integer ≥ 1) and joined_before (ISO date or null).
create function public.profit_eligibility_rules_valid(p_rules jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_rules is null or jsonb_typeof(p_rules) <> 'object' then
    return false;
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(p_rules) k)
     is distinct from array['joined_before', 'min_eligible_centavos', 'require_active'] then
    return false;
  end if;
  if jsonb_typeof(p_rules -> 'require_active') <> 'boolean' then
    return false;
  end if;
  if jsonb_typeof(p_rules -> 'min_eligible_centavos') <> 'number'
     or (p_rules ->> 'min_eligible_centavos') !~ '^[0-9]{1,18}$'
     or (p_rules ->> 'min_eligible_centavos')::numeric < 1 then
    return false;
  end if;
  if jsonb_typeof(p_rules -> 'joined_before') = 'null' then
    return true;
  end if;
  if jsonb_typeof(p_rules -> 'joined_before') <> 'string'
     or (p_rules ->> 'joined_before') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return false;
  end if;
  return to_char((p_rules ->> 'joined_before')::date, 'YYYY-MM-DD') = p_rules ->> 'joined_before';
exception
  when others then
    return false;
end;
$$;

-- Defaults merged with the caller's rules (unknown keys are left in, so validation refuses them).
create function public.profit_eligibility_rules_normalize(p_rules jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('require_active', true, 'min_eligible_centavos', 1,
                            'joined_before', null)
         || coalesce(p_rules, '{}'::jsonb);
$$;

-- The reserve for an approved net profit (D7). fixed: reserve_value is integer centavos text;
-- percent: reserve_value is a percentage 0–100 with ≤ 4 decimals, reserve = net × pct / 100
-- rounded half-up to the centavo. Returns null for any invalid input.
create function public.profit_reserve_amount(
  p_net numeric, p_mode public.profit_reserve_mode, p_value text
)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
declare
  v numeric;
begin
  if p_net is null or p_mode is null or p_value is null or p_net <> trunc(p_net) then
    return null;
  end if;
  if p_mode = 'fixed' then
    if p_value !~ '^[0-9]{1,19}$' then
      return null;
    end if;
    return p_value::numeric;
  end if;
  if p_value !~ '^[0-9]{1,3}(\.[0-9]{1,4})?$' then
    return null;
  end if;
  v := p_value::numeric;
  if v > 100 then
    return null;
  end if;
  return public.round_half_up(p_net * (v * 10000), 1000000);
end;
$$;

revoke execute on function public.profit_eligibility_rules_valid(jsonb),
  public.profit_eligibility_rules_normalize(jsonb),
  public.profit_reserve_amount(numeric, public.profit_reserve_mode, text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- profit_sharing_periods
-- ---------------------------------------------------------------------------
create table public.profit_sharing_periods (
  id uuid primary key default gen_random_uuid(),
  period_code text not null unique
    constraint profit_sharing_periods_code_format
      check (period_code ~ '^PP-[0-9]{4}(-[A-Z0-9]{1,8})?$'),
  name text not null
    constraint profit_sharing_periods_name_valid
      check (name ~ '[^[:space:]]' and char_length(name) <= 120),
  period_start date not null
    constraint profit_sharing_periods_start_sane check (period_start >= date '2000-01-01'),
  period_end date not null
    constraint profit_sharing_periods_end_sane check (period_end <= date '2999-12-31'),
  cutoff_date date not null,
  calculation_date date not null,
  status public.profit_period_status not null default 'draft',
  basis public.profit_basis not null default 'savings_balance_at_cutoff',
  eligibility_rules jsonb not null
    default '{"require_active": true, "min_eligible_centavos": 1, "joined_before": null}'::jsonb
    constraint profit_sharing_periods_rules_valid
      check (public.profit_eligibility_rules_valid(eligibility_rules)),

  -- Stage 1: net profit
  computed_net_profit_centavos numeric null,
  override_net_profit_centavos numeric null,
  override_reason text null,
  approved_net_profit_centavos numeric null,
  profit_approved_by uuid null references public.profiles (id) on delete restrict,
  profit_approved_at timestamptz null,

  -- Stage 2: reserve → distributable
  reserve_mode public.profit_reserve_mode null,
  reserve_value text null,
  approved_reserve_centavos numeric null,
  distributable_profit_centavos numeric null,
  reserve_approved_by uuid null references public.profiles (id) on delete restrict,
  reserve_approved_at timestamptz null,

  created_by uuid not null references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint profit_sharing_periods_dates check (period_end > period_start),
  constraint profit_sharing_periods_cutoff
    check (cutoff_date between period_start and period_end),
  constraint profit_sharing_periods_calculation_date check (calculation_date >= cutoff_date),
  constraint profit_sharing_periods_no_overlap
    exclude using gist (daterange(period_start, period_end, '[]') with &&),

  constraint profit_sharing_periods_amounts_integral check (
    (computed_net_profit_centavos is null
      or (computed_net_profit_centavos = trunc(computed_net_profit_centavos)
          and abs(computed_net_profit_centavos) <= 1e18))
    and (override_net_profit_centavos is null
      or (override_net_profit_centavos = trunc(override_net_profit_centavos)
          and abs(override_net_profit_centavos) <= 1e18))
    and (approved_reserve_centavos is null
      or (approved_reserve_centavos = trunc(approved_reserve_centavos)
          and approved_reserve_centavos between 0 and 1e18))
  ),
  constraint profit_sharing_periods_override_reason check (
    (override_net_profit_centavos is null) = (override_reason is null)
    and (override_reason is null
      or (override_reason ~ '[^[:space:]]' and char_length(override_reason) <= 500))
  ),
  -- Stage 1 fields are present exactly when the net profit has been approved.
  constraint profit_sharing_periods_stage1 check (
    case when status = 'draft' then
      computed_net_profit_centavos is null and override_net_profit_centavos is null
      and approved_net_profit_centavos is null and profit_approved_by is null
      and profit_approved_at is null
    else
      computed_net_profit_centavos is not null and profit_approved_by is not null
      and profit_approved_at is not null
      and approved_net_profit_centavos
          = coalesce(override_net_profit_centavos, computed_net_profit_centavos)
    end
  ),
  -- Stage 2 fields are present exactly when the reserve has been approved:
  -- reserve = f(net, mode, value) (D7), distributable = net − reserve ≥ 0.
  constraint profit_sharing_periods_stage2 check (
    case when status in ('draft', 'profit_approved') then
      reserve_mode is null and reserve_value is null and approved_reserve_centavos is null
      and distributable_profit_centavos is null and reserve_approved_by is null
      and reserve_approved_at is null
    else
      reserve_mode is not null and reserve_value is not null
      and reserve_approved_by is not null and reserve_approved_at is not null
      and approved_reserve_centavos is not distinct from public.profit_reserve_amount(
            approved_net_profit_centavos, reserve_mode, reserve_value)
      and approved_reserve_centavos <= approved_net_profit_centavos
      and distributable_profit_centavos
          = approved_net_profit_centavos - approved_reserve_centavos
      and distributable_profit_centavos >= 0
    end
  )
);

create index profit_sharing_periods_profit_approved_by_idx
  on public.profit_sharing_periods (profit_approved_by);
create index profit_sharing_periods_reserve_approved_by_idx
  on public.profit_sharing_periods (reserve_approved_by);
create index profit_sharing_periods_created_by_idx on public.profit_sharing_periods (created_by);

comment on table public.profit_sharing_periods is
  'Financial / profit-sharing periods (spec M7, D20, D21). Never overlap, never deleted. Config '
  'editable only in draft; stage results immutable once approved (trigger, every role); '
  'changes to a non-draft period only through an approved profit_period_adjustments row. '
  'Write only via the profit-period RPCs. Money: exact numeric centavos (read as text).';
comment on column public.profit_sharing_periods.computed_net_profit_centavos is
  'compute_net_profit() total snapshotted when the net profit was approved.';
comment on column public.profit_sharing_periods.reserve_value is
  'fixed: reserve in integer centavos; percent: percentage 0–100 (≤ 4 decimals), half-up (D7).';

create trigger profit_sharing_periods_set_updated_at
  before update on public.profit_sharing_periods
  for each row execute function public.set_updated_at();

-- Snapshot of every field a stage approval or an adjustment can change (status + stage fields).
-- Timestamps are rendered in UTC so the snapshot does not depend on the session time zone.
-- (Takes the row as jsonb, not the table row type, so PostgREST does not expose it as a
-- computed column.)
create function public.profit_period_snapshot(p jsonb)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'status', p -> 'status',
    'computed_net_profit_centavos', p -> 'computed_net_profit_centavos',
    'override_net_profit_centavos', p -> 'override_net_profit_centavos',
    'override_reason', p -> 'override_reason',
    'approved_net_profit_centavos', p -> 'approved_net_profit_centavos',
    'profit_approved_by', p -> 'profit_approved_by',
    'profit_approved_at', to_jsonb(to_char((p ->> 'profit_approved_at')::timestamptz at time zone 'UTC',
                            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),
    'reserve_mode', p -> 'reserve_mode',
    'reserve_value', p -> 'reserve_value',
    'approved_reserve_centavos', p -> 'approved_reserve_centavos',
    'distributable_profit_centavos', p -> 'distributable_profit_centavos',
    'reserve_approved_by', p -> 'reserve_approved_by',
    'reserve_approved_at', to_jsonb(to_char((p ->> 'reserve_approved_at')::timestamptz at time zone 'UTC',
                            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
  );
$$;

revoke execute on function public.profit_period_snapshot(jsonb)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- profit_period_adjustments
-- ---------------------------------------------------------------------------
create sequence public.profit_adjustment_code_seq
  as integer start with 1 minvalue 1 maxvalue 999999 no cycle;

create table public.profit_period_adjustments (
  id uuid primary key default gen_random_uuid(),
  adjustment_code text not null unique
    default ('PA-' || lpad(nextval('public.profit_adjustment_code_seq')::text, 6, '0'))
    constraint profit_period_adjustments_code_format check (adjustment_code ~ '^PA-[0-9]{6}$'),
  period_id uuid not null references public.profit_sharing_periods (id) on delete restrict,
  kind text not null
    constraint profit_period_adjustments_kind check (kind in ('reopen', 'restatement')),
  reason text not null
    constraint profit_period_adjustments_reason_valid
      check (reason ~ '[^[:space:]]' and char_length(reason) <= 500),
  original_values jsonb not null,
  restated_values jsonb not null,
  -- Δ approved net profit (restated − original); restatements only.
  adjustment_centavos numeric null,
  status text not null default 'pending'
    constraint profit_period_adjustments_status
      check (status in ('pending', 'approved', 'rejected')),
  requested_by uuid not null references public.profiles (id) on delete restrict,
  requested_at timestamptz not null default now(),
  approved_by uuid null references public.profiles (id) on delete restrict,
  approved_at timestamptz null,
  rejected_by uuid null references public.profiles (id) on delete restrict,
  rejected_at timestamptz null,
  rejection_reason text null,
  -- D18: one admin may request and approve; such approvals are flagged permanently.
  self_approved boolean generated always as
    (approved_by is not null and approved_by = requested_by) stored,

  constraint profit_period_adjustments_amount check (
    (kind = 'restatement') = (adjustment_centavos is not null)
    and (adjustment_centavos is null or adjustment_centavos = trunc(adjustment_centavos))
  ),
  constraint profit_period_adjustments_values_differ
    check (original_values <> restated_values),
  constraint profit_period_adjustments_decision check (
    case status
      when 'pending' then
        approved_by is null and approved_at is null and rejected_by is null
        and rejected_at is null and rejection_reason is null
      when 'approved' then
        approved_by is not null and approved_at is not null and rejected_by is null
        and rejected_at is null and rejection_reason is null
      else
        approved_by is null and approved_at is null and rejected_by is not null
        and rejected_at is not null and rejection_reason ~ '[^[:space:]]'
        and char_length(rejection_reason) <= 500
    end
  )
);

alter sequence public.profit_adjustment_code_seq
  owned by public.profit_period_adjustments.adjustment_code;

-- At most one open request per period.
create unique index profit_period_adjustments_one_pending
  on public.profit_period_adjustments (period_id) where status = 'pending';
create index profit_period_adjustments_period_idx
  on public.profit_period_adjustments (period_id, requested_at);
create index profit_period_adjustments_requested_by_idx
  on public.profit_period_adjustments (requested_by);
create index profit_period_adjustments_approved_by_idx
  on public.profit_period_adjustments (approved_by);
create index profit_period_adjustments_rejected_by_idx
  on public.profit_period_adjustments (rejected_by);

comment on table public.profit_period_adjustments is
  'Authorized reopen / restatement of a non-draft profit period (D21). Preserves original and '
  'restated values, Δ approved net profit, requester/approver and timestamps; self_approved = '
  'same admin (D18). Pending → approved/rejected once; never deleted. Write only via the RPCs.';

-- ---------------------------------------------------------------------------
-- Guards (BEFORE triggers fire for every role, including the table owner)
-- ---------------------------------------------------------------------------
create function public.profit_periods_prevent_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '%.% is permanent: % is not allowed', tg_table_schema, tg_table_name, tg_op
    using errcode = '42501';
end;
$$;

create trigger profit_sharing_periods_no_delete
  before delete on public.profit_sharing_periods
  for each row execute function public.profit_periods_prevent_delete();
create trigger profit_sharing_periods_no_truncate
  before truncate on public.profit_sharing_periods
  for each statement execute function public.profit_periods_prevent_delete();
create trigger profit_period_adjustments_no_delete
  before delete on public.profit_period_adjustments
  for each row execute function public.profit_periods_prevent_delete();
create trigger profit_period_adjustments_no_truncate
  before truncate on public.profit_period_adjustments
  for each statement execute function public.profit_periods_prevent_delete();

create function public.profit_sharing_periods_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'draft' then
    raise exception 'a profit period is created as draft' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger profit_sharing_periods_before_insert
  before insert on public.profit_sharing_periods
  for each row execute function public.profit_sharing_periods_before_insert();

create function public.profit_sharing_periods_before_update()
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

  raise exception 'profit period % cannot move from % to % (approve stages in order; corrections '
    'only via an approved adjustment)', old.period_code, old.status, new.status
    using errcode = '42501';
end;
$$;

create trigger profit_sharing_periods_before_update
  before update on public.profit_sharing_periods
  for each row execute function public.profit_sharing_periods_before_update();

create function public.profit_period_adjustments_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'pending' then
    raise exception 'an adjustment is requested as pending' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger profit_period_adjustments_before_insert
  before insert on public.profit_period_adjustments
  for each row execute function public.profit_period_adjustments_before_insert();

create function public.profit_period_adjustments_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_decision constant text[] := array['status', 'approved_by', 'approved_at', 'rejected_by',
    'rejected_at', 'rejection_reason', 'self_approved'];
begin
  if old.status <> 'pending' or new.status not in ('approved', 'rejected') then
    raise exception 'adjustment % is % and cannot be changed', old.adjustment_code, old.status
      using errcode = '42501';
  end if;
  if (to_jsonb(new) - v_decision) is distinct from (to_jsonb(old) - v_decision) then
    raise exception 'only the decision of a pending adjustment may change'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger profit_period_adjustments_before_update
  before update on public.profit_period_adjustments
  for each row execute function public.profit_period_adjustments_before_update();

revoke execute on function public.profit_periods_prevent_delete(),
  public.profit_sharing_periods_before_insert(),
  public.profit_sharing_periods_before_update(),
  public.profit_period_adjustments_before_insert(),
  public.profit_period_adjustments_before_update()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- compute_net_profit (admin RPC)
-- ---------------------------------------------------------------------------
create function public.compute_net_profit(p_start date, p_end date)
returns table (category text, kind text, amount_centavos numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can compute the net profit' using errcode = '42501';
  end if;
  if p_start is null or p_end is null then
    raise exception 'start and end dates are required' using errcode = '22004';
  end if;
  if p_start > p_end then
    raise exception 'start date % is after end date %', p_start, p_end using errcode = '22023';
  end if;

  return query select * from public.profit_lines(p_start, p_end, false);
end;
$$;

comment on function public.compute_net_profit(date, date) is
  'Admins only. D6/D21/D22 net profit for [p_start, p_end] by effective booking date (late '
  'postings into approved periods count in their open target period, see profit_lines): loan interest from '
  'repayment allocations (net of reversals dated in the range), receipts by income category and '
  'disbursements by expense category (approved, net of reversal rows dated in the range), and a '
  'net_profit total row. Transfers / deposits / withdrawals / contributions / loan principal / '
  'adjustments excluded. Exact numeric centavos (read as text).';

-- ---------------------------------------------------------------------------
-- Period RPCs (admin)
-- ---------------------------------------------------------------------------
create function public.profit_period_require_admin()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can manage profit-sharing periods'
      using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

revoke execute on function public.profit_period_require_admin()
  from public, anon, authenticated, service_role;

create function public.create_profit_period(
  p_year integer default null,
  p_period_start date default null,
  p_period_end date default null,
  p_cutoff_date date default null,
  p_calculation_date date default null,
  p_name text default null,
  p_basis public.profit_basis default 'savings_balance_at_cutoff',
  p_eligibility_rules jsonb default null,
  p_period_code text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_start date := p_period_start;
  v_end date := p_period_end;
  v_rules jsonb := public.profit_eligibility_rules_normalize(p_eligibility_rules);
  v_id uuid;
begin
  if p_year is not null then
    if p_year < 2000 or p_year > 2999 then
      raise exception 'year % is out of range', p_year using errcode = '22023';
    end if;
    v_start := coalesce(v_start, make_date(p_year, 1, 1));
    v_end := coalesce(v_end, make_date(p_year, 12, 31));
  end if;
  if v_start is null or v_end is null then
    raise exception 'a year or both period dates are required' using errcode = '22004';
  end if;
  if not public.profit_eligibility_rules_valid(v_rules) then
    raise exception 'invalid eligibility rules (require_active boolean, min_eligible_centavos '
      'integer ≥ 1, joined_before date or null)' using errcode = '22023';
  end if;

  insert into public.profit_sharing_periods (
    period_code, name, period_start, period_end, cutoff_date, calculation_date, basis,
    eligibility_rules, created_by
  ) values (
    coalesce(nullif(btrim(p_period_code), ''), 'PP-' || to_char(v_start, 'YYYY')),
    coalesce(nullif(btrim(p_name), ''), 'Financial year ' || to_char(v_start, 'YYYY')),
    v_start,
    v_end,
    coalesce(p_cutoff_date, v_end),
    coalesce(p_calculation_date, greatest(v_end, coalesce(p_cutoff_date, v_end))),
    coalesce(p_basis, 'savings_balance_at_cutoff'),
    v_rules,
    v_uid
  )
  returning id into v_id;
  perform public.late_postings_assign();
  return v_id;
end;
$$;

comment on function public.create_profit_period(integer, date, date, date, date, text,
  public.profit_basis, jsonb, text) is
  'Admins only. Creates a draft period (default Jan 1 – Dec 31 of p_year; cutoff and calculation '
  'date default to the end; code PP-<start year>; name "Financial year <year>"). Overlaps refused.';

create function public.update_profit_period_draft(
  p_period_id uuid,
  p_name text default null,
  p_period_start date default null,
  p_period_end date default null,
  p_cutoff_date date default null,
  p_calculation_date date default null,
  p_basis public.profit_basis default null,
  p_eligibility_rules jsonb default null
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_p public.profit_sharing_periods%rowtype;
  v_rules jsonb;
begin
  select * into v_p from public.profit_sharing_periods where id = p_period_id for update;
  if not found then
    raise exception 'profit period not found' using errcode = 'P0002';
  end if;
  if v_p.status <> 'draft' then
    raise exception 'profit period % is % : only a draft can be edited (use an adjustment)',
      v_p.period_code, v_p.status using errcode = '55000';
  end if;
  v_rules := case when p_eligibility_rules is null then v_p.eligibility_rules
                  else public.profit_eligibility_rules_normalize(p_eligibility_rules) end;
  if not public.profit_eligibility_rules_valid(v_rules) then
    raise exception 'invalid eligibility rules (require_active boolean, min_eligible_centavos '
      'integer ≥ 1, joined_before date or null)' using errcode = '22023';
  end if;
  perform v_uid;

  update public.profit_sharing_periods
     set name = coalesce(nullif(btrim(p_name), ''), v_p.name),
         period_start = coalesce(p_period_start, v_p.period_start),
         period_end = coalesce(p_period_end, v_p.period_end),
         cutoff_date = coalesce(p_cutoff_date, v_p.cutoff_date),
         calculation_date = coalesce(p_calculation_date, v_p.calculation_date),
         basis = coalesce(p_basis, v_p.basis),
         eligibility_rules = v_rules
   where id = p_period_id;
  perform public.late_postings_assign();
end;
$$;

comment on function public.update_profit_period_draft(uuid, text, date, date, date, date,
  public.profit_basis, jsonb) is
  'Admins only. Edits a DRAFT period (null = keep). Non-draft periods change only via adjustments.';

create function public.approve_net_profit(
  p_period_id uuid,
  p_override_centavos numeric default null,
  p_reason text default null
)
returns numeric
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_reason text := case when p_reason ~ '[^[:space:]]' then btrim(p_reason, E' \t\r\n') end;
  v_p public.profit_sharing_periods%rowtype;
  v_computed numeric;
begin
  select * into v_p from public.profit_sharing_periods where id = p_period_id for update;
  if not found then
    raise exception 'profit period not found' using errcode = 'P0002';
  end if;
  if v_p.status <> 'draft' then
    raise exception 'the net profit of % is already approved (status %)', v_p.period_code,
      v_p.status using errcode = '55000';
  end if;
  if v_p.period_end >= v_today then
    raise exception 'period % ends on % : its net profit can be approved from the next day',
      v_p.period_code, v_p.period_end using errcode = '55000';
  end if;
  if p_override_centavos is not null then
    if p_override_centavos <> trunc(p_override_centavos)
       or abs(p_override_centavos) > 1e18 then
      raise exception 'the override must be whole centavos' using errcode = '22023';
    end if;
    if v_reason is null then
      raise exception 'an override of the net profit requires a reason' using errcode = '22023';
    end if;
    if char_length(v_reason) > 500 then
      raise exception 'the override reason is too long (max 500)' using errcode = '22023';
    end if;
  elsif v_reason is not null then
    raise exception 'a reason is recorded only with an override amount' using errcode = '22023';
  end if;

  select c.amount_centavos into v_computed
    from public.compute_net_profit(v_p.period_start, v_p.period_end) c
   where c.category = 'net_profit';

  update public.profit_sharing_periods
     set status = 'profit_approved',
         computed_net_profit_centavos = v_computed,
         override_net_profit_centavos = trim_scale(p_override_centavos),
         override_reason = case when p_override_centavos is null then null else v_reason end,
         approved_net_profit_centavos = trim_scale(coalesce(p_override_centavos, v_computed)),
         profit_approved_by = v_uid,
         profit_approved_at = now()
   where id = p_period_id;

  return trim_scale(coalesce(p_override_centavos, v_computed));
end;
$$;

comment on function public.approve_net_profit(uuid, numeric, text) is
  'Admins only. Draft → profit_approved after the period has ended: snapshots '
  'compute_net_profit() and approves it, or an override (whole centavos) with a non-blank reason.';

create function public.approve_reserve(
  p_period_id uuid,
  p_mode public.profit_reserve_mode,
  p_value text
)
returns numeric
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_p public.profit_sharing_periods%rowtype;
  v_value text := btrim(p_value);
  v_reserve numeric;
begin
  select * into v_p from public.profit_sharing_periods where id = p_period_id for update;
  if not found then
    raise exception 'profit period not found' using errcode = 'P0002';
  end if;
  if v_p.status <> 'profit_approved' then
    raise exception 'the reserve of % can be approved only after the net profit (status %)',
      v_p.period_code, v_p.status using errcode = '55000';
  end if;
  if p_mode is null or v_value is null then
    raise exception 'reserve mode and value are required' using errcode = '22004';
  end if;
  if v_p.approved_net_profit_centavos < 0 then
    raise exception 'the approved result of % is a net loss: there is no profit to reserve or '
      'distribute', v_p.period_code using errcode = '55000';
  end if;

  v_reserve := public.profit_reserve_amount(v_p.approved_net_profit_centavos, p_mode, v_value);
  if v_reserve is null then
    raise exception '%', case p_mode
      when 'fixed' then 'a fixed reserve is a whole number of centavos ≥ 0'
      else 'a percent reserve is between 0 and 100 (at most 4 decimals)' end
      using errcode = '22023';
  end if;
  if v_reserve > v_p.approved_net_profit_centavos then
    raise exception 'the reserve (% centavos) exceeds the approved net profit (% centavos)',
      v_reserve, v_p.approved_net_profit_centavos using errcode = '22023';
  end if;

  update public.profit_sharing_periods
     set status = 'reserve_approved',
         reserve_mode = p_mode,
         reserve_value = trim_scale(v_value::numeric)::text,
         approved_reserve_centavos = v_reserve,
         distributable_profit_centavos = v_p.approved_net_profit_centavos - v_reserve,
         reserve_approved_by = v_uid,
         reserve_approved_at = now()
   where id = p_period_id;

  return v_p.approved_net_profit_centavos - v_reserve;
end;
$$;

comment on function public.approve_reserve(uuid, public.profit_reserve_mode, text) is
  'Admins only. profit_approved → reserve_approved: fixed reserve (centavos ≤ net profit) or '
  'percent 0–100 of the net profit rounded half-up to the centavo (D7); distributable = net − '
  'reserve ≥ 0. Returns the distributable profit (centavos).';

-- ---------------------------------------------------------------------------
-- Adjustment RPCs (admin)
-- ---------------------------------------------------------------------------
create function public.request_period_adjustment(
  p_period_id uuid,
  p_kind text,
  p_reason text,
  p_net_profit_centavos numeric default null,
  p_reserve_mode public.profit_reserve_mode default null,
  p_reserve_value text default null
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
  v_p public.profit_sharing_periods%rowtype;
  v_r public.profit_sharing_periods%rowtype;
  v_code text;
  v_id uuid;
begin
  if p_kind is null or p_kind not in ('reopen', 'restatement') then
    raise exception 'kind must be reopen or restatement' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'an adjustment requires a reason' using errcode = '22023';
  end if;
  select * into v_p from public.profit_sharing_periods where id = p_period_id for update;
  if not found then
    raise exception 'profit period not found' using errcode = 'P0002';
  end if;
  if v_p.status not in ('profit_approved', 'reserve_approved') then
    raise exception 'profit period % is % : adjustments here apply to profit_approved / '
      'reserve_approved periods (edit a draft directly; post-approval corrections are S32 '
      'adjustment transactions)', v_p.period_code, v_p.status using errcode = '55000';
  end if;
  if exists (select 1 from public.profit_period_adjustments a
              where a.period_id = p_period_id and a.status = 'pending') then
    raise exception 'profit period % already has a pending adjustment', v_p.period_code
      using errcode = '55000';
  end if;

  v_r := v_p;
  v_code := 'PA-' || lpad(nextval('public.profit_adjustment_code_seq')::text, 6, '0');

  if p_kind = 'reopen' then
    if p_net_profit_centavos is not null or p_reserve_mode is not null
       or p_reserve_value is not null then
      raise exception 'a reopen takes no amounts (restate them after reopening)'
        using errcode = '22023';
    end if;
    v_r.status := 'draft';
    v_r.computed_net_profit_centavos := null;
    v_r.override_net_profit_centavos := null;
    v_r.override_reason := null;
    v_r.approved_net_profit_centavos := null;
    v_r.profit_approved_by := null;
    v_r.profit_approved_at := null;
    v_r.reserve_mode := null;
    v_r.reserve_value := null;
    v_r.approved_reserve_centavos := null;
    v_r.distributable_profit_centavos := null;
    v_r.reserve_approved_by := null;
    v_r.reserve_approved_at := null;
  else
    if p_net_profit_centavos is null and p_reserve_mode is null and p_reserve_value is null then
      raise exception 'a restatement needs a new net profit and/or reserve'
        using errcode = '22023';
    end if;
    if (p_reserve_mode is null) <> (p_reserve_value is null) then
      raise exception 'reserve mode and value are given together' using errcode = '22023';
    end if;
    if p_reserve_mode is not null and v_p.status <> 'reserve_approved' then
      raise exception 'the reserve of % is not approved yet: approve it instead of restating',
        v_p.period_code using errcode = '55000';
    end if;
    if p_net_profit_centavos is not null then
      if p_net_profit_centavos <> trunc(p_net_profit_centavos)
         or abs(p_net_profit_centavos) > 1e18 then
        raise exception 'the restated net profit must be whole centavos' using errcode = '22023';
      end if;
      v_r.override_net_profit_centavos := trim_scale(p_net_profit_centavos);
      v_r.override_reason := left('Restated by ' || v_code || ': ' || v_reason, 500);
      v_r.approved_net_profit_centavos := trim_scale(p_net_profit_centavos);
    end if;
    if v_r.status = 'reserve_approved' then
      v_r.reserve_mode := coalesce(p_reserve_mode, v_p.reserve_mode);
      v_r.reserve_value := coalesce(btrim(p_reserve_value), v_p.reserve_value);
      if v_r.approved_net_profit_centavos < 0 then
        raise exception 'the restated result is a net loss: reopen the period instead'
          using errcode = '22023';
      end if;
      v_r.approved_reserve_centavos := public.profit_reserve_amount(
        v_r.approved_net_profit_centavos, v_r.reserve_mode, v_r.reserve_value);
      if v_r.approved_reserve_centavos is null then
        raise exception 'invalid reserve value' using errcode = '22023';
      end if;
      if v_r.approved_reserve_centavos > v_r.approved_net_profit_centavos then
        raise exception 'the reserve (% centavos) exceeds the restated net profit (% centavos)',
          v_r.approved_reserve_centavos, v_r.approved_net_profit_centavos
          using errcode = '22023';
      end if;
      v_r.reserve_value := case v_r.reserve_mode
        when 'fixed' then v_r.reserve_value::numeric::text
        else trim_scale(v_r.reserve_value::numeric)::text end;
      v_r.distributable_profit_centavos :=
        v_r.approved_net_profit_centavos - v_r.approved_reserve_centavos;
    end if;
    if public.profit_period_snapshot(to_jsonb(v_r)) = public.profit_period_snapshot(to_jsonb(v_p)) then
      raise exception 'the restatement changes nothing' using errcode = '22023';
    end if;
  end if;

  insert into public.profit_period_adjustments (
    adjustment_code, period_id, kind, reason, original_values, restated_values,
    adjustment_centavos, requested_by
  ) values (
    v_code, p_period_id, p_kind, left(v_reason, 500),
    public.profit_period_snapshot(to_jsonb(v_p)), public.profit_period_snapshot(to_jsonb(v_r)),
    case when p_kind = 'restatement'
         then v_r.approved_net_profit_centavos - v_p.approved_net_profit_centavos end,
    v_uid
  )
  returning id into v_id;
  return v_id;
end;
$$;

comment on function public.request_period_adjustment(uuid, text, text, numeric,
  public.profit_reserve_mode, text) is
  'Admins only. Requests a reopen (→ draft, stage results withdrawn) or restatement (new net '
  'profit and/or reserve) of a profit_approved / reserve_approved period; stores original and '
  'restated values. One pending request per period. Applied by approve_period_adjustment().';

create function public.approve_period_adjustment(p_adjustment_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_a public.profit_period_adjustments%rowtype;
  v_p public.profit_sharing_periods%rowtype;
  v_r jsonb;
begin
  select * into v_a from public.profit_period_adjustments where id = p_adjustment_id for update;
  if not found then
    raise exception 'adjustment not found' using errcode = 'P0002';
  end if;
  if v_a.status <> 'pending' then
    raise exception 'adjustment % is already %', v_a.adjustment_code, v_a.status
      using errcode = '55000';
  end if;
  select * into v_p from public.profit_sharing_periods where id = v_a.period_id for update;
  if public.profit_period_snapshot(to_jsonb(v_p)) <> v_a.original_values then
    raise exception 'profit period % changed since adjustment % was requested',
      v_p.period_code, v_a.adjustment_code using errcode = '55000';
  end if;

  update public.profit_period_adjustments
     set status = 'approved', approved_by = v_uid, approved_at = now()
   where id = p_adjustment_id;

  v_r := v_a.restated_values;
  perform set_config('app.profit_adjustment', p_adjustment_id::text, true);
  update public.profit_sharing_periods
     set status = (v_r ->> 'status')::public.profit_period_status,
         computed_net_profit_centavos = (v_r ->> 'computed_net_profit_centavos')::numeric,
         override_net_profit_centavos = (v_r ->> 'override_net_profit_centavos')::numeric,
         override_reason = v_r ->> 'override_reason',
         approved_net_profit_centavos = (v_r ->> 'approved_net_profit_centavos')::numeric,
         profit_approved_by = (v_r ->> 'profit_approved_by')::uuid,
         profit_approved_at = (v_r ->> 'profit_approved_at')::timestamptz,
         reserve_mode = (v_r ->> 'reserve_mode')::public.profit_reserve_mode,
         reserve_value = v_r ->> 'reserve_value',
         approved_reserve_centavos = (v_r ->> 'approved_reserve_centavos')::numeric,
         distributable_profit_centavos = (v_r ->> 'distributable_profit_centavos')::numeric,
         reserve_approved_by = (v_r ->> 'reserve_approved_by')::uuid,
         reserve_approved_at = (v_r ->> 'reserve_approved_at')::timestamptz
   where id = v_a.period_id;
  perform set_config('app.profit_adjustment', '', true);
  -- A reopened (draft) period can take unassigned late items (D22).
  perform public.late_postings_assign();
end;
$$;

comment on function public.approve_period_adjustment(uuid) is
  'Admins only. Approves a pending adjustment and applies its restated values to the period in '
  'the same transaction (the period trigger accepts only this). The same admin may approve their '
  'own request (D18): the row is flagged self_approved.';

create function public.reject_period_adjustment(p_adjustment_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_reason text := case when p_reason ~ '[^[:space:]]' then btrim(p_reason, E' \t\r\n') end;
  v_a public.profit_period_adjustments%rowtype;
begin
  if v_reason is null then
    raise exception 'a rejection reason is required' using errcode = '22023';
  end if;
  select * into v_a from public.profit_period_adjustments where id = p_adjustment_id for update;
  if not found then
    raise exception 'adjustment not found' using errcode = 'P0002';
  end if;
  if v_a.status <> 'pending' then
    raise exception 'adjustment % is already %', v_a.adjustment_code, v_a.status
      using errcode = '55000';
  end if;
  update public.profit_period_adjustments
     set status = 'rejected', rejected_by = v_uid, rejected_at = now(),
         rejection_reason = left(v_reason, 500)
   where id = p_adjustment_id;
end;
$$;

comment on function public.reject_period_adjustment(uuid, text) is
  'Admins only. Rejects a pending adjustment (reason required); the period is unchanged.';

-- ---------------------------------------------------------------------------
-- D22: late postings into approved periods (accept and flag)
-- ---------------------------------------------------------------------------
-- A ledger row is flagged when it BECOMES APPROVED (inserted as approved, or pending →
-- approved) while its txn_date lies in a non-draft period. Pending and rejected rows are never
-- flagged (they are not in the books). Its booking date is the Manila date of its approved_at.
--
-- Attribution (Option A, default) — always an OPEN (draft) period, never an approved one:
--   1. the draft period containing the booking date; else
--   2. the earliest draft period starting after the booking date; else
--   3. unassigned (counted by compute_unassigned_late_profit(), in no period) until a draft
--      period that satisfies 1 or 2 is created, edited into place or reopened — those RPCs
--      call late_postings_assign(), which picks it up.
-- Once set, attributed_period_id is sticky: when that period is approved its snapshot includes
-- the item, and the item never moves again. compute_net_profit counts a late item on its booking
-- date when that lies inside the attributed period, else on the attributed period's start date;
-- after Option B (resolve_late_posting_restate) on its original txn_date.
-- Hence Σ compute_net_profit over disjoint ranges covering all dates + unassigned = all-time net.

create table public.late_posted_transactions (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null unique
    references public.financial_transactions (id) on delete restrict,
  affected_period_id uuid not null references public.profit_sharing_periods (id) on delete restrict,
  original_txn_date date not null,
  -- When the row was flagged (= when it was approved, for API postings).
  entered_at timestamptz not null default now(),
  -- Manila calendar date of the transaction's approved_at: the Option A booking date.
  booking_on date not null,
  -- auth.uid() of the approver/poster, or the database session user (migrations, jobs).
  entered_by text not null,
  entered_by_profile uuid null references public.profiles (id) on delete restrict,
  amount_centavos bigint not null,
  txn_type public.txn_type not null,
  direction public.txn_direction not null,
  category public.txn_category not null,
  status text not null default 'flagged'
    constraint late_posted_transactions_status
      check (status in ('flagged', 'resolved_current_period', 'resolved_restated')),
  -- Current target period (open when assigned); null = unassigned.
  attributed_period_id uuid null references public.profit_sharing_periods (id) on delete restrict,
  resolution_reason text null,
  resolved_by uuid null references public.profiles (id) on delete restrict,
  resolved_at timestamptz null,
  -- D18: the admin who posted the item also resolved it.
  self_resolved boolean generated always as
    (resolved_by is not null and resolved_by = entered_by_profile) stored,
  constraint late_posted_transactions_resolution check (
    case when status = 'flagged' then
      resolution_reason is null and resolved_by is null and resolved_at is null
    else
      resolution_reason ~ '[^[:space:]]' and char_length(resolution_reason) <= 500
      and resolved_by is not null and resolved_at is not null and attributed_period_id is not null
    end
  ),
  constraint late_posted_transactions_restated_period check (
    status <> 'resolved_restated' or attributed_period_id = affected_period_id
  )
);

create index late_posted_transactions_affected_idx
  on public.late_posted_transactions (affected_period_id, status);
create index late_posted_transactions_attributed_idx
  on public.late_posted_transactions (attributed_period_id);
create index late_posted_transactions_entered_by_idx
  on public.late_posted_transactions (entered_by_profile);
create index late_posted_transactions_resolved_by_idx
  on public.late_posted_transactions (resolved_by);

comment on table public.late_posted_transactions is
  'D22: approved ledger rows dated inside a period whose net profit was already approved. '
  'Flagged automatically; attributed to an open period (or unassigned until one exists), never '
  'to an approved one; restated into their reopened original period only by Option B. '
  'Immutable except via late_postings_assign() / resolve_late_posting_*; never deleted; '
  'admin-only; audited.';

-- Manila calendar date of an instant (D22 booking date).
create function public.manila_date(p_at timestamptz)
returns date
language sql
immutable
set search_path = ''
as $$
  select (p_at at time zone 'Asia/Manila')::date;
$$;

-- The open period a late item booked on p_booking belongs to (rule 1, else 2), or null.
create function public.late_posting_target(p_booking date)
returns uuid
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select p.id from public.profit_sharing_periods p
      where p.status = 'draft' and p_booking between p.period_start and p.period_end),
    (select p.id from public.profit_sharing_periods p
      where p.status = 'draft' and p.period_start > p_booking
      order by p.period_start limit 1));
$$;

-- Assigns every unassigned flagged item whose rule now yields an open period. Called by the
-- RPCs that create, edit or reopen a draft period. Returns the number assigned.
create function public.late_postings_assign()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  perform set_config('app.late_resolution', 'assign', true);
  update public.late_posted_transactions l
     set attributed_period_id = public.late_posting_target(l.booking_on)
   where l.attributed_period_id is null
     and l.status = 'flagged'
     and public.late_posting_target(l.booking_on) is not null;
  get diagnostics v_n = row_count;
  perform set_config('app.late_resolution', '', true);
  return v_n;
end;
$$;

-- Flags a ledger row that becomes approved while dated inside a non-draft period. FOR SHARE on
-- the covering and target periods serialises with approve_net_profit (FOR UPDATE): a posting
-- either commits before the snapshot (and is in it) or is flagged / attributed elsewhere.
create function public.profit_late_posting_flag()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period uuid;
  v_uid uuid := auth.uid();
  v_booking date;
begin
  if new.approval_status <> 'approved'
     or (tg_op = 'UPDATE' and old.approval_status = 'approved') then
    return null;
  end if;
  select p.id into v_period
    from public.profit_sharing_periods p
   where new.txn_date between p.period_start and p.period_end
     for share;
  if v_period is null or exists (
    select 1 from public.profit_sharing_periods p where p.id = v_period and p.status = 'draft'
  ) or exists (
    select 1 from public.late_posted_transactions l where l.transaction_id = new.id
  ) then
    return null;
  end if;
  v_booking := public.manila_date(coalesce(new.approved_at, now()));
  perform 1 from public.profit_sharing_periods p
   where p.id = public.late_posting_target(v_booking) for share;
  perform set_config('app.late_resolution', 'flag', true);
  insert into public.late_posted_transactions (
    transaction_id, affected_period_id, original_txn_date, booking_on, entered_by,
    entered_by_profile, amount_centavos, txn_type, direction, category, attributed_period_id
  ) values (
    new.id, v_period, new.txn_date, v_booking,
    coalesce(v_uid::text, session_user::text),
    (select pr.id from public.profiles pr where pr.id = v_uid),
    new.amount_centavos, new.txn_type, new.direction, new.category,
    public.late_posting_target(v_booking)
  );
  perform set_config('app.late_resolution', '', true);
  return null;
end;
$$;

create trigger financial_transactions_late_posting_insert
  after insert on public.financial_transactions
  for each row execute function public.profit_late_posting_flag();
create trigger financial_transactions_late_posting_approval
  after update on public.financial_transactions
  for each row execute function public.profit_late_posting_flag();

-- Guards (every role, including the owner).
create function public.late_posted_transactions_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('app.late_resolution', true), '') <> 'flag'
     or new.status <> 'flagged' or not exists (
    select 1 from public.financial_transactions t
      join public.profit_sharing_periods p on p.id = new.affected_period_id
     where t.id = new.transaction_id
       and t.approval_status = 'approved'
       and t.txn_date = new.original_txn_date
       and t.amount_centavos = new.amount_centavos
       and t.txn_type = new.txn_type
       and t.direction = new.direction
       and t.category = new.category
       and new.booking_on = public.manila_date(t.approved_at)
       and t.txn_date between p.period_start and p.period_end
       and p.status <> 'draft'
  ) or new.attributed_period_id is distinct from public.late_posting_target(new.booking_on) then
    raise exception 'late postings are flagged only by the ledger trigger, for an approved '
      'transaction dated inside an approved period' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger late_posted_transactions_before_insert
  before insert on public.late_posted_transactions
  for each row execute function public.late_posted_transactions_before_insert();

create function public.late_posted_transactions_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_marker text := coalesce(current_setting('app.late_resolution', true), '');
  v_resolution constant text[] := array['status', 'resolution_reason', 'resolved_by',
    'resolved_at', 'attributed_period_id', 'self_resolved'];
begin
  if v_marker = 'assign' then
    -- late_postings_assign(): an unassigned flagged item gets its open target, nothing else.
    if old.status = 'flagged' and old.attributed_period_id is null
       and new.attributed_period_id is not null
       and new.attributed_period_id = public.late_posting_target(old.booking_on)
       and (to_jsonb(new) - array['attributed_period_id', 'self_resolved'])
           = (to_jsonb(old) - array['attributed_period_id', 'self_resolved']) then
      return new;
    end if;
  elsif old.status = 'flagged' and new.status <> 'flagged' and v_marker = old.id::text
        and (to_jsonb(new) - v_resolution) is not distinct from (to_jsonb(old) - v_resolution) then
    return new;
  end if;
  raise exception 'late posting % is % : it changes only through resolve_late_posting_*()',
    old.transaction_id, old.status using errcode = '42501';
end;
$$;

create trigger late_posted_transactions_before_update
  before update on public.late_posted_transactions
  for each row execute function public.late_posted_transactions_before_update();
create trigger late_posted_transactions_no_delete
  before delete on public.late_posted_transactions
  for each row execute function public.profit_periods_prevent_delete();
create trigger late_posted_transactions_no_truncate
  before truncate on public.late_posted_transactions
  for each statement execute function public.profit_periods_prevent_delete();

-- ---------------------------------------------------------------------------
-- Profit lines (internal): the single attribution rule used by every profit figure
-- ---------------------------------------------------------------------------
-- p_unassigned = false: rows whose effective date is in [p_start, p_end];
-- p_unassigned = true:  late items with no open period yet (no effective date).
create function public.profit_lines(p_start date, p_end date, p_unassigned boolean)
returns table (category text, kind text, amount_centavos numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
  with tx0 as (
    select t.id, t.txn_type, t.category, t.amount_centavos, t.approval_status,
           t.reverses_transaction_id,
           case when l.id is null then t.txn_date
                when l.status = 'resolved_restated' then l.original_txn_date
                when ap.id is null then null
                when l.booking_on between ap.period_start and ap.period_end then l.booking_on
                else ap.period_start end as eff_date
      from public.financial_transactions t
      left join public.late_posted_transactions l on l.transaction_id = t.id
      left join public.profit_sharing_periods ap on ap.id = l.attributed_period_id
  ),
  tx as (
    select tx0.*,
           case when p_unassigned then tx0.eff_date is null
                else tx0.eff_date between p_start and p_end end as in_scope
      from tx0
  ),
  interest as (
    select coalesce((
      select sum(ra.interest_paid_centavos::numeric)
        from public.repayment_allocations ra
        join public.loan_repayments r on r.id = ra.repayment_id
        join tx on tx.id = r.ledger_transaction_id
       where r.status = 'verified' and tx.in_scope), 0)
    - coalesce((
      select sum(ra.interest_paid_centavos::numeric)
        from public.repayment_allocations ra
        join public.loan_repayments r on r.id = ra.repayment_id
        join tx rv on rv.reverses_transaction_id = r.ledger_transaction_id
       where rv.txn_type = 'reversal'
         and rv.approval_status = 'approved'
         and rv.in_scope), 0) as amt
  ),
  cats(category, kind, ord, base_type) as (
    values
      ('fee'::public.txn_category, 'income', 2, 'receipt'::public.txn_type),
      ('penalty', 'income', 3, 'receipt'),
      ('other_income', 'income', 4, 'receipt'),
      ('operating', 'expense', 5, 'disbursement'),
      ('bank_charge', 'expense', 6, 'disbursement'),
      ('other_expense', 'expense', 7, 'disbursement')
  ),
  approved as (
    select t.txn_type, t.category, sum(t.amount_centavos::numeric) as amt
      from tx t
     where t.txn_type in ('receipt', 'disbursement')
       and t.approval_status = 'approved'
       and t.in_scope
     group by t.txn_type, t.category
  ),
  reversed as (
    select o.txn_type, r.category, sum(r.amount_centavos::numeric) as amt
      from tx r
      join public.financial_transactions o on o.id = r.reverses_transaction_id
     where r.txn_type = 'reversal'
       and r.approval_status = 'approved'
       and o.txn_type in ('receipt', 'disbursement')
       and r.in_scope
     group by o.txn_type, r.category
  ),
  lines as (
    select 'loan_interest'::text as category, 'income'::text as kind, 1 as ord,
           i.amt as amt
      from interest i
    union all
    select c.category::text, c.kind, c.ord,
           coalesce(ap.amt, 0) - coalesce(rv.amt, 0)
      from cats c
      left join approved ap on ap.txn_type = c.base_type and ap.category = c.category
      left join reversed rv on rv.txn_type = c.base_type and rv.category = c.category
  )
  select l.category, l.kind, l.amt
    from (
      select l0.category, l0.kind, l0.ord, l0.amt from lines l0
      union all
      select 'net_profit', 'total', 8,
             coalesce(sum(l1.amt) filter (where l1.kind = 'income'), 0)
             - coalesce(sum(l1.amt) filter (where l1.kind = 'expense'), 0)
        from lines l1
    ) l
   order by l.ord;
end;
$$;

create function public.compute_unassigned_late_profit()
returns table (category text, kind text, amount_centavos numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'only administrators can compute the net profit' using errcode = '42501';
  end if;
  return query select * from public.profit_lines(null, null, true);
end;
$$;

comment on function public.compute_unassigned_late_profit() is
  'Admins only. D22: the profit lines of late items that no open period can take yet (they join '
  'the first draft period created on/after their booking date). Σ compute_net_profit over all '
  'dates + this = all-time net.';

-- S32 hook: true once member profit shares exist for the period. S32 replaces this function
-- (create or replace) to look at its shares table; then Option B is refused for that period and
-- late items affecting it can only be resolved with Option A.
create function public.profit_period_has_shares(p_period_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select false and p_period_id is not null;
$$;

create function public.resolve_late_posting_current_period(p_id uuid, p_reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_reason text := case when p_reason ~ '[^[:space:]]' then btrim(p_reason, E' \t\r\n') end;
  v_l public.late_posted_transactions%rowtype;
  v_target public.profit_sharing_periods%rowtype;
begin
  if v_reason is null then
    raise exception 'a resolution reason is required' using errcode = '22023';
  end if;
  select * into v_l from public.late_posted_transactions where id = p_id for update;
  if not found then
    raise exception 'late posting not found' using errcode = 'P0002';
  end if;
  if v_l.status <> 'flagged' then
    raise exception 'late posting is already %', v_l.status using errcode = '55000';
  end if;
  select * into v_target from public.profit_sharing_periods p
   where p.id = coalesce(v_l.attributed_period_id, public.late_posting_target(v_l.booking_on))
     for update;
  if not found then
    raise exception 'no open profit-sharing period on or after %: create it first',
      v_l.booking_on using errcode = '55000';
  end if;
  if v_target.status <> 'draft' then
    raise exception 'target period % is % : Option A attributes only to an open period',
      v_target.period_code, v_target.status using errcode = '55000';
  end if;
  perform set_config('app.late_resolution', p_id::text, true);
  update public.late_posted_transactions
     set status = 'resolved_current_period', resolution_reason = left(v_reason, 500),
         resolved_by = v_uid, resolved_at = now(), attributed_period_id = v_target.id
   where id = p_id;
  perform set_config('app.late_resolution', '', true);
  return v_target.id;
end;
$$;

comment on function public.resolve_late_posting_current_period(uuid, text) is
  'Admins only. Option A: confirms that a late posting counts in its open target period (the '
  'draft period containing its booking date, else the next draft one). Refused when that period '
  'is not open. Reason required; self_resolved per D18.';

create function public.resolve_late_posting_restate(p_id uuid, p_reason text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.profit_period_require_admin();
  v_reason text := case when p_reason ~ '[^[:space:]]' then btrim(p_reason, E' \t\r\n') end;
  v_l public.late_posted_transactions%rowtype;
  v_p public.profit_sharing_periods%rowtype;
  v_target public.profit_sharing_periods%rowtype;
begin
  if v_reason is null then
    raise exception 'a resolution reason is required' using errcode = '22023';
  end if;
  select * into v_l from public.late_posted_transactions where id = p_id for update;
  if not found then
    raise exception 'late posting not found' using errcode = 'P0002';
  end if;
  if v_l.status <> 'flagged' then
    raise exception 'late posting is already %', v_l.status using errcode = '55000';
  end if;
  select * into v_p from public.profit_sharing_periods where id = v_l.affected_period_id
     for update;
  if public.profit_period_has_shares(v_p.id) then
    raise exception 'profit shares exist for %: late items can only stay in the current period '
      '(Option A)', v_p.period_code using errcode = '55000';
  end if;
  if v_p.status <> 'draft' or not exists (
    select 1 from public.profit_period_adjustments a
     where a.period_id = v_p.id and a.kind = 'reopen' and a.status = 'approved'
  ) then
    raise exception 'period % is %: reopen it through an approved adjustment before restating '
      'it (Option B)', v_p.period_code, v_p.status using errcode = '55000';
  end if;
  select * into v_target from public.profit_sharing_periods p
   where p.id = v_l.attributed_period_id for update;
  if found and v_target.id <> v_p.id and v_target.status <> 'draft' then
    raise exception 'moving the item out of % would change its approved figures',
      v_target.period_code using errcode = '55000';
  end if;
  perform set_config('app.late_resolution', p_id::text, true);
  update public.late_posted_transactions
     set status = 'resolved_restated', resolution_reason = left(v_reason, 500),
         resolved_by = v_uid, resolved_at = now(), attributed_period_id = v_p.id
   where id = p_id;
  perform set_config('app.late_resolution', '', true);
  return v_p.id;
end;
$$;

comment on function public.resolve_late_posting_restate(uuid, text) is
  'Admins only. Option B: attributes a late posting back to its original period, which must have '
  'been reopened (draft after an approved reopen adjustment) and have no profit shares (S32 hook); '
  'refused if its current target period is already approved. Re-approving the period then '
  'includes it; the original approved values stay in the adjustment.';

create view public.late_posted_transaction_details
with (security_invoker = true)
as
select
  l.id,
  l.transaction_id,
  t.txn_code,
  t.approval_status,
  l.affected_period_id,
  ap.period_code as affected_period_code,
  ap.status as affected_period_status,
  l.original_txn_date,
  l.entered_at,
  l.booking_on,
  l.entered_by,
  em.full_name as entered_by_name,
  l.amount_centavos,
  l.txn_type,
  l.direction,
  l.category,
  l.status,
  l.resolution_reason,
  l.resolved_by,
  l.resolved_at,
  l.self_resolved,
  l.attributed_period_id,
  atp.period_code as attributed_period_code,
  atp.status as attributed_period_status,
  (ap.status = 'draft' and exists (
     select 1 from public.profit_period_adjustments a
      where a.period_id = l.affected_period_id and a.kind = 'reopen'
        and a.status = 'approved')) as can_restate
from public.late_posted_transactions l
join public.financial_transactions t on t.id = l.transaction_id
join public.profit_sharing_periods ap on ap.id = l.affected_period_id
left join public.profit_sharing_periods atp on atp.id = l.attributed_period_id
left join public.profiles ep on ep.id = l.entered_by_profile
left join public.members em on em.id = coalesce(ep.linked_member_id, ep.member_id)
where (select public.is_admin());

comment on view public.late_posted_transaction_details is
  'Admin-only list of late postings (D22) with transaction code, affected / attributed period '
  '(null = unassigned) and whether Option B is currently possible.';

alter table public.late_posted_transactions enable row level security;
create policy late_posted_transactions_admin_select on public.late_posted_transactions
  for select to authenticated
  using ((select public.is_admin()));
revoke all on table public.late_posted_transactions, public.late_posted_transaction_details
  from public, anon, authenticated, service_role;
grant select on table public.late_posted_transactions, public.late_posted_transaction_details
  to authenticated;

revoke execute on function public.profit_late_posting_flag(),
  public.late_posted_transactions_before_insert(),
  public.late_posted_transactions_before_update(),
  public.profit_period_has_shares(uuid),
  public.manila_date(timestamptz),
  public.late_posting_target(date),
  public.late_postings_assign(),
  public.profit_lines(date, date, boolean)
  from public, anon, authenticated, service_role;
revoke execute on function public.resolve_late_posting_current_period(uuid, text),
  public.resolve_late_posting_restate(uuid, text),
  public.compute_unassigned_late_profit()
  from public, anon, service_role;
grant execute on function public.resolve_late_posting_current_period(uuid, text),
  public.resolve_late_posting_restate(uuid, text),
  public.compute_unassigned_late_profit()
  to authenticated;

select audit.attach('public.late_posted_transactions');

-- ---------------------------------------------------------------------------
-- Row level security & privileges
-- ---------------------------------------------------------------------------
alter table public.profit_sharing_periods enable row level security;
alter table public.profit_period_adjustments enable row level security;

create policy profit_sharing_periods_admin_select on public.profit_sharing_periods
  for select to authenticated
  using ((select public.is_admin()));
create policy profit_period_adjustments_admin_select on public.profit_period_adjustments
  for select to authenticated
  using ((select public.is_admin()));

revoke all on table public.profit_sharing_periods, public.profit_period_adjustments
  from public, anon, authenticated, service_role;
revoke all on sequence public.profit_adjustment_code_seq
  from public, anon, authenticated, service_role;
grant select on table public.profit_sharing_periods, public.profit_period_adjustments
  to authenticated;

revoke execute on function public.compute_net_profit(date, date),
  public.create_profit_period(integer, date, date, date, date, text, public.profit_basis, jsonb,
    text),
  public.update_profit_period_draft(uuid, text, date, date, date, date, public.profit_basis,
    jsonb),
  public.approve_net_profit(uuid, numeric, text),
  public.approve_reserve(uuid, public.profit_reserve_mode, text),
  public.request_period_adjustment(uuid, text, text, numeric, public.profit_reserve_mode, text),
  public.approve_period_adjustment(uuid),
  public.reject_period_adjustment(uuid, text)
  from public, anon, service_role;
grant execute on function public.compute_net_profit(date, date),
  public.create_profit_period(integer, date, date, date, date, text, public.profit_basis, jsonb,
    text),
  public.update_profit_period_draft(uuid, text, date, date, date, date, public.profit_basis,
    jsonb),
  public.approve_net_profit(uuid, numeric, text),
  public.approve_reserve(uuid, public.profit_reserve_mode, text),
  public.request_period_adjustment(uuid, text, text, numeric, public.profit_reserve_mode, text),
  public.approve_period_adjustment(uuid),
  public.reject_period_adjustment(uuid, text)
  to authenticated;

select audit.attach('public.profit_sharing_periods');
select audit.attach('public.profit_period_adjustments');
