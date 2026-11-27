import { z } from 'zod'
import type { TypedSupabaseClient } from '@/lib/supabase'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

/** Mirrors the CHECK constraints of public.membership_applications (S09 migration). */
export const NAME_MIN = 2
export const NAME_MAX = 120
export const CONTACT_MIN = 7
export const CONTACT_MAX = 20
export const NOTES_MAX = 1000

const CONTACT_PATTERN = /^\+?[0-9]([0-9 -]*[0-9])?$/

export const applicationSchema = z.object({
  full_name: z
    .string()
    .trim()
    .min(NAME_MIN, 'Enter your full name.')
    .max(NAME_MAX, `Use at most ${NAME_MAX} characters.`),
  contact_number: z
    .string()
    .trim()
    .min(1, 'Enter your contact number.')
    .refine(
      (v) =>
        v.length >= CONTACT_MIN &&
        v.length <= CONTACT_MAX &&
        CONTACT_PATTERN.test(v) &&
        v.replace(/[^0-9]/g, '').length >= CONTACT_MIN,
      'Enter a valid contact number (digits, spaces, dashes, optional leading +), e.g. 0917 123 4567.',
    ),
  email: z
    .string()
    .trim()
    .min(1, 'Enter your email address.')
    .max(254, 'Email address is too long.')
    .pipe(z.email('Enter a valid email address.')),
  notes: z.string().trim().max(NOTES_MAX, `Use at most ${NOTES_MAX} characters.`),
})

export type ApplicationValues = z.infer<typeof applicationSchema>

export const DUPLICATE_PENDING =
  'An application with this email address is already pending review. We will contact you soon.'
export const RATE_LIMITED =
  'We are receiving many applications right now. Please try again in a few minutes.'
export const INVALID_DETAILS =
  'Some details were not accepted. Please check the form and try again.'
export const SUBMIT_FAILED = 'We could not submit your application. Please try again later.'

/** Maps a PostgREST error to a friendly message (codes raised by the S09 insert trigger). */
export function applicationErrorMessage(error: { code?: string | null }): string {
  switch (error.code) {
    case '23505':
      return DUPLICATE_PENDING
    case 'PT429':
      return RATE_LIMITED
    case '23514':
      return INVALID_DETAILS
    default:
      return SUBMIT_FAILED
  }
}

/**
 * Inserts the application. Applicants cannot read applications back (no SELECT for anon or
 * members), so the insert must not request the row: supabase-js `.insert()` without `.select()`
 * sends `Prefer: return=minimal`. Only the four applicant columns are sent; status, review
 * fields and timestamps are owned by the database.
 */
export async function submitApplication(
  client: TypedSupabaseClient,
  values: ApplicationValues,
): Promise<{ error: string | null }> {
  const { error } = await client.from('membership_applications').insert({
    full_name: values.full_name,
    contact_number: values.contact_number,
    email: values.email.toLowerCase(),
    notes: values.notes === '' ? null : values.notes,
  })
  return { error: error ? applicationErrorMessage(error) : null }
}
