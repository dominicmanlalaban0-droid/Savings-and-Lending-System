import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { Input } from '@/components/ui/input'
import {
  loadClient,
  scheduleDefaultSchema,
  toScheduleDefaultValues,
  useScheduleDefault,
  useUpdateScheduleDefault,
  type GetClient,
  type ScheduleDefault,
  type ScheduleDefaultValues,
} from '@/features/contributions/schedules'

export const SCHEDULE_SETTINGS_LOAD_FAILED = 'Could not load the contribution schedule settings.'
export const SCHEDULE_SETTINGS_SAVED = 'Contribution schedule saved.'
export const SCHEDULE_SETTINGS_HELP =
  'Default for every member without an approved individual plan (D27). Day 31 — or any day past ' +
  'the end of a month — means the last day of that month (February → 28/29). Changes apply to ' +
  'unpaid items due today or later; past and already-paid items keep their history. Tracking ' +
  'only: no penalty, fee or effect on savings.'

function ScheduleDefaultForm({
  initial,
  getClient,
}: {
  initial: ScheduleDefault
  getClient: GetClient
}) {
  const save = useUpdateScheduleDefault(getClient)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ScheduleDefaultValues>({
    resolver: zodResolver(scheduleDefaultSchema),
    defaultValues: toScheduleDefaultValues(initial),
  })
  const field = (id: string, label: string, error: string | undefined, input: React.ReactNode) => (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {input}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={handleSubmit(async (v) => {
        setMessage(null)
        try {
          await save.mutateAsync(v)
          setMessage({ ok: true, text: SCHEDULE_SETTINGS_SAVED })
        } catch (err) {
          setMessage({ ok: false, text: err instanceof Error ? err.message : 'Not saved.' })
        }
      })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {field(
          'cs-amount',
          'Amount per due date (PHP)',
          errors.amount?.message,
          <Input id="cs-amount" inputMode="decimal" autoComplete="off" {...register('amount')} />,
        )}
        {field(
          'cs-days',
          'Due days of the month',
          errors.due_days?.message,
          <Input id="cs-days" autoComplete="off" {...register('due_days')} />,
        )}
        {field(
          'cs-grace',
          'Grace period (days)',
          errors.grace_days?.message,
          <Input id="cs-grace" inputMode="numeric" {...register('grace_days')} />,
        )}
        {field(
          'cs-start',
          'Default schedule starts (optional; blank = each member’s join date)',
          errors.start?.message,
          <Input id="cs-start" type="date" {...register('start')} />,
        )}
      </div>
      {message ? (
        <p className={message.ok ? 'text-sm text-success' : 'text-sm text-destructive'}>
          {message.text}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Save schedule'}
        </Button>
      </div>
    </form>
  )
}

/** Admin settings section: the organisation's default contribution schedule. */
export function ContributionScheduleSettings({
  getClient = loadClient,
}: {
  getClient?: GetClient
}) {
  const current = useScheduleDefault(getClient)
  return (
    <Card
      className="flex flex-col gap-4 p-4 sm:p-6"
      aria-labelledby="contribution-schedule-settings"
    >
      <div>
        <h2 id="contribution-schedule-settings" className="text-lg font-semibold">
          Contribution schedule
        </h2>
        <p className="text-sm text-muted-foreground">{SCHEDULE_SETTINGS_HELP}</p>
      </div>
      {current.isPending ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : current.isError ? (
        <p className="text-sm text-destructive">{SCHEDULE_SETTINGS_LOAD_FAILED}</p>
      ) : (
        <ScheduleDefaultForm initial={current.data} getClient={getClient} />
      )}
    </Card>
  )
}
