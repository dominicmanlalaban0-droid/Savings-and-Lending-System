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
