/**
 * S29 · /admin/finance/reconciliation (spec M6 "Account reconciliation", §11).
 * Per fund location: the current ledger balance and the latest count (variance badge, "changed
 * since" warning when back-dated entries moved the ledger after the count); a Reconcile form
 * (date, counted amount in pesos → fromPesos, notes); and the immutable history.
 * The database snapshots the ledger balance and computes the variance; recording a count never
 * posts a ledger entry — a variance is corrected with a separate transaction, then re-counted.
 */
import { useEffect, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link } from 'react-router'
import { Scale } from 'lucide-react'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { todayInManila } from '@/lib/dates'
import { actorLabel, formatBalance, formatTxnDate, loadClient, type GetClient } from './general'
import {
  useBalanceAsOf,
  useLatestReconciliations,
  useReconciliationHistory,
  useRecordReconciliation,
} from './hooks'
import {
  formatVariance,
  previewVariance,
  reconcileSchema,
  toReconcileArgs,
  type AccountReconciliationSummary,
  type ReconcileValues,
  type ReconciliationRecord,
  type ReconciliationStatus,
  type RecordReconciliationArgs,
} from './reconciliation'

export const RECON_LOAD_FAILED = 'Could not load fund locations.'
export const HISTORY_LOAD_FAILED = 'Could not load the reconciliation history.'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'
const TEXTAREA_CLASS =
  'flex min-h-20 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

function VarianceBadge({ status, variance }: { status: ReconciliationStatus; variance: bigint }) {
  return status === 'reconciled' ? (
    <StatusBadge status="reconciled" tone="success" label="Reconciled" />
  ) : (
    <StatusBadge status="variance" tone="danger" label={`Variance ${formatVariance(variance)}`} />
  )
}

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

const emptyValues = (accountId = ''): ReconcileValues => ({
  account_id: accountId,
  as_of_date: todayInManila(),
  counted: '',
  notes: '',
})

/* ---------------------------------------------------------------------------------------------- */

function ReconcileModal({
  accountId,
  onClose,
  onSave,
  accounts,
  getClient,
}: {
  /** null = closed; '' = open without a preselected fund location. */
  accountId: string | null
  onClose: () => void
  onSave: (args: RecordReconciliationArgs) => Promise<void>
  accounts: readonly AccountReconciliationSummary[]
  getClient: GetClient
}) {
  const {
    register,
    handleSubmit,
    reset,
    control,
    setError,
    formState: { errors },
  } = useForm<ReconcileValues>({
    resolver: zodResolver(reconcileSchema),
    defaultValues: emptyValues(),
  })
  // Opening the form (optionally from an account card) starts from a fresh, preselected form.
  useEffect(() => {
    if (accountId !== null) reset(emptyValues(accountId))
  }, [accountId, reset])
  const [watchedAccount, watchedDate, watchedCounted] = useWatch({
    control,
    name: ['account_id', 'as_of_date', 'counted'],
  })
  const ledger = useBalanceAsOf(watchedAccount, watchedDate, getClient)
  const variance =
    ledger.data === undefined ? null : previewVariance(watchedCounted.trim(), ledger.data)

  const close = () => {
    onClose()
  }

  return (
    <FormModal
      open={accountId !== null}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      title="Reconcile fund location"
      description="Record the counted cash or statement balance. The ledger balance as of the date is snapshotted and the variance kept in the history. No ledger entry is posted: correct a variance with a separate transaction, then count again."
      submitLabel="Record count"
      onSubmit={handleSubmit(async (values) => {
        if (variance !== null && variance !== 0n && values.notes.trim() === '') {
          setError('notes', { message: 'Explain the variance in the notes.' })
          return
        }
        await onSave(toReconcileArgs(values))
        close()
      })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="rc-account" label="Fund location" error={errors.account_id?.message}>
          <select
            id="rc-account"
            className={SELECT_CLASS}
            {...invalidProps('rc-account', errors.account_id)}
            {...register('account_id')}
          >
            <option value="">Choose the fund location…</option>
            {accounts.map((a) => (
              <option key={a.accountId} value={a.accountId}>
                {a.accountName}
              </option>
            ))}
          </select>
        </Field>
        <Field id="rc-date" label="Count date" error={errors.as_of_date?.message}>
          <Input
            id="rc-date"
            type="date"
            max={todayInManila()}
            {...invalidProps('rc-date', errors.as_of_date)}
            {...register('as_of_date')}
          />
        </Field>
      </div>
      <Field id="rc-counted" label="Counted amount (PHP)" error={errors.counted?.message}>
        <Input
          id="rc-counted"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          {...invalidProps('rc-counted', errors.counted)}
          {...register('counted')}
        />
      </Field>
      <dl className="grid grid-cols-2 gap-2 rounded-md border border-border p-3 text-sm">
        <dt className="text-muted-foreground">Ledger balance as of the date</dt>
        <dd className="text-right" data-testid="rc-ledger">
          {ledger.data === undefined ? '—' : formatBalance(ledger.data)}
        </dd>
        <dt className="text-muted-foreground">Variance (counted − ledger)</dt>
        <dd className="text-right" data-testid="rc-variance">
          {variance === null ? '—' : formatVariance(variance)}
        </dd>
      </dl>
      <Field id="rc-notes" label="Notes" error={errors.notes?.message}>
        <textarea
          id="rc-notes"
          className={TEXTAREA_CLASS}
          {...invalidProps('rc-notes', errors.notes)}
          {...register('notes')}
        />
      </Field>
    </FormModal>
  )
}

/* ---------------------------------------------------------------------------------------------- */

function AccountCard({
  account,
  onReconcile,
}: {
  account: AccountReconciliationSummary
  onReconcile: () => void
}) {
  const last = account.last
  return (
    <Card className="flex flex-col gap-3 p-4" aria-label={account.accountName}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">{account.accountName}</h2>
          {account.isActive ? null : <StatusBadge status="inactive" />}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Reconcile ${account.accountName}`}
          onClick={onReconcile}
        >
          Reconcile
        </Button>
      </div>
      <dl className="grid grid-cols-2 gap-1 text-sm">
        <dt className="text-muted-foreground">Ledger balance</dt>
        <dd className="text-right font-medium">{formatBalance(account.currentBalance)}</dd>
        <dt className="text-muted-foreground">Last reconciled</dt>
        <dd className="text-right">{last ? formatTxnDate(last.asOfDate) : 'Never'}</dd>
      </dl>
      {last ? (
        <div className="flex flex-wrap items-center gap-2">
          <VarianceBadge status={last.status} variance={last.variance} />
          {last.changedSince ? (
            <StatusBadge
              status="changed"
              tone="warning"
              label="Ledger changed since count"
              tooltip={`Ledger as of ${formatTxnDate(last.asOfDate)} is now ${formatBalance(last.ledgerNow)} (was ${formatBalance(last.ledger)} when counted).`}
            />
          ) : null}
        </div>
      ) : null}
    </Card>
  )
}

/* ---------------------------------------------------------------------------------------------- */

export function ReconciliationPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const latest = useLatestReconciliations(getClient)
  const history = useReconciliationHistory(getClient)
  const record = useRecordReconciliation(getClient)
  const [reconciling, setReconciling] = useState<string | null>(null)
  const accounts = latest.data ?? []

  const columns: DataTableColumn<ReconciliationRecord>[] = [
    {
      id: 'code',
      header: 'Reconciliation ID',
      accessor: (r) => r.code,
      cell: (r) => (
        <div className="flex flex-col items-start gap-1">
          <span>{r.code}</span>
          {r.supersededByCode ? (
            <span className="text-xs text-muted-foreground">{`superseded by ${r.supersededByCode}`}</span>
          ) : null}
          {r.supersedesCode ? (
            <span className="text-xs text-muted-foreground">{`re-count of ${r.supersedesCode}`}</span>
          ) : null}
        </div>
      ),
      sortable: true,
    },
    { id: 'account', header: 'Fund location', accessor: (r) => r.accountName, sortable: true },
    {
      id: 'as_of_date',
      header: 'Count date',
      accessor: (r) => r.asOfDate,
      cell: (r) => formatTxnDate(r.asOfDate),
      sortable: true,
      searchable: false,
    },
    {
      id: 'counted',
      header: 'Counted',
      accessor: (r) => r.counted,
      cell: (r) => formatBalance(r.counted),
      searchable: false,
      align: 'right',
    },
    {
      id: 'ledger',
      header: 'Ledger',
      accessor: (r) => r.ledger,
      cell: (r) => formatBalance(r.ledger),
      searchable: false,
      align: 'right',
    },
    {
      id: 'variance',
      header: 'Variance',
      accessor: (r) => r.variance,
      cell: (r) => <VarianceBadge status={r.status} variance={r.variance} />,
      searchable: false,
    },
    { id: 'notes', header: 'Notes', accessor: (r) => r.notes ?? '' },
    {
      id: 'recorded_by',
      header: 'Recorded by',
      accessor: (r) => actorLabel(r.recordedBy, null),
      searchable: false,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Reconciliation"
        description="Compare counted cash and statement balances with the ledger. Only approved entries count; recording a count never changes the ledger."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link to="/admin/finance">Back to finance</Link>
            </Button>
            <Button type="button" onClick={() => setReconciling('')}>
              <Scale aria-hidden="true" />
              Reconcile
            </Button>
          </div>
        }
      />
      {latest.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {RECON_LOAD_FAILED}
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {accounts.map((a) => (
          <AccountCard
            key={a.accountId}
            account={a}
            onReconcile={() => setReconciling(a.accountId)}
          />
        ))}
      </div>
      <Card className="p-4 sm:p-6">
        {history.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {HISTORY_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="Reconciliation history"
          searchPlaceholder="Search ID, fund location, notes…"
          data={history.data ?? []}
          columns={columns}
          getRowId={(r) => r.id}
          loading={history.isLoading}
          initialSort={{ columnId: 'code', direction: 'desc' }}
          emptyMessage="No reconciliations yet."
        />
      </Card>
      <ReconcileModal
        accountId={reconciling}
        onClose={() => setReconciling(null)}
        accounts={accounts}
        getClient={getClient}
        onSave={async (args) => {
          await record.mutateAsync(args)
        }}
      />
    </div>
  )
}
