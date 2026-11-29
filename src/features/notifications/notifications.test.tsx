import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AppRole, type AuthContextValue } from '@/app/auth/auth-context'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { NotificationBell } from './NotificationBell'
import { INBOX_LOAD_FAILED, NotificationsPage } from './NotificationsPage'
import {
  badgeText,
  compareNotifications,
  safeLinkPath,
  statusLabelTone,
  type NotificationRow,
} from './notifications'

function row(over: Partial<NotificationRow> & Pick<NotificationRow, 'id'>): NotificationRow {
  return {
    audience: 'member',
    category: 'contributions',
    severity: 'info',
    event_key: `probe:${over.id}`,
    title: `Title ${over.id}`,
    body: `Body ${over.id}`,
    entity_type: null,
    entity_id: null,
    entity_ref: null,
    link_path: null,
    status_label: null,
    created_at: '2026-11-01T00:00:00Z',
    read_at: null,
    ...over,
  }
}

type RpcCall = { fn: string; args: Record<string, unknown> }

/**
 * In-memory stand-in for PostgREST: applies the eq / is / not filters, the server ordering
 * (unread, severity, newest), count/head and range/limit, and the two read RPCs.
 */
function fakeClient(initial: NotificationRow[], opts: { fail?: boolean } = {}) {
  const rows = initial.map((r) => ({ ...r }))
  const calls: RpcCall[] = []
  const from = () => {
    const filters: ((r: NotificationRow) => boolean)[] = []
    let head = false
    let window: [number, number] | null = null
    const builder = {
      select: (_cols: string, o?: { head?: boolean }) => {
        head = !!o?.head
        return builder
      },
      order: () => builder,
      eq: (c: keyof NotificationRow, v: unknown) => {
        filters.push((r) => r[c] === v)
        return builder
      },
      is: (c: keyof NotificationRow, v: unknown) => {
        filters.push((r) => r[c] === v)
        return builder
      },
      not: (c: keyof NotificationRow, _op: string, v: unknown) => {
        filters.push((r) => r[c] !== v)
        return builder
      },
      limit: (n: number) => {
        window = [0, n - 1]
        return builder
      },
      range: (a: number, b: number) => {
        window = [a, b]
        return builder
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        if (opts.fail) {
          return Promise.resolve({ data: null, count: null, error: { message: 'boom' } }).then(
            resolve,
            reject,
          )
        }
        const all = rows.filter((r) => filters.every((f) => f(r))).sort(compareNotifications)
        const page = window ? all.slice(window[0], window[1] + 1) : all
        return Promise.resolve({
          data: head ? null : page.map((r) => ({ ...r })),
          count: all.length,
          error: null,
        }).then(resolve, reject)
      },
    }
    return builder
  }
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args })
    const now = '2026-11-29T00:00:00Z'
    if (fn === 'mark_notification_read') {
      const r = rows.find((x) => x.id === args.p_notification_id)
      if (!r) return { data: null, error: { message: 'notification not found' } }
      const was = r.read_at === null
      r.read_at ??= now
      return { data: was, error: null }
    }
    if (fn === 'mark_all_notifications_read') {
      let n = 0
      for (const r of rows) {
        if (r.read_at === null && (!args.p_category || r.category === args.p_category)) {
          r.read_at = now
          n += 1
        }
      }
      return { data: n, error: null }
    }
    return { data: null, error: { message: `unexpected rpc ${fn}` } }
  }
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { getClient: vi.fn(async () => client), calls, rows }
}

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

function renderWith(ui: ReactNode, role: AppRole, path = role === 'admin' ? '/admin' : '/portal') {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthContext.Provider value={authFor(role)}>
        <MemoryRouter initialEntries={[path]}>
          {ui}
          <Path />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

const MEMBER_ROWS: NotificationRow[] = [
  row({ id: 'old-read', title: 'Read info', read_at: '2026-11-02T00:00:00Z' }),
  row({
    id: 'info-new',
    title: 'Payment verified & posted',
    created_at: '2026-11-20T00:00:00Z',
    link_path: '/portal/contributions',
    entity_ref: 'PS-000001',
    status_label: 'Verified & posted',
  }),
  row({
    id: 'action',
    title: 'Payment confirmation rejected',
    severity: 'action',
    created_at: '2026-11-03T00:00:00Z',
    link_path: '/portal/payments',
    status_label: 'Rejected',
  }),
  row({
    id: 'critical',
    title: 'Critical notice',
    severity: 'critical',
    category: 'account',
    created_at: '2026-11-01T00:00:00Z',
    link_path: '/admin/members',
  }),
  row({
    id: 'loan',
    title: 'Loan released',
    category: 'loans',
    created_at: '2026-11-10T00:00:00Z',
  }),
]

describe('notification helpers', () => {
  it('orders unread first, then critical → action → info, then newest first', () => {
    expect([...MEMBER_ROWS].sort(compareNotifications).map((r) => r.id)).toEqual([
      'critical',
      'action',
      'info-new',
      'loan',
      'old-read',
    ])
  })

  it("keeps links inside the caller's own area", () => {
    expect(safeLinkPath('/portal/loans/abc', 'member')).toBe('/portal/loans/abc')
    expect(safeLinkPath('/portal', 'member')).toBe('/portal')
    expect(safeLinkPath('/admin/members', 'member')).toBeNull()
    expect(safeLinkPath('/portal-evil', 'member')).toBeNull()
    expect(safeLinkPath('https://example.test/portal', 'member')).toBeNull()
    expect(safeLinkPath(null, 'admin')).toBeNull()
    expect(safeLinkPath('/admin/payments', 'admin')).toBe('/admin/payments')
  })

  it('never colours a pending status as completed', () => {
    expect(statusLabelTone('Pending verification')).toBe('warning')
    expect(statusLabelTone('Approved – Ready to Post')).toBe('warning')
    expect(statusLabelTone('Approved – awaiting release')).toBe('warning')
    expect(statusLabelTone('Verified & posted')).toBe('success')
    expect(statusLabelTone('Rejected')).toBe('danger')
  })

  it('caps the badge text at 99+', () => {
    expect(badgeText(7)).toBe('7')
    expect(badgeText(120)).toBe('99+')
  })
})

describe('NotificationBell', () => {
  it('shows the unread badge and the latest items, critical and action first', async () => {
    const fake = fakeClient(MEMBER_ROWS)
    renderWith(<NotificationBell area="member" getClient={fake.getClient} />, 'member')
    const bell = await screen.findByRole('button', { name: 'Notifications, 4 unread' })
    expect(screen.getByTestId('notification-badge')).toHaveTextContent('4')

    fireEvent.click(bell)
    const panel = screen.getByRole('region', { name: 'Latest notifications' })
    const list = await within(panel).findByRole('list', { name: 'Notifications list' })
    const titles = within(list)
      .getAllByRole('button')
      .map((b) => b.querySelector('span.text-sm')?.textContent)
    expect(titles).toEqual([
      'Critical notice',
      'Payment confirmation rejected',
      'Payment verified & posted',
      'Loan released',
      'Read info',
    ])
    expect(list.querySelectorAll('[data-severity="critical"]')).toHaveLength(1)
    expect(list.querySelectorAll('[data-severity="action"]')).toHaveLength(1)
    expect(within(list).getAllByRole('img', { name: 'Unread' })).toHaveLength(4)
    expect(within(panel).getByRole('link', { name: 'View all notifications' })).toHaveAttribute(
      'href',
      '/portal/notifications',
    )
  })

  it('clicking an item marks it read and follows its link', async () => {
    const fake = fakeClient(MEMBER_ROWS)
    renderWith(<NotificationBell area="member" getClient={fake.getClient} />, 'member')
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 4 unread' }))
    fireEvent.click(await screen.findByRole('button', { name: /Payment verified & posted/ }))
    await waitFor(() =>
      expect(fake.calls).toContainEqual({
        fn: 'mark_notification_read',
        args: { p_notification_id: 'info-new' },
      }),
    )
    expect(screen.getByTestId('path')).toHaveTextContent('/portal/contributions')
    expect(screen.queryByRole('region', { name: 'Latest notifications' })).not.toBeInTheDocument()
    expect(
      await screen.findByRole('button', { name: 'Notifications, 3 unread' }),
    ).toBeInTheDocument()
  })

  it("never follows a link outside the caller's area", async () => {
    const fake = fakeClient(MEMBER_ROWS)
    renderWith(<NotificationBell area="member" getClient={fake.getClient} />, 'member')
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 4 unread' }))
    fireEvent.click(await screen.findByRole('button', { name: /Critical notice/ }))
    await waitFor(() => expect(fake.calls).toHaveLength(1))
    expect(screen.getByTestId('path')).toHaveTextContent('/portal')
    expect(screen.getByTestId('path')).not.toHaveTextContent('/admin')
  })

  it('mark all read clears the badge', async () => {
    const fake = fakeClient(MEMBER_ROWS)
    renderWith(<NotificationBell area="admin" getClient={fake.getClient} />, 'admin')
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 4 unread' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }))
    await waitFor(() =>
      expect(fake.calls).toContainEqual({ fn: 'mark_all_notifications_read', args: {} }),
    )
    expect(await screen.findByRole('button', { name: 'Notifications' })).toBeInTheDocument()
    expect(screen.queryByTestId('notification-badge')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View all notifications' })).toHaveAttribute(
      'href',
      '/admin/notifications',
    )
  })

  it('no badge without unread notifications; Escape closes the dropdown', async () => {
    const fake = fakeClient([row({ id: 'r', read_at: '2026-11-02T00:00:00Z' })])
    renderWith(<NotificationBell area="member" getClient={fake.getClient} />, 'member')
    const bell = await screen.findByRole('button', { name: 'Notifications' })
    await waitFor(() => expect(fake.getClient).toHaveBeenCalled())
    expect(screen.queryByTestId('notification-badge')).not.toBeInTheDocument()
    fireEvent.click(bell)
    expect(screen.getByRole('region', { name: 'Latest notifications' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Latest notifications' })).not.toBeInTheDocument()
  })
})

describe('NotificationsPage', () => {
  it('lists notifications with reference, status and severity, unread first', async () => {
    const fake = fakeClient(MEMBER_ROWS)
    renderWith(<NotificationsPage area="member" getClient={fake.getClient} />, 'member')
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications' })).toBeInTheDocument()
    const list = await screen.findByRole('list', { name: 'Notifications' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(5)
    expect(items[0]).toHaveTextContent('Critical notice')
    expect(items[4]).toHaveTextContent('Read info')
    expect(within(items[2]!).getByText('· PS-000001')).toBeInTheDocument()
    expect(within(items[2]!).getByText('Verified & posted')).toBeInTheDocument()
    expect(
      within(items[4]!).queryByRole('button', { name: /Mark .* read/ }),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId('inbox-page')).toHaveTextContent('Page 1 of 1 · 5 notifications')
  })

  it('filters by category and by read state', async () => {
    const fake = fakeClient(MEMBER_ROWS)
    renderWith(<NotificationsPage area="member" getClient={fake.getClient} />, 'member')
    await screen.findByRole('list', { name: 'Notifications' })
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'loans' } })
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Notifications' })).getAllByRole('listitem'),
      ).toHaveLength(1),
    )
    expect(screen.getByRole('list', { name: 'Notifications' })).toHaveTextContent('Loan released')

    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'all' } })
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'read' } })
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Notifications' })).getAllByRole('listitem'),
      ).toHaveLength(1),
    )
    expect(screen.getByRole('list', { name: 'Notifications' })).toHaveTextContent('Read info')

    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'unread' } })
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Notifications' })).getAllByRole('listitem'),
      ).toHaveLength(4),
    )
  })

  it('marks one read, and marks all read within the selected category', async () => {
    const fake = fakeClient(MEMBER_ROWS)
    renderWith(<NotificationsPage area="member" getClient={fake.getClient} />, 'member')
    fireEvent.click(await screen.findByRole('button', { name: 'Mark "Loan released" read' }))
    await waitFor(() =>
      expect(fake.calls).toContainEqual({
        fn: 'mark_notification_read',
        args: { p_notification_id: 'loan' },
      }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Mark "Loan released" read' }),
      ).not.toBeInTheDocument(),
    )

    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'contributions' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all Contributions read' }))
    await waitFor(() =>
      expect(fake.calls).toContainEqual({
        fn: 'mark_all_notifications_read',
        args: { p_category: 'contributions' },
      }),
    )
    expect(fake.rows.find((r) => r.id === 'critical')?.read_at).toBeNull()
    expect(fake.rows.find((r) => r.id === 'action')?.read_at).not.toBeNull()
  })

  it('clicking a notification opens its link', async () => {
    const fake = fakeClient(MEMBER_ROWS)
    renderWith(<NotificationsPage area="member" getClient={fake.getClient} />, 'member')
    fireEvent.click(
      await screen.findByRole('button', { name: /^Action needed Payment confirmation rejected/ }),
    )
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/portal/payments'))
  })

  it('paginates', async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      row({
        id: `n${String(i).padStart(2, '0')}`,
        created_at: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
      }),
    )
    const fake = fakeClient(many)
    renderWith(<NotificationsPage area="admin" getClient={fake.getClient} />, 'admin')
    const list = await screen.findByRole('list', { name: 'Notifications' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(20)
    expect(screen.getByTestId('inbox-page')).toHaveTextContent('Page 1 of 2 · 25 notifications')
    expect(screen.getByRole('button', { name: /Previous/ })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    await waitFor(() => expect(screen.getByTestId('inbox-page')).toHaveTextContent('Page 2 of 2'))
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Notifications' })).getAllByRole('listitem'),
      ).toHaveLength(5),
    )
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled()
  })

  it('shows an error when loading fails', async () => {
    const fake = fakeClient(MEMBER_ROWS, { fail: true })
    renderWith(<NotificationsPage area="member" getClient={fake.getClient} />, 'member')
    expect(await screen.findByRole('alert')).toHaveTextContent(INBOX_LOAD_FAILED)
  })
})
