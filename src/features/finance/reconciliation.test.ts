import { describe, expect, it } from 'vitest'
import {
  previewVariance,
  reconcileSchema,
  toAccountReconciliationSummary,
  toReconcileArgs,
  toReconciliationHistory,
  type LatestReconciliationRow,
  type ReconciliationHistoryRow,
} from './reconciliation'

const latestRow: LatestReconciliationRow = {
  account_id: 'a-1',
  account_name: 'Cash on Hand',
  account_type: 'cash',
  is_active: true,
  current_balance_centavos: '9007199254740993',
  reconciliation_id: 'r-1',
  recon_code: 'RC-000001',
  as_of_date: '2026-04-19',
  counted_balance_centavos: '99000',
  ledger_balance_centavos: '100000',
  variance_centavos: '-1000',
  status: 'variance',
  notes: 'short',
  recorded_by: 'u-1',
  recorded_by_name: 'Fake Treasurer',
  recorded_at: '2026-04-19T08:00:00Z',
  ledger_balance_now_centavos: '100250',
  changed_since_reconciliation: true,
}

describe('toAccountReconciliationSummary', () => {
  it('maps money exactly as bigint (beyond 2^53) and keeps the sign of the variance', () => {
    const s = toAccountReconciliationSummary(latestRow)
    expect(s.currentBalance).toBe(9007199254740993n)
    expect(s.last).toMatchObject({
      code: 'RC-000001',
      counted: 99000n,
      ledger: 100000n,
      variance: -1000n,
      status: 'variance',
      ledgerNow: 100250n,
      changedSince: true,
    })
  })

  it('a never-reconciled account has no last reconciliation', () => {
    const s = toAccountReconciliationSummary({
      ...latestRow,
      reconciliation_id: null,
      recon_code: null,
      as_of_date: null,
      counted_balance_centavos: null,
      ledger_balance_centavos: null,
      variance_centavos: null,
      status: null,
      ledger_balance_now_centavos: null,
      changed_since_reconciliation: null,
    })
    expect(s.last).toBeNull()
  })

  it('refuses an unexpected status and an imprecise number', () => {
    expect(() => toAccountReconciliationSummary({ ...latestRow, status: 'ok' })).toThrow(/status/)
    expect(() =>
      toAccountReconciliationSummary({ ...latestRow, variance_centavos: 2 ** 53 + 2 }),
    ).toThrow(RangeError)
  })
})

describe('toReconciliationHistory', () => {
  const base: ReconciliationHistoryRow = {
    id: 'r-1',
    recon_code: 'RC-000001',
    account_id: 'a-1',
    as_of_date: '2026-04-07',
    counted_balance_centavos: '80000',
    ledger_balance_centavos: '80000',
    variance_centavos: '0',
    status: 'reconciled',
    notes: null,
    recorded_by: 'u-1',
    recorded_at: '2026-04-07T08:00:00Z',
    supersedes_id: null,
    financial_accounts: { name: 'Cash on Hand' },
  }

  it('resolves re-count links in both directions', () => {
    const rows = toReconciliationHistory([
      {
        ...base,
        id: 'r-2',
        recon_code: 'RC-000002',
        counted_balance_centavos: '79950',
        variance_centavos: '-50',
        status: 'variance',
        notes: 'recount',
        supersedes_id: 'r-1',
      },
      base,
    ])
    expect(rows[0]).toMatchObject({ supersedesCode: 'RC-000001', supersededByCode: null })
    expect(rows[1]).toMatchObject({
      supersedesCode: null,
      supersededByCode: 'RC-000002',
      accountName: 'Cash on Hand',
      variance: 0n,
    })
  })
})

describe('reconcile form', () => {
  const valid = { account_id: 'a-1', as_of_date: '2026-04-07', counted: '1,234.56', notes: '' }

  it('sends the counted amount as exact integer centavos and omits blank notes', () => {
    const parsed = reconcileSchema.parse(valid)
    expect(toReconcileArgs(parsed)).toEqual({
      p_account_id: 'a-1',
      p_as_of: '2026-04-07',
      p_counted_centavos: 123456,
    })
    expect(toReconcileArgs({ ...parsed, notes: ' short ' }).p_notes).toBe('short')
  })

  it('accepts zero, refuses negative, malformed and missing amounts', () => {
    expect(reconcileSchema.safeParse({ ...valid, counted: '0' }).success).toBe(true)
    expect(reconcileSchema.safeParse({ ...valid, counted: '-1' }).success).toBe(false)
    expect(reconcileSchema.safeParse({ ...valid, counted: '1.234' }).success).toBe(false)
    expect(reconcileSchema.safeParse({ ...valid, counted: '' }).success).toBe(false)
    expect(reconcileSchema.safeParse({ ...valid, account_id: '' }).success).toBe(false)
  })

  it('previews the variance exactly (counted − ledger)', () => {
    expect(previewVariance('1,000.05', 100000n)).toBe(5n)
    expect(previewVariance('999.90', 100000n)).toBe(-10n)
    expect(previewVariance('1000', 100000n)).toBe(0n)
    expect(previewVariance('abc', 100000n)).toBeNull()
  })
})
