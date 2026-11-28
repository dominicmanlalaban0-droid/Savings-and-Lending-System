import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  approveFundTransfer,
  canDecideTransfer,
  canReverseTransfer,
  fetchFundTransfers,
  FUND_TRANSFER_COLUMNS,
  rejectFundTransfer,
  reverseFundTransfer,
  toFundTransfer,
  toTransferArgs,
  transferSchema,
  type FundTransferRow,
  type TransferValues,
} from './transfers'

const transferRow: FundTransferRow = {
  id: 'f-1',
  transfer_code: 'TF-000001',
  transfer_date: '2026-04-10',
  from_account_id: 'a-1',
  from_account_name: 'Cash on Hand',
  to_account_id: 'a-2',
  to_account_name: 'Bank Demo',
  amount_centavos: '2500075',
  reference_no: 'DS-1',
  description: 'Bank deposit of cash',
  status: 'approved',
  recorded_by: 'u-1',
  recorded_by_name: 'Fake Treasurer',
  created_at: '2026-04-10T01:00:00Z',
  approved_by: 'u-1',
  approved_by_name: 'Fake Treasurer',
  approved_at: '2026-04-10T01:00:00Z',
  rejected_at: null,
  rejection_reason: null,
  reverses_transfer_id: null,
  reverses_transfer_code: null,
  reversed_by_transfer_id: null,
  reversed_by_transfer_code: null,
  out_transaction_id: 't-1',
  out_txn_code: 'TX-000201',
  in_transaction_id: 't-2',
  in_txn_code: 'TX-000202',
}

const values: TransferValues = {
  from_account_id: 'a-1',
  to_account_id: 'a-2',
  amount: '25,000.75',
  transfer_date: '2026-04-10',
  reference_no: '  DS-1 ',
  description: ' Bank deposit ',
  approve: true,
}

describe('toFundTransfer', () => {
  it('maps a row with the exact amount from text', () => {
    const t = toFundTransfer(transferRow)
    expect(t.amount).toBe(2500075)
    expect(t.code).toBe('TF-000001')
    expect(t.fromAccountName).toBe('Cash on Hand')
    expect(t.toAccountName).toBe('Bank Demo')
    expect(t.outTxnCode).toBe('TX-000201')
    expect(t.inTxnCode).toBe('TX-000202')
  })

  it('refuses amounts outside (0, 1e14] and non-integer text', () => {
    expect(() => toFundTransfer({ ...transferRow, amount_centavos: '0' })).toThrow(RangeError)
    expect(() => toFundTransfer({ ...transferRow, amount_centavos: '100000000000001' })).toThrow(
      RangeError,
    )
    expect(() => toFundTransfer({ ...transferRow, amount_centavos: '12.5' })).toThrow(RangeError)
  })

  it('refuses a row missing a required field', () => {
    expect(() =>
      toFundTransfer({ ...transferRow, from_account_name: null as unknown as string }),
    ).toThrow(/from_account_name/)
  })
})

describe('actions', () => {
  const t = toFundTransfer(transferRow)
  it('approve/reject only while pending', () => {
    expect(canDecideTransfer({ status: 'pending' })).toBe(true)
    expect(canDecideTransfer({ status: 'approved' })).toBe(false)
    expect(canDecideTransfer({ status: 'rejected' })).toBe(false)
  })
  it('reverse only an approved, unreversed, non-reversal transfer', () => {
    expect(canReverseTransfer(t)).toBe(true)
    expect(canReverseTransfer({ ...t, status: 'pending' })).toBe(false)
    expect(canReverseTransfer({ ...t, reversedById: 'f-9' })).toBe(false)
    expect(canReverseTransfer({ ...t, reversesId: 'f-0' })).toBe(false)
  })
})

describe('transferSchema / toTransferArgs', () => {
  it('converts pesos to integer centavos exactly and trims text', () => {
    const parsed = transferSchema.parse(values)
    expect(toTransferArgs(parsed)).toEqual({
      p_from: 'a-1',
      p_to: 'a-2',
      p_amount_centavos: 2500075,
      p_date: '2026-04-10',
      p_reference_no: 'DS-1',
      p_description: 'Bank deposit',
      p_approve: true,
    })
  })

  it('omits blank reference and description; keeps approve=false', () => {
    const parsed = transferSchema.parse({
      ...values,
      reference_no: '  ',
      description: '',
      approve: false,
    })
    const args = toTransferArgs(parsed)
    expect(args).not.toHaveProperty('p_reference_no')
    expect(args).not.toHaveProperty('p_description')
    expect(args.p_approve).toBe(false)
  })

  it('rejects the same source and destination', () => {
    const r = transferSchema.safeParse({ ...values, to_account_id: 'a-1' })
    expect(r.success).toBe(false)
    expect(r.error?.issues[0]?.path).toEqual(['to_account_id'])
  })

  it.each([
    ['', 'Enter the amount.'],
    ['0', 'The amount must be greater than zero.'],
    ['1.005', 'Enter an amount in pesos, e.g. 1,500.00.'],
    ['abc', 'Enter an amount in pesos, e.g. 1,500.00.'],
    ['1000000000001', 'The amount is too large.'],
  ])('rejects amount %j', (amount, message) => {
    const r = transferSchema.safeParse({ ...values, amount })
    expect(r.success).toBe(false)
    expect(r.error?.issues.map((i) => i.message)).toContain(message)
  })

  it('requires both fund locations and a date', () => {
    const r = transferSchema.safeParse({
      ...values,
      from_account_id: '',
      to_account_id: '',
      transfer_date: '',
    })
    expect(r.success).toBe(false)
    expect(r.error?.issues.map((i) => i.path[0]).sort()).toEqual([
      'from_account_id',
      'to_account_id',
      'transfer_date',
    ])
  })
})

describe('API', () => {
  it('selects the money column as text from fund_transfer_details', async () => {
    const order = vi.fn(async () => ({ data: [transferRow], error: null }))
    const select = vi.fn(() => ({ order }))
    const from = vi.fn(() => ({ select }))
    const client = { from } as unknown as TypedSupabaseClient
    const rows = await fetchFundTransfers(client)
    expect(from).toHaveBeenCalledWith('fund_transfer_details')
    expect(select).toHaveBeenCalledWith(FUND_TRANSFER_COLUMNS)
    expect(FUND_TRANSFER_COLUMNS).toContain('amount_centavos::text')
    expect(rows[0]?.amount).toBe(2500075)
  })

  it('calls the pair RPCs with trimmed reasons and surfaces DB errors', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: null }))
    const client = { rpc } as unknown as TypedSupabaseClient
    await approveFundTransfer(client, 'f-1')
    await rejectFundTransfer(client, 'f-1', '  dup ')
    await reverseFundTransfer(client, 'f-1', ' wrong ')
    expect(rpc).toHaveBeenNthCalledWith(1, 'approve_fund_transfer', { p_transfer_id: 'f-1' })
    expect(rpc).toHaveBeenNthCalledWith(2, 'reject_fund_transfer', {
      p_transfer_id: 'f-1',
      p_reason: 'dup',
    })
    expect(rpc).toHaveBeenNthCalledWith(3, 'reverse_fund_transfer', {
      p_transfer_id: 'f-1',
      p_reason: 'wrong',
    })
    const failing = {
      rpc: async () => ({ data: null, error: { message: 'insufficient funds' } }),
    } as unknown as TypedSupabaseClient
    await expect(approveFundTransfer(failing, 'f-1')).rejects.toThrow('insufficient funds')
  })
})
