import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { buildPdfModel, buildWorkbookModel, MONEY_FORMAT, type PdfModel } from './export-model'
import {
  EMPTY_FILTERS,
  buildReportDocument,
  defineReport,
  filterSummary,
  initialFilters,
  type ReportDefinition,
  type ReportFilters,
} from './framework'
import { FINANCE_RPCS, FINANCE_TABLES } from './finance-fixtures'
import {
  cashPositionReport,
  collectionRows,
  collectionSummaryReport,
  financialTransactionsReport,
  fundLocationSummaryReport,
  fundSummaryRows,
  incomeExpenseRows,
  incomeExpensesReport,
  toCategoryLine,
} from './finance-reports'
import { ReportPage } from './ReportPage'
import { REPORT_GROUPS, findReport } from './registry'
import { fakeSupabase } from './test-fixtures'

const NOW = new Date('2026-03-20T02:30:00Z')
const fakeFinance = () => fakeSupabase(FINANCE_TABLES, FINANCE_RPCS)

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

const run = () => fireEvent.click(screen.getByRole('button', { name: 'Run' }))
const JAN_FEB: ReportFilters = {
  ...EMPTY_FILTERS,
  preset: 'custom',
  from: '2026-01-01',
  to: '2026-02-28',
}

async function exportModels<Row>(def: ReportDefinition<Row>, filters: ReportFilters) {
  const rows = await def.fetch(filters, fakeFinance().getClient)
  const doc = buildReportDocument(def, rows, { orgName: 'Fake Org', filters, generatedAt: NOW })
  return { rows, doc, pdf: buildPdfModel(doc), xlsx: buildWorkbookModel(doc) }
}

const col = (pdf: PdfModel, header: string) =>
  (pdf.groups[0]?.body ?? []).map((r) => r[pdf.head.indexOf(header)])
const foot = (pdf: PdfModel, header: string) => pdf.foot?.[pdf.head.indexOf(header)]

describe('registry (S37)', () => {
  it('registers the Financial and Profit Sharing groups', () => {
    expect(REPORT_GROUPS.find((g) => g.label === 'Financial')?.reports.map((r) => r.title)).toEqual(
      [
        'Cash Position',
        'Fund Location Summary',
        'Financial Transactions',
        'Income and Expenses',
        'Collection Summary',
      ],
    )
    expect(
      REPORT_GROUPS.find((g) => g.label === 'Profit Sharing')?.reports.map((r) => r.title),
    ).toEqual([
      'Annual Profit Summary',
      'Member Profit Distribution',
      'Reserve Allocation',
      'Annual Financial Report',
    ])
    expect(findReport('cash-position')?.title).toBe('Cash Position')
    expect(findReport('annual-financial-report')?.sheetPerGroup).toBe(true)
  })
})

describe('Cash Position', () => {
  it('balances per fund location via account_balance_as_of, by type, total available funds', async () => {
    const asOf: ReportFilters = { ...EMPTY_FILTERS, asOf: '2026-02-28' }
    const { pdf } = await exportModels(cashPositionReport, asOf)
    // Inactive Fake GCash holds nothing → not listed. Pending t6 / rejected t7 have no effect.
    expect(col(pdf, 'Fund location')).toEqual(['Fake Bank', 'Fake Cash Box'])
    expect(col(pdf, 'Balance (PHP)')).toEqual(['3,250.00', '8,800.00'])
    expect(foot(pdf, 'Cash (PHP)')).toBe('8,800.00')
    expect(foot(pdf, 'Bank (PHP)')).toBe('3,250.00')
    expect(foot(pdf, 'E-wallet (PHP)')).toBe('0.00')
    expect(foot(pdf, 'Balance (PHP)')).toBe('12,050.00')
    expect(pdf.foot?.[0]).toBe('Total available funds')
  })

  it('calls account_balance_as_of with the chosen as-of date', async () => {
    const fake = setup(cashPositionReport)
    fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-03-20' } })
    run()
    const totals = await screen.findByLabelText('Totals')
    expect(totals).toHaveTextContent('₱12,080.00')
    expect(fake.rpcCalls).toContainEqual([
      'account_balance_as_of',
      { p_account_id: 'acc-cash', p_as_of: '2026-03-20' },
    ])
  })
})

describe('Fund Location Summary', () => {
  it('opening + inflows − outflows = closing per fund location, by transaction type', async () => {
    const { pdf, xlsx } = await exportModels(fundLocationSummaryReport, JAN_FEB)
    expect(col(pdf, 'Line')).toEqual([
      'Opening balance',
      'Fund transfer',
      'Loan repayment',
      'Closing balance',
      'Opening balance',
      'Cash receipt',
      'Cash disbursement',
      'Deposit',
      'Fund transfer',
      'Reversal',
      'Closing balance',
    ])
    expect(col(pdf, 'Balance (PHP)')).toEqual([
      '0.00',
      '—',
      '—',
      '3,250.00',
      '2,000.00',
      '—',
      '—',
      '—',
      '—',
      '—',
      '8,800.00',
    ])
    expect(col(pdf, 'Inflows (PHP)')).toEqual([
      '—',
      '3,000.00',
      '250.00',
      '—',
      '—',
      '500.00',
      '0.00',
      '10,000.00',
      '0.00',
      '0.00',
      '—',
    ])
    expect(foot(pdf, 'Inflows (PHP)')).toBe('13,750.00')
    expect(foot(pdf, 'Outflows (PHP)')).toBe('3,700.00')
    expect(xlsx.totals?.[2]).toEqual({
      kind: 'number',
      value: 13750,
      numFmt: MONEY_FORMAT,
      bold: true,
    })
  })

  it('refuses rows whose identity does not reconcile', () => {
    const acc = { id: 'a', name: 'A', type: 'cash' as const, institution: null, isActive: true }
    const movements = [
      { accountId: 'a', txnType: 'deposit' as const, direction: 'in' as const, amount: 100n },
    ]
    expect(() =>
      fundSummaryRows([acc], new Map([['a', 0n]]), new Map([['a', 99n]]), movements),
    ).toThrow(/does not equal the closing balance/)
    const ok = fundSummaryRows([acc], new Map([['a', 0n]]), new Map([['a', 100n]]), movements)
    expect(ok.map((r) => r.balance)).toEqual([0n, null, 100n])
  })
})

describe('Financial Transactions', () => {
  it('M6 fields, reversal links, rejection, approved-only totals', async () => {
    const { pdf } = await exportModels(financialTransactionsReport, JAN_FEB)
    expect(col(pdf, 'Transaction ID')).toEqual([
      'TX-000001',
      'TX-000002',
      'TX-000003',
      'TX-000004',
      'TX-000005',
      'TX-000006',
      'TX-000007',
      'TX-000008',
      'TX-000009',
    ])
    expect(col(pdf, 'Reverses')[7]).toBe('TX-000002')
    expect(col(pdf, 'Reversed by')[1]).toBe('TX-000008')
    expect(col(pdf, 'Approval status')[5]).toBe('Pending')
    expect(col(pdf, 'Rejection reason')[6]).toBe('Fake: duplicate')
    expect(col(pdf, 'Recorded by')[0]).toBe('Fake Dina Admin (M-000004)')
    expect(col(pdf, 'Fund location')[3]).toBe('Fake Bank')
    expect(col(pdf, 'Category')[1]).toBe('Fee')
    expect(col(pdf, 'Reference No.')[1]).toBe('OR-1')
    // Pending t6 (100.00) and rejected t7 (70.00) are listed but never totalled.
    expect(foot(pdf, 'Approved in (PHP)')).toBe('13,750.00')
    expect(foot(pdf, 'Approved out (PHP)')).toBe('3,700.00')
    expect(pdf.foot?.[0]).toBe('Transactions: 9')
  })

  it('flags D22 late-posted transactions', async () => {
    const { pdf } = await exportModels(financialTransactionsReport, EMPTY_FILTERS)
    const codes = col(pdf, 'Transaction ID')
    expect(col(pdf, 'Late-posted')[codes.indexOf('TX-000010')]).toBe(
      'Late-Posted Transaction (PP-2025, flagged for review)',
    )
    expect(col(pdf, 'Late-posted')[codes.indexOf('TX-000001')]).toBe('—')
  })

  it('type / fund location / category / status filters reach the query', async () => {
    const fake = setup(financialTransactionsReport)
    const account = screen.getByLabelText('Fund location')
    await within(account).findByRole('option', { name: 'Fake Bank' })
    fireEvent.change(account, { target: { value: 'acc-bank' } })
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'receipt' } })
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'fee' } })
    fireEvent.click(screen.getByLabelText('Approved'))
    run()
    const table = await screen.findByRole('table', { name: 'Financial Transactions' })
    expect(await within(table).findByText('TX-000011')).toBeInTheDocument()
    expect(within(table).queryByText('TX-000002')).not.toBeInTheDocument()
    const ops = fake.opsOf('financial_transactions')[0]
    expect(ops).toContainEqual(['eq', 'txn_type', 'receipt'])
    expect(ops).toContainEqual(['eq', 'account_id', 'acc-bank'])
    expect(ops).toContainEqual(['eq', 'category', 'fee'])
    expect(ops).toContainEqual(['in', 'approval_status', ['approved']])
    expect(screen.getByLabelText('Filters applied')).toHaveTextContent('Fund location: Fake Bank')
  })

  it('filter summary lists the choice filters', () => {
    const f = initialFilters(financialTransactionsReport.filters, NOW)
    expect(f.choices).toEqual({ type: null, account: null, category: null })
    const lines = filterSummary(financialTransactionsReport, {
      ...f,
      choices: { type: { value: 'receipt', label: 'Cash receipt' } },
    })
    expect(lines).toContain('Type: Cash receipt')
    expect(lines).toContain('Fund location: All fund locations')
  })
})

describe('Income and Expenses', () => {
  it('categories via income_expense_summary + interest from allocations; net = income − expenses', async () => {
    const fake = fakeFinance()
    const rows = await incomeExpensesReport.fetch(JAN_FEB, fake.getClient)
    const doc = buildReportDocument(incomeExpensesReport, rows, {
      orgName: 'Fake Org',
      filters: JAN_FEB,
      generatedAt: NOW,
    })
    const pdf = buildPdfModel(doc)
    expect(col(pdf, 'Category')).toEqual([
      'Loan interest (from repayment allocations)',
      'Fee',
      'Penalty',
      'Other income',
      'Total income',
      'Operating expense',
      'Bank charge',
      'Other expense',
      'Total expenses',
      'Net income (income − expenses)',
    ])
    expect(col(pdf, 'Net (PHP)')).toEqual([
      '50.00',
      '0.00',
      '0.00',
      '0.00',
      '50.00',
      '200.00',
      '0.00',
      '0.00',
      '200.00',
      '-150.00',
    ])
    expect(col(pdf, 'Reversed (PHP)')[1]).toBe('500.00')
    expect(fake.rpcCalls).toContainEqual([
      'income_expense_summary',
      { p_from: '2026-01-01', p_to: '2026-02-28' },
    ])
    // No transfer appears anywhere in the statement.
    expect(col(pdf, 'Category').join()).not.toMatch(/transfer/i)
  })

  it('net identity and the approved − reversed check', () => {
    const rows = incomeExpenseRows(
      [
        toCategoryLine({
          kind: 'income',
          category: 'fee',
          approved_centavos: '700',
          reversed_centavos: '200',
          net_centavos: '500',
          approved_count: 2,
          reversed_count: 1,
        }),
        toCategoryLine({
          kind: 'expense',
          category: 'bank_charge',
          approved_centavos: '301',
          reversed_centavos: '0',
          net_centavos: '301',
          approved_count: 1,
          reversed_count: 0,
        }),
      ],
      { amount: 1n, count: 1 },
    )
    expect(rows.at(-1)?.net).toBe(501n - 301n)
    expect(() =>
      toCategoryLine({
        kind: 'income',
        category: 'fee',
        approved_centavos: '700',
        reversed_centavos: '200',
        net_centavos: '501',
        approved_count: 1,
        reversed_count: 1,
      }),
    ).toThrow(/approved − reversed/)
  })
})

describe('Collection Summary', () => {
  it('verified contributions + repayments split interest / principal, by month; credits excluded', async () => {
    const fake = fakeFinance()
    const rows = await collectionSummaryReport.fetch(JAN_FEB, fake.getClient)
    const doc = buildReportDocument(collectionSummaryReport, rows, {
      orgName: 'Fake Org',
      filters: JAN_FEB,
      generatedAt: NOW,
    })
    const pdf = buildPdfModel(doc)
    expect(col(pdf, 'Month')).toEqual(['Jan 2026', 'Feb 2026'])
    expect(col(pdf, 'Contributions (PHP)')).toEqual(['1,000.00', '-500.00'])
    expect(col(pdf, 'Total collections (PHP)')).toEqual(['1,000.00', '-250.00'])
    expect(foot(pdf, 'Contributions (PHP)')).toBe('500.00')
    expect(foot(pdf, 'Repayments – interest (PHP)')).toBe('50.00')
    expect(foot(pdf, 'Repayments – principal (PHP)')).toBe('200.00')
    expect(foot(pdf, 'Repayments (PHP)')).toBe('250.00')
    expect(foot(pdf, 'Total collections (PHP)')).toBe('750.00')
    expect(fake.queries.map((q) => q.table)).not.toContain('profit_share_credits')
    const contribOps = fake.opsOf('contribution_details')[0]
    expect(contribOps).toContainEqual(['eq', 'status', 'verified'])
    expect(contribOps).toContainEqual(['eq', 'kind', 'contribution'])
  })

  it('refuses a repayment whose split does not add up', () => {
    expect(() =>
      collectionRows([], [{ date: '2026-01-01', amount: 10n, interest: 3n, principal: 6n }]),
    ).toThrow(/interest \+ principal/)
  })
})
