import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/app/auth/auth-context'
import { fetchMyContributions, fetchMyTotals } from '@/features/contributions/summaries'
import { fetchMyLoanTotals, myLoanTotalsQueryKey } from '@/features/loans/balances'
import { loadClient, type GetClient } from '@/features/members/members'
import {
  fetchMyMember,
  myContributionsQueryKey,
  myContributionTotalsQueryKey,
  myMemberQueryKey,
} from './portal'

function useUserId(): string {
  const { session } = useAuth()
  return session?.user.id ?? ''
}

/**
 * The signed-in member's own `members` row (via `profiles.member_id`), isolated by RLS.
 * Takes no id argument: nothing from the URL or local state can select another member.
 */
export function useMyMember(getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: myMemberQueryKey(userId),
    queryFn: async () => fetchMyMember(await getClient()),
    enabled: userId !== '',
  })
}

/** The caller's own verified-only totals (`member_contribution_totals`, RLS-isolated). */
export function useMyContributionTotals(getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: myContributionTotalsQueryKey(userId),
    queryFn: async () => fetchMyTotals(await getClient()),
    enabled: userId !== '',
  })
}

/** The caller's own contributions (`contribution_details`, RLS-isolated). */
export function useMyContributions(getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: myContributionsQueryKey(userId),
    queryFn: async () => fetchMyContributions(await getClient()),
    enabled: userId !== '',
  })
}

/** The caller's own open-loan totals (`loan_balances` + `loan_quote()`, RLS-isolated). */
export function useMyLoanTotals(getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: myLoanTotalsQueryKey(userId),
    queryFn: async () => fetchMyLoanTotals(await getClient()),
    enabled: userId !== '',
  })
}
