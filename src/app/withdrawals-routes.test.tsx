import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AppRole, type AuthContextValue } from '@/app/auth/auth-context'
import { AppRoutes } from '@/app/router'

// S37c · the withdrawal request pages through the real router and AppLayout (empty fake data).
vi.mock('@/lib/supabase', () => {
  const from = () => {
    const builder = {
      select: () => builder,
      order: () => builder,
      eq: () => builder,
      is: () => builder,
      not: () => builder,
      in: () => builder,
      limit: () => builder,
      range: () => builder,
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: [], count: 0, error: null }).then(resolve),
    }
    return builder
  }
  const rpc = async () => ({ data: [], error: null })
  return { supabase: { from, rpc } }
})

// Several sections load the client lazily at the same moment; hand the withdrawal hooks the
// mocked client directly (concurrent first-time dynamic imports of a mocked module are flaky).
vi.mock('@/features/withdrawals/withdrawals', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/withdrawals/withdrawals')>()
  const { supabase } = await import('@/lib/supabase')
  return { ...original, loadClient: async () => supabase }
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

function renderAt(path: string, role: AppRole) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthContext.Provider value={authFor(role)}>
        <MemoryRouter initialEntries={[path]}>
          <AppRoutes />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

describe('withdrawal request routes', () => {
  it('member: /portal/withdrawals renders the request form and own list', async () => {
    renderAt('/portal/withdrawals', 'member')
    expect(screen.getByRole('heading', { level: 1, name: 'Withdrawals' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Submit request' })).toBeInTheDocument()
    expect(await screen.findByText('No withdrawal requests yet.')).toBeInTheDocument()
    // D38: sidebar item.
    expect(screen.getAllByRole('link', { name: 'Withdrawals' })[0]).toHaveAttribute(
      'href',
      '/portal/withdrawals',
    )
  })

  it('admin: /admin/withdrawal-requests renders the queue', async () => {
    renderAt('/admin/withdrawal-requests', 'admin')
    expect(
      screen.getByRole('heading', { level: 1, name: 'Withdrawal requests' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('No withdrawal requests.')).toBeInTheDocument()
    // D38: sidebar item.
    expect(screen.getAllByRole('link', { name: 'Withdrawal Requests' })[0]).toHaveAttribute(
      'href',
      '/admin/withdrawal-requests',
    )
  })

  it('admin: the Contributions page links to the withdrawal request queue', async () => {
    renderAt('/admin/contributions', 'admin')
    expect(await screen.findByRole('link', { name: 'Open withdrawal requests' })).toHaveAttribute(
      'href',
      '/admin/withdrawal-requests',
    )
  })

  it('member: the dashboard shows the withdrawal requests summary', async () => {
    renderAt('/portal', 'member')
    expect(await screen.findByText('No open withdrawal requests.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Request a withdrawal' })).toHaveAttribute(
      'href',
      '/portal/withdrawals',
    )
  })
})
