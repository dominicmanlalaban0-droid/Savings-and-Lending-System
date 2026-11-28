import { describe, expect, it } from 'vitest'
import {
  canDecide,
  canReverse,
  CATEGORIES_BY_TYPE,
  directionOf,
  EMPTY_FILTERS,
  filterTransactions,
  formatBalance,
  GENERAL_TYPES,
  isCategoryAllowed,
  newTransactionSchema,
  signedAmount,
  toGeneralTransaction,
  toRecordArgs,
  type GeneralTransactionRow,
  type NewTransactionValues,
} from './general'

const ROW: GeneralTransactionRow = {
  id: 't-1',
  txn_code: 'TX-000010',
  txn_date: '2026-04-05',
  txn_type: 'receipt',
  base_type: 'receipt',
  direction: 'in',
  amount_centavos: '500050',
  account_id: 'a-1',
  account_name: 'Cash on Hand',
  category: 'fee',
  reference_no: 'OR-1',
  description: 'Membership fee',
  approval_status: 'approved',
  recorded_by: 'u-1',
  recorded_by_name: 'Fake Treasurer',
  recorded_at: '2026-04-05T01:00:00Z',
  approved_by: 'u-1',
  approved_by_name: 'Fake Treasurer',
  approved_at: '2026-04-05T01:00:00Z',
  rejected_at: null,
  rejection_reason: null,
  reverses_transaction_id: null,
  reverses_txn_code: null,
  reversed_by_transaction_id: null,
  reversed_by_txn_code: null,
}

const valid: NewTransactionValues = {
  txn_type: 'receipt',
  category: 'fee',
  amount: '1,234.56',
  txn_date: '2026-04-05',
  account_id: 'a-1',
  reference_no: '  OR-9 ',
  description: ' Fee ',
  approve: true,
}

describe('D6 category ↔ type rules (mirror of the DB trigger)', () => {
  it('receipts take income categories but never loan_interest', () => {
    expect(CATEGORIES_BY_TYPE.receipt).toEqual(['fee', 'penalty', 'other_income'])
    expect(isCategoryAllowed('receipt', 'loan_interest')).toBe(false)
    expect(isCategoryAllowed('receipt', 'none')).toBe(false)
    expect(isCategoryAllowed('receipt', 'operating')).toBe(false)
  })
  it('disbursements take expense categories; deposits/withdrawals only none', () => {
    expect(CATEGORIES_BY_TYPE.disbursement).toEqual(['operating', 'bank_charge', 'other_expense'])
    expect(isCategoryAllowed('disbursement', 'fee')).toBe(false)
    expect(CATEGORIES_BY_TYPE.deposit).toEqual(['none'])
    expect(CATEGORIES_BY_TYPE.withdrawal).toEqual(['none'])
  })
  it('direction is derived from the type', () => {
    expect(GENERAL_TYPES.map(directionOf)).toEqual(['in', 'out', 'in', 'out'])
  })
})

describe('newTransactionSchema / toRecordArgs', () => {
  it('converts pesos exactly to integer centavos and trims text', () => {
    const parsed = newTransactionSchema.parse(valid)
    expect(toRecordArgs(parsed)).toEqual({
      p_txn_type: 'receipt',
      p_category: 'fee',
      p_amount_centavos: 123456,
      p_account_id: 'a-1',
      p_txn_date: '2026-04-05',
      p_description: 'Fee',
      p_reference_no: 'OR-9',
      p_approve: true,
    })
  })
  it('omits an empty reference number', () => {
    const args = toRecordArgs(newTransactionSchema.parse({ ...valid, reference_no: ' ' }))
    expect(args).not.toHaveProperty('p_reference_no')
  })
  it('keeps sub-peso precision without float error (0.10 + 0.20 style inputs)', () => {
    expect(
      toRecordArgs(newTransactionSchema.parse({ ...valid, amount: '0.30' })).p_amount_centavos,
    ).toBe(30)
    expect(
      toRecordArgs(newTransactionSchema.parse({ ...valid, amount: '1000000000.01' }))
        .p_amount_centavos,
    ).toBe(100000000001)
  })
  it.each([
    ['', 'Enter the amount.'],
    ['abc', 'Enter an amount in pesos, e.g. 1,500.00.'],
    ['1.234', 'Enter an amount in pesos, e.g. 1,500.00.'],
    ['0', 'The amount must be greater than zero.'],
    ['-5', 'The amount must be greater than zero.'],
    ['1000000000000.01', 'The amount is too large.'],
  ])('rejects amount %j', (amount, message) => {
    const r = newTransactionSchema.safeParse({ ...valid, amount })
    expect(r.success).toBe(false)
    expect(r.error?.issues.map((i) => i.message)).toContain(message)
  })
  it('rejects a category not allowed for the type', () => {
    for (const [txn_type, category] of [
      ['receipt', 'loan_interest'],
      ['receipt', 'none'],
      ['disbursement', 'fee'],
      ['deposit', 'other_income'],
      ['withdrawal', 'operating'],
    ] as const) {
      const r = newTransactionSchema.safeParse({ ...valid, txn_type, category })
      expect(r.success).toBe(false)
      expect(r.error?.issues[0]?.path).toEqual(['category'])
    }
  })
  it('requires a description, account and date', () => {
    const r = newTransactionSchema.safeParse({
      ...valid,
      description: '  ',
      account_id: '',
      txn_date: '',
    })
    expect(r.success).toBe(false)
    expect(r.error?.issues.map((i) => i.path[0]).sort()).toEqual([
      'account_id',
      'description',
      'txn_date',
    ])
  })
})

describe('row mapping and actions', () => {
  it('maps a view row with an exact amount', () => {
    const t = toGeneralTransaction(ROW)
    expect(t.amount).toBe(500050)
    expect(t.txnType).toBe('receipt')
    expect(signedAmount(t)).toBe(500050)
    expect(signedAmount({ ...t, direction: 'out' })).toBe(-500050)
  })
  it('refuses unsafe or non-positive amounts and non-general types', () => {
    expect(() => toGeneralTransaction({ ...ROW, amount_centavos: '9007199254740993' })).toThrow()
    expect(() => toGeneralTransaction({ ...ROW, amount_centavos: '0' })).toThrow()
    expect(() =>
      toGeneralTransaction({ ...ROW, txn_type: 'transfer', base_type: 'transfer' }),
    ).toThrow()
  })
  it('only pending non-reversals can be approved/rejected; only approved, unreversed rows reversed', () => {
    const t = toGeneralTransaction(ROW)
    expect(canDecide(t)).toBe(false)
    expect(canDecide({ ...t, status: 'pending' })).toBe(true)
    expect(canReverse(t)).toBe(true)
    expect(canReverse({ ...t, reversedById: 'r-1' })).toBe(false)
    expect(canReverse({ ...t, status: 'pending' })).toBe(false)
    expect(canReverse({ ...t, status: 'rejected' })).toBe(false)
    expect(canReverse({ ...t, txnType: 'reversal' })).toBe(false)
  })
})

describe('filterTransactions', () => {
  const rows = [
    toGeneralTransaction(ROW),
    toGeneralTransaction({
      ...ROW,
      id: 't-2',
      txn_type: 'disbursement',
      base_type: 'disbursement',
      direction: 'out',
      category: 'operating',
      approval_status: 'pending',
      txn_date: '2026-04-20',
    }),
    toGeneralTransaction({
      ...ROW,
      id: 't-3',
      txn_type: 'reversal',
      direction: 'out',
      txn_date: '2026-05-01',
      reverses_transaction_id: 't-1',
    }),
  ]
  const ids = (f: Partial<typeof EMPTY_FILTERS>) =>
    filterTransactions(rows, { ...EMPTY_FILTERS, ...f }).map((t) => t.id)

  it('filters by type, status, category and inclusive date range', () => {
    expect(ids({})).toEqual(['t-1', 't-2', 't-3'])
    expect(ids({ type: 'disbursement' })).toEqual(['t-2'])
    expect(ids({ type: 'reversal' })).toEqual(['t-3'])
    expect(ids({ status: 'pending' })).toEqual(['t-2'])
    expect(ids({ category: 'fee' })).toEqual(['t-1', 't-3'])
    expect(ids({ from: '2026-04-20', to: '2026-04-30' })).toEqual(['t-2'])
    expect(ids({ to: '2026-04-05' })).toEqual(['t-1'])
  })
})

describe('formatBalance', () => {
  it('formats exactly, including beyond 2^53', () => {
    expect(formatBalance(123456n)).toBe('₱1,234.56')
    expect(formatBalance(-5n)).toBe('-₱0.05')
    expect(formatBalance(9007199254740993n)).toBe('₱90,071,992,547,409.93')
  })
})
