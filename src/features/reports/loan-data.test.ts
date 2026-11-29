import { describe, expect, it } from 'vitest'
import type { LoanBalanceRow } from '@/features/loans/balances'
import {
  activeLoanRow,
  asOfBeforePostingError,
  fetchAdminLabels,
  fetchLatestEvaluations,
  fetchQuotesMap,
  fetchReleaseFunds,
  fetchReportLoans,
  overdueLoanRow,
  reviewStatusOf,
  selfFlagsText,
  toBalancesBig,
  toOverdueEvaluation,
  toReportLoan,
  toRepaymentHistoryRow,
  type OverdueEvaluationRow,
  type ReportLoanRow,
  type ReportStatementRow,
} from './loan-data'
import { LOAN_TABLES, fakeLoanQuote, fakeSupabase } from './test-fixtures'

const loanRow = (id: string) =>
  LOAN_TABLES.loan_details.find((l) => l.id === id) as unknown as ReportLoanRow
const balanceRow = (id: string) =>
  LOAN_TABLES.loan_balances.find((b) => b.loan_id === id) as unknown as LoanBalanceRow
const statementRow = (id: string) =>
  LOAN_TABLES.loan_statement.find((s) => s.repayment_id === id) as unknown as ReportStatementRow
const evaluationRow = (id: number) =>
  LOAN_TABLES.loan_overdue_evaluations.find((e) => e.id === id) as unknown as OverdueEvaluationRow

const fake = () => fakeSupabase(LOAN_TABLES, { loan_quote: fakeLoanQuote })

describe('loan_details parsing', () => {
  it('parses exact bigint money and Manila dates', () => {
    const l = toReportLoan(loanRow('ln-1'))
    expect(l.principal).toBe(1_000_000n)
    expect(l.requestedAmount).toBe(1_000_000n)
    // 2025-12-22T03:00Z = 22 Dec 11:00 Manila; 2025-12-20T02:00Z = 20 Dec.
    expect(l.reviewedOn).toBe('2025-12-22')
    expect(l.submittedOn).toBe('2025-12-20')
    expect(toReportLoan(loanRow('ln-4')).principal).toBeNull()
  })

  it('review status: pending / rejected / approved (any later status)', () => {
    expect(reviewStatusOf('pending')).toBe('pending')
    expect(reviewStatusOf('rejected')).toBe('rejected')
    for (const s of ['approved', 'active', 'overdue', 'fully_paid'] as const) {
      expect(reviewStatusOf(s)).toBe('approved')
    }
  })

  it('D18 flags: self-approved, self-reviewed (rejected), self-released, none', () => {
    expect(selfFlagsText(toReportLoan(loanRow('ln-3')))).toBe(
      'Self-Approved Loan · Self-Released Loan',
    )
    expect(selfFlagsText(toReportLoan(loanRow('ln-4')))).toBe('Self-reviewed')
    expect(selfFlagsText({ status: 'active', selfApproved: false, selfReleased: true })).toBe(
      'Self-Released Loan',
    )
    expect(selfFlagsText(toReportLoan(loanRow('ln-1')))).toBeNull()
  })

  it('self-only query asks the server for flagged loans and re-filters in memory', async () => {
    const f = fake()
    const loans = await fetchReportLoans(await f.getClient(), { selfOnly: true })
    expect(loans.map((l) => l.code)).toEqual(['LN-000003', 'LN-000004'])
    expect(f.opsOf('loan_details')[0]).toContainEqual([
      'or',
      'self_approved.is.true,self_released.is.true',
    ])
  })
})

describe('balances and quotes (partial interest payment, payoff)', () => {
  it('LN-000001 after a partial interest payment: paid 300.00, unpaid posted 200.00', () => {
    const b = toBalancesBig(balanceRow('ln-1'))
    expect(b.interestPaid).toBe(30_000n)
    expect(b.unpaidInterestPosted).toBe(20_000n)
    expect(b.principalOutstanding).toBe(1_000_000n)
  })

  it('LN-000002 payoff: principal 5,000.00 + interest 257.78 = 5,257.78', () => {
    const b = toBalancesBig(balanceRow('ln-2'))
    expect(b.principalOutstanding).toBe(0n)
    expect(b.interestPaid).toBe(25_778n)
    expect(b.totalPaid).toBe(525_778n)
    expect(b.lastPostedOn).toBe('2026-02-10')
  })

  it('refuses a balances row that does not reconcile', () => {
    expect(() =>
      toBalancesBig({ ...balanceRow('ln-1'), unpaid_interest_posted_centavos: '50000' }),
    ).toThrow(/unpaid interest/)
  })

  it('active row: unpaid interest = posted unpaid + accrued (1,006.45), never paid interest', async () => {
    const f = fake()
    const client = await f.getClient()
    const loan = toReportLoan(loanRow('ln-1'))
    const quotes = await fetchQuotesMap(client, ['ln-1', 'ln-3'])
    const quote = quotes.get('ln-1')
    if (!quote) throw new Error('missing quote')
    const row = activeLoanRow(loan, toBalancesBig(balanceRow('ln-1')), quote)
    // 200.00 posted unpaid + 806.45 accrued (1 Feb → 20 Mar); the 300.00 paid is excluded.
    expect(row.unpaidInterest).toBe(100_645n)
    expect(row.interestPaid).toBe(30_000n)
    expect(row.totalOutstanding).toBe(1_100_645n)
    expect(row.principalOutstanding).toBe(1_000_000n)
    expect(quotes.get('ln-3')?.interestDue).toBe(6_129n)
    expect(f.rpcCalls).toEqual([
      ['loan_quote', { p_loan_id: 'ln-1' }],
      ['loan_quote', { p_loan_id: 'ln-3' }],
    ])
  })

  it('quotes with an explicit as-of date pass it to loan_quote', async () => {
    const f = fake()
    const quotes = await fetchQuotesMap(await f.getClient(), ['ln-1'], '2026-03-31')
    expect(quotes.get('ln-1')?.interestDue).toBe(118_387n)
    expect(f.rpcCalls).toEqual([['loan_quote', { p_loan_id: 'ln-1', p_as_of: '2026-03-31' }]])
  })

  it('an as-of date before a loan’s last posting is refused with the loan named', () => {
    const loans = [
      { code: 'LN-000001', lastPostedOn: '2026-02-01' },
      { code: 'LN-000003', lastPostedOn: '2026-03-01' },
    ]
    expect(asOfBeforePostingError(null, loans)).toBeNull()
    expect(asOfBeforePostingError('2026-03-01', loans)).toBeNull()
    expect(asOfBeforePostingError('2026-02-15', loans)).toBe(
      'Interest is already posted past 2026-02-15 on LN-000003. ' +
        'Choose an as-of date on or after 2026-03-01.',
    )
  })
})

describe('overdue (D19)', () => {
  it('uses the latest evaluation per loan', async () => {
    const f = fake()
    const map = await fetchLatestEvaluations(await f.getClient(), ['ln-1', 'ln-3'])
    expect(map.get('ln-1')?.id).toBe(5)
    expect(map.get('ln-3')?.result).toBe('not_due')
  })

  it('missed reminder #2: obligation 1,000.00, paid by grace 300.00, shortfall 700.00, 14 days', () => {
    const loan = toReportLoan(loanRow('ln-1'))
    const row = overdueLoanRow(loan, toOverdueEvaluation(evaluationRow(5)), '2026-03-20')
    expect(row).not.toBeNull()
    expect(row?.reasonText).toBe('Missed reminder #2')
    expect(row?.evaluation.obligation).toBe(100_000n)
    expect(row?.evaluation.paidByGrace).toBe(30_000n)
    expect(row?.evaluation.shortfall).toBe(70_000n)
    expect(row?.amountNeeded).toBe(70_000n)
    // grace ended 6 Mar → 20 Mar = 14 days overdue.
    expect(row?.daysOverdue).toBe(14)
  })

  it('maturity: the amount needed is the remaining balance', () => {
    const loan = toReportLoan(loanRow('ln-1'))
    const e = toOverdueEvaluation({
      ...evaluationRow(5),
      reminder_no: 3,
      due_date: '2026-04-01',
      grace_ends_on: '2026-04-06',
      reason: 'maturity',
      balance_centavos: '1150000',
    })
    const row = overdueLoanRow(loan, e, '2026-04-10')
    expect(row?.reason).toBe('maturity')
    expect(row?.reasonText).toMatch(/^Maturity/)
    expect(row?.amountNeeded).toBe(1_150_000n)
    expect(row?.daysOverdue).toBe(4)
  })

  it('a current / not-due evaluation is not an overdue row', () => {
    const loan = toReportLoan(loanRow('ln-3'))
    expect(overdueLoanRow(loan, toOverdueEvaluation(evaluationRow(2)), '2026-03-20')).toBeNull()
    expect(() => toOverdueEvaluation({ ...evaluationRow(5), reason: 'penalty' })).toThrow()
  })
})

describe('repayment history split', () => {
  const member = { code: 'M-000001', name: 'Fake Ana Reyes' }

  it('partial interest payment: 300.00 all interest, 200.00 unpaid after', () => {
    const r = toRepaymentHistoryRow(statementRow('rp-1'), member)
    expect(r.interestPaid).toBe(30_000n)
    expect(r.principalPaid).toBe(0n)
    expect(r.unpaidInterestAfter).toBe(20_000n)
    expect(r.principalAfter).toBe(1_000_000n)
    expect(r.method).toBe('Cash')
  })

  it('payoff: 257.78 interest + 5,000.00 principal, nothing after', () => {
    const r = toRepaymentHistoryRow(statementRow('rp-2'), undefined)
    expect(r.interestPaid + r.principalPaid).toBe(r.amount)
    expect(r.amount).toBe(525_778n)
    expect(r.unpaidInterestAfter).toBe(0n)
    expect(r.principalAfter).toBe(0n)
    expect(r.memberCode).toBe('—')
  })

  it('refuses a split that does not add up to the amount', () => {
    expect(() =>
      toRepaymentHistoryRow({ ...statementRow('rp-1'), principal_paid_centavos: '1' }, member),
    ).toThrow(/amount/)
  })
})

describe('labels and fund locations', () => {
  it('admin labels use the linked member (D18) or a short id', async () => {
    const f = fake()
    const labels = await fetchAdminLabels(await f.getClient(), ['adm-1', null, 'zz-unknown-id'])
    expect(labels.get('adm-1')).toBe('Fake Dina Admin (M-000004)')
    expect(labels.get('zz-unknown-id')).toBe('Admin zz-unkno')
  })

  it('fund location comes from the loan_release ledger row only', async () => {
    const f = fake()
    const funds = await fetchReleaseFunds(await f.getClient(), ['ln-1', 'ln-2'])
    expect(funds.get('ln-1')).toBe('Fake Vault')
    expect(funds.get('ln-2')).toBe('Fake Bank')
    expect(f.opsOf('financial_transactions')[0]).toContainEqual(['eq', 'txn_type', 'loan_release'])
  })
})
