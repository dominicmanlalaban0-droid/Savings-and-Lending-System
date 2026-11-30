/**
 * Member withdrawal requests (S37c, owner decision D32; D9, D13, D18, D26, D29).
 *
 * Three distinct amounts: Requested (member), Approved (admin-authorized maximum) and Released
 * (actually paid). Members may request ANY amount — the form shows the current savings for
 * information only and never blocks a larger request. Nothing is deducted until the release.
 * Released ≤ Approved is enforced by the database (table CHECK + RPC); the admin form enforces it
 * too. All money is exact: amounts arrive as `::text` and are parsed to `bigint`; peso input is
 * parsed with `fromPesos` (no floating point).
 */
import { z } from 'zod'
import { parseExactCentavos, type BigintValue } from '@/features/finance/ledger'
import { formatExactPHP } from '@/features/contributions/summaries'
import type { Database } from '@/lib/database.types'
import { fromPesos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { isFutureManila, FUTURE_TRANSACTION_MESSAGE, type ISODate } from '@/lib/dates'

export type { GetClient } from '@/features/members/members'
export { loadClient } from '@/features/members/members'

export type WithdrawalRequestStatus = Database['public']['Enums']['withdrawal_request_status']
export type PaymentMethod = Database['public']['Enums']['payment_method']

export const WITHDRAWAL_REQUEST_STATUSES: readonly WithdrawalRequestStatus[] = [
  'pending',
  'needs_info',
  'approved',
  'released',
  'rejected',
  'cancelled',
]
export const OPEN_STATUSES: readonly WithdrawalRequestStatus[] = [
  'pending',
  'needs_info',
  'approved',
]

export const STATUS_LABELS: Record<WithdrawalRequestStatus, string> = {
  pending: 'Pending approval',
  needs_info: 'Needs information',
  approved: 'Approved – awaiting release',
  released: 'Released',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
}

/** Badge keys understood by StatusBadge's tone map. */
export const STATUS_BADGE: Record<WithdrawalRequestStatus, string> = {
  pending: 'pending',
  needs_info: 'under review',
  approved: 'approved',
  released: 'released',
  rejected: 'rejected',
  cancelled: 'cancelled',
}

export const MAX_REQUEST_CENTAVOS = 100_000_000_000_000n
export const TEXT_MAX = 1000

export const NOT_DEDUCTED_NOTE =
  'Nothing is deducted from your savings when you request or when a request is approved — only ' +
  'the released amount is deducted, on the day it is released.'
export const SAVINGS_INFO_NOTE =
  'For information only: you may request any amount. The treasurer checks your savings when ' +
  'approving and again when releasing.'
/** D36: the label for approved-but-unreleased amounts (reserved, not deducted). */
export const PENDING_APPROVED_LABEL = 'Pending Approved Withdrawal'
export const RELEASE_LIMIT_MESSAGE =
  'The released amount cannot exceed the approved amount. Modify the approved amount first.'

/* ---------------------------------------------------------------------------------------------- */
/* Rows                                                                                            */
/* ---------------------------------------------------------------------------------------------- */

/** Member view: own rows of `withdrawal_requests` (RLS), money as exact text. */
export const MY_REQUEST_COLUMNS =
  'id, code, status, requested_amount_centavos::text, requested_release_date, member_reason, ' +
  'approved_amount_centavos::text, approved_at, decision_reason, rejection_reason, info_request, ' +
  'member_response, released_amount_centavos::text, released_on, created_at'

export type MyRequestRow = {
  id: string
  code: string
  status: WithdrawalRequestStatus
  requested_amount_centavos: BigintValue
  requested_release_date: string | null
  member_reason: string | null
  approved_amount_centavos: BigintValue | null
  approved_at: string | null
  decision_reason: string | null
  rejection_reason: string | null
  info_request: string | null
  member_response: string | null
  released_amount_centavos: BigintValue | null
  released_on: string | null
  created_at: string
}

export type WithdrawalRequest = {
  id: string
  code: string
  status: WithdrawalRequestStatus
  requested: bigint
  requestedReleaseDate: string | null
  memberReason: string | null
  approved: bigint | null
  decisionReason: string | null
  rejectionReason: string | null
  infoRequest: string | null
  memberResponse: string | null
  released: bigint | null
  releasedOn: string | null
  createdAt: string
}

const optAmount = (v: BigintValue | null | undefined): bigint | null =>
  v === null || v === undefined ? null : parseExactCentavos(v)

export function toRequest(r: MyRequestRow): WithdrawalRequest {
  return {
    id: r.id,
    code: r.code,
    status: r.status,
    requested: parseExactCentavos(r.requested_amount_centavos),
    requestedReleaseDate: r.requested_release_date,
    memberReason: r.member_reason,
    approved: optAmount(r.approved_amount_centavos),
    decisionReason: r.decision_reason,
    rejectionReason: r.rejection_reason,
    infoRequest: r.info_request,
    memberResponse: r.member_response,
    released: optAmount(r.released_amount_centavos),
    releasedOn: r.released_on,
    createdAt: r.created_at,
  }
}

export type QueueRow =
  Database['public']['Functions']['withdrawal_request_queue']['Returns'][number]

export type QueueItem = WithdrawalRequest & {
  memberId: string
  memberCode: string
  memberName: string
  memberStatus: string
  selfApproved: boolean
  savings: bigint
  reservedByOthers: bigint
  available: bigint
  exceedsAvailable: boolean
  releasedContributionCode: string | null
  releasedReference: string | null
}

export function toQueueItem(r: QueueRow): QueueItem {
  return {
    ...toRequest(r as unknown as MyRequestRow),
    memberId: r.member_id,
    memberCode: r.member_code,
    memberName: r.member_name,
    memberStatus: r.member_status,
    selfApproved: r.self_approved,
    savings: parseExactCentavos(r.savings_centavos),
    reservedByOthers: parseExactCentavos(r.reserved_by_others_centavos),
    available: parseExactCentavos(r.available_centavos),
    exceedsAvailable: r.exceeds_available,
    releasedContributionCode: r.released_contribution_code ?? null,
    releasedReference: r.released_reference_no ?? null,
  }
}

/** aria props for an invalid form field. */
export const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

export const formatAmount = (v: bigint | null): string => (v === null ? '—' : formatExactPHP(v))

/** "Open" = still awaiting a decision or the release. */
export const isOpen = (r: Pick<WithdrawalRequest, 'status'>) => OPEN_STATUSES.includes(r.status)

/** Summary for the member dashboard: open requests and their amounts. */
export function openSummary(rows: readonly WithdrawalRequest[]) {
  const open = rows.filter(isOpen)
  return {
    count: open.length,
    needsInfo: open.filter((r) => r.status === 'needs_info').length,
    approvedAwaitingRelease: open
      .filter((r) => r.status === 'approved')
      .reduce((s, r) => s + (r.approved ?? 0n), 0n),
    requestedPending: open
      .filter((r) => r.status !== 'approved')
      .reduce((s, r) => s + r.requested, 0n),
  }
}

/** Approve form default: min(requested, available), never below zero. */
export function defaultApproveAmount(requested: bigint, available: bigint): bigint {
  const cap = available > 0n ? available : 0n
  return requested < cap ? requested : cap
}

/** Exact peso text for a centavo bigint, e.g. 123456n → "1234.56" (form defaults). */
export function toPesoInput(c: bigint): string {
  const neg = c < 0n
  const abs = neg ? -c : c
  return `${neg ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`
}

/* ---------------------------------------------------------------------------------------------- */
/* Validation                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

/** Parses a peso amount to exact centavos (> 0, ≤ the S13 cap), or returns an error message. */
export function parseAmount(
  input: string,
): { ok: true; centavos: bigint } | { ok: false; error: string } {
  let c: number
  try {
    c = fromPesos(input)
  } catch {
    return { ok: false, error: 'Enter an amount in pesos, e.g. 1500 or 1,500.50' }
  }
  const v = BigInt(c)
  if (v <= 0n) return { ok: false, error: 'Amount must be greater than zero' }
  if (v > MAX_REQUEST_CENTAVOS) return { ok: false, error: 'Amount is above the maximum allowed' }
  return { ok: true, centavos: v }
}

const optionalText = z
  .string()
  .trim()
  .max(TEXT_MAX, `At most ${TEXT_MAX} characters`)
  .transform((s) => (s === '' ? null : s))
const requiredText = (label: string) =>
  z.string().trim().min(1, `${label} is required`).max(TEXT_MAX, `At most ${TEXT_MAX} characters`)
const ISO = /^\d{4}-\d{2}-\d{2}$/

export const requestFormSchema = (today: ISODate) =>
  z.object({
    amount: z.string(),
    releaseDate: z
      .string()
      .trim()
      .refine((s) => s === '' || ISO.test(s), 'Use a valid date')
      .refine((s) => s === '' || s >= today, 'The preferred release date cannot be in the past')
      .transform((s) => (s === '' ? null : s)),
    reason: optionalText,
  })

export type FieldErrors = Partial<Record<string, string>>

function zodErrors(err: z.ZodError): FieldErrors {
  const out: FieldErrors = {}
  for (const issue of err.issues) {
    const key = String(issue.path[0] ?? 'form')
    if (!out[key]) out[key] = issue.message
  }
  return out
}

export type RequestInput = { amount: string; releaseDate: string; reason: string }
export function validateRequest(input: RequestInput, today: ISODate) {
  const parsed = requestFormSchema(today).safeParse(input)
  const errors: FieldErrors = parsed.success ? {} : zodErrors(parsed.error)
  const amount = parseAmount(input.amount)
  if (!amount.ok) errors.amount = amount.error
  if (!parsed.success || !amount.ok) return { ok: false as const, errors }
  return {
    ok: true as const,
    value: {
      amount: amount.centavos,
      releaseDate: parsed.data.releaseDate,
      reason: parsed.data.reason,
    },
  }
}

/** Approve / modify: amount ≤ available savings; reason required when ≠ requested (or modify). */
export function validateApproval(
  input: { amount: string; reason: string },
  ctx: { requested: bigint; available: bigint; reasonRequired?: boolean },
) {
  const errors: FieldErrors = {}
  const amount = parseAmount(input.amount)
  const reason = input.reason.trim()
  if (!amount.ok) errors.amount = amount.error
  else if (amount.centavos > ctx.available)
    errors.amount = `Exceeds the member's available savings (${formatExactPHP(
      ctx.available > 0n ? ctx.available : 0n,
    )})`
  if (amount.ok && !reason && (ctx.reasonRequired || amount.centavos !== ctx.requested))
    errors.reason = ctx.reasonRequired
      ? 'A reason is required'
      : 'A reason is required when the approved amount differs from the requested amount'
  if (reason.length > TEXT_MAX) errors.reason = `At most ${TEXT_MAX} characters`
  if (!amount.ok || Object.keys(errors).length > 0) return { ok: false as const, errors }
  return { ok: true as const, value: { amount: amount.centavos, reason: reason || null } }
}

export const releaseFormSchema = z.object({
  date: z
    .string()
    .trim()
    .regex(ISO, 'Use a valid date')
    .refine((s) => !isFutureManila(s), FUTURE_TRANSACTION_MESSAGE),
  method: z.enum(['cash', 'bank_transfer', 'e_wallet', 'other']),
  accountId: z.string().min(1, 'Choose the fund location'),
  reference: z.string().trim().max(100, 'At most 100 characters'),
})

export type ReleaseInput = {
  amount: string
  date: string
  method: PaymentMethod
  accountId: string
  reference: string
}

/** Release: amount ≤ approved (D32), date ≤ Manila today (D26), method and account required. */
export function validateRelease(input: ReleaseInput, ctx: { approved: bigint }) {
  const parsed = releaseFormSchema.safeParse(input)
  const errors: FieldErrors = parsed.success ? {} : zodErrors(parsed.error)
  const amount = parseAmount(input.amount)
  if (!amount.ok) errors.amount = amount.error
  else if (amount.centavos > ctx.approved) errors.amount = RELEASE_LIMIT_MESSAGE
  if (!parsed.success || Object.keys(errors).length > 0) return { ok: false as const, errors }
  return {
    ok: true as const,
    value: {
      amount: (amount as { centavos: bigint }).centavos,
      date: parsed.data.date,
      method: parsed.data.method,
      accountId: parsed.data.accountId,
      reference: parsed.data.reference || null,
    },
  }
}

export const requiredMessage = (label: string, value: string) => {
  const r = requiredText(label).safeParse(value)
  return r.success ? null : (r.error.issues[0]?.message ?? `${label} is required`)
}

/* ---------------------------------------------------------------------------------------------- */
/* Queries & RPCs                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

export const myRequestsQueryKey = (userId: string) =>
  ['withdrawal-requests', 'mine', userId] as const
export const queueQueryKey = ['withdrawal-requests', 'queue'] as const
export const accountsQueryKey = ['withdrawal-requests', 'accounts'] as const

/** The caller's own requests (RLS: own member only; no id is sent). */
export async function fetchMyRequests(client: TypedSupabaseClient): Promise<WithdrawalRequest[]> {
  const { data, error } = await client
    .from('withdrawal_requests')
    .select(MY_REQUEST_COLUMNS)
    .order('created_at', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as MyRequestRow[]).map(toRequest)
}

/** Admin queue (all requests, newest first within status groups). */
export async function fetchQueue(client: TypedSupabaseClient): Promise<QueueItem[]> {
  const { data, error } = await client.rpc('withdrawal_request_queue', {})
  if (error) throw new Error(error.message)
  return (data ?? []).map(toQueueItem)
}

export async function fetchAccounts(
  client: TypedSupabaseClient,
): Promise<{ id: string; name: string }[]> {
  const { data, error } = await client
    .from('financial_accounts')
    .select('id, name')
    .eq('is_active', true)
    .order('name', { ascending: true })
  if (error) throw new Error(error.message)
  return data ?? []
}

/** bigint centavos → RPC number (always a safe integer: ≤ 1e14 by validation). */
const n = (c: bigint) => Number(c)

async function call(
  client: TypedSupabaseClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { data, error } = await (
    client.rpc as unknown as (
      f: string,
      a: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string } | null }>
  )(fn, args)
  if (error) throw new Error(error.message)
  return data
}

export type WithdrawalAction =
  | { kind: 'submit'; amount: bigint; releaseDate: string | null; reason: string | null }
  | { kind: 'respond'; id: string; response: string }
  | { kind: 'cancel'; id: string }
  | { kind: 'approve'; id: string; amount: bigint; reason: string | null }
  | { kind: 'modify'; id: string; amount: bigint; reason: string }
  | { kind: 'info'; id: string; message: string }
  | { kind: 'reject'; id: string; reason: string }
  | {
      kind: 'release'
      id: string
      amount: bigint
      date: string
      method: PaymentMethod
      accountId: string
      reference: string | null
    }

export function runAction(client: TypedSupabaseClient, a: WithdrawalAction): Promise<unknown> {
  switch (a.kind) {
    case 'submit':
      return call(client, 'submit_withdrawal_request', {
        p_amount_centavos: n(a.amount),
        p_requested_release_date: a.releaseDate,
        p_reason: a.reason,
      })
    case 'respond':
      return call(client, 'respond_withdrawal_request', { p_id: a.id, p_response: a.response })
    case 'cancel':
      return call(client, 'cancel_withdrawal_request', { p_id: a.id })
    case 'approve':
      return call(client, 'approve_withdrawal_request', {
        p_id: a.id,
        p_approved_amount_centavos: n(a.amount),
        p_reason: a.reason,
      })
    case 'modify':
      return call(client, 'modify_approved_withdrawal', {
        p_id: a.id,
        p_new_approved_amount_centavos: n(a.amount),
        p_reason: a.reason,
      })
    case 'info':
      return call(client, 'request_withdrawal_info', { p_id: a.id, p_message: a.message })
    case 'reject':
      return call(client, 'reject_withdrawal_request', { p_id: a.id, p_reason: a.reason })
    case 'release':
      return call(client, 'release_withdrawal_request', {
        p_id: a.id,
        p_released_amount_centavos: n(a.amount),
        p_release_date: a.date,
        p_payment_method: a.method,
        p_account_id: a.accountId,
        p_reference_no: a.reference,
      })
  }
}
