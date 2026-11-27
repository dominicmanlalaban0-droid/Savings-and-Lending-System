import { z } from 'zod'
import type { TablesUpdate } from '@/lib/database.types'
import type { TypedSupabaseClient } from '@/lib/supabase'

/**
 * Organisation settings (spec §8 table 13, decisions D1–D4). One row in `public.system_settings`.
 *
 * Rates and percentages are kept as exact decimal STRINGS end to end: they are read with a
 * `::text` cast and written as JSON strings that PostgreSQL casts to `numeric`. No float maths.
 */

export const ALLOCATION_BUCKETS = ['penalty', 'interest', 'principal'] as const
export type AllocationBucket = (typeof ALLOCATION_BUCKETS)[number]

export const INTEREST_METHODS = ['flat', 'diminishing'] as const
export type InterestMethod = (typeof INTEREST_METHODS)[number]

export type SystemSettings = {
  org_name: string
  currency: string
  locale: string
  member_code_prefix: string
  member_code_digits: number
  /** Percent per month (D2), exact decimal string, e.g. "2.5000". */
  default_interest_rate_monthly: string
  default_interest_method: InterestMethod
  allocation_order: AllocationBucket[]
  grace_period_days: number
  penalty_enabled: boolean
  /** Percent per month, exact decimal string. */
  penalty_rate_monthly: string
  /** Percent of profit kept as reserve, exact decimal string, e.g. "10.00". */
  reserve_percent: string
  updated_at: string
  updated_by: string | null
}

/** Numeric columns are cast to text so they arrive as exact strings, never JS floats. */
export const SETTINGS_COLUMNS =
  'org_name, currency, locale, member_code_prefix, member_code_digits, ' +
  'default_interest_rate_monthly::text, default_interest_method, allocation_order, ' +
  'grace_period_days, penalty_enabled, penalty_rate_monthly::text, reserve_percent::text, ' +
  'updated_at, updated_by'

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
    default_interest_rate_monthly: z
      .string()
      .trim()
      .regex(RATE_RE, 'Enter a rate from 0 to below 100, up to 4 decimal places.'),
    default_interest_method: z.enum(INTEREST_METHODS, 'Choose an interest method.'),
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
    default_interest_rate_monthly: s.default_interest_rate_monthly,
    default_interest_method: s.default_interest_method,
    allocation_order: [...s.allocation_order],
    grace_period_days: String(s.grace_period_days),
    penalty_enabled: s.penalty_enabled,
    penalty_rate_monthly: s.penalty_rate_monthly,
    reserve_percent: s.reserve_percent,
  }
}

/**
 * Columns sent on save. Decimal fields stay strings (PostgREST/PostgreSQL cast them to numeric
 * exactly); currency, id and updated_* are DB-owned and never sent.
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
