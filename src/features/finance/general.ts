/**
 * General transactions (S27, spec M6, D6, D12): cash receipts (income), cash disbursements
 * (expenses), deposits and withdrawals (non-income / non-expense movements).
 *
 * The database is the source of truth for every money rule: `record_general_transaction()`
 * derives the direction from the type, the ledger trigger enforces the D6 category ↔ type rules,
 * D12 refuses any approved outflow beyond the fund balance, and approve / reject / reverse go
 * through the S13 functions. This module only maps rows and validates form input.
 *
 * Money is integer centavos: amounts are typed as pesos strings → `fromPesos` (exact, no float);
 * money columns are selected as `::text` and parsed with BigInt.
 */
import { z } from 'zod'
import type { Database } from '@/lib/database.types'
import { FUTURE_TRANSACTION_MESSAGE, isFutureManila } from '@/lib/dates'
import { formatPHP, fromPesos, negate, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  ACCOUNT_BALANCE_COLUMNS,
  MAX_TRANSACTION_CENTAVOS,
  parseCentavos,
  toAccountBalance,
  toSafeCentavos,
  type AccountBalance,
  type AccountBalanceRow,
  type ApprovalStatus,
  type BigintValue,
  type TxnCategory,
  type TxnDirection,
  type TxnType,
} from './ledger'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

export type GeneralType = Extract<TxnType, 'receipt' | 'disbursement' | 'deposit' | 'withdrawal'>

export const GENERAL_TYPES: readonly GeneralType[] = [
  'receipt',
  'disbursement',
  'deposit',
  'withdrawal',
]

export const TYPE_LABELS: Record<GeneralType | 'reversal', string> = {
  receipt: 'Cash receipt',
  disbursement: 'Cash disbursement',
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  reversal: 'Reversal',
}

/**
 * D6 category ↔ type rules (mirrors the DB trigger): receipts carry an income category
 * (`loan_interest` is excluded — interest comes only from loan repayments), disbursements an
 * expense category, deposits and withdrawals none.
 */
export const CATEGORIES_BY_TYPE: Record<GeneralType, readonly TxnCategory[]> = {
  receipt: ['fee', 'penalty', 'other_income'],
  disbursement: ['operating', 'bank_charge', 'other_expense'],
  deposit: ['none'],
  withdrawal: ['none'],
}

export const CATEGORY_LABELS: Record<TxnCategory, string> = {
  loan_interest: 'Loan interest',
  penalty: 'Penalty',
  fee: 'Fee',
  other_income: 'Other income',
  operating: 'Operating expense',
  bank_charge: 'Bank charge',
  other_expense: 'Other expense',
  none: 'None',
}

/** Every category that can appear on a general transaction (for the filter). */
export const GENERAL_CATEGORIES: readonly TxnCategory[] = [
  ...CATEGORIES_BY_TYPE.receipt,
  ...CATEGORIES_BY_TYPE.disbursement,
  'none',
]

export const directionOf = (type: GeneralType): TxnDirection =>
  type === 'receipt' || type === 'deposit' ? 'in' : 'out'

export const isCategoryAllowed = (type: GeneralType, category: TxnCategory): boolean =>
  CATEGORIES_BY_TYPE[type].includes(category)

/* ---------------------------------------------------------------------------------------------- */
/* Rows                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

/** Select list for the `general_transactions` view with the amount cast to exact text. */
export const GENERAL_TRANSACTION_COLUMNS =
  'id, txn_code, txn_date, txn_type, base_type, direction, amount_centavos::text, account_id, ' +
  'account_name, category, reference_no, description, approval_status, recorded_by, ' +
  'recorded_by_name, recorded_at, approved_by, approved_by_name, approved_at, rejected_at, ' +
  'rejection_reason, reverses_transaction_id, reverses_txn_code, reversed_by_transaction_id, ' +
  'reversed_by_txn_code'

type ViewRow = Database['public']['Views']['general_transactions']['Row']

/** A `general_transactions` row as selected by `GENERAL_TRANSACTION_COLUMNS`. */
export type GeneralTransactionRow = Omit<ViewRow, 'amount_centavos' | 'rejected_by'> & {
  amount_centavos: BigintValue | null
}

export type GeneralTransaction = {
  id: string
  txnCode: string
  txnDate: string
  txnType: GeneralType | 'reversal'
  /** For a reversal row: the original's type; otherwise the row's own type. */
  baseType: GeneralType
  direction: TxnDirection
  /** Always > 0; the sign is `direction`. */
  amount: Centavos
  accountId: string
  accountName: string
  category: TxnCategory
  referenceNo: string | null
  description: string
  status: ApprovalStatus
  recordedBy: string
  recordedByName: string | null
  recordedAt: string
  approvedBy: string | null
  approvedByName: string | null
  approvedAt: string | null
  rejectedAt: string | null
  rejectionReason: string | null
  reversesId: string | null
  reversesCode: string | null
  reversedById: string | null
  reversedByCode: string | null
}

function required<T>(value: T | null, field: string): T {
  if (value === null) throw new Error(`general_transactions.${field} is unexpectedly null`)
  return value
}

const isGeneralType = (t: TxnType): t is GeneralType =>
  (GENERAL_TYPES as readonly TxnType[]).includes(t)

export function toGeneralTransaction(row: GeneralTransactionRow): GeneralTransaction {
  const amount = parseCentavos(required(row.amount_centavos, 'amount_centavos'))
  if (amount <= 0 || amount > MAX_TRANSACTION_CENTAVOS) {
    throw new RangeError(`Transaction amount out of range: ${amount}`)
  }
  const txnType = required(row.txn_type, 'txn_type')
  const baseType = required(row.base_type, 'base_type')
  if (!isGeneralType(baseType) || (txnType !== 'reversal' && !isGeneralType(txnType))) {
    throw new Error(`general_transactions: unexpected type ${txnType}/${baseType}`)
  }
  return {
    id: required(row.id, 'id'),
    txnCode: required(row.txn_code, 'txn_code'),
    txnDate: required(row.txn_date, 'txn_date'),
    txnType,
    baseType,
    direction: required(row.direction, 'direction'),
    amount,
    accountId: required(row.account_id, 'account_id'),
    accountName: required(row.account_name, 'account_name'),
    category: required(row.category, 'category'),
    referenceNo: row.reference_no,
    description: required(row.description, 'description'),
    status: required(row.approval_status, 'approval_status'),
    recordedBy: required(row.recorded_by, 'recorded_by'),
    recordedByName: row.recorded_by_name,
    recordedAt: required(row.recorded_at, 'recorded_at'),
    approvedBy: row.approved_by,
    approvedByName: row.approved_by_name,
    approvedAt: row.approved_at,
    rejectedAt: row.rejected_at,
    rejectionReason: row.rejection_reason,
    reversesId: row.reverses_transaction_id,
    reversesCode: row.reverses_txn_code,
    reversedById: row.reversed_by_transaction_id,
    reversedByCode: row.reversed_by_txn_code,
  }
}

/** Money in is positive, money out negative (integer negation only). */
export const signedAmount = (t: Pick<GeneralTransaction, 'amount' | 'direction'>): Centavos =>
  t.direction === 'in' ? t.amount : negate(t.amount)

export const canDecide = (t: Pick<GeneralTransaction, 'status' | 'txnType'>): boolean =>
  t.status === 'pending' && t.txnType !== 'reversal'

/** Only an approved, not-yet-reversed, non-reversal row can be reversed. */
export const canReverse = (
  t: Pick<GeneralTransaction, 'status' | 'txnType' | 'reversedById'>,
): boolean => t.status === 'approved' && t.txnType !== 'reversal' && t.reversedById === null

/** Who recorded / approved: the linked member name when known, else a short id. */
export const actorLabel = (id: string | null, name: string | null): string =>
  id === null ? '' : (name ?? `Admin ${id.slice(0, 8)}`)

/**
 * Exact balance display for an unbounded aggregate: `formatPHP` within the safe-integer range,
 * otherwise an exact BigInt rendering (never a float).
 */
export function formatBalance(value: bigint): string {
  const safe = toSafeCentavos(value)
  if (safe !== null) return formatPHP(safe)
  const negative = value < 0n
  const abs = negative ? -value : value
  const pesos = (abs / 100n).toLocaleString('en-PH')
  const cents = (abs % 100n).toString().padStart(2, '0')
  return `${negative ? '-' : ''}₱${pesos}.${cents}`
}

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' })
/** A calendar date ('YYYY-MM-DD') formatted without shifting the day. */
export const formatTxnDate = (iso: string) => dateFormat.format(new Date(`${iso}T00:00:00Z`))

/* ---------------------------------------------------------------------------------------------- */
/* Filters                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

export type TypeFilter = GeneralType | 'reversal' | 'all'
export type StatusFilter = ApprovalStatus | 'all'
export type CategoryFilter = TxnCategory | 'all'

export type GeneralFilters = {
  type: TypeFilter
  status: StatusFilter
  category: CategoryFilter
  /** Inclusive 'YYYY-MM-DD' bounds; '' = open. */
  from: string
  to: string
}

export const EMPTY_FILTERS: GeneralFilters = {
  type: 'all',
  status: 'all',
  category: 'all',
  from: '',
  to: '',
}

export function filterTransactions(
  rows: readonly GeneralTransaction[],
  f: GeneralFilters,
): GeneralTransaction[] {
  return rows.filter(
    (t) =>
      (f.type === 'all' || t.txnType === f.type) &&
      (f.status === 'all' || t.status === f.status) &&
      (f.category === 'all' || t.category === f.category) &&
      (f.from === '' || t.txnDate >= f.from) &&
      (f.to === '' || t.txnDate <= f.to),
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Form                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

export const REFERENCE_MAX = 100
export const DESCRIPTION_MAX = 500
export const REASON_MAX = 400
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Exact pesos string → centavos, or null when it is not a valid peso amount. */
export function parsePesos(input: string): Centavos | null {
  try {
    return fromPesos(input)
  } catch {
    return null
  }
}

export const newTransactionSchema = z
  .object({
    txn_type: z.enum(['receipt', 'disbursement', 'deposit', 'withdrawal']),
    category: z.enum([
      'loan_interest',
      'penalty',
      'fee',
      'other_income',
      'operating',
      'bank_charge',
      'other_expense',
      'none',
    ]),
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
    txn_date: z
      .string()
      .regex(ISO_DATE, 'Enter the transaction date.')
      .refine((v) => !isFutureManila(v), FUTURE_TRANSACTION_MESSAGE),
    account_id: z.string().min(1, 'Choose a fund location.'),
    reference_no: z.string().trim().max(REFERENCE_MAX, `Use at most ${REFERENCE_MAX} characters.`),
    description: z
      .string()
      .trim()
      .min(1, 'Enter a description.')
      .max(DESCRIPTION_MAX, `Use at most ${DESCRIPTION_MAX} characters.`),
    approve: z.boolean(),
  })
  .refine((v) => isCategoryAllowed(v.txn_type, v.category), {
    message: 'Choose a category allowed for this type.',
    path: ['category'],
  })

export type NewTransactionValues = z.infer<typeof newTransactionSchema>

export type RecordGeneralArgs =
  Database['public']['Functions']['record_general_transaction']['Args']

/** Parsed form values → RPC arguments. The amount is sent as integer centavos. */
export function toRecordArgs(values: NewTransactionValues): RecordGeneralArgs {
  const args: RecordGeneralArgs = {
    p_txn_type: values.txn_type,
    p_category: values.category,
    p_amount_centavos: fromPesos(values.amount),
    p_account_id: values.account_id,
    p_txn_date: values.txn_date,
    p_description: values.description.trim(),
    p_approve: values.approve,
  }
  const reference = values.reference_no.trim()
  if (reference) args.p_reference_no = reference
  return args
}

export const reasonSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, 'Enter a reason.')
    .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`),
})

/* ---------------------------------------------------------------------------------------------- */
/* API                                                                                            */
/* ---------------------------------------------------------------------------------------------- */

export const financeQueryKey = ['finance'] as const
export const generalTransactionsQueryKey = ['finance', 'general-transactions'] as const
export const accountBalancesQueryKey = ['finance', 'account-balances'] as const

export async function fetchGeneralTransactions(
  client: TypedSupabaseClient,
): Promise<GeneralTransaction[]> {
  const { data, error } = await client
    .from('general_transactions')
    .select(GENERAL_TRANSACTION_COLUMNS)
    .order('txn_date', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as GeneralTransactionRow[]).map(toGeneralTransaction)
}

export async function fetchAccountBalances(client: TypedSupabaseClient): Promise<AccountBalance[]> {
  const { data, error } = await client
    .from('account_balances')
    .select(ACCOUNT_BALANCE_COLUMNS)
    .order('name', { ascending: true })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as AccountBalanceRow[]).map(toAccountBalance)
}

export async function recordGeneralTransaction(
  client: TypedSupabaseClient,
  args: RecordGeneralArgs,
): Promise<void> {
  const { error } = await client.rpc('record_general_transaction', args)
  if (error) throw new Error(error.message)
}

export async function approveTransaction(client: TypedSupabaseClient, id: string): Promise<void> {
  const { error } = await client.rpc('approve_transaction', { p_transaction_id: id })
  if (error) throw new Error(error.message)
}

export async function rejectTransaction(
  client: TypedSupabaseClient,
  id: string,
  reason: string,
): Promise<void> {
  const { error } = await client.rpc('reject_transaction', {
    p_transaction_id: id,
    p_reason: reason.trim(),
  })
  if (error) throw new Error(error.message)
}

export async function reverseTransaction(
  client: TypedSupabaseClient,
  id: string,
  reason: string,
): Promise<void> {
  const { error } = await client.rpc('reverse_transaction', {
    p_transaction_id: id,
    p_reason: reason.trim(),
  })
  if (error) throw new Error(error.message)
}
