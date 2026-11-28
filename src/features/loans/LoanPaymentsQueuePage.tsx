import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge, statusLabel } from '@/components/ui/status-badge'
import { useFundLocations } from '@/features/payments/hooks'
import { formatPaidOn, PAYMENT_METHOD_LABELS } from '@/features/payments/payments'
import { receiptSignedUrl } from '@/features/payments/verification'
import { todayInManila, type ISODate } from '@/lib/dates'
import { formatPHP } from '@/lib/money'
import { Field, TEXTAREA_CLASS } from './ApplyLoanPage'
import { adminLoansQueryKey, loadClient, type GetClient } from './loans'
import {
  fetchRepaymentSubmissions,
  PENDING_NOT_APPLIED,
  rejectRepaymentSchema,
  rejectRepaymentSubmission,
  REJECT_REMARKS_MAX,
  repaymentQueueQueryKey,
  toVerifyRepaymentArgs,
  verifyRepaymentSchema,
  verifyRepaymentSubmission,
  type RejectRepaymentValues,
  type RepaymentSubmission,
  type VerifyRepaymentValues,
} from './repayments'

export const LOAN_PAYMENTS_LOAD_FAILED = 'Could not load loan repayment confirmations.'
export const RECEIPT_OPEN_FAILED = 'Could not open the receipt.'

type Filter = RepaymentSubmission['status'] | 'all'
const FILTERS: readonly Filter[] = ['pending', 'verified', 'rejected', 'all']

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

function Receipt({ item, getClient }: { item: RepaymentSubmission; getClient: GetClient }) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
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
        aria-label={`View receipt for ${item.code}`}
        onClick={async () => {
          try {
            setUrl(await receiptSignedUrl(await getClient(), path))
          } catch {
            setFailed(true)
          }
        }}
      >
        View receipt
      </Button>
      {failed ? (
        <span role="alert" className="text-xs text-danger">
          {RECEIPT_OPEN_FAILED}
        </span>
      ) : null}
    </div>
  )
}

function Summary({ item }: { item: RepaymentSubmission }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-border p-3 text-sm">
      <dt className="text-muted-foreground">Submission</dt>
      <dd>{item.code}</dd>
      <dt className="text-muted-foreground">Loan</dt>
      <dd>{item.loanCode}</dd>
      <dt className="text-muted-foreground">Member</dt>
      <dd>{item.memberLabel}</dd>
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

function VerifyModal({
  item,
  today,
  accounts,
  onClose,
  onVerify,
}: {
  item: RepaymentSubmission
  today: ISODate
  accounts: { id: string; name: string }[] | undefined
  onClose: () => void
  onVerify: (values: VerifyRepaymentValues) => Promise<void>
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<VerifyRepaymentValues>({
    resolver: zodResolver(verifyRepaymentSchema(today)),
    defaultValues: { account_id: item.accountHint ?? '', paid_on: item.paidOn, remarks: '' },
  })
  return (
    <FormModal
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={`Verify ${item.code}`}
      description="Posts the repayment: received into the fund location, applied to interest accrued up to the payment date first, then principal. It cannot be undone."
      submitLabel="Verify and post"
      onSubmit={handleSubmit(async (values) => {
        await onVerify(values)
        onClose()
      })}
    >
      <Summary item={item} />
      <Field id="lv-account" label="Fund location" error={errors.account_id?.message}>
        <select
          id="lv-account"
          className={SELECT_CLASS}
          {...invalidProps('lv-account', errors.account_id)}
          {...register('account_id')}
        >
          <option value="">Choose a fund location</option>
          {(accounts ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </Field>
      <Field id="lv-date" label="Payment date" error={errors.paid_on?.message}>
        <Input
          id="lv-date"
          type="date"
          max={today}
          {...invalidProps('lv-date', errors.paid_on)}
          {...register('paid_on')}
        />
      </Field>
      <Field id="lv-remarks" label="Remarks (optional)" error={errors.remarks?.message}>
        <textarea
          id="lv-remarks"
          className={TEXTAREA_CLASS}
          {...invalidProps('lv-remarks', errors.remarks)}
          {...register('remarks')}
        />
      </Field>
    </FormModal>
  )
}

function RejectModal({
  item,
  onClose,
  onReject,
}: {
  item: RepaymentSubmission
  onClose: () => void
  onReject: (values: RejectRepaymentValues) => Promise<void>
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RejectRepaymentValues>({
    resolver: zodResolver(rejectRepaymentSchema),
    defaultValues: { remarks: '' },
  })
  return (
    <FormModal
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={`Reject ${item.code}`}
      description="Rejecting has no financial effect. The member sees your remarks."
      submitLabel="Reject"
      onSubmit={handleSubmit(async (values) => {
        await onReject(values)
        onClose()
      })}
    >
      <Summary item={item} />
      <Field id="lr-remarks" label="Remarks" error={errors.remarks?.message}>
        <textarea
          id="lr-remarks"
          className={TEXTAREA_CLASS}
          maxLength={REJECT_REMARKS_MAX}
          {...invalidProps('lr-remarks', errors.remarks)}
          {...register('remarks')}
        />
      </Field>
    </FormModal>
  )
}

type Action = { kind: 'verify' | 'reject'; item: RepaymentSubmission } | null

/** `/admin/loan-payments` — members' loan repayment confirmations: verify or reject (S23). */
export function LoanPaymentsQueuePage({
  getClient = loadClient,
  today,
}: {
  getClient?: GetClient
  /** Defaults to today in Asia/Manila (tests inject). */
  today?: ISODate
}) {
  const day = today ?? todayInManila()
  const queryClient = useQueryClient()
  const [filter, setFilter] = useState<Filter>('pending')
  const [action, setAction] = useState<Action>(null)
  const queue = useQuery({
    queryKey: repaymentQueueQueryKey,
    queryFn: async () => fetchRepaymentSubmissions(await getClient()),
  })
  const accounts = useFundLocations(getClient)
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: repaymentQueueQueryKey })
    await queryClient.invalidateQueries({ queryKey: adminLoansQueryKey })
    await queryClient.invalidateQueries({ queryKey: ['loans'] })
  }
  const verify = useMutation({
    mutationFn: async ({ id, values }: { id: string; values: VerifyRepaymentValues }) =>
      verifyRepaymentSubmission(await getClient(), toVerifyRepaymentArgs(id, values)),
    onSettled: invalidate,
  })
  const reject = useMutation({
    mutationFn: async ({ id, values }: { id: string; values: RejectRepaymentValues }) =>
      rejectRepaymentSubmission(await getClient(), id, values),
    onSettled: invalidate,
  })

  const rows = useMemo(
    () => (queue.data ?? []).filter((i) => filter === 'all' || i.status === filter),
    [queue.data, filter],
  )

  const columns: DataTableColumn<RepaymentSubmission>[] = [
    { id: 'code', header: 'Submission ID', accessor: (i) => i.code, sortable: true },
    { id: 'loan', header: 'Loan ID', accessor: (i) => i.loanCode, sortable: true },
    { id: 'member', header: 'Member', accessor: (i) => i.memberLabel, sortable: true },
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
      id: 'hint',
      header: 'Paid into (member)',
      accessor: (i) => i.accountHintName ?? '',
      searchable: false,
    },
    {
      id: 'receipt',
      header: 'Receipt',
      accessor: (i) => (i.receiptPath ? 'Attached' : ''),
      cell: (i) => <Receipt item={i} getClient={getClient} />,
      searchable: false,
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (i) => i.status,
      cell: (i) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge status={i.status} />
          {i.status === 'pending' ? (
            <span className="text-xs text-muted-foreground">{PENDING_NOT_APPLIED}</span>
          ) : null}
        </div>
      ),
      sortable: true,
      searchable: false,
    },
    { id: 'remarks', header: 'Remarks', accessor: (i) => i.reviewRemarks ?? '', searchable: false },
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
        title="Loan repayment confirmations"
        description="Members' loan repayment confirmations. A pending confirmation has no effect on any loan or fund balance until you verify it; verifying posts it exactly like a recorded repayment (interest first, then principal)."
      />
      <Card className="p-4 sm:p-6">
        {queue.isError ? (
          <p role="alert" className="text-sm text-danger">
            {LOAN_PAYMENTS_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="Loan repayment confirmations"
          searchPlaceholder="Search submission, loan, member, reference…"
          data={rows}
          columns={columns}
          getRowId={(i) => i.id}
          loading={queue.isLoading}
          initialSort={{ columnId: 'paid_on', direction: 'asc' }}
          emptyMessage={
            filter === 'pending'
              ? 'No loan repayment confirmations are waiting for review.'
              : 'No loan repayment confirmations.'
          }
          toolbar={
            <label className="flex items-center gap-2 text-sm">
              <span className="font-medium">Status</span>
              <select
                aria-label="Filter by status"
                className="flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm"
                value={filter}
                onChange={(e) => setFilter(e.target.value as Filter)}
              >
                {FILTERS.map((f) => (
                  <option key={f} value={f}>
                    {statusLabel(f)}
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
          today={day}
          accounts={accounts.data}
          onClose={() => setAction(null)}
          onVerify={async (values) => {
            await verify.mutateAsync({ id: action.item.id, values })
          }}
        />
      ) : null}
      {action?.kind === 'reject' ? (
        <RejectModal
          key={action.item.id}
          item={action.item}
          onClose={() => setAction(null)}
          onReject={async (values) => {
            await reject.mutateAsync({ id: action.item.id, values })
          }}
        />
      ) : null}
    </div>
  )
}
