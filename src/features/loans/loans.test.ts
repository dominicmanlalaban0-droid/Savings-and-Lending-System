import { describe, expect, it } from 'vitest'
import {
  adminLoanRequestSchema,
  filterLoans,
  formatTerm,
  LOAN_DETAIL_COLUMNS,
  LOAN_FILTERS,
  LOAN_STATUSES,
  loanRequestSchema,
  parseTerm,
  toAdminCreateLoanArgs,
  toLoan,
  toSubmitLoanArgs,
  type LoanDetailRow,
} from './loans'
import {
  approveSchema,
  interestPreview,
  isDayCountConvention,
  rejectSchema,
  selfFlagLabel,
  toApproveArgs,
  toRejectArgs,
} from './review'
import { centavos } from '@/lib/money'

const ROW: LoanDetailRow = {
  id: 'l1',
  loan_code: 'LN-000001',
  application_code: 'LA-000001',
  member_id: 'm1',
  member_code: 'M-000001',
  borrower_name: 'Fake Ana',
  status: 'pending',
  requested_amount_centavos: '2500050',
  requested_term_months: 6,
  purpose: 'Fake capital',
  submitted_by_admin: false,
  submitted_at: '2026-04-10T01:00:00Z',
  principal_centavos: null,
  monthly_rate_percent: null,
  interest_method: 'daily_outstanding',
  term_months: null,
  loan_date: null,
  due_date: null,
  review_remarks: null,
  day_count_convention: null,
  self_approved: false,
  self_released: false,
  next_reminder_date: null,
}

const errorsOf = (input: unknown) => {
  const r = loanRequestSchema.safeParse(input)
  return r.success ? [] : r.error.issues.map((i) => String(i.path[0]))
}

describe('loan request schema', () => {
  const ok = { amount: '25,000.50', term_months: '6', purpose: ' Capital ' }

  it('accepts a valid request and trims', () => {
    expect(loanRequestSchema.parse(ok)).toEqual({
      amount: '25,000.50',
      term_months: '6',
      purpose: 'Capital',
    })
  })

  it.each([
    ['', 'amount'],
    ['abc', 'amount'],
    ['0', 'amount'],
    ['-5', 'amount'],
    ['1.005', 'amount'],
    ['1000000000000.01', 'amount'],
  ])('rejects amount %j', (amount, field) => {
    expect(errorsOf({ ...ok, amount })).toContain(field)
  })

  it('accepts the 1e14-centavo cap exactly (D5: no lower business limit)', () => {
    expect(errorsOf({ ...ok, amount: '1000000000000' })).toEqual([])
    expect(errorsOf({ ...ok, amount: '0.01' })).toEqual([])
  })

  it.each(['', '0', '121', '6.5', '-1', 'x', '1e2'])('rejects term %j', (term_months) => {
    expect(errorsOf({ ...ok, term_months })).toContain('term_months')
  })

  it.each(['', '   ', 'x'.repeat(501)])('rejects purpose of length %#', (purpose) => {
    expect(errorsOf({ ...ok, purpose })).toContain('purpose')
  })

  it('admin schema requires a member', () => {
    expect(adminLoanRequestSchema.safeParse({ ...ok, member_id: '' }).success).toBe(false)
    expect(adminLoanRequestSchema.safeParse({ ...ok, member_id: 'm2' }).success).toBe(true)
  })
})

describe('parseTerm', () => {
  it('parses whole months 1..120 only', () => {
    expect(parseTerm('1')).toBe(1)
    expect(parseTerm(' 120 ')).toBe(120)
    expect(parseTerm('0')).toBeNull()
    expect(parseTerm('121')).toBeNull()
    expect(parseTerm('12.0')).toBeNull()
  })
})

describe('RPC arguments', () => {
  it('sends integer centavos and no member id on the member path', () => {
    const args = toSubmitLoanArgs(
      loanRequestSchema.parse({ amount: '25,000.50', term_months: '6', purpose: 'Capital' }),
    )
    expect(args).toEqual({ p_amount_centavos: 2500050, p_term_months: 6, p_purpose: 'Capital' })
    expect(Number.isSafeInteger(args.p_amount_centavos)).toBe(true)
    expect(Object.keys(args)).not.toContain('p_member_id')
  })

  it('converts exactly where floats would drift (0.29 pesos → 29 centavos)', () => {
    expect(
      toSubmitLoanArgs({ amount: '1,234,567.29', term_months: '3', purpose: 'x' })
        .p_amount_centavos,
    ).toBe(123456729)
  })

  it('adds the chosen member on the admin path', () => {
    expect(
      toAdminCreateLoanArgs({ member_id: 'm2', amount: '100', term_months: '12', purpose: 'x' }),
    ).toEqual({ p_member_id: 'm2', p_amount_centavos: 10000, p_term_months: 12, p_purpose: 'x' })
  })
})

describe('toLoan', () => {
  it('parses bigint text exactly and keeps approval fields empty while pending', () => {
    const loan = toLoan(ROW)
    expect(loan.requestedAmount).toBe(2500050)
    expect(loan.principal).toBeNull()
    expect(loan.monthlyRatePercent).toBeNull()
    expect(loan.interestMethod).toBe('daily_outstanding')
  })

  it('parses an approved principal and keeps the rate as an exact string', () => {
    const loan = toLoan({
      ...ROW,
      status: 'approved',
      principal_centavos: '100000000000000',
      monthly_rate_percent: '5.0000',
    })
    expect(loan.principal).toBe(100000000000000)
    expect(loan.monthlyRatePercent).toBe('5.0000')
  })

  it('rejects out-of-range or non-integer amounts', () => {
    expect(() => toLoan({ ...ROW, requested_amount_centavos: '0' })).toThrow(RangeError)
    expect(() => toLoan({ ...ROW, requested_amount_centavos: '1.5' })).toThrow(RangeError)
    expect(() => toLoan({ ...ROW, principal_centavos: '-1' })).toThrow(RangeError)
  })

  it('selects bigint columns as text', () => {
    expect(LOAN_DETAIL_COLUMNS).toContain('requested_amount_centavos::text')
    expect(LOAN_DETAIL_COLUMNS).toContain('principal_centavos::text')
    expect(LOAN_DETAIL_COLUMNS).toContain('interest_method')
  })
})

describe('filters', () => {
  it('lists every M4 status plus all', () => {
    expect(LOAN_STATUSES).toHaveLength(8)
    expect(LOAN_FILTERS[0]).toBe('all')
  })

  it('filters by status', () => {
    const loans = [toLoan(ROW), toLoan({ ...ROW, id: 'l2', status: 'rejected' })]
    expect(filterLoans(loans, 'all').map((l) => l.id)).toEqual(['l1', 'l2'])
    expect(filterLoans(loans, 'rejected').map((l) => l.id)).toEqual(['l2'])
    expect(filterLoans(loans, 'active')).toEqual([])
  })

  it('formats terms', () => {
    expect(formatTerm(1)).toBe('1 month')
    expect(formatTerm(12)).toBe('12 months')
  })
})

describe('loan review (S21)', () => {
  const ok = { principal: '20,000.00', rate: '3.5', term_months: '9', remarks: '  ok  ' }
  const pathsOf = (schema: typeof approveSchema | typeof rejectSchema, input: unknown) => {
    const r = schema.safeParse(input)
    return r.success ? [] : r.error.issues.map((i) => String(i.path[0]))
  }

  it('maps the self-approved flag and snapshotted convention from loan_details', () => {
    expect(LOAN_DETAIL_COLUMNS).toContain('self_approved')
    expect(LOAN_DETAIL_COLUMNS).toContain('day_count_convention')
    const loan = toLoan({ ...ROW, self_approved: true, day_count_convention: 'actual_365' })
    expect(loan.selfApproved).toBe(true)
    expect(loan.dayCountConvention).toBe('actual_365')
    expect(toLoan(ROW).selfApproved).toBe(false)
  })

  it('builds approve_loan args: integer centavos, exact rate text, trimmed remarks', () => {
    const args = toApproveArgs('l1', approveSchema.parse(ok))
    expect(args).toEqual({
      p_loan_id: 'l1',
      p_principal_centavos: 2000000,
      p_monthly_rate_percent: '3.5',
      p_term_months: 9,
      p_remarks: 'ok',
    })
    expect(Number.isInteger(args.p_principal_centavos)).toBe(true)
    expect(toApproveArgs('l1', approveSchema.parse({ ...ok, remarks: '   ' }))).not.toHaveProperty(
      'p_remarks',
    )
  })

  it.each([
    [{ principal: '0' }, 'principal'],
    [{ principal: '-1' }, 'principal'],
    [{ principal: '1.005' }, 'principal'],
    [{ principal: '1000000000000.01' }, 'principal'],
    [{ rate: '100' }, 'rate'],
    [{ rate: '-1' }, 'rate'],
    [{ rate: '5.12345' }, 'rate'],
    [{ rate: '5e1' }, 'rate'],
    [{ term_months: '0' }, 'term_months'],
    [{ term_months: '121' }, 'term_months'],
    [{ remarks: 'x'.repeat(501) }, 'remarks'],
  ])('rejects %o', (patch, path) => {
    expect(pathsOf(approveSchema, { ...ok, ...patch })).toEqual([path])
  })

  it('accepts the bounds (D5: any principal up to the cap; 0% rate; 1 and 120 months)', () => {
    expect(pathsOf(approveSchema, { ...ok, principal: '1000000000000.00' })).toEqual([])
    expect(
      pathsOf(approveSchema, { ...ok, principal: '0.01', rate: '0', term_months: '1' }),
    ).toEqual([])
    expect(pathsOf(approveSchema, { ...ok, rate: '99.9999', term_months: '120' })).toEqual([])
  })

  it('requires reject remarks', () => {
    expect(pathsOf(rejectSchema, { remarks: '  ' })).toEqual(['remarks'])
    expect(pathsOf(rejectSchema, { remarks: 'x'.repeat(501) })).toEqual(['remarks'])
    expect(toRejectArgs('l1', rejectSchema.parse({ remarks: ' Too risky ' }))).toEqual({
      p_loan_id: 'l1',
      p_remarks: 'Too risky',
    })
  })

  it('previews 30 days of interest and a 1-month payoff with the S19 engine (exact)', () => {
    // 2,500,050 c × 5% × (21/30 + 9/31) = 123,792.80… → 123,793 c.
    const p = interestPreview(centavos(2500050), '5.0000', 'actual_days_in_month', '2026-04-10')
    expect(p).toEqual({
      startDate: '2026-04-10',
      after30DaysDate: '2026-05-10',
      interest30Days: 123793,
      oneMonthDate: '2026-05-10',
      oneMonthInterest: 123793,
      oneMonthPayoff: 2500050 + 123793,
    })
    // Month-end start: +30 days = 2026-03-02, +1 month clamps to 2026-02-28.
    const q = interestPreview(centavos(2500050), '5', 'actual_days_in_month', '2026-01-31')
    expect(q).toMatchObject({
      after30DaysDate: '2026-03-02',
      interest30Days: 133067,
      oneMonthDate: '2026-02-28',
      oneMonthInterest: 124570,
      oneMonthPayoff: 2624620,
    })
    expect(
      interestPreview(centavos(2500050), '5', 'thirty_day', '2026-04-10')?.interest30Days,
    ).toBe(125003)
    expect(interestPreview(centavos(100), '0', 'actual_365', '2026-04-10')?.oneMonthPayoff).toBe(
      100,
    )
  })

  it('returns no preview for invalid inputs', () => {
    expect(interestPreview(null, '5', 'actual_days_in_month', '2026-04-10')).toBeNull()
    expect(interestPreview(centavos(0), '5', 'actual_days_in_month', '2026-04-10')).toBeNull()
    expect(
      interestPreview(centavos(100), '5.12345', 'actual_days_in_month', '2026-04-10'),
    ).toBeNull()
    expect(interestPreview(centavos(100), '', 'actual_days_in_month', '2026-04-10')).toBeNull()
  })

  it('labels the D18 flag by status', () => {
    expect(selfFlagLabel('rejected')).toBe('Self-reviewed')
    expect(selfFlagLabel('approved')).toBe('Self-Approved Loan')
    expect(selfFlagLabel('released')).toBe('Self-Approved Loan')
  })

  it('recognises the day-count conventions', () => {
    expect(isDayCountConvention('actual_365')).toBe(true)
    expect(isDayCountConvention('flat')).toBe(false)
    expect(isDayCountConvention(null)).toBe(false)
  })
})
