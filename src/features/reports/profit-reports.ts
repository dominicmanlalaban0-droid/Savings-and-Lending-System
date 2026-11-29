/**
 * S37 · Profit-sharing reports (spec §4 M8 Profit-Sharing Reports, M7; D18, D20–D24).
 *
 * Figures are the stored, approved values — nothing is recomputed client-side:
 *   - `profit_sharing_periods` (computed / override / approved net profit, reserve mode / value /
 *     amount, distributable — the DB enforces reserve = f(net, mode, value) and
 *     distributable = net − reserve);
 *   - `profit_share_runs` / `profit_share_lines` (the D20 calculation: weights, raw share,
 *     largest-remainder rounding adjustment, final share);
 *   - `profit_share_credits` (D23 Profit-Sharing Credit codes per member);
 *   - `profit_period_adjustments` and `late_posted_transaction_details` (D21/D22).
 * Identities asserted at fetch time: distributable = approved net − reserve per period, and
 * Σ final shares of the eligible members = the run's distributable exactly.
 */
import {
  BASIS_LABELS,
  PERIOD_COLUMNS,
  STATUS_LABELS,
  toProfitPeriod,
} from '@/features/profit-sharing/periods'
import type { ProfitPeriod, ProfitPeriodRow, ReserveMode } from '@/features/profit-sharing/periods'
import { weightPercent } from '@/features/profit-sharing/posting'
import {
  LINE_COLUMNS,
  RUN_COLUMNS,
  RUN_STATUS_LABELS,
  formatRawShare,
  toShareLine,
  toShareRun,
  type LineRow,
  type RunRow,
  type ShareLine,
  type ShareRun,
} from '@/features/profit-sharing/shares'
import { roundDecimalCentavos } from '@/features/profit-sharing/calc'
import { parseExactCentavos } from '@/features/finance/ledger'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  ReportUserError,
  choiceValue,
  fetchAllPages,
  formatMoneyBig,
  formatReportDate,
  manilaDateOf,
  type GetClient,
  type ReportDefinition,
  type ReportFilters,
  type StatusOption,
} from './framework'
import { fetchAdminLabels } from './loan-data'

/* ------------------------------------------------------------------------------------------ */
/* Data                                                                                        */
/* ------------------------------------------------------------------------------------------ */

export type ReportPeriod = ProfitPeriod & {
  profitApprovedBy: string | null
  reserveApprovedBy: string | null
}

/** Every profit period, oldest first; distributable = approved net − reserve is asserted. */
export async function fetchReportPeriods(client: TypedSupabaseClient): Promise<ReportPeriod[]> {
  const rows = await fetchAllPages<ProfitPeriodRow>((from, to) =>
    client
      .from('profit_sharing_periods')
      .select(PERIOD_COLUMNS)
      .order('period_start', { ascending: true })
      .range(from, to),
  )
  return rows.map((row) => {
    const p = toProfitPeriod(row)
    if (
      p.distributableProfit !== null &&
      (p.approvedNetProfit === null ||
        p.approvedReserve === null ||
        p.approvedNetProfit - p.approvedReserve !== p.distributableProfit)
    ) {
      throw new Error(`${p.code}: distributable ≠ approved net profit − reserve`)
    }
    return {
      ...p,
      profitApprovedBy: row.profit_approved_by,
      reserveApprovedBy: row.reserve_approved_by,
    }
  })
}

export const periodLabel = (p: Pick<ProfitPeriod, 'code' | 'name' | 'periodStart' | 'periodEnd'>) =>
  `${p.code} · ${p.name} (${formatReportDate(p.periodStart)} – ${formatReportDate(p.periodEnd)})`

/** Profit-period drop-down options, newest first (value = period id). */
export async function loadPeriodOptions(getClient: GetClient): Promise<StatusOption[]> {
  const periods = await fetchReportPeriods(await getClient())
  return [...periods].reverse().map((p) => ({ value: p.id, label: periodLabel(p) }))
}

export const PERIOD_CHOICE = {
  id: 'period',
  label: 'Profit period',
  required: true,
  loadOptions: loadPeriodOptions,
} as const

/** The chosen period (required filter) or a user-facing error. */
export function chosenPeriod(
  periods: readonly ReportPeriod[],
  filters: ReportFilters,
): ReportPeriod {
  const id = choiceValue(filters, 'period')
  const period = periods.find((p) => p.id === id)
  if (!period) throw new ReportUserError('Choose a profit period for this report.')
  return period
}

export type ReportRun = ShareRun & {
  approvedBy: string | null
  postedBy: string | null
  postedAt: string | null
  postingSelfApproved: boolean
}

type ReportRunRow = RunRow & {
  posted_by: string | null
  posted_at: string | null
  posting_self_approved: boolean
}

const REPORT_RUN_COLUMNS = `${RUN_COLUMNS}, posted_by, posted_at, posting_self_approved`

export async function fetchReportRuns(
  client: TypedSupabaseClient,
  periodId: string | null,
): Promise<ReportRun[]> {
  const rows = await fetchAllPages<ReportRunRow>((from, to) => {
    let q = client.from('profit_share_runs').select(REPORT_RUN_COLUMNS)
    if (periodId) q = q.eq('period_id', periodId)
    return q.order('run_no', { ascending: true }).range(from, to)
  })
  return rows.map((r) => ({
    ...toShareRun(r),
    approvedBy: r.approved_by,
    postedBy: r.posted_by,
    postedAt: r.posted_at,
    postingSelfApproved: r.posting_self_approved,
  }))
}

/** The period's live (not superseded) run, if any — at most one exists (DB unique index). */
export const liveRun = <R extends Pick<ShareRun, 'periodId' | 'status'>>(
  runs: readonly R[],
  periodId: string,
): R | null => runs.find((r) => r.periodId === periodId && r.status !== 'superseded') ?? null

export async function fetchRunLines(
  client: TypedSupabaseClient,
  runId: string,
): Promise<ShareLine[]> {
  const rows = await fetchAllPages<LineRow>((from, to) =>
    client
      .from('profit_share_lines')
      .select(LINE_COLUMNS)
      .eq('run_id', runId)
      .order('member_code', { ascending: true })
      .range(from, to),
  )
  return rows.map(toShareLine)
}

/** Throws unless Σ final shares of the eligible lines = distributable (D20, exact). */
export function assertSharesSum(run: Pick<ShareRun, 'distributable'>, lines: readonly ShareLine[]) {
  const sum = lines.filter((l) => l.eligible).reduce((s, l) => s + l.final, 0n)
  if (sum !== run.distributable) {
    throw new Error('Σ final shares does not equal the distributable profit')
  }
  return sum
}

export type CreditLink = { code: string; memberId: string; reversesId: string | null; id: string }

export async function fetchRunCredits(
  client: TypedSupabaseClient,
  filter: { runId?: string; periodId?: string },
): Promise<(CreditLink & { amount: bigint; runId: string })[]> {
  const rows = await fetchAllPages<{
    id: string
    credit_code: string
    run_id: string
    member_id: string
    amount_centavos: string
    reverses_credit_id: string | null
  }>((from, to) => {
    let q = client
      .from('profit_share_credits')
      .select('id, credit_code, run_id, member_id, amount_centavos::text, reverses_credit_id')
    if (filter.runId) q = q.eq('run_id', filter.runId)
    if (filter.periodId) q = q.eq('period_id', filter.periodId)
    return q.order('credit_code', { ascending: true }).range(from, to)
  })
  return rows.map((r) => ({
    id: r.id,
    code: r.credit_code,
    runId: r.run_id,
    memberId: r.member_id,
    amount: parseExactCentavos(r.amount_centavos),
    reversesId: r.reverses_credit_id,
  }))
}

/** member id → "PSC-000001" or "PSC-000001 (reversed by PSC-000004)". */
export function creditCodesByMember(credits: readonly CreditLink[]): Map<string, string> {
  const reversedBy = new Map(
    credits.flatMap((c) => (c.reversesId ? [[c.reversesId, c.code] as const] : [])),
  )
  const out = new Map<string, string>()
  for (const c of credits) {
    if (c.reversesId) continue
    const rev = reversedBy.get(c.id)
    const text = rev ? `${c.code} (reversed by ${rev})` : c.code
    const prev = out.get(c.memberId)
    out.set(c.memberId, prev ? `${prev}, ${text}` : text)
  }
  return out
}

export const RESERVE_MODE_LABELS: Record<ReserveMode, string> = {
  fixed: 'Fixed amount',
  percent: 'Percentage',
}

/** fixed: centavos text → "₱1,000.00"; percent: "10" → "10%". */
export function reserveValueText(mode: ReserveMode | null, value: string | null): string | null {
  if (mode === null || value === null) return null
  return mode === 'fixed' ? formatMoneyBig(parseExactCentavos(value)) : `${value}%`
}

/* ------------------------------------------------------------------------------------------ */
/* Annual Profit Summary                                                                       */
/* ------------------------------------------------------------------------------------------ */

export type AdjustmentInfo = {
  periodId: string
  code: string
  kind: string
  status: string
  amount: bigint | null
  approvedBy: string | null
  approvedAt: string | null
  selfApproved: boolean
}

export type LateInfo = {
  code: string
  affectedPeriodId: string
  attributedPeriodCode: string | null
  status: string
  selfResolved: boolean
}

export type ProfitSummaryRow = {
  period: ReportPeriod
  run: ReportRun | null
  approvals: string
  lateAffecting: string | null
  adjustments: string | null
  restatementDelta: bigint | null
}

const on = (at: string | null) => (at ? ` on ${formatReportDate(manilaDateOf(at))}` : '')

/** Approval trail with the D18 self flags, e.g. "Net profit: A on …; Shares: B … (Self-Approved)". */
export function approvalsText(
  period: ReportPeriod,
  run: ReportRun | null,
  label: (id: string | null) => string,
): string {
  const parts: string[] = []
  if (period.profitApprovedAt) {
    parts.push(`Net profit: ${label(period.profitApprovedBy)}${on(period.profitApprovedAt)}`)
  }
  if (period.reserveApprovedAt) {
    parts.push(`Reserve: ${label(period.reserveApprovedBy)}${on(period.reserveApprovedAt)}`)
  }
  if (run?.approvedAt) {
    parts.push(
      `Shares (run ${run.runNo}): ${label(run.approvedBy)}${on(run.approvedAt)}` +
        (run.selfApproved ? ' (Self-Approved)' : ''),
    )
  }
  if (run?.postedAt) {
    parts.push(
      `Posted: ${label(run.postedBy)}${on(run.postedAt)}` +
        (run.postingSelfApproved ? ' (Self-Posted)' : ''),
    )
  }
  return parts.length === 0 ? 'Not yet approved' : parts.join('; ')
}

export function profitSummaryRows(
  periods: readonly ReportPeriod[],
  runs: readonly ReportRun[],
  adjustments: readonly AdjustmentInfo[],
  late: readonly LateInfo[],
  label: (id: string | null) => string,
): ProfitSummaryRow[] {
  return periods.map((period) => {
    const run = liveRun(runs, period.id)
    const own = adjustments.filter((a) => a.periodId === period.id)
    const lateOwn = late.filter((l) => l.affectedPeriodId === period.id)
    const approvedDeltas = own.filter((a) => a.status === 'approved' && a.amount !== null)
    return {
      period,
      run,
      approvals: approvalsText(period, run, label),
      lateAffecting:
        lateOwn.length === 0
          ? null
          : `${lateOwn.length}: ` +
            lateOwn
              .map(
                (l) =>
                  `${l.code} → ${l.status === 'resolved_restated' ? 'restated' : (l.attributedPeriodCode ?? 'unassigned')}` +
                  (l.selfResolved ? ' (Self-resolved)' : ''),
              )
              .join(', '),
      adjustments:
        own.length === 0
          ? null
          : own
              .map(
                (a) =>
                  `${a.code} ${a.kind} ${a.status}` +
                  (a.status === 'approved'
                    ? ` by ${label(a.approvedBy)}${on(a.approvedAt)}${a.selfApproved ? ' (Self-approved)' : ''}`
                    : ''),
              )
              .join('; '),
      restatementDelta:
        approvedDeltas.length === 0
          ? null
          : approvedDeltas.reduce((s, a) => s + (a.amount ?? 0n), 0n),
    }
  })
}

type AdjustmentRowRaw = {
  period_id: string
  adjustment_code: string
  kind: string
  status: string
  adjustment_centavos: string | null
  approved_by: string | null
  approved_at: string | null
  self_approved: boolean
}

type LateRowRaw = {
  txn_code: string
  affected_period_id: string
  attributed_period_code: string | null
  status: string
  self_resolved: boolean
}

export const annualProfitSummaryReport: ReportDefinition<ProfitSummaryRow> = {
  id: 'annual-profit-summary',
  title: 'Annual Profit Summary',
  description:
    'Per profit period: computed vs approved net profit, override and reason, reserve mode / ' +
    'value / amount, distributable profit, status, D22 late-posted items, restatements and the ' +
    'approval trail with D18 self flags.',
  columns: [
    { id: 'code', header: 'Period', type: 'text', value: (r) => r.period.code },
    { id: 'name', header: 'Name', type: 'text', value: (r) => r.period.name },
    { id: 'start', header: 'Start', type: 'date', value: (r) => r.period.periodStart },
    { id: 'end', header: 'End', type: 'date', value: (r) => r.period.periodEnd },
    { id: 'status', header: 'Status', type: 'text', value: (r) => STATUS_LABELS[r.period.status] },
    { id: 'basis', header: 'Basis', type: 'text', value: (r) => BASIS_LABELS[r.period.basis] },
    {
      id: 'computed',
      header: 'Computed net profit',
      type: 'money',
      value: (r) => r.period.computedNetProfit,
      total: true,
    },
    {
      id: 'override',
      header: 'Override net profit',
      type: 'money',
      value: (r) => r.period.overrideNetProfit,
    },
    {
      id: 'override_reason',
      header: 'Override reason',
      type: 'text',
      value: (r) => r.period.overrideReason,
    },
    {
      id: 'approved',
      header: 'Approved net profit',
      type: 'money',
      value: (r) => r.period.approvedNetProfit,
      total: true,
    },
    {
      id: 'reserve_mode',
      header: 'Reserve mode',
      type: 'text',
      value: (r) => (r.period.reserveMode ? RESERVE_MODE_LABELS[r.period.reserveMode] : null),
    },
    {
      id: 'reserve_value',
      header: 'Reserve value',
      type: 'text',
      value: (r) => reserveValueText(r.period.reserveMode, r.period.reserveValue),
    },
    {
      id: 'reserve',
      header: 'Reserve amount',
      type: 'money',
      value: (r) => r.period.approvedReserve,
      total: true,
    },
    {
      id: 'distributable',
      header: 'Distributable profit',
      type: 'money',
      value: (r) => r.period.distributableProfit,
      total: true,
    },
    {
      id: 'run_status',
      header: 'Distribution',
      type: 'text',
      value: (r) => (r.run ? `Run ${r.run.runNo}: ${RUN_STATUS_LABELS[r.run.status]}` : null),
    },
    { id: 'late', header: 'Late-posted items', type: 'text', value: (r) => r.lateAffecting },
    { id: 'adjustments', header: 'Adjustments', type: 'text', value: (r) => r.adjustments },
    {
      id: 'restatement',
      header: 'Restatement Δ net profit',
      type: 'money',
      value: (r) => r.restatementDelta,
    },
    { id: 'approvals', header: 'Approvals (D18 flags)', type: 'text', value: (r) => r.approvals },
  ],
  filters: {},
  notice:
    'Approved figures are the locked values; late-posted items (D22) dated in an approved ' +
    'period count in the open period shown unless restated.',
  getRowId: (r) => r.period.id,
  totals: { label: (rows) => `Periods: ${rows.length}` },
  fetch: async (_filters, getClient) => {
    const client = await getClient()
    const [periods, runs, adjustments, late] = await Promise.all([
      fetchReportPeriods(client),
      fetchReportRuns(client, null),
      fetchAllPages<AdjustmentRowRaw>((from, to) =>
        client
          .from('profit_period_adjustments')
          .select(
            'period_id, adjustment_code, kind, status, adjustment_centavos::text, approved_by, ' +
              'approved_at, self_approved',
          )
          .order('adjustment_code', { ascending: true })
          .range(from, to),
      ),
      fetchAllPages<LateRowRaw>((from, to) =>
        client
          .from('late_posted_transaction_details')
          .select('txn_code, affected_period_id, attributed_period_code, status, self_resolved')
          .order('txn_code', { ascending: true })
          .range(from, to),
      ),
    ])
    const labels = await fetchAdminLabels(client, [
      ...periods.flatMap((p) => [p.profitApprovedBy, p.reserveApprovedBy]),
      ...runs.flatMap((r) => [r.approvedBy, r.postedBy]),
      ...adjustments.map((a) => a.approved_by),
    ])
    return profitSummaryRows(
      periods,
      runs,
      adjustments.map((a) => ({
        periodId: a.period_id,
        code: a.adjustment_code,
        kind: a.kind,
        status: a.status,
        amount: a.adjustment_centavos === null ? null : parseExactCentavos(a.adjustment_centavos),
        approvedBy: a.approved_by,
        approvedAt: a.approved_at,
        selfApproved: a.self_approved,
      })),
      late.map((l) => ({
        code: l.txn_code,
        affectedPeriodId: l.affected_period_id,
        attributedPeriodCode: l.attributed_period_code,
        status: l.status,
        selfResolved: l.self_resolved,
      })),
      (id) => (id ? (labels.get(id) ?? id) : '—'),
    )
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Member Profit Distribution                                                                  */
/* ------------------------------------------------------------------------------------------ */

export type DistributionRow = { line: ShareLine; run: ShareRun; credit: string | null }

/** Exact decimal ratio → percent cell text without the "%" (e.g. "0.3" → "30.0000"). */
export const weightCell = (weight: string) => weightPercent(weight).replace(/%$/, '')

export const memberProfitDistributionReport: ReportDefinition<DistributionRow> = {
  id: 'member-profit-distribution',
  title: 'Member Profit Distribution',
  description:
    'The approved or posted profit-share run of a period with every D20 column per member and ' +
    'the posted Profit-Sharing Credit codes. Σ final shares = distributable profit.',
  columns: [
    { id: 'member_code', header: 'Member ID', type: 'text', value: (r) => r.line.memberCode },
    { id: 'name', header: 'Member name', type: 'text', value: (r) => r.line.memberName },
    {
      id: 'eligible_amount',
      header: 'Eligible amount',
      type: 'money',
      value: (r) => roundDecimalCentavos(r.line.eligibleAmount).value,
    },
    {
      id: 'total_eligible',
      header: 'Total eligible',
      type: 'money',
      value: (r) => roundDecimalCentavos(r.run.totalEligible).value,
    },
    { id: 'weight', header: 'Weight', type: 'percent', value: (r) => weightCell(r.line.weight) },
    { id: 'net', header: 'Net profit', type: 'money', value: (r) => r.run.netProfit },
    { id: 'reserve', header: 'Reserve', type: 'money', value: (r) => r.run.reserve },
    {
      id: 'distributable',
      header: 'Distributable',
      type: 'money',
      value: (r) => r.run.distributable,
    },
    {
      id: 'calculated',
      header: 'Calculated share (exact)',
      type: 'text',
      value: (r) => formatRawShare(r.line.rawShare),
    },
    {
      id: 'adjustment',
      header: 'Rounding adjustment',
      type: 'money',
      value: (r) => r.line.adjustment,
      total: true,
    },
    { id: 'final', header: 'Final share', type: 'money', value: (r) => r.line.final, total: true },
    {
      id: 'eligibility',
      header: 'Eligibility',
      type: 'text',
      value: (r) => (r.line.eligible ? 'Eligible' : 'Ineligible'),
    },
    {
      id: 'reason',
      header: 'Reason',
      type: 'text',
      value: (r) =>
        [
          r.line.reason,
          r.line.override
            ? `Admin ${r.line.override}: ${r.line.overrideReason ?? ''}`.trim()
            : null,
        ]
          .filter(Boolean)
          .join(' · ') || null,
    },
    { id: 'credit', header: 'Profit-Sharing Credit', type: 'text', value: (r) => r.credit },
  ],
  filters: { choices: [PERIOD_CHOICE] },
  notice:
    'Amounts in centavos are exact; an average-daily-balance eligible amount is shown rounded ' +
    'to the centavo (the weight and calculated share are exact).',
  getRowId: (r) => r.line.memberId,
  totals: {
    label: (rows) =>
      `Members: ${rows.length} (eligible ${rows.filter((r) => r.line.eligible).length})`,
  },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const periods = await fetchReportPeriods(client)
    const period = chosenPeriod(periods, filters)
    const runs = await fetchReportRuns(client, period.id)
    const run = liveRun(runs, period.id)
    if (!run || (run.status !== 'approved' && run.status !== 'posted')) {
      throw new ReportUserError(
        `${period.code} has no approved or posted profit-share distribution yet.`,
      )
    }
    const [lines, credits] = await Promise.all([
      fetchRunLines(client, run.id),
      fetchRunCredits(client, { runId: run.id }),
    ])
    assertSharesSum(run, lines)
    const codes = creditCodesByMember(credits)
    return lines.map((line) => ({ line, run, credit: codes.get(line.memberId) ?? null }))
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Reserve Allocation                                                                          */
/* ------------------------------------------------------------------------------------------ */

export type ReserveRow = { period: ReportPeriod; cumulative: bigint }

/** Periods with an approved reserve, oldest first, with the running cumulative reserve. */
export function reserveRows(periods: readonly ReportPeriod[]): ReserveRow[] {
  let cumulative = 0n
  return periods
    .filter((p) => p.approvedReserve !== null)
    .sort((a, b) => (a.periodStart < b.periodStart ? -1 : 1))
    .map((period) => {
      cumulative += period.approvedReserve ?? 0n
      return { period, cumulative }
    })
}

export const reserveAllocationReport: ReportDefinition<ReserveRow> = {
  id: 'reserve-allocation',
  title: 'Reserve Allocation',
  description:
    'Per profit period with an approved reserve: approved net profit, reserve mode and value, ' +
    'reserve amount, distributable profit and the cumulative reserve.',
  columns: [
    { id: 'code', header: 'Period', type: 'text', value: (r) => r.period.code },
    { id: 'name', header: 'Name', type: 'text', value: (r) => r.period.name },
    { id: 'start', header: 'Start', type: 'date', value: (r) => r.period.periodStart },
    { id: 'end', header: 'End', type: 'date', value: (r) => r.period.periodEnd },
    {
      id: 'net',
      header: 'Approved net profit',
      type: 'money',
      value: (r) => r.period.approvedNetProfit,
      total: true,
    },
    {
      id: 'mode',
      header: 'Reserve mode',
      type: 'text',
      value: (r) => (r.period.reserveMode ? RESERVE_MODE_LABELS[r.period.reserveMode] : null),
    },
    {
      id: 'value',
      header: 'Reserve value',
      type: 'text',
      value: (r) => reserveValueText(r.period.reserveMode, r.period.reserveValue),
    },
    {
      id: 'reserve',
      header: 'Reserve amount',
      type: 'money',
      value: (r) => r.period.approvedReserve,
      total: true,
    },
    {
      id: 'distributable',
      header: 'Distributable profit',
      type: 'money',
      value: (r) => r.period.distributableProfit,
      total: true,
    },
    { id: 'cumulative', header: 'Cumulative reserve', type: 'money', value: (r) => r.cumulative },
    { id: 'status', header: 'Status', type: 'text', value: (r) => STATUS_LABELS[r.period.status] },
  ],
  filters: {},
  getRowId: (r) => r.period.id,
  totals: { label: (rows) => `Periods: ${rows.length}` },
  fetch: async (_filters, getClient) => reserveRows(await fetchReportPeriods(await getClient())),
}
