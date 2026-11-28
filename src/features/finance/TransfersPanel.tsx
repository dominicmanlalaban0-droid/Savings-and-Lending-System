/**
 * S28 · Fund transfers on /admin/finance (spec M6): move money between fund locations as one
 * paired OUT/IN entry, never income or expense. Every money rule lives in the database
 * (atomic pair, D12 no overdraw, approve/reject/reverse both legs together); this panel collects
 * input and shows the DB's errors.
 */
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowRightLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { ConfirmDialog, FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge, statusLabel } from '@/components/ui/status-badge'
import { todayInManila } from '@/lib/dates'
import { formatPHP } from '@/lib/money'
import {
  useApproveFundTransfer,
  useFundTransfers,
  useRecordFundTransfer,
  useRejectFundTransfer,
  useReverseFundTransfer,
} from './hooks'
import {
  actorLabel,
  formatBalance,
  formatTxnDate,
  loadClient,
  reasonSchema,
  REASON_MAX,
  type GetClient,
} from './general'
import type { AccountBalance } from './ledger'
import {
  canDecideTransfer,
  canReverseTransfer,
  toTransferArgs,
  transferSchema,
  type FundTransfer,
  type RecordTransferArgs,
  type TransferValues,
} from './transfers'

export const TRANSFERS_LOAD_FAILED = 'Could not load fund transfers.'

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

const emptyValues = (): TransferValues => ({
  from_account_id: '',
  to_account_id: '',
  amount: '',
  transfer_date: todayInManila(),
  reference_no: '',
  description: '',
  approve: true,
})

/* ---------------------------------------------------------------------------------------------- */

function TransferModal({
  open,
  onOpenChange,
  onSave,
  accounts,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (args: RecordTransferArgs) => Promise<void>
  /** Active fund locations with their approved balance. */
  accounts: readonly AccountBalance[]
}) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<TransferValues>({
    resolver: zodResolver(transferSchema),
    defaultValues: emptyValues(),
  })

  const change = (next: boolean) => {
    reset(emptyValues())
    onOpenChange(next)
  }

  const accountOptions = accounts.map((a) => (
    <option key={a.accountId} value={a.accountId}>
      {`${a.name} — balance ${formatBalance(a.balance)}`}
    </option>
  ))

  return (
    <FormModal
      open={open}
      onOpenChange={change}
      title="Transfer funds"
      description="Moves money between fund locations as one paired entry. A transfer is never income or expense, and an approved transfer may not exceed the source balance."
      submitLabel="Transfer"
      onSubmit={handleSubmit(async (values) => {
        await onSave(toTransferArgs(values))
        change(false)
      })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="tf-from" label="From" error={errors.from_account_id?.message}>
          <select
            id="tf-from"
            className={SELECT_CLASS}
            {...invalidProps('tf-from', errors.from_account_id)}
            {...register('from_account_id')}
          >
            <option value="">Choose the source…</option>
            {accountOptions}
          </select>
        </Field>
        <Field id="tf-to" label="To" error={errors.to_account_id?.message}>
          <select
            id="tf-to"
            className={SELECT_CLASS}
            {...invalidProps('tf-to', errors.to_account_id)}
            {...register('to_account_id')}
          >
            <option value="">Choose the destination…</option>
            {accountOptions}
          </select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="tf-amount" label="Amount (PHP)" error={errors.amount?.message}>
          <Input
            id="tf-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            {...invalidProps('tf-amount', errors.amount)}
            {...register('amount')}
          />
        </Field>
        <Field id="tf-date" label="Transfer date" error={errors.transfer_date?.message}>
          <Input
            id="tf-date"
            type="date"
            max={todayInManila()}
            {...invalidProps('tf-date', errors.transfer_date)}
            {...register('transfer_date')}
          />
        </Field>
      </div>
      <Field id="tf-reference" label="Reference number" error={errors.reference_no?.message}>
        <Input
          id="tf-reference"
          autoComplete="off"
          {...invalidProps('tf-reference', errors.reference_no)}
          {...register('reference_no')}
        />
      </Field>
      <Field id="tf-description" label="Description" error={errors.description?.message}>
        <textarea
          id="tf-description"
          className={TEXTAREA_CLASS}
          {...invalidProps('tf-description', errors.description)}
          {...register('description')}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" {...register('approve')} />
        Approve now (moves the money immediately)
      </label>
    </FormModal>
  )
}

/* ---------------------------------------------------------------------------------------------- */

type TransferAction = { kind: 'approve' | 'reject' | 'reverse'; transfer: FundTransfer }

const describe = (t: FundTransfer) =>
  `${t.code} · ${formatPHP(t.amount)} from ${t.fromAccountName} to ${t.toAccountName} on ${formatTxnDate(t.date)}`

function TransferActionDialog({
  action,
  onClose,
  onApprove,
  onReject,
  onReverse,
}: {
  action: TransferAction | null
  onClose: () => void
  onApprove: (id: string) => Promise<void>
  onReject: (id: string, reason: string) => Promise<void>
  onReverse: (id: string, reason: string) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  const needsReason = action !== null && action.kind !== 'approve'
  const titles = {
    approve: 'Approve transfer',
    reject: 'Reject transfer',
    reverse: 'Reverse transfer',
  } as const
  const notes = {
    approve: 'Both entries are approved together; the money moves now.',
    reject: 'Both entries are rejected together; no balance changes.',
    reverse:
      'A linked reversal transfer moves the money back (both entries together); the original stays unchanged.',
  } as const

  return (
    <ConfirmDialog
      open={action !== null}
      onOpenChange={(open) => {
        if (!open) {
          setReason('')
          onClose()
        }
      }}
      title={action ? titles[action.kind] : ''}
      description={action ? `${describe(action.transfer)}. ${notes[action.kind]}` : undefined}
      confirmLabel={action ? statusLabel(action.kind) : 'Confirm'}
      destructive={action?.kind !== 'approve'}
      onConfirm={async () => {
        if (!action) return
        if (action.kind === 'approve') {
          await onApprove(action.transfer.id)
          return
        }
        const parsed = reasonSchema.safeParse({ reason })
        if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Enter a reason.')
        if (action.kind === 'reject') await onReject(action.transfer.id, parsed.data.reason)
        else await onReverse(action.transfer.id, parsed.data.reason)
        setReason('')
      }}
    >
      {needsReason ? (
        <Field id="tf-reason" label="Reason">
          <textarea
            id="tf-reason"
            className={TEXTAREA_CLASS}
            maxLength={REASON_MAX}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      ) : null}
    </ConfirmDialog>
  )
}

/* ---------------------------------------------------------------------------------------------- */

export function TransfersPanel({
  accounts,
  getClient = loadClient,
}: {
  /** Active fund locations with their approved balance (from `account_balances`). */
  accounts: readonly AccountBalance[]
  getClient?: GetClient
}) {
  const transfers = useFundTransfers(getClient)
  const record = useRecordFundTransfer(getClient)
  const approve = useApproveFundTransfer(getClient)
  const reject = useRejectFundTransfer(getClient)
  const reverse = useReverseFundTransfer(getClient)
  const [creating, setCreating] = useState(false)
  const [action, setAction] = useState<TransferAction | null>(null)

  const columns: DataTableColumn<FundTransfer>[] = [
    {
      id: 'code',
      header: 'Transfer ID',
      accessor: (t) => t.code,
      cell: (t) => (
        <div className="flex flex-col items-start gap-1">
          <span>{t.code}</span>
          {t.reversedByCode ? (
            <span className="flex items-center gap-1 text-xs">
              <StatusBadge status="reversed" />
              {`by ${t.reversedByCode}`}
            </span>
          ) : null}
          {t.reversesCode ? (
            <span className="text-xs text-muted-foreground">{`reverses ${t.reversesCode}`}</span>
          ) : null}
        </div>
      ),
      sortable: true,
    },
    {
      id: 'date',
      header: 'Date',
      accessor: (t) => t.date,
      cell: (t) => formatTxnDate(t.date),
      sortable: true,
      searchable: false,
    },
    { id: 'from', header: 'From', accessor: (t) => t.fromAccountName, sortable: true },
    { id: 'to', header: 'To', accessor: (t) => t.toAccountName, sortable: true },
    {
      id: 'amount',
      header: 'Amount',
      accessor: (t) => t.amount,
      cell: (t) => formatPHP(t.amount),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    { id: 'reference_no', header: 'Reference no.', accessor: (t) => t.referenceNo ?? '' },
    { id: 'description', header: 'Description', accessor: (t) => t.description ?? '' },
    {
      id: 'entries',
      header: 'Ledger entries',
      accessor: (t) => [t.outTxnCode, t.inTxnCode].filter(Boolean).join(' / '),
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (t) => t.status,
      cell: (t) => (
        <StatusBadge
          status={t.status}
          {...(t.rejectionReason ? { tooltip: t.rejectionReason } : {})}
        />
      ),
      sortable: true,
      searchable: false,
    },
    {
      id: 'recorded_by',
      header: 'Recorded by',
      accessor: (t) => actorLabel(t.recordedBy, t.recordedByName),
    },
    {
      id: 'actions',
      header: 'Actions',
      searchable: false,
      cell: (t) => (
        <div className="flex flex-wrap gap-2">
          {canDecideTransfer(t) ? (
            <>
              <Button
                type="button"
                size="sm"
                aria-label={`Approve ${t.code}`}
                onClick={() => setAction({ kind: 'approve', transfer: t })}
              >
                Approve
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Reject ${t.code}`}
                onClick={() => setAction({ kind: 'reject', transfer: t })}
              >
                Reject
              </Button>
            </>
          ) : null}
          {canReverseTransfer(t) ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Reverse ${t.code}`}
              onClick={() => setAction({ kind: 'reverse', transfer: t })}
            >
              Reverse
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  return (
    <Card className="p-4 sm:p-6" aria-labelledby="fund-transfers-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="fund-transfers-heading" className="text-base font-semibold">
            Fund transfers
          </h2>
          <p className="text-sm text-muted-foreground">
            Movements between fund locations. Never counted as income or expense.
          </p>
        </div>
        <Button type="button" onClick={() => setCreating(true)}>
          <ArrowRightLeft aria-hidden="true" />
          Transfer funds
        </Button>
      </div>
      {transfers.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {TRANSFERS_LOAD_FAILED}
        </p>
      ) : null}
      <DataTable
        caption="Fund transfers"
        searchPlaceholder="Search Transfer ID, reference, description…"
        data={transfers.data ?? []}
        columns={columns}
        getRowId={(t) => t.id}
        loading={transfers.isLoading}
        initialSort={{ columnId: 'code', direction: 'desc' }}
        emptyMessage="No transfers."
      />
      <TransferModal
        open={creating}
        onOpenChange={setCreating}
        accounts={accounts}
        onSave={async (args) => {
          await record.mutateAsync(args)
        }}
      />
      <TransferActionDialog
        action={action}
        onClose={() => setAction(null)}
        onApprove={async (id) => {
          await approve.mutateAsync(id)
        }}
        onReject={async (id, reason) => {
          await reject.mutateAsync({ id, reason })
        }}
        onReverse={async (id, reason) => {
          await reverse.mutateAsync({ id, reason })
        }}
      />
    </Card>
  )
}
