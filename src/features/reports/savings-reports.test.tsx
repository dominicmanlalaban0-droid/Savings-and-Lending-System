import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { buildPdfModel, buildWorkbookModel, MONEY_FORMAT } from './export-model'
import {
  EMPTY_FILTERS,
  MEMBER_REQUIRED,
  buildReportDocument,
  defineReport,
  type AnyReportDefinition,
  type ReportDefinition,
  type ReportFilters,
} from './framework'
import { ReportPage } from './ReportPage'
import { REPORT_GROUPS } from './registry'
import {
  PENDING_NOTICE,
  annualContributionsReport,
  contributionHistoryReport,
  contributionScheduleStatusReport,
  monthlyContributionsReport,
  pendingContributionsReport,
  totalContributionsReport,
} from './savings-reports'
import { SAVINGS_TABLES, fakeSupabase } from './test-fixtures'

const NOW = new Date('2026-11-29T02:30:00Z') // 29 Nov 2026, Manila

const PENDING_ROWS = [
  {
    id: 'p1',
    submission_code: 'PS-000001',
    member_id: 'mem-ana',
    amount_centavos: '25000',
    paid_on: '2026-11-20',
    payment_method: 'e_wallet',
    reference_no: 'GC-123',
    submitted_at: '2026-11-20T03:00:00Z',
    status: 'pending',
    member: { member_code: 'M-000001', full_name: 'Fake Ana Reyes' },
  },
  {
    id: 'p2',
    submission_code: 'PS-000002',
    member_id: 'mem-ben',
    amount_centavos: '99900',
    paid_on: '2026-11-21',
    payment_method: 'cash',
    reference_no: null,
    submitted_at: '2026-11-21T03:00:00Z',
    status: 'verified',
    member: { member_code: 'M-000002', full_name: 'Fake Ben Cruz' },
  },
]

const item = (id: string, member: string, due: string, alloc: string, status: string) => ({
  id,
  member_id: member,
  due_date: due,
  grace_until: due.replace(/(\d\d)$/, (d) => String(Number(d) + 5).padStart(2, '0')),
  amount_due_centavos: '50000',
  amount_allocated_centavos: alloc,
  status,
})

const SCHEDULE_ITEMS = [
  item('s1', 'mem-ana', '2026-10-15', '50000', 'paid'),
  item('s2', 'mem-ana', '2026-10-25', '20000', 'overdue'),
  item('s3', 'mem-ana', '2026-11-15', '0', 'overdue'),
  item('s4', 'mem-ana', '2026-11-25', '10000', 'partially_paid'),
  item('s5', 'mem-ben', '2026-12-15', '50000', 'paid_in_advance'),
]

function setup(definition: AnyReportDefinition) {
  const fake = fakeSupabase(
    {
      ...SAVINGS_TABLES,
      contribution_payment_submissions: PENDING_ROWS,
      contribution_schedule_item_details: SCHEDULE_ITEMS,
    },
    {
      contribution_overdue_counts: () => [],
      member_contribution_schedule: () => SCHEDULE_ITEMS.filter((i) => i.member_id === 'mem-ana'),
    },
  )
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ReportPage
          definition={definition}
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

async function chooseMember(name: string, id: string) {
  const member = screen.getByLabelText('Member')
  await within(member).findByRole('option', { name })
  fireEvent.change(member, { target: { value: id } })
}

/** Rows straight from `fetch` → export-neutral document → PDF / Excel models. */
async function exportModels<Row>(def: ReportDefinition<Row>, filters: ReportFilters) {
  const fake = fakeSupabase(
    {
      ...SAVINGS_TABLES,
      contribution_payment_submissions: PENDING_ROWS,
      contribution_schedule_item_details: SCHEDULE_ITEMS,
    },
    { contribution_overdue_counts: () => [] },
  )
  const rows = await def.fetch(filters, fake.getClient)
  const doc = buildReportDocument(def, rows, { orgName: 'Fake Org', filters, generatedAt: NOW })
  return { rows, doc, pdf: buildPdfModel(doc), xlsx: buildWorkbookModel(doc) }
}

describe('registry', () => {
  it('lists the six savings reports, each with a description', () => {
    const savings = REPORT_GROUPS.find((g) => g.label === 'Savings')
    expect(savings?.reports.map((r) => r.title)).toEqual([
      'Total Contributions',
      'Individual Contribution History',
      'Monthly Contributions',
      'Annual Contributions',
      'Pending Contributions',
      'Contribution Schedule Status',
    ])
    for (const r of savings?.reports ?? []) expect(r.description.length).toBeGreaterThan(20)
  })
})

describe('Total Contributions', () => {
  it('all-time: verified-only query, per-member columns and exact grand totals', async () => {
    const fake = setup(defineReport(totalContributionsReport))
    run()
    const t = await totals()
    // Σ contributions 1,000 + 400 = 1,400.00; withdrawals 0; credits 200.00;
    // savings 1,200 + 400 = 1,600.00; eligible 1,000 + 400 = 1,400.00; credit balance 200.00.
    expect(t).toHaveTextContent('Grand total (3 members)')
    expect(t).toHaveTextContent('Regular contributions₱1,400.00')
    expect(t).toHaveTextContent('Withdrawals₱0.00')
    expect(t).toHaveTextContent('Profit-sharing credits₱200.00')
    expect(t).toHaveTextContent('Current savings₱1,600.00')
    expect(t).toHaveTextContent('Eligible balance₱1,400.00')
    expect(t).toHaveTextContent('Credit balance₱200.00')
    const table = screen.getByRole('table', { name: 'Total Contributions' })
    for (const h of ['Member ID', 'Regular contributions', 'Current savings', 'Eligible balance']) {
      expect(within(table).getByRole('columnheader', { name: new RegExp(h) })).toBeInTheDocument()
    }
    expect(within(table).getByText('₱1,200.00')).toBeInTheDocument()
    expect(fake.opsOf('contribution_details')[0]).toContainEqual(['eq', 'status', 'verified'])
  })

  it('as-of date and member-status filter reach the fetch; figures are cut off at that date', async () => {
    const fake = setup(defineReport(totalContributionsReport))
    fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-03-31' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Active' }))
    run()
    const t = await totals()
    expect(fake.opsOf('contribution_details')[0]).toContainEqual(['lte', 'txn_date', '2026-03-31'])
    // Ana only, as of 31 Mar: 1,500 in, 300 out, credit 200 → savings 1,400; credits left 0.
    expect(t).toHaveTextContent('Grand total (1 members)')
    expect(t).toHaveTextContent('Regular contributions₱1,500.00')
    expect(t).toHaveTextContent('Withdrawals₱300.00')
    expect(t).toHaveTextContent('Current savings₱1,400.00')
    expect(t).toHaveTextContent('Eligible balance₱1,400.00')
    expect(screen.getByTestId('report-header')).toHaveTextContent('As of: Mar 31, 2026')
    expect(screen.getByTestId('report-header')).toHaveTextContent('Member status: Active')
  })

  it('export model: exact decimal strings in PDF and 2-dp numbers in Excel', async () => {
    const { pdf, xlsx } = await exportModels(totalContributionsReport, {
      ...EMPTY_FILTERS,
      asOf: null,
    })
    expect(pdf.head).toEqual([
      'Member ID',
      'Name',
      'Status',
      'Regular contributions (PHP)',
      'Withdrawals (PHP)',
      'Profit-sharing credits (PHP)',
      'Current savings (PHP)',
      'Eligible balance (PHP)',
      'Credit balance (PHP)',
    ])
    expect(pdf.foot).toEqual([
      'Grand total (3 members)',
      '',
      '',
      '1,400.00',
      '0.00',
      '200.00',
      '1,600.00',
      '1,400.00',
      '200.00',
    ])
    expect(pdf.headerLines).toContain('As of: Latest (everything posted to date)')
    expect(xlsx.totals?.[6]).toEqual({
      kind: 'number',
      value: 1600,
      numFmt: MONEY_FORMAT,
      bold: true,
    })
  })
})

describe('Individual Contribution History', () => {
  it('requires a member before running', async () => {
    const fake = setup(defineReport(contributionHistoryReport))
    run()
    expect(await screen.findByRole('alert')).toHaveTextContent(MEMBER_REQUIRED)
    expect(fake.opsOf('contribution_details')).toEqual([])
  })

  it('member + date range → opening balance, reversal rows, split and running balance', async () => {
    const fake = setup(defineReport(contributionHistoryReport))
    await chooseMember('M-000001 · Fake Ana Reyes', 'mem-ana')
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-03-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-04-30' } })
    run()
    const table = await screen.findByRole('table', { name: 'Individual Contribution History' })
    expect(await within(table).findByText('Opening balance')).toBeInTheDocument()
    expect(within(table).getByText('Reversal of CT-000002')).toBeInTheDocument()
    expect(within(table).getByText('Reversed by CT-000008')).toBeInTheDocument()
    expect(within(table).getByText('₱900.00')).toBeInTheDocument() // closing running balance
    const ops = fake.opsOf('contribution_details')[0]
    expect(ops).toContainEqual(['eq', 'member_id', 'mem-ana'])
    expect(ops).toContainEqual(['eq', 'status', 'verified'])
    expect(await totals()).toHaveTextContent('Net change in period')
  })

  it('export model: signed amounts, D25 split columns and net change', async () => {
    const { pdf } = await exportModels(contributionHistoryReport, {
      ...EMPTY_FILTERS,
      preset: 'custom',
      from: '2026-03-01',
      to: '2026-04-30',
      memberId: 'mem-ana',
      memberLabel: 'M-000001 · Fake Ana Reyes',
    })
    expect(pdf.head[3]).toBe('Amount (PHP)')
    const body = pdf.groups[0]?.body ?? []
    expect(body.map((r) => [r[2], r[3], r[7], r[8], r[9]])).toEqual([
      ['Opening balance', '—', '—', '—', '1,500.00'],
      ['Profit-sharing credit', '200.00', '—', '—', '1,700.00'],
      ['Withdrawal', '-300.00', '200.00', '100.00', '1,400.00'],
      ['Contribution reversal', '-500.00', '—', '—', '900.00'],
    ])
    expect(pdf.foot).toEqual([
      'Net change in period',
      '',
      '',
      '-600.00',
      '',
      '',
      '',
      '200.00',
      '100.00',
      '',
    ])
    expect(pdf.headerLines).toContain('Member: M-000001 · Fake Ana Reyes')
  })
})

describe('Monthly Contributions', () => {
  it('defaults to the current year; the year reaches the fetch; totals are exact', async () => {
    const fake = setup(defineReport(monthlyContributionsReport))
    expect(screen.getByLabelText('Year')).toHaveValue(2026)
    run()
    const t = await totals()
    expect(t).toHaveTextContent('Total 2026')
    expect(t).toHaveTextContent('Contributions₱1,300.00')
    expect(t).toHaveTextContent('Withdrawals₱0.00')
    expect(t).toHaveTextContent('Net₱1,300.00')
    expect(t).toHaveTextContent('Profit-sharing credits₱200.00')
    expect(fake.opsOf('contribution_details')[0]).toContainEqual(['lte', 'txn_date', '2026-12-31'])
    expect(screen.getByRole('table', { name: 'Monthly Contributions' })).toHaveTextContent(
      'Mar 2026',
    )
  })

  it('rejects an empty year', async () => {
    const fake = setup(defineReport(monthlyContributionsReport))
    fireEvent.change(screen.getByLabelText('Year'), { target: { value: '' } })
    run()
    expect(await screen.findByRole('alert')).toHaveTextContent(/Enter a year/)
    expect(fake.queries.filter((q) => q.table === 'contribution_details')).toEqual([])
  })

  it('export model: 12 month rows and totals', async () => {
    const { pdf } = await exportModels(monthlyContributionsReport, { ...EMPTY_FILTERS, year: 2026 })
    expect(pdf.groups[0]?.body).toHaveLength(12)
    expect(pdf.groups[0]?.body[2]).toEqual(['Mar 2026', '0.00', '300.00', '-300.00', '250.00'])
    expect(pdf.foot).toEqual(['Total 2026', '1,300.00', '0.00', '1,300.00', '200.00'])
    expect(pdf.headerLines).toContain('Year: 2026')
  })
})

describe('Annual Contributions', () => {
  it('year range + per-member breakdown reach the fetch', async () => {
    const fake = setup(defineReport(annualContributionsReport))
    fireEvent.change(screen.getByLabelText('From year'), { target: { value: '2025' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Per-member breakdown' }))
    run()
    const t = await totals()
    expect(t).toHaveTextContent('Contributions₱1,400.00')
    expect(t).toHaveTextContent('Net₱1,400.00')
    expect(t).toHaveTextContent('Profit-sharing credits₱200.00')
    const table = screen.getByRole('table', { name: 'Annual Contributions' })
    expect(within(table).getAllByText('M-000002 · Fake Ben Cruz')).toHaveLength(2)
    expect(fake.opsOf('contribution_details')[0]).toContainEqual(['lte', 'txn_date', '2026-12-31'])
    expect(screen.getByTestId('report-header')).toHaveTextContent('Per-member breakdown: Yes')
  })

  it('rejects an inverted year range', async () => {
    setup(defineReport(annualContributionsReport))
    fireEvent.change(screen.getByLabelText('From year'), { target: { value: '2027' } })
    run()
    expect(await screen.findByRole('alert')).toHaveTextContent(/start year/)
  })

  it('export model: one row per year and exact totals', async () => {
    const { pdf } = await exportModels(annualContributionsReport, {
      ...EMPTY_FILTERS,
      yearFrom: 2025,
      yearTo: 2026,
      toggle: false,
    })
    expect(pdf.groups[0]?.body).toEqual([
      ['2025', 'All members', '100.00', '0.00', '100.00', '0.00'],
      ['2026', 'All members', '1,300.00', '0.00', '1,300.00', '200.00'],
    ])
    expect(pdf.foot).toEqual(['Total', '', '1,400.00', '0.00', '1,400.00', '200.00'])
  })
})

describe('Pending Contributions', () => {
  it('lists pending confirmations only, labelled as not counted', async () => {
    const fake = setup(defineReport(pendingContributionsReport))
    expect(screen.getByRole('note')).toHaveTextContent(PENDING_NOTICE)
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } })
    run()
    const t = await totals()
    expect(t).toHaveTextContent('Pending total, 1 — NOT counted')
    expect(t).toHaveTextContent('Amount (pending)₱250.00')
    const ops = fake.opsOf('contribution_payment_submissions')[0]
    expect(ops).toContainEqual(['eq', 'status', 'pending'])
    expect(ops).toContainEqual(['gte', 'paid_on', '2026-11-01'])
    const table = screen.getByRole('table', { name: 'Pending Contributions' })
    expect(within(table).getByText('GC-123')).toBeInTheDocument()
    expect(within(table).getByText('E-wallet')).toBeInTheDocument()
    expect(within(table).queryByText('PS-000002')).toBeNull()
    expect(screen.getByTestId('report-header')).toHaveTextContent(`Note: ${PENDING_NOTICE}`)
  })

  it('export model carries the not-counted note and the exact pending total', async () => {
    const { pdf, xlsx } = await exportModels(pendingContributionsReport, EMPTY_FILTERS)
    expect(pdf.headerLines).toContain(`Note: ${PENDING_NOTICE}`)
    expect(xlsx.headerRows).toContain(`Note: ${PENDING_NOTICE}`)
    expect(pdf.groups[0]?.body[0]?.slice(0, 7)).toEqual([
      'PS-000001',
      'M-000001',
      'Fake Ana Reyes',
      '250.00',
      expect.stringMatching(/Nov 20, 2026/),
      'E-wallet',
      'GC-123',
    ])
    expect(pdf.groups[0]?.body[0]?.[7]).toMatch(/Nov 20, 2026.*11:00/)
    expect(pdf.foot?.[3]).toBe('250.00')
  })
})

describe('Contribution Schedule Status', () => {
  it('all members: materialises schedules, filters by due date and status, overdue totals', async () => {
    const fake = setup(defineReport(contributionScheduleStatusReport))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-10-01' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Overdue' }))
    run()
    const t = await totals()
    // s2: 500 − 200 = 300.00 outstanding; s3: 500.00 → overdue total 800.00.
    expect(t).toHaveTextContent('Items: 2 · overdue: 2')
    expect(t).toHaveTextContent('Amount due₱1,000.00')
    expect(t).toHaveTextContent('Paid₱200.00')
    expect(t).toHaveTextContent('Outstanding₱800.00')
    expect(t).toHaveTextContent('Overdue amount₱800.00')
    expect(fake.rpcCalls.map((c) => c[0])).toEqual(['contribution_overdue_counts'])
    expect(fake.opsOf('contribution_schedule_item_details')[0]).toContainEqual([
      'gte',
      'due_date',
      '2026-10-01',
    ])
  })

  it('one member: uses the member schedule RPC with the date range', async () => {
    const fake = setup(defineReport(contributionScheduleStatusReport))
    await chooseMember('M-000001 · Fake Ana Reyes', 'mem-ana')
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-30' } })
    run()
    await totals()
    await waitFor(() =>
      expect(fake.rpcCalls).toContainEqual([
        'member_contribution_schedule',
        { p_member: 'mem-ana', p_to: '2026-11-30' },
      ]),
    )
    const table = screen.getByRole('table', { name: 'Contribution Schedule Status' })
    expect(within(table).getByText('Partially Paid')).toBeInTheDocument()
  })

  it('export model: status labels, outstanding and overdue columns', async () => {
    const { pdf } = await exportModels(contributionScheduleStatusReport, EMPTY_FILTERS)
    const body = pdf.groups[0]?.body ?? []
    expect(body.map((r) => [r[0], r[6], r[7], r[8]])).toEqual([
      ['M-000001', '0.00', 'Paid', '—'],
      ['M-000001', '300.00', 'Overdue', '300.00'],
      ['M-000001', '500.00', 'Overdue', '500.00'],
      ['M-000001', '400.00', 'Partially Paid', '—'],
      ['M-000002', '0.00', 'Paid in Advance', '—'],
    ])
    expect(pdf.foot).toEqual([
      'Items: 5 · overdue: 2',
      '',
      '',
      '',
      '2,500.00',
      '1,300.00',
      '1,200.00',
      '',
      '800.00',
    ])
  })
})
