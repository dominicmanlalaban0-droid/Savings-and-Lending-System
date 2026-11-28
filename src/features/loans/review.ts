/**
 * Loan review: approve / reject (S21, spec M4 workflow 3; D2 revised, D5, D14, D17, D18).
 *
 * The database decides everything that matters:
 * - `approve_loan()` (admins only) locks the loan, requires PENDING, bounds the principal
 *   (1 .. 1e14 centavos — D5: no limit vs the requested amount), parses the monthly rate from an
 *   exact decimal string (default: the member rate in settings, D2), bounds the term (1..120,
 *   default: requested) and snapshots the settings' day-count convention (D14);
 * - `reject_loan()` (admins only) requires remarks;
 * - D18: the flag `self_approved` is derived by the database from the reviewer; when the
 *   setting `require_second_admin_for_admin_loans` is on, a self review is refused.
 * Approval is not money: nothing is released or posted until S22.
 *
 * The interest PREVIEW here is an estimate from the S19 engine (`src/lib/loans`): daily simple
 * interest on the outstanding principal assuming release on the preview start date and no
 * repayments. There is no amortization schedule (D2 revised).
 */
import { z } from 'zod'
import { MAX_TRANSACTION_CENTAVOS } from '@/features/finance/ledger'
import { addDays, addMonths, type ISODate } from '@/lib/dates'
import type { Database } from '@/lib/database.types'
import {
  DAY_COUNT_CONVENTIONS,
  openLoan,
  parseRatePercent,
  quote,
  type DayCountConvention,
} from '@/lib/loans'
import { fromPesos, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { parsePesos, parseTerm, TERM_MAX, TERM_MIN } from './loans'

export const REMARKS_MAX = 500
/** numeric(7,4), 0 <= x < 100 — mirrors the approve_loan() check (never silently rounded). */
export const RATE_RE = /^\d{1,2}(\.\d{1,4})?$/

export const SELF_APPROVED_LABEL = 'Self-Approved Loan'
/** Same D18 flag on a REJECTED loan: the admin reviewed (rejected) their own loan. */
export const SELF_REVIEWED_LABEL = 'Self-reviewed'

/** Badge text for the D18 flag: "Self-reviewed" for rejected loans, otherwise "Self-Approved". */
export function selfFlagLabel(status: string): string {
  return status === 'rejected' ? SELF_REVIEWED_LABEL : SELF_APPROVED_LABEL
}
export const SELF_LOAN_WARNING =
  'This loan belongs to your own member record. Approving or rejecting it flags it as a ' +
  'Self-Approved Loan, permanently recorded in the audit log with your account, the date and time.'
export const SECOND_ADMIN_REQUIRED =
  'This loan belongs to your own member record and the organisation requires a different ' +
  'administrator to review loans of administrators (Settings).'
export const PREVIEW_NOTE =
  'Estimate only: simple daily interest on the outstanding principal, assuming release on the ' +
  'start date and no repayments. Interest keeps accruing until paid; there is no fixed ' +
  'installment schedule.'

/* ---------------------------------------------------------------------------------------------- */
/* Forms                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

const remarksField = z.string().trim().max(REMARKS_MAX, `Use at most ${REMARKS_MAX} characters.`)

export const approveSchema = z.object({
  principal: z
    .string()
    .trim()
    .min(1, 'Enter the approved principal.')
    .refine((v) => parsePesos(v) !== null, 'Enter an amount in pesos, e.g. 25,000.00.')
    .refine((v) => {
      const c = parsePesos(v)
      return c === null || c > 0
    }, 'The principal must be greater than zero.')
    .refine((v) => {
      const c = parsePesos(v)
      return c === null || c <= MAX_TRANSACTION_CENTAVOS
    }, 'The principal is too large.'),
  rate: z
    .string()
    .trim()
    .regex(RATE_RE, 'Enter a rate from 0 to below 100, up to 4 decimal places.'),
  term_months: z
    .string()
    .trim()
    .refine(
      (v) => parseTerm(v) !== null,
      `Enter a term of ${TERM_MIN} to ${TERM_MAX} whole months.`,
    ),
  remarks: remarksField,
})
export type ApproveValues = z.infer<typeof approveSchema>

export const rejectSchema = z.object({
  remarks: remarksField.min(1, 'Give the reason for rejecting.'),
})
export type RejectValues = z.infer<typeof rejectSchema>

export type ApproveLoanArgs = Database['public']['Functions']['approve_loan']['Args']
export type RejectLoanArgs = Database['public']['Functions']['reject_loan']['Args']

/** Parsed form values → RPC arguments (principal as integer centavos; rate as exact text). */
export function toApproveArgs(loanId: string, values: ApproveValues): ApproveLoanArgs {
  const term = parseTerm(values.term_months)
  if (term === null) throw new RangeError('Invalid term')
  const remarks = values.remarks.trim()
  return {
    p_loan_id: loanId,
    p_principal_centavos: fromPesos(values.principal),
    p_monthly_rate_percent: values.rate.trim(),
    p_term_months: term,
    ...(remarks === '' ? {} : { p_remarks: remarks }),
  }
}

export function toRejectArgs(loanId: string, values: RejectValues): RejectLoanArgs {
  return { p_loan_id: loanId, p_remarks: values.remarks.trim() }
}

/* ---------------------------------------------------------------------------------------------- */
/* Interest preview (S19 engine)                                                                   */
/* ---------------------------------------------------------------------------------------------- */

export interface InterestPreview {
  readonly startDate: ISODate
  /** startDate + 30 days. */
  readonly after30DaysDate: ISODate
  /** Interest accrued on the full principal for the 30 days [start, start + 30). */
  readonly interest30Days: Centavos
  /** One calendar month after startDate (clamped to month end). */
  readonly oneMonthDate: ISODate
  readonly oneMonthInterest: Centavos
  /** Principal + interest: the amount that would fully pay the loan on oneMonthDate. */
  readonly oneMonthPayoff: Centavos
}

export function isDayCountConvention(value: unknown): value is DayCountConvention {
  return typeof value === 'string' && (DAY_COUNT_CONVENTIONS as readonly string[]).includes(value)
}

/** Exact (BigInt) preview, or null when an input is not valid yet. */
export function interestPreview(
  principal: Centavos | null,
  ratePercent: string,
  convention: DayCountConvention,
  startDate: ISODate,
): InterestPreview | null {
  if (principal === null || principal <= 0 || principal > MAX_TRANSACTION_CENTAVOS) return null
  if (!RATE_RE.test(ratePercent.trim())) return null
  const rate = parseRatePercent(ratePercent.trim())
  const state = openLoan(startDate, principal)
  const after30DaysDate = addDays(startDate, 30)
  const oneMonthDate = addMonths(startDate, 1)
  const q30 = quote(state, after30DaysDate, rate, convention)
  const q1m = quote(state, oneMonthDate, rate, convention)
  return {
    startDate,
    after30DaysDate,
    interest30Days: q30.interestDue,
    oneMonthDate,
    oneMonthInterest: q1m.interestDue,
    oneMonthPayoff: q1m.payoff,
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Data access                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

export async function approveLoan(
  client: TypedSupabaseClient,
  args: ApproveLoanArgs,
): Promise<string> {
  const { data, error } = await client.rpc('approve_loan', args)
  if (error) throw new Error(error.message)
  return data
}

export async function rejectLoan(
  client: TypedSupabaseClient,
  args: RejectLoanArgs,
): Promise<string> {
  const { data, error } = await client.rpc('reject_loan', args)
  if (error) throw new Error(error.message)
  return data
}

/** D18: is the signed-in user reviewing their own loan? (Decided by the database.) */
export async function fetchIsSelfLoan(
  client: TypedSupabaseClient,
  loanId: string,
): Promise<boolean> {
  const { data, error } = await client.rpc('is_self_loan', { p_loan_id: loanId })
  if (error) throw new Error(error.message)
  return data === true
}
