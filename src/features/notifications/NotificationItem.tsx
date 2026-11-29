import { Info, OctagonAlert, TriangleAlert, type LucideIcon } from 'lucide-react'
import { StatusBadge } from '@/components/ui/status-badge'
import { cn } from '@/lib/utils'
import {
  CATEGORY_LABELS,
  SEVERITY_LABELS,
  formatNotificationTime,
  statusLabelTone,
  type NotificationRow,
  type NotificationSeverity,
} from './notifications'

const SEVERITY_STYLE: Record<NotificationSeverity, { icon: LucideIcon; className: string }> = {
  critical: { icon: OctagonAlert, className: 'bg-danger-soft text-danger' },
  action: { icon: TriangleAlert, className: 'bg-warning-soft text-warning' },
  info: { icon: Info, className: 'bg-info-soft text-info' },
}

export function SeverityIcon({ severity }: { severity: NotificationSeverity }) {
  const { icon: Icon, className } = SEVERITY_STYLE[severity]
  return (
    <span
      data-severity={severity}
      className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', className)}
    >
      <Icon className="size-4" aria-hidden="true" />
      <span className="sr-only">{SEVERITY_LABELS[severity]}</span>
    </span>
  )
}

/** One notification: severity icon, title, message, reference, status, date/time, category. */
export function NotificationContent({
  item,
  compact = false,
}: {
  item: NotificationRow
  compact?: boolean
}) {
  const unread = item.read_at === null
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3">
      <SeverityIcon severity={item.severity} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-start gap-2">
          <span className={cn('min-w-0 flex-1 text-sm', unread ? 'font-semibold' : 'font-medium')}>
            {item.title}
          </span>
          {unread ? (
            <span
              className="mt-1.5 size-2 shrink-0 rounded-full bg-primary"
              aria-label="Unread"
              role="img"
            />
          ) : null}
        </div>
        {item.body ? (
          <p className={cn('text-sm text-muted-foreground', compact && 'line-clamp-2')}>
            {item.body}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <time dateTime={item.created_at}>{formatNotificationTime(item.created_at)}</time>
          {compact ? null : <span>· {CATEGORY_LABELS[item.category]}</span>}
          {item.entity_ref ? <span className="font-mono">· {item.entity_ref}</span> : null}
          {item.status_label ? (
            <StatusBadge
              status={item.status_label}
              label={item.status_label}
              tone={statusLabelTone(item.status_label)}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}
