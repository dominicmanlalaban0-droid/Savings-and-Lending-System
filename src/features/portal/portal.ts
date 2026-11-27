import type { MemberStatus } from '@/features/members/members'
import type { ISODate } from '@/lib/dates'
import { centavos, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'

/**
 * The signed-in member's own record, as shown in the portal (spec §5, M2).
 * Deliberately no address and no admin-only `notes`.
 */
export type MyMember = {
  id: string
  member_code: string
  full_name: string
  contact_number: string | null
  email: string | null
  date_joined: ISODate
  status: MemberStatus
}

export const MY_MEMBER_COLUMNS =
  'id, member_code, full_name, contact_number, email, date_joined, status'

/**
 * Cache key scoped to the signed-in user, so a later sign-in on the same tab can never be
 * served the previous user's cached record. The user id is only a cache key — it is never
 * sent to the database as a filter.
 */
export const myMemberQueryKey = (userId: string) => ['portal', 'my-member', userId] as const

/**
 * Reads the caller's member through `profiles.member_id → members`.
 *
 * There is intentionally no `.eq(...)` filter: RLS (`profiles_select_own`,
 * `members_select_own`) restricts the rows to the caller's own. `maybeSingle()` fails closed —
 * if RLS ever returned more than one profile the request errors instead of picking one.
 * Returns `null` when the account is not linked to a member.
 */
export async function fetchMyMember(client: TypedSupabaseClient): Promise<MyMember | null> {
  const { data, error } = await client
    .from('profiles')
    .select(`member_id, member:members(${MY_MEMBER_COLUMNS})`)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data?.member_id || !data.member) return null
  return data.member as MyMember
}

export const MY_MEMBER_LOAD_FAILED = 'Your member details could not be loaded.'
export const MY_MEMBER_NOT_LINKED =
  'Your account is not linked to a member record yet. Please contact the administrator.'

/* ---------------------------------------------------------------------------------------------- */

export type RecentTransaction = {
  id: string
  date: ISODate
  description: string
  amount: Centavos
}

export type NextPaymentDue = { date: ISODate; amount: Centavos }

/** Spec §5 member dashboard figures. */
export type PortalSummary = {
  totalContributions: Centavos
  totalSavings: Centavos
  activeLoans: number
  outstandingPrincipal: Centavos
  outstandingInterest: Centavos
  nextPaymentDue: NextPaymentDue | null
  recentTransactions: readonly RecentTransaction[]
}

export const CONTRIBUTIONS_NOTE = 'Available after the contributions module'
export const LOANS_NOTE = 'Available after the loans module'
export const TRANSACTIONS_NOTE = 'Available after the contributions and loans modules'

/**
 * PLACEHOLDER: real verified-only figures arrive with S17 (contributions), S26 (loans) and
 * S33 (transactions). Nothing here is read from the database.
 */
export const PLACEHOLDER_PORTAL_SUMMARY: PortalSummary = {
  totalContributions: centavos(0),
  totalSavings: centavos(0),
  activeLoans: 0,
  outstandingPrincipal: centavos(0),
  outstandingInterest: centavos(0),
  nextPaymentDue: null,
  recentTransactions: [],
}
