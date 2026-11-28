import { cn } from '@/lib/utils'

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

/**
 * One colour per meaning, used everywhere a status appears. Keys are normalised
 * (lower-case, spaces/underscores/hyphens collapsed to a single space).
 */
const STATUS_TONES: Record<string, StatusTone> = {
  pending: 'warning',
  'for review': 'warning',
  submitted: 'warning',
  'under review': 'warning',
  verified: 'success',
  approved: 'success',
  active: 'success',
  'fully paid': 'success',
  paid: 'success',
  completed: 'success',
  released: 'info',
  current: 'info',
  distributed: 'info',
  rejected: 'danger',
  overdue: 'danger',
  defaulted: 'danger',
  cancelled: 'neutral',
  canceled: 'neutral',
  inactive: 'neutral',
  suspended: 'danger',
  reversed: 'neutral',
  closed: 'neutral',
  draft: 'neutral',
}

const TONE_CLASS: Record<StatusTone, string> = {
  neutral: 'bg-muted text-muted-foreground border-border',
  info: 'bg-info-soft text-info border-info/30',
  success: 'bg-success-soft text-success border-success/30',
  warning: 'bg-warning-soft text-warning border-warning/30',
  danger: 'bg-danger-soft text-danger border-danger/30',
}

export function normalizeStatus(status: string): string {
  return status
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
}

/** Tone for a status label; unknown statuses are neutral. */
export function statusTone(status: string): StatusTone {
  return STATUS_TONES[normalizeStatus(status)] ?? 'neutral'
}

/** Human label: "fully_paid" → "Fully Paid". */
export function statusLabel(status: string): string {
  return normalizeStatus(status).replace(/\b\w/g, (c) => c.toUpperCase())
}

export function StatusBadge({
  status,
  tone,
  tooltip,
  label,
  className,
}: {
  status: string
  /** Override the mapped tone (rarely needed). */
  tone?: StatusTone
  /** Reason shown on hover (e.g. why a loan is Overdue); also exposed as the accessible description. */
  tooltip?: string
  /** Display text instead of the title-cased status (e.g. a sentence with an amount). */
  label?: string
  className?: string
}) {
  const resolved = tone ?? statusTone(status)
  return (
    <span
      data-tone={resolved}
      title={tooltip}
      aria-description={tooltip}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        TONE_CLASS[resolved],
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {label ?? statusLabel(status)}
    </span>
  )
}
