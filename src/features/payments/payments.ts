/**
 * Member payment confirmations (S15, spec M3/§5, D8, D13). A member tells the treasurer
 * "I paid my contribution". The database is the source of truth for every rule:
 * `submit_contribution_payment()` derives the member from the caller's profile, requires an
 * active member and always stores the row as PENDING — it creates no ledger row and no
 * contribution, so a submission never changes any balance or official total until an admin
 * verifies it (S16).
 *
 * Money is integer centavos: the amount is typed as a pesos string and converted with
 * `fromPesos` (exact, no float); the amount column is selected as `::text` and parsed exactly.
 */
import { z } from 'zod'
import { MAX_TRANSACTION_CENTAVOS, parseCentavos } from '@/features/finance/ledger'
import type { Database } from '@/lib/database.types'
import { fromPesos, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

type PublicEnums = Database['public']['Enums']
export type SubmissionStatus = PublicEnums['contribution_status']
export type PaymentMethod = PublicEnums['payment_method']

export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  'cash',
  'bank_transfer',
  'e_wallet',
  'other',
]
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  e_wallet: 'E-wallet',
  other: 'Other',
}

/** Shown next to every pending submission: it is not money yet. */
export const PENDING_NOT_COUNTED = 'Pending — not yet counted in your totals'

/* ---------------------------------------------------------------------------------------------- */
/* Receipt (D8)                                                                                    */
/* ---------------------------------------------------------------------------------------------- */

export const RECEIPT_BUCKET = 'payment-receipts'
/** Matches the bucket's `file_size_limit` (5 MB). */
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024
/** Matches the bucket's `allowed_mime_types`; the value is the stored file extension. */
export const RECEIPT_TYPES: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}
export const RECEIPT_ACCEPT = Object.keys(RECEIPT_TYPES).join(',')
export const RECEIPT_TOO_LARGE = 'The receipt must be 5 MB or smaller.'
export const RECEIPT_BAD_TYPE = 'The receipt must be a JPEG, PNG or WebP image, or a PDF.'

/** A user-facing error for an unacceptable receipt file, or null when it is fine. */
export function receiptFileError(file: { size: number; type: string }): string | null {
  if (!(file.type in RECEIPT_TYPES)) return RECEIPT_BAD_TYPE
  if (file.size <= 0 || file.size > MAX_RECEIPT_BYTES) return RECEIPT_TOO_LARGE
  return null
}

/**
 * Object name inside the bucket: `<auth uid>/<random uuid>.<ext>`. Storage RLS only accepts
 * uploads under the caller's own uid, and the RPC re-checks the prefix and that the object exists.
 */
export function receiptObjectPath(
  userId: string,
  mimeType: string,
  uuid: () => string = () => crypto.randomUUID(),
): string {
  const ext = RECEIPT_TYPES[mimeType]
  if (!ext) throw new Error(RECEIPT_BAD_TYPE)
  return `${userId}/${uuid()}.${ext}`
}

/** Uploads the receipt (never overwriting) and returns its object name. */
export async function uploadReceipt(
  client: TypedSupabaseClient,
  userId: string,
  file: File,
): Promise<string> {
  const problem = receiptFileError(file)
  if (problem) throw new Error(problem)
  const path = receiptObjectPath(userId, file.type)
  const { error } = await client.storage
    .from(RECEIPT_BUCKET)
    .upload(path, file, { contentType: file.type, upsert: false })
  if (error) throw new Error(error.message)
  return path
}

/* ---------------------------------------------------------------------------------------------- */
/* Form                                                                                            */
/* ---------------------------------------------------------------------------------------------- */

export const REFERENCE_MAX = 100
export const NOTE_MAX = 500
export const EARLIEST_PAID_ON = '2000-01-01'
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Exact pesos string → centavos, or null when it is not a valid peso amount. */
export function parsePesos(input: string): Centavos | null {
  try {
    return fromPesos(input)
  } catch {
    return null
  }
}

/** `today` is the member's calendar date in Asia/Manila (injected so tests are deterministic). */
export function makeSubmitPaymentSchema(today: string) {
  return z.object({
    amount: z
      .string()
      .trim()
      .min(1, 'Enter the amount you paid.')
      .refine((v) => parsePesos(v) !== null, 'Enter an amount in pesos, e.g. 1,500.00.')
      .refine((v) => {
        const c = parsePesos(v)
        return c === null || c > 0
      }, 'The amount must be greater than zero.')
      .refine((v) => {
        const c = parsePesos(v)
        return c === null || c <= MAX_TRANSACTION_CENTAVOS
      }, 'The amount is too large.'),
    paid_on: z
      .string()
      .regex(ISO_DATE, 'Enter the date you paid.')
      .refine((v) => v <= today, 'The payment date cannot be in the future.')
      .refine((v) => v >= EARLIEST_PAID_ON, 'Enter a valid payment date.'),
    payment_method: z.enum(['cash', 'bank_transfer', 'e_wallet', 'other']),
    reference_no: z.string().trim().max(REFERENCE_MAX, `Use at most ${REFERENCE_MAX} characters.`),
    account_hint: z.string(),
    member_note: z.string().trim().max(NOTE_MAX, `Use at most ${NOTE_MAX} characters.`),
  })
}

export type SubmitPaymentValues = z.infer<ReturnType<typeof makeSubmitPaymentSchema>>
export type SubmitPaymentArgs =
  Database['public']['Functions']['submit_contribution_payment']['Args']

/**
 * Parsed form values (+ uploaded receipt path) → RPC arguments. The amount is integer centavos.
 * There is deliberately no member id: the database derives it from the caller.
 */
export function toSubmitArgs(
  values: SubmitPaymentValues,
  receiptPath: string | null,
): SubmitPaymentArgs {
  const args: SubmitPaymentArgs = {
    p_amount_centavos: fromPesos(values.amount),
    p_paid_on: values.paid_on,
    p_payment_method: values.payment_method,
  }
  if (values.reference_no) args.p_reference_no = values.reference_no
  if (values.account_hint) args.p_account_hint = values.account_hint
  if (values.member_note) args.p_member_note = values.member_note
  if (receiptPath) args.p_receipt_path = receiptPath
  return args
}

export async function submitPayment(
  client: TypedSupabaseClient,
  args: SubmitPaymentArgs,
): Promise<string> {
  const { data, error } = await client.rpc('submit_contribution_payment', args)
  if (error) throw new Error(error.message)
  return data
}

export type FundLocationOption = { id: string; name: string }

/** Active fund locations (id + name only) via the member-callable RPC. */
export async function fetchFundLocations(
  client: TypedSupabaseClient,
): Promise<FundLocationOption[]> {
  const { data, error } = await client.rpc('payment_fund_locations')
  if (error) throw new Error(error.message)
  return data ?? []
}

/* ---------------------------------------------------------------------------------------------- */
/* My submissions                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

/** No member filter is sent: RLS returns only the caller's own submissions. */
export const SUBMISSION_COLUMNS =
  'id, submission_code, amount_centavos::text, paid_on, payment_method, reference_no, ' +
  'member_note, receipt_path, status, review_remarks, submitted_at'

export type SubmissionRow = {
  id: string
  submission_code: string
  amount_centavos: string | number
  paid_on: string
  payment_method: PaymentMethod
  reference_no: string | null
  member_note: string | null
  receipt_path: string | null
  status: SubmissionStatus
  review_remarks: string | null
  submitted_at: string
}

export type PaymentSubmission = {
  id: string
  code: string
  amount: Centavos
  paidOn: string
  paymentMethod: PaymentMethod
  referenceNo: string | null
  note: string | null
  hasReceipt: boolean
  status: SubmissionStatus
  reviewRemarks: string | null
  submittedAt: string
}

export function toSubmission(row: SubmissionRow): PaymentSubmission {
  const amount = parseCentavos(row.amount_centavos)
  if (amount <= 0 || amount > MAX_TRANSACTION_CENTAVOS) {
    throw new RangeError(`Submission amount out of range: ${amount}`)
  }
  return {
    id: row.id,
    code: row.submission_code,
    amount,
    paidOn: row.paid_on,
    paymentMethod: row.payment_method,
    referenceNo: row.reference_no,
    note: row.member_note,
    hasReceipt: row.receipt_path !== null,
    status: row.status,
    reviewRemarks: row.review_remarks,
    submittedAt: row.submitted_at,
  }
}

export async function fetchMySubmissions(
  client: TypedSupabaseClient,
): Promise<PaymentSubmission[]> {
  const { data, error } = await client
    .from('contribution_payment_submissions')
    .select(SUBMISSION_COLUMNS)
    .order('submitted_at', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as SubmissionRow[]).map(toSubmission)
}

/** Cache keys scoped to the signed-in user (never sent to the database as a filter). */
export const mySubmissionsQueryKey = (userId: string) =>
  ['portal', 'payment-submissions', userId] as const
export const fundLocationsQueryKey = ['portal', 'payment-fund-locations'] as const

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' })
/** A calendar date ('YYYY-MM-DD') formatted without shifting the day. */
export const formatPaidOn = (iso: string) => dateFormat.format(new Date(`${iso}T00:00:00Z`))
