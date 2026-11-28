import type { Contribution, PaymentMethod } from '@/features/contributions/contributions'
import type { MemberStatus } from '@/features/members/members'
import type { PaymentSubmission } from '@/features/payments/payments'
import type { ISODate } from '@/lib/dates'
import type { Centavos } from '@/lib/money'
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
    // S21: profiles has a second FK to members (D18 linked_member_id) — name the one we mean.
    .select(`member_id, member:members!profiles_member_id_fkey(${MY_MEMBER_COLUMNS})`)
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

/**
 * Spec §5 member dashboard figures that are still placeholders. Total Contributions and Total
 * Savings are real since S17 (`member_contribution_totals`, verified only); Active Loans,
 * Outstanding Principal and Outstanding Interest are real since S24 (`loan_balances` +
 * `loan_quote()`, verified repayments only).
 */
export type PortalSummary = {
  nextPaymentDue: NextPaymentDue | null
  recentTransactions: readonly RecentTransaction[]
}

export const CONTRIBUTIONS_NOTE = 'Verified only — pending payments are not counted'
export const LOANS_NOTE = 'Available after the loans module'
export const LOAN_TOTALS_NOTE =
  'Active, partially paid and overdue loans · interest due as of today · verified payments only'
export const MY_LOAN_TOTALS_LOAD_FAILED = 'Your loan balances could not be loaded.'
export const TRANSACTIONS_NOTE = 'Available after the contributions and loans modules'

export const MY_TOTALS_LOAD_FAILED = 'Your contribution totals could not be loaded.'

/** Cache keys scoped to the signed-in user (never sent to the database as a filter). */
export const myContributionTotalsQueryKey = (userId: string) =>
  ['portal', 'my-contribution-totals', userId] as const
export const myContributionsQueryKey = (userId: string) =>
  ['portal', 'my-contributions', userId] as const

/**
 * PLACEHOLDER: Next Payment Due arrives with S26 (reminder schedule) and Recent Transactions
 * with S33. Nothing here is read from the database.
 */
export const PLACEHOLDER_PORTAL_SUMMARY: PortalSummary = {
  nextPaymentDue: null,
  recentTransactions: [],
}

/* ---------------------------------------------------------------------------------------------- */
/* My contributions (S17)                                                                          */
/* ---------------------------------------------------------------------------------------------- */

/** Something the member paid that the treasurer has not verified yet (zero balance effect). */
export type PendingItem = {
  id: string
  code: string
  date: ISODate
  amount: Centavos
  paymentMethod: PaymentMethod
  referenceNo: string | null
  source: 'submission' | 'contribution'
}

/**
 * Splits the member's own rows: `history` = VERIFIED contributions/withdrawals only (the rows
 * that count); `pending` = pending payment submissions plus any pending contribution rows.
 * Rejected rows appear in neither. Pending amounts are never part of any total.
 */
export function splitOwnContributions(
  contributions: readonly Contribution[],
  submissions: readonly PaymentSubmission[],
): { history: Contribution[]; pending: PendingItem[] } {
  const history = contributions.filter((c) => c.status === 'verified')
  const pending: PendingItem[] = [
    ...submissions
      .filter((s) => s.status === 'pending')
      .map((s) => ({
        id: `submission:${s.id}`,
        code: s.code,
        date: s.paidOn,
        amount: s.amount,
        paymentMethod: s.paymentMethod,
        referenceNo: s.referenceNo,
        source: 'submission' as const,
      })),
    ...contributions
      .filter((c) => c.status === 'pending')
      .map((c) => ({
        id: `contribution:${c.id}`,
        code: c.code,
        date: c.txnDate,
        amount: c.amount,
        paymentMethod: c.paymentMethod,
        referenceNo: c.referenceNo,
        source: 'contribution' as const,
      })),
  ]
  pending.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  return { history, pending }
}
