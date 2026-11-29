import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { buildPdfModel, buildWorkbookModel, MONEY_FORMAT, type PdfModel } from './export-model'
import {
  EMPTY_FILTERS,
  LOAN_CODE_INVALID,
  buildReportDocument,
  defineReport,
  filterSummary,
  initialFilters,
  validateFilters,
  type ReportDefinition,
  type ReportFilters,
} from './framework'
import {
  ACTIVE_LOANS_NOTICE,
  OUTSTANDING_INTEREST_NOTICE,
  activeLoansReport,
  fullyPaidLoansReport,
  loanApplicationsReport,
  loansReleasedReport,
  makeOverdueLoansReport,
  outstandingInterestReport,
  outstandingPrincipalReport,
  repaymentHistoryReport,
  selfApprovedLoansReport,
} from './loan-reports'
import { ReportPage } from './ReportPage'
import { REPORT_GROUPS, findReport } from './registry'
import { FAKE_TODAY, LOAN_TABLES, fakeLoanQuote, fakeSupabase } from './test-fixtures'

const NOW = new Date('2026-03-20T02:30:00Z') // 20 Mar 2026, Manila
const overdueLoansReport = makeOverdueLoansReport(() => FAKE_TODAY)

const fakeLoans = () => fakeSupabase(LOAN_TABLES, { loan_quote: fakeLoanQuote })

function setup<Row>(definition: ReportDefinition<Row>) {
  const fake = fakeLoans()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ReportPage
          definition={defineReport(definition)}
          getClient={fake.getClient}
          exporters={{ pdf: vi.fn(), excel: vi.fn(), download: vi.fn() }}
          now={() => NOW}
          orgName="Fake Org"
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fake
}

const run = () => fireEvent.click(screen.getByRole('button', { name: 'Run' }))
const totals = () => screen.findByLabelText('Totals')
const table = (name: string) => screen.findByRole('table', { name })

async function chooseMember(name: string, id: string) {
  const member = screen.getByLabelText('Member')
  await within(member).findByRole('option', { name })
  fireEvent.change(member, { target: { value: id } })
}

async function exportModels<Row>(def: ReportDefinition<Row>, filters: ReportFilters) {
  const rows = await def.fetch(filters, fakeLoans().getClient)
  const doc = buildReportDocument(def, rows, { orgName: 'Fake Org', filters, generatedAt: NOW })
  return { rows, doc, pdf: buildPdfModel(doc), xlsx: buildWorkbookModel(doc) }
}

/** The PDF cell under `header` in the totals row / each body row. */
const footOf = (pdf: PdfModel, header: string) => pdf.foot?.[pdf.head.indexOf(header)]
const columnOf = (pdf: PdfModel, header: string) =>
  (pdf.groups[0]?.body ?? []).map((r) => r[pdf.head.indexOf(header)])

const ALL: ReportFilters = { ...EMPTY_FILTERS }

describe('registry', () => {
  it('lists the nine loan reports (spec M8 + D18), each with a description and a page', () => {
    const loans = REPORT_GROUPS.find((g) => g.label === 'Loans')
    expect(loans?.reports.map((r) => r.title)).toEqual([
      'Loan Applications',
      'Loans Released',
      'Active Loans',
      'Fully Paid Loans',
      'Overdue Loans',
      'Outstanding Principal',
      'Outstanding Interest',
      'Repayment History',
      'Self-Approved Loans',
    ])
    for (const r of loans?.reports ?? []) {
      expect(r.description.length).toBeGreaterThan(20)
      expect(findReport(r.id)).toBe(r)
    }
  })
})

describe('Loan Applications', () => {
  it('review-status filter + member filter; requested totals; admin flag and remarks', async () => {
    const fake = setup(loanApplicationsReport)
    await chooseMember('M-000004 · Fake Dina Admin', 'mem-dina')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Rejected' }))
    run()
    const t = await totals()
    expect(t).toHaveTextContent('Applications: 1 (pending 0, approved 0, rejected 1)')
    expect(t).toHaveTextContent('Requested amount₱3,000.00')
    const tbl = await table('Loan Applications')
    expect(within(tbl).getByText('Fake: one loan at a time')).toBeInTheDocument()
    expect(within(tbl).getByText('Self-reviewed')).toBeInTheDocument()
    expect(within(tbl).getByText('Fake Dina Admin (M-000004)')).toBeInTheDocument()
    expect(fake.opsOf('loan_details')[0]).toContainEqual(['eq', 'member_id', 'mem-dina'])
    expect(screen.getByTestId('report-header')).toHaveTextContent('Review status: Rejected')
  })

  it('export model: submitted-date range, every application, exact requested total', async () => {
    const { pdf } = await exportModels(loanApplicationsReport, {
      ...ALL,
      preset: 'custom',
      from: '2026-01-01',
      to: '2026-03-31',
    })
    expect(columnOf(pdf, 'Application ID')).toEqual([
      'LA-000002',
      'LA-000003',
      'LA-000004',
      'LA-000005',
    ])
    expect(columnOf(pdf, 'Submitted by admin')).toEqual(['Yes', 'No', 'No', 'Yes'])
    expect(columnOf(pdf, 'Review status')).toEqual(['Approved', 'Approved', 'Rejected', 'Pending'])
    expect(columnOf(pdf, 'Term')).toEqual(['1 month', '2 months', '6 months', '2 months'])
    // 5,000 + 2,000 + 3,000 + 1,500
    expect(footOf(pdf, 'Requested amount (PHP)')).toBe('11,500.00')
    expect(pdf.foot?.[0]).toBe('Applications: 4 (pending 1, approved 2, rejected 1)')
  })
})

describe('Loans Released', () => {
  it('release-date range reaches the query; fund, convention, flags', async () => {
    const fake = setup(loansReleasedReport)
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-03-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-31' } })
    run()
    const t = await totals()
    expect(t).toHaveTextContent('Loans released: 1')
    expect(t).toHaveTextContent('Principal₱2,000.00')
    const tbl = await table('Loans Released')
    expect(within(tbl).getByText('Fake Vault')).toBeInTheDocument()
    expect(within(tbl).getByText('5%')).toBeInTheDocument()
    const ops = fake.opsOf('loan_details')[0]
    expect(ops).toContainEqual(['gte', 'loan_date', '2026-03-01'])
    expect(ops).toContainEqual(['lte', 'loan_date', '2026-03-31'])
  })

  it('export model: all released loans with released-by and D18 columns', async () => {
    const { pdf, xlsx } = await exportModels(loansReleasedReport, ALL)
    expect(columnOf(pdf, 'Loan ID')).toEqual(['LN-000001', 'LN-000002', 'LN-000003'])
    expect(columnOf(pdf, 'Fund location')).toEqual(['Fake Vault', 'Fake Bank', 'Fake Vault'])
    expect(columnOf(pdf, 'Self-Approved')).toEqual(['—', '—', 'Yes'])
    expect(columnOf(pdf, 'Self-Released')).toEqual(['—', '—', 'Yes'])
    expect(columnOf(pdf, 'Released by')).toEqual(Array(3).fill('Fake Dina Admin (M-000004)'))
    expect(columnOf(pdf, 'Day-count convention')[0]).toBe(
      'Monthly rate ÷ days in that month (default)',
    )
    expect(footOf(pdf, 'Principal (PHP)')).toBe('17,000.00')
    expect(xlsx.totals?.[pdf.head.indexOf('Principal (PHP)')]).toEqual({
      kind: 'number',
      value: 17000,
      numFmt: MONEY_FORMAT,
      bold: true,
    })
  })
})

describe('Active Loans', () => {
  it('as of today: paid figures from loan_balances, owed figures from loan_quote', async () => {
    const fake = setup(activeLoansReport)
    run()
    const t = await totals()
    // LN-000001 + LN-000003: principal 12,000.00; interest paid 300.00 (excluded from unpaid);
    // unpaid 1,006.45 + 61.29 = 1,067.74; total outstanding 12,000 + 1,067.74 = 13,067.74.
    expect(t).toHaveTextContent('Active loans: 2')
    expect(t).toHaveTextContent('Principal₱12,000.00')
    expect(t).toHaveTextContent('Interest paid₱300.00')
    expect(t).toHaveTextContent('Outstanding principal₱12,000.00')
    expect(t).toHaveTextContent('Unpaid interest (to date)₱1,067.74')
    expect(t).toHaveTextContent('Total outstanding₱13,067.74')
    expect(screen.getByTestId('report-header')).toHaveTextContent(ACTIVE_LOANS_NOTICE)
    expect(fake.rpcCalls.map(([name]) => name)).toEqual(['loan_quote', 'loan_quote'])
  })

  it('export model: per-loan rows with next reminder; status filter narrows', async () => {
    const { pdf } = await exportModels(activeLoansReport, { ...ALL, statuses: ['overdue'] })
    expect(columnOf(pdf, 'Loan ID')).toEqual(['LN-000001'])
    expect(columnOf(pdf, 'Unpaid interest (to date) (PHP)')).toEqual(['1,006.45'])
    expect(columnOf(pdf, 'Total outstanding (PHP)')).toEqual(['11,006.45'])
    expect(columnOf(pdf, 'Next reminder')).toEqual(['Apr 1, 2026'])
    expect(footOf(pdf, 'Interest paid (PHP)')).toBe('300.00')
  })
})

describe('Fully Paid Loans', () => {
  it('payoff-date range reaches loan_balances; totals of principal and interest paid', async () => {
    const fake = setup(fullyPaidLoansReport)
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-02-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-02-28' } })
    run()
    const t = await totals()
    expect(t).toHaveTextContent('Fully paid loans: 1')
    expect(t).toHaveTextContent('Principal paid₱5,000.00')
    expect(t).toHaveTextContent('Interest paid₱257.78')
    expect(t).toHaveTextContent('Total paid₱5,257.78')
    expect(fake.opsOf('loan_balances')[0]).toContainEqual(['gte', 'last_posted_on', '2026-02-01'])
  })

  it('export model: a range without payoffs is empty', async () => {
    const { pdf } = await exportModels(fullyPaidLoansReport, {
      ...ALL,
      preset: 'custom',
      from: '2026-03-01',
      to: '2026-03-31',
    })
    expect(pdf.groups[0]?.body).toEqual([])
    expect(footOf(pdf, 'Interest paid (PHP)')).toBe('0.00')
    const all = await exportModels(fullyPaidLoansReport, ALL)
    expect(columnOf(all.pdf, 'Paid off on')).toEqual(['Feb 10, 2026'])
    expect(footOf(all.pdf, 'Principal (PHP)')).toBe('5,000.00')
  })
})

describe('Overdue Loans (D19)', () => {
  it('missed reminder #2 with shortfall and days overdue', async () => {
    setup(overdueLoansReport)
    run()
    const tbl = await table('Overdue Loans')
    expect(await within(tbl).findByText('Missed reminder #2')).toBeInTheDocument()
    const t = await totals()
    expect(t).toHaveTextContent('Overdue loans: 1')
    expect(t).toHaveTextContent('Interest obligation₱1,000.00')
    expect(t).toHaveTextContent('Interest paid by grace₱300.00')
    expect(t).toHaveTextContent('Shortfall₱700.00')
  })

  it('export model: obligation, paid by grace, shortfall, days overdue', async () => {
    const { pdf } = await exportModels(overdueLoansReport, ALL)
    expect(columnOf(pdf, 'Loan ID')).toEqual(['LN-000001'])
    expect(columnOf(pdf, 'Interest obligation (PHP)')).toEqual(['1,000.00'])
    expect(columnOf(pdf, 'Interest paid by grace (PHP)')).toEqual(['300.00'])
    expect(columnOf(pdf, 'Shortfall (PHP)')).toEqual(['700.00'])
    expect(columnOf(pdf, 'Needed to be current (PHP)')).toEqual(['700.00'])
    expect(columnOf(pdf, 'Balance at evaluation (PHP)')).toEqual(['10,796.77'])
    expect(columnOf(pdf, 'Days overdue')).toEqual(['14'])
    expect(columnOf(pdf, 'Grace ended')).toEqual(['Mar 6, 2026'])
  })
})

describe('Outstanding Principal', () => {
  it('per loan and in total, open loans only', async () => {
    const fake = setup(outstandingPrincipalReport)
    run()
    const t = await totals()
    expect(t).toHaveTextContent('Open loans: 2')
    expect(t).toHaveTextContent('Outstanding principal₱12,000.00')
    expect(fake.opsOf('loan_balances')[0]).toContainEqual([
      'in',
      'status',
      ['released', 'active', 'partially_paid', 'overdue'],
    ])
  })

  it('export model: member filter', async () => {
    const { pdf } = await exportModels(outstandingPrincipalReport, {
      ...ALL,
      memberId: 'mem-dina',
    })
    expect(columnOf(pdf, 'Loan ID')).toEqual(['LN-000003'])
    expect(footOf(pdf, 'Outstanding principal (PHP)')).toBe('2,000.00')
  })
})

describe('Outstanding Interest', () => {
  it('today: posted unpaid + accrued, never paid interest (same as the dashboard sum)', async () => {
    const fake = setup(outstandingInterestReport)
    run()
    const t = await totals()
    // Posted unpaid 200.00 + 0; accrued 806.45 + 61.29 = 867.74; total 1,067.74.
    expect(t).toHaveTextContent('Posted unpaid₱200.00')
    expect(t).toHaveTextContent('Accrued since last posting₱867.74')
    expect(t).toHaveTextContent('Outstanding interest₱1,067.74')
    expect(screen.getByTestId('report-header')).toHaveTextContent(OUTSTANDING_INTEREST_NOTICE)
    expect(fake.rpcCalls).toEqual([
      ['loan_quote', { p_loan_id: 'ln-1' }],
      ['loan_quote', { p_loan_id: 'ln-3' }],
    ])
  })

  it('as-of date reaches loan_quote; a date before a posting is refused', async () => {
    const fake = setup(outstandingInterestReport)
    fireEvent.change(screen.getByLabelText('Interest accrued to (blank = today)'), {
      target: { value: '2026-02-15' },
    })
    run()
    expect(
      await screen.findByText(/Interest is already posted past 2026-02-15 on LN-000003/),
    ).toBeInTheDocument()
    expect(fake.rpcCalls).toEqual([])
  })

  it('export model as of 31 Mar 2026: 1,183.87 + 96.77 = 1,280.64', async () => {
    const { pdf } = await exportModels(outstandingInterestReport, { ...ALL, asOf: '2026-03-31' })
    expect(columnOf(pdf, 'Outstanding interest (PHP)')).toEqual(['1,183.87', '96.77'])
    expect(footOf(pdf, 'Outstanding interest (PHP)')).toBe('1,280.64')
    expect(pdf.headerLines).toContain('Interest accrued to (blank = today): Mar 31, 2026')
  })
})

describe('Repayment History', () => {
  it('loan ID + date filters reach loan_statement; interest/principal split', async () => {
    const fake = setup(repaymentHistoryReport)
    fireEvent.change(screen.getByLabelText('Loan ID'), { target: { value: ' ln-000002 ' } })
    run()
    const t = await totals()
    expect(t).toHaveTextContent('Repayments: 1')
    expect(t).toHaveTextContent('Interest paid₱257.78')
    expect(t).toHaveTextContent('Principal paid₱5,000.00')
    expect(fake.opsOf('loan_statement')[0]).toContainEqual(['eq', 'loan_code', 'LN-000002'])
    expect(screen.getByTestId('report-header')).toHaveTextContent('Loan ID: LN-000002')
  })

  it('rejects a malformed loan ID', async () => {
    const fake = setup(repaymentHistoryReport)
    fireEvent.change(screen.getByLabelText('Loan ID'), { target: { value: 'LN-12' } })
    run()
    expect(await screen.findByRole('alert')).toHaveTextContent(LOAN_CODE_INVALID)
    expect(fake.opsOf('loan_statement')).toEqual([])
  })

  it('export model: partial interest payment and payoff rows, unpaid/principal after', async () => {
    const { pdf } = await exportModels(repaymentHistoryReport, ALL)
    expect(columnOf(pdf, 'Repayment ID')).toEqual(['RP-000001', 'RP-000002'])
    expect(columnOf(pdf, 'Interest paid (PHP)')).toEqual(['300.00', '257.78'])
    expect(columnOf(pdf, 'Principal paid (PHP)')).toEqual(['0.00', '5,000.00'])
    expect(columnOf(pdf, 'Unpaid interest after (PHP)')).toEqual(['200.00', '0.00'])
    expect(columnOf(pdf, 'Principal after (PHP)')).toEqual(['10,000.00', '0.00'])
    expect(columnOf(pdf, 'Borrower')).toEqual(['Fake Ana Reyes', 'Fake Ben Cruz'])
    expect(footOf(pdf, 'Amount (PHP)')).toBe('5,557.78')
    expect(pdf.headerLines).toContain('Loan ID: All loans')
  })
})

describe('Self-Approved Loans (D18)', () => {
  it('lists flagged loans only, status-aware label, approver / releaser', async () => {
    const fake = setup(selfApprovedLoansReport)
    run()
    const t = await totals()
    expect(t).toHaveTextContent(
      'Flagged loans: 2 (self-approved 1, self-reviewed 1, self-released 1)',
    )
    const tbl = await table('Self-Approved Loans')
    expect(within(tbl).getByText('Self-Approved Loan · Self-Released Loan')).toBeInTheDocument()
    expect(within(tbl).getByText('Self-reviewed')).toBeInTheDocument()
    expect(within(tbl).queryByText('LN-000001')).not.toBeInTheDocument()
    expect(fake.opsOf('loan_details')[0]).toContainEqual([
      'or',
      'self_approved.is.true,self_released.is.true',
    ])
  })

  it('export model: dates and the review notice', async () => {
    const { pdf } = await exportModels(selfApprovedLoansReport, ALL)
    expect(columnOf(pdf, 'Loan ID')).toEqual(['LN-000003', 'LN-000004'])
    expect(columnOf(pdf, 'Reviewed')).toEqual(['Feb 27, 2026', 'Mar 3, 2026'])
    expect(columnOf(pdf, 'Released')).toEqual(['Mar 1, 2026', '—'])
    expect(columnOf(pdf, 'Released by')).toEqual(['Fake Dina Admin (M-000004)', '—'])
    // S37 fix: requested amounts and approved principal are separate columns and totals.
    expect(columnOf(pdf, 'Requested amount (PHP)')).toEqual(['2,000.00', '3,000.00'])
    expect(columnOf(pdf, 'Approved principal (PHP)')).toEqual(['2,000.00', '—'])
    expect(footOf(pdf, 'Requested amount (PHP)')).toBe('5,000.00')
    expect(footOf(pdf, 'Approved principal (PHP)')).toBe('2,000.00')
    expect(pdf.head).not.toContain('Principal / requested (PHP)')
    expect(pdf.headerLines.some((l) => l.startsWith('Note: D18'))).toBe(true)
  })
})

describe('framework loan filter', () => {
  it('initial, validation and summary', () => {
    const schema = repaymentHistoryReport.filters
    const f = initialFilters(schema, NOW)
    expect(f.loanCode).toBeNull()
    expect(validateFilters({ ...f, loanCode: 'ln-000001' }, schema)).toBeNull()
    expect(validateFilters({ ...f, loanCode: 'X' }, schema)).toBe(LOAN_CODE_INVALID)
    expect(validateFilters({ ...f, loanCode: 'X' }, {})).toBeNull()
    expect(filterSummary(repaymentHistoryReport, { ...f, loanCode: 'ln-000001' })).toContain(
      'Loan ID: LN-000001',
    )
  })
})
