import { useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { ConfirmDialog, FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge, statusLabel } from '@/components/ui/status-badge'
import { AllocationPreview } from '@/features/contributions/SchedulePanels'
import type { PreviewAllocation } from '@/features/contributions/schedules'
import { todayInManila } from '@/lib/dates'
import { toPesosString } from '@/lib/money'
import { formatPHP } from '@/lib/money'
import {
  useFundLocations,
  useRejectSubmission,
  useVerificationQueue,
  useVerifySubmission,
} from './hooks'
import {
  formatPaidOn,
  loadClient,
  PAYMENT_METHOD_LABELS,
  type FundLocationOption,
  type GetClient,
} from './payments'
import {
  filterQueue,
  QUEUE_FILTERS,
  receiptSignedUrl,
  rejectSchema,
  REVIEW_REMARKS_MAX,
  toRejectArgs,
  toVerifyArgs,
  verifyDefaults,
  verifySchema,
  type QueueFilter,
  type QueueItem,
  type RejectValues,
  type VerifyValues,
} from './verification'

export const QUEUE_LOAD_FAILED = 'Could not load payment confirmations.'
export const RECEIPT_LINK_FAILED = 'Could not open the receipt.'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'
const TEXTAREA_CLASS =
  'flex min-h-20 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string
  label: string
  error?: string | undefined
  children: React.ReactNode
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

/** Fetches a short-lived signed URL on demand (private bucket; storage RLS allows admins). */
function ReceiptLink({ item, getClient }: { item: QueueItem; getClient: GetClient }) {
  const [url, setUrl] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle')
  const path = item.receiptPath
  if (!path) return <span className="text-muted-foreground">—</span>
  if (url) {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" className="text-sm underline">
        Open receipt
      </a>
    )
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={state === 'loading'}
        aria-label={`View receipt for ${item.code}`}
        onClick={async () => {
          setState('loading')
          try {
            setUrl(await receiptSignedUrl(await getClient(), path))
            setState('idle')
          } catch {
            setState('error')
          }
        }}
      >
        View receipt
      </Button>
      {state === 'error' ? (
        <span role="alert" className="text-xs text-danger">
          {RECEIPT_LINK_FAILED}
        </span>
      ) : null}
    </div>
  )
}

function Summary({ item }: { item: QueueItem }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-border p-3 text-sm">
      <dt className="text-muted-foreground">Submission</dt>
      <dd>{item.code}</dd>
      <dt className="text-muted-foreground">Member</dt>
      <dd>{`${item.memberCode} · ${item.memberName}`}</dd>
      <dt className="text-muted-foreground">Amount</dt>
      <dd className="font-medium">{formatPHP(item.amount)}</dd>
      <dt className="text-muted-foreground">Paid on</dt>
      <dd>{formatPaidOn(item.paidOn)}</dd>
      <dt className="text-muted-foreground">Method</dt>
      <dd>{PAYMENT_METHOD_LABELS[item.paymentMethod]}</dd>
      {item.referenceNo ? (
        <>
          <dt className="text-muted-foreground">Reference no.</dt>
          <dd>{item.referenceNo}</dd>
        </>
      ) : null}
      {item.note ? (
        <>
          <dt className="text-muted-foreground">Member note</dt>
          <dd>{item.note}</dd>
        </>
      ) : null}
    </dl>
  )
}

/**
 * Verify: the form (fund location defaults to the member's hint, date to the day paid) then a
 * ConfirmDialog. The amount and member are shown but never sent — the database takes them from
 * the submission.
 */
function VerifyModal({
  item,
  accounts,
  accountsError,
  onClose,
  onVerify,
  previewAllocation,
}: {
  item: QueueItem
  accounts: readonly FundLocationOption[] | undefined
  accountsError: boolean
  onClose: () => void
  onVerify: (values: VerifyValues) => Promise<void>
  previewAllocation?: PreviewAllocation | undefined
}) {
  const [confirming, setConfirming] = useState<VerifyValues | null>(null)
  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<VerifyValues>({
    resolver: zodResolver(verifySchema),
    values: verifyDefaults(
      item,
      (accounts ?? []).map((a) => a.id),
    ),
    resetOptions: { keepDirtyValues: true },
  })
  const watchedDate = useWatch({ control, name: 'txn_date' })
  const accountName = (id: string) => accounts?.find((a) => a.id === id)?.name ?? ''

  return (
    <>
      <FormModal
        open={confirming === null}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        title="Verify payment confirmation"
        description="Verifying records a verified contribution and posts it to the fund location."
        submitLabel="Continue"
        submitDisabled={!accounts}
        onSubmit={handleSubmit((values) => setConfirming(values))}
      >
        <Summary item={item} />
        {accountsError ? (
          <p role="alert" className="text-sm text-destructive">
            Could not load fund locations.
          </p>
        ) : null}
        {item.accountHintName ? (
          <p className="text-xs text-muted-foreground">
            Member says they paid into: {item.accountHintName}
          </p>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="vq-account" label="Fund location" error={errors.account_id?.message}>
            <select
              id="vq-account"
              className={SELECT_CLASS}
              {...invalidProps('vq-account', errors.account_id)}
              {...register('account_id')}
            >
              <option value="">Choose a fund location…</option>
              {(accounts ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field id="vq-date" label="Transaction date" error={errors.txn_date?.message}>
            <Input
              id="vq-date"
              type="date"
              max={todayInManila()}
              {...invalidProps('vq-date', errors.txn_date)}
              {...register('txn_date')}
            />
          </Field>
        </div>
        <Field id="vq-remarks" label="Remarks (optional)" error={errors.remarks?.message}>
          <textarea
            id="vq-remarks"
            className={TEXTAREA_CLASS}
            {...invalidProps('vq-remarks', errors.remarks)}
            {...register('remarks')}
          />
        </Field>
        {/* S33b (D27): the amount and member come from the submission; the date is editable. */}
        <AllocationPreview
          preview={previewAllocation}
          memberId={item.memberId}
          amount={toPesosString(item.amount)}
          receiptDate={watchedDate}
        />
      </FormModal>
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null)
        }}
        title={`Verify ${item.code}?`}
        description={
          confirming
            ? `${formatPHP(item.amount)} from ${item.memberName} will be recorded as a verified contribution into ${accountName(confirming.account_id)} on ${formatPaidOn(confirming.txn_date)}. This cannot be undone here.`
            : undefined
        }
        confirmLabel="Verify"
        onConfirm={async () => {
          if (!confirming) return
          await onVerify(confirming)
          onClose()
        }}
      >
        {confirming ? (
          <AllocationPreview
            preview={previewAllocation}
            memberId={item.memberId}
            amount={toPesosString(item.amount)}
            receiptDate={confirming.txn_date}
          />
        ) : null}
      </ConfirmDialog>
    </>
  )
}

function RejectModal({
  item,
  onClose,
  onReject,
}: {
  item: QueueItem
  onClose: () => void
  onReject: (values: RejectValues) => Promise<void>
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RejectValues>({ resolver: zodResolver(rejectSchema), defaultValues: { remarks: '' } })

  return (
    <FormModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title="Reject payment confirmation"
      description="Rejecting records your remarks for the member. It has no effect on any balance."
      submitLabel="Reject"
      onSubmit={handleSubmit(async (values) => {
        await onReject(values)
        onClose()
      })}
    >
      <Summary item={item} />
      <Field id="vq-reject-remarks" label="Remarks (required)" error={errors.remarks?.message}>
        <textarea
          id="vq-reject-remarks"
          className={TEXTAREA_CLASS}
          {...invalidProps('vq-reject-remarks', errors.remarks)}
          {...register('remarks')}
        />
        <p className="text-xs text-muted-foreground">Up to {REVIEW_REMARKS_MAX} characters.</p>
      </Field>
    </FormModal>
  )
}

type Action = { kind: 'verify' | 'reject'; item: QueueItem } | null

/** Admin queue of member payment confirmations (S16). */
export function VerificationQueuePage({
  getClient = loadClient,
  previewAllocation,
}: {
  getClient?: GetClient
  /** S33b (D27): schedule allocation preview in the verify dialogs (the router passes it). */
  previewAllocation?: PreviewAllocation
}) {
  const [filter, setFilter] = useState<QueueFilter>('pending')
  const [action, setAction] = useState<Action>(null)
  const queue = useVerificationQueue(getClient)
  const accounts = useFundLocations(getClient)
  const verify = useVerifySubmission(getClient)
  const reject = useRejectSubmission(getClient)

  const rows = useMemo(() => filterQueue(queue.data ?? [], filter), [queue.data, filter])

  const columns: DataTableColumn<QueueItem>[] = [
    { id: 'code', header: 'Submission ID', accessor: (i) => i.code, sortable: true },
    { id: 'member_code', header: 'Member ID', accessor: (i) => i.memberCode, sortable: true },
    { id: 'member_name', header: 'Member name', accessor: (i) => i.memberName, sortable: true },
    {
      id: 'amount',
      header: 'Amount',
      accessor: (i) => i.amount,
      cell: (i) => formatPHP(i.amount),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'paid_on',
      header: 'Paid on',
      accessor: (i) => i.paidOn,
      cell: (i) => formatPaidOn(i.paidOn),
      sortable: true,
      searchable: false,
    },
    {
      id: 'method',
      header: 'Method',
      accessor: (i) => PAYMENT_METHOD_LABELS[i.paymentMethod],
      searchable: false,
    },
    { id: 'reference_no', header: 'Reference no.', accessor: (i) => i.referenceNo ?? '' },
    {
      id: 'receipt',
      header: 'Receipt',
      accessor: (i) => (i.receiptPath ? 'Attached' : ''),
      cell: (i) => <ReceiptLink item={i} getClient={getClient} />,
      searchable: false,
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (i) => i.status,
      cell: (i) => <StatusBadge status={i.status} />,
      sortable: true,
      searchable: false,
    },
    {
      id: 'remarks',
      header: 'Remarks',
      accessor: (i) => i.reviewRemarks ?? '',
      searchable: false,
    },
    {
      id: 'actions',
      header: 'Actions',
      accessor: () => '',
      searchable: false,
      cell: (i) =>
        i.status === 'pending' ? (
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              aria-label={`Verify ${i.code}`}
              onClick={() => setAction({ kind: 'verify', item: i })}
            >
              Verify
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Reject ${i.code}`}
              onClick={() => setAction({ kind: 'reject', item: i })}
            >
              Reject
            </Button>
          </div>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Payment confirmations"
        description="Verify or reject members' payment confirmations. Pending confirmations are not counted in any balance until verified."
      />
      <Card className="p-4 sm:p-6">
        {queue.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {QUEUE_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="Payment confirmations"
          searchPlaceholder="Search submission ID, member, reference…"
          data={rows}
          columns={columns}
          getRowId={(i) => i.id}
          loading={queue.isLoading}
          initialSort={{ columnId: 'paid_on', direction: 'asc' }}
          emptyMessage={
            filter === 'pending'
              ? 'No payment confirmations are waiting for review.'
              : 'No payment confirmations.'
          }
          toolbar={
            <label className="flex items-center gap-2 text-sm">
              <span className="font-medium">Status</span>
              <select
                aria-label="Filter by status"
                className="flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm"
                value={filter}
                onChange={(e) => setFilter(e.target.value as QueueFilter)}
              >
                {QUEUE_FILTERS.map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(s)}
                  </option>
                ))}
              </select>
            </label>
          }
        />
      </Card>
      {action?.kind === 'verify' ? (
        <VerifyModal
          key={action.item.id}
          item={action.item}
          accounts={accounts.data}
          accountsError={accounts.isError}
          previewAllocation={previewAllocation}
          onClose={() => setAction(null)}
          onVerify={async (values) => {
            await verify.mutateAsync(toVerifyArgs(action.item.id, values))
          }}
        />
      ) : null}
      {action?.kind === 'reject' ? (
        <RejectModal
          key={action.item.id}
          item={action.item}
          onClose={() => setAction(null)}
          onReject={async (values) => {
            await reject.mutateAsync(toRejectArgs(action.item.id, values))
          }}
        />
      ) : null}
    </div>
  )
}
