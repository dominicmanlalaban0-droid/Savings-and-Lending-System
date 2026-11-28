import { Link } from 'react-router'
import { Plus } from 'lucide-react'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { StatusBadge } from '@/components/ui/status-badge'
import { formatPHP } from '@/lib/money'
import { useMySubmissions } from './hooks'
import {
  formatPaidOn,
  loadClient,
  PAYMENT_METHOD_LABELS,
  PENDING_NOT_COUNTED,
  type GetClient,
  type PaymentSubmission,
} from './payments'

export const SUBMISSIONS_LOAD_FAILED = 'Your payment confirmations could not be loaded.'

function StatusCell({ s }: { s: PaymentSubmission }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <StatusBadge status={s.status} />
      {s.status === 'pending' ? (
        <span className="text-xs text-muted-foreground">{PENDING_NOT_COUNTED}</span>
      ) : null}
    </div>
  )
}

/** The member's own payment confirmations (read-only; submissions cannot be edited). */
export function PaymentsPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const submissions = useMySubmissions(getClient)

  const columns: DataTableColumn<PaymentSubmission>[] = [
    { id: 'code', header: 'Submission ID', accessor: (s) => s.code, sortable: true },
    {
      id: 'paid_on',
      header: 'Paid on',
      accessor: (s) => s.paidOn,
      cell: (s) => formatPaidOn(s.paidOn),
      sortable: true,
      searchable: false,
    },
    {
      id: 'amount',
      header: 'Amount',
      accessor: (s) => s.amount,
      cell: (s) => formatPHP(s.amount),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'method',
      header: 'Method',
      accessor: (s) => PAYMENT_METHOD_LABELS[s.paymentMethod],
      searchable: false,
    },
    { id: 'reference_no', header: 'Reference no.', accessor: (s) => s.referenceNo ?? '' },
    {
      id: 'receipt',
      header: 'Receipt',
      accessor: (s) => (s.hasReceipt ? 'Attached' : '—'),
      searchable: false,
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (s) => s.status,
      cell: (s) => <StatusCell s={s} />,
      sortable: true,
      searchable: false,
    },
    {
      id: 'remarks',
      header: 'Treasurer remarks',
      accessor: (s) => s.reviewRemarks ?? '',
      searchable: false,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="My payment confirmations"
        description="Tell the treasurer about a contribution you paid. Confirmations stay Pending — and are not counted in your totals — until the treasurer verifies them."
        actions={
          <Button asChild>
            <Link to="/portal/payments/new">
              <Plus aria-hidden="true" />
              Submit payment confirmation
            </Link>
          </Button>
        }
      />
      <Card className="p-4 sm:p-6">
        {submissions.isError ? (
          <p role="alert" className="text-sm text-danger">
            {SUBMISSIONS_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="My payment confirmations"
          searchPlaceholder="Search submission ID or reference…"
          data={submissions.data ?? []}
          columns={columns}
          getRowId={(s) => s.id}
          loading={submissions.isLoading}
          initialSort={{ columnId: 'paid_on', direction: 'desc' }}
          emptyMessage="You have not submitted any payment confirmations yet."
        />
      </Card>
    </div>
  )
}
