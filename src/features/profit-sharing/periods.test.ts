import { describe, expect, it } from 'vitest'
import {
  calendarYearDefaults,
  configDefaults,
  configFromPeriod,
  currentStep,
  formatCentavosAsPesos,
  netProfitSchema,
  periodConfigSchema,
  PERIOD_COLUMNS,
  previewReserve,
  STATUS_LABELS,
  toBreakdown,
  toConfigArgs,
  toNetProfitArgs,
  toProfitPeriod,
  type ProfitPeriodRow,
} from './periods'

const DRAFT_ROW: ProfitPeriodRow = {
  id: 'p-1',
  period_code: 'PP-2023',
  name: 'Financial year 2023',
  period_start: '2023-01-01',
  period_end: '2023-12-31',
  cutoff_date: '2023-12-31',
  calculation_date: '2023-12-31',
  status: 'draft',
  basis: 'savings_balance_at_cutoff',
  eligibility_rules: { require_active: true, min_eligible_centavos: 1, joined_before: null },
  computed_net_profit_centavos: null,
  override_net_profit_centavos: null,
  override_reason: null,
  approved_net_profit_centavos: null,
  profit_approved_by: null,
  profit_approved_at: null,
  reserve_mode: null,
  reserve_value: null,
  approved_reserve_centavos: null,
  distributable_profit_centavos: null,
  reserve_approved_by: null,
  reserve_approved_at: null,
  created_by: 'u-1',
  created_at: '2024-01-05T00:00:00Z',
}

describe('previewReserve (mirrors profit_reserve_amount / approve_reserve)', () => {
  it('rounds a percent reserve half-up to the centavo (D7)', () => {
    expect(previewReserve(199549n, 'percent', '12.5')).toEqual({
      ok: true,
      value: '12.5',
      reserve: 24944n, // 24,943.625 → 24,944
      distributable: 174605n,
    })
    // exact tie: 50% of 101 = 50.5 → 51
    expect(previewReserve(101n, 'percent', '50')).toMatchObject({
      reserve: 51n,
      distributable: 50n,
    })
    // just below a tie rounds down: 33.3333% of 3 = 0.999999 → 1; 0.0001% of 499,999 = 0.499999 → 0
    expect(previewReserve(3n, 'percent', '33.3333')).toMatchObject({ reserve: 1n })
    expect(previewReserve(499999n, 'percent', '0.0001')).toMatchObject({ reserve: 0n })
    expect(previewReserve(500000n, 'percent', '0.0001')).toMatchObject({ reserve: 1n })
  })

  it('accepts 0 and 100 percent and stays exact beyond 2^53', () => {
    expect(previewReserve(1000n, 'percent', '0')).toMatchObject({
      reserve: 0n,
      distributable: 1000n,
    })
    expect(previewReserve(1000n, 'percent', '100')).toMatchObject({
      reserve: 1000n,
      distributable: 0n,
    })
    const big = 9007199254740993n // 2^53 + 1
    expect(previewReserve(big, 'percent', '10')).toMatchObject({
      reserve: 900719925474099n,
      distributable: 8106479329266894n,
    })
  })

  it('takes a fixed reserve in pesos as exact centavos, up to the net profit', () => {
    expect(previewReserve(199549n, 'fixed', '1,000.50')).toEqual({
      ok: true,
      value: '100050',
      reserve: 100050n,
      distributable: 99499n,
    })
    expect(previewReserve(101n, 'fixed', '1.01')).toMatchObject({
      reserve: 101n,
      distributable: 0n,
    })
  })

  it('refuses out-of-range or malformed input and a net loss', () => {
    expect(previewReserve(101n, 'fixed', '1.02').ok).toBe(false)
    expect(previewReserve(101n, 'fixed', '-0.01').ok).toBe(false)
    expect(previewReserve(101n, 'fixed', '0.001').ok).toBe(false)
    expect(previewReserve(101n, 'percent', '100.0001').ok).toBe(false)
    expect(previewReserve(101n, 'percent', '-1').ok).toBe(false)
    expect(previewReserve(101n, 'percent', '1.23456').ok).toBe(false)
    expect(previewReserve(101n, 'percent', 'abc').ok).toBe(false)
    expect(previewReserve(-1n, 'percent', '0').ok).toBe(false)
  })
})

describe('rows and breakdown', () => {
  it('selects every money column as exact text', () => {
    for (const c of [
      'computed_net_profit_centavos::text',
      'override_net_profit_centavos::text',
      'approved_net_profit_centavos::text',
      'approved_reserve_centavos::text',
      'distributable_profit_centavos::text',
    ]) {
      expect(PERIOD_COLUMNS).toContain(c)
    }
  })

  it('parses money as bigint without precision loss', () => {
    const p = toProfitPeriod({
      ...DRAFT_ROW,
      status: 'reserve_approved',
      computed_net_profit_centavos: '9007199254740993',
      approved_net_profit_centavos: '9007199254740993',
      approved_reserve_centavos: '0',
      distributable_profit_centavos: '9007199254740993',
    })
    expect(p.approvedNetProfit).toBe(9007199254740993n)
    expect(p.distributableProfit).toBe(9007199254740993n)
    expect(p.overrideNetProfit).toBeNull()
    expect(p.rules).toEqual({ requireActive: true, minEligibleCentavos: 1n, joinedBefore: null })
  })

  it('splits the compute_net_profit rows into income, expense and the total', () => {
    const b = toBreakdown([
      { category: 'loan_interest', kind: 'income', amount_centavos: '50000' },
      { category: 'fee', kind: 'income', amount_centavos: '150000' },
      { category: 'operating', kind: 'expense', amount_centavos: '30000' },
      { category: 'net_profit', kind: 'total', amount_centavos: '170000' },
    ])
    expect(b.income.map((l) => l.category)).toEqual(['loan_interest', 'fee'])
    expect(b.expense.map((l) => l.amount)).toEqual([30000n])
    expect(b.netProfit).toBe(170000n)
    expect(() => toBreakdown([])).toThrow()
  })

  it('maps the workflow status to a step', () => {
    expect(currentStep('draft')).toBe(1)
    expect(currentStep('profit_approved')).toBe(3)
    expect(currentStep('reserve_approved')).toBe(4)
    expect(currentStep('calculated')).toBe(5)
    expect(currentStep('approved')).toBe(6)
    expect(STATUS_LABELS.approved).toBe('Approved – Ready to Post')
  })
})

describe('forms', () => {
  it('defaults a new period to the calendar year (D21)', () => {
    expect(calendarYearDefaults(2026)).toEqual({
      period_start: '2026-01-01',
      period_end: '2026-12-31',
      cutoff_date: '2026-12-31',
      calculation_date: '2026-12-31',
    })
    const d = configDefaults(2026)
    expect(d).toMatchObject({ name: 'Financial year 2026', basis: 'savings_balance_at_cutoff' })
    expect(toConfigArgs(d).p_eligibility_rules).toEqual({
      require_active: true,
      min_eligible_centavos: 1,
      joined_before: null,
    })
  })

  it('validates dates and eligibility', () => {
    const base = configDefaults(2026)
    expect(periodConfigSchema.safeParse(base).success).toBe(true)
    expect(periodConfigSchema.safeParse({ ...base, period_end: '2025-12-31' }).success).toBe(false)
    expect(periodConfigSchema.safeParse({ ...base, cutoff_date: '2027-01-01' }).success).toBe(false)
    expect(
      periodConfigSchema.safeParse({
        ...base,
        calculation_date: '2026-06-01',
        cutoff_date: '2026-06-30',
      }).success,
    ).toBe(false)
    expect(periodConfigSchema.safeParse({ ...base, min_eligible: '0' }).success).toBe(false)
    expect(periodConfigSchema.safeParse({ ...base, min_eligible: '1.234' }).success).toBe(false)
  })

  it('round-trips a period into the form', () => {
    const p = toProfitPeriod({
      ...DRAFT_ROW,
      eligibility_rules: {
        require_active: false,
        min_eligible_centavos: 500000,
        joined_before: '2023-06-30',
      },
    })
    const v = configFromPeriod(p)
    expect(v).toMatchObject({
      min_eligible: '5000.00',
      joined_before: '2023-06-30',
      require_active: false,
    })
    expect(toConfigArgs(v).p_eligibility_rules.min_eligible_centavos).toBe(500000)
    expect(formatCentavosAsPesos(-5n)).toBe('-0.05')
  })

  it('requires a non-blank reason with an override, and only with one', () => {
    expect(netProfitSchema.safeParse({ override: '', reason: '' }).success).toBe(true)
    expect(netProfitSchema.safeParse({ override: '1,000.00', reason: '   ' }).success).toBe(false)
    expect(netProfitSchema.safeParse({ override: '', reason: 'why' }).success).toBe(false)
    expect(netProfitSchema.safeParse({ override: '1.001', reason: 'why' }).success).toBe(false)
    expect(toNetProfitArgs('p-1', { override: '', reason: '' })).toEqual({ p_period_id: 'p-1' })
    expect(toNetProfitArgs('p-1', { override: '-5.00', reason: ' loss ' })).toEqual({
      p_period_id: 'p-1',
      p_override_centavos: -500,
      p_reason: 'loss',
    })
  })
})
