/**
 * S36 · Loan report data (spec §4 M8 Loan Reports, M5; D2 revised, D3, D14, D15, D18, D19).
 *
 * Every figure is READ from the database's own loan views / RPCs — nothing is re-derived here:
 *   - `loan_details`  (loan + application + borrower, D18 flags, next reminder);
 *   - `loan_balances` (principal / interest paid from the verified allocations, outstanding
 *     principal and posted-unpaid interest from `loan_state`) — parsed by `toLoanBalances`, which
 *     refuses rows whose identities do not reconcile;
 *   - `loan_quote()`  (interest accrued since the last posting to a date, D15 carry; the same
 *     computation as the dashboard's Outstanding Interest) — parsed by `toLoanQuote`;
 *   - `loan_statement` (one row per verified repayment with its interest-first allocation);
 *   - `loan_overdue_evaluations` (the D19 evaluation log).
 * Paid interest is never part of any unpaid/outstanding figure (spec §11): unpaid interest is
 * only `loan_quote().unpaid_interest_total` (posted unpaid + newly accrued).
 *
 * Money values are bigint centavos (columns selected as `::text`, parsed exactly). The only
 * arithmetic is bigint (sums, a day count). No floats.
 */
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '@/features/contributions/contributions'
import { parseExactCentavos, type BigintValue } from '@/features/finance/ledger'
import {
  fetchLoanQuote,
  LOAN_BALANCE_COLUMNS,
  toLoanBalances,
  type LoanBalanceRow,
  type LoanQuote,
} from '@/features/loans/balances'
import type { LoanStatus } from '@/features/loans/loans'
import { SELF_RELEASED_LABEL } from '@/features/loans/release'
import { selfFlagLabel } from '@/features/loans/review'
import { daysBetween, type ISODate } from '@/lib/dates'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { fetchAllPages, manilaDateOf, manilaTimestampBounds } from './framework'
import { reviewerLabel } from './membership-reports'

/** Statuses of a released loan (it has a `loan_state` row and a release date). */
export const RELEASED_STATUSES: readonly LoanStatus[] = [
  'released',
  'active',
  'partially_paid',
  'fully_paid',
  'overdue',
]
/** Open loans: the dashboard's definition (S30) — what is still owed. */
export const OPEN_STATUSES: readonly LoanStatus[] = [
  'released',
  'active',
  'partially_paid',
  'overdue',
]
/** "Active Loans" report (spec M8): active / partially paid / overdue. */
export const ACTIVE_STATUSES: readonly LoanStatus[] = ['active', 'partially_paid', 'overdue']

/* ------------------------------------------------------------------------------------------ */
/* loan_details                                                                                */
/* ------------------------------------------------------------------------------------------ */

export const REPORT_LOAN_COLUMNS =
  'id, loan_code, application_code, member_id, member_code, borrower_name, status, ' +
  'requested_amount_centavos::text, requested_term_months, purpose, submitted_by_admin, ' +
  'submitted_at, principal_centavos::text, monthly_rate_percent::text, day_count_convention, ' +
  'term_months, loan_date, due_date, reviewed_at, reviewed_by, review_remarks, released_at, ' +
  'released_by, self_approved, self_released, next_reminder_date'

export type ReportLoanRow = {
  id: string
  loan_code: string
  application_code: string
  member_id: string
  member_code: string
  borrower_name: string
  status: LoanStatus
  requested_amount_centavos: BigintValue
  requested_term_months: number
  purpose: string
  submitted_by_admin: boolean
  submitted_at: string
  principal_centavos: BigintValue | null
  monthly_rate_percent: string | null
  day_count_convention: string | null
  term_months: number | null
  loan_date: string | null
  due_date: string | null
  reviewed_at: string | null
  reviewed_by: string | null
  review_remarks: string | null
  released_at: string | null
  released_by: string | null
  self_approved: boolean
  self_released: boolean
  next_reminder_date: string | null
}

export type ReportLoan = {
  id: string
  code: string
  applicationCode: string
  memberId: string
  memberCode: string
  borrowerName: string
  status: LoanStatus
  requestedAmount: bigint
  requestedTermMonths: number
  purpose: string
  submittedByAdmin: boolean
  submittedOn: ISODate
  principal: bigint | null
  monthlyRatePercent: string | null
  dayCountConvention: string | null
  termMonths: number | null
  loanDate: ISODate | null
  dueDate: ISODate | null
  reviewedOn: ISODate | null
  reviewedBy: string | null
  reviewRemarks: string | null
  releasedOn: ISODate | null
  releasedBy: string | null
  selfApproved: boolean
  selfReleased: boolean
  nextReminderDate: ISODate | null
}

export function toReportLoan(row: ReportLoanRow): ReportLoan {
  return {
    id: row.id,
    code: row.loan_code,
    applicationCode: row.application_code,
    memberId: row.member_id,
    memberCode: row.member_code,
    borrowerName: row.borrower_name,
    status: row.status,
    requestedAmount: parseExactCentavos(row.requested_amount_centavos),
    requestedTermMonths: row.requested_term_months,
    purpose: row.purpose,
    submittedByAdmin: row.submitted_by_admin,
    submittedOn: manilaDateOf(row.submitted_at),
    principal: row.principal_centavos === null ? null : parseExactCentavos(row.principal_centavos),
    monthlyRatePercent: row.monthly_rate_percent,
    dayCountConvention: row.day_count_convention,
    termMonths: row.term_months,
    loanDate: row.loan_date,
    dueDate: row.due_date,
    reviewedOn: row.reviewed_at ? manilaDateOf(row.reviewed_at) : null,
    reviewedBy: row.reviewed_by,
    reviewRemarks: row.review_remarks,
    releasedOn: row.released_at ? manilaDateOf(row.released_at) : null,
    releasedBy: row.released_by,
    selfApproved: row.self_approved,
    selfReleased: row.self_released,
    nextReminderDate: row.next_reminder_date,
  }
}

export type LoanQueryOptions = {
  statuses?: readonly LoanStatus[]
  memberId?: string | null
  /** Inclusive Manila dates on `submitted_at`. */
  submittedFrom?: ISODate | null
  submittedTo?: ISODate | null
  /** Inclusive dates on the release date (`loan_date`). */
  loanDateFrom?: ISODate | null
  loanDateTo?: ISODate | null
  /** D18: only loans with `self_approved` or `self_released`. */
  selfOnly?: boolean
}

/** Every matching `loan_details` row (admin RLS), page by page, ordered by loan ID. */
export async function fetchReportLoans(
  client: TypedSupabaseClient,
  opts: LoanQueryOptions = {},
): Promise<ReportLoan[]> {
  const bounds = manilaTimestampBounds(opts.submittedFrom ?? null, opts.submittedTo ?? null)
  const rows = await fetchAllPages<ReportLoanRow>((from, to) => {
    let q = client.from('loan_details').select(REPORT_LOAN_COLUMNS)
    if (opts.statuses) q = q.in('status', [...opts.statuses])
    if (opts.memberId) q = q.eq('member_id', opts.memberId)
    if (bounds.gte) q = q.gte('submitted_at', bounds.gte)
    if (bounds.lt) q = q.lt('submitted_at', bounds.lt)
    if (opts.loanDateFrom) q = q.gte('loan_date', opts.loanDateFrom)
    if (opts.loanDateTo) q = q.lte('loan_date', opts.loanDateTo)
    if (opts.selfOnly) q = q.or('self_approved.is.true,self_released.is.true')
    return q.order('loan_code', { ascending: true }).range(from, to)
  })
  const loans = rows.map(toReportLoan)
  // The D18 filter is re-applied here so a report can never list a loan without a flag.
  return opts.selfOnly ? loans.filter((l) => l.selfApproved || l.selfReleased) : loans
}

/* ------------------------------------------------------------------------------------------ */
/* loan_balances / loan_quote (bigint views of the S24 parsers)                                */
/* ------------------------------------------------------------------------------------------ */

export type BalancesBig = {
  loanId: string
  principal: bigint
  principalPaid: bigint
  interestPosted: bigint
  interestPaid: bigint
  principalOutstanding: bigint
  unpaidInterestPosted: bigint
  lastPostedOn: ISODate
  totalPaid: bigint
  repaymentCount: number
}

export type QuoteBig = {
  loanId: string
  asOf: ISODate
  lastPostedOn: ISODate
  principalOutstanding: bigint
  unpaidInterestPosted: bigint
  interestAccrued: bigint
  /** Posted unpaid + accrued since the last posting. Never includes paid interest. */
  interestDue: bigint
  payoff: bigint
}

/** Parses (and reconciles, via `toLoanBalances`) one `loan_balances` row into bigint. */
export function toBalancesBig(row: LoanBalanceRow): BalancesBig {
  const b = toLoanBalances(row)
  return {
    loanId: b.loanId,
    principal: BigInt(b.principal),
    principalPaid: BigInt(b.principalPaid),
    interestPosted: BigInt(b.interestPosted),
    interestPaid: BigInt(b.interestPaid),
    principalOutstanding: BigInt(b.principalOutstanding),
    unpaidInterestPosted: BigInt(b.unpaidInterestPosted),
    lastPostedOn: b.lastPostedOn,
    totalPaid: BigInt(b.totalPaid),
    repaymentCount: b.repaymentCount,
  }
}

export function toQuoteBig(q: LoanQuote): QuoteBig {
  return {
    loanId: q.loanId,
    asOf: q.asOf,
    lastPostedOn: q.lastPostedOn,
    principalOutstanding: BigInt(q.principalOutstanding),
    unpaidInterestPosted: BigInt(q.unpaidInterestPosted),
    interestAccrued: BigInt(q.interestAccrued),
    interestDue: BigInt(q.interestDue),
    payoff: BigInt(q.payoff),
  }
}

/** `loan_balances` rows (released loans) with the given statuses, keyed by loan id. */
export async function fetchBalancesMap(
  client: TypedSupabaseClient,
  statuses: readonly LoanStatus[],
  memberId: string | null = null,
  payoffRange: { from: ISODate | null; to: ISODate | null } = { from: null, to: null },
): Promise<Map<string, BalancesBig>> {
  const rows = await fetchAllPages<LoanBalanceRow>((from, to) => {
    let q = client
      .from('loan_balances')
      .select(LOAN_BALANCE_COLUMNS)
      .in('status', [...statuses])
    if (memberId) q = q.eq('member_id', memberId)
    if (payoffRange.from) q = q.gte('last_posted_on', payoffRange.from)
    if (payoffRange.to) q = q.lte('last_posted_on', payoffRange.to)
    return q.order('loan_code', { ascending: true }).range(from, to)
  })
  return new Map(rows.map((r) => [r.loan_id, toBalancesBig(r)] as const))
}

const QUOTE_CONCURRENCY = 8

/** `loan_quote()` for each loan (as of `asOf`, or the server's Manila today), keyed by loan id. */
export async function fetchQuotesMap(
  client: TypedSupabaseClient,
  loanIds: readonly string[],
  asOf: ISODate | null = null,
): Promise<Map<string, QuoteBig>> {
  const out = new Map<string, QuoteBig>()
  for (let i = 0; i < loanIds.length; i += QUOTE_CONCURRENCY) {
    const batch = loanIds.slice(i, i + QUOTE_CONCURRENCY)
    const quotes = await Promise.all(
      batch.map((id) => fetchLoanQuote(client, id, asOf ?? undefined)),
    )
    for (const q of quotes) out.set(q.loanId, toQuoteBig(q))
  }
  return out
}

/**
 * `loan_quote()` refuses a date before a loan's last posting (interest up to then is already
 * posted — the dashboard refuses it the same way). Say which loan, before calling it.
 */
export function asOfBeforePostingError(
  asOf: ISODate | null,
  loans: readonly { code: string; lastPostedOn: ISODate }[],
): string | null {
  if (asOf === null) return null
  const early = loans.filter((l) => asOf < l.lastPostedOn)
  if (early.length === 0) return null
  const latest = early.reduce((a, b) => (b.lastPostedOn > a.lastPostedOn ? b : a))
  return (
    `Interest is already posted past ${asOf} on ${early.map((l) => l.code).join(', ')}. ` +
    `Choose an as-of date on or after ${latest.lastPostedOn}.`
  )
}

/* ------------------------------------------------------------------------------------------ */
/* Admin labels (D18 approver / releaser), fund locations, evaluations                         */
/* ------------------------------------------------------------------------------------------ */

const ID_CHUNK = 100

function chunks<T>(list: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

type ProfileRow = {
  id: string
  linked_member: { member_code: string; full_name: string } | null
}

/** Admin profile id → "Name (M-000001)" (their linked member, D18) or "Admin 1a2b3c4d". */
export async function fetchAdminLabels(
  client: TypedSupabaseClient,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))].sort()
  const out = new Map<string, string>()
  for (const part of chunks(unique)) {
    const rows = await fetchAllPages<ProfileRow>((from, to) =>
      client
        .from('profiles')
        .select('id, linked_member:members!profiles_linked_member_id_fkey(member_code, full_name)')
        .in('id', part)
        .order('id', { ascending: true })
        .range(from, to),
    )
    for (const p of rows) out.set(p.id, reviewerLabel(p.id, p.linked_member))
  }
  for (const id of unique) if (!out.has(id)) out.set(id, reviewerLabel(id, null))
  return out
}

/** Loan id → the fund location its `loan_release` ledger row paid out from (S22). */
export async function fetchReleaseFunds(
  client: TypedSupabaseClient,
  loanIds: readonly string[],
): Promise<Map<string, string>> {
  const releases: { source_id: string; account_id: string }[] = []
  for (const part of chunks(loanIds)) {
    releases.push(
      ...(await fetchAllPages<{ source_id: string; account_id: string }>((from, to) =>
        client
          .from('financial_transactions')
          .select('source_id, account_id')
          .eq('txn_type', 'loan_release')
          .in('source_id', part)
          .order('source_id', { ascending: true })
          .range(from, to),
      )),
    )
  }
  const accounts = await fetchAllPages<{ id: string; name: string }>((from, to) =>
    client
      .from('financial_accounts')
      .select('id, name')
      .order('id', { ascending: true })
      .range(from, to),
  )
  const names = new Map(accounts.map((a) => [a.id, a.name] as const))
  return new Map(releases.map((r) => [r.source_id, names.get(r.account_id) ?? '—'] as const))
}

export const OVERDUE_EVALUATION_COLUMNS =
  'id, loan_id, evaluated_on, grace_days, reminder_no, due_date, grace_ends_on, ' +
  'obligation_centavos::text, interest_paid_by_grace_centavos::text, ' +
  'interest_paid_to_date_centavos::text, interest_shortfall_centavos::text, ' +
  'balance_centavos::text, result, reason'

export type OverdueEvaluationRow = {
  id: number
  loan_id: string
  evaluated_on: string
  grace_days: number
  reminder_no: number | null
  due_date: string | null
  grace_ends_on: string | null
  obligation_centavos: BigintValue
  interest_paid_by_grace_centavos: BigintValue
  interest_paid_to_date_centavos: BigintValue
  interest_shortfall_centavos: BigintValue
  balance_centavos: BigintValue
  result: string
  reason: string | null
}

export type OverdueEvaluation = {
  id: number
  loanId: string
  evaluatedOn: ISODate
  reminderNo: number | null
  dueDate: ISODate | null
  graceEndsOn: ISODate | null
  obligation: bigint
  paidByGrace: bigint
  paidToDate: bigint
  shortfall: bigint
  balance: bigint
  result: string
  reason: 'missed_reminder' | 'maturity' | null
}

export function toOverdueEvaluation(row: OverdueEvaluationRow): OverdueEvaluation {
  const reason = row.reason
  if (reason !== null && reason !== 'missed_reminder' && reason !== 'maturity') {
    throw new RangeError(`Unknown overdue reason: ${reason}`)
  }
  return {
    id: row.id,
    loanId: row.loan_id,
    evaluatedOn: row.evaluated_on,
    reminderNo: row.reminder_no,
    dueDate: row.due_date,
    graceEndsOn: row.grace_ends_on,
    obligation: parseExactCentavos(row.obligation_centavos),
    paidByGrace: parseExactCentavos(row.interest_paid_by_grace_centavos),
    paidToDate: parseExactCentavos(row.interest_paid_to_date_centavos),
    shortfall: parseExactCentavos(row.interest_shortfall_centavos),
    balance: parseExactCentavos(row.balance_centavos),
    result: row.result,
    reason,
  }
}

/** The LATEST D19 evaluation of each loan (highest id) — the one that set its status. */
export async function fetchLatestEvaluations(
  client: TypedSupabaseClient,
  loanIds: readonly string[],
): Promise<Map<string, OverdueEvaluation>> {
  const out = new Map<string, OverdueEvaluation>()
  for (const part of chunks(loanIds)) {
    const rows = await fetchAllPages<OverdueEvaluationRow>((from, to) =>
      client
        .from('loan_overdue_evaluations')
        .select(OVERDUE_EVALUATION_COLUMNS)
        .in('loan_id', part)
        .order('id', { ascending: true })
        .range(from, to),
    )
    for (const row of rows) {
      const e = toOverdueEvaluation(row)
      const prev = out.get(e.loanId)
      if (!prev || e.id > prev.id) out.set(e.loanId, e)
    }
  }
  return out
}

/* ------------------------------------------------------------------------------------------ */
/* Row builders (pure — unit-tested against hand-computed fixtures)                            */
/* ------------------------------------------------------------------------------------------ */

export type ReviewStatus = 'pending' | 'approved' | 'rejected'

/** Review outcome of an application: approved = any status after approval. */
export function reviewStatusOf(status: LoanStatus): ReviewStatus {
  if (status === 'pending') return 'pending'
  if (status === 'rejected') return 'rejected'
  return 'approved'
}

/** D18 label: "Self-Approved Loan" / "Self-reviewed" (rejected), plus "Self-Released Loan". */
export function selfFlagsText(loan: Pick<ReportLoan, 'status' | 'selfApproved' | 'selfReleased'>) {
  const parts: string[] = []
  if (loan.selfApproved) parts.push(selfFlagLabel(loan.status))
  if (loan.selfReleased) parts.push(SELF_RELEASED_LABEL)
  return parts.length === 0 ? null : parts.join(' · ')
}

export type ActiveLoanRow = {
  loan: ReportLoan
  principal: bigint
  principalPaid: bigint
  interestPaid: bigint
  principalOutstanding: bigint
  /** Posted unpaid + accrued to the quote date (`loan_quote`). */
  unpaidInterest: bigint
  totalOutstanding: bigint
  quoteAsOf: ISODate
}

/** One open loan: paid figures from `loan_balances`, owed figures from `loan_quote()`. */
export function activeLoanRow(loan: ReportLoan, b: BalancesBig, q: QuoteBig): ActiveLoanRow {
  if (b.principalOutstanding !== q.principalOutstanding) {
    throw new RangeError(`${loan.code}: balances and quote disagree on the principal`)
  }
  return {
    loan,
    principal: b.principal,
    principalPaid: b.principalPaid,
    interestPaid: b.interestPaid,
    principalOutstanding: q.principalOutstanding,
    unpaidInterest: q.interestDue,
    totalOutstanding: q.payoff,
    quoteAsOf: q.asOf,
  }
}

export type OverdueLoanRow = {
  loan: ReportLoan
  reason: 'missed_reminder' | 'maturity'
  reasonText: string
  evaluation: OverdueEvaluation
  /** What is needed to become current: the interest shortfall, or the balance at maturity. */
  amountNeeded: bigint
  daysOverdue: number | null
}

/** D19 row from the loan's latest evaluation; days overdue = today − end of the grace period. */
export function overdueLoanRow(
  loan: ReportLoan,
  e: OverdueEvaluation,
  today: ISODate,
): OverdueLoanRow | null {
  if (e.result !== 'overdue' || e.reason === null) return null
  const reasonText =
    e.reason === 'maturity'
      ? `Maturity — final reminder${e.reminderNo === null ? '' : ` #${e.reminderNo}`} + grace passed with a balance`
      : `Missed reminder #${e.reminderNo ?? '?'}`
  return {
    loan,
    reason: e.reason,
    reasonText,
    evaluation: e,
    amountNeeded: e.reason === 'maturity' ? e.balance : e.shortfall,
    daysOverdue: e.graceEndsOn ? Math.max(0, daysBetween(e.graceEndsOn, today)) : null,
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Repayment history (loan_statement)                                                          */
/* ------------------------------------------------------------------------------------------ */

export const REPORT_STATEMENT_COLUMNS =
  'repayment_id, loan_id, loan_code, member_id, posting_seq, repayment_code, paid_on, ' +
  'payment_method, reference_no, amount_centavos::text, interest_posted_centavos::text, ' +
  'interest_paid_centavos::text, principal_paid_centavos::text, ' +
  'unpaid_interest_after_centavos::text, principal_after_centavos::text'

export type ReportStatementRow = {
  repayment_id: string
  loan_id: string
  loan_code: string
  member_id: string
  posting_seq: number
  repayment_code: string
  paid_on: string
  payment_method: PaymentMethod
  reference_no: string | null
  amount_centavos: BigintValue
  interest_posted_centavos: BigintValue
  interest_paid_centavos: BigintValue
  principal_paid_centavos: BigintValue
  unpaid_interest_after_centavos: BigintValue
  principal_after_centavos: BigintValue
}

export type RepaymentHistoryRow = {
  id: string
  code: string
  loanCode: string
  memberCode: string
  memberName: string
  paidOn: ISODate
  method: string
  referenceNo: string | null
  amount: bigint
  interestPosted: bigint
  interestPaid: bigint
  principalPaid: bigint
  unpaidInterestAfter: bigint
  principalAfter: bigint
}

export function toRepaymentHistoryRow(
  r: ReportStatementRow,
  member: { code: string; name: string } | undefined,
): RepaymentHistoryRow {
  const amount = parseExactCentavos(r.amount_centavos)
  const interestPaid = parseExactCentavos(r.interest_paid_centavos)
  const principalPaid = parseExactCentavos(r.principal_paid_centavos)
  if (amount !== interestPaid + principalPaid) {
    throw new RangeError(`${r.repayment_code}: amount ≠ interest paid + principal paid`)
  }
  return {
    id: r.repayment_id,
    code: r.repayment_code,
    loanCode: r.loan_code,
    memberCode: member?.code ?? '—',
    memberName: member?.name ?? '—',
    paidOn: r.paid_on,
    method: PAYMENT_METHOD_LABELS[r.payment_method] ?? r.payment_method,
    referenceNo: r.reference_no,
    amount,
    interestPosted: parseExactCentavos(r.interest_posted_centavos),
    interestPaid,
    principalPaid,
    unpaidInterestAfter: parseExactCentavos(r.unpaid_interest_after_centavos),
    principalAfter: parseExactCentavos(r.principal_after_centavos),
  }
}

export async function fetchRepaymentHistory(
  client: TypedSupabaseClient,
  opts: {
    from: ISODate | null
    to: ISODate | null
    memberId: string | null
    loanCode: string | null
  },
): Promise<RepaymentHistoryRow[]> {
  const rows = await fetchAllPages<ReportStatementRow>((from, to) => {
    let q = client.from('loan_statement').select(REPORT_STATEMENT_COLUMNS)
    if (opts.from) q = q.gte('paid_on', opts.from)
    if (opts.to) q = q.lte('paid_on', opts.to)
    if (opts.memberId) q = q.eq('member_id', opts.memberId)
    if (opts.loanCode) q = q.eq('loan_code', opts.loanCode)
    return q
      .order('paid_on', { ascending: true })
      .order('loan_code', { ascending: true })
      .order('posting_seq', { ascending: true })
      .range(from, to)
  })
  const memberIds = [...new Set(rows.map((r) => r.member_id))].sort()
  const members = new Map<string, { code: string; name: string }>()
  for (const part of chunks(memberIds)) {
    const list = await fetchAllPages<{ id: string; member_code: string; full_name: string }>(
      (from, to) =>
        client
          .from('members')
          .select('id, member_code, full_name')
          .in('id', part)
          .order('id', { ascending: true })
          .range(from, to),
    )
    for (const m of list) members.set(m.id, { code: m.member_code, name: m.full_name })
  }
  return rows.map((r) => toRepaymentHistoryRow(r, members.get(r.member_id)))
}
