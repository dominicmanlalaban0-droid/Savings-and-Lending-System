import { BellRing, CalendarCheck } from 'lucide-react'
import { Link } from 'react-router'
import { Card } from '@/components/ui/cards'
import { StatusBadge } from '@/components/ui/status-badge'
import {
  CONTRIBUTION_EXPIRED_NOTICE,
  CONTRIBUTION_GRACE_WARNING,
  LOAN_OVERDUE_NOTICE,
  REMINDERS_EMPTY,
  REMINDERS_LOAD_FAILED,
  REMINDERS_NOTE,
  REMINDER_STATUS_TONES,
  dueText,
  formatMoney,
  formatReminderDate,
  graceText,
  loadClient,
  officialContributionLabel,
  reminderStatusLabel,
  useMyReminders,
  type GetClient,
  type Reminder,
} from './reminders'

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  )
}

function ContributionDetails({ r }: { r: Reminder }) {
  const official = officialContributionLabel(r.officialStatus)
  return (
    <>
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
        <Figure
          label={r.status === 'overdue' ? 'Unpaid amount' : 'Amount due'}
          value={formatMoney(r.amountDue)}
        />
        {r.scheduledAmount !== null ? (
          <Figure label="Scheduled amount" value={formatMoney(r.scheduledAmount)} />
        ) : null}
        <Figure label="Item status" value={official} />
        {r.amountPaid !== null && r.amountPaid > 0 ? (
          <Figure label="Already applied" value={formatMoney(r.amountPaid)} />
        ) : null}
      </dl>
      {r.status === 'overdue' ? (
        <p className="text-sm text-danger" data-testid="expired-notice">
          {CONTRIBUTION_EXPIRED_NOTICE}
        </p>
      ) : r.status === 'grace_period' ? (
        <p className="text-sm text-warning" data-testid="grace-warning">
          {r.daysLeftInGrace === 0 ? 'Today is the last day. ' : ''}
          {CONTRIBUTION_GRACE_WARNING}
        </p>
      ) : null}
    </>
  )
}

function LoanDetails({ r }: { r: Reminder }) {
  return (
    <>
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <Figure
          label={
            r.status === 'overdue' || r.status === 'grace_period' ? 'Amount due now' : 'Amount due'
          }
          value={formatMoney(r.amountDue)}
        />
        {r.principalOutstanding !== null ? (
          <Figure label="Outstanding principal" value={formatMoney(r.principalOutstanding)} />
        ) : null}
        {r.accruedInterest !== null ? (
          <Figure label="Accrued interest" value={formatMoney(r.accruedInterest)} />
        ) : null}
        {r.totalOutstanding !== null ? (
          <Figure label="Total outstanding" value={formatMoney(r.totalOutstanding)} />
        ) : null}
      </dl>
      {r.status === 'overdue' ? (
        <p className="text-sm text-danger">{LOAN_OVERDUE_NOTICE}</p>
      ) : r.status === 'grace_period' ? (
        <p className="text-sm text-warning" data-testid="grace-warning">
          {r.daysLeftInGrace === 0 ? 'Today is the last day of the grace period. ' : ''}
          Pay the amount due by {formatReminderDate(r.graceUntil)} to keep the loan current.
        </p>
      ) : null}
    </>
  )
}

function ReminderCard({ r }: { r: Reminder }) {
  const title =
    r.kind === 'contribution'
      ? `Contribution due ${formatReminderDate(r.dueDate)}`
      : `Loan ${r.entityRef} · reminder date ${formatReminderDate(r.dueDate)}`
  const grace = graceText(r)
  return (
    <li
      className="flex flex-col gap-2 py-3"
      data-testid="reminder"
      data-kind={r.kind}
      data-status={r.status}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{title}</span>
        <StatusBadge
          status={r.status}
          tone={REMINDER_STATUS_TONES[r.status]}
          label={reminderStatusLabel(r.status, r.kind)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {dueText(r)}
        {grace ? ` · ${grace}` : ''}
      </p>
      {r.kind === 'contribution' ? <ContributionDetails r={r} /> : <LoanDetails r={r} />}
      <Link
        to={r.linkPath}
        className="text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        {r.kind === 'contribution' ? 'View contribution schedule' : `View loan ${r.entityRef}`}
      </Link>
    </li>
  )
}

/** Member dashboard "Reminders / Upcoming Payments" (D29), from my_reminders(). */
export function RemindersSection({ getClient = loadClient }: { getClient?: GetClient }) {
  const reminders = useMyReminders(getClient)
  return (
    <Card className="flex flex-col gap-3 p-4" aria-labelledby="my-reminders">
      <div className="flex items-start gap-2">
        <BellRing className="mt-0.5 size-4 text-muted-foreground" aria-hidden="true" />
        <div>
          <h2 id="my-reminders" className="text-sm font-semibold">
            Reminders / Upcoming Payments
          </h2>
          <p className="text-xs text-muted-foreground">{REMINDERS_NOTE}</p>
        </div>
      </div>
      {reminders.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading reminders…
        </p>
      ) : reminders.isError ? (
        <p role="alert" className="text-sm text-danger">
          {REMINDERS_LOAD_FAILED}
        </p>
      ) : reminders.data.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-sm text-muted-foreground">
          <CalendarCheck className="size-5" aria-hidden="true" />
          <p>{REMINDERS_EMPTY}</p>
        </div>
      ) : (
        <ul className="divide-y" aria-label="Reminders list">
          {reminders.data.map((r) => (
            <ReminderCard key={r.key} r={r} />
          ))}
        </ul>
      )}
    </Card>
  )
}
