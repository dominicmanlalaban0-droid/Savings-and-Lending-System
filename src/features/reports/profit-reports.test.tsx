import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { annualFinancialReport, savingsRows } from './annual-report'
import {
  buildPdfModel,
  buildWorkbookModel,
  buildWorkbookSheets,
  type PdfModel,
} from './export-model'
import {
  EMPTY_FILTERS,
  buildReportDocument,
  defineReport,
  validateFilters,
  type ReportDefinition,
  type ReportFilters,
} from './framework'
import { FINANCE_RPCS, FINANCE_TABLES } from './finance-fixtures'
import {
  annualProfitSummaryReport,
  assertSharesSum,
  memberProfitDistributionReport,
  reserveAllocationReport,
} from './profit-reports'
import { ReportPage } from './ReportPage'
import { fakeSupabase } from './test-fixtures'

const NOW = new Date('2026-03-20T02:30:00Z')
const fakeFinance = () => fakeSupabase(FINANCE_TABLES, FINANCE_RPCS)

const ADMIN = 'Fake Dina Admin (M-000004)'
const period = (id: string, label: string): ReportFilters => ({
  ...EMPTY_FILTERS,
  choices: { period: { value: id, label } },
})

async function models<Row>(def: ReportDefinition<Row>, filters: ReportFilters) {
  const rows = await def.fetch(filters, fakeFinance().getClient)
  const doc = buildReportDocument(def, rows, { orgName: 'Fake Org', filters, generatedAt: NOW })
  return { rows, doc, pdf: buildPdfModel(doc) }
}

const col = (pdf: PdfModel, header: string, group = 0) =>
  (pdf.groups[group]?.body ?? []).map((r) => r[pdf.head.indexOf(header)])
const foot = (pdf: PdfModel, header: string) => pdf.foot?.[pdf.head.indexOf(header)]

function setup<Row>(definition: ReportDefinition<Row>) {
  const fake = fakeFinance()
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

describe('Annual Profit Summary', () => {
  it('computed vs approved, override + reason, reserve, distributable, late items, approvals', async () => {
    const { pdf } = await models(annualProfitSummaryReport, EMPTY_FILTERS)
    expect(col(pdf, 'Period')).toEqual(['PP-2024', 'PP-2025', 'PP-2026'])
    expect(col(pdf, 'Computed net profit (PHP)')).toEqual(['5,000.00', '10,000.01', '—'])
    expect(col(pdf, 'Override net profit (PHP)')).toEqual(['4,500.00', '—', '—'])
    expect(col(pdf, 'Override reason')[0]).toBe('Fake: audit adjustment')
    expect(col(pdf, 'Approved net profit (PHP)')).toEqual(['4,500.00', '10,000.01', '—'])
    expect(col(pdf, 'Reserve mode')).toEqual(['Fixed amount', 'Percentage', '—'])
    expect(col(pdf, 'Reserve value')).toEqual(['₱500.00', '10%', '—'])
    expect(col(pdf, 'Reserve amount (PHP)')).toEqual(['500.00', '1,000.00', '—'])
    expect(col(pdf, 'Distributable profit (PHP)')).toEqual(['4,000.00', '9,000.01', '—'])
    expect(col(pdf, 'Status')).toEqual(['Approved – Ready to Post', 'Posted', 'Draft'])
    expect(col(pdf, 'Distribution')).toEqual([
      'Run 2: Approved – Ready to Post',
      'Run 1: Posted',
      '—',
    ])
    expect(col(pdf, 'Late-posted items')[1]).toBe('1: TX-000010 → PP-2026')
    expect(col(pdf, 'Restatement Δ net profit (PHP)')[0]).toBe('-500.00')
    expect(col(pdf, 'Adjustments')[0]).toBe(
      `PA-000001 restatement approved by ${ADMIN} on Mar 1, 2025 (Self-approved)`,
    )
    expect(col(pdf, 'Approvals (D18 flags)')[0]).toBe(
      `Net profit: ${ADMIN} on Jan 10, 2025; Reserve: ${ADMIN} on Jan 11, 2025; ` +
        `Shares (run 2): ${ADMIN} on Jan 21, 2025 (Self-Approved)`,
    )
    expect(col(pdf, 'Approvals (D18 flags)')[1]).toContain(`Posted: ${ADMIN} on Jan 15, 2026`)
    expect(col(pdf, 'Approvals (D18 flags)')[2]).toBe('Not yet approved')
    expect(foot(pdf, 'Approved net profit (PHP)')).toBe('14,500.01')
    expect(foot(pdf, 'Distributable profit (PHP)')).toBe('13,000.01')
    expect(pdf.foot?.[0]).toBe('Periods: 3')
  })
})

describe('Member Profit Distribution', () => {
  it('every D20 column, Σ final shares = distributable, posted credit codes', async () => {
    const { pdf } = await models(memberProfitDistributionReport, period('pp-2025', 'PP-2025'))
    expect(col(pdf, 'Member ID')).toEqual(['M-000001', 'M-000002', 'M-000003', 'M-000004'])
    expect(col(pdf, 'Eligible amount (PHP)')).toEqual(['1,000.00', '1,000.00', '1,000.00', '0.00'])
    expect(col(pdf, 'Total eligible (PHP)')[0]).toBe('3,000.00')
    expect(col(pdf, 'Weight')).toEqual(['33.3333%', '33.3333%', '33.3333%', '0.0000%'])
    expect(col(pdf, 'Net profit (PHP)')[0]).toBe('10,000.01')
    expect(col(pdf, 'Reserve (PHP)')[0]).toBe('1,000.00')
    expect(col(pdf, 'Distributable (PHP)')[0]).toBe('9,000.01')
    expect(col(pdf, 'Calculated share (exact)')[0]).toBe('₱3,000.003333…')
    expect(col(pdf, 'Rounding adjustment (PHP)')).toEqual(['0.01', '0.00', '0.00', '0.00'])
    expect(col(pdf, 'Final share (PHP)')).toEqual(['3,000.01', '3,000.00', '3,000.00', '0.00'])
    expect(foot(pdf, 'Final share (PHP)')).toBe('9,000.01')
    expect(col(pdf, 'Eligibility')).toEqual(['Eligible', 'Eligible', 'Eligible', 'Ineligible'])
    expect(col(pdf, 'Reason')[3]).toBe('not active at cutoff · Admin exclude: Fake: admin request')
    expect(col(pdf, 'Profit-Sharing Credit')).toEqual([
      'PSC-000001',
      'PSC-000002',
      'PSC-000003 (reversed by PSC-000004)',
      '—',
    ])
    expect(pdf.foot?.[0]).toBe('Members: 4 (eligible 3)')
  })

  it('Σ final shares must equal distributable', () => {
    const line = { eligible: true, final: 5n } as Parameters<typeof assertSharesSum>[1][number]
    expect(assertSharesSum({ distributable: 5n }, [line])).toBe(5n)
    expect(() => assertSharesSum({ distributable: 6n }, [line])).toThrow(/distributable/)
  })

  it('requires a period; a period without an approved run is a clear message', async () => {
    expect(validateFilters(EMPTY_FILTERS, memberProfitDistributionReport.filters)).toBe(
      'Choose a profit period for this report.',
    )
    setup(memberProfitDistributionReport)
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a profit period for this report.')
    const select = screen.getByLabelText('Profit period')
    await within(select).findByRole('option', { name: /PP-2026/ })
    fireEvent.change(select, { target: { value: 'pp-2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'PP-2026 has no approved or posted profit-share distribution yet.',
    )
  })
})

describe('Reserve Allocation', () => {
  it('per period mode, value, amount and cumulative reserve', async () => {
    const { pdf } = await models(reserveAllocationReport, EMPTY_FILTERS)
    expect(col(pdf, 'Period')).toEqual(['PP-2024', 'PP-2025'])
    expect(col(pdf, 'Reserve value')).toEqual(['₱500.00', '10%'])
    expect(col(pdf, 'Reserve amount (PHP)')).toEqual(['500.00', '1,000.00'])
    expect(col(pdf, 'Cumulative reserve (PHP)')).toEqual(['500.00', '1,500.00'])
    expect(foot(pdf, 'Reserve amount (PHP)')).toBe('1,500.00')
  })
})

describe('Annual Financial Report', () => {
  it('2026: fund position, income statement, loan portfolio, savings (identities hold)', async () => {
    const { pdf, doc } = await models(annualFinancialReport, period('pp-2026', 'PP-2026'))
    expect(pdf.groups.map((g) => g.title)).toEqual([
      'Fund position',
      'Income and expenses',
      'Loan portfolio',
      'Savings',
      'Profit sharing',
    ])
    const start = 'At period start (PHP)'
    const end = 'Period / at period end (PHP)'
    // Fund position: Fake GCash (inactive, empty) is not listed.
    expect(col(pdf, 'Item', 0)).toEqual([
      'Fake Bank',
      'Fake Cash Box',
      'Total funds',
      'Net change in funds',
    ])
    expect(col(pdf, start, 0)).toEqual(['0.00', '2,000.00', '2,000.00', '—'])
    expect(col(pdf, end, 0)).toEqual(['3,280.00', '8,800.00', '12,080.00', '10,080.00'])
    // Income statement: net = income − expenses.
    expect(col(pdf, end, 1)).toEqual([
      '60.00',
      '30.00',
      '0.00',
      '0.00',
      '90.00',
      '200.00',
      '0.00',
      '0.00',
      '200.00',
      '-110.00',
      '—',
    ])
    expect(col(pdf, 'Detail', 1).at(-1)).toBe('Not yet approved')
    // Loans: 900.00 + 500.00 released − 200.00 repaid = 1,200.00 outstanding.
    expect(col(pdf, end, 2)).toEqual(['500.00', '200.00', '60.00', '1,200.00'])
    expect(col(pdf, start, 2)[3]).toBe('900.00')
    expect(col(pdf, 'Count', 2)).toEqual(['1', '2', '—', '2'])
    // Savings: 2,000.00 + 500.00 − 300.00 + 6,000.01 = 8,200.01 (pending c4 never counted).
    expect(col(pdf, end, 3)).toEqual(['500.00', '300.00', '6,000.01', '8,200.01'])
    expect(col(pdf, start, 3)[3]).toBe('2,000.00')
    expect(col(pdf, 'Detail', 4)).toEqual(['—', 'Not yet approved', '—', 'Not yet calculated', '—'])
    expect(col(pdf, end, 4)).toEqual(['—', '—', '—', '—', '0.00'])
    // Excel: one sheet per section.
    const sheets = buildWorkbookSheets(doc)
    expect(sheets.map((s) => s.sheetName)).toEqual([
      'Fund position',
      'Income and expenses',
      'Loan portfolio',
      'Savings',
      'Profit sharing',
    ])
    expect(sheets[0]?.rows).toHaveLength(4)
    expect(sheets[0]?.headerRows).toContain('Fund position')
    expect(sheets[0]?.headerRows).toContain('Profit period: PP-2026')
    // Single-sheet reports keep one sheet.
    expect(buildWorkbookSheets({ ...doc, sheetPerGroup: false })).toEqual([
      buildWorkbookModel({ ...doc, sheetPerGroup: false }),
    ])
  })

  it('2025: profit-sharing section from the approved period, run and posted credits', async () => {
    const { pdf } = await models(annualFinancialReport, period('pp-2025', 'PP-2025'))
    const end = 'Period / at period end (PHP)'
    expect(col(pdf, 'Item', 4)).toEqual([
      'Approved net profit',
      'Reserve allocation',
      'Distributable profit',
      'Total member distribution (Σ final shares)',
      'Profit-Sharing Credits posted (net of reversals)',
    ])
    expect(col(pdf, end, 4)).toEqual(['10,000.01', '1,000.00', '9,000.01', '9,000.01', '6,000.01'])
    expect(col(pdf, 'Detail', 4)).toEqual(['—', 'Percentage: 10%', '—', 'Run 1: Posted', '—'])
    expect(col(pdf, 'Count', 4)).toEqual(['—', '—', '—', '3', '3'])
    expect(col(pdf, end, 1).at(-1)).toBe('10,000.01')
    expect(col(pdf, end, 0)).toEqual(['0.00', '2,000.00', '2,000.00', '2,000.00'])
    expect(col(pdf, end, 2)).toEqual(['1,000.00', '100.00', '20.00', '900.00'])
  })

  it('savings rows: a contribution in the period moves the closing balance only', () => {
    const e = {
      id: 'x',
      code: 'X',
      memberId: 'm',
      kind: 'contribution' as const,
      date: '2026-01-02',
      at: '2026-01-02T00:00:00Z',
      amount: 5n,
      reversesId: null,
      method: null,
      fundLocation: null,
      split: null,
    }
    const rows = savingsRows([e], '2026-01-01', '2026-12-31')
    expect(rows.at(-1)?.amount).toBe(5n)
    expect(rows.at(-1)?.opening).toBe(0n)
  })
})
