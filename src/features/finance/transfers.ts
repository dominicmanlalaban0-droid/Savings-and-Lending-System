/**
 * Fund transfers (S28, spec M6, D1, D6, D12): money moved between the organisation's fund
 * locations (Cash ↔ Bank ↔ E-Wallet). A transfer is never income or expense.
 *
 * The database is the source of truth: `record_fund_transfer()` writes the OUT leg, the IN leg
 * and the `fund_transfers` row in one transaction; approve / reject / reverse act on both legs
 * together; D12 refuses an approved transfer (or the destination outflow of a reversal) beyond
 * the fund balance. This module only maps rows and validates form input.
 *
 * Money is integer centavos: amounts are typed as pesos strings → `fromPesos` (exact, no float);
 * money columns are selected as `::text` and parsed with BigInt.
 */
import { z } from 'zod'
import type { Database } from '@/lib/database.types'
import { FUTURE_TRANSACTION_MESSAGE, isFutureManila } from '@/lib/dates'
import { fromPesos, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { DESCRIPTION_MAX, parsePesos, REFERENCE_MAX } from './general'
import {
  MAX_TRANSACTION_CENTAVOS,
  parseCentavos,
  type ApprovalStatus,
  type BigintValue,
} from './ledger'

/** Select list for the `fund_transfer_details` view with the amount cast to exact text. */
export const FUND_TRANSFER_COLUMNS =
  'id, transfer_code, transfer_date, from_account_id, from_account_name, to_account_id, ' +
  'to_account_name, amount_centavos::text, reference_no, description, status, recorded_by, ' +
  'recorded_by_name, created_at, approved_by, approved_by_name, approved_at, rejected_at, ' +
  'rejection_reason, reverses_transfer_id, reverses_transfer_code, reversed_by_transfer_id, ' +
  'reversed_by_transfer_code, out_transaction_id, out_txn_code, in_transaction_id, in_txn_code'

type ViewRow = Database['public']['Views']['fund_transfer_details']['Row']

/** A `fund_transfer_details` row as selected by `FUND_TRANSFER_COLUMNS`. */
export type FundTransferRow = Omit<ViewRow, 'amount_centavos'> & {
  amount_centavos: BigintValue | null
}

export type FundTransfer = {
  id: string
  code: string
  date: string
  fromAccountId: string
  fromAccountName: string
  toAccountId: string
  toAccountName: string
  /** Always > 0. */
  amount: Centavos
  referenceNo: string | null
  description: string | null
  status: ApprovalStatus
  recordedBy: string
  recordedByName: string | null
  approvedBy: string | null
  approvedByName: string | null
  rejectionReason: string | null
  reversesId: string | null
  reversesCode: string | null
  reversedById: string | null
  reversedByCode: string | null
  outTxnCode: string | null
  inTxnCode: string | null
}

function required<T>(value: T | null, field: string): T {
  if (value === null) throw new Error(`fund_transfer_details.${field} is unexpectedly null`)
  return value
}

export function toFundTransfer(row: FundTransferRow): FundTransfer {
  const amount = parseCentavos(required(row.amount_centavos, 'amount_centavos'))
  if (amount <= 0 || amount > MAX_TRANSACTION_CENTAVOS) {
    throw new RangeError(`Transfer amount out of range: ${amount}`)
  }
  return {
    id: required(row.id, 'id'),
    code: required(row.transfer_code, 'transfer_code'),
    date: required(row.transfer_date, 'transfer_date'),
    fromAccountId: required(row.from_account_id, 'from_account_id'),
    fromAccountName: required(row.from_account_name, 'from_account_name'),
    toAccountId: required(row.to_account_id, 'to_account_id'),
    toAccountName: required(row.to_account_name, 'to_account_name'),
    amount,
    referenceNo: row.reference_no,
    description: row.description,
    status: required(row.status, 'status'),
    recordedBy: required(row.recorded_by, 'recorded_by'),
    recordedByName: row.recorded_by_name,
    approvedBy: row.approved_by,
    approvedByName: row.approved_by_name,
    rejectionReason: row.rejection_reason,
    reversesId: row.reverses_transfer_id,
    reversesCode: row.reverses_transfer_code,
    reversedById: row.reversed_by_transfer_id,
    reversedByCode: row.reversed_by_transfer_code,
    outTxnCode: row.out_txn_code,
    inTxnCode: row.in_txn_code,
  }
}

/** Only a pending transfer can be approved or rejected (never a reversal: those are approved). */
export const canDecideTransfer = (t: Pick<FundTransfer, 'status'>): boolean =>
  t.status === 'pending'

/** Only an approved, not-yet-reversed, non-reversal transfer can be reversed. */
export const canReverseTransfer = (
  t: Pick<FundTransfer, 'status' | 'reversesId' | 'reversedById'>,
): boolean => t.status === 'approved' && t.reversesId === null && t.reversedById === null

/* ---------------------------------------------------------------------------------------------- */
/* Form                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export const transferSchema = z
  .object({
    from_account_id: z.string().min(1, 'Choose the source fund location.'),
    to_account_id: z.string().min(1, 'Choose the destination fund location.'),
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
    transfer_date: z
      .string()
      .regex(ISO_DATE, 'Enter the transfer date.')
      .refine((v) => !isFutureManila(v), FUTURE_TRANSACTION_MESSAGE),
    reference_no: z.string().trim().max(REFERENCE_MAX, `Use at most ${REFERENCE_MAX} characters.`),
    description: z
      .string()
      .trim()
      .max(DESCRIPTION_MAX, `Use at most ${DESCRIPTION_MAX} characters.`),
    approve: z.boolean(),
  })
  .refine((v) => v.from_account_id === '' || v.from_account_id !== v.to_account_id, {
    message: 'The destination must differ from the source.',
    path: ['to_account_id'],
  })

export type TransferValues = z.infer<typeof transferSchema>

export type RecordTransferArgs = Database['public']['Functions']['record_fund_transfer']['Args']

/** Parsed form values → RPC arguments. The amount is sent as integer centavos. */
export function toTransferArgs(values: TransferValues): RecordTransferArgs {
  const args: RecordTransferArgs = {
    p_from: values.from_account_id,
    p_to: values.to_account_id,
    p_amount_centavos: fromPesos(values.amount),
    p_date: values.transfer_date,
    p_approve: values.approve,
  }
  const reference = values.reference_no.trim()
  if (reference) args.p_reference_no = reference
  const description = values.description.trim()
  if (description) args.p_description = description
  return args
}

/* ---------------------------------------------------------------------------------------------- */
/* API                                                                                            */
/* ---------------------------------------------------------------------------------------------- */

export const fundTransfersQueryKey = ['finance', 'fund-transfers'] as const

export async function fetchFundTransfers(client: TypedSupabaseClient): Promise<FundTransfer[]> {
  const { data, error } = await client
    .from('fund_transfer_details')
    .select(FUND_TRANSFER_COLUMNS)
    .order('transfer_code', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as FundTransferRow[]).map(toFundTransfer)
}

export async function recordFundTransfer(
  client: TypedSupabaseClient,
  args: RecordTransferArgs,
): Promise<void> {
  const { error } = await client.rpc('record_fund_transfer', args)
  if (error) throw new Error(error.message)
}

export async function approveFundTransfer(client: TypedSupabaseClient, id: string): Promise<void> {
  const { error } = await client.rpc('approve_fund_transfer', { p_transfer_id: id })
  if (error) throw new Error(error.message)
}

export async function rejectFundTransfer(
  client: TypedSupabaseClient,
  id: string,
  reason: string,
): Promise<void> {
  const { error } = await client.rpc('reject_fund_transfer', {
    p_transfer_id: id,
    p_reason: reason.trim(),
  })
  if (error) throw new Error(error.message)
}

export async function reverseFundTransfer(
  client: TypedSupabaseClient,
  id: string,
  reason: string,
): Promise<void> {
  const { error } = await client.rpc('reverse_fund_transfer', {
    p_transfer_id: id,
    p_reason: reason.trim(),
  })
  if (error) throw new Error(error.message)
}
