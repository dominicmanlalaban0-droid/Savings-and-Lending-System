/**
 * S35 · Savings reports (spec §4 M8 Savings; D9, D23, D25, D26, D27).
 *
 * Official figures use verified contributions / withdrawals and posted Profit-Sharing Credits
 * only (see `savings-data.ts`). Pending payment confirmations appear ONLY in the Pending
 * Contributions report, clearly labelled as not counted. Money cells are bigint centavos.
 */
import { statusLabel } from '@/components/ui/status-badge'
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '@/features/contributions/contributions'
import {
  SCHEDULE_STATUSES,
  SCHEDULE_STATUS_LABELS,
  asScheduleStatus,
  type ScheduleStatus,
} from '@/features/contributions/schedules'
import { parseExactCentavos, type BigintValue } from '@/features/finance/ledger'
import { MEMBER_STATUSES } from '@/features/members/members'
import type { ISODate } from '@/lib/dates'
import {
  fetchAllPages,
  type GetClient,
  type ReportDefinition,
  type ReportFilters,
} from './framework'
import {
  ZERO_MEMBER_TOTALS,
  annualRows,
  historyRows,
  loadSavingsData,
  monthlyRows,
  totalsByMember,
  type HistoryRow,
  type MemberInfo,
  type MemberTotals,
  type PeriodRow,
} from './savings-data'

const methodLabel = (m: PaymentMethod | null) => (m ? PAYMENT_METHOD_LABELS[m] : null)

/* ------------------------------------------------------------------------------------------ */
/* Total Contributions                                                                         */
/* ------------------------------------------------------------------------------------------ */

export type TotalContributionsRow = MemberInfo & MemberTotals

/** Pure: one row per member (zero rows included), optionally filtered by member status. */
export function totalContributionsRows(
  data: Awaited<ReturnType<typeof loadSavingsData>>,
  filters: Pick<ReportFilters, 'asOf' | 'statuses'>,
): TotalContributionsRow[] {
  const totals = totalsByMember(data.entries, filters.asOf ?? null)
  return [...data.members.values()]
    .filter((m) => filters.statuses.length === 0 || filters.statuses.includes(m.status))
    .map((m) => ({ ...m, ...(totals.get(m.id) ?? ZERO_MEMBER_TOTALS) }))
}

export const totalContributionsReport: ReportDefinition<TotalContributionsRow> = {
  id: 'total-contributions',
  title: 'Total Contributions',
  description:
    'Per member as of a date: regular contributions, withdrawals, profit-sharing credits, ' +
    'current savings and eligible balance (verified / posted only).',
  columns: [
    { id: 'member_code', header: 'Member ID', type: 'text', value: (r) => r.code },
    { id: 'name', header: 'Name', type: 'text', value: (r) => r.name },
    { id: 'status', header: 'Status', type: 'text', value: (r) => statusLabel(r.status) },
    {
      id: 'contributions',
      header: 'Regular contributions',
      type: 'money',
      value: (r) => r.contributions,
      total: true,
    },
    {
      id: 'withdrawals',
      header: 'Withdrawals',
      type: 'money',
      value: (r) => r.withdrawals,
      total: true,
    },
    {
      id: 'credits',
      header: 'Profit-sharing credits',
      type: 'money',
      value: (r) => r.credits,
      total: true,
    },
    {
      id: 'savings',
      header: 'Current savings',
      type: 'money',
      value: (r) => r.savings,
      total: true,
    },
    {
      id: 'eligible',
      header: 'Eligible balance',
      type: 'money',
      value: (r) => r.eligible,
      total: true,
    },
    {
      id: 'credit_balance',
      header: 'Credit balance',
      type: 'money',
      value: (r) => r.creditBalance,
      total: true,
    },
  ],
  filters: {
    asOf: { label: 'As of' },
    member: true,
    status: {
      label: 'Member status',
      options: MEMBER_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })),
    },
  },
  getRowId: (r) => r.id,
  totals: { label: (rows) => `Grand total (${rows.length} members)` },
  fetch: async (filters, getClient) =>
    totalContributionsRows(
      await loadSavingsData(getClient, { memberId: filters.memberId, through: filters.asOf }),
      filters,
    ),
}

/* ------------------------------------------------------------------------------------------ */
/* Individual Contribution History                                                             */
/* ------------------------------------------------------------------------------------------ */

export const contributionHistoryReport: ReportDefinition<HistoryRow> = {
  id: 'contribution-history',
  title: 'Individual Contribution History',
  description:
    "One member's verified contributions, withdrawals (with the D25 component split), " +
    'reversals and profit-sharing credits, with a running savings balance.',
  columns: [
    { id: 'date', header: 'Date', type: 'date', value: (r) => r.date },
    { id: 'code', header: 'Code', type: 'text', value: (r) => r.code },
    { id: 'type', header: 'Type', type: 'text', value: (r) => r.type },
    { id: 'amount', header: 'Amount', type: 'money', value: (r) => r.amount, total: true },
    { id: 'method', header: 'Method', type: 'text', value: (r) => methodLabel(r.method) },
    { id: 'fund', header: 'Fund location', type: 'text', value: (r) => r.fundLocation },
    { id: 'status', header: 'Status', type: 'text', value: (r) => r.status },
    {
      id: 'from_credits',
      header: 'From credits',
      type: 'money',
      value: (r) => r.fromCredits,
      total: true,
    },
    {
      id: 'from_eligible',
      header: 'From eligible',
      type: 'money',
      value: (r) => r.fromEligible,
      total: true,
    },
    { id: 'balance', header: 'Running balance', type: 'money', value: (r) => r.balance },
  ],
  filters: { member: { required: true }, dateRange: { label: 'Transaction date' } },
  getRowId: (r) => r.id,
  totals: { label: 'Net change in period' },
  fetch: async (filters, getClient) => {
    if (!filters.memberId) return []
    // Read through today (not just `to`) so a row reversed after the period is still marked
    // "Reversed by …"; historyRows stops the running balance at `to`.
    const data = await loadSavingsData(getClient, { memberId: filters.memberId })
    return historyRows(data.entries, filters.from, filters.to)
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Monthly / Annual Contributions                                                              */
/* ------------------------------------------------------------------------------------------ */

const periodColumns: ReportDefinition<PeriodRow>['columns'] = [
  {
    id: 'contributions',
    header: 'Contributions',
    type: 'money',
    value: (r) => r.contributions,
    total: true,
  },
  {
    id: 'withdrawals',
    header: 'Withdrawals',
    type: 'money',
    value: (r) => r.withdrawals,
    total: true,
  },
  { id: 'net', header: 'Net', type: 'money', value: (r) => r.net, total: true },
  {
    id: 'credits',
    header: 'Profit-sharing credits',
    type: 'money',
    value: (r) => r.credits,
    total: true,
  },
]

export const monthlyContributionsReport: ReportDefinition<PeriodRow> = {
  id: 'monthly-contributions',
  title: 'Monthly Contributions',
  description:
    'Per month of a year: verified contributions, withdrawals, net and profit-sharing credits.',
  columns: [
    { id: 'period', header: 'Month', type: 'text', value: (r) => r.period },
    ...periodColumns,
  ],
  filters: { year: {}, member: true },
  getRowId: (r) => r.id,
  totals: { label: (rows) => `Total ${rows[0]?.year ?? ''}`.trim() },
  fetch: async (filters, getClient) => {
    const year = filters.year as number
    const data = await loadSavingsData(getClient, {
      memberId: filters.memberId,
      through: `${year}-12-31`,
    })
    return monthlyRows(data.entries, year)
  },
}

export const annualContributionsReport: ReportDefinition<PeriodRow> = {
  id: 'annual-contributions',
  title: 'Annual Contributions',
  description:
    'Per year: verified contributions, withdrawals, net and profit-sharing credits; ' +
    'optionally broken down per member.',
  columns: [
    { id: 'period', header: 'Year', type: 'text', value: (r) => r.period },
    { id: 'member', header: 'Member', type: 'text', value: (r) => r.memberLabel ?? 'All members' },
    ...periodColumns,
  ],
  filters: { yearRange: {}, member: true, toggle: { label: 'Per-member breakdown' } },
  getRowId: (r) => r.id,
  totals: { label: 'Total' },
  fetch: async (filters, getClient) => {
    const yearFrom = filters.yearFrom as number
    const yearTo = filters.yearTo as number
    const data = await loadSavingsData(getClient, {
      memberId: filters.memberId,
      through: `${yearTo}-12-31`,
    })
    return annualRows(data.entries, yearFrom, yearTo, filters.toggle ?? false, data.members)
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Pending Contributions                                                                       */
/* ------------------------------------------------------------------------------------------ */

export const PENDING_NOTICE =
  'Pending payment confirmations are NOT counted in any official total, balance or ' +
  'profit-sharing figure until an administrator verifies them.'

export type PendingRow = {
  id: string
  code: string
  memberCode: string
  memberName: string
  amount: bigint
  paidOn: ISODate
  method: PaymentMethod
  reference: string | null
  submittedAt: string
}

type PendingDbRow = {
  id: string
  submission_code: string
  amount_centavos: BigintValue
  paid_on: string
  payment_method: PaymentMethod
  reference_no: string | null
  submitted_at: string
  member: { member_code: string; full_name: string } | null
}

const submittedFormat = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Manila',
})

export const pendingContributionsReport: ReportDefinition<PendingRow> = {
  id: 'pending-contributions',
  title: 'Pending Contributions',
  description: 'Payment confirmations awaiting verification — not counted in official totals.',
  notice: PENDING_NOTICE,
  columns: [
    { id: 'code', header: 'Reference no.', type: 'text', value: (r) => r.code },
    { id: 'member_code', header: 'Member ID', type: 'text', value: (r) => r.memberCode },
    { id: 'member_name', header: 'Member', type: 'text', value: (r) => r.memberName },
    {
      id: 'amount',
      header: 'Amount (pending)',
      type: 'money',
      value: (r) => r.amount,
      total: true,
    },
    { id: 'paid_on', header: 'Paid on', type: 'date', value: (r) => r.paidOn },
    { id: 'method', header: 'Method', type: 'text', value: (r) => methodLabel(r.method) },
    { id: 'reference', header: 'Payment reference', type: 'text', value: (r) => r.reference },
    {
      id: 'submitted_at',
      header: 'Submitted at',
      type: 'text',
      value: (r) => submittedFormat.format(new Date(r.submittedAt)),
    },
  ],
  filters: { dateRange: { label: 'Paid on' }, member: true },
  getRowId: (r) => r.id,
  totals: { label: (rows) => `Pending total, ${rows.length} — NOT counted` },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const rows = await fetchAllPages<PendingDbRow>((from, to) => {
      let query = client
        .from('contribution_payment_submissions')
        .select(
          'id, submission_code, amount_centavos::text, paid_on, payment_method, reference_no, ' +
            'submitted_at, member:members(member_code, full_name)',
        )
        .eq('status', 'pending')
      if (filters.memberId) query = query.eq('member_id', filters.memberId)
      if (filters.from) query = query.gte('paid_on', filters.from)
      if (filters.to) query = query.lte('paid_on', filters.to)
      return query
        .order('submitted_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)
    })
    return rows.map((r) => ({
      id: r.id,
      code: r.submission_code,
      memberCode: r.member?.member_code ?? '',
      memberName: r.member?.full_name ?? '',
      amount: parseExactCentavos(r.amount_centavos),
      paidOn: r.paid_on,
      method: r.payment_method,
      reference: r.reference_no,
      submittedAt: r.submitted_at,
    }))
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Contribution Schedule Status (D27)                                                          */
/* ------------------------------------------------------------------------------------------ */

export type ScheduleReportRow = {
  id: string
  memberCode: string
  memberName: string
  dueDate: ISODate
  graceUntil: ISODate
  amountDue: bigint
  allocated: bigint
  status: ScheduleStatus
  /** Unpaid part of an item (never negative). */
  outstanding: bigint
  /** Outstanding amount of an overdue item; null otherwise. */
  overdue: bigint | null
}

type ScheduleDbRow = {
  id: string
  member_id: string
  due_date: string
  grace_until: string
  amount_due_centavos: BigintValue
  amount_allocated_centavos: BigintValue
  status: string
}

export function toScheduleReportRow(
  r: ScheduleDbRow,
  members: ReadonlyMap<string, { code: string; name: string }>,
): ScheduleReportRow {
  const amountDue = parseExactCentavos(r.amount_due_centavos)
  const allocated = parseExactCentavos(r.amount_allocated_centavos)
  const status = asScheduleStatus(r.status)
  const outstanding = amountDue > allocated ? amountDue - allocated : 0n
  const m = members.get(r.member_id)
  return {
    id: r.id,
    memberCode: m?.code ?? '',
    memberName: m?.name ?? '',
    dueDate: r.due_date,
    graceUntil: r.grace_until,
    amountDue,
    allocated,
    status,
    outstanding,
    overdue: status === 'overdue' ? outstanding : null,
  }
}

const SCHEDULE_ITEM_COLUMNS =
  'id, member_id, due_date, grace_until, amount_due_centavos::text, ' +
  'amount_allocated_centavos::text, status'

async function fetchScheduleRows(
  filters: ReportFilters,
  getClient: GetClient,
): Promise<ScheduleDbRow[]> {
  const client = await getClient()
  if (filters.memberId) {
    // Ensures the member's schedule exists through the range, then lists it (S33b RPC).
    const args: { p_member: string; p_from?: string; p_to?: string } = {
      p_member: filters.memberId,
    }
    if (filters.from) args.p_from = filters.from
    if (filters.to) args.p_to = filters.to
    const { data, error } = await client.rpc('member_contribution_schedule', args)
    if (error) throw new Error(error.message)
    return (Array.isArray(data) ? data : []) as ScheduleDbRow[]
  }
  // All members: the S33b admin RPC materialises every member's schedule (through today + 12
  // months) before the read-only item view is listed.
  const ensured = await client.rpc('contribution_overdue_counts')
  if (ensured.error) throw new Error(ensured.error.message)
  return fetchAllPages<ScheduleDbRow>((from, to) => {
    let query = client.from('contribution_schedule_item_details').select(SCHEDULE_ITEM_COLUMNS)
    if (filters.from) query = query.gte('due_date', filters.from)
    if (filters.to) query = query.lte('due_date', filters.to)
    return query
      .order('due_date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)
  })
}

export const contributionScheduleStatusReport: ReportDefinition<ScheduleReportRow> = {
  id: 'contribution-schedule-status',
  title: 'Contribution Schedule Status',
  description:
    'Per member and due date: paid, partially paid, paid in advance, unpaid or overdue (D27), ' +
    'with overdue totals. Tracking only — schedules never change savings.',
  columns: [
    { id: 'member_code', header: 'Member ID', type: 'text', value: (r) => r.memberCode },
    { id: 'member_name', header: 'Member', type: 'text', value: (r) => r.memberName },
    { id: 'due_date', header: 'Due date', type: 'date', value: (r) => r.dueDate },
    { id: 'grace_until', header: 'Grace until', type: 'date', value: (r) => r.graceUntil },
    {
      id: 'amount_due',
      header: 'Amount due',
      type: 'money',
      value: (r) => r.amountDue,
      total: true,
    },
    { id: 'allocated', header: 'Paid', type: 'money', value: (r) => r.allocated, total: true },
    {
      id: 'outstanding',
      header: 'Outstanding',
      type: 'money',
      value: (r) => r.outstanding,
      total: true,
    },
    {
      id: 'status',
      header: 'Status',
      type: 'text',
      value: (r) => SCHEDULE_STATUS_LABELS[r.status],
    },
    {
      id: 'overdue',
      header: 'Overdue amount',
      type: 'money',
      value: (r) => r.overdue,
      total: true,
    },
  ],
  filters: {
    dateRange: { label: 'Due date' },
    member: true,
    status: {
      options: SCHEDULE_STATUSES.map((s) => ({ value: s, label: SCHEDULE_STATUS_LABELS[s] })),
    },
  },
  getRowId: (r) => r.id,
  totals: {
    label: (rows) =>
      `Items: ${rows.length} · overdue: ${rows.filter((r) => r.status === 'overdue').length}`,
  },
  fetch: async (filters, getClient) => {
    const [items, client] = await Promise.all([fetchScheduleRows(filters, getClient), getClient()])
    const memberRows = await fetchAllPages<{ id: string; member_code: string; full_name: string }>(
      (from, to) => {
        let query = client.from('members').select('id, member_code, full_name')
        if (filters.memberId) query = query.eq('id', filters.memberId)
        return query.order('member_code', { ascending: true }).range(from, to)
      },
    )
    const members = new Map(
      memberRows.map((m) => [m.id, { code: m.member_code, name: m.full_name }] as const),
    )
    return items
      .map((r) => toScheduleReportRow(r, members))
      .filter((r) => filters.statuses.length === 0 || filters.statuses.includes(r.status))
      .sort((a, b) =>
        a.memberCode !== b.memberCode
          ? a.memberCode.localeCompare(b.memberCode)
          : a.dueDate.localeCompare(b.dueDate),
      )
  },
}
