import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import { PageHeader } from '@/app/pages'
import { useAuth } from '@/app/auth/auth-context'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { todayInManila, type ISODate } from '@/lib/dates'
import { LoanBalancesSection } from './LoanBalancesSection'
import { LoanOverview, NextPaymentDuePanel, ReminderStatusSection } from './LoanDetailSections'
import { fetchLoan, loadClient, overdueNotice, type GetClient } from './loans'
import { isReleasedStatus } from './release'
import { isPayableStatus } from './repayments'
import { fetchPaymentDue, NEXT_PAYMENT_LOAD_FAILED, paymentDueQueryKey } from './views'

export const MY_LOAN_LOAD_FAILED = 'Your loan could not be loaded.'
export const MY_LOAN_NOT_FOUND = 'Loan not found.'

/**
 * `/portal/loans/:id` — the member's own loan (S26): every M4 field, Next Payment Due,
 * balances + statement (verified repayments only), reminder schedule with status. RLS decides
 * visibility: another member's loan id simply returns "not found".
 */
export function MyLoanDetailPage({
  getClient = loadClient,
  today,
}: {
  getClient?: GetClient
  /** Asia/Manila calendar date; injectable for deterministic tests. */
  today?: ISODate
}) {
  const day = today ?? todayInManila()
  const { id = '' } = useParams<{ id: string }>()
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  const loan = useQuery({
    queryKey: ['portal', 'loans', userId, id],
    queryFn: async () => fetchLoan(await getClient(), id),
    enabled: id !== '' && userId !== '',
  })
  const l = loan.data ?? null
  const due = useQuery({
    queryKey: paymentDueQueryKey(id, day),
    queryFn: async () => (l ? fetchPaymentDue(await getClient(), l, day) : null),
    enabled: l !== null && isPayableStatus(l.status),
  })

  let body: React.ReactNode
  if (loan.isError) {
    body = (
      <p role="alert" className="text-sm text-danger">
        {MY_LOAN_LOAD_FAILED}
      </p>
    )
  } else if (loan.isPending) {
    body = <p className="text-sm text-muted-foreground">Loading…</p>
  } else if (!l) {
    body = <p className="text-sm text-muted-foreground">{MY_LOAN_NOT_FOUND}</p>
  } else {
    const payable = isPayableStatus(l.status)
    body = (
      <div className="flex flex-col gap-6">
        {l.overdue ? (
          <Card className="border-danger/40 p-4 text-sm text-danger sm:p-6">
            {overdueNotice({ code: l.code, overdue: l.overdue })}
          </Card>
        ) : null}
        <Card className="flex flex-col gap-4 p-4 sm:p-6">
          <h2 className="font-semibold">Overview</h2>
          <LoanOverview loan={l} />
        </Card>
        {payable ? (
          <NextPaymentDuePanel
            due={due.data ?? null}
            loading={due.isPending}
            error={due.isError ? NEXT_PAYMENT_LOAD_FAILED : null}
          />
        ) : null}
        {isReleasedStatus(l.status) ? (
          <LoanBalancesSection loanId={l.id} getClient={getClient} />
        ) : null}
        {isReleasedStatus(l.status) ? (
          <ReminderStatusSection loan={l} today={day} getClient={getClient} />
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={l ? `My loan ${l.code}` : 'My loan'}
        description="Your loan, its balances and statement (verified payments only) and its reminder dates. Interest accrues daily on the remaining principal; reminder dates are for reminders only."
        actions={
          <div className="flex flex-wrap gap-2">
            {l && isPayableStatus(l.status) ? (
              <Button asChild>
                <Link to={`/portal/loans/${l.id}/pay`}>Pay this loan</Link>
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link to="/portal/loans">Back to my loans</Link>
            </Button>
          </div>
        }
      />
      {body}
    </div>
  )
}
