import { useState } from 'react'
import { Check, CheckCheck, ChevronLeft, ChevronRight } from 'lucide-react'
import { useNavigate } from 'react-router'
import type { AppRole } from '@/app/auth/auth-context'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { useInbox, useMarkAllRead, useMarkRead } from './hooks'
import { NotificationContent } from './NotificationItem'
import {
  CATEGORIES,
  CATEGORY_LABELS,
  PAGE_SIZE,
  loadClient,
  safeLinkPath,
  type GetClient,
  type InboxFilter,
  type NotificationCategory,
  type NotificationRow,
  type ReadFilter,
} from './notifications'

const SELECT_CLASS =
  'flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm'

export const INBOX_LOAD_FAILED = 'Notifications could not be loaded.'

/**
 * Notification inbox / history (D29) for /admin/notifications and /portal/notifications:
 * category and read/unread filters, unread → critical → action → info → newest ordering,
 * mark read, mark all read (respecting the category filter), pagination, click → link.
 */
export function NotificationsPage({
  area,
  getClient = loadClient,
}: {
  area: AppRole
  getClient?: GetClient
}) {
  const navigate = useNavigate()
  const [filter, setFilter] = useState<InboxFilter>({ category: 'all', read: 'all', page: 0 })
  const inbox = useInbox(filter, getClient)
  const markRead = useMarkRead(getClient)
  const markAll = useMarkAllRead(getClient)

  const total = inbox.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const rows = inbox.data?.rows ?? []
  const category = filter.category === 'all' ? undefined : filter.category

  const open = (item: NotificationRow) => {
    if (item.read_at === null) markRead.mutate(item.id)
    const link = safeLinkPath(item.link_path, area)
    if (link) void navigate(link)
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Notifications"
        description="Alerts about your records. Notifications are informational only — they never approve, post or change any balance."
        actions={
          <Button
            type="button"
            variant="outline"
            disabled={markAll.isPending}
            onClick={() => markAll.mutate(category)}
          >
            <CheckCheck aria-hidden="true" />
            {category ? `Mark all ${CATEGORY_LABELS[category]} read` : 'Mark all read'}
          </Button>
        }
      />

      <Card className="flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="nt-category">
            Category
            <select
              id="nt-category"
              className={SELECT_CLASS}
              value={filter.category}
              onChange={(e) =>
                setFilter((f) => ({
                  ...f,
                  category: e.target.value as NotificationCategory | 'all',
                  page: 0,
                }))
              }
            >
              <option value="all">All categories</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="nt-read">
            Show
            <select
              id="nt-read"
              className={SELECT_CLASS}
              value={filter.read}
              onChange={(e) =>
                setFilter((f) => ({ ...f, read: e.target.value as ReadFilter, page: 0 }))
              }
            >
              <option value="all">All</option>
              <option value="unread">Unread</option>
              <option value="read">Read</option>
            </select>
          </label>
        </div>

        {inbox.isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : inbox.isError ? (
          <p className="text-sm text-danger" role="alert">
            {INBOX_LOAD_FAILED}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No notifications match these filters.</p>
        ) : (
          <ul className="divide-y rounded-md border" aria-label="Notifications">
            {rows.map((item) => (
              <li key={item.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 rounded-md text-left focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  onClick={() => open(item)}
                >
                  <NotificationContent item={item} />
                </button>
                {item.read_at === null ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="self-end sm:self-start"
                    aria-label={`Mark "${item.title}" read`}
                    onClick={() => markRead.mutate(item.id)}
                  >
                    <Check aria-hidden="true" />
                    Mark read
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground" data-testid="inbox-page">
            Page {filter.page + 1} of {pages} · {total} notification{total === 1 ? '' : 's'}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={filter.page === 0}
              onClick={() => setFilter((f) => ({ ...f, page: Math.max(0, f.page - 1) }))}
            >
              <ChevronLeft aria-hidden="true" />
              Previous
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={filter.page + 1 >= pages}
              onClick={() => setFilter((f) => ({ ...f, page: f.page + 1 }))}
            >
              Next
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
