import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { AppRoutes } from '@/app/router'
import { centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { MyProfilePage } from './MyProfilePage'
import { PortalDashboardPage } from './PortalDashboardPage'
import {
  CONTRIBUTIONS_NOTE,
  fetchMyMember,
  LOANS_NOTE,
  MY_MEMBER_COLUMNS,
  MY_MEMBER_LOAD_FAILED,
  MY_MEMBER_NOT_LINKED,
  myMemberQueryKey,
  PLACEHOLDER_PORTAL_SUMMARY,
  TRANSACTIONS_NOTE,
  type MyMember,
  type PortalSummary,
} from './portal'

const ME: MyMember = {
  id: '0a8c5a52-6a37-4d3e-9a43-0d2a1d8f9c01',
  member_code: 'M-000007',
  full_name: 'Fake Portal Member',
  contact_number: '0917 555 0101',
  email: 'fake.portal@example.test',
  date_joined: '2026-01-15',
  status: 'active',
}

type ProfileRow = { member_id: string | null; member: MyMember | null }

/** Mocked client for the single portal query; records every builder call. */
function fakePortalClient(
  opts: { row?: ProfileRow | null; error?: { message: string } | null } = {},
) {
  const row = opts.row === undefined ? { member_id: ME.id, member: ME } : opts.row
  const eq = vi.fn()
  const filter = vi.fn()
  const match = vi.fn()
  const maybeSingle = vi.fn(async () => ({ data: row, error: opts.error ?? null }))
  const select = vi.fn(() => ({ maybeSingle, eq, filter, match }))
  const update = vi.fn()
  const del = vi.fn()
  const from = vi.fn(() => ({ select, update, delete: del }))
  const client = { from } as unknown as TypedSupabaseClient
  return { from, select, maybeSingle, eq, filter, match, update, del, client }
}

function authValue(userId = 'user-1'): AuthContextValue {
  return {
    session: { user: { id: userId, email: 'fake.portal@example.test' } } as Session,
    profile: { id: userId, role: 'member', must_change_password: false, member_id: ME.id },
    role: 'member',
    loading: false,
    signIn: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {}),
    changePassword: vi.fn(async () => ({ error: null })),
  }
}

function renderWith(ui: React.ReactNode, auth: AuthContextValue = authValue()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={auth}>
        <MemoryRouter>{ui}</MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

const SECTION5_CARDS = [
  'Total Contributions',
  'Total Savings',
  'Active Loans',
  'Outstanding Principal',
  'Outstanding Interest',
  'Next Payment Due',
] as const

const card = (label: string) =>
  screen.getByRole('heading', { level: 3, name: label }).closest('section') as HTMLElement

/* ---------------------------------------------------------------------------------------------- */

describe('fetchMyMember', () => {
  it('reads profiles → members with no client-side id filter (RLS isolates the rows)', async () => {
    const fake = fakePortalClient()
    await expect(fetchMyMember(fake.client)).resolves.toEqual(ME)
    expect(fake.from).toHaveBeenCalledTimes(1)
    expect(fake.from).toHaveBeenCalledWith('profiles')
    expect(fake.select).toHaveBeenCalledWith(`member_id, member:members(${MY_MEMBER_COLUMNS})`)
    expect(fake.maybeSingle).toHaveBeenCalledTimes(1)
    expect(fake.eq).not.toHaveBeenCalled()
    expect(fake.filter).not.toHaveBeenCalled()
    expect(fake.match).not.toHaveBeenCalled()
  })

  it('never selects the admin notes column or any address', () => {
    expect(MY_MEMBER_COLUMNS.split(',').map((c) => c.trim())).toEqual([
      'id',
      'member_code',
      'full_name',
      'contact_number',
      'email',
      'date_joined',
      'status',
    ])
    expect(MY_MEMBER_COLUMNS).not.toMatch(/notes|address/i)
  })

  it('returns null when the account is not linked to a member', async () => {
    await expect(
      fetchMyMember(fakePortalClient({ row: { member_id: null, member: null } }).client),
    ).resolves.toBeNull()
    await expect(fetchMyMember(fakePortalClient({ row: null }).client)).resolves.toBeNull()
  })

  it('throws on a query error (e.g. more than one row — fails closed)', async () => {
    const fake = fakePortalClient({
      error: { message: 'JSON object requested, multiple (or no) rows returned' },
    })
    await expect(fetchMyMember(fake.client)).rejects.toThrow(/multiple/)
  })

  it('cache key is scoped to the signed-in user', () => {
    expect(myMemberQueryKey('user-a')).not.toEqual(myMemberQueryKey('user-b'))
  })
})

describe('PortalDashboardPage', () => {
  it('renders every spec §5 card with placeholder values and module notes', async () => {
    const fake = fakePortalClient()
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)

    for (const label of SECTION5_CARDS) expect(card(label)).toBeInTheDocument()
    expect(within(card('Total Contributions')).getByText('₱0.00')).toBeInTheDocument()
    expect(within(card('Total Contributions')).getByText(CONTRIBUTIONS_NOTE)).toBeInTheDocument()
    expect(within(card('Total Savings')).getByText('₱0.00')).toBeInTheDocument()
    expect(within(card('Total Savings')).getByText(CONTRIBUTIONS_NOTE)).toBeInTheDocument()
    expect(within(card('Active Loans')).getByText('0')).toBeInTheDocument()
    for (const label of ['Active Loans', 'Outstanding Principal', 'Outstanding Interest']) {
      expect(within(card(label)).getByText(LOANS_NOTE)).toBeInTheDocument()
    }
    expect(within(card('Outstanding Principal')).getByText('₱0.00')).toBeInTheDocument()
    expect(within(card('Outstanding Interest')).getByText('₱0.00')).toBeInTheDocument()
    expect(within(card('Next Payment Due')).getByText('None')).toBeInTheDocument()
    expect(within(card('Next Payment Due')).getByText(LOANS_NOTE)).toBeInTheDocument()

    expect(screen.getByRole('heading', { name: 'Recent Transactions' })).toBeInTheDocument()
    expect(screen.getByText(TRANSACTIONS_NOTE)).toBeInTheDocument()
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument()
    expect(await screen.findByText('Welcome, Fake Portal Member')).toBeInTheDocument()
  })

  it('greets the member by name with their Member ID', async () => {
    const fake = fakePortalClient()
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    const greeting = await screen.findByTestId('portal-greeting')
    expect(greeting).toHaveTextContent('Welcome, Fake Portal Member')
    expect(greeting).toHaveTextContent('Member ID M-000007')
    expect(screen.getByRole('heading', { level: 1, name: 'Member portal' })).toBeInTheDocument()
  })

  it('placeholder summary is all zero / empty (no real figures before S17/S26/S33)', () => {
    expect(PLACEHOLDER_PORTAL_SUMMARY).toEqual({
      totalContributions: 0,
      totalSavings: 0,
      activeLoans: 0,
      outstandingPrincipal: 0,
      outstandingInterest: 0,
      nextPaymentDue: null,
      recentTransactions: [],
    })
  })

  it('formats typed Centavos / ISO date figures when a summary is supplied', async () => {
    const summary: PortalSummary = {
      totalContributions: centavos(1_234_56),
      totalSavings: centavos(1_000_00),
      activeLoans: 2,
      outstandingPrincipal: centavos(50_000_00),
      outstandingInterest: centavos(1_500_25),
      nextPaymentDue: { date: '2026-12-05', amount: centavos(2_500_00) },
      recentTransactions: [
        { id: 't1', date: '2026-11-20', description: 'Contribution', amount: centavos(500_00) },
      ],
    }
    const fake = fakePortalClient()
    renderWith(<PortalDashboardPage getClient={async () => fake.client} summary={summary} />)
    expect(within(card('Total Contributions')).getByText('₱1,234.56')).toBeInTheDocument()
    expect(within(card('Outstanding Interest')).getByText('₱1,500.25')).toBeInTheDocument()
    expect(within(card('Next Payment Due')).getByText('Dec 5, 2026')).toBeInTheDocument()
    expect(
      within(card('Next Payment Due')).getByText(`₱2,500.00 · ${LOANS_NOTE}`),
    ).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Recent transactions list' })
    expect(within(list).getByText('Contribution')).toBeInTheDocument()
    expect(within(list).getByText('₱500.00')).toBeInTheDocument()
    expect(screen.queryByText('No transactions yet.')).not.toBeInTheDocument()
    await screen.findByTestId('portal-greeting')
  })

  it('shows a message when the account has no linked member', async () => {
    const fake = fakePortalClient({ row: { member_id: null, member: null } })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    expect(await screen.findByText(MY_MEMBER_NOT_LINKED)).toBeInTheDocument()
  })

  it('shows an error when the member cannot be loaded', async () => {
    const fake = fakePortalClient({ error: { message: 'boom' } })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    expect(await screen.findByText(MY_MEMBER_LOAD_FAILED)).toBeInTheDocument()
  })
})

describe('MyProfilePage', () => {
  it('shows the member’s own details read-only', async () => {
    const fake = fakePortalClient()
    renderWith(<MyProfilePage getClient={async () => fake.client} />)

    expect(await screen.findByText('M-000007')).toBeInTheDocument()
    const details = screen.getByRole('region', { name: 'Member details' })
    const value = (label: string) =>
      within(details).getByText(label).nextElementSibling?.textContent ?? ''
    expect(value('Member ID')).toBe('M-000007')
    expect(value('Full name')).toBe('Fake Portal Member')
    expect(value('Contact number')).toBe('0917 555 0101')
    expect(value('Email')).toBe('fake.portal@example.test')
    expect(value('Date joined')).toBe('Jan 15, 2026')
    expect(value('Status')).toMatch(/active/i)
    expect(fake.from).toHaveBeenCalledWith('profiles')
    expect(fake.eq).not.toHaveBeenCalled()
  })

  it('has no edit/delete controls, no inputs, no address and no notes', async () => {
    const fake = fakePortalClient()
    const { container } = renderWith(<MyProfilePage getClient={async () => fake.client} />)
    await screen.findByText('M-000007')

    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryByRole('link', { name: /edit|delete/i })).not.toBeInTheDocument()
    expect(container.querySelectorAll('input, textarea, select, form')).toHaveLength(0)
    expect(screen.queryByText(/edit|delete|remove/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/address/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/notes/i)).not.toBeInTheDocument()
    expect(fake.update).not.toHaveBeenCalled()
    expect(fake.del).not.toHaveBeenCalled()
  })

  it('shows placeholders for missing optional contact details', async () => {
    const fake = fakePortalClient({
      row: { member_id: ME.id, member: { ...ME, contact_number: null, email: null } },
    })
    renderWith(<MyProfilePage getClient={async () => fake.client} />)
    await screen.findByText('M-000007')
    const details = screen.getByRole('region', { name: 'Member details' })
    expect(within(details).getByText('Contact number').nextElementSibling).toHaveTextContent('—')
    expect(within(details).getByText('Email').nextElementSibling).toHaveTextContent('—')
  })

  it('shows a message when not linked / on error', async () => {
    const notLinked = fakePortalClient({ row: { member_id: null, member: null } })
    const { unmount } = renderWith(<MyProfilePage getClient={async () => notLinked.client} />)
    expect(await screen.findByText(MY_MEMBER_NOT_LINKED)).toBeInTheDocument()
    unmount()
    const failing = fakePortalClient({ error: { message: 'boom' } })
    renderWith(<MyProfilePage getClient={async () => failing.client} />)
    expect(await screen.findByText(MY_MEMBER_LOAD_FAILED)).toBeInTheDocument()
  })
})

/* ---------------------------------------------------------------------------------------------- */

const routed = vi.hoisted(() => ({ client: null as unknown }))
vi.mock('@/lib/supabase', () => ({
  get supabase() {
    return routed.client
  },
}))

describe('portal routes', () => {
  function renderRoute(path: string) {
    const fake = fakePortalClient()
    routed.client = fake.client
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue()}>
          <MemoryRouter initialEntries={[path]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    )
    return fake
  }

  it('/portal renders the member dashboard (default client, RLS-scoped query)', async () => {
    const fake = renderRoute('/portal')
    expect(await screen.findByText('Welcome, Fake Portal Member')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('profiles')
    expect(fake.eq).not.toHaveBeenCalled()
  })

  it('/portal/profile renders My profile (not "Coming soon") and the nav links to it', async () => {
    renderRoute('/portal/profile')
    expect(await screen.findByRole('heading', { level: 1, name: 'My profile' })).toBeInTheDocument()
    expect(await screen.findByText('Fake Portal Member')).toBeInTheDocument()
    expect(screen.queryByText('Coming soon')).not.toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(within(nav).getByRole('link', { name: 'Profile' })).toHaveAttribute(
      'href',
      '/portal/profile',
    )
  })
})
