import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { Card, StatCard } from '@/components/ui/cards'
import { FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { todayInManila } from '@/lib/dates'
import { formatTxnDate } from './contributions'
import {
  countByStatus,
  dueDaysText,
  formatCentavos,
  loadClient,
  makeEndPlanSchema,
  makePlanSchema,
  overdueTotals,
  PREVIEW_HEADING,
  PREVIEW_NOTE,
  previewLineText,
  previewUnapplied,
  REASON_MAX,
  SCHEDULE_STATUS_LABELS,
  SCHEDULE_STATUS_TONES,
  toCreatePlanArgs,
  useAllocationPreview,
  useCreatePlan,
  useEndPlan,
  useOverdueCounts,
  usePlans,
  useSchedule,
  type ContributionPlan,
  type EndPlanValues,
  type GetClient,
  type PlanValues,
  type PreviewAllocation,
  type ScheduleItem,
  type ScheduleStatus,
} from './schedules'

/**
 * S33b UI building blocks (D27). Errors render as plain text (no role="alert") so these panels,
 * composed next to existing pages, never compete with the page's own alerts.
 */

export function ScheduleStatusBadge({ status }: { status: ScheduleStatus }) {
  return (
    <StatusBadge
      status={status}
      tone={SCHEDULE_STATUS_TONES[status]}
      label={SCHEDULE_STATUS_LABELS[status]}
    />
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Live allocation preview                                                                          */
/* ---------------------------------------------------------------------------------------------- */

export const PREVIEW_FAILED = 'Could not preview which schedule items this payment covers.'
export const PREVIEW_EMPTY = 'No open schedule item can take this payment.'

/**
 * "This payment will be applied to: …" — shown before submission/confirmation. Renders nothing
 * without a `preview` function or before the inputs are complete. `memberId` null = the
 * signed-in member; undefined/'' = no member chosen yet.
 */
export function AllocationPreview({
  preview,
  memberId,
  amount,
  receiptDate,
}: {
  preview: PreviewAllocation | undefined
  memberId: string | null | undefined
  amount: string | undefined
  receiptDate: string | undefined
}) {
  const p = useAllocationPreview(preview, memberId, amount, receiptDate)
  if (!preview || !p.enabled || p.amount === null) return null
  const lines = p.query.data ?? []
  const unapplied = previewUnapplied(lines, p.amount)
  return (
    <section
      aria-label="Schedule allocation preview"
      className="space-y-1 rounded-md border border-border bg-muted/40 p-3 text-sm"
    >
      <p className="font-medium">{PREVIEW_HEADING}</p>
      {p.query.isPending ? (
        <p className="text-muted-foreground">Checking the schedule…</p>
      ) : p.query.isError ? (
        <p className="text-destructive">{PREVIEW_FAILED}</p>
      ) : lines.length === 0 ? (
        <p className="text-muted-foreground">{PREVIEW_EMPTY}</p>
      ) : (
        <ul className="list-disc space-y-0.5 pl-5" data-testid="allocation-preview">
          {lines.map((l) => (
            <li key={l.itemId}>{previewLineText(l)}</li>
          ))}
        </ul>
      )}
      {!p.query.isPending && !p.query.isError && unapplied > 0n ? (
        <p className="text-muted-foreground">
          {`${formatCentavos(unapplied)} goes to later schedule items once they are generated.`}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{PREVIEW_NOTE}</p>
    </section>
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Schedule table                                                                                   */
/* ---------------------------------------------------------------------------------------------- */

export function ScheduleTable({
  items,
  caption,
}: {
  items: readonly ScheduleItem[]
  caption: string
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th scope="col" className="py-2 pr-4 font-medium">
              Due date
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Amount due
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Paid
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Grace until
            </th>
            <th scope="col" className="py-2 font-medium">
              Status
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id} className="border-b border-border last:border-0">
              <td className="py-2 pr-4">{formatTxnDate(i.dueDate)}</td>
              <td className="py-2 pr-4">{formatCentavos(i.amountDue)}</td>
              <td className="py-2 pr-4">{formatCentavos(i.allocated)}</td>
              <td className="py-2 pr-4">{formatTxnDate(i.graceUntil)}</td>
              <td className="py-2">
                <ScheduleStatusBadge status={i.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ScheduleCounts({ items }: { items: readonly ScheduleItem[] }) {
  const c = countByStatus(items)
  return (
    <ul className="flex flex-wrap gap-2 text-sm" aria-label="Schedule summary">
      {(['overdue', 'unpaid', 'partially_paid', 'paid_in_advance', 'paid'] as const).map((s) => (
        <li key={s} className="flex items-center gap-1">
          <ScheduleStatusBadge status={s} />
          <span>{c[s]}</span>
        </li>
      ))}
    </ul>
  )
}

export const SCHEDULE_LOAD_FAILED = 'Could not load the contribution schedule.'
export const SCHEDULE_TRACKING_NOTE =
  'Tracking only: missed items never add a penalty, fee or deduction, and only verified ' +
  'contributions count toward savings and profit sharing. A payment covers items still within ' +
  'their grace period (earliest first) and then future items (Paid in Advance).'

/* ---------------------------------------------------------------------------------------------- */
/* Member portal: My contribution schedule                                                          */
/* ---------------------------------------------------------------------------------------------- */

export function MyContributionSchedulePanel({ getClient = loadClient }: { getClient?: GetClient }) {
  const schedule = useSchedule(null, getClient)
  const items = schedule.data ?? []
  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6" aria-labelledby="my-schedule">
      <div>
        <h2 id="my-schedule" className="text-lg font-semibold">
          My contribution schedule
        </h2>
        <p className="text-sm text-muted-foreground">{SCHEDULE_TRACKING_NOTE}</p>
      </div>
      {schedule.isPending ? (
        <p className="text-sm text-muted-foreground">Loading schedule…</p>
      ) : schedule.isError ? (
        <p className="text-sm text-destructive">{SCHEDULE_LOAD_FAILED}</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No schedule items yet.</p>
      ) : (
        <>
          <ScheduleCounts items={items} />
          <ScheduleTable items={items} caption="My contribution schedule" />
        </>
      )}
    </Card>
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Admin dashboard: overdue contribution items                                                      */
/* ---------------------------------------------------------------------------------------------- */

export const OVERDUE_LOAD_FAILED = 'Could not load overdue contribution counts.'

export function OverdueContributionsPanel({ getClient = loadClient }: { getClient?: GetClient }) {
  const counts = useOverdueCounts(getClient)
  const totals = overdueTotals(counts.data ?? [])
  return (
    <section aria-labelledby="overdue-contributions" className="flex flex-col gap-3">
      <div>
        <h2 id="overdue-contributions" className="text-lg font-semibold">
          Contribution schedules
        </h2>
        <p className="text-sm text-muted-foreground">
          Schedule items whose grace period ended unpaid. Tracking only — no balance effect.
        </p>
        {counts.isError ? <p className="text-sm text-destructive">{OVERDUE_LOAD_FAILED}</p> : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Overdue Contribution Items"
          value={counts.isError ? '—' : String(totals.items)}
          loading={counts.isPending}
        />
        <StatCard
          label="Members With Overdue Items"
          value={counts.isError ? '—' : String(totals.members)}
          loading={counts.isPending}
        />
        <StatCard
          label="Overdue Amount"
          value={counts.isError ? '—' : formatCentavos(totals.amount)}
          hint="Unpaid part of overdue items"
          loading={counts.isPending}
        />
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Admin member profile: Contribution plan                                                          */
/* ---------------------------------------------------------------------------------------------- */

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

function NewPlanModal({
  open,
  today,
  onOpenChange,
  onSave,
}: {
  open: boolean
  today: string
  onOpenChange: (open: boolean) => void
  onSave: (v: PlanValues) => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  const empty: PlanValues = {
    amount: '',
    due_days: '15, 31',
    effective_from: today,
    effective_to: '',
    reason: '',
  }
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<PlanValues>({ resolver: zodResolver(makePlanSchema(today)), defaultValues: empty })
  const change = (next: boolean) => {
    reset(empty)
    setError(null)
    onOpenChange(next)
  }
  return (
    <FormModal
      open={open}
      onOpenChange={change}
      title="Approve contribution plan"
      description="An individually approved amount/arrangement for this member. Plans cannot overlap and cannot be edited later — end a plan and approve a new one to change it."
      submitLabel="Approve plan"
      onSubmit={handleSubmit(async (v) => {
        setError(null)
        try {
          await onSave(v)
          change(false)
        } catch (err) {
          setError(err instanceof Error ? err.message : 'The plan could not be saved.')
        }
      })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="plan-amount" label="Amount per due date (PHP)" error={errors.amount?.message}>
          <Input
            id="plan-amount"
            inputMode="decimal"
            autoComplete="off"
            {...invalidProps('plan-amount', errors.amount)}
            {...register('amount')}
          />
        </Field>
        <Field id="plan-days" label="Due days of the month" error={errors.due_days?.message}>
          <Input
            id="plan-days"
            autoComplete="off"
            {...invalidProps('plan-days', errors.due_days)}
            {...register('due_days')}
          />
        </Field>
        <Field id="plan-from" label="Effective from" error={errors.effective_from?.message}>
          <Input
            id="plan-from"
            type="date"
            min={today}
            {...invalidProps('plan-from', errors.effective_from)}
            {...register('effective_from')}
          />
        </Field>
        <Field id="plan-to" label="Effective to (optional)" error={errors.effective_to?.message}>
          <Input
            id="plan-to"
            type="date"
            {...invalidProps('plan-to', errors.effective_to)}
            {...register('effective_to')}
          />
        </Field>
      </div>
      <Field id="plan-reason" label="Reason" error={errors.reason?.message}>
        <textarea
          id="plan-reason"
          className={TEXTAREA_CLASS}
          {...invalidProps('plan-reason', errors.reason)}
          {...register('reason')}
        />
        <p className="text-xs text-muted-foreground">Up to {REASON_MAX} characters.</p>
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </FormModal>
  )
}

function EndPlanModal({
  plan,
  today,
  onClose,
  onEnd,
}: {
  plan: ContributionPlan
  today: string
  onClose: () => void
  onEnd: (v: EndPlanValues) => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<EndPlanValues>({
    resolver: zodResolver(makeEndPlanSchema(today)),
    defaultValues: { effective_to: today, reason: '' },
  })
  return (
    <FormModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title="End contribution plan"
      description={`${formatCentavos(plan.amount)} on day(s) ${dueDaysText(plan.dueDays)} from ${formatTxnDate(plan.effectiveFrom)}. Unpaid future items return to the default schedule.`}
      submitLabel="End plan"
      onSubmit={handleSubmit(async (v) => {
        setError(null)
        try {
          await onEnd(v)
          onClose()
        } catch (err) {
          setError(err instanceof Error ? err.message : 'The plan could not be ended.')
        }
      })}
    >
      <Field id="end-to" label="Last day of the plan" error={errors.effective_to?.message}>
        <Input
          id="end-to"
          type="date"
          {...invalidProps('end-to', errors.effective_to)}
          {...register('effective_to')}
        />
      </Field>
      <Field id="end-reason" label="Reason" error={errors.reason?.message}>
        <textarea
          id="end-reason"
          className={TEXTAREA_CLASS}
          {...invalidProps('end-reason', errors.reason)}
          {...register('reason')}
        />
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </FormModal>
  )
}

export const PLANS_LOAD_FAILED = 'Could not load contribution plans.'
export const NO_PLAN = 'No individual plan — the organisation default schedule applies.'

/** Admin member profile section (route /admin/members/:id). */
export function MemberContributionPlanPanel({
  getClient = loadClient,
  today = todayInManila(),
}: {
  getClient?: GetClient
  today?: string
}) {
  const { id } = useParams<{ id: string }>()
  const memberId = id ?? ''
  const plans = usePlans(id, getClient)
  const schedule = useSchedule(memberId || null, getClient)
  const create = useCreatePlan(memberId, getClient)
  const end = useEndPlan(memberId, getClient)
  const [creating, setCreating] = useState(false)
  const [ending, setEnding] = useState<ContributionPlan | null>(null)
  if (!id) return null
  const items = schedule.data ?? []

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6" aria-labelledby="contribution-plan">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="contribution-plan" className="text-lg font-semibold">
            Contribution plan
          </h2>
          <p className="text-sm text-muted-foreground">{SCHEDULE_TRACKING_NOTE}</p>
        </div>
        <Button type="button" size="sm" onClick={() => setCreating(true)}>
          Approve plan
        </Button>
      </div>
      {plans.isError ? (
        <p className="text-sm text-destructive">{PLANS_LOAD_FAILED}</p>
      ) : (plans.data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">{plans.isPending ? 'Loading…' : NO_PLAN}</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm" aria-label="Approved plans">
          {(plans.data ?? []).map((p) => (
            <li
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3"
            >
              <div>
                <p className="font-medium">
                  {`${formatCentavos(p.amount)} on day(s) ${dueDaysText(p.dueDays)}`}
                </p>
                <p className="text-muted-foreground">
                  {`${formatTxnDate(p.effectiveFrom)} – ${p.effectiveTo ? formatTxnDate(p.effectiveTo) : 'open-ended'} · Reason: ${p.reason}`}
                  {p.endReason ? ` · Ended: ${p.endReason}` : ''}
                </p>
              </div>
              {p.effectiveTo === null ? (
                <Button type="button" size="sm" variant="outline" onClick={() => setEnding(p)}>
                  End plan
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Schedule</h3>
        {schedule.isError ? (
          <p className="text-sm text-destructive">{SCHEDULE_LOAD_FAILED}</p>
        ) : schedule.isPending ? (
          <p className="text-sm text-muted-foreground">Loading schedule…</p>
        ) : (
          <>
            <ScheduleCounts items={items} />
            <ScheduleTable items={items} caption="Member contribution schedule" />
          </>
        )}
      </div>
      <NewPlanModal
        key={creating ? 'open' : 'closed'}
        open={creating}
        today={today}
        onOpenChange={setCreating}
        onSave={async (v) => {
          await create.mutateAsync(toCreatePlanArgs(memberId, v))
        }}
      />
      {ending ? (
        <EndPlanModal
          plan={ending}
          today={today}
          onClose={() => setEnding(null)}
          onEnd={async (v) => {
            await end.mutateAsync({
              p_plan_id: ending.id,
              p_effective_to: v.effective_to,
              p_reason: v.reason,
            })
          }}
        />
      ) : null}
    </Card>
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Members list: overdue column helper                                                              */
/* ---------------------------------------------------------------------------------------------- */

export function OverdueCountCell({ count }: { count: number | undefined }) {
  if (count === undefined) return <span className="text-muted-foreground">—</span>
  if (count === 0) return <span>0</span>
  return <StatusBadge status="overdue" label={`${count} overdue`} />
}
