import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  fetchMember,
  fetchMembers,
  loadClient,
  memberQueryKey,
  membersQueryKey,
  updateMember,
  type GetClient,
  type MemberUpdate,
} from './members'

/** All members (admin-only by RLS). Search/filter/sort happen client-side in the table. */
export function useMembers(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: membersQueryKey,
    queryFn: async () => fetchMembers(await getClient()),
  })
}

export function useMember(id: string | undefined, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: memberQueryKey(id ?? ''),
    queryFn: async () => fetchMember(await getClient(), id ?? ''),
    enabled: Boolean(id),
  })
}

/** Updates one member, then invalidates every `['members', …]` query (list and profile). */
export function useUpdateMember(getClient: GetClient = loadClient) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: MemberUpdate }) =>
      updateMember(await getClient(), id, patch),
    onSuccess: async (member) => {
      queryClient.setQueryData(memberQueryKey(member.id), member)
      await queryClient.invalidateQueries({ queryKey: membersQueryKey })
    },
  })
}
