import { useContext, useEffect, useRef, useState } from 'react'
import { QueryClientContext } from '@tanstack/react-query'
import { Bell, CheckCheck } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import type { AppRole } from '@/app/auth/auth-context'
import { Button } from '@/components/ui/button'
import { useLatestNotifications, useMarkAllRead, useMarkRead, useUnreadCount } from './hooks'
import { NotificationContent } from './NotificationItem'
import {
  areaRoot,
  badgeText,
  loadClient,
  safeLinkPath,
  type GetClient,
  type NotificationRow,
} from './notifications'

/**
 * Header bell (D29): unread badge (polled every 30 s), dropdown of the latest 10 — unread,
 * critical and action items first — mark read on click, mark all read, link to the inbox.
 * Informational only: it never approves, posts or disburses anything.
 */
export function NotificationBell({
  area,
  getClient = loadClient,
}: {
  area: AppRole
  getClient?: GetClient
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const unread = useUnreadCount(getClient)
  const latest = useLatestNotifications(open, getClient)
  const markRead = useMarkRead(getClient)
  const markAll = useMarkAllRead(getClient)
  const count = unread.data ?? 0

  useEffect(() => {
    if (!open) return
    const onPointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const openItem = (item: NotificationRow) => {
    if (item.read_at === null) markRead.mutate(item.id)
    setOpen(false)
    const link = safeLinkPath(item.link_path, area)
    if (link) void navigate(link)
  }

  const items = latest.data ?? []

  return (
    <div className="relative" ref={rootRef}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="relative"
        aria-label={count > 0 ? `Notifications, ${count} unread` : 'Notifications'}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((v) => !v)}
      >
        <Bell />
        {count > 0 ? (
          <span
            data-testid="notification-badge"
            className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] leading-none font-semibold text-white"
            aria-hidden="true"
          >
            {badgeText(count)}
          </span>
        ) : null}
      </Button>

      {open ? (
        <div
          role="region"
          aria-label="Latest notifications"
          className="absolute top-11 right-0 z-40 flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col rounded-lg border bg-background shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
            <span className="text-sm font-semibold">Notifications</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={count === 0 || markAll.isPending}
              onClick={() => markAll.mutate(undefined)}
            >
              <CheckCheck aria-hidden="true" />
              Mark all read
            </Button>
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {latest.isPending ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">Loading…</p>
            ) : latest.isError ? (
              <p className="px-3 py-4 text-sm text-danger" role="alert">
                Notifications could not be loaded.
              </p>
            ) : items.length === 0 ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">No notifications yet.</p>
            ) : (
              <ul className="divide-y" aria-label="Notifications list">
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="flex w-full px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                      onClick={() => openItem(item)}
                    >
                      <NotificationContent item={item} compact />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="border-t px-3 py-2 text-center">
            <Link
              to={`${areaRoot(area)}/notifications`}
              className="text-sm font-medium text-primary underline-offset-4 hover:underline"
              onClick={() => setOpen(false)}
            >
              View all notifications
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/**
 * The bell as mounted in the AppLayout header: rendered only under a QueryClientProvider (the
 * app always has one; bare layout renders without data fetching simply omit the bell).
 */
export function HeaderNotificationBell({ area }: { area: AppRole }) {
  const queryClient = useContext(QueryClientContext)
  return queryClient ? <NotificationBell area={area} /> : null
}
