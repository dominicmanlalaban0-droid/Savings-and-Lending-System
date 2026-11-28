import { describe, expect, it } from 'vitest'
import {
  SETTINGS_COLUMNS,
  settingsFormSchema,
  toFormValues,
  toUpdatePayload,
  type SettingsFormInput,
  type SystemSettings,
} from './settings'

const SEEDED: SystemSettings = {
  org_name: 'Savings & Lending',
  currency: 'PHP',
  locale: 'en-PH',
  member_code_prefix: 'M-',
  member_code_digits: 6,
  default_interest_rate_monthly: '5.0000',
  default_interest_method: 'daily_outstanding',
  member_interest_rate_monthly: '5.0000',
  nonmember_interest_rate_monthly: '10.0000',
  day_count_convention: 'actual_days_in_month',
  interest_compounding: false,
  allocation_order: ['penalty', 'interest', 'principal'],
  grace_period_days: 5,
  penalty_enabled: false,
  penalty_rate_monthly: '0.0000',
  reserve_percent: '0.00',
  require_second_admin_for_admin_loans: false,
  overdue_on_maturity_balance: true,
  updated_at: '2026-11-27T00:00:00Z',
  updated_by: null,
}

const valid = (over: Partial<SettingsFormInput> = {}): SettingsFormInput => ({
  ...toFormValues(SEEDED),
  ...over,
})

const issuePaths = (input: SettingsFormInput) => {
  const r = settingsFormSchema.safeParse(input)
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'))
}

describe('settingsFormSchema mirrors the DB checks', () => {
  it('accepts the seeded defaults (D1–D4, S19 loan settings)', () => {
    expect(issuePaths(valid())).toEqual([])
  })

  it.each([
    ['org_name', { org_name: '   ' }],
    ['org_name', { org_name: 'x'.repeat(121) }],
    ['locale', { locale: 'en_PH' }],
    ['member_code_prefix', { member_code_prefix: 'm-' }],
    ['member_code_prefix', { member_code_prefix: 'M1-' }],
    ['member_code_prefix', { member_code_prefix: 'ABCDEFG' }],
    ['member_code_digits', { member_code_digits: '3' }],
    ['member_code_digits', { member_code_digits: '11' }],
    ['member_code_digits', { member_code_digits: '6.5' }],
    ['member_interest_rate_monthly', { member_interest_rate_monthly: '-1' }],
    ['member_interest_rate_monthly', { member_interest_rate_monthly: '100' }],
    ['member_interest_rate_monthly', { member_interest_rate_monthly: '1.23456' }],
    ['member_interest_rate_monthly', { member_interest_rate_monthly: '1e2' }],
    ['member_interest_rate_monthly', { member_interest_rate_monthly: '' }],
    ['nonmember_interest_rate_monthly', { nonmember_interest_rate_monthly: '-0.5' }],
    ['nonmember_interest_rate_monthly', { nonmember_interest_rate_monthly: '100.0000' }],
    ['nonmember_interest_rate_monthly', { nonmember_interest_rate_monthly: '10,5' }],
    ['day_count_convention', { day_count_convention: 'actual_360' as 'actual_365' }],
    ['grace_period_days', { grace_period_days: '-1' }],
    ['grace_period_days', { grace_period_days: '366' }],
    ['penalty_rate_monthly', { penalty_rate_monthly: '1.5' }],
    ['penalty_rate_monthly', { penalty_enabled: true, penalty_rate_monthly: '-0.5' }],
    ['reserve_percent', { reserve_percent: '100.01' }],
    ['reserve_percent', { reserve_percent: '101' }],
    ['reserve_percent', { reserve_percent: '-1' }],
    ['reserve_percent', { reserve_percent: '10.005' }],
    ['allocation_order', { allocation_order: ['interest', 'interest', 'principal'] }],
    ['allocation_order', { allocation_order: ['penalty', 'interest'] }],
  ] as const)('rejects invalid %s (%o)', (path, over) => {
    expect(issuePaths(valid(over as Partial<SettingsFormInput>))).toContain(path)
  })

  it.each([
    { reserve_percent: '100' },
    { reserve_percent: '100.00' },
    { reserve_percent: '12.5' },
    { member_interest_rate_monthly: '99.9999' },
    { member_interest_rate_monthly: '2.5' },
    { member_interest_rate_monthly: '0' },
    { nonmember_interest_rate_monthly: '10' },
    { day_count_convention: 'actual_365' },
    { day_count_convention: 'thirty_day' },
    { penalty_enabled: true, penalty_rate_monthly: '3.25' },
    { penalty_rate_monthly: '0.0000' },
    { allocation_order: ['interest', 'principal', 'penalty'] },
    { member_code_prefix: 'SL', member_code_digits: '10' },
    { grace_period_days: '0' },
  ] as Partial<SettingsFormInput>[])('accepts boundary value %o', (over) => {
    expect(issuePaths(valid(over))).toEqual([])
  })
})

describe('update payload', () => {
  it('keeps decimal fields as exact strings and never sends DB-owned columns', () => {
    const parsed = settingsFormSchema.parse(
      valid({
        member_interest_rate_monthly: '4.5',
        nonmember_interest_rate_monthly: '10.0000',
        reserve_percent: '10.50',
      }),
    )
    const payload = toUpdatePayload(parsed)
    expect(payload.member_interest_rate_monthly).toBe('4.5')
    expect(payload.nonmember_interest_rate_monthly).toBe('10.0000')
    expect(payload.day_count_convention).toBe('actual_days_in_month')
    expect(payload.reserve_percent).toBe('10.50')
    expect(payload.penalty_rate_monthly).toBe('0.0000')
    expect(payload.member_code_digits).toBe(6)
    expect(payload.grace_period_days).toBe(5)
    for (const k of [
      'currency',
      'id',
      'updated_at',
      'updated_by',
      'default_interest_rate_monthly',
      'default_interest_method',
      'interest_compounding',
    ]) {
      expect(payload).not.toHaveProperty(k)
    }
  })

  it('reads numeric columns as text', () => {
    for (const col of [
      'default_interest_rate_monthly',
      'member_interest_rate_monthly',
      'nonmember_interest_rate_monthly',
      'penalty_rate_monthly',
      'reserve_percent',
    ]) {
      expect(SETTINGS_COLUMNS).toContain(`${col}::text`)
    }
    expect(SETTINGS_COLUMNS).toContain('day_count_convention')
    expect(SETTINGS_COLUMNS).toContain('interest_compounding')
  })
})
