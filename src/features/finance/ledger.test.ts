import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { centavos } from '@/lib/money'
import {
  ACCOUNT_BALANCE_COLUMNS,
  LEDGER_TRANSACTION_COLUMNS,
  affectsBalance,
  MAX_TRANSACTION_CENTAVOS,
  balanceOf,
  parseCentavos,
  parseExactCentavos,
  signedAmount,
  toAccountBalance,
  toLedgerTransaction,
  toSafeCentavos,
  type LedgerTransactionRow,
} from './ledger'

const baseRow: LedgerTransactionRow = {
  id: '11111111-1111-4111-8111-111111111111',
  txn_code: 'TX-000001',
  txn_date: '2026-03-05',
  txn_type: 'receipt',
  direction: 'in',
  amount_centavos: '100000',
  account_id: '22222222-2222-4222-8222-222222222222',
  reference_no: 'OR-1',
  description: 'Fake receipt',
  category: 'none',
  recorded_by: '33333333-3333-4333-8333-333333333333',
  recorded_at: '2026-03-05T01:00:00Z',
  approval_status: 'approved',
  approved_by: '33333333-3333-4333-8333-333333333333',
  approved_at: '2026-03-05T01:00:00Z',
  rejected_by: null,
  rejected_at: null,
  rejection_reason: null,
  reverses_transaction_id: null,
  member_id: null,
}

describe('parseCentavos', () => {
  it('parses exact integer text', () => {
    expect(parseCentavos('0')).toBe(0)
    expect(parseCentavos('150000')).toBe(150000)
    expect(parseCentavos('-25050')).toBe(-25050)
    expect(parseCentavos(' 42 ')).toBe(42)
    expect(parseCentavos('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER)
    expect(parseCentavos('-9007199254740991')).toBe(Number.MIN_SAFE_INTEGER)
  })

  it('accepts safe integers and bigint', () => {
    expect(parseCentavos(77700)).toBe(77700)
    expect(parseCentavos(123n)).toBe(123)
    expect(Object.is(parseCentavos('-0'), 0)).toBe(true)
  })

  it('rejects values beyond the safe-integer range instead of rounding', () => {
    expect(() => parseCentavos('9007199254740992')).toThrow(RangeError)
    expect(() => parseCentavos('-9007199254740992')).toThrow(RangeError)
    expect(() => parseCentavos('9223372036854775807')).toThrow(RangeError)
    expect(() => parseCentavos(2n ** 60n)).toThrow(RangeError)
    expect(() => parseCentavos(2 ** 60)).toThrow(RangeError)
  })

  it('rejects non-integers and malformed text', () => {
    for (const bad of ['', '1.5', '1e3', '0x10', '12a', '+-1', '1,000', 'NaN']) {
      expect(() => parseCentavos(bad), bad).toThrow(RangeError)
    }
    expect(() => parseCentavos(1.5)).toThrow(RangeError)
    expect(() => parseCentavos(Number.NaN)).toThrow(RangeError)
    expect(() => parseCentavos(Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })

  it('round-trips every safe integer exactly (string form)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }),
        (n) => parseCentavos(String(n)) === n,
      ),
    )
  })
})

describe('select lists', () => {
  it('cast every bigint money column to text', () => {
    expect(LEDGER_TRANSACTION_COLUMNS).toContain('amount_centavos::text')
    for (const col of ['balance_centavos', 'approved_in_centavos', 'approved_out_centavos']) {
      expect(ACCOUNT_BALANCE_COLUMNS).toContain(`${col}::text`)
    }
  })
})

describe('toLedgerTransaction', () => {
  it('maps a row with a text amount to Centavos', () => {
    const txn = toLedgerTransaction(baseRow)
    expect(txn.amount).toBe(100000)
    expect(txn.txnCode).toBe('TX-000001')
    expect(txn.approvalStatus).toBe('approved')
    expect(txn.accountId).toBe(baseRow.account_id)
    expect(txn.reversesTransactionId).toBeNull()
  })

  it('rejects zero, negative and out-of-range amounts', () => {
    expect(() => toLedgerTransaction({ ...baseRow, amount_centavos: '0' })).toThrow(RangeError)
    expect(() => toLedgerTransaction({ ...baseRow, amount_centavos: '-5' })).toThrow(RangeError)
    expect(() =>
      toLedgerTransaction({ ...baseRow, amount_centavos: '9007199254740993' }),
    ).toThrow(RangeError)
  })
})

describe('toAccountBalance', () => {
  it('maps text balances and counts', () => {
    const b = toAccountBalance({
      account_id: 'a',
      name: 'Bank – Demo Savings ****1234',
      type: 'bank',
      is_active: true,
      balance_centavos: '98500',
      approved_in_centavos: '100000',
      approved_out_centavos: '1500',
      approved_count: 2,
      pending_count: 1,
      rejected_count: 0,
    })
    expect(b).toMatchObject({
      balance: 98500n,
      approvedIn: 100000n,
      approvedOut: 1500n,
      approvedCount: 2,
      pendingCount: 1,
      rejectedCount: 0,
    })
  })

  it('treats null aggregates as zero and keeps negative balances exact', () => {
    const b = toAccountBalance({
      account_id: 'a',
      name: 'Empty',
      type: 'cash',
      is_active: false,
      balance_centavos: '-1',
      approved_in_centavos: null,
      approved_out_centavos: '1',
      approved_count: null,
      pending_count: null,
      rejected_count: null,
    })
    expect(b.balance).toBe(-1n)
    expect(b.approvedIn).toBe(0n)
    expect(b.approvedCount).toBe(0)
  })
})

describe('large balances (account_balances is unbounded numeric)', () => {
  it('maps balances above 2^53 exactly without throwing', () => {
    const huge = '10100000000000000' // 101 rows at the 1e14 cap
    const beyondBigint = '92233720368547758070000' // > Postgres bigint max
    const b = toAccountBalance({
      account_id: 'cap',
      name: 'Cap Vault',
      type: 'cash',
      is_active: true,
      balance_centavos: `-${beyondBigint}`,
      approved_in_centavos: huge,
      approved_out_centavos: '9007199254740993',
      approved_count: 101,
      pending_count: 0,
      rejected_count: 0,
    })
    expect(b.approvedIn).toBe(10100000000000000n)
    expect(b.approvedOut).toBe(9007199254740993n)
    expect(b.balance).toBe(-92233720368547758070000n)
  })

  it('parseExactCentavos round-trips arbitrary big integers', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 30n), max: 10n ** 30n }),
        (n) => parseExactCentavos(n.toString()) === n && parseExactCentavos(n) === n,
      ),
    )
  })

  it('parseExactCentavos rejects malformed or imprecise input', () => {
    for (const bad of ['', '1.0', '1e20', 'abc']) {
      expect(() => parseExactCentavos(bad), bad).toThrow(RangeError)
    }
    expect(() => parseExactCentavos(2 ** 60)).toThrow(RangeError)
    expect(parseExactCentavos(42)).toBe(42n)
  })

  it('toSafeCentavos converts in range and returns null beyond 2^53', () => {
    expect(toSafeCentavos(9007199254740991n)).toBe(Number.MAX_SAFE_INTEGER)
    expect(toSafeCentavos(-9007199254740991n)).toBe(Number.MIN_SAFE_INTEGER)
    expect(toSafeCentavos(9007199254740992n)).toBeNull()
    expect(toSafeCentavos(-9007199254740992n)).toBeNull()
    expect(toSafeCentavos(0n)).toBe(0)
  })

  it('transaction amounts are bounded by the DB cap', () => {
    expect(MAX_TRANSACTION_CENTAVOS).toBe(1e14)
    expect(toLedgerTransaction({ ...baseRow, amount_centavos: '100000000000000' }).amount).toBe(
      MAX_TRANSACTION_CENTAVOS,
    )
    expect(() => toLedgerTransaction({ ...baseRow, amount_centavos: '100000000000001' })).toThrow(
      RangeError,
    )
  })
})

describe('balance helpers', () => {
  const amt = (n: number) => centavos(n)

  it('signs by direction', () => {
    expect(signedAmount({ amount: amt(500), direction: 'in' })).toBe(500)
    expect(signedAmount({ amount: amt(500), direction: 'out' })).toBe(-500)
  })

  it('only approved rows affect balances', () => {
    expect(affectsBalance({ approvalStatus: 'approved' })).toBe(true)
    expect(affectsBalance({ approvalStatus: 'pending' })).toBe(false)
    expect(affectsBalance({ approvalStatus: 'rejected' })).toBe(false)
  })

  it('mirrors the account_balances fixture: pending/rejected ignored, reversal nets out', () => {
    const balance = balanceOf([
      { amount: amt(100000), direction: 'in', approvalStatus: 'approved' },
      { amount: amt(25050), direction: 'out', approvalStatus: 'approved' },
      { amount: amt(77700), direction: 'in', approvalStatus: 'pending' },
      { amount: amt(1000), direction: 'in', approvalStatus: 'rejected' },
      { amount: amt(5000), direction: 'in', approvalStatus: 'approved' },
      { amount: amt(5000), direction: 'out', approvalStatus: 'approved' },
    ])
    expect(balance).toBe(74950)
  })

  it('an original plus its reversal always contributes zero', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 ** 12 }),
        fc.constantFrom<'in' | 'out'>('in', 'out'),
        (n, direction) => {
          const reversed = direction === 'in' ? 'out' : 'in'
          return (
            balanceOf([
              { amount: amt(n), direction, approvalStatus: 'approved' },
              { amount: amt(n), direction: reversed, approvalStatus: 'approved' },
            ]) === 0
          )
        },
      ),
    )
  })
})
