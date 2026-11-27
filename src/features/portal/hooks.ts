import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/app/auth/auth-context'
import { loadClient, type GetClient } from '@/features/members/members'
import { fetchMyMember, myMemberQueryKey } from './portal'

/**
 * The signed-in member's own `members` row (via `profiles.member_id`), isolated by RLS.
 * Takes no id argument: nothing from the URL or local state can select another member.
 */
export function useMyMember(getClient: GetClient = loadClient) {
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  return useQuery({
    queryKey: myMemberQueryKey(userId),
    queryFn: async () => fetchMyMember(await getClient()),
    enabled: userId !== '',
  })
}
