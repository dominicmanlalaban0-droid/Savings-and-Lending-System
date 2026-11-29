import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANA, BEN, CARLO } from '@/features/members/test-utils'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { defineReport } from './framework'
import { memberDirectoryReport } from './member-directory'
import { EXPORT_FAILED, REPORT_LOAD_FAILED, ReportPage, type ReportExporters } from './ReportPage'
import { ReportsIndexPage } from './ReportsIndexPage'
import { ROWS, sampleReport } from './test-fixtures'

const NOW = new Date('2026-11-29T02:30:00Z') // 10:30 on 29 Nov 2026 in Manila

const MEMBERS = [ANA, BEN, CARLO]

function fakeClient(rows: unknown[] = MEMBERS, opts: { error?: string } = {}) {
  const calls: unknown[][] = []
  const builder = {
    in: (...a: unknown[]) => (calls.push(['in', ...a]), builder),
    gte: (...a: unknown[]) => (calls.push(['gte', ...a]), builder),
    lte: (...a: unknown[]) => (calls.push(['lte', ...a]), builder),
    order: async (...a: unknown[]) => {
      calls.push(['order', ...a])
      return opts.error
        ? { data: null, error: { message: opts.error } }
        : { data: rows.map((r) => ({ ...(r as object), member_notes: null })), error: null }
    },
  }
  const from = (table: string) =>
    table === 'system_settings'
      ? {
          select: () => ({
            single: async () => ({ data: { org_name: 'Fake Coop' }, error: null }),
          }),
        }
      : {
          select: (cols: string) => {
            calls.push(['select', table, cols])
            return builder
          },
        }
  const client = { from } as unknown as TypedSupabaseClient
  return { getClient: async () => client, calls }
}

function fakeExporters(pdf?: ReportExporters['pdf']) {
  return {
    pdf: vi.fn<ReportExporters['pdf']>(pdf ?? (async () => new Blob(['%PDF-fake']))),
    excel: vi.fn<ReportExporters['excel']>(async () => new Blob(['xlsx-fake'])),
    download: vi.fn<ReportExporters['download']>(),
  }
}

function renderPage(props: Partial<Parameters<typeof ReportPage>[0]> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const exporters = fakeExporters()
  const fake = fakeClient()
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ReportPage
          definition={defineReport(sampleReport)}
          getClient={fake.getClient}
          exporters={exporters}
          now={() => NOW}
          orgName="Fake Org"
          {...props}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { exporters, fake }
}

const run = () => fireEvent.click(screen.getByRole('button', { name: 'Run' }))

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ReportPage filters', () => {
  it('presets fill the date range, then Run passes date, member and status filters to fetch', async () => {
    const fetch = vi.fn<typeof sampleReport.fetch>(async () => ROWS)
    renderPage({ definition: defineReport({ ...sampleReport, fetch }) })

    fireEvent.change(screen.getByLabelText('Date'), { target: { value: 'this_quarter' } })
    expect(screen.getByLabelText('From')).toHaveValue('2026-10-01')
    expect(screen.getByLabelText('To')).toHaveValue('2026-12-31')
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: 'last_month' } })
    expect(screen.getByLabelText('From')).toHaveValue('2026-10-01')
    expect(screen.getByLabelText('To')).toHaveValue('2026-10-31')
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: 'this_year' } })

    fireEvent.click(screen.getByRole('checkbox', { name: 'Pending' }))
    const member = screen.getByLabelText('Member')
    await within(member).findByRole('option', { name: 'M-000002 · Fake Ben Cruz' })
    fireEvent.change(member, { target: { value: BEN.id } })

    run()
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    expect(fetch.mock.calls[0]?.[0]).toMatchObject({
      preset: 'this_year',
      from: '2026-01-01',
      to: '2026-12-31',
      memberId: BEN.id,
      statuses: ['pending'],
    })
    const filters = await screen.findByRole('list', { name: 'Filters applied' })
    expect(
      within(filters)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Date: Jan 1, 2026 – Dec 31, 2026 (This year)',
      'Member: M-000002 · Fake Ben Cruz',
      'Status: Pending',
    ])
  })

  it('editing a date switches to a custom range; an inverted range is rejected', async () => {
    const fetch = vi.fn<typeof sampleReport.fetch>(async () => ROWS)
    renderPage({ definition: defineReport({ ...sampleReport, fetch }) })
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-05-02' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-05-01' } })
    expect(screen.getByLabelText('Date')).toHaveValue('custom')
    run()
    expect(await screen.findByRole('alert')).toHaveTextContent(/start date/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows an error when the report fails to load', async () => {
    renderPage({
      definition: defineReport({
        ...sampleReport,
        fetch: async () => {
          throw new Error('boom')
        },
      }),
    })
    run()
    expect(await screen.findByText(REPORT_LOAD_FAILED)).toBeInTheDocument()
  })
})

describe('ReportPage results', () => {
  it('renders rows with formatPHP, an exact bigint totals row and the report header', async () => {
    renderPage({ definition: defineReport({ ...sampleReport, fetch: async () => ROWS }) })
    run()
    const table = await screen.findByRole('table', { name: 'Fake Sample' })
    expect(await within(table).findByText('₱1,234,567.89')).toBeInTheDocument()
    expect(within(table).getByText('₱0.10')).toBeInTheDocument()

    const totals = screen.getByLabelText('Totals')
    expect(totals).toHaveTextContent('Total')
    expect(totals).toHaveTextContent('Amount₱1,234,568.19')
    expect(totals).toHaveTextContent('Count6')

    const header = screen.getByTestId('report-header')
    expect(header).toHaveTextContent('Fake Org')
    expect(header).toHaveTextContent('Fake Sample')
    expect(header).toHaveTextContent(/Generated Nov 29, 2026.*10:30.*Manila/)
    expect(header).toHaveTextContent('Status: All')

    // Print-only table carries every row plus the totals footer.
    const print = screen.getByTestId('print-table')
    expect(print.querySelectorAll('tbody tr')).toHaveLength(3)
    expect(print.querySelector('tfoot')).toHaveTextContent('₱1,234,568.19')
  })

  it('Print calls window.print()', async () => {
    const print = vi.fn()
    vi.stubGlobal('print', print)
    renderPage({ definition: defineReport({ ...sampleReport, fetch: async () => ROWS }) })
    run()
    const button = await screen.findByRole('button', { name: 'Print' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    expect(print).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('Export PDF / Excel pass the exact document to the exporter and download the file', async () => {
    const { exporters } = renderPage({
      definition: defineReport({ ...sampleReport, fetch: async () => ROWS }),
    })
    run()
    const pdf = await screen.findByRole('button', { name: 'Export PDF' })
    await waitFor(() => expect(pdf).toBeEnabled())
    fireEvent.click(pdf)
    await waitFor(() => expect(exporters.download).toHaveBeenCalledTimes(1))
    const doc = exporters.pdf.mock.calls[0]?.[0]
    expect(doc?.orgName).toBe('Fake Org')
    expect(doc?.totals?.[1]?.exact).toBe('1234568.19')
    expect(doc?.groups[0]?.rows[2]?.[1]?.exact).toBe('1234567.89')
    expect(exporters.download.mock.calls[0]?.[1]).toBe('fake-sample-2026-11-29.pdf')

    fireEvent.click(screen.getByRole('button', { name: 'Export Excel' }))
    await waitFor(() => expect(exporters.download).toHaveBeenCalledTimes(2))
    expect(exporters.excel).toHaveBeenCalledTimes(1)
    expect(exporters.download.mock.calls[1]?.[1]).toBe('fake-sample-2026-11-29.xlsx')
  })

  it('reports an export failure', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const exporters = fakeExporters(async () => Promise.reject(new Error('x')))
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ReportPage
            definition={defineReport({ ...sampleReport, fetch: async () => ROWS })}
            getClient={fakeClient().getClient}
            exporters={exporters}
            now={() => NOW}
            orgName="Fake Org"
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    run()
    const pdf = await screen.findByRole('button', { name: 'Export PDF' })
    await waitFor(() => expect(pdf).toBeEnabled())
    fireEvent.click(pdf)
    expect(await screen.findByText(EXPORT_FAILED)).toBeInTheDocument()
    expect(exporters.download).not.toHaveBeenCalled()
  })
})

describe('Member Directory sample report', () => {
  it('queries members with status + joined-date filters (no address columns)', async () => {
    const fake = fakeClient()
    const rows = await memberDirectoryReport.fetch(
      {
        preset: 'custom',
        from: '2026-01-01',
        to: '2026-03-31',
        memberId: null,
        statuses: ['active', 'inactive'],
      },
      fake.getClient,
    )
    expect(rows).toHaveLength(3)
    expect(fake.calls).toEqual([
      [
        'select',
        'members',
        'id, member_code, full_name, contact_number, email, date_joined, status',
      ],
      ['in', 'status', ['active', 'inactive']],
      ['gte', 'date_joined', '2026-01-01'],
      ['lte', 'date_joined', '2026-03-31'],
      ['order', 'member_code', { ascending: true }],
    ])
    expect(memberDirectoryReport.columns.map((c) => c.header)).toEqual([
      'Member ID',
      'Name',
      'Contact',
      'Email',
      'Date joined',
      'Status',
    ])
    expect(memberDirectoryReport.filters.member).toBeUndefined()
  })

  it('runs through the framework: org name from settings, rows, totals, exports', async () => {
    const { exporters } = renderPage({
      definition: defineReport(memberDirectoryReport),
      orgName: undefined,
    })
    expect(screen.queryByLabelText('Member')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Active' }))
    run()
    const table = await screen.findByRole('table', { name: 'Member Directory' })
    expect(await within(table).findByText('Fake Ana Reyes')).toBeInTheDocument()
    expect(within(table).getByText('Jan 15, 2026')).toBeInTheDocument()
    expect(screen.getByLabelText('Totals')).toHaveTextContent('Total members: 3')
    await waitFor(() => expect(screen.getByTestId('report-header')).toHaveTextContent('Fake Coop'))
    expect(screen.getByTestId('report-header')).toHaveTextContent('Status: Active')

    const excel = screen.getByRole('button', { name: 'Export Excel' })
    await waitFor(() => expect(excel).toBeEnabled())
    fireEvent.click(excel)
    await waitFor(() => expect(exporters.excel).toHaveBeenCalledTimes(1))
    const doc = exporters.excel.mock.calls[0]?.[0]
    expect(doc?.columns.map((c) => c.type)).toEqual([
      'text',
      'text',
      'text',
      'text',
      'date',
      'text',
    ])
    expect(doc?.groups[0]?.rows[0]?.[4]?.exact).toBe('2026-01-15')
    expect(doc?.totals?.[0]?.text).toBe('Total members: 3')
  })
})

describe('ReportsIndexPage', () => {
  it('lists the available reports with links', () => {
    render(
      <MemoryRouter>
        <ReportsIndexPage />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Membership reports' })
    expect(within(list).getByRole('link', { name: 'Member Directory' })).toHaveAttribute(
      'href',
      '/admin/reports/member-directory',
    )
  })
})
