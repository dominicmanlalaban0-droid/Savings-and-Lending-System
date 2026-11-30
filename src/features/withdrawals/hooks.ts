import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/app/auth/auth-context'
import {
  accountsQueryKey,
  fetchAccounts,
  fetchMyRequests,
  fetchQueue,
  loadClient,
  myRequestsQueryKey,
  queueQueryKey,
  runAction,
  type GetClient,
  type WithdrawalAction,
} from './withdrawals'

/** The signed-in member's own withdrawal requests (RLS-isolated; no id argument). */
export function useMyWithdrawalRequests(getClient: GetClient = loadClient) {
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  return useQuery({
    queryKey: myRequestsQueryKey(userId),
    queryFn: async () => fetchMyRequests(await getClient()),
    enabled: userId !== '',
  })
}

/** Admin queue (withdrawal_request_queue RPC; admin-only in the database). */
export function useWithdrawalQueue(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: queueQueryKey,
    queryFn: async () => fetchQueue(await getClient()),
  })
}

export function useFundAccounts(enabled: boolean, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: accountsQueryKey,
    queryFn: async () => fetchAccounts(await getClient()),
    enabled,
  })
}

/**
 * Runs one request action, then refreshes request lists, savings totals (a release changes
 * them), contributions and notifications.
 */
export function useWithdrawalAction(getClient: GetClient = loadClient) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (action: WithdrawalAction) => runAction(await getClient(), action),
    onSuccess: async () => {
      await Promise.all(
        ['withdrawal-requests', 'contributions', 'portal', 'notifications'].map((k) =>
          queryClient.invalidateQueries({ queryKey: [k] }),
        ),
      )
    },
  })
}
