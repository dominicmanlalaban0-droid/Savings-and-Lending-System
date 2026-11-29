import { useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Plus } from 'lucide-react'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge, statusLabel } from '@/components/ui/status-badge'
import { todayInManila } from '@/lib/dates'
import { formatPHP } from '@/lib/money'
import { MemberTotalsTable, MonthlySummaryView } from './ContributionSummaries'
import { AllocationPreview } from './SchedulePanels'
import type { PreviewAllocation } from './schedules'
import { useWithdrawalAllocations, withdrawalSplitText } from './summaries'
import { AdjustContributionModal, ReverseContributionDialog } from './CorrectionDialogs'
import {
  useAdjustContribution,
  useContributionFormOptions,
  useContributions,
  useRecordContribution,
  useReverseContribution,
} from './hooks'
import {
  canReverse,
  CONTRIBUTION_KINDS,
  reversalsByOriginal,
  signedAmount,
  formatTxnDate,
  KIND_LABELS,
  loadClient,
  membersFor,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  recordContributionSchema,
  REMARKS_MAX,
  STATUS_FILTERS,
  toRecordArgs,
  type Contribution,
  type GetClient,
  type RecordContributionArgs,
  type RecordContributionValues,
  type StatusFilter,
} from './contributions'

export const CONTRIBUTIONS_LOAD_FAILED = 'Could not load contributions.'
export const OPTIONS_LOAD_FAILED = 'Could not load members and fund locations.'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'
const TEXTAREA_CLASS =
  'flex min-h-20 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

/**
 * Signed display: withdrawals are money out of the member's savings; a reversal (S18) shows the
 * opposite sign of its kind.
 */
const displayAmount = (c: Contribution) => formatPHP(signedAmount(c))

/** In-page anchor of a row, so a reversed row can link to its reversal (and back). */
const rowAnchor = (id: string) => `contribution-${id}`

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

const emptyValues = (): RecordContributionValues => ({
  member_id: '',
  txn_date: todayInManila(),
  amount: '',
  payment_method: 'cash',
  account_id: '',
  reference_no: '',
  remarks: '',
  kind: 'contribution',
})

function RecordContributionModal({
  open,
  onOpenChange,
  onSave,
  getClient,
  previewAllocation,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (args: RecordContributionArgs) => Promise<void>
  getClient: GetClient
  previewAllocation?: PreviewAllocation | undefined
}) {
  const options = useContributionFormOptions(open, getClient)
  const {
    register,
    handleSubmit,
    reset,
    control,
    setValue,
    formState: { errors },
  } = useForm<RecordContributionValues>({
    resolver: zodResolver(recordContributionSchema),
    defaultValues: emptyValues(),
  })

  const kind = useWatch({ control, name: 'kind' })
  const watchedMember = useWatch({ control, name: 'member_id' })
  const watchedAmount = useWatch({ control, name: 'amount' })
  const watchedDate = useWatch({ control, name: 'txn_date' })

  const change = (next: boolean) => {
    reset(emptyValues())
    onOpenChange(next)
  }

  return (
    <FormModal
      open={open}
      onOpenChange={change}
      title="Record contribution"
      description="Recorded by the treasurer as Verified; it posts to the fund location immediately."
      submitLabel="Record"
      submitDisabled={!options.data}
      onSubmit={handleSubmit(async (values) => {
        await onSave(toRecordArgs(values))
        change(false)
      })}
    >
      {options.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {OPTIONS_LOAD_FAILED}
        </p>
      ) : null}
      <Field id="rc-kind" label="Type" error={errors.kind?.message}>
        <select
          id="rc-kind"
          className={SELECT_CLASS}
          {...register('kind', {
            // D13: the member list depends on the kind; clear a choice that may no longer apply.
            onChange: () => setValue('member_id', ''),
          })}
        >
          {CONTRIBUTION_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </Field>
      <Field id="rc-member" label="Member" error={errors.member_id?.message}>
        <select
          id="rc-member"
          className={SELECT_CLASS}
          {...invalidProps('rc-member', errors.member_id)}
          {...register('member_id')}
        >
          <option value="">Choose a member…</option>
          {membersFor(options.data?.members ?? [], kind).map((m) => (
            <option key={m.id} value={m.id}>
              {`${m.member_code} · ${m.full_name}${m.status === 'active' ? '' : ` (${statusLabel(m.status)})`}`}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="rc-date" label="Transaction date" error={errors.txn_date?.message}>
          <Input
            id="rc-date"
            type="date"
            max={todayInManila()}
            {...invalidProps('rc-date', errors.txn_date)}
            {...register('txn_date')}
          />
        </Field>
        <Field id="rc-amount" label="Amount (PHP)" error={errors.amount?.message}>
          <Input
            id="rc-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            {...invalidProps('rc-amount', errors.amount)}
            {...register('amount')}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="rc-method" label="Payment method" error={errors.payment_method?.message}>
          <select id="rc-method" className={SELECT_CLASS} {...register('payment_method')}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="rc-account" label="Fund location" error={errors.account_id?.message}>
          <select
            id="rc-account"
            className={SELECT_CLASS}
            {...invalidProps('rc-account', errors.account_id)}
            {...register('account_id')}
          >
            <option value="">Choose a fund location…</option>
            {(options.data?.accounts ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field id="rc-reference" label="Reference number" error={errors.reference_no?.message}>
        <Input
          id="rc-reference"
          autoComplete="off"
          {...invalidProps('rc-reference', errors.reference_no)}
          {...register('reference_no')}
        />
      </Field>
      <Field id="rc-remarks" label="Remarks" error={errors.remarks?.message}>
        <textarea
          id="rc-remarks"
          className={TEXTAREA_CLASS}
          {...invalidProps('rc-remarks', errors.remarks)}
          {...register('remarks')}
        />
        <p className="text-xs text-muted-foreground">Up to {REMARKS_MAX} characters.</p>
      </Field>
      {kind === 'contribution' ? (
        <AllocationPreview
          preview={previewAllocation}
          memberId={watchedMember || undefined}
          amount={watchedAmount}
          receiptDate={watchedDate}
        />
      ) : null}
    </FormModal>
  )
}

const TABS = [
  { id: 'all', label: 'All contributions' },
  { id: 'members', label: 'Per-member summary' },
  { id: 'monthly', label: 'Monthly summary' },
] as const
type TabId = (typeof TABS)[number]['id']

const currentManilaYear = () => Number(todayInManila().slice(0, 4))

export function ContributionsPage({
  getClient = loadClient,
  currentYear = currentManilaYear(),
  previewAllocation,
}: {
  getClient?: GetClient
  /** Default year of the monthly summary (Asia/Manila). */
  currentYear?: number
  /** S33b (D27): schedule allocation preview in the record dialog (the router passes it). */
  previewAllocation?: PreviewAllocation
}) {
  const [tab, setTab] = useState<TabId>('all')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [recording, setRecording] = useState(false)
  const contributions = useContributions(getClient)
  // D25: each withdrawal's split across the savings components (admin reads all).
  const allocations = useWithdrawalAllocations(getClient, 'admin')
  const record = useRecordContribution(getClient)
  const reverse = useReverseContribution(getClient)
  const adjust = useAdjustContribution(getClient)
  const [reversing, setReversing] = useState<Contribution | null>(null)
  const [adjusting, setAdjusting] = useState<Contribution | null>(null)

  const rows = useMemo(() => {
    const all = contributions.data ?? []
    return status === 'all' ? all : all.filter((c) => c.status === status)
  }, [contributions.data, status])

  // S18: original id → its reversal, and id → row (to name the original of a reversal).
  const reversals = useMemo(
    () => reversalsByOriginal(contributions.data ?? []),
    [contributions.data],
  )
  const byId = useMemo(
    () => new Map((contributions.data ?? []).map((c) => [c.id, c] as const)),
    [contributions.data],
  )

  const columns: DataTableColumn<Contribution>[] = [
    {
      id: 'code',
      header: 'Transaction ID',
      accessor: (c) => c.code,
      cell: (c) => {
        const reversedBy = reversals.get(c.id)
        const original = c.reversesId ? byId.get(c.reversesId) : undefined
        return (
          <div id={rowAnchor(c.id)} className="flex flex-col items-start gap-1">
            <span>{c.code}</span>
            {reversedBy ? (
              <span className="flex flex-wrap items-center gap-1 text-xs">
                <StatusBadge status="reversed" />
                <a className="underline" href={`#${rowAnchor(reversedBy.id)}`}>
                  {`by ${reversedBy.code}`}
                </a>
              </span>
            ) : null}
            {c.reversesId ? (
              <span className="flex flex-wrap items-center gap-1 text-xs">
                <StatusBadge status="reversal" tone="neutral" />
                {original ? (
                  <a className="underline" href={`#${rowAnchor(original.id)}`}>
                    {`of ${original.code}`}
                  </a>
                ) : null}
              </span>
            ) : null}
          </div>
        )
      },
      sortable: true,
    },
    { id: 'member_code', header: 'Member ID', accessor: (c) => c.memberCode, sortable: true },
    { id: 'member_name', header: 'Member name', accessor: (c) => c.memberName, sortable: true },
    {
      id: 'txn_date',
      header: 'Date',
      accessor: (c) => c.txnDate,
      cell: (c) => formatTxnDate(c.txnDate),
      sortable: true,
      searchable: false,
    },
    {
      id: 'kind',
      header: 'Type',
      accessor: (c) => KIND_LABELS[c.kind],
      searchable: false,
    },
    {
      id: 'amount',
      header: 'Amount',
      accessor: (c) => c.amount,
      cell: displayAmount,
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'split',
      header: 'Withdrawal split',
      accessor: (c) => withdrawalSplitText(c, allocations.data),
      searchable: false,
    },
    {
      id: 'payment_method',
      header: 'Method',
      accessor: (c) => PAYMENT_METHOD_LABELS[c.paymentMethod],
      searchable: false,
    },
    { id: 'account', header: 'Fund location', accessor: (c) => c.accountName ?? '' },
    { id: 'reference_no', header: 'Reference no.', accessor: (c) => c.referenceNo ?? '' },
    {
      id: 'status',
      header: 'Status',
      accessor: (c) => c.status,
      cell: (c) => <StatusBadge status={c.status} />,
      sortable: true,
      searchable: false,
    },
    { id: 'remarks', header: 'Remarks', accessor: (c) => c.remarks ?? '', searchable: false },
    {
      id: 'actions',
      header: 'Actions',
      searchable: false,
      cell: (c) =>
        canReverse(c, reversals) ? (
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Reverse ${c.code}`}
              onClick={() => setReversing(c)}
            >
              Reverse
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Adjust ${c.code}`}
              onClick={() => setAdjusting(c)}
            >
              Adjust
            </Button>
          </div>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Contributions"
        description="Member contributions and savings withdrawals. Only verified records count in totals."
        actions={
          <Button onClick={() => setRecording(true)}>
            <Plus aria-hidden="true" />
            Record contribution
          </Button>
        }
      />
      <div role="tablist" aria-label="Contribution views" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Button
            key={t.id}
            id={`contrib-tab-${t.id}`}
            role="tab"
            type="button"
            size="sm"
            variant={tab === t.id ? 'default' : 'outline'}
            aria-selected={tab === t.id}
            aria-controls={`contrib-panel-${t.id}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </Button>
        ))}
      </div>
      {tab === 'members' ? (
        <div role="tabpanel" id="contrib-panel-members" aria-labelledby="contrib-tab-members">
          <MemberTotalsTable getClient={getClient} />
        </div>
      ) : null}
      {tab === 'monthly' ? (
        <div role="tabpanel" id="contrib-panel-monthly" aria-labelledby="contrib-tab-monthly">
          {contributions.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {CONTRIBUTIONS_LOAD_FAILED}
            </p>
          ) : null}
          <MonthlySummaryView
            contributions={contributions.data ?? []}
            loading={contributions.isLoading}
            currentYear={currentYear}
          />
        </div>
      ) : null}
      <Card
        className="p-4 sm:p-6"
        role="tabpanel"
        id="contrib-panel-all"
        aria-labelledby="contrib-tab-all"
        hidden={tab !== 'all'}
      >
        {contributions.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {CONTRIBUTIONS_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="Contributions"
          searchPlaceholder="Search Transaction ID, member, reference…"
          data={rows}
          columns={columns}
          getRowId={(c) => c.id}
          loading={contributions.isLoading}
          initialSort={{ columnId: 'txn_date', direction: 'desc' }}
          emptyMessage="No contributions."
          toolbar={
            <label className="flex items-center gap-2 text-sm">
              <span className="font-medium">Status</span>
              <select
                aria-label="Filter by status"
                className="flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm"
                value={status}
                onChange={(e) => setStatus(e.target.value as StatusFilter)}
              >
                {STATUS_FILTERS.map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(s)}
                  </option>
                ))}
              </select>
            </label>
          }
        />
      </Card>
      <ReverseContributionDialog
        contribution={reversing}
        onOpenChange={(open) => {
          if (!open) setReversing(null)
        }}
        onReverse={async (args) => {
          await reverse.mutateAsync(args)
        }}
      />
      <AdjustContributionModal
        contribution={adjusting}
        getClient={getClient}
        onOpenChange={(open) => {
          if (!open) setAdjusting(null)
        }}
        onAdjust={async (args) => {
          await adjust.mutateAsync(args)
        }}
      />
      <RecordContributionModal
        open={recording}
        onOpenChange={setRecording}
        getClient={getClient}
        previewAllocation={previewAllocation}
        onSave={async (args) => {
          await record.mutateAsync(args)
        }}
      />
    </div>
  )
}
