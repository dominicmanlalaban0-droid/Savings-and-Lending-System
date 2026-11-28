import { useQuery } from '@tanstack/react-query'
import { ShieldAlert } from 'lucide-react'
import { Card } from '@/components/ui/cards'
import { StatusBadge } from '@/components/ui/status-badge'
import type { ISODate } from '@/lib/dates'
import { formatPHP } from '@/lib/money'
import {
  formatSubmittedAt,
  formatTerm,
  INTEREST_METHOD_LABEL,
  overdueReasonText,
  type GetClient,
  type Loan,
} from './loans'
import { fetchReminderSchedule, REMINDER_NOTE, reminderScheduleQueryKey } from './release'
import { REMINDERS_LOAD_FAILED, SelfReleasedBadge } from './ReleaseLoanSection'
import { selfFlagLabel } from './review'
import {
  ACTIVITY_LOAD_FAILED,
  buildActivity,
  dayCountLabel,
  evaluationsQueryKey,
  EVALUATIONS_LOAD_FAILED,
  fetchEvaluations,
  fetchLoanAudit,
  formatRate,
  loanAuditQueryKey,
  NEXT_PAYMENT_NOTE,
  reminderStatuses,
  reminderStatusLabel,
  reminderStatusTone,
  type NextPaymentDue,
} from './views'

/** D18 badge, shown wherever a self-approved (or self-reviewed) loan is listed. */
export function SelfApprovedBadge({ status }: { status: string }) {
  return (
    <span
      data-tone="warning"
      className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-soft px-2 py-0.5 text-xs font-medium whitespace-nowrap text-warning"
    >
      <ShieldAlert className="size-3" aria-hidden="true" />
      {selfFlagLabel(status)}
    </span>
  )
}

/** Status badge with the Overdue reason and the D18 self-approval / self-release flags. */
export function LoanBadges({ loan }: { loan: Loan }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <StatusBadge
        status={loan.status}
        tooltip={loan.overdue ? overdueReasonText(loan.overdue) : undefined}
      />
      {loan.selfApproved ? <SelfApprovedBadge status={loan.status} /> : null}
      {loan.selfReleased ? <SelfReleasedBadge /> : null}
    </div>
  )
}

/** Every spec M4 field of a loan (plus application details). */
export function LoanOverview({ loan }: { loan: Loan }) {
  const amount =
    loan.principal !== null
      ? formatPHP(loan.principal)
      : `${formatPHP(loan.requestedAmount)} (requested)`
  const term =
    loan.termMonths !== null
      ? formatTerm(loan.termMonths)
      : `${formatTerm(loan.requestedTermMonths)} (requested)`
  const rows: [string, React.ReactNode][] = [
    ['Loan ID', loan.code],
    ['Application ID', loan.applicationCode],
    ['Member ID', loan.memberCode],
    ['Borrower', loan.borrowerName],
    ['Loan Amount', amount],
    ['Loan Date', loan.loanDate ?? '— (not released)'],
    [
      'Interest Rate',
      loan.monthlyRatePercent === null
        ? '— (set at approval)'
        : `${formatRate(loan.monthlyRatePercent)}% per month`,
    ],
    ['Interest Method', INTEREST_METHOD_LABEL],
    ['Day-count convention', dayCountLabel(loan.dayCountConvention)],
    ['Loan Term', term],
    ['Due Date', loan.dueDate ?? '— (set at release)'],
    ['Next reminder', loan.nextReminderDate ?? '—'],
    ['Status', <LoanBadges key="status" loan={loan} />],
    ['Purpose', loan.purpose],
    ['Applied on', formatSubmittedAt(loan.submittedAt)],
    ['Entered by', loan.submittedByAdmin ? 'Admin' : 'Member'],
  ]
  if (loan.reviewRemarks) rows.push(['Treasurer remarks', loan.reviewRemarks])
  if (loan.overdue) rows.push(['Overdue reason', overdueReasonText(loan.overdue)])
  return (
    <dl
      data-testid="loan-overview"
      className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]"
    >
      {rows.map(([k, v]) => (
        <div key={k} className="contents" data-testid={`ov-${k}`}>
          <dt className="font-medium text-muted-foreground">{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Reminder dates with each reminder's D19 status (from the overdue evaluation log). */
export function ReminderStatusSection({
  loan,
  today,
  getClient,
}: {
  loan: Pick<Loan, 'id' | 'status'>
  today: ISODate
  getClient: GetClient
}) {
  const reminders = useQuery({
    queryKey: reminderScheduleQueryKey(loan.id),
    queryFn: async () => fetchReminderSchedule(await getClient(), loan.id),
  })
  const evaluations = useQuery({
    queryKey: evaluationsQueryKey(loan.id),
    queryFn: async () => fetchEvaluations(await getClient(), loan.id),
  })
  let body: React.ReactNode
  if (reminders.isError) {
    body = (
      <p role="alert" className="text-sm text-danger">
        {REMINDERS_LOAD_FAILED}
      </p>
    )
  } else if (evaluations.isError) {
    body = (
      <p role="alert" className="text-sm text-danger">
        {EVALUATIONS_LOAD_FAILED}
      </p>
    )
  } else if (reminders.isPending || evaluations.isPending) {
    body = <p className="text-sm text-muted-foreground">Loading…</p>
  } else if (reminders.data.length === 0) {
    body = <p className="text-sm text-muted-foreground">No reminder dates.</p>
  } else {
    const rows = reminderStatuses(reminders.data, evaluations.data, loan.status, today)
    body = (
      <div className="overflow-x-auto">
        <table className="w-full text-sm" aria-label="Reminder schedule">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="pr-6 font-medium">No.</th>
              <th className="pr-6 font-medium">Reminder date</th>
              <th className="font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.no} data-testid={`reminder-${r.no}`}>
                <td className="pr-6">{r.no}</td>
                <td className="pr-6">{r.dueDate}</td>
                <td>
                  <StatusBadge
                    status={r.status.kind}
                    label={reminderStatusLabel(r.status)}
                    tone={reminderStatusTone(r.status)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-6">
      <h2 className="font-semibold">Reminder schedule</h2>
      <p className="text-xs text-muted-foreground">{REMINDER_NOTE}</p>
      <p className="text-xs text-muted-foreground">
        A reminder is overdue when its date + grace period has passed and the interest accrued to
        that date is still unpaid.
      </p>
      {body}
    </Card>
  )
}

/** Admin-only history: status changes (audit log) and overdue evaluations. */
export function ActivitySection({ loanId, getClient }: { loanId: string; getClient: GetClient }) {
  const audit = useQuery({
    queryKey: loanAuditQueryKey(loanId),
    queryFn: async () => fetchLoanAudit(await getClient(), loanId),
  })
  const evaluations = useQuery({
    queryKey: evaluationsQueryKey(loanId),
    queryFn: async () => fetchEvaluations(await getClient(), loanId),
  })
  let body: React.ReactNode
  if (audit.isError || evaluations.isError) {
    body = (
      <p role="alert" className="text-sm text-danger">
        {ACTIVITY_LOAD_FAILED}
      </p>
    )
  } else if (audit.isPending || evaluations.isPending) {
    body = <p className="text-sm text-muted-foreground">Loading…</p>
  } else {
    const entries = buildActivity(audit.data, evaluations.data)
    body =
      entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">No history yet.</p>
      ) : (
        <ol className="flex flex-col gap-2 text-sm" aria-label="Loan history">
          {entries.map((e) => (
            <li key={e.id} className="flex flex-col sm:flex-row sm:gap-3">
              <time className="shrink-0 text-muted-foreground tabular-nums" dateTime={e.at}>
                {formatSubmittedAt(e.at)}
              </time>
              <span>{e.what}</span>
              <span className="text-xs text-muted-foreground sm:ml-auto">{e.by}</span>
            </li>
          ))}
        </ol>
      )
  }
  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-6">
      <h2 className="font-semibold">Activity history</h2>
      <p className="text-xs text-muted-foreground">
        Status changes from the audit log and overdue evaluations. The history cannot be edited.
      </p>
      {body}
    </Card>
  )
}

/** Member "Next Payment Due" panel for one or more loans. */
export function NextPaymentDuePanel({
  due,
  loading,
  error,
}: {
  due: NextPaymentDue | null
  loading: boolean
  error: string | null
}) {
  let body: React.ReactNode
  if (error) {
    body = (
      <p role="alert" className="text-sm text-danger">
        {error}
      </p>
    )
  } else if (loading) {
    body = <p className="text-sm text-muted-foreground">Loading…</p>
  } else if (!due) {
    body = <p className="text-sm">No payment due — you have no open loans.</p>
  } else {
    body = (
      <dl
        data-testid="next-payment-due"
        className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm"
      >
        <dt className="text-muted-foreground">For</dt>
        <dd>{`Loan ${due.code}`}</dd>
        <dt className="text-muted-foreground">{due.kind === 'overdue' ? 'Due' : 'Date'}</dt>
        <dd className={due.kind === 'overdue' ? 'font-medium text-danger' : ''}>
          {due.kind === 'overdue' ? 'Now (overdue)' : due.date}
        </dd>
        <dt className="text-muted-foreground">Amount</dt>
        <dd className="tabular-nums">
          {due.amount === null ? '—' : formatPHP(due.amount)}
          <span className="block text-xs text-muted-foreground">{due.description}</span>
        </dd>
      </dl>
    )
  }
  return (
    <Card className="flex flex-col gap-2 p-4 sm:p-6" aria-labelledby="next-payment-title">
      <h2 id="next-payment-title" className="font-semibold">
        Next Payment Due
      </h2>
      {body}
      <p className="text-xs text-muted-foreground">{NEXT_PAYMENT_NOTE}</p>
    </Card>
  )
}
