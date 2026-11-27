/**
 * Ledger row mapping (S13). The database is the source of truth for every money rule:
 * `financial_transactions` is append-only, amounts are `bigint` centavos > 0 with the sign in
 * `direction`, and `account_balances` derives balances from APPROVED rows only.
 *
 * PostgREST serialises `bigint` as a JSON number, which silently loses precision above 2^53.
 * Queries should therefore cast money columns to text (see the `*_COLUMNS` constants) and the
 * mappers below convert the exact decimal string to `Centavos` via BigInt, refusing anything
 * outside the safe-integer range instead of rounding it.
 */
import type { Database } from '@/lib/database.types'
import { centavos, negate, sum, type Centavos } from '@/lib/money'

type PublicEnums = Database['public']['Enums']
export type AccountType = PublicEnums['account_type']
export type TxnDirection = PublicEnums['txn_direction']
export type TxnType = PublicEnums['txn_type']
export type TxnCategory = PublicEnums['txn_category']
export type ApprovalStatus = PublicEnums['approval_status']

/** A bigint centavo value as it may arrive from the API: exact text (preferred) or a number. */
export type BigintValue = string | number | bigint

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER)
const INTEGER_TEXT = /^-?\d+$/

/**
 * Converts a SQL `bigint` centavo value to `Centavos` without floating-point arithmetic.
 * Strings must be plain base-10 integers; numbers must already be safe integers (a JSON number
 * above 2^53 may have been rounded in transit, so it is rejected rather than trusted).
 */
export function parseCentavos(value: BigintValue): Centavos {
  let exact: bigint
  if (typeof value === 'bigint') {
    exact = value
  } else if (typeof value === 'string') {
    const text = value.trim()
    if (!INTEGER_TEXT.test(text)) {
      throw new RangeError(`Invalid centavo value: "${value}"`)
    }
    exact = BigInt(text)
  } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return centavos(value)
  } else {
    throw new RangeError(`Invalid centavo value: ${String(value)} (not a safe integer)`)
  }
  if (exact > MAX_SAFE || exact < MIN_SAFE) {
    throw new RangeError(`Centavo value ${exact} is outside the safe-integer range`)
  }
  // Safe: the range check above guarantees Number() is exact here.
  return centavos(Number(exact))
}

/**
 * Parses an exact integer centavo value of ANY size to `bigint` (no safe-range limit).
 * Used for aggregates (`account_balances` is unbounded `numeric`), which can legitimately exceed
 * 2^53. Strings must be plain base-10 integers; numbers must be safe integers (a larger JSON
 * number may already have lost precision, so it is rejected).
 */
export function parseExactCentavos(value: BigintValue): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'string') {
    const text = value.trim()
    if (!INTEGER_TEXT.test(text)) {
      throw new RangeError(`Invalid centavo value: "${value}"`)
    }
    return BigInt(text)
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value)
  throw new RangeError(`Invalid centavo value: ${String(value)} (not a safe integer)`)
}

/**
 * The documented safe-range path from an exact aggregate to `Centavos` (for `money.ts`
 * formatting/arithmetic): returns `null` instead of throwing when the value exceeds 2^53.
 */
export function toSafeCentavos(value: bigint): Centavos | null {
  if (value > MAX_SAFE || value < MIN_SAFE) return null
  return centavos(Number(value))
}

/** Maximum single ledger amount (DB check `financial_transactions_amount_cap`), about PHP 1 trillion. */
export const MAX_TRANSACTION_CENTAVOS = 100_000_000_000_000

/** Select list for `financial_transactions` with the amount cast to exact text. */
export const LEDGER_TRANSACTION_COLUMNS =
  'id, txn_code, txn_date, txn_type, direction, amount_centavos::text, account_id, reference_no, ' +
  'description, category, recorded_by, recorded_at, approval_status, approved_by, approved_at, ' +
  'rejected_by, rejected_at, rejection_reason, reverses_transaction_id, member_id'

/** Select list for the `account_balances` view with every money column cast to exact text. */
export const ACCOUNT_BALANCE_COLUMNS =
  'account_id, name, type, is_active, balance_centavos::text, approved_in_centavos::text, ' +
  'approved_out_centavos::text, approved_count, pending_count, rejected_count'

type TransactionTableRow = Database['public']['Tables']['financial_transactions']['Row']
type BalanceViewRow = Database['public']['Views']['account_balances']['Row']

/** A `financial_transactions` row as selected by `LEDGER_TRANSACTION_COLUMNS`. */
export type LedgerTransactionRow = Omit<
  TransactionTableRow,
  'amount_centavos' | 'source_table' | 'source_id'
> & { amount_centavos: BigintValue }

/** An `account_balances` row as selected by `ACCOUNT_BALANCE_COLUMNS`. */
export type AccountBalanceRow = Omit<
  BalanceViewRow,
  'balance_centavos' | 'approved_in_centavos' | 'approved_out_centavos'
> & {
  balance_centavos: BigintValue | null
  approved_in_centavos: BigintValue | null
  approved_out_centavos: BigintValue | null
}

export type LedgerTransaction = {
  id: string
  txnCode: string
  txnDate: string
  txnType: TxnType
  direction: TxnDirection
  /** Always > 0; the sign is `direction`. */
  amount: Centavos
  accountId: string
  referenceNo: string | null
  description: string
  category: TxnCategory
  recordedBy: string
  recordedAt: string
  approvalStatus: ApprovalStatus
  approvedBy: string | null
  approvedAt: string | null
  rejectedBy: string | null
  rejectedAt: string | null
  rejectionReason: string | null
  reversesTransactionId: string | null
  memberId: string | null
}

/** Balances are exact `bigint` centavos: aggregates may exceed 2^53 (see `toSafeCentavos`). */
export type AccountBalance = {
  accountId: string
  name: string
  type: AccountType
  isActive: boolean
  balance: bigint
  approvedIn: bigint
  approvedOut: bigint
  approvedCount: number
  pendingCount: number
  rejectedCount: number
}

export function toLedgerTransaction(row: LedgerTransactionRow): LedgerTransaction {
  const amount = parseCentavos(row.amount_centavos)
  if (amount <= 0 || amount > MAX_TRANSACTION_CENTAVOS) {
    throw new RangeError(`Ledger amount out of range: ${amount}`)
  }
  return {
    id: row.id,
    txnCode: row.txn_code,
    txnDate: row.txn_date,
    txnType: row.txn_type,
    direction: row.direction,
    amount,
    accountId: row.account_id,
    referenceNo: row.reference_no,
    description: row.description,
    category: row.category,
    recordedBy: row.recorded_by,
    recordedAt: row.recorded_at,
    approvalStatus: row.approval_status,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    rejectedBy: row.rejected_by,
    rejectedAt: row.rejected_at,
    rejectionReason: row.rejection_reason,
    reversesTransactionId: row.reverses_transaction_id,
    memberId: row.member_id,
  }
}

const orZero = (value: BigintValue | null): bigint =>
  value === null ? 0n : parseExactCentavos(value)

export function toAccountBalance(row: AccountBalanceRow): AccountBalance {
  return {
    accountId: row.account_id,
    name: row.name,
    type: row.type,
    isActive: row.is_active,
    balance: orZero(row.balance_centavos),
    approvedIn: orZero(row.approved_in_centavos),
    approvedOut: orZero(row.approved_out_centavos),
    approvedCount: row.approved_count ?? 0,
    pendingCount: row.pending_count ?? 0,
    rejectedCount: row.rejected_count ?? 0,
  }
}

/** The amount with its sign applied: money in is positive, money out is negative. */
export function signedAmount(txn: Pick<LedgerTransaction, 'amount' | 'direction'>): Centavos {
  return txn.direction === 'in' ? txn.amount : negate(txn.amount)
}

/** Only approved rows move a balance (AGENTS.md money rule 2). */
export function affectsBalance(txn: Pick<LedgerTransaction, 'approvalStatus'>): boolean {
  return txn.approvalStatus === 'approved'
}

/**
 * Client-side mirror of the `account_balances` view for one account's rows: Σ approved in −
 * Σ approved out. Pending and rejected rows contribute zero. Official figures come from the view.
 */
export function balanceOf(
  txns: readonly Pick<LedgerTransaction, 'amount' | 'direction' | 'approvalStatus'>[],
): Centavos {
  return sum(txns.filter(affectsBalance).map(signedAmount))
}
