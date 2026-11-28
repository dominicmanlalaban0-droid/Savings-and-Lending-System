/**
 * Loan repayments (S23, spec M5 / §11; D2 revised, D3, D6, D14, D15, D17).
 *
 * The database does the money work in ONE transaction (`record_loan_repayment()` for admins,
 * `verify_loan_repayment_submission()` for a member's confirmation): it accrues interest exactly
 * on the outstanding principal from the last posting date to the payment date, rounds half-up
 * with the sub-centavo carry, pays interest first and then principal, rejects overpayments,
 * posts one approved ledger receipt, records the allocation and advances the loan state.
 *
 * The UI only PREVIEWS that with the same pure engine (`src/lib/loans`) from the stored
 * `loan_state` and the loan's snapshotted rate / convention, so the admin sees the interest due
 * and the payoff before confirming. The preview is informational; the database recomputes.
 *
 * A member's submission is PENDING and has no effect on any balance until an admin verifies it.
 * Money is integer centavos (pesos typed as text → `fromPesos`); bigint/numeric columns are
 * selected as text and parsed exactly.
 */
import { z } from 'zod'
import { MAX_TRANSACTION_CENTAVOS, parseCentavos } from '@/features/finance/ledger'
import type { PaymentMethod } from '@/features/payments/payments'
import type { Database } from '@/lib/database.types'
import { daysBetween, parseISODate, type ISODate } from '@/lib/dates'
import {
  OverpaymentError,
  parseRatePercent,
  postPayment,
  quote,
  rational,
  type LoanState,
} from '@/lib/loans'
import { fromPesos, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { isDayCountConvention } from './review'

type Status = Database['public']['Enums']['contribution_status']

export const PAYABLE_STATUSES = ['active', 'partially_paid', 'overdue'] as const
export function isPayableStatus(status: string): boolean {
  return (PAYABLE_STATUSES as readonly string[]).includes(status)
}

export const PENDING_NOT_APPLIED = 'Pending — not yet applied'
export const REFERENCE_MAX = 100
export const REMARKS_MAX = 300
export const NOTE_MAX = 500
export const REJECT_REMARKS_MAX = 500
export const QUOTE_NOTE =
  'Preview from the loan engine: interest accrues daily on the outstanding principal from the ' +
  'last posting date; payments go to interest first, then principal. The database recomputes ' +
  'the same figures when you confirm.'

/* ---------------------------------------------------------------------------------------------- */
/* Loan state + quote                                                                              */
/* ---------------------------------------------------------------------------------------------- */

const INTEGER_TEXT = /^-?\d+$/

function exactInteger(value: string | number, what: string): bigint {
  const text = typeof value === 'number' ? String(value) : value.trim()
  if (!INTEGER_TEXT.test(text)) throw new RangeError(`Invalid ${what}: ${String(value)}`)
  return BigInt(text)
}

export const LOAN_STATE_COLUMNS =
  'loan_id, principal_outstanding_centavos::text, unpaid_interest_centavos::text, ' +
  'interest_carry_num::text, interest_carry_den::text, accrued_from'

export type LoanStateRow = {
  loan_id: string
  principal_outstanding_centavos: string | number
  unpaid_interest_centavos: string | number
  interest_carry_num: string | number
  interest_carry_den: string | number
  accrued_from: string
}

export function toLoanState(row: LoanStateRow): LoanState {
  return {
    principal: parseCentavos(row.principal_outstanding_centavos),
    unpaidInterest: parseCentavos(row.unpaid_interest_centavos),
    carry: rational(
      exactInteger(row.interest_carry_num, 'carry'),
      exactInteger(row.interest_carry_den, 'carry'),
    ),
    accruedFrom: row.accrued_from,
  }
}

/** The loan's interest state (RLS: admins, or the borrower); null when not released. */
export async function fetchLoanState(
  client: TypedSupabaseClient,
  loanId: string,
): Promise<LoanState | null> {
  const { data, error } = await client
    .from('loan_state')
    .select(LOAN_STATE_COLUMNS)
    .eq('loan_id', loanId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? toLoanState(data as unknown as LoanStateRow) : null
}

export type LoanTermsForQuote = {
  monthlyRatePercent: string | null
  dayCountConvention: string | null
}

function engineTerms(terms: LoanTermsForQuote) {
  if (terms.monthlyRatePercent === null || !isDayCountConvention(terms.dayCountConvention)) {
    return null
  }
  return { rate: parseRatePercent(terms.monthlyRatePercent), convention: terms.dayCountConvention }
}

function isValidDate(value: string): value is ISODate {
  try {
    parseISODate(value)
    return true
  } catch {
    return false
  }
}

export type RepaymentQuote = {
  /** Unpaid interest + interest that would post on the date. */
  interestDue: Centavos
  principal: Centavos
  payoff: Centavos
  /** Days of interest since the last posting. */
  days: number
}

/** What is owed on `date` (null when the date is invalid or before the last posting). */
export function repaymentQuote(
  state: LoanState,
  date: string,
  terms: LoanTermsForQuote,
): RepaymentQuote | null {
  const t = engineTerms(terms)
  if (!t || !isValidDate(date) || daysBetween(state.accruedFrom, date) < 0) return null
  const q = quote(state, date, t.rate, t.convention)
  return { ...q, days: daysBetween(state.accruedFrom, date) }
}

export type AllocationPreview =
  | {
      kind: 'ok'
      interestPosted: Centavos
      interestPaid: Centavos
      principalPaid: Centavos
      principalAfter: Centavos
      unpaidInterestAfter: Centavos
      fullyPaid: boolean
    }
  | { kind: 'overpayment'; payoff: Centavos }

/** How `amount` on `date` would be applied (interest first, D3), or null when not computable. */
export function allocationPreview(
  state: LoanState,
  date: string,
  amount: Centavos | null,
  terms: LoanTermsForQuote,
): AllocationPreview | null {
  const t = engineTerms(terms)
  if (amount === null || amount <= 0 || !t || !isValidDate(date)) return null
  if (daysBetween(state.accruedFrom, date) < 0) return null
  try {
    const r = postPayment(state, date, amount, t.rate, t.convention)
    return {
      kind: 'ok',
      interestPosted: r.interestPosted,
      interestPaid: r.interestPaid,
      principalPaid: r.principalPaid,
      principalAfter: r.newState.principal,
      unpaidInterestAfter: r.newState.unpaidInterest,
      fullyPaid: r.newState.principal === 0 && r.newState.unpaidInterest === 0,
    }
  } catch (err) {
    if (err instanceof OverpaymentError) return { kind: 'overpayment', payoff: err.payoff }
    throw err
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Forms                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

/** Exact pesos string → centavos, or null. */
export function parseAmount(input: string): Centavos | null {
  try {
    return fromPesos(input)
  } catch {
    return null
  }
}

const amountField = z
  .string()
  .trim()
  .min(1, 'Enter the amount paid.')
  .refine((v) => parseAmount(v) !== null, 'Enter an amount in pesos, e.g. 1,500.00.')
  .refine((v) => {
    const c = parseAmount(v)
    return c === null || c > 0
  }, 'The amount must be greater than zero.')
  .refine((v) => {
    const c = parseAmount(v)
    return c === null || c <= MAX_TRANSACTION_CENTAVOS
  }, 'The amount is too large.')

const methodField = z.enum(['cash', 'bank_transfer', 'e_wallet', 'other'])

function dateField(today: ISODate, earliest: string | null, earliestMessage: string) {
  return z
    .string()
    .trim()
    .refine(isValidDate, 'Enter the payment date.')
    .refine((v) => !isValidDate(v) || v <= today, 'The payment date cannot be in the future.')
    .refine((v) => !isValidDate(v) || earliest === null || v >= earliest, earliestMessage)
}

/** Admin form. `accruedFrom` = last posting date: earlier dates are refused (no back-dating). */
export function recordRepaymentSchema(today: ISODate, accruedFrom: string | null) {
  return z.object({
    amount: amountField,
    paid_on: dateField(
      today,
      accruedFrom,
      `The payment date cannot be before the last posting date (${accruedFrom ?? ''}).`,
    ),
    payment_method: methodField,
    account_id: z.string().min(1, 'Choose the fund location that received the payment.'),
    reference_no: z.string().trim().max(REFERENCE_MAX, `Use at most ${REFERENCE_MAX} characters.`),
    remarks: z.string().trim().max(REMARKS_MAX, `Use at most ${REMARKS_MAX} characters.`),
  })
}
export type RecordRepaymentValues = z.infer<ReturnType<typeof recordRepaymentSchema>>
export type RecordRepaymentArgs = Database['public']['Functions']['record_loan_repayment']['Args']

export function toRecordRepaymentArgs(
  loanId: string,
  values: RecordRepaymentValues,
): RecordRepaymentArgs {
  const reference = values.reference_no.trim()
  const remarks = values.remarks.trim()
  return {
    p_loan_id: loanId,
    p_amount_centavos: fromPesos(values.amount),
    p_paid_on: values.paid_on.trim(),
    p_payment_method: values.payment_method,
    p_account_id: values.account_id,
    ...(reference === '' ? {} : { p_reference_no: reference }),
    ...(remarks === '' ? {} : { p_remarks: remarks }),
  }
}

export async function recordLoanRepayment(
  client: TypedSupabaseClient,
  args: RecordRepaymentArgs,
): Promise<string> {
  const { data, error } = await client.rpc('record_loan_repayment', args)
  if (error) throw new Error(error.message)
  return data
}

/** Member form. `loanDate` bounds the date from below. */
export function submitRepaymentSchema(today: ISODate, loanDate: string | null) {
  return z.object({
    amount: amountField,
    paid_on: dateField(today, loanDate, 'The payment date cannot be before the loan date.'),
    payment_method: methodField,
    reference_no: z.string().trim().max(REFERENCE_MAX, `Use at most ${REFERENCE_MAX} characters.`),
    account_hint: z.string(),
    member_note: z.string().trim().max(NOTE_MAX, `Use at most ${NOTE_MAX} characters.`),
  })
}
export type SubmitRepaymentValues = z.infer<ReturnType<typeof submitRepaymentSchema>>
export type SubmitRepaymentArgs = Database['public']['Functions']['submit_loan_repayment']['Args']

/** No member id is ever sent: the database derives it from the caller. */
export function toSubmitRepaymentArgs(
  loanId: string,
  values: SubmitRepaymentValues,
  receiptPath: string | null,
): SubmitRepaymentArgs {
  const args: SubmitRepaymentArgs = {
    p_loan_id: loanId,
    p_amount_centavos: fromPesos(values.amount),
    p_paid_on: values.paid_on.trim(),
    p_payment_method: values.payment_method,
  }
  const reference = values.reference_no.trim()
  const note = values.member_note.trim()
  if (reference) args.p_reference_no = reference
  if (values.account_hint) args.p_account_hint = values.account_hint
  if (note) args.p_member_note = note
  if (receiptPath) args.p_receipt_path = receiptPath
  return args
}

export async function submitLoanRepayment(
  client: TypedSupabaseClient,
  args: SubmitRepaymentArgs,
): Promise<string> {
  const { data, error } = await client.rpc('submit_loan_repayment', args)
  if (error) throw new Error(error.message)
  return data
}

/* ---------------------------------------------------------------------------------------------- */
/* Repayment history                                                                               */
/* ---------------------------------------------------------------------------------------------- */

export const REPAYMENT_COLUMNS =
  'id, repayment_code, paid_on, amount_centavos::text, payment_method, reference_no, ' +
  'posting_seq, allocation:repayment_allocations(interest_posted_centavos::text, ' +
  'interest_paid_centavos::text, principal_paid_centavos::text, unpaid_interest_after::text, ' +
  'principal_after::text, days)'

type AllocationRow = {
  interest_posted_centavos: string | number
  interest_paid_centavos: string | number
  principal_paid_centavos: string | number
  unpaid_interest_after: string | number
  principal_after: string | number
  days: number
}

export type RepaymentRow = {
  id: string
  repayment_code: string
  paid_on: string
  amount_centavos: string | number
  payment_method: PaymentMethod
  reference_no: string | null
  posting_seq: number
  allocation: AllocationRow | AllocationRow[] | null
}

export type Repayment = {
  id: string
  code: string
  paidOn: string
  amount: Centavos
  paymentMethod: PaymentMethod
  referenceNo: string | null
  seq: number
  interestPosted: Centavos
  interestPaid: Centavos
  principalPaid: Centavos
  unpaidInterestAfter: Centavos
  principalAfter: Centavos
  days: number
}

export function toRepayment(row: RepaymentRow): Repayment {
  const a = Array.isArray(row.allocation) ? row.allocation[0] : row.allocation
  if (!a) throw new RangeError(`Repayment ${row.repayment_code} has no allocation`)
  return {
    id: row.id,
    code: row.repayment_code,
    paidOn: row.paid_on,
    amount: parseCentavos(row.amount_centavos),
    paymentMethod: row.payment_method,
    referenceNo: row.reference_no,
    seq: row.posting_seq,
    interestPosted: parseCentavos(a.interest_posted_centavos),
    interestPaid: parseCentavos(a.interest_paid_centavos),
    principalPaid: parseCentavos(a.principal_paid_centavos),
    unpaidInterestAfter: parseCentavos(a.unpaid_interest_after),
    principalAfter: parseCentavos(a.principal_after),
    days: a.days,
  }
}

/** Verified repayments of a loan with their allocations, in posting order. */
export async function fetchLoanRepayments(
  client: TypedSupabaseClient,
  loanId: string,
): Promise<Repayment[]> {
  const { data, error } = await client
    .from('loan_repayments')
    .select(REPAYMENT_COLUMNS)
    .eq('loan_id', loanId)
    .order('posting_seq')
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as RepaymentRow[]).map(toRepayment)
}

/* ---------------------------------------------------------------------------------------------- */
/* Submissions                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

/** FK hints keep PostgREST from guessing a path through loan_repayments. */
export const SUBMISSION_COLUMNS =
  'id, submission_code, loan_id, amount_centavos::text, paid_on, payment_method, reference_no, ' +
  'account_hint, member_note, receipt_path, status, review_remarks, submitted_at, ' +
  'loan:loans!loan_repayment_submissions_loan_id_fkey(loan_code), ' +
  'member:members!loan_repayment_submissions_member_id_fkey(member_code, full_name), ' +
  'hint:financial_accounts!loan_repayment_submissions_account_hint_fkey(name)'

export type SubmissionRow = {
  id: string
  submission_code: string
  loan_id: string
  amount_centavos: string | number
  paid_on: string
  payment_method: PaymentMethod
  reference_no: string | null
  account_hint: string | null
  member_note: string | null
  receipt_path: string | null
  status: Status
  review_remarks: string | null
  submitted_at: string
  loan: { loan_code: string } | null
  member: { member_code: string; full_name: string } | null
  hint: { name: string } | null
}

export type RepaymentSubmission = {
  id: string
  code: string
  loanId: string
  loanCode: string
  memberLabel: string
  amount: Centavos
  paidOn: string
  paymentMethod: PaymentMethod
  referenceNo: string | null
  accountHint: string | null
  accountHintName: string | null
  note: string | null
  receiptPath: string | null
  status: Status
  reviewRemarks: string | null
  submittedAt: string
}

export function toRepaymentSubmission(row: SubmissionRow): RepaymentSubmission {
  const amount = parseCentavos(row.amount_centavos)
  if (amount <= 0 || amount > MAX_TRANSACTION_CENTAVOS) {
    throw new RangeError(`Submission amount out of range: ${amount}`)
  }
  return {
    id: row.id,
    code: row.submission_code,
    loanId: row.loan_id,
    loanCode: row.loan?.loan_code ?? '—',
    memberLabel: row.member ? `${row.member.member_code} · ${row.member.full_name}` : '—',
    amount,
    paidOn: row.paid_on,
    paymentMethod: row.payment_method,
    referenceNo: row.reference_no,
    accountHint: row.account_hint,
    accountHintName: row.hint?.name ?? null,
    note: row.member_note,
    receiptPath: row.receipt_path,
    status: row.status,
    reviewRemarks: row.review_remarks,
    submittedAt: row.submitted_at,
  }
}

/** Admins: every submission (RLS); members: their own (optionally for one loan). */
export async function fetchRepaymentSubmissions(
  client: TypedSupabaseClient,
  loanId?: string,
): Promise<RepaymentSubmission[]> {
  const query = client.from('loan_repayment_submissions').select(SUBMISSION_COLUMNS)
  const filtered = loanId === undefined ? query : query.eq('loan_id', loanId)
  const { data, error } = await filtered.order('submitted_at', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as SubmissionRow[]).map(toRepaymentSubmission)
}

export const verifyRepaymentSchema = (today: ISODate) =>
  z.object({
    account_id: z.string().min(1, 'Choose the fund location that received the payment.'),
    paid_on: dateField(today, null, ''),
    remarks: z.string().trim().max(REMARKS_MAX, `Use at most ${REMARKS_MAX} characters.`),
  })
export type VerifyRepaymentValues = z.infer<ReturnType<typeof verifyRepaymentSchema>>
export type VerifyRepaymentArgs =
  Database['public']['Functions']['verify_loan_repayment_submission']['Args']

export function toVerifyRepaymentArgs(
  submissionId: string,
  values: VerifyRepaymentValues,
): VerifyRepaymentArgs {
  const remarks = values.remarks.trim()
  return {
    p_submission_id: submissionId,
    p_account_id: values.account_id,
    p_paid_on: values.paid_on.trim(),
    ...(remarks === '' ? {} : { p_remarks: remarks }),
  }
}

export const REJECT_REMARKS_REQUIRED = 'Enter the reason for rejecting this confirmation.'
export const rejectRepaymentSchema = z.object({
  remarks: z
    .string()
    .trim()
    .min(1, REJECT_REMARKS_REQUIRED)
    .max(REJECT_REMARKS_MAX, `Use at most ${REJECT_REMARKS_MAX} characters.`),
})
export type RejectRepaymentValues = z.infer<typeof rejectRepaymentSchema>

export async function verifyRepaymentSubmission(
  client: TypedSupabaseClient,
  args: VerifyRepaymentArgs,
): Promise<string> {
  const { data, error } = await client.rpc('verify_loan_repayment_submission', args)
  if (error) throw new Error(error.message)
  return data
}

export async function rejectRepaymentSubmission(
  client: TypedSupabaseClient,
  submissionId: string,
  values: RejectRepaymentValues,
): Promise<void> {
  const { error } = await client.rpc('reject_loan_repayment_submission', {
    p_submission_id: submissionId,
    p_remarks: values.remarks.trim(),
  })
  if (error) throw new Error(error.message)
}

/* ---------------------------------------------------------------------------------------------- */
/* Cache keys                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

export const loanStateQueryKey = (loanId: string) => ['loans', loanId, 'state'] as const
export const loanRepaymentsQueryKey = (loanId: string) => ['loans', loanId, 'repayments'] as const
export const repaymentQueueQueryKey = ['admin', 'loan-repayment-submissions'] as const
export const myRepaymentSubmissionsQueryKey = (userId: string, loanId: string) =>
  ['portal', 'loan-repayment-submissions', userId, loanId] as const
