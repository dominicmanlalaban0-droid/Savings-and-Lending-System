import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, useLocation } from 'react-router'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue, type AppRole } from '@/app/auth/auth-context'
import { AppRoutes } from '@/app/router'
import { ADMIN_NAV, MEMBER_NAV, ORG_NAME } from './nav'

// /portal renders the S12 dashboard, which queries the caller's member. Give it a resolved fake
// client: without one the query would lazily import the real (env-less) supabase module and
// retry on real timers after the test ends — leaked async work that made the suite flaky.
vi.mock('@/lib/supabase', () => {
  const member = {
    id: 'mem-layout',
    member_code: 'M-000042',
    full_name: 'Fake Layout Member',
    contact_number: null,
    email: 'member@example.test',
    date_joined: '2026-01-01',
    status: 'active',
  }
  const maybeSingle = async () => ({ data: { member_id: member.id, member }, error: null })
  // /portal (S17): the dashboard's own verified totals — no row yet means zero.
  const noTotals = async () => ({ data: null, error: null })
  // /admin: the dashboard's pending payment confirmations count (S16).
  const rpc = async () => ({ data: 0, error: null })
  const from = (table: string) => ({
    select: () => ({
      maybeSingle: table === 'member_contribution_totals' ? noTotals : maybeSingle,
    }),
  })
  return { supabase: { from, rpc } }
})

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

function authFor(role: AppRole): AuthContextValue {
  return {
    session: { user: { id: 'u1', email: `${role}@example.test` } } as Session,
    profile: { id: 'u1', role, must_change_password: false, member_id: null },
    role,
    loading: false,
    signIn: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {}),
    changePassword: vi.fn(async () => ({ error: null })),
  }
}

function Path() {
  return <output data-testid="path">{useLocation().pathname}</output>
}

function renderAt(path: string, role: AppRole) {
  const auth = authFor(role)
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthContext.Provider value={auth}>
        <MemoryRouter initialEntries={[path]}>
          <AppRoutes />
          <Path />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
  return auth
}

const sidebar = () => screen.getByRole('navigation', { name: 'Main navigation' })
const linkLabels = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link')
    .map((a) => a.textContent)

describe('AppLayout', () => {
  it('admin sees the admin navigation, org name, email and sign-out', () => {
    const auth = renderAt('/admin', 'admin')
    expect(linkLabels(sidebar())).toEqual([
      'Dashboard',
      'Members',
      'Applications',
      'Contributions',
      'Payments',
      'Withdrawal Requests',
      'Loans',
      'Loan Payments',
      'Finance',
      'Profit Sharing',
      'Reports',
      'Audit Log',
      'Settings',
    ])
    expect(screen.getAllByText(ORG_NAME).length).toBeGreaterThan(0)
    expect(screen.getByTestId('user-email')).toHaveTextContent('admin@example.test')
    fireEvent.click(screen.getByRole('button', { name: /sign out/i }))
    expect(auth.signOut).toHaveBeenCalledTimes(1)
  })

  it('member sees only the member navigation', async () => {
    renderAt('/portal', 'member')
    expect(await screen.findByText('Welcome, Fake Layout Member')).toBeInTheDocument()
    expect(linkLabels(sidebar())).toEqual([
      'Dashboard',
      'Contributions',
      'Payments',
      'Withdrawals',
      'Loans',
      'Profit Share',
      'Profile',
    ])
    expect(within(sidebar()).queryByRole('link', { name: /audit log/i })).not.toBeInTheDocument()
    expect(screen.getByTestId('user-email')).toHaveTextContent('member@example.test')
  })

  it('highlights the active link (dashboard only on its exact path)', () => {
    renderAt('/admin/loans', 'admin')
    expect(within(sidebar()).getByRole('link', { name: 'Loans' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(within(sidebar()).getByRole('link', { name: 'Dashboard' })).not.toHaveAttribute(
      'aria-current',
    )
  })

  it.each([
    ...ADMIN_NAV.filter((i) => !i.implemented).map((i) => ['admin', i] as const),
    ...MEMBER_NAV.filter((i) => !i.implemented).map((i) => ['member', i] as const),
  ])('%s nav item %o without a page renders "Coming soon"', (role, item) => {
    renderAt(item.to, role)
    expect(screen.getByRole('heading', { level: 1, name: item.label })).toBeInTheDocument()
    expect(screen.getByText('Coming soon')).toBeInTheDocument()
  })

  it('/admin/finance/reconciliation renders the reconciliation page under Finance (S29)', () => {
    renderAt('/admin/finance/reconciliation', 'admin')
    expect(screen.getByRole('heading', { level: 1, name: 'Reconciliation' })).toBeInTheDocument()
    expect(within(sidebar()).getByRole('link', { name: 'Finance' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('/admin/reports lists reports and opens the Member Directory under Reports (S34)', () => {
    renderAt('/admin/reports', 'admin')
    expect(screen.getByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Member Directory' }))
    expect(screen.getByTestId('path')).toHaveTextContent('/admin/reports/member-directory')
    expect(screen.getByRole('heading', { level: 1, name: 'Member Directory' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument()
    expect(within(sidebar()).getByRole('link', { name: 'Reports' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('an unknown report id shows "Report not found"', () => {
    renderAt('/admin/reports/nope', 'admin')
    expect(screen.getByRole('heading', { level: 1, name: 'Report not found' })).toBeInTheDocument()
  })

  it('unknown paths inside an area keep the shell and show not found', () => {
    renderAt('/admin/nope', 'admin')
    expect(sidebar()).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /page not found/i })).toBeInTheDocument()
  })

  it('mobile drawer opens from the hamburger and closes on Escape', () => {
    renderAt('/admin', 'admin')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: 'Open menu' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(toggle)
    const drawer = screen.getByRole('dialog', { name: 'Navigation menu' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(
      linkLabels(within(drawer).getByRole('navigation', { name: 'Mobile navigation' })),
    ).toContain('Audit Log')

    fireEvent.keyDown(drawer, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('mobile drawer closes on navigate and via its close button, with role-specific items', () => {
    renderAt('/portal', 'member')
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const drawer = screen.getByRole('dialog', { name: 'Navigation menu' })
    expect(linkLabels(drawer)).toEqual([
      'Dashboard',
      'Contributions',
      'Payments',
      'Withdrawals',
      'Loans',
      'Profit Share',
      'Profile',
    ])

    fireEvent.click(within(drawer).getByRole('link', { name: 'Loans' }))
    expect(screen.getByTestId('path')).toHaveTextContent('/portal/loans')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close menu' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
