import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { Input } from '@/components/ui/input'
import {
  loadClient,
  reminderSettingsSchema,
  toReminderSettingsValues,
  useReminderSettings,
  useUpdateReminderSettings,
  type GetClient,
  type ReminderSettings as ReminderSettingsRow,
  type ReminderSettingsValues,
} from '@/features/notifications/reminders'

export const REMINDER_SETTINGS_LOAD_FAILED = 'Could not load the reminder settings.'
export const REMINDER_SETTINGS_SAVED = 'Reminder settings saved.'
export const REMINDER_SETTINGS_HELP =
  'Daily in-app reminders (D29), sent at 00:15 Asia/Manila. Contribution reminders go to ACTIVE ' +
  'members only (D30). All dates use Asia/Manila; per-member time zones are not stored. ' +
  'Reminders are informational and never change balances.'

const SWITCHES: { name: keyof ReminderSettingsValues; label: string }[] = [
  { name: 'reminders_enabled', label: 'Send automatic reminders (master switch)' },
  { name: 'contribution_reminders_enabled', label: 'Contribution schedule reminders to members' },
  { name: 'loan_reminders_enabled', label: 'Loan reminders to members' },
  { name: 'admin_schedule_digest_enabled', label: 'Daily schedule digest to administrators' },
]

function ReminderSettingsForm({
  initial,
  getClient,
}: {
  initial: ReminderSettingsRow
  getClient: GetClient
}) {
  const save = useUpdateReminderSettings(getClient)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ReminderSettingsValues>({
    resolver: zodResolver(reminderSettingsSchema),
    defaultValues: toReminderSettingsValues(initial),
  })
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={handleSubmit(async (v) => {
        setMessage(null)
        try {
          await save.mutateAsync(v)
          setMessage({ ok: true, text: REMINDER_SETTINGS_SAVED })
        } catch (err) {
          setMessage({ ok: false, text: err instanceof Error ? err.message : 'Not saved.' })
        }
      })}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">Reminder switches</legend>
        {SWITCHES.map((s) => (
          <label key={s.name} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" {...register(s.name)} />
            {s.label}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            [
              'contribution_lead_days',
              'rm-contribution-lead',
              'Contribution reminder: days before due',
            ],
            ['loan_lead_days', 'rm-loan-lead', 'Loan reminder: days before the reminder date'],
          ] as const
        ).map(([name, id, label]) => (
          <div key={name} className="space-y-2">
            <label htmlFor={id} className="text-sm font-medium">
              {label}
            </label>
            <Input id={id} inputMode="numeric" autoComplete="off" {...register(name)} />
            {errors[name]?.message ? (
              <p className="text-sm text-destructive">{errors[name]?.message}</p>
            ) : null}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Time zone: {initial.reminder_timezone}. 0 days = no early reminder. Members are also
        reminded on the due date, during the grace period, on its last day and when an item becomes
        overdue.
      </p>
      {message ? (
        <p className={message.ok ? 'text-sm text-success' : 'text-sm text-destructive'}>
          {message.text}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Save reminders'}
        </Button>
      </div>
    </form>
  )
}

/** Admin settings section: reminder switches and lead days (S37b, D29). */
export function ReminderSettings({ getClient = loadClient }: { getClient?: GetClient }) {
  const current = useReminderSettings(getClient)
  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6" aria-labelledby="reminder-settings">
      <div>
        <h2 id="reminder-settings" className="text-lg font-semibold">
          Reminders
        </h2>
        <p className="text-sm text-muted-foreground">{REMINDER_SETTINGS_HELP}</p>
      </div>
      {current.isPending ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : current.isError ? (
        <p className="text-sm text-destructive">{REMINDER_SETTINGS_LOAD_FAILED}</p>
      ) : (
        <ReminderSettingsForm initial={current.data} getClient={getClient} />
      )}
    </Card>
  )
}
