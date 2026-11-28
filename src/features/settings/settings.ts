import { z } from 'zod'
import type { TablesUpdate } from '@/lib/database.types'
import { DAY_COUNT_CONVENTIONS, type DayCountConvention } from '@/lib/loans'
import type { TypedSupabaseClient } from '@/lib/supabase'

/**
 * Organisation settings (spec §8 table 13, decisions D1–D4, D14–D17). One row in
 * `public.system_settings`.
 *
 * Rates and percentages are kept as exact decimal STRINGS end to end: they are read with a
 * `::text` cast and written as JSON strings that PostgreSQL casts to `numeric`. No float maths.
 */

export const ALLOCATION_BUCKETS = ['penalty', 'interest', 'principal'] as const
export type AllocationBucket = (typeof ALLOCATION_BUCKETS)[number]

/** D2 revised: simple interest accrued daily on the outstanding principal is the only method. */
export const INTEREST_METHODS = ['daily_outstanding'] as const
export type InterestMethod = (typeof INTEREST_METHODS)[number]

export { DAY_COUNT_CONVENTIONS, type DayCountConvention }

/** Labels for the day-count conventions (D14). */
export const DAY_COUNT_LABELS: Record<DayCountConvention, string> = {
  actual_days_in_month: 'Monthly rate ÷ days in that month (default)',
  actual_365: 'Monthly rate × 12 ÷ 365',
  thirty_day: 'Monthly rate ÷ 30',
}

export type SystemSettings = {
  org_name: string
  currency: string
  locale: string
  member_code_prefix: string
  member_code_digits: number
  /** DEPRECATED (S19): read-only mirror of member_interest_rate_monthly. */
  default_interest_rate_monthly: string
  /** Read-only; always 'daily_outstanding' (D2 revised). */
  default_interest_method: InterestMethod
  /** Member loan rate, percent per month (D2), exact decimal string, e.g. "5.0000". */
  member_interest_rate_monthly: string
  /** Non-member loan rate, percent per month (D2, D16), exact decimal string. */
  nonmember_interest_rate_monthly: string
  /** Daily-rate convention (D14). */
  day_count_convention: DayCountConvention
  /** Always false (D17); read-only. */
  interest_compounding: boolean
  allocation_order: AllocationBucket[]
  grace_period_days: number
  penalty_enabled: boolean
  /** Percent per month, exact decimal string. */
  penalty_rate_monthly: string
  /** Percent of profit kept as reserve, exact decimal string, e.g. "10.00". */
  reserve_percent: string
  /** D18 (default false): a different admin must review/release loans of an admin. */
  require_second_admin_for_admin_loans: boolean
  /** D19 maturity rule (default true): a balance after the final reminder + grace is Overdue. */
  overdue_on_maturity_balance: boolean
  updated_at: string
  updated_by: string | null
}

/** Numeric columns are cast to text so they arrive as exact strings, never JS floats. */
export const SETTINGS_COLUMNS =
  'org_name, currency, locale, member_code_prefix, member_code_digits, ' +
  'default_interest_rate_monthly::text, default_interest_method, ' +
  'member_interest_rate_monthly::text, nonmember_interest_rate_monthly::text, ' +
  'day_count_convention, interest_compounding, allocation_order, ' +
  'grace_period_days, penalty_enabled, penalty_rate_monthly::text, reserve_percent::text, ' +
  'require_second_admin_for_admin_loans, overdue_on_maturity_balance, updated_at, updated_by'

// ---------------------------------------------------------------------------
// Form schema — mirrors the DB checks in *_system_settings.sql
// ---------------------------------------------------------------------------

/** numeric(7,4), 0 <= x < 100. */
const RATE_RE = /^\d{1,2}(\.\d{1,4})?$/
/** numeric(5,2), 0 <= x <= 100. */
const PERCENT_RE = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/
const ZERO_RE = /^0+(\.0+)?$/
const INT_RE = /^\d{1,4}$/

const intString = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .regex(INT_RE, `${label} must be a whole number.`)
    .refine((v) => {
      const n = Number.parseInt(v, 10)
      return n >= min && n <= max
    }, `${label} must be between ${min} and ${max}.`)

export const settingsFormSchema = z
  .object({
    org_name: z
      .string()
      .trim()
      .min(1, 'Enter the organisation name.')
      .max(120, 'Use at most 120 characters.'),
    locale: z
      .string()
      .trim()
      .regex(/^[a-z]{2}-[A-Z]{2}$/, 'Use a locale like en-PH.'),
    member_code_prefix: z
      .string()
      .trim()
      .regex(/^[A-Z]{1,6}-?$/, 'Use 1–6 capital letters, optionally followed by "-".'),
    member_code_digits: intString('Digits', 4, 10),
    member_interest_rate_monthly: z
      .string()
      .trim()
      .regex(RATE_RE, 'Enter a rate from 0 to below 100, up to 4 decimal places.'),
    nonmember_interest_rate_monthly: z
      .string()
      .trim()
      .regex(RATE_RE, 'Enter a rate from 0 to below 100, up to 4 decimal places.'),
    day_count_convention: z.enum(DAY_COUNT_CONVENTIONS, 'Choose a day-count convention.'),
    allocation_order: z
      .array(z.enum(ALLOCATION_BUCKETS))
      .length(3)
      .refine(
        (order) => new Set(order).size === 3,
        'Each of penalty, interest and principal must appear exactly once.',
      ),
    grace_period_days: intString('Grace period', 0, 365),
    penalty_enabled: z.boolean(),
    penalty_rate_monthly: z
      .string()
      .trim()
      .regex(RATE_RE, 'Enter a rate from 0 to below 100, up to 4 decimal places.'),
    reserve_percent: z
      .string()
      .trim()
      .regex(PERCENT_RE, 'Enter a percentage from 0 to 100, up to 2 decimal places.'),
    require_second_admin_for_admin_loans: z.boolean(),
    overdue_on_maturity_balance: z.boolean(),
  })
  .refine((v) => v.penalty_enabled || ZERO_RE.test(v.penalty_rate_monthly), {
    path: ['penalty_rate_monthly'],
    message: 'Set the penalty rate to 0 or enable penalties.',
  })

export type SettingsFormInput = z.input<typeof settingsFormSchema>
export type SettingsFormValues = z.output<typeof settingsFormSchema>

export function toFormValues(s: SystemSettings): SettingsFormInput {
  return {
    org_name: s.org_name,
    locale: s.locale,
    member_code_prefix: s.member_code_prefix,
    member_code_digits: String(s.member_code_digits),
    member_interest_rate_monthly: s.member_interest_rate_monthly,
    nonmember_interest_rate_monthly: s.nonmember_interest_rate_monthly,
    day_count_convention: s.day_count_convention,
    allocation_order: [...s.allocation_order],
    grace_period_days: String(s.grace_period_days),
    penalty_enabled: s.penalty_enabled,
    penalty_rate_monthly: s.penalty_rate_monthly,
    reserve_percent: s.reserve_percent,
    require_second_admin_for_admin_loans: s.require_second_admin_for_admin_loans,
    overdue_on_maturity_balance: s.overdue_on_maturity_balance,
  }
}

/**
 * Columns sent on save. Decimal fields stay strings (PostgREST/PostgreSQL cast them to numeric
 * exactly); currency, id, updated_*, the interest method, compounding and the deprecated
 * default_interest_rate_monthly are DB-owned and never sent.
 */
export type SettingsUpdatePayload = Omit<
  SettingsFormValues,
  'member_code_digits' | 'grace_period_days'
> & { member_code_digits: number; grace_period_days: number }

export function toUpdatePayload(v: SettingsFormValues): SettingsUpdatePayload {
  return {
    ...v,
    member_code_digits: Number.parseInt(v.member_code_digits, 10),
    grace_period_days: Number.parseInt(v.grace_period_days, 10),
  }
}

// ---------------------------------------------------------------------------
// Data access
// ---------------------------------------------------------------------------

export async function fetchSettings(client: TypedSupabaseClient): Promise<SystemSettings> {
  const { data, error } = await client.from('system_settings').select(SETTINGS_COLUMNS).single()
  if (error) throw new Error(error.message)
  return data as unknown as SystemSettings
}

export async function updateSettings(
  client: TypedSupabaseClient,
  values: SettingsFormValues,
): Promise<SystemSettings> {
  // Generated types model numeric as `number`; we deliberately send exact decimal strings.
  const payload = toUpdatePayload(values) as unknown as TablesUpdate<'system_settings'>
  const { data, error } = await client
    .from('system_settings')
    .update(payload)
    .eq('id', true)
    .select(SETTINGS_COLUMNS)
    .single()
  if (error) throw new Error(error.message)
  return data as unknown as SystemSettings
}

/** D19 (S25): what the maturity setting does. */
export const OVERDUE_MATURITY_EXPLANATION =
  'A loan is Overdue when the interest due by a reminder date is not paid within the grace ' +
  'period. With this on, a loan with any remaining balance after its final reminder date plus ' +
  'the grace period is also Overdue. No penalty is ever charged; interest keeps accruing daily.'

// ---------------------------------------------------------------------------
// D18 · admin ↔ personal member record link (profiles.linked_member_id)
// ---------------------------------------------------------------------------

export const D18_EXPLANATION =
  'The administrator may approve and release loans of their own member record; such loans are ' +
  'flagged "Self-Approved Loan" and permanently audited. Turn this on (when there is more than ' +
  'one administrator) to require a DIFFERENT administrator for loans of an administrator.'

export type AdminProfile = { id: string; linked_member_id: string | null }
export type LinkableMember = { id: string; member_code: string; full_name: string }

/** Admin profiles (admins read every profile through RLS). */
export async function fetchAdminProfiles(client: TypedSupabaseClient): Promise<AdminProfile[]> {
  const { data, error } = await client
    .from('profiles')
    .select('id, linked_member_id')
    .eq('role', 'admin')
    .order('created_at')
  if (error) throw new Error(error.message)
  return data ?? []
}

export async function fetchLinkableMembers(client: TypedSupabaseClient): Promise<LinkableMember[]> {
  const { data, error } = await client
    .from('members')
    .select('id, member_code, full_name')
    .order('full_name')
  if (error) throw new Error(error.message)
  return data ?? []
}

/** Sets or clears (memberId = null) the link; the database checks admin-only and D18 rules. */
export async function setAdminMemberLink(
  client: TypedSupabaseClient,
  adminProfileId: string,
  memberId: string | null,
): Promise<void> {
  const { error } = await client.rpc('set_admin_member_link', {
    p_admin_profile_id: adminProfileId,
    // Generated types do not model the nullable argument; null clears the link.
    p_member_id: memberId as string,
  })
  if (error) throw new Error(error.message)
}
