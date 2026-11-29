/**
 * S31 · Financial periods & profit determination (spec M7, D6, D7, D20, D21).
 *
 * The database is the source of truth: `compute_net_profit()` computes the D6 breakdown by
 * booking date, `approve_net_profit()` snapshots it (optional override + reason),
 * `approve_reserve()` rounds a percent reserve half-up (D7) and derives the distributable profit,
 * and a trigger keeps approved stages immutable. This module maps rows, validates form input
 * and mirrors the reserve rule for a live preview (exact BigInt, never floats).
 *
 * Money columns are numeric centavos selected as `::text` and parsed to `bigint`.
 */
import { z } from 'zod'
import type { Database } from '@/lib/database.types'
import { fromPesos, roundHalfUp } from '@/lib/money'
import { todayInManila } from '@/lib/dates'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { formatExactPHP } from '@/features/contributions/summaries'
import { parseExactCentavos } from '@/features/finance/ledger'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

type Enums = Database['public']['Enums']
export type PeriodStatus = Enums['profit_period_status']
export type ReserveMode = Enums['profit_reserve_mode']
export type ProfitBasis = Enums['profit_basis']

export const STATUS_LABELS: Record<PeriodStatus, string> = {
  draft: 'Draft',
  profit_approved: 'Net profit approved',
  reserve_approved: 'Reserve approved',
  calculated: 'Calculated',
  // D24: approval and posting are separate actions; posting is S33 ("Post Distribution").
  approved: 'Approved – Ready to Post',
  posted: 'Posted',
  closed: 'Closed',
}

export const BASIS_LABELS: Record<ProfitBasis, string> = {
  savings_balance_at_cutoff: 'Savings balance at cutoff (default)',
  contributions_in_period: 'Contributions in the period',
  average_daily_balance: 'Average daily balance',
}

export const BASES: readonly ProfitBasis[] = [
  'savings_balance_at_cutoff',
  'contributions_in_period',
  'average_daily_balance',
]

export const LINE_LABELS: Record<string, string> = {
  loan_interest: 'Loan interest (from repayment allocations)',
  fee: 'Fees',
  penalty: 'Penalties',
  other_income: 'Other income',
  operating: 'Operating expenses',
  bank_charge: 'Bank charges',
  other_expense: 'Other expenses',
  net_profit: 'Net profit',
}

export const formatAmount = (value: bigint): string => formatExactPHP(value)

/* ---------------------------------------------------------------------------------------------- */
/* Rows                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

export const PERIOD_COLUMNS =
  'id, period_code, name, period_start, period_end, cutoff_date, calculation_date, status, ' +
  'basis, eligibility_rules, computed_net_profit_centavos::text, ' +
  'override_net_profit_centavos::text, override_reason, approved_net_profit_centavos::text, ' +
  'profit_approved_by, profit_approved_at, reserve_mode, reserve_value, ' +
  'approved_reserve_centavos::text, distributable_profit_centavos::text, reserve_approved_by, ' +
  'reserve_approved_at, created_by, created_at'

type TableRow = Database['public']['Tables']['profit_sharing_periods']['Row']
type MoneyKey =
  | 'computed_net_profit_centavos'
  | 'override_net_profit_centavos'
  | 'approved_net_profit_centavos'
  | 'approved_reserve_centavos'
  | 'distributable_profit_centavos'

/** A period row as selected by `PERIOD_COLUMNS` (money as exact text). */
export type ProfitPeriodRow = Omit<TableRow, MoneyKey | 'updated_at'> & {
  [K in MoneyKey]: string | null
}

export type EligibilityRules = {
  requireActive: boolean
  minEligibleCentavos: bigint
  joinedBefore: string | null
}

export type ProfitPeriod = {
  id: string
  code: string
  name: string
  periodStart: string
  periodEnd: string
  cutoffDate: string
  calculationDate: string
  status: PeriodStatus
  basis: ProfitBasis
  rules: EligibilityRules
  computedNetProfit: bigint | null
  overrideNetProfit: bigint | null
  overrideReason: string | null
  approvedNetProfit: bigint | null
  profitApprovedAt: string | null
  reserveMode: ReserveMode | null
  reserveValue: string | null
  approvedReserve: bigint | null
  distributableProfit: bigint | null
  reserveApprovedAt: string | null
}

const exactOrNull = (v: string | null): bigint | null => (v === null ? null : parseExactCentavos(v))

function toRules(value: unknown): EligibilityRules {
  const r = (value ?? {}) as Record<string, unknown>
  const min = r.min_eligible_centavos
  return {
    requireActive: r.require_active !== false,
    minEligibleCentavos: typeof min === 'number' && Number.isSafeInteger(min) ? BigInt(min) : 1n,
    joinedBefore: typeof r.joined_before === 'string' ? r.joined_before : null,
  }
}

export function toProfitPeriod(row: ProfitPeriodRow): ProfitPeriod {
  return {
    id: row.id,
    code: row.period_code,
    name: row.name,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    cutoffDate: row.cutoff_date,
    calculationDate: row.calculation_date,
    status: row.status,
    basis: row.basis,
    rules: toRules(row.eligibility_rules),
    computedNetProfit: exactOrNull(row.computed_net_profit_centavos),
    overrideNetProfit: exactOrNull(row.override_net_profit_centavos),
    overrideReason: row.override_reason,
    approvedNetProfit: exactOrNull(row.approved_net_profit_centavos),
    profitApprovedAt: row.profit_approved_at,
    reserveMode: row.reserve_mode,
    reserveValue: row.reserve_value,
    approvedReserve: exactOrNull(row.approved_reserve_centavos),
    distributableProfit: exactOrNull(row.distributable_profit_centavos),
    reserveApprovedAt: row.reserve_approved_at,
  }
}

export type Step = 1 | 2 | 3 | 4 | 5 | 6 | 7

/**
 * Stepper position: 1 configure, 2 net profit, 3 reserve, 4 calculate (reserve approved),
 * 5 approve final (preliminary report), 6 post distribution (approved – ready to post, S33),
 * 7 done (posted or closed).
 */
export function currentStep(status: PeriodStatus): Step {
  if (status === 'draft') return 1
  if (status === 'profit_approved') return 3
  if (status === 'reserve_approved') return 4
  if (status === 'calculated') return 5
  if (status === 'posted' || status === 'closed') return 7
  return 6
}

export const NET_PROFIT_COLUMNS = 'category, kind, amount_centavos::text'

export type NetProfitLine = { category: string; kind: string; amount: bigint }

export type NetProfitBreakdown = {
  income: NetProfitLine[]
  expense: NetProfitLine[]
  netProfit: bigint
}

export function toBreakdown(
  rows: readonly { category: string; kind: string; amount_centavos: string }[],
): NetProfitBreakdown {
  const lines = rows.map((r) => ({
    category: r.category,
    kind: r.kind,
    amount: parseExactCentavos(r.amount_centavos),
  }))
  const total = lines.find((l) => l.category === 'net_profit')
  if (!total) throw new Error('The net profit total is missing.')
  return {
    income: lines.filter((l) => l.kind === 'income'),
    expense: lines.filter((l) => l.kind === 'expense'),
    netProfit: total.amount,
  }
}

export const ADJUSTMENT_COLUMNS =
  'id, adjustment_code, kind, reason, status, adjustment_centavos::text, requested_at, ' +
  'approved_at, self_approved, rejection_reason'

export type AdjustmentRow = {
  id: string
  adjustment_code: string
  kind: string
  reason: string
  status: string
  adjustment_centavos: string | null
  requested_at: string
  approved_at: string | null
  self_approved: boolean
  rejection_reason: string | null
}

/* ---------------------------------------------------------------------------------------------- */
/* Defaults & form validation                                                                      */
/* ---------------------------------------------------------------------------------------------- */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** D21 default: the calendar year (Jan 1 – Dec 31). */
export function calendarYearDefaults(year: number) {
  const y = String(year).padStart(4, '0')
  return {
    period_start: `${y}-01-01`,
    period_end: `${y}-12-31`,
    cutoff_date: `${y}-12-31`,
    calculation_date: `${y}-12-31`,
  }
}

export const currentYear = (): number => Number(todayInManila().slice(0, 4))

const pesosAmount = (label: string) =>
  z.string().refine((v) => {
    try {
      fromPesos(v.trim())
      return true
    } catch {
      return false
    }
  }, `${label} must be an amount in pesos (e.g. 1,234.56)`)

export const periodConfigSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(120),
    period_start: z.string().regex(ISO_DATE, 'Start date is required'),
    period_end: z.string().regex(ISO_DATE, 'End date is required'),
    cutoff_date: z.string().regex(ISO_DATE, 'Cutoff date is required'),
    calculation_date: z.string().regex(ISO_DATE, 'Calculation date is required'),
    basis: z.enum([
      'savings_balance_at_cutoff',
      'contributions_in_period',
      'average_daily_balance',
    ]),
    require_active: z.boolean(),
    min_eligible: pesosAmount('Minimum eligible amount').refine(
      (v) => {
        try {
          return fromPesos(v.trim()) >= 1
        } catch {
          return false
        }
      },
      { message: 'Minimum eligible amount must be at least ₱0.01' },
    ),
    joined_before: z.union([z.literal(''), z.string().regex(ISO_DATE, 'Use a date')]),
  })
  .refine((v) => v.period_end > v.period_start, {
    path: ['period_end'],
    message: 'End date must be after the start date',
  })
  .refine((v) => v.cutoff_date >= v.period_start && v.cutoff_date <= v.period_end, {
    path: ['cutoff_date'],
    message: 'Cutoff must be within the period',
  })
  .refine((v) => v.calculation_date >= v.cutoff_date, {
    path: ['calculation_date'],
    message: 'Calculation date cannot be before the cutoff',
  })

export type PeriodConfigValues = z.infer<typeof periodConfigSchema>

export function configDefaults(year: number): PeriodConfigValues {
  return {
    name: `Financial year ${year}`,
    ...calendarYearDefaults(year),
    basis: 'savings_balance_at_cutoff',
    require_active: true,
    min_eligible: '0.01',
    joined_before: '',
  }
}

export function configFromPeriod(p: ProfitPeriod): PeriodConfigValues {
  return {
    name: p.name,
    period_start: p.periodStart,
    period_end: p.periodEnd,
    cutoff_date: p.cutoffDate,
    calculation_date: p.calculationDate,
    basis: p.basis,
    require_active: p.rules.requireActive,
    min_eligible: formatCentavosAsPesos(p.rules.minEligibleCentavos),
    joined_before: p.rules.joinedBefore ?? '',
  }
}

/** Exact BigInt centavos → plain pesos text ("1234.56"), no float. */
export function formatCentavosAsPesos(value: bigint): string {
  const negative = value < 0n
  const abs = negative ? -value : value
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`
}

export type PeriodConfigArgs = {
  p_name: string
  p_period_start: string
  p_period_end: string
  p_cutoff_date: string
  p_calculation_date: string
  p_basis: ProfitBasis
  p_eligibility_rules: {
    require_active: boolean
    min_eligible_centavos: number
    joined_before: string | null
  }
}

export function toConfigArgs(v: PeriodConfigValues): PeriodConfigArgs {
  return {
    p_name: v.name.trim(),
    p_period_start: v.period_start,
    p_period_end: v.period_end,
    p_cutoff_date: v.cutoff_date,
    p_calculation_date: v.calculation_date,
    p_basis: v.basis,
    p_eligibility_rules: {
      require_active: v.require_active,
      min_eligible_centavos: fromPesos(v.min_eligible.trim()),
      joined_before: v.joined_before === '' ? null : v.joined_before,
    },
  }
}

/** Net profit approval: an optional override (pesos) needs a non-blank reason. */
export const netProfitSchema = z
  .object({ override: z.string(), reason: z.string() })
  .refine((v) => v.override.trim() === '' || pesosAmountValid(v.override), {
    path: ['override'],
    message: 'Override must be an amount in pesos (e.g. 1,234.56)',
  })
  .refine((v) => v.override.trim() === '' || v.reason.trim() !== '', {
    path: ['reason'],
    message: 'A reason is required for an override',
  })
  .refine((v) => v.override.trim() !== '' || v.reason.trim() === '', {
    path: ['reason'],
    message: 'A reason is recorded only with an override amount',
  })

function pesosAmountValid(v: string): boolean {
  try {
    fromPesos(v.trim())
    return true
  } catch {
    return false
  }
}

export type NetProfitArgs = {
  p_period_id: string
  p_override_centavos?: number
  p_reason?: string
}

export function toNetProfitArgs(
  periodId: string,
  v: { override: string; reason: string },
): NetProfitArgs {
  if (v.override.trim() === '') return { p_period_id: periodId }
  return {
    p_period_id: periodId,
    p_override_centavos: fromPesos(v.override.trim()),
    p_reason: v.reason.trim(),
  }
}

const PERCENT = /^\d{1,3}(\.\d{1,4})?$/

export type ReservePreview =
  { ok: true; value: string; reserve: bigint; distributable: bigint } | { ok: false; error: string }

/**
 * Mirrors `profit_reserve_amount()` + `approve_reserve()` exactly: fixed = whole centavos
 * (entered in pesos) ≤ net; percent = 0–100 with ≤ 4 decimals, net × pct ÷ 100 rounded half-up
 * to the centavo (D7). Distributable = net − reserve, never negative.
 */
export function previewReserve(net: bigint, mode: ReserveMode, input: string): ReservePreview {
  const text = input.trim()
  if (net < 0n) return { ok: false, error: 'A net loss has no profit to reserve or distribute.' }
  let reserve: bigint
  let value: string
  if (mode === 'fixed') {
    if (!pesosAmountValid(text)) return { ok: false, error: 'Enter the reserve in pesos.' }
    const c = fromPesos(text)
    if (c < 0) return { ok: false, error: 'The reserve cannot be negative.' }
    reserve = BigInt(c)
    value = String(c)
  } else {
    if (!PERCENT.test(text)) {
      return { ok: false, error: 'Enter a percentage between 0 and 100 (up to 4 decimals).' }
    }
    const [whole = '0', frac = ''] = text.split('.')
    const scaled = BigInt(whole) * 10000n + BigInt(frac.padEnd(4, '0'))
    if (scaled > 1_000_000n) return { ok: false, error: 'The percentage cannot exceed 100.' }
    reserve = roundHalfUp(net * scaled, 1_000_000n)
    value = text
  }
  if (reserve > net) return { ok: false, error: 'The reserve cannot exceed the net profit.' }
  return { ok: true, value, reserve, distributable: net - reserve }
}

/** aria props for an invalid form field (error text rendered with id `${id}-error`). */
export const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

/* ---------------------------------------------------------------------------------------------- */
/* Data access                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

export const profitQueryKey = ['profit-sharing'] as const
export const periodsQueryKey = ['profit-sharing', 'periods'] as const
export const periodQueryKey = (id: string) => ['profit-sharing', 'period', id] as const
export const adjustmentsQueryKey = (id: string) => ['profit-sharing', 'adjustments', id] as const
export const netProfitQueryKey = (start: string, end: string) =>
  ['profit-sharing', 'net-profit', start, end] as const

export async function fetchPeriods(client: TypedSupabaseClient): Promise<ProfitPeriod[]> {
  const { data, error } = await client
    .from('profit_sharing_periods')
    .select(PERIOD_COLUMNS)
    .order('period_start', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as ProfitPeriodRow[]).map(toProfitPeriod)
}

export async function fetchPeriod(client: TypedSupabaseClient, id: string): Promise<ProfitPeriod> {
  const { data, error } = await client
    .from('profit_sharing_periods')
    .select(PERIOD_COLUMNS)
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('Profit-sharing period not found.')
  return toProfitPeriod(data as unknown as ProfitPeriodRow)
}

export async function fetchAdjustments(
  client: TypedSupabaseClient,
  periodId: string,
): Promise<AdjustmentRow[]> {
  const { data, error } = await client
    .from('profit_period_adjustments')
    .select(ADJUSTMENT_COLUMNS)
    .eq('period_id', periodId)
    .order('requested_at', { ascending: false })
  if (error) throw new Error(error.message)
  return (data ?? []) as unknown as AdjustmentRow[]
}

export async function fetchNetProfit(
  client: TypedSupabaseClient,
  start: string,
  end: string,
): Promise<NetProfitBreakdown> {
  const { data, error } = await client
    .rpc('compute_net_profit', { p_start: start, p_end: end })
    .select(NET_PROFIT_COLUMNS)
  if (error) throw new Error(error.message)
  return toBreakdown(
    (data ?? []) as unknown as { category: string; kind: string; amount_centavos: string }[],
  )
}

export async function createPeriod(
  client: TypedSupabaseClient,
  args: PeriodConfigArgs,
): Promise<string> {
  const { data, error } = await client.rpc('create_profit_period', args)
  if (error) throw new Error(error.message)
  return data
}

export async function updateDraft(
  client: TypedSupabaseClient,
  periodId: string,
  args: PeriodConfigArgs,
): Promise<void> {
  const { error } = await client.rpc('update_profit_period_draft', {
    p_period_id: periodId,
    ...args,
  })
  if (error) throw new Error(error.message)
}

export async function approveNetProfit(
  client: TypedSupabaseClient,
  args: NetProfitArgs,
): Promise<void> {
  const { error } = await client.rpc('approve_net_profit', args)
  if (error) throw new Error(error.message)
}

export type ReserveArgs = { p_period_id: string; p_mode: ReserveMode; p_value: string }

export async function approveReserve(
  client: TypedSupabaseClient,
  args: ReserveArgs,
): Promise<void> {
  const { error } = await client.rpc('approve_reserve', args)
  if (error) throw new Error(error.message)
}

/* ---------------------------------------------------------------------------------------------- */
/* Late postings (D22)                                                                             */
/* ---------------------------------------------------------------------------------------------- */

export const LATE_POSTING_COLUMNS =
  'id, transaction_id, txn_code, approval_status, affected_period_id, affected_period_code, ' +
  'affected_period_status, original_txn_date, entered_at, booking_on, entered_by, ' +
  'entered_by_name, amount_centavos::text, txn_type, direction, category, status, ' +
  'resolution_reason, resolved_at, self_resolved, attributed_period_code, attributed_period_status, ' +
  'can_restate'

export type LatePostingStatus = 'flagged' | 'resolved_current_period' | 'resolved_restated'

export type LatePostingRow = {
  id: string
  transaction_id: string
  txn_code: string
  approval_status: string
  affected_period_id: string
  affected_period_code: string
  affected_period_status: PeriodStatus
  original_txn_date: string
  entered_at: string
  booking_on: string
  entered_by: string
  entered_by_name: string | null
  amount_centavos: string
  txn_type: string
  direction: 'in' | 'out'
  category: string
  status: LatePostingStatus
  resolution_reason: string | null
  resolved_at: string | null
  self_resolved: boolean
  attributed_period_code: string | null
  attributed_period_status: PeriodStatus | null
  can_restate: boolean
}

export const LATE_STATUS_LABELS: Record<LatePostingStatus, string> = {
  flagged: 'Flagged — counted in an open period',
  resolved_current_period: 'Kept in current period',
  resolved_restated: 'Restated into original period',
}

export const latePostingsQueryKey = (periodId: string | null) =>
  ['profit-sharing', 'late-postings', periodId ?? 'all'] as const

export async function fetchLatePostings(
  client: TypedSupabaseClient,
  periodId: string | null,
): Promise<LatePostingRow[]> {
  const base = client.from('late_posted_transaction_details').select(LATE_POSTING_COLUMNS)
  const query = periodId === null ? base : base.eq('affected_period_id', periodId)
  const { data, error } = await query.order('entered_at', { ascending: false })
  if (error) throw new Error(error.message)
  return (data ?? []) as unknown as LatePostingRow[]
}

export type ResolveLateArgs = { id: string; option: 'current' | 'restate'; reason: string }

/** Option A → resolve_late_posting_current_period; Option B → resolve_late_posting_restate. */
export async function resolveLatePosting(
  client: TypedSupabaseClient,
  args: ResolveLateArgs,
): Promise<void> {
  const fn =
    args.option === 'current'
      ? 'resolve_late_posting_current_period'
      : 'resolve_late_posting_restate'
  const { error } = await client.rpc(fn, { p_id: args.id, p_reason: args.reason.trim() })
  if (error) throw new Error(error.message)
}
