import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AppRole, type AuthContextValue } from '@/app/auth/auth-context'
import { AppRoutes } from '@/app/router'

// S37a · The notifications routes and the header bell, through the real router and AppLayout.
// The fake client answers the notifications queries: two unread rows for whoever is signed in.
vi.mock('@/lib/supabase', () => {
  const rows = [
    {
      id: 'n1',
      audience: 'member',
      category: 'loans',
      severity: 'action',
      event_key: 'probe:n1',
      title: 'Fake action notice',
      body: 'Fake body',
      entity_type: null,
      entity_id: null,
      entity_ref: 'LN-000001',
      link_path: null,
      status_label: 'Pending review',
      created_at: '2026-11-29T00:00:00Z',
      read_at: null,
    },
    {
      id: 'n2',
      audience: 'member',
      category: 'account',
      severity: 'info',
      event_key: 'probe:n2',
      title: 'Fake info notice',
      body: '',
      entity_type: null,
      entity_id: null,
      entity_ref: null,
      link_path: null,
      status_label: null,
      created_at: '2026-11-28T00:00:00Z',
      read_at: null,
    },
  ]
  const from = () => {
    let head = false
    const builder = {
      select: (_c: string, o?: { head?: boolean }) => {
        head = !!o?.head
        return builder
      },
      order: () => builder,
      eq: () => builder,
      is: () => builder,
      not: () => builder,
      limit: () => builder,
      range: () => builder,
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: head ? null : rows, count: rows.length, error: null }).then(
          resolve,
        ),
    }
    return builder
  }
  const rpc = async () => ({ data: 0, error: null })
  return { supabase: { from, rpc } }
})

// The bell and the page both load the client lazily at the same moment; hand them the mocked
// client directly (concurrent first-time dynamic imports of a mocked module are not reliable).
vi.mock('@/features/notifications/notifications', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/notifications/notifications')>()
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

describe('notifications routes', () => {
  it.each([
    ['admin', '/admin/notifications'],
    ['member', '/portal/notifications'],
  ] as const)('%s: header bell with unread badge and the inbox page at %s', async (role, path) => {
    renderAt(path, role)
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications' })).toBeInTheDocument()
    const header = screen.getByRole('banner')
    expect(
      await within(header).findByRole('button', { name: 'Notifications, 2 unread' }),
    ).toBeInTheDocument()
    expect(within(header).getByTestId('notification-badge')).toHaveTextContent('2')
    const list = await screen.findByRole('list', { name: 'Notifications' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(list).toHaveTextContent('Fake action notice')
  })

  it('the notifications page is not offered to the other role', () => {
    renderAt('/portal/notifications', 'admin')
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Notifications' }),
    ).not.toBeInTheDocument()
  })
})
