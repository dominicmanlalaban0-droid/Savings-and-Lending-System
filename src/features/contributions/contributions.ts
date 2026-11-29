/**
 * Contributions (S14, spec M3, D9). The database is the source of truth for every money rule:
 * `record_contribution()` records a VERIFIED contribution (or savings withdrawal) and its
 * approved ledger row in one transaction; official totals count verified rows only.
 *
 * Money is integer centavos. Amounts are typed as pesos strings and converted with `fromPesos`
 * (exact, no float); money columns are selected as `::text` and parsed with BigInt.
 */
import { z } from 'zod'
import { parseCentavos, MAX_TRANSACTION_CENTAVOS } from '@/features/finance/ledger'
import type { Database } from '@/lib/database.types'
import { FUTURE_TRANSACTION_MESSAGE, isFutureManila } from '@/lib/dates'
import { fromPesos, negate, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

type PublicEnums = Database['public']['Enums']
export type ContributionStatus = PublicEnums['contribution_status']
export type ContributionKind = PublicEnums['contribution_kind']
export type PaymentMethod = PublicEnums['payment_method']
export type StatusFilter = ContributionStatus | 'all'

export const CONTRIBUTION_STATUSES: readonly ContributionStatus[] = [
  'pending',
  'verified',
  'rejected',
]
export const STATUS_FILTERS: readonly StatusFilter[] = ['all', ...CONTRIBUTION_STATUSES]
export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  'cash',
  'bank_transfer',
  'e_wallet',
  'other',
]
export const CONTRIBUTION_KINDS: readonly ContributionKind[] = ['contribution', 'withdrawal']

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  e_wallet: 'E-wallet',
  other: 'Other',
}
export const KIND_LABELS: Record<ContributionKind, string> = {
  contribution: 'Contribution',
  withdrawal: 'Savings withdrawal',
}

/** Select list for `contribution_details` with the amount cast to exact text. */
export const CONTRIBUTION_DETAIL_COLUMNS =
  'id, contribution_code, member_id, member_code, member_name, txn_date, amount_centavos::text, ' +
  'kind, payment_method, account_id, account_name, reference_no, status, verified_by, ' +
  'verified_at, remarks, ledger_txn_code, reverses_contribution_id'

/** A `contribution_details` row as selected by `CONTRIBUTION_DETAIL_COLUMNS`. */
export type ContributionDetailRow = {
  id: string | null
  contribution_code: string | null
  member_id: string | null
  member_code: string | null
  member_name: string | null
  txn_date: string | null
  amount_centavos: string | number | null
  kind: ContributionKind | null
  payment_method: PaymentMethod | null
  account_id: string | null
  account_name: string | null
  reference_no: string | null
  status: ContributionStatus | null
  verified_by: string | null
  verified_at: string | null
  remarks: string | null
  ledger_txn_code: string | null
  /** S18: set on a reversing row (the reversed original's id). Optional for older fixtures. */
  reverses_contribution_id?: string | null
}

export type Contribution = {
  id: string
  code: string
  memberId: string
  memberCode: string
  memberName: string
  txnDate: string
  /** Always > 0; `kind` says whether it is money in (contribution) or out (withdrawal). */
  amount: Centavos
  kind: ContributionKind
  paymentMethod: PaymentMethod
  accountId: string
  accountName: string | null
  referenceNo: string | null
  status: ContributionStatus
  verifiedBy: string | null
  verifiedAt: string | null
  remarks: string | null
  ledgerTxnCode: string | null
  /**
   * S18: the id of the original this row reverses, or null. A reversal has the SAME kind as its
   * original and counts with the opposite sign everywhere (see `signedAmount`).
   */
  reversesId: string | null
}

function required<T>(value: T | null, field: string): T {
  if (value === null) throw new Error(`contribution_details.${field} is unexpectedly null`)
  return value
}

export function toContribution(row: ContributionDetailRow): Contribution {
  const amount = parseCentavos(required(row.amount_centavos, 'amount_centavos'))
  if (amount <= 0 || amount > MAX_TRANSACTION_CENTAVOS) {
    throw new RangeError(`Contribution amount out of range: ${amount}`)
  }
  return {
    id: required(row.id, 'id'),
    code: required(row.contribution_code, 'contribution_code'),
    memberId: required(row.member_id, 'member_id'),
    memberCode: required(row.member_code, 'member_code'),
    memberName: required(row.member_name, 'member_name'),
    txnDate: required(row.txn_date, 'txn_date'),
    amount,
    kind: required(row.kind, 'kind'),
    paymentMethod: required(row.payment_method, 'payment_method'),
    accountId: required(row.account_id, 'account_id'),
    accountName: row.account_name,
    referenceNo: row.reference_no,
    status: required(row.status, 'status'),
    verifiedBy: row.verified_by,
    verifiedAt: row.verified_at,
    remarks: row.remarks,
    ledgerTxnCode: row.ledger_txn_code,
    reversesId: row.reverses_contribution_id ?? null,
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Reversals (S18)                                                                                 */
/* ---------------------------------------------------------------------------------------------- */

/**
 * +1 when the row adds to its column (a contribution adds to contributions, a withdrawal adds to
 * withdrawals), −1 for a reversal row, which cancels its original within the same column.
 */
export const reversalSign = (c: { reversesId?: string | null }): 1n | -1n =>
  c.reversesId ? -1n : 1n

/**
 * The row's effect on the member's savings, in centavos: contributions +, withdrawals −, and a
 * reversal has the opposite sign of its kind. Integer negation only (no float arithmetic).
 */
export function signedAmount(
  c: Pick<Contribution, 'amount' | 'kind'> & { reversesId?: string | null },
): Centavos {
  const outflow = (c.kind === 'withdrawal') !== Boolean(c.reversesId)
  return outflow ? negate(c.amount) : c.amount
}

/** original id → the row that reverses it (each original is reversed at most once). */
export function reversalsByOriginal<T extends Pick<Contribution, 'reversesId'>>(
  rows: readonly T[],
): Map<string, T> {
  const map = new Map<string, T>()
  for (const r of rows) if (r.reversesId) map.set(r.reversesId, r)
  return map
}

/** Only a verified, not-yet-reversed, non-reversal row can be reversed or adjusted. */
export function canReverse(
  c: Pick<Contribution, 'id' | 'status' | 'reversesId'>,
  reversals: ReadonlyMap<string, unknown>,
): boolean {
  return c.status === 'verified' && !c.reversesId && !reversals.has(c.id)
}

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' })
/** A calendar date ('YYYY-MM-DD') formatted without shifting the day. */
export const formatTxnDate = (iso: string) => dateFormat.format(new Date(`${iso}T00:00:00Z`))

/* ---------------------------------------------------------------------------------------------- */

export type MemberOption = {
  id: string
  member_code: string
  full_name: string
  status: Database['public']['Enums']['member_status']
}
export type FundLocationOption = { id: string; name: string }

export const contributionsQueryKey = ['contributions'] as const
export const contributionFormOptionsQueryKey = ['contributions', 'form-options'] as const

export async function fetchContributions(client: TypedSupabaseClient): Promise<Contribution[]> {
  const { data, error } = await client
    .from('contribution_details')
    .select(CONTRIBUTION_DETAIL_COLUMNS)
    .order('txn_date', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as ContributionDetailRow[]).map(toContribution)
}

/**
 * Members (with status) and active fund locations. D13: any member may have a withdrawal
 * recorded, but only active members can contribute (see `membersFor`; the DB enforces both).
 */
export async function fetchFormOptions(
  client: TypedSupabaseClient,
): Promise<{ members: MemberOption[]; accounts: FundLocationOption[] }> {
  const [members, accounts] = await Promise.all([
    client
      .from('members')
      .select('id, member_code, full_name, status')
      .order('member_code', { ascending: true }),
    client
      .from('financial_accounts')
      .select('id, name')
      .eq('is_active', true)
      .order('name', { ascending: true }),
  ])
  if (members.error) throw new Error(members.error.message)
  if (accounts.error) throw new Error(accounts.error.message)
  return { members: members.data ?? [], accounts: accounts.data ?? [] }
}

/** D13: the members selectable for a kind of record. */
export function membersFor(
  members: readonly MemberOption[],
  kind: ContributionKind,
): MemberOption[] {
  return kind === 'withdrawal' ? [...members] : members.filter((m) => m.status === 'active')
}

/* ---------------------------------------------------------------------------------------------- */

export const REFERENCE_MAX = 100
export const REMARKS_MAX = 500
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Exact pesos string → centavos, or null when it is not a valid peso amount. */
export function parsePesos(input: string): Centavos | null {
  try {
    return fromPesos(input)
  } catch {
    return null
  }
}

export const recordContributionSchema = z.object({
  member_id: z.string().min(1, 'Choose a member.'),
  txn_date: z
    .string()
    .regex(ISO_DATE, 'Enter the transaction date.')
    .refine((v) => !isFutureManila(v), FUTURE_TRANSACTION_MESSAGE),
  amount: z
    .string()
    .trim()
    .min(1, 'Enter the amount.')
    .refine((v) => parsePesos(v) !== null, 'Enter an amount in pesos, e.g. 1,500.00.')
    .refine((v) => {
      const c = parsePesos(v)
      return c === null || c > 0
    }, 'The amount must be greater than zero.')
    .refine((v) => {
      const c = parsePesos(v)
      return c === null || c <= MAX_TRANSACTION_CENTAVOS
    }, 'The amount is too large.'),
  payment_method: z.enum(['cash', 'bank_transfer', 'e_wallet', 'other']),
  account_id: z.string().min(1, 'Choose a fund location.'),
  reference_no: z.string().trim().max(REFERENCE_MAX, `Use at most ${REFERENCE_MAX} characters.`),
  remarks: z.string().trim().max(REMARKS_MAX, `Use at most ${REMARKS_MAX} characters.`),
  kind: z.enum(['contribution', 'withdrawal']),
})

export type RecordContributionValues = z.infer<typeof recordContributionSchema>

export type RecordContributionArgs = Database['public']['Functions']['record_contribution']['Args']

/** Parsed form values → RPC arguments. The amount is sent as integer centavos. */
export function toRecordArgs(values: RecordContributionValues): RecordContributionArgs {
  const amount = fromPesos(values.amount)
  const args: RecordContributionArgs = {
    p_member_id: values.member_id,
    p_txn_date: values.txn_date,
    p_amount_centavos: amount,
    p_payment_method: values.payment_method,
    p_account_id: values.account_id,
    p_kind: values.kind,
  }
  if (values.reference_no) args.p_reference_no = values.reference_no
  if (values.remarks) args.p_remarks = values.remarks
  return args
}

/* ---------------------------------------------------------------------------------------------- */
/* Reverse / adjust (S18): admin-only RPCs; the DB does every money check atomically              */
/* ---------------------------------------------------------------------------------------------- */

export const REASON_MAX = 400

/** Non-whitespace reason (the DB re-checks with [[:space:]]). */
const reasonField = z
  .string()
  .trim()
  .min(1, 'Enter a reason.')
  .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`)

export const reverseContributionSchema = z.object({ reason: reasonField })
export type ReverseContributionValues = z.infer<typeof reverseContributionSchema>

export const adjustContributionSchema = z.object({
  amount: recordContributionSchema.shape.amount,
  account_id: z.string().min(1, 'Choose a fund location.'),
  txn_date: z
    .string()
    .regex(ISO_DATE, 'Enter the transaction date.')
    .refine((v) => !isFutureManila(v), FUTURE_TRANSACTION_MESSAGE),
  reason: reasonField,
})
export type AdjustContributionValues = z.infer<typeof adjustContributionSchema>

export type ReverseContributionArgs =
  Database['public']['Functions']['reverse_contribution']['Args']
export type AdjustContributionArgs = Database['public']['Functions']['adjust_contribution']['Args']

export function toReverseArgs(
  contributionId: string,
  values: ReverseContributionValues,
): ReverseContributionArgs {
  return { p_contribution_id: contributionId, p_reason: values.reason.trim() }
}

/** Parsed form values → RPC arguments. The new amount is sent as integer centavos. */
export function toAdjustArgs(
  contributionId: string,
  values: AdjustContributionValues,
): AdjustContributionArgs {
  return {
    p_contribution_id: contributionId,
    p_new_amount_centavos: fromPesos(values.amount),
    p_new_account_id: values.account_id,
    p_new_txn_date: values.txn_date,
    p_reason: values.reason.trim(),
  }
}

/** Reverses via the admin-only RPC; returns the reversing contribution id. */
export async function reverseContribution(
  client: TypedSupabaseClient,
  args: ReverseContributionArgs,
): Promise<string> {
  const { data, error } = await client.rpc('reverse_contribution', args)
  if (error) throw new Error(error.message)
  return data
}

/** Adjusts (reverse + corrected replacement) via the admin-only RPC; returns the new id. */
export async function adjustContribution(
  client: TypedSupabaseClient,
  args: AdjustContributionArgs,
): Promise<string> {
  const { data, error } = await client.rpc('adjust_contribution', args)
  if (error) throw new Error(error.message)
  return data
}

/** Records via the admin-only RPC (verify + ledger post happen atomically in the DB). */
export async function recordContribution(
  client: TypedSupabaseClient,
  args: RecordContributionArgs,
): Promise<string> {
  const { data, error } = await client.rpc('record_contribution', args)
  if (error) throw new Error(error.message)
  return data
}
