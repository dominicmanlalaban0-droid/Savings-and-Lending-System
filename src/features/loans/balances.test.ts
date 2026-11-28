import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  fetchLoanBalances,
  fetchLoanQuote,
  fetchLoanStatement,
  fetchMyLoanTotals,
  LOAN_BALANCE_COLUMNS,
  LOAN_QUOTE_COLUMNS,
  LOAN_STATEMENT_COLUMNS,
  loanBalancesQueryKey,
  loanQuoteQueryKey,
  loanStatementQueryKey,
  toLoanBalances,
  toLoanQuote,
  toStatementLine,
  type LoanBalanceRow,
  type LoanQuoteRow,
  type LoanStatementRow,
} from './balances'
import { loanStateQueryKey } from './repayments'

/** Golden F2 after payment #1: ₱100.00 paid against ₱249.44 posted interest (partial). */
const BAL: LoanBalanceRow = {
  loan_id: 'l2',
  loan_code: 'LN-000002',
  member_id: 'm-x',
  status: 'partially_paid',
  loan_date: '2028-01-31',
  principal_centavos: '500000',
  principal_paid_centavos: '0',
  interest_posted_centavos: '24944',
  interest_paid_centavos: '10000',
  principal_outstanding_centavos: '500000',
  unpaid_interest_posted_centavos: '14944',
  last_posted_on: '2028-02-29',
  total_paid_centavos: '10000',
  repayment_count: 1,
}
/** Its quote on 2028-03-31 (TS engine / pgTAP checkpoint). */
const QUOTE: LoanQuoteRow = {
  loan_id: 'l2',
  as_of: '2028-03-31',
  last_posted_on: '2028-02-29',
  days: 31,
  principal_outstanding_centavos: '500000',
  unpaid_interest_posted_centavos: '14944',
  interest_accrued_since_last_posting_centavos: '25056',
  unpaid_interest_total_centavos: '40000',
  payoff_centavos: '540000',
}
const LINE: LoanStatementRow = {
  repayment_id: 'r1',
  posting_seq: 1,
  repayment_code: 'RP-000009',
  paid_on: '2028-02-29',
  amount_centavos: '10000',
  accrued_from: '2028-01-31',
  accrued_to: '2028-02-29',
  days: 29,
  interest_posted_centavos: '24944',
  interest_paid_centavos: '10000',
  principal_paid_centavos: '0',
  unpaid_interest_after_centavos: '14944',
  principal_after_centavos: '500000',
}

describe('toLoanBalances', () => {
  it('parses exact centavos; unpaid interest = posted − paid (paid interest excluded)', () => {
    expect(toLoanBalances(BAL)).toEqual({
      loanId: 'l2',
      code: 'LN-000002',
      status: 'partially_paid',
      principal: 500000,
      principalPaid: 0,
      interestPosted: 24944,
      interestPaid: 10000,
      principalOutstanding: 500000,
      unpaidInterestPosted: 14944,
      lastPostedOn: '2028-02-29',
      totalPaid: 10000,
      repaymentCount: 1,
    })
  })

  it.each([
    ['remaining principal', { principal_outstanding_centavos: '499999' }],
    ['unpaid interest shown with paid interest', { unpaid_interest_posted_centavos: '24944' }],
    ['total paid', { total_paid_centavos: '10001' }],
    ['non-integer', { principal_paid_centavos: '0.5' }],
  ])('refuses an inconsistent row (%s)', (_label, patch) => {
    expect(() => toLoanBalances({ ...BAL, ...patch })).toThrow(RangeError)
  })
})

describe('toLoanQuote / toStatementLine', () => {
  it('quote: interest due = unpaid posted + accrued, payoff = due + principal', () => {
    expect(toLoanQuote(QUOTE)).toMatchObject({
      interestAccrued: 25056,
      unpaidInterestPosted: 14944,
      interestDue: 40000,
      payoff: 540000,
      days: 31,
    })
    expect(() => toLoanQuote({ ...QUOTE, unpaid_interest_total_centavos: '50000' })).toThrow(
      RangeError,
    )
    expect(() => toLoanQuote({ ...QUOTE, payoff_centavos: '540001' })).toThrow(RangeError)
  })

  it('statement line: amount = interest paid + principal paid', () => {
    expect(toStatementLine(LINE)).toMatchObject({
      code: 'RP-000009',
      interestPosted: 24944,
      interestPaid: 10000,
      principalPaid: 0,
      unpaidInterestAfter: 14944,
      principalAfter: 500000,
    })
    expect(() => toStatementLine({ ...LINE, principal_paid_centavos: '1' })).toThrow(RangeError)
  })
})

describe('fetchers', () => {
  it('fetchLoanBalances selects text money columns for one loan', async () => {
    const maybeSingle = vi.fn(async () => ({ data: BAL, error: null }))
    const eq = vi.fn(() => ({ maybeSingle }))
    const select = vi.fn(() => ({ eq }))
    const from = vi.fn(() => ({ select }))
    const client = { from } as unknown as TypedSupabaseClient
    await expect(fetchLoanBalances(client, 'l2')).resolves.toMatchObject({ interestPaid: 10000 })
    expect(from).toHaveBeenCalledWith('loan_balances')
    expect(select).toHaveBeenCalledWith(LOAN_BALANCE_COLUMNS)
    expect(eq).toHaveBeenCalledWith('loan_id', 'l2')
    expect(LOAN_BALANCE_COLUMNS).toContain('principal_outstanding_centavos::text')
  })

  it('fetchLoanQuote: no date → server today; a date is passed through; errors surface', async () => {
    const select = vi.fn(async () => ({ data: [QUOTE], error: null }))
    const rpc = vi.fn(() => ({ select }))
    const client = { rpc } as unknown as TypedSupabaseClient
    await fetchLoanQuote(client, 'l2')
    expect(rpc).toHaveBeenLastCalledWith('loan_quote', { p_loan_id: 'l2' })
    await fetchLoanQuote(client, 'l2', '2028-03-31')
    expect(rpc).toHaveBeenLastCalledWith('loan_quote', { p_loan_id: 'l2', p_as_of: '2028-03-31' })
    expect(select).toHaveBeenCalledWith(LOAN_QUOTE_COLUMNS)

    const failing = {
      rpc: () => ({ select: async () => ({ data: null, error: { message: 'not accessible' } }) }),
    } as unknown as TypedSupabaseClient
    await expect(fetchLoanQuote(failing, 'l2')).rejects.toThrow('not accessible')
    const empty = {
      rpc: () => ({ select: async () => ({ data: [], error: null }) }),
    } as unknown as TypedSupabaseClient
    await expect(fetchLoanQuote(empty, 'l2')).rejects.toThrow(/unavailable/)
  })

  it('fetchLoanStatement orders by posting_seq', async () => {
    const order = vi.fn(async () => ({ data: [LINE], error: null }))
    const eq = vi.fn(() => ({ order }))
    const select = vi.fn(() => ({ eq }))
    const client = { from: () => ({ select }) } as unknown as TypedSupabaseClient
    await expect(fetchLoanStatement(client, 'l2')).resolves.toHaveLength(1)
    expect(select).toHaveBeenCalledWith(LOAN_STATEMENT_COLUMNS)
    expect(order).toHaveBeenCalledWith('posting_seq')
  })

  it('fetchMyLoanTotals sums open loans exactly in bigint, interest from today’s quotes', async () => {
    const other: LoanBalanceRow = { ...BAL, loan_id: 'l3' }
    const inFilter = vi.fn(async () => ({ data: [BAL, other], error: null }))
    const select = vi.fn(() => ({ in: inFilter }))
    const rpc = vi.fn((_fn: string, args: { p_loan_id: string }) => ({
      select: async () => ({ data: [{ ...QUOTE, loan_id: args.p_loan_id }], error: null }),
    }))
    const client = { from: () => ({ select }), rpc } as unknown as TypedSupabaseClient
    await expect(fetchMyLoanTotals(client)).resolves.toEqual({
      activeLoans: 2,
      outstandingPrincipal: 1000000n,
      outstandingInterest: 80000n,
    })
    expect(inFilter).toHaveBeenCalledWith('status', ['active', 'partially_paid', 'overdue'])
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('cache keys nest under the loan-state key (a recorded repayment refreshes them)', () => {
    const prefix = loanStateQueryKey('l2')
    for (const key of [
      loanBalancesQueryKey('l2'),
      loanQuoteQueryKey('l2'),
      loanStatementQueryKey('l2'),
    ]) {
      expect(key.slice(0, prefix.length)).toEqual([...prefix])
    }
  })
})
