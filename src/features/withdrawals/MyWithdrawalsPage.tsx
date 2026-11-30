import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { ConfirmDialog } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { formatExactPHP } from '@/features/contributions/summaries'
import { useMyContributionTotals } from '@/features/portal/hooks'
import { todayInManila, type ISODate } from '@/lib/dates'
import { Field, RequestStatusBadge, TEXTAREA_CLASS, ThreeAmounts } from './fields'
import { useMyWithdrawalRequests, useWithdrawalAction } from './hooks'
import {
  NOT_DEDUCTED_NOTE,
  PENDING_APPROVED_LABEL,
  SAVINGS_INFO_NOTE,
  formatAmount,
  invalidProps,
  isOpen,
  loadClient,
  openSummary,
  requiredMessage,
  validateRequest,
  type FieldErrors,
  type GetClient,
  type WithdrawalRequest,
} from './withdrawals'

export const MY_REQUESTS_LOAD_FAILED = 'Your withdrawal requests could not be loaded.'
export const REQUEST_SUBMITTED =
  'Request submitted. It is pending review — nothing has been deducted from your savings.'

function RequestForm({ getClient, today }: { getClient: GetClient; today: ISODate }) {
  const totals = useMyContributionTotals(getClient)
  const requests = useMyWithdrawalRequests(getClient)
  const action = useWithdrawalAction(getClient)
  // D36: Available Savings = savings − Pending Approved Withdrawal (approved, not yet released).
  const savings = totals.isPending || totals.isError ? null : (totals.data?.totalSavings ?? 0n)
  const reserved = openSummary(requests.data ?? []).approvedAwaitingRelease
  const available = savings === null ? 0n : savings - reserved
  const money = (v: bigint | null) =>
    totals.isPending ? '…' : v === null ? '—' : formatExactPHP(v)
  const [values, setValues] = useState({ amount: '', releaseDate: '', reason: '' })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setMessage(null)
    setFailure(null)
    const v = validateRequest(values, today)
    if (!v.ok) {
      setErrors(v.errors)
      return
    }
    setErrors({})
    try {
      await action.mutateAsync({ kind: 'submit', ...v.value })
      setValues({ amount: '', releaseDate: '', reason: '' })
      setMessage(REQUEST_SUBMITTED)
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'The request could not be submitted.')
    }
  }

  const set = (k: keyof typeof values) => (ev: { target: { value: string } }) =>
    setValues((s) => ({ ...s, [k]: ev.target.value }))

  return (
    <Card className="flex flex-col gap-4 p-4" aria-labelledby="new-withdrawal-request">
      <div>
        <h2 id="new-withdrawal-request" className="text-sm font-semibold">
          Request a withdrawal
        </h2>
        <p className="text-xs text-muted-foreground">{NOT_DEDUCTED_NOTE}</p>
      </div>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3" data-testid="current-savings">
        <div>
          <dt className="text-xs text-muted-foreground">Current savings</dt>
          <dd className="font-medium tabular-nums">{money(savings)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{PENDING_APPROVED_LABEL}</dt>
          <dd className="font-medium tabular-nums" data-testid="pending-approved">
            {requests.isError ? '—' : formatExactPHP(reserved)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Available savings</dt>
          <dd className="font-medium tabular-nums" data-testid="available-savings">
            {requests.isError || savings === null ? '—' : formatExactPHP(available)}
          </dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">{SAVINGS_INFO_NOTE}</p>
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        <fieldset disabled={action.isPending} className="grid gap-4 sm:grid-cols-2">
          <Field id="wr-amount" label="Amount (PHP)" error={errors.amount}>
            <Input
              id="wr-amount"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={values.amount}
              onChange={set('amount')}
              {...invalidProps('wr-amount', errors.amount)}
            />
          </Field>
          <Field
            id="wr-date"
            label="Preferred release date (optional)"
            error={errors.releaseDate}
            hint="Informational only — the money moves on the actual release date."
          >
            <Input
              id="wr-date"
              type="date"
              min={today}
              value={values.releaseDate}
              onChange={set('releaseDate')}
              {...invalidProps('wr-date', errors.releaseDate)}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field id="wr-reason" label="Reason (optional)" error={errors.reason}>
              <textarea
                id="wr-reason"
                className={TEXTAREA_CLASS}
                value={values.reason}
                onChange={set('reason')}
                {...invalidProps('wr-reason', errors.reason)}
              />
            </Field>
          </div>
        </fieldset>
        {failure ? (
          <p role="alert" className="text-sm text-danger">
            {failure}
          </p>
        ) : null}
        {message ? (
          <p role="status" className="text-sm text-success">
            {message}
          </p>
        ) : null}
        <div>
          <Button type="submit" disabled={action.isPending}>
            {action.isPending ? 'Submitting…' : 'Submit request'}
          </Button>
        </div>
      </form>
    </Card>
  )
}

function RespondBox({ r, getClient }: { r: WithdrawalRequest; getClient: GetClient }) {
  const action = useWithdrawalAction(getClient)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const id = `wr-response-${r.id}`
  const send = async (e: FormEvent) => {
    e.preventDefault()
    const msg = requiredMessage('Response', text)
    if (msg) {
      setError(msg)
      return
    }
    setError(null)
    try {
      await action.mutateAsync({ kind: 'respond', id: r.id, response: text.trim() })
      setText('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The response could not be sent.')
    }
  }
  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => void send(e)} noValidate>
      <Field id={id} label="Your response" error={error ?? undefined}>
        <textarea
          id={id}
          className={TEXTAREA_CLASS}
          value={text}
          onChange={(e) => setText(e.target.value)}
          {...invalidProps(id, error)}
        />
      </Field>
      <div>
        <Button type="submit" size="sm" disabled={action.isPending}>
          Send response
        </Button>
      </div>
    </form>
  )
}

function RequestItem({ r, getClient }: { r: WithdrawalRequest; getClient: GetClient }) {
  const action = useWithdrawalAction(getClient)
  const [confirmCancel, setConfirmCancel] = useState(false)
  return (
    <li
      className="flex flex-col gap-3 py-4"
      data-testid="withdrawal-request"
      data-status={r.status}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{r.code}</span>
        <RequestStatusBadge status={r.status} />
      </div>
      <ThreeAmounts r={r} />
      {r.approved !== null && r.approved !== r.requested && r.decisionReason ? (
        <p className="text-sm text-muted-foreground">
          Approved amount differs from your request: {r.decisionReason}
        </p>
      ) : null}
      {r.status === 'approved' ? (
        <p className="text-sm text-muted-foreground">
          Approved — nothing is deducted until the withdrawal is released.
        </p>
      ) : null}
      {r.status === 'released' && r.releasedOn ? (
        <p className="text-sm">
          Released {formatAmount(r.released)} on {r.releasedOn}.
        </p>
      ) : null}
      {r.status === 'rejected' ? (
        <p className="text-sm text-danger" data-testid="rejection-reason">
          Rejection reason: {r.rejectionReason}
        </p>
      ) : null}
      {r.infoRequest && (r.status === 'needs_info' || r.memberResponse) ? (
        <div className="rounded-md border p-3 text-sm">
          <p>
            <span className="font-medium">Treasurer asked:</span> {r.infoRequest}
          </p>
          {r.memberResponse && r.status !== 'needs_info' ? (
            <p>
              <span className="font-medium">You answered:</span> {r.memberResponse}
            </p>
          ) : null}
        </div>
      ) : null}
      {r.status === 'needs_info' ? <RespondBox r={r} getClient={getClient} /> : null}
      {r.status === 'pending' || r.status === 'needs_info' ? (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => setConfirmCancel(true)}>
            Cancel request
          </Button>
          <ConfirmDialog
            open={confirmCancel}
            onOpenChange={setConfirmCancel}
            title={`Cancel ${r.code}?`}
            description="The request will be closed. You can submit a new one at any time."
            confirmLabel="Cancel request"
            cancelLabel="Keep request"
            destructive
            onConfirm={async () => {
              await action.mutateAsync({ kind: 'cancel', id: r.id })
            }}
          />
        </div>
      ) : null}
    </li>
  )
}

/** Member portal "Withdrawals" page (S37c / D32). */
export function MyWithdrawalsPage({
  getClient = loadClient,
  today,
}: {
  getClient?: GetClient
  today?: ISODate
}) {
  const requests = useMyWithdrawalRequests(getClient)
  return (
    <>
      <PageHeader
        title="Withdrawals"
        description="Request a savings withdrawal and follow it until the money is released."
      />
      <RequestForm getClient={getClient} today={today ?? todayInManila()} />
      <Card className="flex flex-col gap-2 p-4" aria-labelledby="my-withdrawal-requests">
        <h2 id="my-withdrawal-requests" className="text-sm font-semibold">
          My requests
        </h2>
        {requests.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading…
          </p>
        ) : requests.isError ? (
          <p role="alert" className="text-sm text-danger">
            {MY_REQUESTS_LOAD_FAILED}
          </p>
        ) : requests.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No withdrawal requests yet.</p>
        ) : (
          <ul className="divide-y" aria-label="My withdrawal requests">
            {requests.data.map((r) => (
              <RequestItem key={r.id} r={r} getClient={getClient} />
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}

/** Member dashboard: open requests summary (same source as the Withdrawals page). */
export function OpenWithdrawalsSummary({ getClient = loadClient }: { getClient?: GetClient }) {
  const requests = useMyWithdrawalRequests(getClient)
  if (requests.isPending || requests.isError) return null
  const s = openSummary(requests.data)
  const open = requests.data.filter(isOpen)
  return (
    <Card className="flex flex-col gap-2 p-4" aria-labelledby="open-withdrawals">
      <div className="flex items-center justify-between gap-2">
        <h2 id="open-withdrawals" className="text-sm font-semibold">
          Withdrawal requests
        </h2>
        <Link to="/portal/withdrawals" className="text-sm underline">
          {s.count === 0 ? 'Request a withdrawal' : 'View requests'}
        </Link>
      </div>
      {s.count === 0 ? (
        <p className="text-sm text-muted-foreground">No open withdrawal requests.</p>
      ) : (
        <>
          <p className="text-sm" data-testid="open-withdrawals-summary">
            {s.count} open request{s.count === 1 ? '' : 's'}
            {s.needsInfo > 0
              ? ` · ${s.needsInfo} need${s.needsInfo === 1 ? 's' : ''} your response`
              : ''}
            {s.approvedAwaitingRelease > 0n
              ? ` · ${PENDING_APPROVED_LABEL} ${formatExactPHP(s.approvedAwaitingRelease)}`
              : ''}
          </p>
          <ul className="text-sm" aria-label="Open withdrawal requests">
            {open.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 py-1">
                <span>
                  {r.code} · {formatAmount(r.approved ?? r.requested)}
                </span>
                <RequestStatusBadge status={r.status} />
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{NOT_DEDUCTED_NOTE}</p>
        </>
      )}
    </Card>
  )
}
