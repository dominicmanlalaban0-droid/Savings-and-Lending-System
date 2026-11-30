import type { ReactNode } from 'react'
import { Receipt } from 'lucide-react'
import { PageHeader } from '@/app/pages'
import { Card, StatCard } from '@/components/ui/cards'
import { formatDateJoined, loadClient, type GetClient } from '@/features/members/members'
import { formatExactPHP, ZERO_TOTALS, type TotalsFigures } from '@/features/contributions/summaries'
import { formatPHP } from '@/lib/money'
import { ZERO_LOAN_TOTALS, type MyLoanTotals } from '@/features/loans/balances'
import { useMyPaymentDues } from '@/features/loans/hooks'
import { NEXT_PAYMENT_LOAD_FAILED, type NextPaymentDue } from '@/features/loans/views'
import { todayInManila, type ISODate } from '@/lib/dates'
import { useMyContributionTotals, useMyLoanTotals, useMyMember } from './hooks'
import {
  CONTRIBUTIONS_NOTE,
  LOAN_TOTALS_NOTE,
  NEXT_PAYMENT_CARD_NOTE,
  NEXT_PAYMENT_NONE,
  MY_LOAN_TOTALS_LOAD_FAILED,
  MY_MEMBER_LOAD_FAILED,
  MY_MEMBER_NOT_LINKED,
  MY_TOTALS_LOAD_FAILED,
  PLACEHOLDER_PORTAL_SUMMARY,
  TRANSACTIONS_NOTE,
  type PortalSummary,
} from './portal'

const countFormat = new Intl.NumberFormat('en-PH')

function Greeting({ getClient }: { getClient: GetClient }) {
  const me = useMyMember(getClient)
  if (me.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading your details…
      </p>
    )
  }
  if (me.isError) {
    return (
      <p role="alert" className="text-sm text-danger">
        {MY_MEMBER_LOAD_FAILED}
      </p>
    )
  }
  if (!me.data) {
    return (
      <p role="alert" className="text-sm text-danger">
        {MY_MEMBER_NOT_LINKED}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-0.5" data-testid="portal-greeting">
      <p className="text-lg font-medium">Welcome, {me.data.full_name}</p>
      <p className="text-sm text-muted-foreground">Member ID {me.data.member_code}</p>
    </div>
  )
}

/** "Next Payment Due" card text: the most urgent due of the member's open loans (S26). */
function nextPaymentCard(due: NextPaymentDue | null): { value: string; hint: string } {
  if (!due) return { value: NEXT_PAYMENT_NONE, hint: NEXT_PAYMENT_CARD_NOTE }
  const amount = due.amount === null ? 'amount unavailable' : formatPHP(due.amount)
  return {
    value: due.kind === 'overdue' ? 'Now (overdue)' : formatDateJoined(due.date),
    hint: `${amount} · ${due.code} · ${due.description}`,
  }
}

export function PortalDashboardPage({
  getClient = loadClient,
  summary = PLACEHOLDER_PORTAL_SUMMARY,
  today,
  reminders,
}: {
  getClient?: GetClient
  /** S37b · the "Reminders / Upcoming Payments" section (rendered after the summary cards). */
  reminders?: ReactNode
  /** Recent transactions are a placeholder until S33. */
  summary?: PortalSummary
  /** Asia/Manila calendar date; injectable for deterministic tests. */
  today?: ISODate
}) {
  const s = summary
  const dues = useMyPaymentDues(getClient, today ?? todayInManila())
  const next = dues.isError
    ? { value: '—', hint: NEXT_PAYMENT_CARD_NOTE }
    : nextPaymentCard(dues.next)
  // Real verified-only figures (S17); pending submissions never reach this view.
  const totals = useMyContributionTotals(getClient)
  const money = (pick: (t: TotalsFigures) => bigint) =>
    totals.isError ? '—' : formatExactPHP(pick(totals.data ?? ZERO_TOTALS))
  // Real since S24: own open loans, verified repayments only, interest due as of today.
  const loanTotals = useMyLoanTotals(getClient)
  const loanFigure = (pick: (t: MyLoanTotals) => string) =>
    loanTotals.isError ? '—' : pick(loanTotals.data ?? ZERO_LOAN_TOTALS)
  return (
    <>
      <PageHeader
        title="Member portal"
        description="Your savings, contributions and loans at a glance."
      />
      <Greeting getClient={getClient} />

      <section aria-labelledby="portal-summary" className="flex flex-col gap-3">
        <h2
          id="portal-summary"
          className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
        >
          My account
        </h2>
        {totals.isError ? (
          <p role="alert" className="text-sm text-danger">
            {MY_TOTALS_LOAD_FAILED}
          </p>
        ) : null}
        {dues.isError ? (
          <p role="alert" className="text-sm text-danger">
            {NEXT_PAYMENT_LOAD_FAILED}
          </p>
        ) : null}
        {loanTotals.isError ? (
          <p role="alert" className="text-sm text-danger">
            {MY_LOAN_TOTALS_LOAD_FAILED}
          </p>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <StatCard
            label="Total Contributions"
            value={money((t) => t.totalContributions)}
            hint={CONTRIBUTIONS_NOTE}
            loading={totals.isPending}
          />
          <StatCard
            label="Total Savings"
            value={money((t) => t.totalSavings)}
            hint={CONTRIBUTIONS_NOTE}
            loading={totals.isPending}
          />
          <StatCard
            label="Active Loans"
            value={loanFigure((t) => countFormat.format(t.activeLoans))}
            hint={LOAN_TOTALS_NOTE}
            loading={loanTotals.isPending}
          />
          <StatCard
            label="Outstanding Principal"
            value={loanFigure((t) => formatExactPHP(t.outstandingPrincipal))}
            hint={LOAN_TOTALS_NOTE}
            loading={loanTotals.isPending}
          />
          <StatCard
            label="Outstanding Interest"
            value={loanFigure((t) => formatExactPHP(t.outstandingInterest))}
            hint={LOAN_TOTALS_NOTE}
            loading={loanTotals.isPending}
          />
          <StatCard
            label="Next Payment Due"
            value={next.value}
            hint={next.hint}
            loading={dues.isPending}
          />
        </div>
      </section>

      {reminders}

      <Card className="flex flex-col gap-3 p-4" aria-labelledby="recent-transactions">
        <div>
          <h2 id="recent-transactions" className="text-sm font-semibold">
            Recent Transactions
          </h2>
          <p className="text-xs text-muted-foreground">{TRANSACTIONS_NOTE}</p>
        </div>
        {s.recentTransactions.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-10 text-sm text-muted-foreground">
            <Receipt className="size-5" aria-hidden="true" />
            <p>No transactions yet.</p>
          </div>
        ) : (
          <ul className="divide-y" aria-label="Recent transactions list">
            {s.recentTransactions.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>
                  <span className="block font-medium">{t.description}</span>
                  <span className="text-xs text-muted-foreground">{formatDateJoined(t.date)}</span>
                </span>
                <span className="tabular-nums">{formatPHP(t.amount)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}
