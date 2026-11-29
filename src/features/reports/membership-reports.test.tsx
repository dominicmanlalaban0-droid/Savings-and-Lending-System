import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { ANA, BEN, CARLO } from '@/features/members/test-utils'
import { buildPdfModel, buildWorkbookModel } from './export-model'
import {
  EMPTY_FILTERS,
  buildReportDocument,
  defineReport,
  type AnyReportDefinition,
  type ReportDefinition,
  type ReportFilters,
} from './framework'
import {
  activeMembersReport,
  inactiveMembersReport,
  membershipApplicationsReport,
  reviewerLabel,
} from './membership-reports'
import { ReportPage } from './ReportPage'
import { ReportsIndexPage } from './ReportsIndexPage'
import { fakeSupabase } from './test-fixtures'

const NOW = new Date('2026-11-29T02:30:00Z')
const MEMBERS = [ANA, BEN, CARLO]

const ADMIN_ID = 'a1b2c3d4-0000-4000-8000-000000000001'
const ORPHAN_ADMIN = 'ffeeddcc-0000-4000-8000-000000000002'

const APPLICATIONS = [
  {
    id: 'app-1',
    full_name: 'Fake Dana Lim',
    contact_number: '0917 555 0000',
    email: 'fake.dana@example.test',
    notes: null,
    status: 'approved',
    // 31 Oct 17:30 UTC = 1 Nov 01:30 in Manila.
    submitted_at: '2026-10-31T17:30:00Z',
    reviewed_at: '2026-11-02T01:00:00Z',
    reviewed_by: ADMIN_ID,
    review_remarks: 'Complete requirements',
    member: { member_code: 'M-000004' },
  },
  {
    id: 'app-2',
    full_name: 'Fake Eli Tan',
    contact_number: '0917 555 1111',
    email: 'fake.eli@example.test',
    notes: null,
    status: 'rejected',
    submitted_at: '2026-11-10T03:00:00Z',
    reviewed_at: '2026-11-11T03:00:00Z',
    reviewed_by: ORPHAN_ADMIN,
    review_remarks: 'Duplicate application',
    member: null,
  },
  {
    id: 'app-3',
    full_name: 'Fake Fe Uy',
    contact_number: '0917 555 2222',
    email: 'fake.fe@example.test',
    notes: null,
    status: 'pending',
    submitted_at: '2026-11-20T03:00:00Z',
    reviewed_at: null,
    reviewed_by: null,
    review_remarks: null,
    member: null,
  },
]

const PROFILES = [
  { id: ADMIN_ID, linked_member: { member_code: 'M-000009', full_name: 'Fake Admin Cruz' } },
]

const tables = () => ({
  members: MEMBERS,
  membership_applications: APPLICATIONS,
  profiles: PROFILES,
})

function setup(definition: AnyReportDefinition) {
  const fake = fakeSupabase(tables())
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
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

async function models<Row>(def: ReportDefinition<Row>, filters: ReportFilters) {
  const fake = fakeSupabase(tables())
  const rows = await def.fetch(filters, fake.getClient)
  const doc = buildReportDocument(def, rows, { orgName: 'Fake Org', filters, generatedAt: NOW })
  return { fake, rows, pdf: buildPdfModel(doc), xlsx: buildWorkbookModel(doc) }
}

describe('reports index', () => {
  it('lists every membership and savings report with its description', () => {
    render(
      <MemoryRouter>
        <ReportsIndexPage />
      </MemoryRouter>,
    )
    const membership = screen.getByRole('list', { name: 'Membership reports' })
    expect(
      within(membership)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual([
      '/admin/reports/member-directory',
      '/admin/reports/active-members',
      '/admin/reports/inactive-members',
      '/admin/reports/membership-applications',
    ])
    const savings = screen.getByRole('list', { name: 'Savings reports' })
    expect(within(savings).getAllByRole('link')).toHaveLength(6)
    expect(within(savings).getByText(/not counted in official totals/)).toBeInTheDocument()
  })
})

describe('Active Members', () => {
  it('fetches active members only, with the joined date range; counts in the totals row', async () => {
    const fake = setup(defineReport(activeMembersReport))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } })
    run()
    expect(await screen.findByLabelText('Totals')).toHaveTextContent('Active members: 1')
    const ops = fake.opsOf('members').at(-1)
    expect(ops).toContainEqual(['in', 'status', ['active']])
    expect(ops).toContainEqual(['gte', 'date_joined', '2026-01-01'])
    const table = screen.getByRole('table', { name: 'Active Members' })
    expect(within(table).getByText('Fake Ana Reyes')).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: /Status/ })).toBeNull()
  })

  it('export model', async () => {
    const { pdf } = await models(activeMembersReport, EMPTY_FILTERS)
    expect(pdf.head).toEqual(['Member ID', 'Name', 'Contact', 'Email', 'Date joined'])
    expect(pdf.groups[0]?.body).toHaveLength(1)
    expect(pdf.foot?.[0]).toBe('Active members: 1')
  })
})

describe('Inactive Members', () => {
  it('defaults to inactive + suspended; the status filter narrows the query', async () => {
    const fake = setup(defineReport(inactiveMembersReport))
    expect(screen.queryByRole('checkbox', { name: 'Active' })).toBeNull()
    run()
    expect(await screen.findByLabelText('Totals')).toHaveTextContent(
      'Inactive / suspended members: 2',
    )
    expect(fake.opsOf('members').at(-1)).toContainEqual(['in', 'status', ['inactive', 'suspended']])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Suspended' }))
    run()
    await waitFor(() =>
      expect(screen.getByLabelText('Totals')).toHaveTextContent('Inactive / suspended members: 1'),
    )
    expect(fake.opsOf('members').at(-1)).toContainEqual(['in', 'status', ['suspended']])
  })

  it('export model', async () => {
    const { pdf, xlsx } = await models(inactiveMembersReport, EMPTY_FILTERS)
    expect(pdf.groups[0]?.body.map((r) => [r[0], r[5]])).toEqual([
      ['M-000002', 'Inactive'],
      ['M-000003', 'Suspended'],
    ])
    expect(xlsx.columnHeaders.at(-1)).toBe('Status')
  })
})

describe('Membership Applications', () => {
  it('status filter and submitted range (Manila day bounds) reach the query', async () => {
    const fake = setup(defineReport(membershipApplicationsReport))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Rejected' }))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-05' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-15' } })
    run()
    expect(await screen.findByLabelText('Totals')).toHaveTextContent(
      'Applications: 1 (pending 0, approved 0, rejected 1)',
    )
    const ops = fake.opsOf('membership_applications')[0]
    expect(ops).toContainEqual(['in', 'status', ['rejected']])
    expect(ops).toContainEqual(['gte', 'submitted_at', '2026-11-05T00:00:00+08:00'])
    expect(ops).toContainEqual(['lt', 'submitted_at', '2026-11-16T00:00:00+08:00'])
    const table = screen.getByRole('table', { name: 'Membership Applications' })
    expect(within(table).getByText('Duplicate application')).toBeInTheDocument()
    expect(within(table).getByText('Admin ffeeddcc')).toBeInTheDocument()
  })

  it('export model: Manila submission date, reviewer, remarks and member ID', async () => {
    const { pdf, fake } = await models(membershipApplicationsReport, EMPTY_FILTERS)
    const [first] = pdf.groups[0]?.body ?? []
    expect(first).toEqual([
      expect.stringMatching(/Nov 1, 2026/),
      'Fake Dana Lim',
      '0917 555 0000',
      'fake.dana@example.test',
      'Approved',
      expect.stringMatching(/Nov 2, 2026/),
      'Fake Admin Cruz (M-000009)',
      'Complete requirements',
      'M-000004',
    ])
    expect(pdf.groups[0]?.body[2]?.slice(4, 8)).toEqual(['Pending', '—', '—', '—'])
    expect(pdf.foot?.[0]).toBe('Applications: 3 (pending 1, approved 1, rejected 1)')
    expect(fake.opsOf('profiles')[0]).toContainEqual(['in', 'id', [ADMIN_ID, ORPHAN_ADMIN]])
  })

  it('reviewer label falls back to a short admin id', () => {
    expect(reviewerLabel(ORPHAN_ADMIN, null)).toBe('Admin ffeeddcc')
  })
})
