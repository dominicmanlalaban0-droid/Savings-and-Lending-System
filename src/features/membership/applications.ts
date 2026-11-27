import { z } from 'zod'
import type { Database } from '@/lib/database.types'
import type { TypedSupabaseClient } from '@/lib/supabase'

export type ApplicationStatus = Database['public']['Enums']['application_status']
export type StatusFilter = ApplicationStatus | 'all'

export const STATUS_FILTERS: readonly StatusFilter[] = ['pending', 'approved', 'rejected', 'all']

export type MembershipApplication = {
  id: string
  full_name: string
  contact_number: string
  email: string
  notes: string | null
  status: ApplicationStatus
  submitted_at: string
  reviewed_at: string | null
  review_remarks: string | null
  member: { member_code: string } | null
}

export const APPLICATION_COLUMNS =
  'id, full_name, contact_number, email, notes, status, submitted_at, reviewed_at, review_remarks, member:members(member_code)'

export const applicationsQueryKey = (status: StatusFilter) =>
  ['membership-applications', status] as const

/** Admin-only (RLS). Oldest first, so the queue is worked in submission order. */
export async function fetchApplications(
  client: TypedSupabaseClient,
  status: StatusFilter,
): Promise<MembershipApplication[]> {
  let query = client
    .from('membership_applications')
    .select(APPLICATION_COLUMNS)
    .order('submitted_at', { ascending: true })
  if (status !== 'all') query = query.eq('status', status)
  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data ?? []) as unknown as MembershipApplication[]
}

export const REMARKS_MAX = 1000

export const rejectSchema = z.object({
  remarks: z
    .string()
    .trim()
    .min(1, 'Enter the reason for rejecting this application.')
    .max(REMARKS_MAX, `Use at most ${REMARKS_MAX} characters.`),
})
export type RejectValues = z.infer<typeof rejectSchema>

export async function rejectApplication(
  client: TypedSupabaseClient,
  applicationId: string,
  remarks: string,
): Promise<void> {
  const { error } = await client.rpc('reject_application', {
    p_application_id: applicationId,
    p_remarks: remarks,
  })
  if (error) throw new Error(error.message)
}

/** Credentials returned exactly once by the approve-application Edge Function. */
export type IssuedCredentials = {
  member_code: string
  email: string
  temporary_password: string
}

export const APPROVE_FAILED = 'Could not approve the application. Please try again.'

/** Reads `{ error }` from a FunctionsHttpError's response, if there is one. */
async function functionErrorMessage(error: unknown): Promise<string> {
  const context = (error as { context?: unknown } | null)?.context
  if (context instanceof Response) {
    try {
      const body = (await context.clone().json()) as { error?: unknown }
      if (typeof body.error === 'string' && body.error) return body.error
    } catch {
      // not JSON — fall through
    }
  }
  return APPROVE_FAILED
}

/**
 * Approves via the Edge Function (service-role work happens server-side only). The result
 * holds the temporary password: callers must not cache or persist it.
 */
export async function approveApplication(
  client: TypedSupabaseClient,
  applicationId: string,
  remarks: string,
): Promise<IssuedCredentials> {
  const trimmed = remarks.trim()
  const { data, error } = await client.functions.invoke('approve-application', {
    body: { application_id: applicationId, ...(trimmed ? { remarks: trimmed } : {}) },
  })
  if (error) throw new Error(await functionErrorMessage(error))
  const creds = data as Partial<IssuedCredentials> | null
  if (
    typeof creds?.member_code !== 'string' ||
    typeof creds.email !== 'string' ||
    typeof creds.temporary_password !== 'string'
  ) {
    throw new Error(APPROVE_FAILED)
  }
  return {
    member_code: creds.member_code,
    email: creds.email,
    temporary_password: creds.temporary_password,
  }
}
