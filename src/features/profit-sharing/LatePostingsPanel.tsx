/**
 * S31 · D22 "Late-posted transactions": ledger rows dated inside a profit period whose net profit
 * was already approved. The database accepts and flags them; by default (Option A) they count in
 * the period they were entered, so approved figures never move. The admin can confirm Option A,
 * or — after reopening the original period through an approved adjustment — restate the item
 * into its original period (Option B). Both need a reason. Shown on the period page (filtered)
 * and on the finance page (all).
 */
import { useState } from 'react'
import { Card } from '@/components/ui/cards'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { parseExactCentavos } from '@/features/finance/ledger'
import { useLatePostings, useResolveLatePosting } from './hooks'
import {
  formatAmount,
  LATE_STATUS_LABELS,
  loadClient,
  type GetClient,
  type LatePostingRow,
} from './periods'

export const LATE_LOAD_FAILED = 'Could not load the late-posted transactions.'

type Pending = { row: LatePostingRow; option: 'current' | 'restate' }

const signed = (r: LatePostingRow) => {
  const amount = parseExactCentavos(r.amount_centavos)
  return formatAmount(r.direction === 'out' ? -amount : amount)
}

export function LatePostingsPanel({
  periodId = null,
  getClient = loadClient,
}: {
  periodId?: string | null
  getClient?: GetClient
}) {
  const late = useLatePostings(periodId, getClient)
  const resolve = useResolveLatePosting(getClient)
  const [pending, setPending] = useState<Pending | null>(null)
  const [reason, setReason] = useState('')
  const rows = late.data ?? []

  const open = (row: LatePostingRow, option: Pending['option']) => {
    setReason('')
    setPending({ row, option })
  }

  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Late-posted transactions</h2>
      <p className="text-sm text-muted-foreground">
        Entries dated inside an approved period. They are counted in an open period (the one
        containing the approval date, else the next one), so approved figures never change, unless
        restated into their reopened original period.
      </p>
      {late.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {LATE_LOAD_FAILED}
        </p>
      ) : null}
      {rows.length === 0 && !late.isLoading ? (
        <p className="text-sm text-muted-foreground">No late postings.</p>
      ) : null}
      {rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table aria-label="Late-posted transactions" className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="py-1 pr-3">Transaction</th>
                <th className="py-1 pr-3">Original date</th>
                <th className="py-1 pr-3">Entered</th>
                <th className="py-1 pr-3">By</th>
                <th className="py-1 pr-3 text-right">Amount</th>
                <th className="py-1 pr-3">Affected period</th>
                <th className="py-1 pr-3">Status</th>
                <th className="py-1">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t align-top">
                  <td className="py-1 pr-3">{`${r.txn_code} · ${r.txn_type}`}</td>
                  <td className="py-1 pr-3">{r.original_txn_date}</td>
                  <td className="py-1 pr-3">{r.entered_at}</td>
                  <td className="py-1 pr-3">{r.entered_by_name ?? r.entered_by}</td>
                  <td className="py-1 pr-3 text-right tabular-nums">{signed(r)}</td>
                  <td className="py-1 pr-3">{r.affected_period_code}</td>
                  <td className="py-1 pr-3">
                    <StatusBadge
                      status={r.status}
                      tone={r.status === 'flagged' ? 'warning' : 'success'}
                      label={LATE_STATUS_LABELS[r.status]}
                    />
                    {r.status === 'flagged' ? (
                      <div className="text-xs text-muted-foreground">
                        {r.attributed_period_code
                          ? `booked ${r.booking_on} · counted in ${r.attributed_period_code}`
                          : `booked ${r.booking_on} · unassigned until an open period exists`}
                      </div>
                    ) : (
                      <div className="text-xs text-muted-foreground">
                        {`${r.attributed_period_code ?? ''}${r.self_resolved ? ' · self-resolved' : ''} · ${r.resolution_reason ?? ''}`}
                      </div>
                    )}
                  </td>
                  <td className="py-1">
                    {r.status === 'flagged' ? (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label={`Keep ${r.txn_code} in the current period`}
                          onClick={() => open(r, 'current')}
                        >
                          Keep in current period
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!r.can_restate}
                          title={
                            r.can_restate
                              ? undefined
                              : `Reopen ${r.affected_period_code} through an adjustment first`
                          }
                          aria-label={`Restate ${r.txn_code} into ${r.affected_period_code}`}
                          onClick={() => open(r, 'restate')}
                        >
                          Restate original period
                        </Button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(next) => {
          if (!next) setPending(null)
        }}
        title={
          pending?.option === 'restate'
            ? `Restate into ${pending.row.affected_period_code}?`
            : 'Keep in the current period?'
        }
        description={
          pending?.option === 'restate'
            ? 'The item will count in its original (reopened) period; re-approve that period to produce the revised figures.'
            : 'The item stays counted in its open target period; approved periods are unchanged. Refused if that period is no longer open.'
        }
        confirmLabel="Resolve"
        onConfirm={async () => {
          if (!pending) return
          if (reason.trim() === '') throw new Error('Enter a reason.')
          await resolve.mutateAsync({ id: pending.row.id, option: pending.option, reason })
        }}
      >
        <div className="space-y-2">
          <label htmlFor="late-reason" className="text-sm font-medium">
            Reason
          </label>
          <Input id="late-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </ConfirmDialog>
    </Card>
  )
}
