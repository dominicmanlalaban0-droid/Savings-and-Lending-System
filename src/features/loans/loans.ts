/**
 * Loan applications (S20, spec M4 workflow 1–2; D2 revised, D5, D16).
 *
 * The database is the source of truth for every rule:
 * - `submit_loan_application()` derives the borrower from the caller's profile (members only,
 *   active only — D16) and creates the application + a PENDING loan atomically;
 * - `admin_create_loan_application()` is the admin-only equivalent for a chosen member;
 * - the loan status machine is enforced by a trigger; a pending loan has no balance effect.
 *
 * D5: there are no loan limits (amount vs savings, number of open loans, co-makers) beyond data
 * sanity. Interest (D2 revised) is simple daily interest on the outstanding principal; the term
 * only drives reminders. The rate and day-count convention are snapshotted at approval (S21).
 *
 * Money is integer centavos: the amount is typed as a pesos string and converted with
 * `fromPesos` (exact, no float); bigint columns are selected as `::text` and parsed exactly.
 */
import { z } from 'zod'
import { MAX_TRANSACTION_CENTAVOS, parseCentavos } from '@/features/finance/ledger'
import type { Database } from '@/lib/database.types'
import { formatPHP, fromPesos, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

export type LoanStatus = Database['public']['Enums']['loan_status']

export const LOAN_STATUSES: readonly LoanStatus[] = [
  'pending',
  'approved',
  'released',
  'active',
  'partially_paid',
  'fully_paid',
  'overdue',
  'rejected',
]
export type LoanFilter = LoanStatus | 'all'
export const LOAN_FILTERS: readonly LoanFilter[] = ['all', ...LOAN_STATUSES]

/** D2 (revised): the only interest method. */
export const INTEREST_METHOD_LABEL = 'Daily on outstanding principal'
export const PENDING_LOAN_NOTE = 'Pending review — nothing is released or charged yet'

/* ---------------------------------------------------------------------------------------------- */
/* Form                                                                                            */
/* ---------------------------------------------------------------------------------------------- */

export const TERM_MIN = 1
export const TERM_MAX = 120
export const PURPOSE_MAX = 500
const TERM_TEXT = /^\d{1,3}$/

/** Exact pesos string → centavos, or null when it is not a valid peso amount. */
export function parsePesos(input: string): Centavos | null {
  try {
    return fromPesos(input)
  } catch {
    return null
  }
}

/** A whole number of months as typed, or null. */
export function parseTerm(input: string): number | null {
  const text = input.trim()
  if (!TERM_TEXT.test(text)) return null
  const months = Number.parseInt(text, 10)
  return months >= TERM_MIN && months <= TERM_MAX ? months : null
}

export const loanRequestSchema = z.object({
  amount: z
    .string()
    .trim()
    .min(1, 'Enter the loan amount.')
    .refine((v) => parsePesos(v) !== null, 'Enter an amount in pesos, e.g. 25,000.00.')
    .refine((v) => {
      const c = parsePesos(v)
      return c === null || c > 0
    }, 'The amount must be greater than zero.')
    .refine((v) => {
      const c = parsePesos(v)
      return c === null || c <= MAX_TRANSACTION_CENTAVOS
    }, 'The amount is too large.'),
  term_months: z
    .string()
    .trim()
    .refine(
      (v) => parseTerm(v) !== null,
      `Enter a term of ${TERM_MIN} to ${TERM_MAX} whole months.`,
    ),
  purpose: z
    .string()
    .trim()
    .min(1, 'Tell the treasurer what the loan is for.')
    .max(PURPOSE_MAX, `Use at most ${PURPOSE_MAX} characters.`),
})
export type LoanRequestValues = z.infer<typeof loanRequestSchema>

export const adminLoanRequestSchema = loanRequestSchema.extend({
  member_id: z.string().min(1, 'Choose the member.'),
})
export type AdminLoanRequestValues = z.infer<typeof adminLoanRequestSchema>

export const EMPTY_LOAN_REQUEST: LoanRequestValues = { amount: '', term_months: '', purpose: '' }

export type SubmitLoanArgs = Database['public']['Functions']['submit_loan_application']['Args']
export type AdminCreateLoanArgs =
  Database['public']['Functions']['admin_create_loan_application']['Args']

/** Parsed form values → RPC arguments. No member id: the database derives it from the caller. */
export function toSubmitLoanArgs(values: LoanRequestValues): SubmitLoanArgs {
  const term = parseTerm(values.term_months)
  if (term === null) throw new RangeError('Invalid term')
  return {
    p_amount_centavos: fromPesos(values.amount),
    p_term_months: term,
    p_purpose: values.purpose,
  }
}

export function toAdminCreateLoanArgs(values: AdminLoanRequestValues): AdminCreateLoanArgs {
  return { p_member_id: values.member_id, ...toSubmitLoanArgs(values) }
}

export async function submitLoanApplication(
  client: TypedSupabaseClient,
  args: SubmitLoanArgs,
): Promise<string> {
  const { data, error } = await client.rpc('submit_loan_application', args)
  if (error) throw new Error(error.message)
  return data
}

export async function adminCreateLoanApplication(
  client: TypedSupabaseClient,
  args: AdminCreateLoanArgs,
): Promise<string> {
  const { data, error } = await client.rpc('admin_create_loan_application', args)
  if (error) throw new Error(error.message)
  return data
}

/* ---------------------------------------------------------------------------------------------- */
/* Lists                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

/** No member filter is ever sent: RLS returns the caller's own loans (or all, for admins). */
export const LOAN_DETAIL_COLUMNS =
  'id, loan_code, application_code, member_id, member_code, borrower_name, status, ' +
  'requested_amount_centavos::text, requested_term_months, purpose, submitted_by_admin, ' +
  'submitted_at, principal_centavos::text, monthly_rate_percent::text, interest_method, ' +
  'term_months, loan_date, due_date, review_remarks, day_count_convention, self_approved, ' +
  'self_released, next_reminder_date, overdue_reason, overdue_reminder_no, ' +
  'overdue_reminder_due_date, overdue_grace_ends_on, overdue_interest_shortfall_centavos::text, ' +
  'overdue_balance_centavos::text, overdue_evaluated_on'

export type LoanDetailRow = {
  id: string
  loan_code: string
  application_code: string
  member_id: string
  member_code: string
  borrower_name: string
  status: LoanStatus
  requested_amount_centavos: string | number
  requested_term_months: number
  purpose: string
  submitted_by_admin: boolean
  submitted_at: string
  principal_centavos: string | number | null
  monthly_rate_percent: string | null
  interest_method: string
  term_months: number | null
  loan_date: string | null
  due_date: string | null
  review_remarks: string | null
  /** Snapshotted at approval (S21, D14). */
  day_count_convention: string | null
  /** D18 "Self-Approved Loan" (set by the database at review; immutable). */
  self_approved: boolean
  /** D18 "Self-Released Loan" (set by the database at release; immutable). S22. */
  self_released: boolean
  /** First reminder date on or after today (Asia/Manila); reminders only (S22). */
  next_reminder_date: string | null
  /** S25 · latest D19 evaluation of an Overdue loan (null otherwise). */
  overdue_reason?: OverdueReason | string | null
  overdue_reminder_no?: number | null
  overdue_reminder_due_date?: string | null
  overdue_grace_ends_on?: string | null
  overdue_interest_shortfall_centavos?: string | number | null
  overdue_balance_centavos?: string | number | null
  overdue_evaluated_on?: string | null
}

/** D19 (S25): why a loan is Overdue. */
export type OverdueReason = 'missed_reminder' | 'maturity'

export type OverdueInfo = {
  reason: OverdueReason
  /** The latest reminder whose grace has ended (null only if none had, maturity case). */
  reminderNo: number | null
  reminderDueDate: string | null
  graceEndsOn: string | null
  /** Interest still needed to cover that reminder's obligation (D19), centavos. */
  interestShortfall: Centavos
  /** Remaining balance (principal + interest) on `evaluatedOn`, centavos. */
  balance: Centavos
  evaluatedOn: string
}

export type Loan = {
  id: string
  code: string
  applicationCode: string
  memberId: string
  memberCode: string
  borrowerName: string
  status: LoanStatus
  requestedAmount: Centavos
  requestedTermMonths: number
  purpose: string
  submittedByAdmin: boolean
  submittedAt: string
  /** Set at approval (S21). */
  principal: Centavos | null
  /** Exact decimal string, e.g. "5.0000"; set at approval (S21). */
  monthlyRatePercent: string | null
  interestMethod: string
  termMonths: number | null
  loanDate: string | null
  dueDate: string | null
  reviewRemarks: string | null
  dayCountConvention: string | null
  /** D18: reviewed by an admin linked to the borrower's member record. */
  selfApproved: boolean
  /** D18: released by an admin linked to the borrower's member record. */
  selfReleased: boolean
  nextReminderDate: string | null
  /** S25 · set only while the loan is Overdue (from its latest D19 evaluation). */
  overdue: OverdueInfo | null
}

function amountInRange(value: string | number): Centavos {
  const amount = parseCentavos(value)
  if (amount <= 0 || amount > MAX_TRANSACTION_CENTAVOS) {
    throw new RangeError(`Loan amount out of range: ${amount}`)
  }
  return amount
}

function toOverdue(row: LoanDetailRow): OverdueInfo | null {
  const reason = row.overdue_reason
  if (row.status !== 'overdue' || (reason !== 'missed_reminder' && reason !== 'maturity')) {
    return null
  }
  return {
    reason,
    reminderNo: row.overdue_reminder_no ?? null,
    reminderDueDate: row.overdue_reminder_due_date ?? null,
    graceEndsOn: row.overdue_grace_ends_on ?? null,
    interestShortfall: parseCentavos(row.overdue_interest_shortfall_centavos ?? '0'),
    balance: parseCentavos(row.overdue_balance_centavos ?? '0'),
    evaluatedOn: row.overdue_evaluated_on ?? '',
  }
}

export function toLoan(row: LoanDetailRow): Loan {
  return {
    id: row.id,
    code: row.loan_code,
    applicationCode: row.application_code,
    memberId: row.member_id,
    memberCode: row.member_code,
    borrowerName: row.borrower_name,
    status: row.status,
    requestedAmount: amountInRange(row.requested_amount_centavos),
    requestedTermMonths: row.requested_term_months,
    purpose: row.purpose,
    submittedByAdmin: row.submitted_by_admin,
    submittedAt: row.submitted_at,
    principal: row.principal_centavos === null ? null : amountInRange(row.principal_centavos),
    monthlyRatePercent: row.monthly_rate_percent,
    interestMethod: row.interest_method,
    termMonths: row.term_months,
    loanDate: row.loan_date,
    dueDate: row.due_date,
    reviewRemarks: row.review_remarks,
    dayCountConvention: row.day_count_convention,
    selfApproved: row.self_approved,
    selfReleased: row.self_released,
    nextReminderDate: row.next_reminder_date,
    overdue: toOverdue(row),
  }
}

export async function fetchLoans(client: TypedSupabaseClient): Promise<Loan[]> {
  const { data, error } = await client
    .from('loan_details')
    .select(LOAN_DETAIL_COLUMNS)
    .order('submitted_at', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as LoanDetailRow[]).map(toLoan)
}

/** One loan by id (RLS decides visibility); null when not found / not visible. */
export async function fetchLoan(client: TypedSupabaseClient, id: string): Promise<Loan | null> {
  const { data, error } = await client
    .from('loan_details')
    .select(LOAN_DETAIL_COLUMNS)
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? toLoan(data as unknown as LoanDetailRow) : null
}

export function filterLoans(loans: readonly Loan[], filter: LoanFilter): Loan[] {
  return filter === 'all' ? [...loans] : loans.filter((l) => l.status === filter)
}

export type MemberOption = { id: string; member_code: string; full_name: string }

/** Active members only (D16): the admin form offers no one who could not apply. */
export async function fetchActiveMembers(client: TypedSupabaseClient): Promise<MemberOption[]> {
  const { data, error } = await client
    .from('members')
    .select('id, member_code, full_name')
    .eq('status', 'active')
    .order('full_name')
  if (error) throw new Error(error.message)
  return data ?? []
}

/** Cache keys; the user id only scopes the cache (it is never sent as a filter). */
export const myLoansQueryKey = (userId: string) => ['portal', 'loans', userId] as const
export const adminLoansQueryKey = ['admin', 'loans'] as const
export const adminLoanQueryKey = (id: string) => ['admin', 'loans', id] as const
export const selfLoanQueryKey = (id: string) => ['admin', 'loans', id, 'is-self'] as const
export const activeMembersQueryKey = ['admin', 'loan-active-members'] as const

const submittedFormat = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium',
  timeZone: 'Asia/Manila',
})
/** A timestamp shown as its Asia/Manila calendar date. */
export const formatSubmittedAt = (iso: string) => submittedFormat.format(new Date(iso))

export const formatTerm = (months: number) => (months === 1 ? '1 month' : `${months} months`)

/* ---------------------------------------------------------------------------------------------- */
/* Overdue (S25, D19)                                                                              */
/* ---------------------------------------------------------------------------------------------- */

/** Short reason, used as the Overdue badge tooltip and under the badge. */
export function overdueReasonText(info: OverdueInfo): string {
  if (info.reason === 'maturity') {
    return 'Past the final reminder date + grace period with a remaining balance (maturity)'
  }
  const due = info.reminderDueDate ? ` (due ${info.reminderDueDate})` : ''
  const grace = info.graceEndsOn ? `, grace ended ${info.graceEndsOn}` : ''
  return (
    `Missed reminder #${info.reminderNo ?? '?'}${due}${grace}: ` +
    `${formatPHP(info.interestShortfall)} interest unpaid`
  )
}

/** What the member must pay to become current again (no penalty is ever charged — D4). */
export function overdueNotice(loan: Pick<Loan, 'code'> & { overdue: OverdueInfo }): string {
  const o = loan.overdue
  if (o.reason === 'maturity') {
    return (
      `${loan.code} is overdue: the final reminder date and the grace period have passed and ` +
      `${formatPHP(o.balance)} remained on ${o.evaluatedOn}. Pay the full balance to become ` +
      "current; interest keeps accruing daily, so see the Statement for today's payoff. " +
      'No penalty is charged.'
    )
  }
  return (
    `${loan.code} is overdue: the interest due by reminder #${o.reminderNo ?? '?'}` +
    `${o.reminderDueDate ? ` (${o.reminderDueDate})` : ''} was not paid within the grace ` +
    `period. Pay at least ${formatPHP(o.interestShortfall)} of interest to become current. ` +
    'No penalty is charged; interest keeps accruing daily.'
  )
}

export type OverdueRunResult = {
  asOf: string
  evaluated: number
  overdue: number
  newlyOverdue: number
  cured: number
  rowsWritten: number
}

/** Admin-only (checked by the database): re-evaluates every open loan as of today. */
export async function runOverdueCheck(client: TypedSupabaseClient): Promise<OverdueRunResult> {
  const { data, error } = await client.rpc('run_overdue_evaluation')
  if (error) throw new Error(error.message)
  const row = data?.[0]
  if (!row) throw new Error('The overdue check returned no result.')
  return {
    asOf: row.as_of,
    evaluated: row.evaluated,
    overdue: row.overdue,
    newlyOverdue: row.newly_overdue,
    cured: row.cured,
    rowsWritten: row.rows_written,
  }
}

export function overdueRunSummary(r: OverdueRunResult): string {
  return (
    `Overdue check done (as of ${r.asOf}): ${r.evaluated} open loan(s) evaluated, ` +
    `${r.overdue} overdue (${r.newlyOverdue} newly), ${r.cured} cured.`
  )
}
