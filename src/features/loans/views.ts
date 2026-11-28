/**
 * Loan views (S26, spec §4 M4, §5; D2 revised, D14, D18, D19). READ-ONLY: everything shown is
 * read from existing views / RPCs (`loan_details`, `loan_balances`, `loan_quote()`,
 * `loan_reminder_schedule`, `loan_overdue_evaluations`, `audit_logs`). Nothing is written.
 *
 * Money: bigint columns are selected as `::text` and parsed exactly into integer centavos; the
 * only arithmetic (a remaining interest shortfall) is done in bigint. No floats.
 *
 * Next Payment Due (member): reminders are monitoring dates only (no installment amounts, D2).
 * The amount shown for a reminder is the interest needed to be current by that date, i.e. the
 * server's `loan_quote()` as of the reminder date (posted-unpaid + accrued interest, never
 * paid interest — spec §11), assuming no further payments. Overdue loans come first, with the
 * D19 shortfall (missed reminder) or the full balance (maturity).
 */
import { parseCentavos } from '@/features/finance/ledger'
import { statusLabel, type StatusTone } from '@/components/ui/status-badge'
import { addDays, DEFAULT_GRACE_DAYS, type ISODate } from '@/lib/dates'
import { formatPHP, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  fetchLoanQuote,
  LOAN_BALANCE_COLUMNS,
  toLoanBalances,
  type LoanBalanceRow,
  type LoanBalances,
  type LoanQuote,
} from './balances'
import { fetchLoans, type Loan, type LoanStatus } from './loans'
import type { ReminderRow } from './release'
import { isPayableStatus, loanStateQueryKey } from './repayments'
import { isDayCountConvention } from './review'
import { DAY_COUNT_LABELS } from '@/features/settings/settings'

type BigintText = string | number

export const LIST_BALANCES_LOAD_FAILED = 'Could not load the loan balances for the list.'
export const EVALUATIONS_LOAD_FAILED = 'Could not load the overdue evaluations.'
export const ACTIVITY_LOAD_FAILED = 'Could not load the loan history.'
export const NEXT_PAYMENT_LOAD_FAILED = 'Your next payment due could not be loaded.'
export const NEXT_PAYMENT_NOTE =
  'Reminder dates are for monitoring only. The amount is the interest needed to be current by ' +
  'that date, assuming no further payments; interest keeps accruing daily on the remaining ' +
  'principal.'

/* ---------------------------------------------------------------------------------------------- */
/* Formatting                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

/** "5.0000" → "5", "3.5000" → "3.5" (string only — the rate is never a float). */
export function formatRate(rate: string): string {
  const [whole = '0', frac = ''] = rate.trim().split('.')
  const f = frac.replace(/0+$/, '')
  return f === '' ? whole : `${whole}.${f}`
}

export function dayCountLabel(convention: string | null): string {
  if (convention === null) return '— (set at approval)'
  return isDayCountConvention(convention) ? DAY_COUNT_LABELS[convention] : convention
}

/* ---------------------------------------------------------------------------------------------- */
/* Admin list: balances of every released loan                                                     */
/* ---------------------------------------------------------------------------------------------- */

/** Every released loan's balances (admin RLS), keyed by loan id. */
export async function fetchAllLoanBalances(
  client: TypedSupabaseClient,
): Promise<Map<string, LoanBalances>> {
  const { data, error } = await client
    .from('loan_balances')
    .select(LOAN_BALANCE_COLUMNS)
    .order('loan_code')
  if (error) throw new Error(error.message)
  const map = new Map<string, LoanBalances>()
  for (const row of (data ?? []) as unknown as LoanBalanceRow[]) {
    const b = toLoanBalances(row)
    map.set(b.loanId, b)
  }
  return map
}

export const allLoanBalancesQueryKey = ['admin', 'loans', 'balances'] as const

/* ---------------------------------------------------------------------------------------------- */
/* Overdue evaluations (S25 log)                                                                   */
/* ---------------------------------------------------------------------------------------------- */

export const EVALUATION_COLUMNS =
  'id, evaluated_on, source, grace_days, reminder_no, due_date, grace_ends_on, ' +
  'obligation_centavos::text, interest_paid_to_date_centavos::text, ' +
  'interest_shortfall_centavos::text, balance_centavos::text, result, reason, ' +
  'previous_status, new_status, created_at'

export type EvaluationRow = {
  id: number
  evaluated_on: string
  source: string
  grace_days: number
  reminder_no: number | null
  due_date: string | null
  grace_ends_on: string | null
  obligation_centavos: BigintText
  interest_paid_to_date_centavos: BigintText
  interest_shortfall_centavos: BigintText
  balance_centavos: BigintText
  result: string
  reason: string | null
  previous_status: LoanStatus
  new_status: LoanStatus
  created_at: string
}

export type Evaluation = {
  id: number
  evaluatedOn: ISODate
  source: string
  graceDays: number
  reminderNo: number | null
  dueDate: ISODate | null
  graceEndsOn: ISODate | null
  obligation: Centavos
  interestPaidToDate: Centavos
  shortfall: Centavos
  balance: Centavos
  result: 'not_due' | 'current' | 'overdue'
  reason: 'missed_reminder' | 'maturity' | null
  previousStatus: LoanStatus
  newStatus: LoanStatus
  createdAt: string
}

export function toEvaluation(row: EvaluationRow): Evaluation {
  const result = row.result
  if (result !== 'not_due' && result !== 'current' && result !== 'overdue') {
    throw new RangeError(`Unknown evaluation result: ${result}`)
  }
  const reason = row.reason
  if (reason !== null && reason !== 'missed_reminder' && reason !== 'maturity') {
    throw new RangeError(`Unknown overdue reason: ${reason}`)
  }
  return {
    id: row.id,
    evaluatedOn: row.evaluated_on,
    source: row.source,
    graceDays: row.grace_days,
    reminderNo: row.reminder_no,
    dueDate: row.due_date,
    graceEndsOn: row.grace_ends_on,
    obligation: parseCentavos(row.obligation_centavos),
    interestPaidToDate: parseCentavos(row.interest_paid_to_date_centavos),
    shortfall: parseCentavos(row.interest_shortfall_centavos),
    balance: parseCentavos(row.balance_centavos),
    result,
    reason,
    previousStatus: row.previous_status,
    newStatus: row.new_status,
    createdAt: row.created_at,
  }
}

/** The loan's D19 evaluation log (RLS: admins, or the borrower), oldest first. */
export async function fetchEvaluations(
  client: TypedSupabaseClient,
  loanId: string,
): Promise<Evaluation[]> {
  const { data, error } = await client
    .from('loan_overdue_evaluations')
    .select(EVALUATION_COLUMNS)
    .eq('loan_id', loanId)
    .order('id')
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as EvaluationRow[]).map(toEvaluation)
}

export const evaluationsQueryKey = (loanId: string) =>
  [...loanStateQueryKey(loanId), 'evaluations'] as const

/* ---------------------------------------------------------------------------------------------- */
/* Per-reminder status                                                                              */
/* ---------------------------------------------------------------------------------------------- */

export type ReminderStatus =
  | { kind: 'next' }
  | { kind: 'upcoming' }
  | { kind: 'grace'; graceEndsOn: ISODate }
  | { kind: 'covered' }
  | { kind: 'covered_late' }
  | { kind: 'overdue'; shortfall: Centavos }
  | { kind: 'overdue_maturity'; balance: Centavos }
  | { kind: 'not_evaluated' }
  | { kind: 'paid_off' }

export type ReminderWithStatus = { no: number; dueDate: ISODate; status: ReminderStatus }

/**
 * Status of each reminder from the evaluation log (D19). A reminder whose grace period has not
 * ended is upcoming / in grace. After that, its latest evaluation decides: `current` → covered;
 * `overdue` → still overdue unless the interest paid to date (latest evaluation) now covers that
 * reminder's obligation (covered late). Fully paid loans need nothing more.
 */
export function reminderStatuses(
  reminders: readonly ReminderRow[],
  evaluations: readonly Evaluation[],
  loanStatus: LoanStatus,
  today: ISODate,
): ReminderWithStatus[] {
  const latest = evaluations.reduce<Evaluation | null>(
    (acc, e) => (acc === null || e.id > acc.id ? e : acc),
    null,
  )
  const fullyPaid = loanStatus === 'fully_paid'
  let nextSeen = false
  return reminders.map((r) => {
    const base = { no: r.installment_no, dueDate: r.due_date }
    if (r.due_date >= today) {
      if (fullyPaid) return { ...base, status: { kind: 'paid_off' } }
      const kind = nextSeen ? 'upcoming' : 'next'
      nextSeen = true
      return { ...base, status: { kind } }
    }
    const forThis = evaluations
      .filter((e) => e.reminderNo === r.installment_no && e.result !== 'not_due')
      .reduce<Evaluation | null>((acc, e) => (acc === null || e.id > acc.id ? e : acc), null)
    const graceDays = forThis?.graceDays ?? latest?.graceDays ?? DEFAULT_GRACE_DAYS
    const graceEndsOn = addDays(r.due_date, graceDays)
    if (!fullyPaid && today <= graceEndsOn)
      return { ...base, status: { kind: 'grace', graceEndsOn } }
    if (!forThis || !latest) {
      return { ...base, status: { kind: fullyPaid ? 'paid_off' : 'not_evaluated' } }
    }
    if (forThis.result === 'current') return { ...base, status: { kind: 'covered' } }
    if (forThis.reason === 'maturity') {
      return latest.id === forThis.id && latest.result === 'overdue'
        ? { ...base, status: { kind: 'overdue_maturity', balance: forThis.balance } }
        : { ...base, status: { kind: fullyPaid ? 'paid_off' : 'covered_late' } }
    }
    const remaining = BigInt(forThis.obligation) - BigInt(latest.interestPaidToDate)
    if (remaining <= 0n || fullyPaid) return { ...base, status: { kind: 'covered_late' } }
    return { ...base, status: { kind: 'overdue', shortfall: parseCentavos(remaining) } }
  })
}

export function reminderStatusLabel(s: ReminderStatus): string {
  switch (s.kind) {
    case 'next':
      return 'Next reminder'
    case 'upcoming':
      return 'Upcoming'
    case 'grace':
      return `In grace period (until ${s.graceEndsOn})`
    case 'covered':
      return 'Covered'
    case 'covered_late':
      return 'Covered (after the grace period)'
    case 'overdue':
      return `Overdue — ${formatPHP(s.shortfall)} interest unpaid`
    case 'overdue_maturity':
      return `Overdue (maturity) — ${formatPHP(s.balance)} remained`
    case 'not_evaluated':
      return 'Not yet evaluated'
    case 'paid_off':
      return 'Loan fully paid'
  }
}

/** Badge colour for the reminder status. */
export function reminderStatusTone(s: ReminderStatus): StatusTone {
  switch (s.kind) {
    case 'overdue':
    case 'overdue_maturity':
      return 'danger'
    case 'covered':
    case 'covered_late':
    case 'paid_off':
      return 'success'
    case 'grace':
      return 'warning'
    case 'next':
      return 'info'
    default:
      return 'neutral'
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Activity history (admin only)                                                                   */
/* ---------------------------------------------------------------------------------------------- */

export const LOAN_AUDIT_COLUMNS =
  'id, occurred_at, actor_role, action, changed_fields, ' +
  'old_status:old_data->>status, new_status:new_data->>status'

export type LoanAuditRow = {
  id: number
  occurred_at: string
  actor_role: string | null
  action: string
  changed_fields: string[] | null
  old_status: string | null
  new_status: string | null
}

/** The loan's audit trail (admin RLS on `audit_logs`), oldest first. */
export async function fetchLoanAudit(
  client: TypedSupabaseClient,
  loanId: string,
): Promise<LoanAuditRow[]> {
  const { data, error } = await client
    .from('audit_logs')
    .select(LOAN_AUDIT_COLUMNS)
    .eq('table_name', 'loans')
    .eq('record_id', loanId)
    .order('occurred_at')
  if (error) throw new Error(error.message)
  return (data ?? []) as unknown as LoanAuditRow[]
}

export const loanAuditQueryKey = (loanId: string) =>
  [...loanStateQueryKey(loanId), 'audit'] as const

export type ActivityEntry = { id: string; at: string; what: string; by: string }

const SOURCE_LABELS: Record<string, string> = {
  repayment: 'after a verified repayment',
  scheduled: 'daily check',
  manual: 'run by an administrator',
  system: 'system',
}

/** Status changes (audit log) and overdue evaluations, merged in time order. */
export function buildActivity(
  audit: readonly LoanAuditRow[],
  evaluations: readonly Evaluation[],
): ActivityEntry[] {
  const entries: ActivityEntry[] = []
  for (const a of audit) {
    const by = a.actor_role ? statusLabel(a.actor_role) : 'System'
    if (a.action === 'INSERT') {
      entries.push({
        id: `audit-${a.id}`,
        at: a.occurred_at,
        what: `Created as ${statusLabel(a.new_status ?? 'pending')}`,
        by,
      })
    } else if (a.action === 'UPDATE' && (a.changed_fields ?? []).includes('status')) {
      entries.push({
        id: `audit-${a.id}`,
        at: a.occurred_at,
        what: `Status ${statusLabel(a.old_status ?? '?')} → ${statusLabel(a.new_status ?? '?')}`,
        by,
      })
    }
  }
  for (const e of evaluations) {
    const result =
      e.result === 'overdue'
        ? e.reason === 'maturity'
          ? `Overdue (maturity), balance ${formatPHP(e.balance)}`
          : `Overdue: reminder #${e.reminderNo ?? '?'}, ${formatPHP(e.shortfall)} interest unpaid`
        : e.result === 'current'
          ? `Current${e.reminderNo === null ? '' : ` through reminder #${e.reminderNo}`}`
          : 'No reminder due yet'
    entries.push({
      id: `eval-${e.id}`,
      at: e.createdAt,
      what: `Overdue check as of ${e.evaluatedOn}: ${result}`,
      by: SOURCE_LABELS[e.source] ?? e.source,
    })
  }
  return entries.sort((x, y) => Date.parse(x.at) - Date.parse(y.at) || (x.id < y.id ? -1 : 1))
}

/* ---------------------------------------------------------------------------------------------- */
/* Next Payment Due (member)                                                                       */
/* ---------------------------------------------------------------------------------------------- */

export type NextPaymentDue = {
  loanId: string
  code: string
  kind: 'reminder' | 'overdue' | 'maturity'
  date: ISODate
  /** Null only when the quote was unavailable. */
  amount: Centavos | null
  /** What the amount is. */
  description: string
}

/** The date `loan_quote()` should be asked for, or null when nothing is payable. */
export function quoteDateFor(loan: Loan, today: ISODate): ISODate | null {
  if (!isPayableStatus(loan.status)) return null
  if (loan.overdue) return today
  const next = loan.nextReminderDate
  return next !== null && next >= today ? next : today
}

/**
 * The next payment due on one loan. `quote` must be as of `quoteDateFor(loan, today)`.
 * - not open (pending / approved / rejected / fully paid) → null;
 * - Overdue → due now: the D19 interest shortfall, or the full balance at maturity;
 * - next reminder ≥ today → that date, interest needed to be current by then;
 * - no future reminder (final reminder passed, not yet evaluated overdue) → the remaining
 *   balance (payoff today), dated the final reminder date.
 */
export function nextPaymentDueForLoan(
  loan: Loan,
  quote: LoanQuote | null,
  today: ISODate,
): NextPaymentDue | null {
  if (!isPayableStatus(loan.status)) return null
  const base = { loanId: loan.id, code: loan.code }
  const quoteOn = (d: ISODate) => (quote && quote.asOf === d ? quote : null)
  if (loan.overdue) {
    if (loan.overdue.reason === 'maturity') {
      return {
        ...base,
        kind: 'overdue',
        date: today,
        amount: quoteOn(today)?.payoff ?? loan.overdue.balance,
        description: 'Overdue — full remaining balance (past maturity)',
      }
    }
    return {
      ...base,
      kind: 'overdue',
      date: today,
      amount: loan.overdue.interestShortfall,
      description: `Overdue — interest needed to become current (reminder #${loan.overdue.reminderNo ?? '?'})`,
    }
  }
  const next = loan.nextReminderDate
  if (next !== null && next >= today) {
    return {
      ...base,
      kind: 'reminder',
      date: next,
      amount: quoteOn(next)?.interestDue ?? null,
      description: 'Interest needed to be current by this reminder date',
    }
  }
  return {
    ...base,
    kind: 'maturity',
    date: loan.dueDate ?? today,
    amount: quoteOn(today)?.payoff ?? null,
    description: 'Final reminder date passed — remaining balance (payoff today)',
  }
}

/** The single most urgent due: any overdue first, then the earliest date. */
export function pickNextPaymentDue(
  dues: readonly (NextPaymentDue | null)[],
): NextPaymentDue | null {
  const list = dues.filter((d): d is NextPaymentDue => d !== null)
  list.sort((a, b) => {
    const ao = a.kind === 'overdue' ? 0 : 1
    const bo = b.kind === 'overdue' ? 0 : 1
    if (ao !== bo) return ao - bo
    if (a.date !== b.date) return a.date < b.date ? -1 : 1
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0
  })
  return list[0] ?? null
}

/** One loan's next payment due (fetches its quote when open). */
export async function fetchPaymentDue(
  client: TypedSupabaseClient,
  loan: Loan,
  today: ISODate,
): Promise<NextPaymentDue | null> {
  const asOf = quoteDateFor(loan, today)
  if (asOf === null) return null
  const quote = await fetchLoanQuote(client, loan.id, asOf)
  return nextPaymentDueForLoan(loan, quote, today)
}

/** The caller's own loans (RLS) with each open loan's next payment due. */
export async function fetchMyPaymentDues(
  client: TypedSupabaseClient,
  today: ISODate,
): Promise<NextPaymentDue[]> {
  const loans = await fetchLoans(client)
  const dues = await Promise.all(loans.map((l) => fetchPaymentDue(client, l, today)))
  return dues.filter((d): d is NextPaymentDue => d !== null)
}

export const myPaymentDuesQueryKey = (userId: string, today: ISODate) =>
  ['portal', 'loans', userId, 'dues', today] as const
export const paymentDueQueryKey = (loanId: string, today: ISODate) =>
  [...loanStateQueryKey(loanId), 'due', today] as const
