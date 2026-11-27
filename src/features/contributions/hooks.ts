import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  contributionFormOptionsQueryKey,
  contributionsQueryKey,
  fetchContributions,
  fetchFormOptions,
  loadClient,
  recordContribution,
  type GetClient,
  type RecordContributionArgs,
} from './contributions'

/** All contributions (admin-only by RLS). Search/filter/sort happen client-side in the table. */
export function useContributions(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: contributionsQueryKey,
    queryFn: async () => fetchContributions(await getClient()),
  })
}

/** Active members and fund locations for the "Record contribution" form. */
export function useContributionFormOptions(enabled: boolean, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: contributionFormOptionsQueryKey,
    queryFn: async () => fetchFormOptions(await getClient()),
    enabled,
  })
}

/** Records a contribution, then refreshes contribution lists (and anything keyed under it). */
export function useRecordContribution(getClient: GetClient = loadClient) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (args: RecordContributionArgs) => recordContribution(await getClient(), args),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: contributionsQueryKey })
    },
  })
}
