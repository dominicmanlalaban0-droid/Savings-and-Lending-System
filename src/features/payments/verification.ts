/**
 * Treasurer's verification queue (S16, spec §4 M3 / M1). Every rule lives in the database:
 * `verify_payment_submission()` (admin-only) locks the submission, requires it to be pending and
 * the member to be active (D13), and in ONE transaction creates the verified contribution and its
 * approved ledger receipt — the amount and member always come from the submission, so the client
 * never sends them. `reject_payment_submission()` records remarks and has no financial effect.
 * A submission can be decided exactly once.
 *
 * Money is integer centavos: the amount column is selected as `::text` and parsed exactly.
 */
import { z } from 'zod'
import { MAX_TRANSACTION_CENTAVOS, parseCentavos } from '@/features/finance/ledger'
import type { Database } from '@/lib/database.types'
import { FUTURE_TRANSACTION_MESSAGE, isFutureManila } from '@/lib/dates'
import type { Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { RECEIPT_BUCKET, type PaymentMethod, type SubmissionStatus } from './payments'

export type QueueFilter = SubmissionStatus | 'all'
export const QUEUE_FILTERS: readonly QueueFilter[] = ['pending', 'verified', 'rejected', 'all']

/** Admins read every submission (RLS); member code/name and the hinted fund location are joined. */
export const QUEUE_COLUMNS =
  'id, submission_code, member_id, amount_centavos::text, paid_on, payment_method, ' +
  'reference_no, account_hint, member_note, receipt_path, status, reviewed_at, ' +
  'review_remarks, contribution_id, submitted_at, ' +
  'member:members(member_code, full_name), hint:financial_accounts(name)'

export type QueueRow = {
  id: string
  submission_code: string
  member_id: string
  amount_centavos: string | number
  paid_on: string
  payment_method: PaymentMethod
  reference_no: string | null
  account_hint: string | null
  member_note: string | null
  receipt_path: string | null
  status: SubmissionStatus
  reviewed_at: string | null
  review_remarks: string | null
  contribution_id: string | null
  submitted_at: string
  member: { member_code: string; full_name: string } | null
  hint: { name: string } | null
}

export type QueueItem = {
  id: string
  code: string
  memberId: string
  memberCode: string
  memberName: string
  amount: Centavos
  paidOn: string
  paymentMethod: PaymentMethod
  referenceNo: string | null
  accountHint: string | null
  accountHintName: string | null
  note: string | null
  receiptPath: string | null
  status: SubmissionStatus
  reviewedAt: string | null
  reviewRemarks: string | null
  contributionId: string | null
  submittedAt: string
}

export function toQueueItem(row: QueueRow): QueueItem {
  const amount = parseCentavos(row.amount_centavos)
  if (amount <= 0 || amount > MAX_TRANSACTION_CENTAVOS) {
    throw new RangeError(`Submission amount out of range: ${amount}`)
  }
  return {
    id: row.id,
    code: row.submission_code,
    memberId: row.member_id,
    memberCode: row.member?.member_code ?? '',
    memberName: row.member?.full_name ?? '',
    amount,
    paidOn: row.paid_on,
    paymentMethod: row.payment_method,
    referenceNo: row.reference_no,
    accountHint: row.account_hint,
    accountHintName: row.hint?.name ?? null,
    note: row.member_note,
    receiptPath: row.receipt_path,
    status: row.status,
    reviewedAt: row.reviewed_at,
    reviewRemarks: row.review_remarks,
    contributionId: row.contribution_id,
    submittedAt: row.submitted_at,
  }
}

export const verificationQueueQueryKey = ['admin', 'payment-submissions'] as const

export async function fetchVerificationQueue(client: TypedSupabaseClient): Promise<QueueItem[]> {
  const { data, error } = await client
    .from('contribution_payment_submissions')
    .select(QUEUE_COLUMNS)
    .order('submitted_at', { ascending: true })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as QueueRow[]).map(toQueueItem)
}

export function filterQueue(items: readonly QueueItem[], filter: QueueFilter): QueueItem[] {
  return filter === 'all' ? [...items] : items.filter((i) => i.status === filter)
}

/** Signed URLs for private receipts are short-lived. */
export const RECEIPT_URL_TTL_SECONDS = 300

/** A short-lived signed URL for a receipt in the private bucket (storage RLS: admins only). */
export async function receiptSignedUrl(client: TypedSupabaseClient, path: string): Promise<string> {
  const { data, error } = await client.storage
    .from(RECEIPT_BUCKET)
    .createSignedUrl(path, RECEIPT_URL_TTL_SECONDS)
  if (error || !data?.signedUrl) throw new Error(error?.message ?? 'Receipt link unavailable.')
  return data.signedUrl
}

/* ---------------------------------------------------------------------------------------------- */
/* Verify / reject                                                                                 */
/* ---------------------------------------------------------------------------------------------- */

export const REVIEW_REMARKS_MAX = 500
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export const verifySchema = z.object({
  account_id: z.string().min(1, 'Choose the fund location that received the payment.'),
  txn_date: z
    .string()
    .regex(ISO_DATE, 'Enter the transaction date.')
    .refine((v) => !isFutureManila(v), FUTURE_TRANSACTION_MESSAGE),
  remarks: z
    .string()
    .trim()
    .max(REVIEW_REMARKS_MAX, `Use at most ${REVIEW_REMARKS_MAX} characters.`),
})
export type VerifyValues = z.infer<typeof verifySchema>

export const REJECT_REMARKS_REQUIRED = 'Enter the reason for rejecting this confirmation.'
export const rejectSchema = z.object({
  remarks: z
    .string()
    .trim()
    .min(1, REJECT_REMARKS_REQUIRED)
    .max(REVIEW_REMARKS_MAX, `Use at most ${REVIEW_REMARKS_MAX} characters.`),
})
export type RejectValues = z.infer<typeof rejectSchema>

export type VerifyArgs = Database['public']['Functions']['verify_payment_submission']['Args']
export type RejectArgs = Database['public']['Functions']['reject_payment_submission']['Args']

/** Default form values: fund location = the member's hint, date = the day they paid. */
export function verifyDefaults(
  item: Pick<QueueItem, 'accountHint' | 'paidOn'>,
  activeAccountIds: readonly string[],
): VerifyValues {
  const hint = item.accountHint
  return {
    account_id: hint && activeAccountIds.includes(hint) ? hint : '',
    txn_date: item.paidOn,
    remarks: '',
  }
}

/** No amount and no member: the database takes both from the submission. */
export function toVerifyArgs(submissionId: string, values: VerifyValues): VerifyArgs {
  const args: VerifyArgs = {
    p_submission_id: submissionId,
    p_account_id: values.account_id,
    p_txn_date: values.txn_date,
  }
  if (values.remarks) args.p_remarks = values.remarks
  return args
}

export function toRejectArgs(submissionId: string, values: RejectValues): RejectArgs {
  return { p_submission_id: submissionId, p_remarks: values.remarks }
}

export async function verifySubmission(
  client: TypedSupabaseClient,
  args: VerifyArgs,
): Promise<string> {
  const { data, error } = await client.rpc('verify_payment_submission', args)
  if (error) throw new Error(error.message)
  return data
}

export async function rejectSubmission(
  client: TypedSupabaseClient,
  args: RejectArgs,
): Promise<void> {
  const { error } = await client.rpc('reject_payment_submission', args)
  if (error) throw new Error(error.message)
}
