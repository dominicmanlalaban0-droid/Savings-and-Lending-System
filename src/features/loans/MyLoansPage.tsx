import { Link } from 'react-router'
import { Plus } from 'lucide-react'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { StatusBadge } from '@/components/ui/status-badge'
import { formatPHP } from '@/lib/money'
import { useMyLoans, useMyPaymentDues } from './hooks'
import { NextPaymentDuePanel } from './LoanDetailSections'
import { NEXT_PAYMENT_LOAD_FAILED } from './views'
import { todayInManila, type ISODate } from '@/lib/dates'
import {
  formatSubmittedAt,
  formatTerm,
  loadClient,
  overdueNotice,
  overdueReasonText,
  PENDING_LOAN_NOTE,
  type GetClient,
  type Loan,
  type OverdueInfo,
} from './loans'
import { isReleasedStatus } from './release'
import { isPayableStatus } from './repayments'

export const MY_LOANS_LOAD_FAILED = 'Your loans could not be loaded.'

export function LoanStatusCell({ loan }: { loan: Loan }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <StatusBadge
        status={loan.status}
        tooltip={loan.overdue ? overdueReasonText(loan.overdue) : undefined}
      />
      {loan.status === 'pending' ? (
        <span className="text-xs text-muted-foreground">{PENDING_LOAN_NOTE}</span>
      ) : null}
      {loan.overdue ? (
        <span className="text-xs text-danger">
          {loan.overdue.reason === 'maturity'
            ? 'Past maturity'
            : `Missed reminder #${loan.overdue.reminderNo ?? '?'}`}
        </span>
      ) : null}
    </div>
  )
}

/** The member's own loan applications and loans (read-only) with the Next Payment Due (S26). */
export function MyLoansPage({
  getClient = loadClient,
  today,
}: {
  getClient?: GetClient
  /** Asia/Manila calendar date; injectable for deterministic tests. */
  today?: ISODate
}) {
  const day = today ?? todayInManila()
  const loans = useMyLoans(getClient)
  const dues = useMyPaymentDues(getClient, day)
  const overdue = (loans.data ?? []).filter(
    (l): l is Loan & { overdue: OverdueInfo } => l.overdue !== null,
  )

  const columns: DataTableColumn<Loan>[] = [
    { id: 'code', header: 'Loan ID', accessor: (l) => l.code, sortable: true },
    { id: 'application', header: 'Application ID', accessor: (l) => l.applicationCode },
    {
      id: 'submitted',
      header: 'Applied on',
      accessor: (l) => l.submittedAt,
      cell: (l) => formatSubmittedAt(l.submittedAt),
      sortable: true,
      searchable: false,
    },
    {
      id: 'amount',
      header: 'Amount requested',
      accessor: (l) => l.requestedAmount,
      cell: (l) => formatPHP(l.requestedAmount),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'term',
      header: 'Term',
      accessor: (l) => l.requestedTermMonths,
      cell: (l) => formatTerm(l.requestedTermMonths),
      searchable: false,
    },
    { id: 'purpose', header: 'Purpose', accessor: (l) => l.purpose },
    {
      id: 'loan_date',
      header: 'Loan date',
      accessor: (l) => l.loanDate ?? '',
      cell: (l) => l.loanDate ?? '—',
      sortable: true,
      searchable: false,
    },
    {
      id: 'next_reminder',
      header: 'Next reminder',
      accessor: (l) => l.nextReminderDate ?? '',
      cell: (l) => l.nextReminderDate ?? '—',
      searchable: false,
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (l) => l.status,
      cell: (l) => <LoanStatusCell loan={l} />,
      sortable: true,
      searchable: false,
    },
    {
      id: 'remarks',
      header: 'Treasurer remarks',
      accessor: (l) => l.reviewRemarks ?? '',
      searchable: false,
    },
    {
      id: 'actions',
      header: 'Actions',
      accessor: () => '',
      searchable: false,
      cell: (l) => (
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm" variant="ghost">
            <Link to={`/portal/loans/${l.id}`} aria-label={`View ${l.code}`}>
              {isReleasedStatus(l.status) ? 'Details & statement' : 'Details'}
            </Link>
          </Button>
          {isPayableStatus(l.status) ? (
            <Button asChild size="sm" variant="outline">
              <Link to={`/portal/loans/${l.id}/pay`} aria-label={`Pay ${l.code}`}>
                Pay
              </Link>
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="My loans"
        description="Your loan applications and loans. A Pending application is not a loan yet: nothing is released or charged until the treasurer approves and releases it. Once released, interest accrues daily on the outstanding principal from the loan date; reminder dates are for reminders only."
        actions={
          <Button asChild>
            <Link to="/portal/loans/apply">
              <Plus aria-hidden="true" />
              Apply for a loan
            </Link>
          </Button>
        }
      />
      <NextPaymentDuePanel
        due={dues.next}
        loading={dues.isPending}
        error={dues.isError ? NEXT_PAYMENT_LOAD_FAILED : null}
      />
      {overdue.length > 0 ? (
        <Card className="border-danger/40 p-4 sm:p-6" aria-labelledby="overdue-notice-title">
          <h2 id="overdue-notice-title" className="text-base font-semibold text-danger">
            Overdue
          </h2>
          <ul className="mt-2 flex flex-col gap-2 text-sm">
            {overdue.map((l) => (
              <li key={l.id} data-testid={`overdue-notice-${l.code}`}>
                {overdueNotice(l)}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card className="p-4 sm:p-6">
        {loans.isError ? (
          <p role="alert" className="text-sm text-danger">
            {MY_LOANS_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="My loans"
          searchPlaceholder="Search loan ID or purpose…"
          data={loans.data ?? []}
          columns={columns}
          getRowId={(l) => l.id}
          loading={loans.isLoading}
          initialSort={{ columnId: 'submitted', direction: 'desc' }}
          emptyMessage="You have not applied for a loan yet."
        />
      </Card>
    </div>
  )
}
