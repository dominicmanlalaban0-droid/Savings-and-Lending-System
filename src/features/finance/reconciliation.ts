/**
 * Account reconciliation (S29, spec M6 "Account reconciliation", §11 "Financial balances
 * reconcile with actual funds").
 *
 * The treasurer records the counted cash / statement balance of a fund location on a date;
 * `record_reconciliation()` snapshots the ledger balance as of that date (approved rows only),
 * computes the variance and links a re-count to the earlier record. History is immutable and a
 * reconciliation never posts a ledger entry: a variance is corrected separately (receipt,
 * disbursement, deposit, withdrawal), then re-counted.
 *
 * Money is integer centavos: the counted amount is typed as pesos → `fromPesos` (exact, no
 * float); money columns are selected as `::text` and parsed exactly to `bigint` (snapshots and
 * variances are unbounded `numeric`).
 */
import { z } from 'zod'
import type { Database } from '@/lib/database.types'
import { fromPesos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { formatBalance, parsePesos } from './general'
import { parseExactCentavos, type AccountType, type BigintValue } from './ledger'

export type ReconciliationStatus = 'reconciled' | 'variance'

/** DB check: notes at most 1000 characters. */
export const RECON_NOTES_MAX = 1000

const toStatus = (value: string | null): ReconciliationStatus => {
  if (value === 'reconciled' || value === 'variance') return value
  throw new Error(`Unexpected reconciliation status: ${String(value)}`)
}

const exact = (value: BigintValue | null, field: string): bigint => {
  if (value === null) throw new Error(`${field} is unexpectedly null`)
  return parseExactCentavos(value)
}

/* ---------------------------------------------------------------------------------------------- */
/* latest_reconciliations (one row per fund location)                                             */
/* ---------------------------------------------------------------------------------------------- */

/** Select list for `latest_reconciliations` with every money column cast to exact text. */
export const LATEST_RECONCILIATION_COLUMNS =
  'account_id, account_name, account_type, is_active, current_balance_centavos::text, ' +
  'reconciliation_id, recon_code, as_of_date, counted_balance_centavos::text, ' +
  'ledger_balance_centavos::text, variance_centavos::text, status, notes, recorded_by, ' +
  'recorded_by_name, recorded_at, ledger_balance_now_centavos::text, changed_since_reconciliation'

type LatestViewRow = Database['public']['Views']['latest_reconciliations']['Row']
type MoneyKeys =
  | 'current_balance_centavos'
  | 'counted_balance_centavos'
  | 'ledger_balance_centavos'
  | 'variance_centavos'
  | 'ledger_balance_now_centavos'

/** A `latest_reconciliations` row as selected by `LATEST_RECONCILIATION_COLUMNS`. */
export type LatestReconciliationRow = Omit<LatestViewRow, MoneyKeys | 'supersedes_id'> & {
  [K in MoneyKeys]: BigintValue | null
}

export type LastReconciliation = {
  id: string
  code: string
  asOfDate: string
  counted: bigint
  ledger: bigint
  /** counted − ledger: positive = over, negative = short. */
  variance: bigint
  status: ReconciliationStatus
  notes: string | null
  recordedBy: string | null
  recordedByName: string | null
  recordedAt: string | null
  /** Ledger balance as of the same date, recomputed now. */
  ledgerNow: bigint
  /** True when entries dated on/before the count date changed after it was recorded. */
  changedSince: boolean
}

export type AccountReconciliationSummary = {
  accountId: string
  accountName: string
  accountType: AccountType
  isActive: boolean
  /** Current approved ledger balance (all dates). */
  currentBalance: bigint
  last: LastReconciliation | null
}

export function toAccountReconciliationSummary(
  row: LatestReconciliationRow,
): AccountReconciliationSummary {
  if (row.account_id === null || row.account_name === null || row.account_type === null) {
    throw new Error('latest_reconciliations: account columns are unexpectedly null')
  }
  const last: LastReconciliation | null =
    row.reconciliation_id === null
      ? null
      : {
          id: row.reconciliation_id,
          code: row.recon_code ?? '',
          asOfDate: row.as_of_date ?? '',
          counted: exact(row.counted_balance_centavos, 'counted_balance_centavos'),
          ledger: exact(row.ledger_balance_centavos, 'ledger_balance_centavos'),
          variance: exact(row.variance_centavos, 'variance_centavos'),
          status: toStatus(row.status),
          notes: row.notes,
          recordedBy: row.recorded_by,
          recordedByName: row.recorded_by_name,
          recordedAt: row.recorded_at,
          ledgerNow: exact(row.ledger_balance_now_centavos, 'ledger_balance_now_centavos'),
          changedSince: row.changed_since_reconciliation === true,
        }
  return {
    accountId: row.account_id,
    accountName: row.account_name,
    accountType: row.account_type,
    isActive: row.is_active ?? false,
    currentBalance: exact(row.current_balance_centavos ?? '0', 'current_balance_centavos'),
    last,
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* History (account_reconciliations)                                                              */
/* ---------------------------------------------------------------------------------------------- */

/** Select list for the history with money cast to exact text and the fund location name. */
export const RECONCILIATION_HISTORY_COLUMNS =
  'id, recon_code, account_id, as_of_date, counted_balance_centavos::text, ' +
  'ledger_balance_centavos::text, variance_centavos::text, status, notes, recorded_by, ' +
  'recorded_at, supersedes_id, financial_accounts(name)'

export type ReconciliationHistoryRow = {
  id: string
  recon_code: string
  account_id: string
  as_of_date: string
  counted_balance_centavos: BigintValue
  ledger_balance_centavos: BigintValue
  variance_centavos: BigintValue
  status: string
  notes: string | null
  recorded_by: string
  recorded_at: string
  supersedes_id: string | null
  financial_accounts: { name: string } | null
}

export type ReconciliationRecord = {
  id: string
  code: string
  accountId: string
  accountName: string
  asOfDate: string
  counted: bigint
  ledger: bigint
  variance: bigint
  status: ReconciliationStatus
  notes: string | null
  recordedBy: string
  recordedAt: string
  supersedesId: string | null
  supersedesCode: string | null
  /** Code of the later re-count that replaced this one, if any. */
  supersededByCode: string | null
}

/** Maps history rows and resolves the supersede links in both directions. */
export function toReconciliationHistory(
  rows: readonly ReconciliationHistoryRow[],
): ReconciliationRecord[] {
  const codeById = new Map(rows.map((r) => [r.id, r.recon_code]))
  const supersededBy = new Map<string, string>()
  for (const r of rows) if (r.supersedes_id) supersededBy.set(r.supersedes_id, r.recon_code)
  return rows.map((r) => ({
    id: r.id,
    code: r.recon_code,
    accountId: r.account_id,
    accountName: r.financial_accounts?.name ?? '',
    asOfDate: r.as_of_date,
    counted: parseExactCentavos(r.counted_balance_centavos),
    ledger: parseExactCentavos(r.ledger_balance_centavos),
    variance: parseExactCentavos(r.variance_centavos),
    status: toStatus(r.status),
    notes: r.notes,
    recordedBy: r.recorded_by,
    recordedAt: r.recorded_at,
    supersedesId: r.supersedes_id,
    supersedesCode: r.supersedes_id ? (codeById.get(r.supersedes_id) ?? null) : null,
    supersededByCode: supersededBy.get(r.id) ?? null,
  }))
}

/* ---------------------------------------------------------------------------------------------- */
/* Form                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Notes are required when the counted amount differs from the ledger balance shown for the
 * chosen date; the database enforces the same rule against its own snapshot.
 */
export const reconcileSchema = z.object({
  account_id: z.string().min(1, 'Choose the fund location.'),
  as_of_date: z.string().regex(ISO_DATE, 'Enter the count date.'),
  counted: z
    .string()
    .trim()
    .min(1, 'Enter the counted amount.')
    .refine((v) => parsePesos(v) !== null, 'Enter an amount in pesos, e.g. 1,500.00.')
    .refine((v) => {
      const c = parsePesos(v)
      return c === null || c >= 0
    }, 'The counted amount cannot be negative.'),
  notes: z.string().trim().max(RECON_NOTES_MAX, `Use at most ${RECON_NOTES_MAX} characters.`),
})

export type ReconcileValues = z.infer<typeof reconcileSchema>

export type RecordReconciliationArgs =
  Database['public']['Functions']['record_reconciliation']['Args']

/** Parsed form values → RPC arguments. The counted amount is sent as integer centavos. */
export function toReconcileArgs(values: ReconcileValues): RecordReconciliationArgs {
  const args: RecordReconciliationArgs = {
    p_account_id: values.account_id,
    p_as_of: values.as_of_date,
    p_counted_centavos: fromPesos(values.counted),
  }
  const notes = values.notes.trim()
  if (notes) args.p_notes = notes
  return args
}

/** Signed variance: "+₱5.00" over, "-₱10.00" short, "₱0.00" exact. */
export function formatVariance(variance: bigint): string {
  return variance > 0n ? `+${formatBalance(variance)}` : formatBalance(variance)
}

/** Variance preview (counted − ledger) for the form, exact in BigInt. */
export function previewVariance(counted: string, ledger: bigint): bigint | null {
  const c = parsePesos(counted)
  return c === null ? null : BigInt(c) - ledger
}

/* ---------------------------------------------------------------------------------------------- */
/* API                                                                                            */
/* ---------------------------------------------------------------------------------------------- */

export const reconciliationsQueryKey = ['finance', 'reconciliations'] as const
export const latestReconciliationsQueryKey = ['finance', 'reconciliations', 'latest'] as const
export const reconciliationHistoryQueryKey = ['finance', 'reconciliations', 'history'] as const
export const balanceAsOfQueryKey = (accountId: string, asOf: string) =>
  ['finance', 'reconciliations', 'balance-as-of', accountId, asOf] as const

export async function fetchLatestReconciliations(
  client: TypedSupabaseClient,
): Promise<AccountReconciliationSummary[]> {
  const { data, error } = await client
    .from('latest_reconciliations')
    .select(LATEST_RECONCILIATION_COLUMNS)
    .order('account_name')
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as LatestReconciliationRow[]).map(toAccountReconciliationSummary)
}

export async function fetchReconciliationHistory(
  client: TypedSupabaseClient,
): Promise<ReconciliationRecord[]> {
  const { data, error } = await client
    .from('account_reconciliations')
    .select(RECONCILIATION_HISTORY_COLUMNS)
    .order('recon_code', { ascending: false })
  if (error) throw new Error(error.message)
  return toReconciliationHistory((data ?? []) as unknown as ReconciliationHistoryRow[])
}

/**
 * Ledger balance of a fund location as of a date (`account_balance_as_of`). PostgREST returns a
 * scalar `numeric` as a JSON number, so anything outside the safe-integer range is refused by
 * `parseExactCentavos` instead of being rounded; the official snapshot is taken by the DB.
 */
export async function fetchBalanceAsOf(
  client: TypedSupabaseClient,
  accountId: string,
  asOf: string,
): Promise<bigint> {
  const { data, error } = await client.rpc('account_balance_as_of', {
    p_account_id: accountId,
    p_as_of: asOf,
  })
  if (error) throw new Error(error.message)
  return parseExactCentavos(data as BigintValue)
}

export async function recordReconciliation(
  client: TypedSupabaseClient,
  args: RecordReconciliationArgs,
): Promise<void> {
  const { error } = await client.rpc('record_reconciliation', args)
  if (error) throw new Error(error.message)
}
