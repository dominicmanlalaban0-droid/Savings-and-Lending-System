import { useMemo, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Link } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS } from '@/features/contributions/contributions'
import { formatExactPHP } from '@/features/contributions/summaries'
import { todayInManila } from '@/lib/dates'
import { Field, RequestStatusBadge, SELECT_CLASS, TEXTAREA_CLASS, ThreeAmounts } from './fields'
import { useFundAccounts, useWithdrawalAction, useWithdrawalQueue } from './hooks'
import {
  PENDING_APPROVED_LABEL,
  STATUS_LABELS,
  WITHDRAWAL_REQUEST_STATUSES,
  defaultApproveAmount,
  formatAmount,
  invalidProps,
  isOpen,
  loadClient,
  requiredMessage,
  toPesoInput,
  validateApproval,
  validateRelease,
  type FieldErrors,
  type GetClient,
  type PaymentMethod,
  type QueueItem,
  type WithdrawalAction,
  type WithdrawalRequestStatus,
} from './withdrawals'

export const QUEUE_LOAD_FAILED = 'Withdrawal requests could not be loaded.'
export const EXCEEDS_WARNING = 'Exceeds the available savings'

type Mode = 'approve' | 'modify' | 'info' | 'reject' | 'release'

const MODE_TITLES: Record<Mode, string> = {
  approve: 'Approve withdrawal request',
  modify: 'Modify approved amount',
  info: 'Request more information',
  reject: 'Reject withdrawal request',
  release: 'Release withdrawal',
}

type FormValues = {
  amount: string
  reason: string
  date: string
  method: PaymentMethod
  accountId: string
  reference: string
}

function initialValues(mode: Mode, r: QueueItem): FormValues {
  const base: FormValues = {
    amount: '',
    reason: '',
    date: todayInManila(),
    method: 'cash',
    accountId: '',
    reference: '',
  }
  if (mode === 'approve') base.amount = toPesoInput(defaultApproveAmount(r.requested, r.available))
  if (mode === 'modify') base.amount = toPesoInput(r.approved ?? 0n)
  if (mode === 'release') base.amount = toPesoInput(r.approved ?? 0n)
  return base
}

/** Builds the RPC action from the form, or returns field errors (UI mirror of the DB rules). */
function buildAction(
  mode: Mode,
  r: QueueItem,
  v: FormValues,
): { ok: true; action: WithdrawalAction } | { ok: false; errors: FieldErrors } {
  switch (mode) {
    case 'approve':
    case 'modify': {
      const res = validateApproval(v, {
        requested: mode === 'approve' ? r.requested : (r.approved ?? 0n),
        available: r.available,
        // D37: approving while information is still awaited always needs a documented reason.
        reasonRequired: mode === 'modify' || r.status === 'needs_info',
      })
      if (!res.ok) return res
      if (mode === 'modify' && res.value.amount === r.approved)
        return { ok: false, errors: { amount: 'Enter a different amount' } }
      return {
        ok: true,
        action:
          mode === 'approve'
            ? { kind: 'approve', id: r.id, amount: res.value.amount, reason: res.value.reason }
            : {
                kind: 'modify',
                id: r.id,
                amount: res.value.amount,
                reason: res.value.reason ?? '',
              },
      }
    }
    case 'info':
    case 'reject': {
      const msg = requiredMessage(mode === 'info' ? 'Message' : 'Reason', v.reason)
      if (msg) return { ok: false, errors: { reason: msg } }
      return {
        ok: true,
        action:
          mode === 'info'
            ? { kind: 'info', id: r.id, message: v.reason.trim() }
            : { kind: 'reject', id: r.id, reason: v.reason.trim() },
      }
    }
    case 'release': {
      const res = validateRelease(v, { approved: r.approved ?? 0n })
      if (!res.ok) return res
      return { ok: true, action: { kind: 'release', id: r.id, ...res.value } }
    }
  }
}

function ActionModal({
  mode,
  r,
  getClient,
  onClose,
}: {
  mode: Mode
  r: QueueItem
  getClient: GetClient
  onClose: () => void
}) {
  const action = useWithdrawalAction(getClient)
  const accounts = useFundAccounts(mode === 'release', getClient)
  const [values, setValues] = useState<FormValues>(() => initialValues(mode, r))
  const [errors, setErrors] = useState<FieldErrors>({})
  const set = (k: keyof FormValues) => (e: { target: { value: string } }) =>
    setValues((s) => ({ ...s, [k]: e.target.value }))

  const submit = async () => {
    const built = buildAction(mode, r, values)
    if (!built.ok) {
      setErrors(built.errors)
      return
    }
    setErrors({})
    await action.mutateAsync(built.action)
    onClose()
  }

  const amountLabel =
    mode === 'release'
      ? 'Released amount (PHP)'
      : mode === 'modify'
        ? 'New approved amount (PHP)'
        : 'Approved amount (PHP)'
  const reasonLabel =
    mode === 'info'
      ? 'Message to the member'
      : mode === 'reject'
        ? 'Rejection reason'
        : mode === 'modify'
          ? 'Reason for the change'
          : r.status === 'needs_info'
            ? 'Reason (required: the member has not answered the information request)'
            : 'Reason (required if different from the requested amount)'

  return (
    <FormModal
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`${MODE_TITLES[mode]} · ${r.code}`}
      description={`${r.memberCode} ${r.memberName} · requested ${formatAmount(r.requested)} · approved ${formatAmount(r.approved)} · available savings ${formatExactPHP(r.available)}`}
      submitLabel={MODE_TITLES[mode].split(' ')[0]}
      onSubmit={submit}
    >
      {mode === 'approve' || mode === 'modify' || mode === 'release' ? (
        <Field
          id="wa-amount"
          label={amountLabel}
          error={errors.amount}
          hint={
            mode === 'release'
              ? `At most the approved amount (${formatAmount(r.approved)}).`
              : `At most the available savings (${formatExactPHP(r.available)}).`
          }
        >
          <Input
            id="wa-amount"
            inputMode="decimal"
            autoComplete="off"
            value={values.amount}
            onChange={set('amount')}
            {...invalidProps('wa-amount', errors.amount)}
          />
        </Field>
      ) : null}
      {mode === 'release' ? (
        <>
          <Field id="wa-date" label="Release date" error={errors.date}>
            <Input
              id="wa-date"
              type="date"
              max={todayInManila()}
              value={values.date}
              onChange={set('date')}
              {...invalidProps('wa-date', errors.date)}
            />
          </Field>
          <Field id="wa-method" label="Payment method" error={errors.method}>
            <select
              id="wa-method"
              className={SELECT_CLASS}
              value={values.method}
              onChange={set('method')}
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </Field>
          <Field id="wa-account" label="Fund location" error={errors.accountId}>
            <select
              id="wa-account"
              className={SELECT_CLASS}
              value={values.accountId}
              onChange={set('accountId')}
              {...invalidProps('wa-account', errors.accountId)}
            >
              <option value="">Choose a fund location…</option>
              {(accounts.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field id="wa-reference" label="Reference number (optional)" error={errors.reference}>
            <Input
              id="wa-reference"
              autoComplete="off"
              value={values.reference}
              onChange={set('reference')}
            />
          </Field>
        </>
      ) : (
        <Field id="wa-reason" label={reasonLabel} error={errors.reason}>
          <textarea
            id="wa-reason"
            className={TEXTAREA_CLASS}
            value={values.reason}
            onChange={set('reason')}
            {...invalidProps('wa-reason', errors.reason)}
          />
        </Field>
      )}
    </FormModal>
  )
}

/** D36: the member's whole reservation (other approved requests + this one if approved). */
const memberReserved = (r: QueueItem) =>
  r.reservedByOthers + (r.status === 'approved' ? (r.approved ?? 0n) : 0n)

function QueueRow({ r, onAction }: { r: QueueItem; onAction: (m: Mode) => void }) {
  const canDecide = r.status === 'pending' || r.status === 'needs_info'
  return (
    <li
      className="flex flex-col gap-3 py-4"
      data-testid="queue-request"
      data-status={r.status}
      aria-label={`${r.code} ${r.memberName}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {r.code} · {r.memberCode} {r.memberName}
          {r.memberStatus !== 'active' ? ` (${r.memberStatus})` : ''}
        </span>
        <span className="flex items-center gap-2">
          {r.selfApproved ? (
            <StatusBadge status="self-approved" tone="warning" label="Self-Approved" />
          ) : null}
          <RequestStatusBadge status={r.status} />
        </span>
      </div>
      <ThreeAmounts r={r} />
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3" data-testid="queue-savings">
        <div>
          <dt className="text-xs text-muted-foreground">Savings now</dt>
          <dd className="font-medium tabular-nums">{formatExactPHP(r.savings)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{PENDING_APPROVED_LABEL} (member total)</dt>
          <dd className="font-medium tabular-nums">{formatExactPHP(memberReserved(r))}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">
            Available savings{r.status === 'approved' ? ' for this request' : ''}
          </dt>
          <dd className="font-medium tabular-nums">{formatExactPHP(r.available)}</dd>
        </div>
      </dl>
      {r.exceedsAvailable ? (
        <p className="flex items-center gap-1 text-sm text-warning" data-testid="exceeds-warning">
          <AlertTriangle className="size-4" aria-hidden="true" />
          {EXCEEDS_WARNING}
        </p>
      ) : null}
      {r.memberReason ? <p className="text-sm">Member reason: {r.memberReason}</p> : null}
      {r.requestedReleaseDate ? (
        <p className="text-sm">Preferred release date: {r.requestedReleaseDate}</p>
      ) : null}
      {r.infoRequest ? (
        <p className="text-sm">
          Asked: {r.infoRequest}
          {r.memberResponse ? ` — Member answered: ${r.memberResponse}` : ''}
        </p>
      ) : null}
      {r.decisionReason ? <p className="text-sm">Decision reason: {r.decisionReason}</p> : null}
      {r.rejectionReason ? (
        <p className="text-sm text-danger">Rejection reason: {r.rejectionReason}</p>
      ) : null}
      {r.status === 'released' ? (
        <p className="text-sm">
          Released on {r.releasedOn} · {r.releasedContributionCode}
          {r.releasedReference ? ` · ref ${r.releasedReference}` : ''}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canDecide ? (
          <Button size="sm" type="button" onClick={() => onAction('approve')}>
            Approve
          </Button>
        ) : null}
        {r.status === 'pending' ? (
          <Button size="sm" type="button" variant="outline" onClick={() => onAction('info')}>
            Request info
          </Button>
        ) : null}
        {r.status === 'approved' ? (
          <>
            <Button size="sm" type="button" onClick={() => onAction('release')}>
              Release
            </Button>
            <Button size="sm" type="button" variant="outline" onClick={() => onAction('modify')}>
              Modify approved amount
            </Button>
          </>
        ) : null}
        {canDecide || r.status === 'approved' ? (
          <Button size="sm" type="button" variant="outline" onClick={() => onAction('reject')}>
            Reject
          </Button>
        ) : null}
      </div>
    </li>
  )
}

/** Admin "Withdrawal requests" queue (S37c / D32). */
export function WithdrawalRequestsPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const queue = useWithdrawalQueue(getClient)
  const [status, setStatus] = useState<WithdrawalRequestStatus | 'all'>('all')
  const [member, setMember] = useState('all')
  const [active, setActive] = useState<{ mode: Mode; r: QueueItem } | null>(null)

  const members = useMemo(() => {
    const seen = new Map<string, string>()
    for (const r of queue.data ?? []) seen.set(r.memberId, `${r.memberCode} ${r.memberName}`)
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [queue.data])
  const rows = (queue.data ?? []).filter(
    (r) => (status === 'all' || r.status === status) && (member === 'all' || r.memberId === member),
  )

  return (
    <>
      <PageHeader
        title="Withdrawal requests"
        description="Review member withdrawal requests. Only a release deducts savings; the released amount can never exceed the approved amount."
      />
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap gap-3">
          <label className="flex items-center gap-2 text-sm">
            Status
            <select
              className={SELECT_CLASS}
              value={status}
              onChange={(e) => setStatus(e.target.value as WithdrawalRequestStatus | 'all')}
            >
              <option value="all">All</option>
              {WITHDRAWAL_REQUEST_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm">
            Member
            <select
              className={SELECT_CLASS}
              value={member}
              onChange={(e) => setMember(e.target.value)}
            >
              <option value="all">All members</option>
              {members.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {queue.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading…
          </p>
        ) : queue.isError ? (
          <p role="alert" className="text-sm text-danger">
            {QUEUE_LOAD_FAILED}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No withdrawal requests.</p>
        ) : (
          <ul className="divide-y" aria-label="Withdrawal requests">
            {rows.map((r) => (
              <QueueRow key={r.id} r={r} onAction={(mode) => setActive({ mode, r })} />
            ))}
          </ul>
        )}
      </Card>
      {active ? (
        <ActionModal
          key={`${active.mode}-${active.r.id}`}
          mode={active.mode}
          r={active.r}
          getClient={getClient}
          onClose={() => setActive(null)}
        />
      ) : null}
    </>
  )
}

/**
 * Entry point on the admin Contributions page (the queue lives under contributions/finance):
 * open requests awaiting a decision or the release, with a link to the queue.
 */
export function WithdrawalRequestsEntry({ getClient = loadClient }: { getClient?: GetClient }) {
  const queue = useWithdrawalQueue(getClient)
  const open = (queue.data ?? []).filter(isOpen)
  const pending = open.filter((r) => r.status !== 'approved').length
  const awaitingRelease = open.length - pending
  return (
    <Card
      className="flex flex-wrap items-center justify-between gap-3 p-4"
      aria-labelledby="wr-entry"
    >
      <div>
        <h2 id="wr-entry" className="text-sm font-semibold">
          Member withdrawal requests
        </h2>
        <p className="text-sm text-muted-foreground" data-testid="withdrawal-requests-entry">
          {queue.isPending
            ? 'Loading…'
            : queue.isError
              ? QUEUE_LOAD_FAILED
              : `${pending} awaiting a decision · ${awaitingRelease} approved, awaiting release`}
        </p>
      </div>
      <Link to="/admin/withdrawal-requests" className="text-sm underline">
        Open withdrawal requests
      </Link>
    </Card>
  )
}
