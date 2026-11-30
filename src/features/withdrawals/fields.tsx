import type { ReactNode } from 'react'
import { StatusBadge } from '@/components/ui/status-badge'
import { STATUS_BADGE, STATUS_LABELS, formatAmount, type WithdrawalRequest } from './withdrawals'

export const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'
export const TEXTAREA_CLASS =
  'flex min-h-20 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

export function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string
  label: string
  error?: string | undefined
  hint?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function RequestStatusBadge({ status }: { status: WithdrawalRequest['status'] }) {
  return <StatusBadge status={STATUS_BADGE[status]} label={STATUS_LABELS[status]} />
}

/** The three D32 amounts, side by side. */
export function ThreeAmounts({ r }: { r: WithdrawalRequest }) {
  return (
    <dl className="grid grid-cols-3 gap-2 text-sm" data-testid="three-amounts">
      <div>
        <dt className="text-xs text-muted-foreground">Requested</dt>
        <dd className="font-medium tabular-nums">{formatAmount(r.requested)}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Approved</dt>
        <dd className="font-medium tabular-nums">{formatAmount(r.approved)}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Released</dt>
        <dd className="font-medium tabular-nums">{formatAmount(r.released)}</dd>
      </div>
    </dl>
  )
}
