/**
 * S36 · Loan reports (spec §4 M8 Loan Reports; D2 revised, D3, D14, D15, D18, D19).
 *
 * Figures come from the loan views / RPCs only (see `loan-data.ts`); money cells are bigint
 * centavos and totals are bigint sums. Unpaid / outstanding interest is always
 * `loan_quote().unpaid_interest_total` (posted unpaid + accrued) — never paid interest (§11).
 */
import { statusLabel } from '@/components/ui/status-badge'
import { formatTerm, INTEREST_METHOD_LABEL, type LoanStatus } from '@/features/loans/loans'
import { dayCountLabel, formatRate } from '@/features/loans/views'
import { todayInManila, type ISODate } from '@/lib/dates'
import {
  normalizeLoanCode,
  ReportUserError,
  type ReportColumn,
  type ReportDefinition,
} from './framework'
import {
  ACTIVE_STATUSES,
  OPEN_STATUSES,
  RELEASED_STATUSES,
  activeLoanRow,
  asOfBeforePostingError,
  fetchAdminLabels,
  fetchBalancesMap,
  fetchLatestEvaluations,
  fetchQuotesMap,
  fetchReleaseFunds,
  fetchReportLoans,
  fetchRepaymentHistory,
  overdueLoanRow,
  reviewStatusOf,
  selfFlagsText,
  type ActiveLoanRow,
  type BalancesBig,
  type OverdueLoanRow,
  type QuoteBig,
  type RepaymentHistoryRow,
  type ReportLoan,
  type ReviewStatus,
} from './loan-data'

const yesNo = (v: boolean) => (v ? 'Yes' : 'No')
const flag = (v: boolean) => (v ? 'Yes' : '—')

/** Loan ID / Member ID / Borrower columns shared by the per-loan reports. */
function loanIdColumns<Row>(get: (row: Row) => ReportLoan): ReportColumn<Row>[] {
  return [
    { id: 'loan_code', header: 'Loan ID', type: 'text', value: (r) => get(r).code },
    { id: 'member_code', header: 'Member ID', type: 'text', value: (r) => get(r).memberCode },
    { id: 'borrower', header: 'Borrower', type: 'text', value: (r) => get(r).borrowerName },
  ]
}

const countLabel = (noun: string) => (rows: readonly unknown[]) => `${noun}: ${rows.length}`

/* ------------------------------------------------------------------------------------------ */
/* Loan Applications                                                                           */
/* ------------------------------------------------------------------------------------------ */

const REVIEW_STATUSES: readonly ReviewStatus[] = ['pending', 'approved', 'rejected']

export type LoanApplicationRow = { loan: ReportLoan; reviewer: string | null }

export const loanApplicationsReport: ReportDefinition<LoanApplicationRow> = {
  id: 'loan-applications',
  title: 'Loan Applications',
  description:
    'Loan applications by submission date, member and review status, with the requested ' +
    'amount, term, purpose, who submitted them, reviewer and remarks.',
  columns: [
    { id: 'submitted', header: 'Submitted', type: 'date', value: (r) => r.loan.submittedOn },
    {
      id: 'application_code',
      header: 'Application ID',
      type: 'text',
      value: (r) => r.loan.applicationCode,
    },
    ...loanIdColumns<LoanApplicationRow>((r) => r.loan),
    {
      id: 'requested',
      header: 'Requested amount',
      type: 'money',
      value: (r) => r.loan.requestedAmount,
      total: true,
    },
    {
      id: 'term',
      header: 'Term',
      type: 'text',
      value: (r) => formatTerm(r.loan.requestedTermMonths),
    },
    { id: 'purpose', header: 'Purpose', type: 'text', value: (r) => r.loan.purpose },
    {
      id: 'by_admin',
      header: 'Submitted by admin',
      type: 'text',
      value: (r) => yesNo(r.loan.submittedByAdmin),
    },
    {
      id: 'review_status',
      header: 'Review status',
      type: 'text',
      value: (r) => statusLabel(reviewStatusOf(r.loan.status)),
    },
    {
      id: 'loan_status',
      header: 'Loan status',
      type: 'text',
      value: (r) => statusLabel(r.loan.status),
    },
    { id: 'reviewed', header: 'Reviewed', type: 'date', value: (r) => r.loan.reviewedOn },
    { id: 'reviewer', header: 'Reviewer', type: 'text', value: (r) => r.reviewer },
    { id: 'remarks', header: 'Remarks', type: 'text', value: (r) => r.loan.reviewRemarks },
    { id: 'self', header: 'D18 flag', type: 'text', value: (r) => selfFlagsText(r.loan) },
  ],
  filters: {
    dateRange: { label: 'Submitted' },
    member: true,
    status: {
      label: 'Review status',
      options: REVIEW_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })),
    },
  },
  getRowId: (r) => r.loan.id,
  totals: {
    label: (rows) => {
      const n = (s: ReviewStatus) => rows.filter((r) => reviewStatusOf(r.loan.status) === s).length
      return `Applications: ${rows.length} (pending ${n('pending')}, approved ${n('approved')}, rejected ${n('rejected')})`
    },
  },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const chosen = REVIEW_STATUSES.filter((s) => filters.statuses.includes(s))
    const loans = await fetchReportLoans(client, {
      memberId: filters.memberId,
      submittedFrom: filters.from,
      submittedTo: filters.to,
    })
    const picked =
      chosen.length === 0 ? loans : loans.filter((l) => chosen.includes(reviewStatusOf(l.status)))
    picked.sort((a, b) =>
      a.submittedOn !== b.submittedOn
        ? a.submittedOn < b.submittedOn
          ? -1
          : 1
        : a.applicationCode.localeCompare(b.applicationCode),
    )
    const labels = await fetchAdminLabels(
      client,
      picked.map((l) => l.reviewedBy),
    )
    return picked.map((loan) => ({
      loan,
      reviewer: loan.reviewedBy ? (labels.get(loan.reviewedBy) ?? null) : null,
    }))
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Loans Released                                                                              */
/* ------------------------------------------------------------------------------------------ */

export type ReleasedLoanRow = { loan: ReportLoan; fund: string | null; releasedBy: string | null }

export const loansReleasedReport: ReportDefinition<ReleasedLoanRow> = {
  id: 'loans-released',
  title: 'Loans Released',
  description:
    'Loans released in a date range: principal, monthly rate, day-count convention, fund ' +
    'location, who released them, and the D18 Self-Approved / Self-Released flags.',
  columns: [
    { id: 'loan_date', header: 'Release date', type: 'date', value: (r) => r.loan.loanDate },
    ...loanIdColumns<ReleasedLoanRow>((r) => r.loan),
    {
      id: 'principal',
      header: 'Principal',
      type: 'money',
      value: (r) => r.loan.principal,
      total: true,
    },
    {
      id: 'rate',
      header: 'Monthly rate',
      type: 'percent',
      value: (r) => (r.loan.monthlyRatePercent ? formatRate(r.loan.monthlyRatePercent) : null),
    },
    { id: 'method', header: 'Interest method', type: 'text', value: () => INTEREST_METHOD_LABEL },
    {
      id: 'convention',
      header: 'Day-count convention',
      type: 'text',
      value: (r) => dayCountLabel(r.loan.dayCountConvention),
    },
    {
      id: 'term',
      header: 'Term',
      type: 'text',
      value: (r) => (r.loan.termMonths === null ? null : formatTerm(r.loan.termMonths)),
    },
    { id: 'due_date', header: 'Due date', type: 'date', value: (r) => r.loan.dueDate },
    { id: 'fund', header: 'Fund location', type: 'text', value: (r) => r.fund },
    { id: 'released_by', header: 'Released by', type: 'text', value: (r) => r.releasedBy },
    {
      id: 'self_approved',
      header: 'Self-Approved',
      type: 'text',
      value: (r) => flag(r.loan.selfApproved),
    },
    {
      id: 'self_released',
      header: 'Self-Released',
      type: 'text',
      value: (r) => flag(r.loan.selfReleased),
    },
    { id: 'status', header: 'Status', type: 'text', value: (r) => statusLabel(r.loan.status) },
  ],
  filters: { dateRange: { label: 'Release date' }, member: true },
  getRowId: (r) => r.loan.id,
  totals: { label: countLabel('Loans released') },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const loans = await fetchReportLoans(client, {
      statuses: RELEASED_STATUSES,
      memberId: filters.memberId,
      loanDateFrom: filters.from,
      loanDateTo: filters.to,
    })
    loans.sort((a, b) =>
      (a.loanDate ?? '') !== (b.loanDate ?? '')
        ? (a.loanDate ?? '') < (b.loanDate ?? '')
          ? -1
          : 1
        : a.code.localeCompare(b.code),
    )
    const [funds, labels] = await Promise.all([
      fetchReleaseFunds(
        client,
        loans.map((l) => l.id),
      ),
      fetchAdminLabels(
        client,
        loans.map((l) => l.releasedBy),
      ),
    ])
    return loans.map((loan) => ({
      loan,
      fund: funds.get(loan.id) ?? null,
      releasedBy: loan.releasedBy ? (labels.get(loan.releasedBy) ?? null) : null,
    }))
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Active Loans                                                                                */
/* ------------------------------------------------------------------------------------------ */

export const ACTIVE_LOANS_NOTICE =
  'Unpaid interest = interest posted and not yet paid + interest accrued to today ' +
  '(loan_quote). Interest already paid is never included.'

function needBalances(loan: ReportLoan, b: BalancesBig | undefined): BalancesBig {
  if (!b) throw new Error(`${loan.code}: no balances (loan_balances) for a released loan`)
  return b
}
function needQuote(loan: ReportLoan, q: QuoteBig | undefined): QuoteBig {
  if (!q) throw new Error(`${loan.code}: no quote (loan_quote)`)
  return q
}

export const activeLoansReport: ReportDefinition<ActiveLoanRow> = {
  id: 'active-loans',
  title: 'Active Loans',
  description:
    'Active, partially paid and overdue loans as of today: principal and interest paid, ' +
    'outstanding principal, unpaid interest including interest accrued to date, total ' +
    'outstanding and the next reminder date.',
  columns: [
    ...loanIdColumns<ActiveLoanRow>((r) => r.loan),
    { id: 'status', header: 'Status', type: 'text', value: (r) => statusLabel(r.loan.status) },
    { id: 'loan_date', header: 'Release date', type: 'date', value: (r) => r.loan.loanDate },
    { id: 'principal', header: 'Principal', type: 'money', value: (r) => r.principal, total: true },
    {
      id: 'principal_paid',
      header: 'Principal paid',
      type: 'money',
      value: (r) => r.principalPaid,
      total: true,
    },
    {
      id: 'interest_paid',
      header: 'Interest paid',
      type: 'money',
      value: (r) => r.interestPaid,
      total: true,
    },
    {
      id: 'principal_outstanding',
      header: 'Outstanding principal',
      type: 'money',
      value: (r) => r.principalOutstanding,
      total: true,
    },
    {
      id: 'unpaid_interest',
      header: 'Unpaid interest (to date)',
      type: 'money',
      value: (r) => r.unpaidInterest,
      total: true,
    },
    {
      id: 'total_outstanding',
      header: 'Total outstanding',
      type: 'money',
      value: (r) => r.totalOutstanding,
      total: true,
    },
    { id: 'as_of', header: 'As of', type: 'date', value: (r) => r.quoteAsOf },
    {
      id: 'next_reminder',
      header: 'Next reminder',
      type: 'date',
      value: (r) => r.loan.nextReminderDate,
    },
  ],
  filters: {
    member: true,
    status: { options: ACTIVE_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })) },
  },
  notice: ACTIVE_LOANS_NOTICE,
  getRowId: (r) => r.loan.id,
  totals: { label: countLabel('Active loans') },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const chosen = ACTIVE_STATUSES.filter((s) => filters.statuses.includes(s))
    const statuses = chosen.length > 0 ? chosen : ACTIVE_STATUSES
    const [loans, balances] = await Promise.all([
      fetchReportLoans(client, { statuses, memberId: filters.memberId }),
      fetchBalancesMap(client, statuses, filters.memberId),
    ])
    const quotes = await fetchQuotesMap(
      client,
      loans.map((l) => l.id),
    )
    return loans.map((loan) =>
      activeLoanRow(
        loan,
        needBalances(loan, balances.get(loan.id)),
        needQuote(loan, quotes.get(loan.id)),
      ),
    )
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Fully Paid Loans                                                                            */
/* ------------------------------------------------------------------------------------------ */

export type FullyPaidRow = { loan: ReportLoan; balances: BalancesBig }

export const fullyPaidLoansReport: ReportDefinition<FullyPaidRow> = {
  id: 'fully-paid-loans',
  title: 'Fully Paid Loans',
  description:
    'Loans paid off in a date range (date of the final repayment), with totals of principal ' +
    'and interest paid.',
  columns: [
    ...loanIdColumns<FullyPaidRow>((r) => r.loan),
    { id: 'loan_date', header: 'Release date', type: 'date', value: (r) => r.loan.loanDate },
    {
      id: 'paid_off',
      header: 'Paid off on',
      type: 'date',
      value: (r) => r.balances.lastPostedOn,
    },
    {
      id: 'principal',
      header: 'Principal',
      type: 'money',
      value: (r) => r.balances.principal,
      total: true,
    },
    {
      id: 'principal_paid',
      header: 'Principal paid',
      type: 'money',
      value: (r) => r.balances.principalPaid,
      total: true,
    },
    {
      id: 'interest_paid',
      header: 'Interest paid',
      type: 'money',
      value: (r) => r.balances.interestPaid,
      total: true,
    },
    {
      id: 'total_paid',
      header: 'Total paid',
      type: 'money',
      value: (r) => r.balances.totalPaid,
      total: true,
    },
    {
      id: 'repayments',
      header: 'Repayments',
      type: 'count',
      value: (r) => r.balances.repaymentCount,
      total: true,
    },
  ],
  filters: { dateRange: { label: 'Paid off' }, member: true },
  getRowId: (r) => r.loan.id,
  totals: { label: countLabel('Fully paid loans') },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const statuses: readonly LoanStatus[] = ['fully_paid']
    const [loans, balances] = await Promise.all([
      fetchReportLoans(client, { statuses, memberId: filters.memberId }),
      fetchBalancesMap(client, statuses, filters.memberId, { from: filters.from, to: filters.to }),
    ])
    return loans
      .filter((l) => balances.has(l.id))
      .map((loan) => ({ loan, balances: needBalances(loan, balances.get(loan.id)) }))
      .sort((a, b) =>
        a.balances.lastPostedOn !== b.balances.lastPostedOn
          ? a.balances.lastPostedOn < b.balances.lastPostedOn
            ? -1
            : 1
          : a.loan.code.localeCompare(b.loan.code),
      )
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Overdue Loans (D19)                                                                         */
/* ------------------------------------------------------------------------------------------ */

export const OVERDUE_NOTICE =
  'D19: overdue when the interest accrued to a reminder date was not covered by interest ' +
  'paid within the grace period (or a balance remained after the final reminder + grace). ' +
  'No penalty is charged.'

export function makeOverdueLoansReport(today: () => ISODate): ReportDefinition<OverdueLoanRow> {
  return {
    id: 'overdue-loans',
    title: 'Overdue Loans',
    description:
      'Overdue loans with the D19 reason (missed reminder #k or maturity), the interest ' +
      'obligation, interest paid by the end of the grace period, shortfall and days overdue.',
    columns: [
      ...loanIdColumns<OverdueLoanRow>((r) => r.loan),
      { id: 'reason', header: 'Reason', type: 'text', value: (r) => r.reasonText },
      {
        id: 'reminder_due',
        header: 'Reminder date',
        type: 'date',
        value: (r) => r.evaluation.dueDate,
      },
      {
        id: 'grace_ends',
        header: 'Grace ended',
        type: 'date',
        value: (r) => r.evaluation.graceEndsOn,
      },
      {
        id: 'obligation',
        header: 'Interest obligation',
        type: 'money',
        value: (r) => r.evaluation.obligation,
        total: true,
      },
      {
        id: 'paid_by_grace',
        header: 'Interest paid by grace',
        type: 'money',
        value: (r) => r.evaluation.paidByGrace,
        total: true,
      },
      {
        id: 'paid_to_date',
        header: 'Interest paid to date',
        type: 'money',
        value: (r) => r.evaluation.paidToDate,
        total: true,
      },
      {
        id: 'shortfall',
        header: 'Shortfall',
        type: 'money',
        value: (r) => r.evaluation.shortfall,
        total: true,
      },
      {
        id: 'balance',
        header: 'Balance at evaluation',
        type: 'money',
        value: (r) => r.evaluation.balance,
        total: true,
      },
      {
        id: 'needed',
        header: 'Needed to be current',
        type: 'money',
        value: (r) => r.amountNeeded,
        total: true,
      },
      { id: 'days', header: 'Days overdue', type: 'count', value: (r) => r.daysOverdue },
      {
        id: 'evaluated',
        header: 'Evaluated on',
        type: 'date',
        value: (r) => r.evaluation.evaluatedOn,
      },
    ],
    filters: { member: true },
    notice: OVERDUE_NOTICE,
    getRowId: (r) => r.loan.id,
    totals: { label: countLabel('Overdue loans') },
    fetch: async (filters, getClient) => {
      const client = await getClient()
      const loans = await fetchReportLoans(client, {
        statuses: ['overdue'],
        memberId: filters.memberId,
      })
      const evaluations = await fetchLatestEvaluations(
        client,
        loans.map((l) => l.id),
      )
      const day = today()
      return loans.flatMap((loan) => {
        const e = evaluations.get(loan.id)
        const row = e ? overdueLoanRow(loan, e, day) : null
        return row ? [row] : []
      })
    },
  }
}

export const overdueLoansReport = makeOverdueLoansReport(() => todayInManila())

/* ------------------------------------------------------------------------------------------ */
/* Outstanding Principal                                                                       */
/* ------------------------------------------------------------------------------------------ */

export type OutstandingPrincipalRow = { loan: ReportLoan; balances: BalancesBig }

export const outstandingPrincipalReport: ReportDefinition<OutstandingPrincipalRow> = {
  id: 'outstanding-principal',
  title: 'Outstanding Principal',
  description: 'Remaining principal of every open loan as of today, per loan and in total.',
  columns: [
    ...loanIdColumns<OutstandingPrincipalRow>((r) => r.loan),
    { id: 'status', header: 'Status', type: 'text', value: (r) => statusLabel(r.loan.status) },
    { id: 'loan_date', header: 'Release date', type: 'date', value: (r) => r.loan.loanDate },
    {
      id: 'principal',
      header: 'Principal',
      type: 'money',
      value: (r) => r.balances.principal,
      total: true,
    },
    {
      id: 'principal_paid',
      header: 'Principal paid',
      type: 'money',
      value: (r) => r.balances.principalPaid,
      total: true,
    },
    {
      id: 'principal_outstanding',
      header: 'Outstanding principal',
      type: 'money',
      value: (r) => r.balances.principalOutstanding,
      total: true,
    },
  ],
  filters: { member: true },
  getRowId: (r) => r.loan.id,
  totals: { label: countLabel('Open loans') },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const [loans, balances] = await Promise.all([
      fetchReportLoans(client, { statuses: OPEN_STATUSES, memberId: filters.memberId }),
      fetchBalancesMap(client, OPEN_STATUSES, filters.memberId),
    ])
    return loans.map((loan) => ({ loan, balances: needBalances(loan, balances.get(loan.id)) }))
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Outstanding Interest                                                                        */
/* ------------------------------------------------------------------------------------------ */

export const OUTSTANDING_INTEREST_NOTICE =
  'Outstanding interest = interest posted at repayments and not yet paid + interest accrued ' +
  'since the last posting to the as-of date (loan_quote; the same figure as the dashboard). ' +
  'Interest already paid is never included.'

export type OutstandingInterestRow = { loan: ReportLoan; quote: QuoteBig }

export const outstandingInterestReport: ReportDefinition<OutstandingInterestRow> = {
  id: 'outstanding-interest',
  title: 'Outstanding Interest',
  description:
    'Unpaid interest of every open loan to an as-of date (default today): posted unpaid ' +
    'interest plus interest accrued since the last posting.',
  columns: [
    ...loanIdColumns<OutstandingInterestRow>((r) => r.loan),
    { id: 'status', header: 'Status', type: 'text', value: (r) => statusLabel(r.loan.status) },
    {
      id: 'posted_to',
      header: 'Interest posted to',
      type: 'date',
      value: (r) => r.quote.lastPostedOn,
    },
    { id: 'as_of', header: 'Accrued to', type: 'date', value: (r) => r.quote.asOf },
    {
      id: 'posted_unpaid',
      header: 'Posted unpaid',
      type: 'money',
      value: (r) => r.quote.unpaidInterestPosted,
      total: true,
    },
    {
      id: 'accrued',
      header: 'Accrued since last posting',
      type: 'money',
      value: (r) => r.quote.interestAccrued,
      total: true,
    },
    {
      id: 'outstanding_interest',
      header: 'Outstanding interest',
      type: 'money',
      value: (r) => r.quote.interestDue,
      total: true,
    },
  ],
  filters: { asOf: { label: 'Interest accrued to (blank = today)' }, member: true },
  notice: OUTSTANDING_INTEREST_NOTICE,
  getRowId: (r) => r.loan.id,
  totals: { label: countLabel('Open loans') },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const asOf = filters.asOf ?? null
    const [loans, balances] = await Promise.all([
      fetchReportLoans(client, { statuses: OPEN_STATUSES, memberId: filters.memberId }),
      fetchBalancesMap(client, OPEN_STATUSES, filters.memberId),
    ])
    const early = asOfBeforePostingError(
      asOf,
      loans.map((l) => ({
        code: l.code,
        lastPostedOn: needBalances(l, balances.get(l.id)).lastPostedOn,
      })),
    )
    if (early) throw new ReportUserError(early)
    const quotes = await fetchQuotesMap(
      client,
      loans.map((l) => l.id),
      asOf,
    )
    return loans.map((loan) => ({ loan, quote: needQuote(loan, quotes.get(loan.id)) }))
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Repayment History                                                                           */
/* ------------------------------------------------------------------------------------------ */

export const repaymentHistoryReport: ReportDefinition<RepaymentHistoryRow> = {
  id: 'repayment-history',
  title: 'Repayment History',
  description:
    'Verified loan repayments by date, member and loan, each split into interest and principal ' +
    '(interest first, D3), with the unpaid interest and principal remaining after it.',
  columns: [
    { id: 'paid_on', header: 'Paid on', type: 'date', value: (r) => r.paidOn },
    { id: 'code', header: 'Repayment ID', type: 'text', value: (r) => r.code },
    { id: 'loan_code', header: 'Loan ID', type: 'text', value: (r) => r.loanCode },
    { id: 'member_code', header: 'Member ID', type: 'text', value: (r) => r.memberCode },
    { id: 'member', header: 'Borrower', type: 'text', value: (r) => r.memberName },
    { id: 'method', header: 'Method', type: 'text', value: (r) => r.method },
    { id: 'reference', header: 'Reference', type: 'text', value: (r) => r.referenceNo },
    { id: 'amount', header: 'Amount', type: 'money', value: (r) => r.amount, total: true },
    {
      id: 'interest_paid',
      header: 'Interest paid',
      type: 'money',
      value: (r) => r.interestPaid,
      total: true,
    },
    {
      id: 'principal_paid',
      header: 'Principal paid',
      type: 'money',
      value: (r) => r.principalPaid,
      total: true,
    },
    {
      id: 'unpaid_after',
      header: 'Unpaid interest after',
      type: 'money',
      value: (r) => r.unpaidInterestAfter,
    },
    {
      id: 'principal_after',
      header: 'Principal after',
      type: 'money',
      value: (r) => r.principalAfter,
    },
  ],
  filters: { dateRange: { label: 'Paid on' }, member: true, loan: { label: 'Loan ID' } },
  getRowId: (r) => r.id,
  totals: { label: countLabel('Repayments') },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    return fetchRepaymentHistory(client, {
      from: filters.from,
      to: filters.to,
      memberId: filters.memberId,
      loanCode: normalizeLoanCode(filters.loanCode),
    })
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Self-Approved Loans (D18)                                                                   */
/* ------------------------------------------------------------------------------------------ */

export const SELF_LOANS_NOTICE =
  'D18: loans of the administrator’s own member record that the administrator reviewed ' +
  '(Self-Approved, or Self-reviewed when rejected) or released (Self-Released). Review each one.'

export type SelfLoanRow = { loan: ReportLoan; reviewer: string | null; releaser: string | null }

export const selfApprovedLoansReport: ReportDefinition<SelfLoanRow> = {
  id: 'self-approved-loans',
  title: 'Self-Approved Loans',
  description:
    'Every loan flagged Self-Approved / Self-reviewed / Self-Released (D18), with the approver, ' +
    'releaser and dates, for review.',
  columns: [
    { id: 'flag', header: 'D18 flag', type: 'text', value: (r) => selfFlagsText(r.loan) },
    ...loanIdColumns<SelfLoanRow>((r) => r.loan),
    {
      id: 'application_code',
      header: 'Application ID',
      type: 'text',
      value: (r) => r.loan.applicationCode,
    },
    { id: 'status', header: 'Status', type: 'text', value: (r) => statusLabel(r.loan.status) },
    // S37 fix: approved principal and requested amount are separate columns with separate
    // totals (a rejected loan has no principal; it is never mixed into the principal total).
    {
      id: 'requested',
      header: 'Requested amount',
      type: 'money',
      value: (r) => r.loan.requestedAmount,
      total: true,
    },
    {
      id: 'principal',
      header: 'Approved principal',
      type: 'money',
      value: (r) => r.loan.principal,
      total: true,
    },
    { id: 'submitted', header: 'Submitted', type: 'date', value: (r) => r.loan.submittedOn },
    { id: 'reviewed', header: 'Reviewed', type: 'date', value: (r) => r.loan.reviewedOn },
    { id: 'reviewer', header: 'Approved / reviewed by', type: 'text', value: (r) => r.reviewer },
    { id: 'released', header: 'Released', type: 'date', value: (r) => r.loan.releasedOn },
    { id: 'releaser', header: 'Released by', type: 'text', value: (r) => r.releaser },
  ],
  filters: { member: true },
  notice: SELF_LOANS_NOTICE,
  getRowId: (r) => r.loan.id,
  totals: {
    label: (rows) => {
      const approved = rows.filter((r) => r.loan.selfApproved && r.loan.status !== 'rejected')
      const reviewed = rows.filter((r) => r.loan.selfApproved && r.loan.status === 'rejected')
      const released = rows.filter((r) => r.loan.selfReleased)
      return (
        `Flagged loans: ${rows.length} (self-approved ${approved.length}, ` +
        `self-reviewed ${reviewed.length}, self-released ${released.length})`
      )
    },
  },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const loans = await fetchReportLoans(client, { memberId: filters.memberId, selfOnly: true })
    const labels = await fetchAdminLabels(
      client,
      loans.flatMap((l) => [l.reviewedBy, l.releasedBy]),
    )
    const label = (id: string | null) => (id ? (labels.get(id) ?? null) : null)
    return loans.map((loan) => ({
      loan,
      reviewer: label(loan.reviewedBy),
      releaser: label(loan.releasedBy),
    }))
  },
}
