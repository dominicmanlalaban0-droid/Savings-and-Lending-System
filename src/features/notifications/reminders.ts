import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { useAuth } from '@/app/auth/auth-context'
import type { StatusTone } from '@/components/ui/status-badge'
import {
  SCHEDULE_STATUS_LABELS,
  asScheduleStatus,
  formatCentavos,
  toCentavos,
} from '@/features/contributions/schedules'
import type { Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { loadClient, type GetClient } from './notifications'

/**
 * S37b · Reminders / Upcoming Payments (D29 "Reminders", D30).
 *
 * Every row comes from the server's `my_reminders()` — the SAME source the daily reminder job
 * turns into bell notifications. Nothing here computes a status or an amount: the contribution
 * status is the official D27 schedule-item status, the loan figures are the server's D19 /
 * loan_quote values. Reminders are informational only and never change any balance.
 */

export { loadClient, type GetClient }

export const REMINDER_STATUSES = ['upcoming', 'due_today', 'grace_period', 'overdue'] as const
export type ReminderStatus = (typeof REMINDER_STATUSES)[number]

export const REMINDER_STATUS_TONES: Record<ReminderStatus, StatusTone> = {
  upcoming: 'info',
  due_today: 'neutral',
  grace_period: 'warning',
  overdue: 'danger',
}

export function reminderStatusLabel(status: ReminderStatus, kind: ReminderKind): string {
  switch (status) {
    case 'upcoming':
      return 'Upcoming'
    case 'due_today':
      return 'Due Today'
    case 'grace_period':
      return 'Grace Period'
    case 'overdue':
      return kind === 'contribution' ? 'Overdue / Unpaid' : 'Overdue'
  }
}

export type ReminderKind = 'contribution' | 'loan'

export type Reminder = {
  key: string
  kind: ReminderKind
  entityId: string
  entityRef: string
  dueDate: string
  graceUntil: string
  status: ReminderStatus
  /** Official status: the D27 schedule-item status (contribution) or the loan status. */
  officialStatus: string
  amountDue: Centavos
  scheduledAmount: Centavos | null
  amountPaid: Centavos | null
  principalOutstanding: Centavos | null
  accruedInterest: Centavos | null
  totalOutstanding: Centavos | null
  daysToDue: number
  daysLeftInGrace: number | null
  linkPath: string
}

export type ReminderRow = {
  kind: string
  entity_id: string
  entity_ref: string
  due_date: string
  grace_until: string
  reminder_status: string
  official_status: string
  amount_due_centavos: number | string
  scheduled_amount_centavos: number | string | null
  amount_paid_centavos: number | string | null
  principal_outstanding_centavos: number | string | null
  accrued_interest_centavos: number | string | null
  total_outstanding_centavos: number | string | null
  days_to_due: number
  days_left_in_grace: number | null
  link_path: string
}

const optional = (v: number | string | null): Centavos | null => (v === null ? null : toCentavos(v))

/** Validates one server row; throws on anything unexpected (never shows wrong money). */
export function toReminder(r: ReminderRow): Reminder {
  if (r.kind !== 'contribution' && r.kind !== 'loan') throw new Error(`Unknown kind ${r.kind}`)
  if (!(REMINDER_STATUSES as readonly string[]).includes(r.reminder_status)) {
    throw new Error(`Unknown reminder status ${r.reminder_status}`)
  }
  if (!r.link_path.startsWith('/portal')) throw new Error('Unexpected link')
  return {
    key: `${r.kind}:${r.entity_id}:${r.due_date}`,
    kind: r.kind,
    entityId: r.entity_id,
    entityRef: r.entity_ref,
    dueDate: r.due_date,
    graceUntil: r.grace_until,
    status: r.reminder_status as ReminderStatus,
    officialStatus: r.official_status,
    amountDue: toCentavos(r.amount_due_centavos),
    scheduledAmount: optional(r.scheduled_amount_centavos),
    amountPaid: optional(r.amount_paid_centavos),
    principalOutstanding: optional(r.principal_outstanding_centavos),
    accruedInterest: optional(r.accrued_interest_centavos),
    totalOutstanding: optional(r.total_outstanding_centavos),
    daysToDue: r.days_to_due,
    daysLeftInGrace: r.days_left_in_grace,
    linkPath: r.link_path,
  }
}

/** Nearest due date first (the server already orders; kept stable here). */
export function sortReminders(list: Reminder[]): Reminder[] {
  return [...list].sort((a, b) =>
    a.dueDate === b.dueDate ? a.kind.localeCompare(b.kind) : a.dueDate < b.dueDate ? -1 : 1,
  )
}

export async function fetchMyReminders(client: TypedSupabaseClient): Promise<Reminder[]> {
  const { data, error } = await client.rpc('my_reminders')
  if (error) throw new Error(error.message)
  return sortReminders(((data ?? []) as unknown as ReminderRow[]).map(toReminder))
}

/* ---------------------------------------------------------------------------------------------- */
/* Wording                                                                                         */
/* ---------------------------------------------------------------------------------------------- */

const dateFormat = new Intl.DateTimeFormat('en-PH', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
export const formatReminderDate = (iso: string) => dateFormat.format(new Date(`${iso}T00:00:00Z`))

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

/** "Due in 3 days" / "Due today" / "Due date passed 2 days ago". */
export function dueText(r: Reminder): string {
  if (r.daysToDue > 0) return `Due in ${days(r.daysToDue)}`
  if (r.daysToDue === 0) return 'Due today'
  return `Due date passed ${days(-r.daysToDue)} ago`
}

/** Grace information; null when not applicable. */
export function graceText(r: Reminder): string | null {
  if (r.status === 'grace_period' && r.daysLeftInGrace !== null) {
    return r.daysLeftInGrace === 0
      ? `Last day of the grace period (${formatReminderDate(r.graceUntil)})`
      : `${days(r.daysLeftInGrace + 1)} left in the grace period (until ${formatReminderDate(r.graceUntil)})`
  }
  if (r.status === 'upcoming' || r.status === 'due_today') {
    return `Grace period until ${formatReminderDate(r.graceUntil)}`
  }
  return null
}

export const CONTRIBUTION_EXPIRED_NOTICE =
  'The grace period has ended: this item can no longer be paid and stays on your record as ' +
  'Overdue. Your next contribution payment will be applied to your next eligible schedule item.'
export const CONTRIBUTION_GRACE_WARNING =
  'After the grace period this item becomes Overdue and can no longer be paid.'
export const LOAN_OVERDUE_NOTICE =
  'The amount due for this reminder date was not covered by the end of the grace period.'
export const REMINDERS_NOTE =
  'Reminders are for information only. Only verified payments change your balances.'
export const REMINDERS_EMPTY = 'No upcoming payments or reminders. You are all caught up.'
export const REMINDERS_LOAD_FAILED = 'Your reminders could not be loaded.'

/** Official contribution status label (never re-derived on the client). */
export const officialContributionLabel = (s: string) => SCHEDULE_STATUS_LABELS[asScheduleStatus(s)]

export const formatMoney = (c: Centavos) => formatCentavos(c)

/* ---------------------------------------------------------------------------------------------- */
/* Hook                                                                                            */
/* ---------------------------------------------------------------------------------------------- */

/** Re-read every 5 minutes and on focus so the section follows the date and payments. */
export const REMINDERS_POLL_MS = 5 * 60_000

export const myRemindersQueryKey = (userId: string) => ['portal', 'my-reminders', userId] as const

export function useMyReminders(getClient: GetClient = loadClient) {
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  return useQuery({
    queryKey: myRemindersQueryKey(userId),
    queryFn: async () => fetchMyReminders(await getClient()),
    enabled: userId !== '',
    refetchInterval: REMINDERS_POLL_MS,
    refetchOnWindowFocus: true,
  })
}

/* ---------------------------------------------------------------------------------------------- */
/* Admin settings                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

export const REMINDER_SETTINGS_COLUMNS =
  'reminders_enabled, contribution_reminders_enabled, loan_reminders_enabled, ' +
  'admin_schedule_digest_enabled, contribution_lead_days, loan_lead_days, reminder_timezone'

export type ReminderSettings = {
  reminders_enabled: boolean
  contribution_reminders_enabled: boolean
  loan_reminders_enabled: boolean
  admin_schedule_digest_enabled: boolean
  contribution_lead_days: number
  loan_lead_days: number
  reminder_timezone: string
}

const leadDays = z
  .string()
  .trim()
  .regex(/^\d{1,2}$/, 'Enter a whole number of days.')
  .refine((v) => Number.parseInt(v, 10) <= 14, 'Lead days must be between 0 and 14.')

export const reminderSettingsSchema = z.object({
  reminders_enabled: z.boolean(),
  contribution_reminders_enabled: z.boolean(),
  loan_reminders_enabled: z.boolean(),
  admin_schedule_digest_enabled: z.boolean(),
  contribution_lead_days: leadDays,
  loan_lead_days: leadDays,
})
export type ReminderSettingsValues = z.infer<typeof reminderSettingsSchema>

export const toReminderSettingsValues = (s: ReminderSettings): ReminderSettingsValues => ({
  reminders_enabled: s.reminders_enabled,
  contribution_reminders_enabled: s.contribution_reminders_enabled,
  loan_reminders_enabled: s.loan_reminders_enabled,
  admin_schedule_digest_enabled: s.admin_schedule_digest_enabled,
  contribution_lead_days: String(s.contribution_lead_days),
  loan_lead_days: String(s.loan_lead_days),
})

export const toReminderSettingsPayload = (v: ReminderSettingsValues) => ({
  reminders_enabled: v.reminders_enabled,
  contribution_reminders_enabled: v.contribution_reminders_enabled,
  loan_reminders_enabled: v.loan_reminders_enabled,
  admin_schedule_digest_enabled: v.admin_schedule_digest_enabled,
  contribution_lead_days: Number.parseInt(v.contribution_lead_days, 10),
  loan_lead_days: Number.parseInt(v.loan_lead_days, 10),
})

export const reminderSettingsQueryKey = ['reminder-settings'] as const

export async function fetchReminderSettings(
  client: TypedSupabaseClient,
): Promise<ReminderSettings> {
  const { data, error } = await client
    .from('system_settings')
    .select(REMINDER_SETTINGS_COLUMNS)
    .single()
  if (error) throw new Error(error.message)
  return data as unknown as ReminderSettings
}

export function useReminderSettings(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: reminderSettingsQueryKey,
    queryFn: async () => fetchReminderSettings(await getClient()),
  })
}

/** Admin-only save (column grants + RLS); audited by the system_settings trigger. */
export function useUpdateReminderSettings(getClient: GetClient = loadClient) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: ReminderSettingsValues) => {
      const client = await getClient()
      const { data, error } = await client
        .from('system_settings')
        .update(toReminderSettingsPayload(v))
        .eq('id', true)
        .select(REMINDER_SETTINGS_COLUMNS)
        .single()
      if (error) throw new Error(error.message)
      return data as unknown as ReminderSettings
    },
    onSuccess: (saved) => {
      qc.setQueryData(reminderSettingsQueryKey, saved)
    },
  })
}
