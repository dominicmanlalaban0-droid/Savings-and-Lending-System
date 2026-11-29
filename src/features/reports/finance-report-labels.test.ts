// S32-FIX · S37 report label fixes: Cash Position total vs active-only available funds, and the
// Income & Expenses date filter (it filters by transaction date).
import { describe, expect, it } from 'vitest'
import { buildPdfModel } from './export-model'
import { EMPTY_FILTERS, buildReportDocument, filterSummary, type ReportFilters } from './framework'
import {
  cashPositionReport,
  incomeExpensesReport,
  type CashPositionRow,
  type FundAccount,
} from './finance-reports'

const NOW = new Date('2026-03-20T02:30:00Z')

const account = (id: string, type: FundAccount['type'], isActive: boolean): FundAccount => ({
  id,
  name: `Fake ${id}`,
  type,
  institution: null,
  isActive,
})

describe('Cash Position totals', () => {
  // An inactive fund location that still holds a balance is listed (and counted in the
  // all-accounts total) but is not available funds — as on the admin dashboard.
  const rows: CashPositionRow[] = [
    { account: account('cash', 'cash', true), balance: 880000n },
    { account: account('bank', 'bank', true), balance: 325000n },
    { account: account('old-wallet', 'e_wallet', false), balance: 12345n },
  ]
  const asOf: ReportFilters = { ...EMPTY_FILTERS, asOf: '2026-02-28' }
  const pdf = buildPdfModel(
    buildReportDocument(cashPositionReport, rows, {
      orgName: 'Fake Org',
      filters: asOf,
      generatedAt: NOW,
    }),
  )
  const foot = (header: string) => pdf.foot?.[pdf.head.indexOf(header)]

  it('labels the grand total "Total (all accounts)"', () => {
    expect(pdf.foot?.[0]).toBe('Total (all accounts)')
    expect(foot('Balance (PHP)')).toBe('12,173.45')
  })

  it('adds an "Available funds (active accounts)" subtotal excluding inactive accounts', () => {
    expect(pdf.head).toContain('Available funds (active accounts) (PHP)')
    expect(foot('Available funds (active accounts) (PHP)')).toBe('12,050.00')
    const column = pdf.head.indexOf('Available funds (active accounts) (PHP)')
    const inactive = pdf.groups[0]?.body.find((r) => r[0] === 'Fake old-wallet')
    expect(inactive?.[column]).toBe('—')
  })
})

describe('Income and Expenses date filter', () => {
  it('is labelled "Transaction date"', () => {
    expect(incomeExpensesReport.filters.dateRange).toEqual({ label: 'Transaction date' })
    const lines = filterSummary(incomeExpensesReport, {
      ...EMPTY_FILTERS,
      preset: 'custom',
      from: '2026-01-01',
      to: '2026-02-28',
    })
    expect(lines[0]).toMatch(/^Transaction date: /)
    expect(lines.join('\n')).not.toMatch(/Booking date/)
  })
})
