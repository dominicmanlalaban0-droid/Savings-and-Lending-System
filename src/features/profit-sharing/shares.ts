/**
 * S32 · Profit-share runs and lines (spec M7, D18, D20, D24): mapping and data access.
 * Money and exact ratios are selected as `::text` and parsed without floats.
 */
import type { TypedSupabaseClient } from '@/lib/supabase'
import { parseExactCentavos } from '@/features/finance/ledger'
import { formatAmount, type ProfitBasis } from './periods'
import { roundDecimalCentavos, type StoredLine } from './calc'

export const RUNS_LOAD_FAILED = 'Could not load the profit-sharing calculation.'

/** Decimal centavo text → pesos; whole centavos exact, otherwise "≈" rounded half-up (D7). */
export function formatDecimalAmount(text: string): string {
  const { value, exact } = roundDecimalCentavos(text)
  return `${exact ? '' : '≈ '}${formatAmount(value)}`
}

/** Exact raw share (centavos text) as pesos with up to 6 decimals, "…" when truncated. */
export function formatRawShare(text: string): string {
  const [int = '0', frac = ''] = text.split('.')
  const whole = BigInt(int)
  const pesos = formatAmount((whole / 100n) * 100n).replace(/\.00$/, '')
  const digits = `${(whole % 100n).toString().padStart(2, '0')}${frac}`
  const shown = digits.slice(0, 6).replace(/^(\d{2}\d*?)0+$/, '$1')
  return `${pesos}.${shown}${/[1-9]/.test(digits.slice(6)) ? '…' : ''}`
}

export type RunStatus = 'preliminary' | 'approved' | 'posted' | 'superseded'

/** D24: approval and posting are separate — an approved run waits for "Post Distribution" (S33). */
export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  preliminary: 'Preliminary',
  approved: 'Approved – Ready to Post',
  posted: 'Posted',
  superseded: 'Superseded',
}

export const RUN_COLUMNS =
  'id, period_id, run_no, status, basis, basis_days, net_profit_centavos::text, ' +
  'reserve_centavos::text, distributable_centavos::text, total_eligible::text, ' +
  'total_eligible_units::text, eligible_count, member_count, calculated_at, approved_by, ' +
  'approved_at, self_approved, notes'

export const LINE_COLUMNS =
  'member_id, member_code, member_name, date_joined, status_at_cutoff, eligibility_status, ' +
  'ineligibility_reason, eligible_amount::text, eligible_units::text, weight::text, ' +
  'raw_share::text, floor_share_centavos::text, share_remainder::text, ' +
  'rounding_adjustment_centavos::text, final_share_centavos::text, admin_override, override_reason'

export type RunRow = {
  id: string
  period_id: string
  run_no: number
  status: RunStatus
  basis: ProfitBasis
  basis_days: number
  net_profit_centavos: string
  reserve_centavos: string
  distributable_centavos: string
  total_eligible: string
  total_eligible_units: string
  eligible_count: number
  member_count: number
  calculated_at: string
  approved_by: string | null
  approved_at: string | null
  self_approved: boolean
  notes: string | null
}

export type LineRow = {
  member_id: string
  member_code: string
  member_name: string
  date_joined: string
  status_at_cutoff: string
  eligibility_status: 'eligible' | 'ineligible'
  ineligibility_reason: string | null
  eligible_amount: string
  eligible_units: string
  weight: string
  raw_share: string
  floor_share_centavos: string
  share_remainder: string
  rounding_adjustment_centavos: string
  final_share_centavos: string
  admin_override: 'include' | 'exclude' | null
  override_reason: string | null
}

export type ShareRun = {
  periodId: string
  id: string
  runNo: number
  status: RunStatus
  basis: ProfitBasis
  basisDays: number
  netProfit: bigint
  reserve: bigint
  distributable: bigint
  /** Exact decimal text (30 decimals for the average-daily-balance basis). */
  totalEligible: string
  totalUnits: bigint
  eligibleCount: number
  memberCount: number
  calculatedAt: string
  approvedAt: string | null
  selfApproved: boolean
  notes: string | null
}

export type ShareLine = StoredLine & {
  memberName: string
  dateJoined: string
  statusAtCutoff: string
  reason: string | null
  eligibleAmount: string
  weight: string
  rawShare: string
  override: 'include' | 'exclude' | null
  overrideReason: string | null
}

const int = (text: string): bigint => parseExactCentavos(text)

export function toShareRun(r: RunRow): ShareRun {
  return {
    id: r.id,
    periodId: r.period_id,
    runNo: r.run_no,
    status: r.status,
    basis: r.basis,
    basisDays: r.basis_days,
    netProfit: int(r.net_profit_centavos),
    reserve: int(r.reserve_centavos),
    distributable: int(r.distributable_centavos),
    totalEligible: r.total_eligible,
    totalUnits: int(r.total_eligible_units),
    eligibleCount: r.eligible_count,
    memberCount: r.member_count,
    calculatedAt: r.calculated_at,
    approvedAt: r.approved_at,
    selfApproved: r.self_approved,
    notes: r.notes,
  }
}

export function toShareLine(l: LineRow): ShareLine {
  return {
    memberId: l.member_id,
    memberCode: l.member_code,
    memberName: l.member_name,
    dateJoined: l.date_joined,
    statusAtCutoff: l.status_at_cutoff,
    eligible: l.eligibility_status === 'eligible',
    reason: l.ineligibility_reason,
    eligibleAmount: l.eligible_amount,
    units: int(l.eligible_units),
    weight: l.weight,
    rawShare: l.raw_share,
    floor: int(l.floor_share_centavos),
    remainder: int(l.share_remainder),
    adjustment: int(l.rounding_adjustment_centavos),
    final: int(l.final_share_centavos),
    override: l.admin_override,
    overrideReason: l.override_reason,
  }
}

/* ---------------------------------------------------------------------------------------------- */

export const runsQueryKey = (periodId: string) => ['profit-sharing', 'runs', periodId] as const
export const linesQueryKey = (runId: string) => ['profit-sharing', 'lines', runId] as const
export const ownMemberQueryKey = ['profit-sharing', 'own-member'] as const

/** All runs of a period, newest first (superseded runs are kept for the record). */
export async function fetchRuns(
  client: TypedSupabaseClient,
  periodId: string,
): Promise<ShareRun[]> {
  const { data, error } = await client
    .from('profit_share_runs')
    .select(RUN_COLUMNS)
    .eq('period_id', periodId)
    .order('run_no', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as RunRow[]).map(toShareRun)
}

export async function fetchLines(client: TypedSupabaseClient, runId: string): Promise<ShareLine[]> {
  const { data, error } = await client
    .from('profit_share_lines')
    .select(LINE_COLUMNS)
    .eq('run_id', runId)
    .order('member_code', { ascending: true })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as LineRow[]).map(toShareLine)
}

/** D18: the signed-in admin's own member record(s) — for the self-approval warning. */
export async function fetchOwnMemberIds(client: TypedSupabaseClient): Promise<string[]> {
  const { data: auth } = await client.auth.getUser()
  const uid = auth.user?.id
  if (!uid) return []
  const { data, error } = await client
    .from('profiles')
    .select('linked_member_id, member_id')
    .eq('id', uid)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return [data?.linked_member_id, data?.member_id].filter((v): v is string => Boolean(v))
}

export type CalculateArgs = { p_period: string; p_notes?: string }
export type OverrideArgs = {
  p_run: string
  p_member: string
  p_action: 'include' | 'exclude' | 'clear'
  p_reason: string
}

export async function calculateShares(
  client: TypedSupabaseClient,
  args: CalculateArgs,
): Promise<string> {
  const { data, error } = await client.rpc('calculate_profit_shares', args)
  if (error) throw new Error(error.message)
  return data
}

export async function setOverride(
  client: TypedSupabaseClient,
  args: OverrideArgs,
): Promise<string> {
  const { data, error } = await client.rpc('set_profit_share_override', {
    ...args,
    p_reason: args.p_reason.trim(),
  })
  if (error) throw new Error(error.message)
  return data
}

/** Final approval only (D24): marks the run "Approved – Ready to Post"; nothing is posted. */
export async function approveRun(client: TypedSupabaseClient, runId: string): Promise<boolean> {
  const { data, error } = await client.rpc('approve_profit_share_run', { p_run: runId })
  if (error) throw new Error(error.message)
  return data
}
