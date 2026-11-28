/**
 * S27 · /admin/finance — receipts, disbursements, deposits and withdrawals (spec M6).
 * S28 · plus fund transfers between fund locations (TransfersPanel).
 * S29 · links to /admin/finance/reconciliation (ReconciliationPage).
 * Every money rule lives in the database (D6 category ↔ type, D12 no overdraw, approved-only
 * balances, reversal-only corrections); this page collects input and shows the DB's errors.
 */
import { useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Plus } from 'lucide-react'
import { Link } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { ConfirmDialog, FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge, statusLabel } from '@/components/ui/status-badge'
import { todayInManila } from '@/lib/dates'
import { formatPHP } from '@/lib/money'
import {
  useAccountBalances,
  useApproveTransaction,
  useGeneralTransactions,
  useRecordGeneralTransaction,
  useRejectTransaction,
  useReverseTransaction,
} from './hooks'
import {
  actorLabel,
  canDecide,
  canReverse,
  CATEGORIES_BY_TYPE,
  CATEGORY_LABELS,
  EMPTY_FILTERS,
  filterTransactions,
  formatBalance,
  formatTxnDate,
  GENERAL_CATEGORIES,
  GENERAL_TYPES,
  loadClient,
  newTransactionSchema,
  reasonSchema,
  REASON_MAX,
  signedAmount,
  toRecordArgs,
  TYPE_LABELS,
  type GeneralFilters,
  type GeneralTransaction,
  type GeneralType,
  type GetClient,
  type NewTransactionValues,
  type RecordGeneralArgs,
} from './general'
import type { AccountBalance } from './ledger'
import { TransfersPanel } from './TransfersPanel'

export const TRANSACTIONS_LOAD_FAILED = 'Could not load transactions.'
export const BALANCES_LOAD_FAILED = 'Could not load fund location balances.'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'
const FILTER_SELECT_CLASS =
  'flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm'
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

const emptyValues = (): NewTransactionValues => ({
  txn_type: 'receipt',
  category: 'fee',
  amount: '',
  txn_date: todayInManila(),
  account_id: '',
  reference_no: '',
  description: '',
  approve: false,
})

/* ---------------------------------------------------------------------------------------------- */

function NewTransactionModal({
  open,
  onOpenChange,
  onSave,
  accounts,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (args: RecordGeneralArgs) => Promise<void>
  /** Active fund locations with their approved balance. */
  accounts: readonly AccountBalance[]
}) {
  const {
    register,
    handleSubmit,
    reset,
    control,
    setValue,
    formState: { errors },
  } = useForm<NewTransactionValues>({
    resolver: zodResolver(newTransactionSchema),
    defaultValues: emptyValues(),
  })
  const type = useWatch({ control, name: 'txn_type' })
  const categories = CATEGORIES_BY_TYPE[type]

  const change = (next: boolean) => {
    reset(emptyValues())
    onOpenChange(next)
  }

  return (
    <FormModal
      open={open}
      onOpenChange={change}
      title="New transaction"
      description="Pending entries do not move any balance until approved. An approved outflow may not exceed the fund location's balance."
      submitLabel="Record"
      onSubmit={handleSubmit(async (values) => {
        await onSave(toRecordArgs(values))
        change(false)
      })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="gt-type" label="Type" error={errors.txn_type?.message}>
          <select
            id="gt-type"
            className={SELECT_CLASS}
            {...register('txn_type', {
              // D6: the allowed categories depend on the type; pick the first allowed one.
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
                const next = e.target.value as GeneralType
                setValue('category', CATEGORIES_BY_TYPE[next][0] ?? 'none')
              },
            })}
          >
            {GENERAL_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="gt-category" label="Category" error={errors.category?.message}>
          <select
            id="gt-category"
            className={SELECT_CLASS}
            {...invalidProps('gt-category', errors.category)}
            {...register('category')}
          >
            {categories.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="gt-amount" label="Amount (PHP)" error={errors.amount?.message}>
          <Input
            id="gt-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            {...invalidProps('gt-amount', errors.amount)}
            {...register('amount')}
          />
        </Field>
        <Field id="gt-date" label="Transaction date" error={errors.txn_date?.message}>
          <Input
            id="gt-date"
            type="date"
            max={todayInManila()}
            {...invalidProps('gt-date', errors.txn_date)}
            {...register('txn_date')}
          />
        </Field>
      </div>
      <Field id="gt-account" label="Fund location" error={errors.account_id?.message}>
        <select
          id="gt-account"
          className={SELECT_CLASS}
          {...invalidProps('gt-account', errors.account_id)}
          {...register('account_id')}
        >
          <option value="">Choose a fund location…</option>
          {accounts.map((a) => (
            <option key={a.accountId} value={a.accountId}>
              {`${a.name} — balance ${formatBalance(a.balance)}`}
            </option>
          ))}
        </select>
      </Field>
      <Field id="gt-reference" label="Reference number" error={errors.reference_no?.message}>
        <Input
          id="gt-reference"
          autoComplete="off"
          {...invalidProps('gt-reference', errors.reference_no)}
          {...register('reference_no')}
        />
      </Field>
      <Field id="gt-description" label="Description" error={errors.description?.message}>
        <textarea
          id="gt-description"
          className={TEXTAREA_CLASS}
          {...invalidProps('gt-description', errors.description)}
          {...register('description')}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" {...register('approve')} />
        Approve now (posts to the fund location immediately)
      </label>
    </FormModal>
  )
}

/* ---------------------------------------------------------------------------------------------- */

type Action = { kind: 'approve' | 'reject' | 'reverse'; txn: GeneralTransaction }

const describe = (t: GeneralTransaction) =>
  `${t.txnCode} · ${TYPE_LABELS[t.txnType]} of ${formatPHP(t.amount)} (${CATEGORY_LABELS[t.category]}) at ${t.accountName} on ${formatTxnDate(t.txnDate)}`

function ActionDialog({
  action,
  onClose,
  onApprove,
  onReject,
  onReverse,
}: {
  action: Action | null
  onClose: () => void
  onApprove: (id: string) => Promise<void>
  onReject: (id: string, reason: string) => Promise<void>
  onReverse: (id: string, reason: string) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  const needsReason = action !== null && action.kind !== 'approve'
  const titles = {
    approve: 'Approve transaction',
    reject: 'Reject transaction',
    reverse: 'Reverse transaction',
  } as const
  const notes = {
    approve: 'Once approved it counts in the fund location balance and can only be reversed.',
    reject: 'A rejected entry never affects any balance.',
    reverse: 'A linked reversing entry is recorded; the original stays unchanged.',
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
      description={action ? `${describe(action.txn)}. ${notes[action.kind]}` : undefined}
      confirmLabel={action ? statusLabel(action.kind) : 'Confirm'}
      destructive={action?.kind !== 'approve'}
      onConfirm={async () => {
        if (!action) return
        if (action.kind === 'approve') {
          await onApprove(action.txn.id)
          return
        }
        const parsed = reasonSchema.safeParse({ reason })
        if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Enter a reason.')
        if (action.kind === 'reject') await onReject(action.txn.id, parsed.data.reason)
        else await onReverse(action.txn.id, parsed.data.reason)
        setReason('')
      }}
    >
      {needsReason ? (
        <Field id="gt-reason" label="Reason">
          <textarea
            id="gt-reason"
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

function BalancesPanel({
  balances,
  loading,
  error,
}: {
  balances: readonly AccountBalance[]
  loading: boolean
  error: boolean
}) {
  return (
    <Card className="p-4 sm:p-6" aria-labelledby="fund-balances-heading">
      <h2 id="fund-balances-heading" className="mb-3 text-base font-semibold">
        Fund location balances
      </h2>
      <p className="mb-3 text-sm text-muted-foreground">Approved transactions only.</p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {BALANCES_LOAD_FAILED}
        </p>
      ) : null}
      {loading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {balances.map((b) => (
          <li
            key={b.accountId}
            data-testid={`balance-${b.accountId}`}
            className="rounded-lg border border-border p-3"
          >
            <div className="text-sm font-medium">
              {b.name}
              {b.isActive ? '' : ' (inactive)'}
            </div>
            <div className="text-lg font-semibold tabular-nums">{formatBalance(b.balance)}</div>
            {b.pendingCount > 0 ? (
              <div className="text-xs text-muted-foreground">{`${b.pendingCount} pending`}</div>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  )
}

/* ---------------------------------------------------------------------------------------------- */

export function FinancePage({ getClient = loadClient }: { getClient?: GetClient }) {
  const transactions = useGeneralTransactions(getClient)
  const balances = useAccountBalances(getClient)
  const record = useRecordGeneralTransaction(getClient)
  const approve = useApproveTransaction(getClient)
  const reject = useRejectTransaction(getClient)
  const reverse = useReverseTransaction(getClient)
  const [filters, setFilters] = useState<GeneralFilters>(EMPTY_FILTERS)
  const [creating, setCreating] = useState(false)
  const [action, setAction] = useState<Action | null>(null)

  const rows = useMemo(
    () => filterTransactions(transactions.data ?? [], filters),
    [transactions.data, filters],
  )
  const activeAccounts = useMemo(
    () => (balances.data ?? []).filter((b) => b.isActive),
    [balances.data],
  )
  const setFilter = <K extends keyof GeneralFilters>(key: K, value: GeneralFilters[K]) =>
    setFilters((f) => ({ ...f, [key]: value }))

  const columns: DataTableColumn<GeneralTransaction>[] = [
    {
      id: 'code',
      header: 'Transaction ID',
      accessor: (t) => t.txnCode,
      cell: (t) => (
        <div className="flex flex-col items-start gap-1">
          <span>{t.txnCode}</span>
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
      id: 'txn_date',
      header: 'Date',
      accessor: (t) => t.txnDate,
      cell: (t) => formatTxnDate(t.txnDate),
      sortable: true,
      searchable: false,
    },
    { id: 'type', header: 'Type', accessor: (t) => TYPE_LABELS[t.txnType], sortable: true },
    { id: 'category', header: 'Category', accessor: (t) => CATEGORY_LABELS[t.category] },
    {
      id: 'amount',
      header: 'Amount',
      accessor: (t) => signedAmount(t),
      cell: (t) => formatPHP(signedAmount(t)),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    { id: 'account', header: 'Fund location', accessor: (t) => t.accountName, sortable: true },
    { id: 'reference_no', header: 'Reference no.', accessor: (t) => t.referenceNo ?? '' },
    { id: 'description', header: 'Description', accessor: (t) => t.description },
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
      id: 'approved_by',
      header: 'Approved by',
      accessor: (t) => actorLabel(t.approvedBy, t.approvedByName),
    },
    {
      id: 'actions',
      header: 'Actions',
      searchable: false,
      cell: (t) => (
        <div className="flex flex-wrap gap-2">
          {canDecide(t) ? (
            <>
              <Button
                type="button"
                size="sm"
                aria-label={`Approve ${t.txnCode}`}
                onClick={() => setAction({ kind: 'approve', txn: t })}
              >
                Approve
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Reject ${t.txnCode}`}
                onClick={() => setAction({ kind: 'reject', txn: t })}
              >
                Reject
              </Button>
            </>
          ) : null}
          {canReverse(t) ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Reverse ${t.txnCode}`}
              onClick={() => setAction({ kind: 'reverse', txn: t })}
            >
              Reverse
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Finance"
        description="Cash receipts, disbursements, deposits and withdrawals. Only approved entries count in balances."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link to="/admin/finance/reconciliation">Reconciliation</Link>
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" />
              New transaction
            </Button>
          </div>
        }
      />
      <BalancesPanel
        balances={balances.data ?? []}
        loading={balances.isLoading}
        error={balances.isError}
      />
      <TransfersPanel accounts={activeAccounts} getClient={getClient} />
      <Card className="p-4 sm:p-6">
        {transactions.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {TRANSACTIONS_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="General transactions"
          searchPlaceholder="Search Transaction ID, reference, description…"
          data={rows}
          columns={columns}
          getRowId={(t) => t.id}
          loading={transactions.isLoading}
          initialSort={{ columnId: 'txn_date', direction: 'desc' }}
          emptyMessage="No transactions."
          toolbar={
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <select
                aria-label="Filter by type"
                className={FILTER_SELECT_CLASS}
                value={filters.type}
                onChange={(e) => setFilter('type', e.target.value as GeneralFilters['type'])}
              >
                <option value="all">All types</option>
                {[...GENERAL_TYPES, 'reversal' as const].map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter by status"
                className={FILTER_SELECT_CLASS}
                value={filters.status}
                onChange={(e) => setFilter('status', e.target.value as GeneralFilters['status'])}
              >
                <option value="all">All statuses</option>
                {(['pending', 'approved', 'rejected'] as const).map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(s)}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter by category"
                className={FILTER_SELECT_CLASS}
                value={filters.category}
                onChange={(e) =>
                  setFilter('category', e.target.value as GeneralFilters['category'])
                }
              >
                <option value="all">All categories</option>
                {GENERAL_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c]}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-1">
                <span>From</span>
                <Input
                  type="date"
                  aria-label="From date"
                  className="h-9 w-auto"
                  value={filters.from}
                  onChange={(e) => setFilter('from', e.target.value)}
                />
              </label>
              <label className="flex items-center gap-1">
                <span>To</span>
                <Input
                  type="date"
                  aria-label="To date"
                  className="h-9 w-auto"
                  value={filters.to}
                  onChange={(e) => setFilter('to', e.target.value)}
                />
              </label>
            </div>
          }
        />
      </Card>
      <NewTransactionModal
        open={creating}
        onOpenChange={setCreating}
        accounts={activeAccounts}
        onSave={async (args) => {
          await record.mutateAsync(args)
        }}
      />
      <ActionDialog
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
    </div>
  )
}
