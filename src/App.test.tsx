import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, useLocation } from 'react-router'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import App from '@/App'
import {
  AuthContext,
  safeRedirectPath,
  type AuthContextValue,
  type Profile,
} from '@/app/auth/auth-context'
import { AppRoutes } from '@/app/router'

// <App /> loads the real client lazily; give it a signed-out fake so no env vars are needed.
// `from` resolves the S12 portal query (profiles → members) so /portal never leaves a failing,
// retrying query running after a test ends.
vi.mock('@/lib/supabase', () => {
  const member = {
    id: 'mem-1',
    member_code: 'M-000001',
    full_name: 'Fake Routed Member',
    contact_number: null,
    email: null,
    date_joined: '2026-01-01',
    status: 'active',
  }
  const maybeSingle = async () => ({ data: { member_id: member.id, member }, error: null })
  return {
    supabase: {
      auth: {
        getSession: async () => ({ data: { session: null }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
      from: () => ({ select: () => ({ maybeSingle }) }),
    },
  }
})

beforeAll(() => {
  // jsdom has no ResizeObserver (Recharts' ResponsiveContainer on the admin dashboard).
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

const adminHeading = { level: 1, name: 'Dashboard' } as const

const ADMIN: Profile = {
  id: 'a',
  role: 'admin',
  must_change_password: false,
  member_id: null,
}
const MEMBER: Profile = {
  id: 'm',
  role: 'member',
  must_change_password: false,
  member_id: 'mem-1',
}

function authValue(profile: Profile | null, overrides: Partial<AuthContextValue> = {}) {
  const value: AuthContextValue = {
    session: profile ? ({ user: { id: profile.id } } as Session) : null,
    profile,
    role: profile?.role ?? null,
    loading: false,
    signIn: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {}),
    changePassword: vi.fn(async () => ({ error: null })),
    ...overrides,
  }
  return value
}

function LocationProbe() {
  const location = useLocation()
  return (
    <output data-testid="location" data-from={JSON.stringify(location.state)}>
      {location.pathname}
    </output>
  )
}

function withQuery(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>
}

function renderAt(path: string, value: AuthContextValue) {
  return render(
    withQuery(
      <AuthContext.Provider value={value}>
        <MemoryRouter initialEntries={[path]}>
          <AppRoutes />
          <LocationProbe />
        </MemoryRouter>
      </AuthContext.Provider>,
    ),
  )
}

const currentPath = () => screen.getByTestId('location').textContent

describe('routing & guards', () => {
  it('signed-out user hitting a protected route is sent to /login, remembering the path', () => {
    renderAt('/admin/members?page=2', authValue(null))
    expect(currentPath()).toBe('/login')
    expect(screen.getByRole('heading', { name: /sign in/i })).toBeInTheDocument()
    expect(screen.getByTestId('location').dataset.from).toBe(
      JSON.stringify({ from: '/admin/members?page=2' }),
    )
  })

  it.each(['/', '/portal', '/change-password'])('signed-out user on %s → /login', (path) => {
    renderAt(path, authValue(null))
    expect(currentPath()).toBe('/login')
  })

  it('shows a loading state instead of redirecting while auth is resolving', () => {
    renderAt('/admin', authValue(null, { loading: true }))
    expect(screen.getByText('Loading…')).toHaveAttribute('role', 'status')
    expect(currentPath()).toBe('/admin')
  })

  it('member hitting /admin is redirected to /portal', async () => {
    renderAt('/admin/settings', authValue(MEMBER))
    expect(currentPath()).toBe('/portal')
    expect(screen.getByRole('heading', { name: /member portal/i })).toBeInTheDocument()
    expect(await screen.findByText('Welcome, Fake Routed Member')).toBeInTheDocument()
    expect(screen.queryByRole('heading', adminHeading)).not.toBeInTheDocument()
  })

  it('admin hitting /portal is redirected to /admin', () => {
    renderAt('/portal/loans', authValue(ADMIN))
    expect(currentPath()).toBe('/admin')
    expect(screen.getByRole('heading', adminHeading)).toBeInTheDocument()
  })

  it('/ redirects by role', () => {
    renderAt('/', authValue(ADMIN))
    expect(currentPath()).toBe('/admin')
  })

  it('/ redirects a member to /portal', () => {
    renderAt('/', authValue(MEMBER))
    expect(currentPath()).toBe('/portal')
  })

  it.each(['/', '/admin', '/portal', '/admin/anything'])(
    'must_change_password pins the user to /change-password (from %s)',
    (path) => {
      renderAt(path, authValue({ ...ADMIN, must_change_password: true }))
      expect(currentPath()).toBe('/change-password')
      expect(screen.getByRole('heading', { name: /change your password/i })).toBeInTheDocument()
    },
  )

  it('must_change_password applies to members too', () => {
    renderAt('/portal', authValue({ ...MEMBER, must_change_password: true }))
    expect(currentPath()).toBe('/change-password')
  })

  it('/change-password without the flag goes to the role home', () => {
    renderAt('/change-password', authValue(MEMBER))
    expect(currentPath()).toBe('/portal')
  })

  it('a signed-in user without a readable profile gets no area', () => {
    renderAt('/admin', authValue(null, { session: { user: { id: 'x' } } as Session }))
    expect(screen.getByRole('alert')).toHaveTextContent(/not set up/i)
    expect(screen.queryByRole('heading', adminHeading)).not.toBeInTheDocument()
  })

  it('signed-in user on /login is sent to the remembered path', () => {
    render(
      <AuthContext.Provider value={authValue(ADMIN)}>
        <MemoryRouter initialEntries={[{ pathname: '/login', state: { from: '/admin/x' } }]}>
          <AppRoutes />
          <LocationProbe />
        </MemoryRouter>
      </AuthContext.Provider>,
    )
    expect(currentPath()).toBe('/admin/x')
  })

  it('signed-in user on /login is never sent off-site', () => {
    // The member lands on /portal, whose dashboard queries data → needs a QueryClient (S12).
    render(
      withQuery(
        <AuthContext.Provider value={authValue(MEMBER)}>
          <MemoryRouter initialEntries={[{ pathname: '/login', state: { from: '//evil.test' } }]}>
            <AppRoutes />
            <LocationProbe />
          </MemoryRouter>
        </AuthContext.Provider>,
      ),
    )
    expect(currentPath()).toBe('/portal')
  })

  it('unknown paths render the 404 page', () => {
    renderAt('/no/such/page', authValue(null))
    expect(screen.getByRole('heading', { name: /page not found/i })).toBeInTheDocument()
  })

  it('sign-out button calls signOut', () => {
    const value = authValue(MEMBER)
    renderAt('/portal', value)
    fireEvent.click(screen.getByRole('button', { name: /sign out/i }))
    expect(value.signOut).toHaveBeenCalledTimes(1)
  })
})

describe('safeRedirectPath', () => {
  it.each([
    ['/admin', '/admin'],
    ['/portal/x?y=1', '/portal/x?y=1'],
    ['//evil.test', null],
    ['/\\evil.test', null],
    ['https://evil.test', null],
    ['/login', null],
    [42, null],
  ])('%s → %s', (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected)
  })
})

describe('<App />', () => {
  it('boots with the lazily loaded client and shows the login page when signed out', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: /sign in/i })).toBeInTheDocument()
  })
})
