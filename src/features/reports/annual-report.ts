/**
 * S37 · Annual Financial Report (spec §4 M7; D6, D20–D25). The financial year is a profit
 * period (D21). Five sections, each a new page in print / PDF and its own Excel sheet:
 *   1. Fund position — `account_balance_as_of` the day before the period starts and at its end.
 *   2. Income & expenses — `compute_net_profit(start, end)` (D6/D21/D22: loan interest from
 *      allocations, late postings by effective date) and the approved (locked) net profit.
 *   3. Loan portfolio — releases (`loan_details`), verified allocations (`loan_statement`), and
 *      outstanding principal at the period start and end.
 *   4. Savings — verified contributions / withdrawals and Profit-Sharing Credits (S35 rules).
 *   5. Profit sharing — the period's approved figures, live run and posted credits.
 * Identities asserted at fetch time (an inconsistency is an error, never printed): Σ accounts =
 * total funds; net profit = income − expenses; outstanding start + released − repaid principal
 * = outstanding end; savings start + contributions − withdrawals + credits = savings end;
 * Σ final shares = distributable.
 */
import {
  LINE_LABELS,
  fetchNetProfit,
  type NetProfitBreakdown,
} from '@/features/profit-sharing/periods'
import { RUN_STATUS_LABELS } from '@/features/profit-sharing/shares'
import { parseExactCentavos, type BigintValue } from '@/features/finance/ledger'
import { addDays, type ISODate } from '@/lib/dates'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { fetchAllPages, type ReportDefinition } from './framework'
import {
  ACCOUNT_TYPE_LABELS,
  balancesAsOf,
  fetchFundAccounts,
  type FundAccount,
} from './finance-reports'
import { RELEASED_STATUSES, fetchReportLoans, type ReportLoan } from './loan-data'
import {
  PERIOD_CHOICE,
  RESERVE_MODE_LABELS,
  assertSharesSum,
  chosenPeriod,
  fetchReportPeriods,
  fetchReportRuns,
  fetchRunCredits,
  fetchRunLines,
  liveRun,
  reserveValueText,
  type ReportPeriod,
  type ReportRun,
} from './profit-reports'
import { loadSavingsData, savingsEffect, type SavingsEntry } from './savings-data'

export const SECTIONS = {
  funds: 'Fund position',
  income: 'Income and expenses',
  loans: 'Loan portfolio',
  savings: 'Savings',
  profit: 'Profit sharing',
} as const

export type AnnualRow = {
  id: string
  section: string
  item: string
  /** At period start (fund / outstanding / savings balances), else null. */
  opening: bigint | null
  /** The period amount, or the balance at period end. */
  amount: bigint | null
  count: number | null
  detail: string | null
}

const row = (
  section: string,
  id: string,
  item: string,
  v: Partial<Pick<AnnualRow, 'opening' | 'amount' | 'count' | 'detail'>>,
): AnnualRow => ({
  id: `${section}:${id}`,
  section,
  item,
  opening: v.opening ?? null,
  amount: v.amount ?? null,
  count: v.count ?? null,
  detail: v.detail ?? null,
})

const sum = (values: Iterable<bigint>) => {
  let s = 0n
  for (const v of values) s += v
  return s
}

/* 1. Fund position ------------------------------------------------------------------------- */

export function fundPositionRows(
  accounts: readonly FundAccount[],
  opening: ReadonlyMap<string, bigint>,
  closing: ReadonlyMap<string, bigint>,
): AnnualRow[] {
  const s = SECTIONS.funds
  const listed = accounts.filter(
    (a) => a.isActive || (opening.get(a.id) ?? 0n) !== 0n || (closing.get(a.id) ?? 0n) !== 0n,
  )
  const rows = listed.map((a) =>
    row(s, a.id, a.name, {
      opening: opening.get(a.id) ?? 0n,
      amount: closing.get(a.id) ?? 0n,
      detail: ACCOUNT_TYPE_LABELS[a.type] + (a.isActive ? '' : ' (inactive)'),
    }),
  )
  const totalOpen = sum(rows.map((r) => r.opening ?? 0n))
  const totalClose = sum(rows.map((r) => r.amount ?? 0n))
  return [
    ...rows,
    row(s, 'total', 'Total funds', { opening: totalOpen, amount: totalClose }),
    row(s, 'change', 'Net change in funds', { amount: totalClose - totalOpen }),
  ]
}

/* 2. Income & expenses --------------------------------------------------------------------- */

export function incomeStatementRows(
  breakdown: NetProfitBreakdown,
  period: Pick<ReportPeriod, 'approvedNetProfit' | 'overrideNetProfit' | 'overrideReason'>,
): AnnualRow[] {
  const s = SECTIONS.income
  const label = (c: string) => LINE_LABELS[c] ?? c
  const income = sum(breakdown.income.map((l) => l.amount))
  const expense = sum(breakdown.expense.map((l) => l.amount))
  if (income - expense !== breakdown.netProfit) {
    throw new Error('Income statement: net profit ≠ income − expenses')
  }
  return [
    ...breakdown.income.map((l) => row(s, l.category, label(l.category), { amount: l.amount })),
    row(s, 'total_income', 'Total income', { amount: income }),
    ...breakdown.expense.map((l) => row(s, l.category, label(l.category), { amount: l.amount })),
    row(s, 'total_expense', 'Total expenses', { amount: expense }),
    row(s, 'net', 'Net profit (income − expenses, from the books)', {
      amount: breakdown.netProfit,
    }),
    row(s, 'approved', 'Approved net profit (locked)', {
      amount: period.approvedNetProfit,
      detail:
        period.approvedNetProfit === null
          ? 'Not yet approved'
          : period.overrideNetProfit !== null
            ? `Override: ${period.overrideReason ?? ''}`
            : null,
    }),
  ]
}

/* 3. Loan portfolio ------------------------------------------------------------------------ */

export type AllocationMovement = {
  loanId: string
  paidOn: ISODate
  interest: bigint
  principal: bigint
}

export function loanPortfolioRows(
  loans: readonly Pick<ReportLoan, 'id' | 'loanDate' | 'principal'>[],
  allocations: readonly AllocationMovement[],
  start: ISODate,
  end: ISODate,
): AnnualRow[] {
  const s = SECTIONS.loans
  const inPeriod = (d: ISODate) => d >= start && d <= end
  const released = loans.filter((l) => l.loanDate !== null && inPeriod(l.loanDate))
  const paid = allocations.filter((a) => inPeriod(a.paidOn))
  const outstandingAt = (date: ISODate) => {
    let total = 0n
    let count = 0
    for (const l of loans) {
      if (l.loanDate === null || l.loanDate > date) continue
      const repaid = sum(
        allocations.filter((a) => a.loanId === l.id && a.paidOn <= date).map((a) => a.principal),
      )
      const left = (l.principal ?? 0n) - repaid
      total += left
      if (left > 0n) count += 1
    }
    return { total, count }
  }
  const open = outstandingAt(addDays(start, -1))
  const close = outstandingAt(end)
  const releasedTotal = sum(released.map((l) => l.principal ?? 0n))
  const principalPaid = sum(paid.map((a) => a.principal))
  const interestPaid = sum(paid.map((a) => a.interest))
  if (open.total + releasedTotal - principalPaid !== close.total) {
    throw new Error('Loan portfolio: start + released − repaid ≠ outstanding at period end')
  }
  return [
    row(s, 'released', 'Loans released', { amount: releasedTotal, count: released.length }),
    row(s, 'principal', 'Principal repaid', { amount: principalPaid, count: paid.length }),
    row(s, 'interest', 'Interest paid (from allocations)', { amount: interestPaid }),
    row(s, 'outstanding', 'Outstanding principal', {
      opening: open.total,
      amount: close.total,
      count: close.count,
      detail: 'Loans with principal outstanding at period end',
    }),
  ]
}

/* 4. Savings ------------------------------------------------------------------------------- */

export function savingsRows(
  entries: readonly SavingsEntry[],
  start: ISODate,
  end: ISODate,
): AnnualRow[] {
  const s = SECTIONS.savings
  const signed = (e: SavingsEntry) => (e.reversesId ? -e.amount : e.amount)
  const inPeriod = entries.filter((e) => e.date >= start && e.date <= end)
  const of = (kind: SavingsEntry['kind']) => inPeriod.filter((e) => e.kind === kind)
  const contributions = sum(of('contribution').map(signed))
  const withdrawals = sum(of('withdrawal').map(signed))
  const credits = sum(of('credit').map(signed))
  const opening = sum(entries.filter((e) => e.date < start).map(savingsEffect))
  const closing = sum(entries.filter((e) => e.date <= end).map(savingsEffect))
  if (opening + contributions - withdrawals + credits !== closing) {
    throw new Error('Savings: start + contributions − withdrawals + credits ≠ end')
  }
  return [
    row(s, 'contributions', 'Contributions (net of reversals)', {
      amount: contributions,
      count: of('contribution').length,
    }),
    row(s, 'withdrawals', 'Withdrawals (net of reversals)', {
      amount: withdrawals,
      count: of('withdrawal').length,
    }),
    row(s, 'credits', 'Profit-Sharing Credits', { amount: credits, count: of('credit').length }),
    row(s, 'total', 'Total savings', {
      opening,
      amount: closing,
      detail: 'Verified contributions − withdrawals + credits',
    }),
  ]
}

/* 5. Profit sharing ------------------------------------------------------------------------ */

export function profitSharingRows(
  period: ReportPeriod,
  run: ReportRun | null,
  distributed: bigint | null,
  credits: { amount: bigint; reversesId: string | null }[],
): AnnualRow[] {
  const s = SECTIONS.profit
  const posted = sum(credits.map((c) => (c.reversesId ? -c.amount : c.amount)))
  return [
    row(s, 'net', 'Approved net profit', { amount: period.approvedNetProfit }),
    row(s, 'reserve', 'Reserve allocation', {
      amount: period.approvedReserve,
      detail: period.reserveMode
        ? `${RESERVE_MODE_LABELS[period.reserveMode]}: ${reserveValueText(period.reserveMode, period.reserveValue) ?? ''}`
        : 'Not yet approved',
    }),
    row(s, 'distributable', 'Distributable profit', { amount: period.distributableProfit }),
    row(s, 'distributed', 'Total member distribution (Σ final shares)', {
      amount: distributed,
      count: run ? run.eligibleCount : null,
      detail: run ? `Run ${run.runNo}: ${RUN_STATUS_LABELS[run.status]}` : 'Not yet calculated',
    }),
    row(s, 'credits', 'Profit-Sharing Credits posted (net of reversals)', {
      amount: posted,
      count: credits.filter((c) => !c.reversesId).length,
    }),
  ]
}

/* Report ----------------------------------------------------------------------------------- */

type StatementRow = {
  loan_id: string
  paid_on: string
  interest_paid_centavos: BigintValue
  principal_paid_centavos: BigintValue
}

async function fetchAllocations(client: TypedSupabaseClient, through: ISODate) {
  const rows = await fetchAllPages<StatementRow>((from, to) =>
    client
      .from('loan_statement')
      .select(
        'repayment_id, loan_id, paid_on, interest_paid_centavos::text, principal_paid_centavos::text',
      )
      .lte('paid_on', through)
      .order('repayment_id', { ascending: true })
      .range(from, to),
  )
  return rows.map((r) => ({
    loanId: r.loan_id,
    paidOn: r.paid_on,
    interest: parseExactCentavos(r.interest_paid_centavos),
    principal: parseExactCentavos(r.principal_paid_centavos),
  }))
}

export const annualFinancialReport: ReportDefinition<AnnualRow> = {
  id: 'annual-financial-report',
  title: 'Annual Financial Report',
  description:
    'The financial year (a profit period): fund position at the start and end, income & ' +
    'expenses with net profit, loan portfolio, savings and profit sharing — one section per ' +
    'page (PDF / print) and per sheet (Excel).',
  columns: [
    { id: 'section', header: 'Section', type: 'text', value: (r) => r.section },
    { id: 'item', header: 'Item', type: 'text', value: (r) => r.item },
    { id: 'opening', header: 'At period start', type: 'money', value: (r) => r.opening },
    { id: 'amount', header: 'Period / at period end', type: 'money', value: (r) => r.amount },
    { id: 'count', header: 'Count', type: 'count', value: (r) => r.count },
    { id: 'detail', header: 'Detail', type: 'text', value: (r) => r.detail },
  ],
  filters: { choices: [PERIOD_CHOICE] },
  notice:
    'Verified / approved entries only. "At period start" is the balance at the end of the day ' +
    'before the period starts.',
  getRowId: (r) => r.id,
  groupBy: (r) => r.section,
  sheetPerGroup: true,
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const period = chosenPeriod(await fetchReportPeriods(client), filters)
    const start = period.periodStart
    const end = period.periodEnd
    const accounts = await fetchFundAccounts(client)
    const [opening, closing, breakdown, loans, allocations, savings, runs, credits] =
      await Promise.all([
        balancesAsOf(client, accounts, addDays(start, -1)),
        balancesAsOf(client, accounts, end),
        fetchNetProfit(client, start, end),
        fetchReportLoans(client, { statuses: RELEASED_STATUSES, loanDateTo: end }),
        fetchAllocations(client, end),
        loadSavingsData(getClient, { through: end }),
        fetchReportRuns(client, period.id),
        fetchRunCredits(client, { periodId: period.id }),
      ])
    const run = liveRun(runs, period.id)
    const distributed = run ? assertSharesSum(run, await fetchRunLines(client, run.id)) : null
    return [
      ...fundPositionRows(accounts, opening, closing),
      ...incomeStatementRows(breakdown, period),
      ...loanPortfolioRows(loans, allocations, start, end),
      ...savingsRows(savings.entries, start, end),
      ...profitSharingRows(period, run, distributed, credits),
    ]
  },
}
