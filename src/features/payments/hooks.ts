import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/app/auth/auth-context'
import { contributionsQueryKey } from '@/features/contributions/contributions'
import { adminDashboardQueryKey } from '@/features/dashboard/useAdminDashboard'
import {
  fetchFundLocations,
  fetchMySubmissions,
  fundLocationsQueryKey,
  loadClient,
  mySubmissionsQueryKey,
  submitPayment,
  toSubmitArgs,
  uploadReceipt,
  type GetClient,
  type SubmitPaymentValues,
} from './payments'
import {
  fetchVerificationQueue,
  rejectSubmission,
  verificationQueueQueryKey,
  verifySubmission,
  type RejectArgs,
  type VerifyArgs,
} from './verification'

function useUserId(): string {
  const { session } = useAuth()
  return session?.user.id ?? ''
}

/** The caller's own submissions (RLS-isolated; no id is sent). */
export function useMySubmissions(getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: mySubmissionsQueryKey(userId),
    queryFn: async () => fetchMySubmissions(await getClient()),
    enabled: userId !== '',
  })
}

export function useFundLocations(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: fundLocationsQueryKey,
    queryFn: async () => fetchFundLocations(await getClient()),
  })
}

export type SubmitPaymentInput = { values: SubmitPaymentValues; receipt: File | null }

/**
 * Uploads the optional receipt into `payment-receipts/<uid>/…` first, then calls the RPC with
 * its path. The submission is always stored as pending (zero balance effect).
 */
export function useSubmitPayment(getClient: GetClient = loadClient) {
  const userId = useUserId()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ values, receipt }: SubmitPaymentInput) => {
      if (userId === '') throw new Error('You are not signed in.')
      const client = await getClient()
      const receiptPath = receipt ? await uploadReceipt(client, userId, receipt) : null
      return submitPayment(client, toSubmitArgs(values, receiptPath))
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: mySubmissionsQueryKey(userId) })
    },
  })
}

/* ---------------------------------------------------------------------------------------------- */
/* Admin verification queue (S16)                                                                  */
/* ---------------------------------------------------------------------------------------------- */

/** Every submission (admin-only by RLS); the status filter is applied client-side. */
export function useVerificationQueue(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: verificationQueueQueryKey,
    queryFn: async () => fetchVerificationQueue(await getClient()),
  })
}

/** After a decision: refresh the queue, contribution lists and the dashboard's pending count. */
function useInvalidateAfterReview() {
  const queryClient = useQueryClient()
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: verificationQueueQueryKey }),
      queryClient.invalidateQueries({ queryKey: contributionsQueryKey }),
      queryClient.invalidateQueries({ queryKey: adminDashboardQueryKey }),
    ])
  }
}

export function useVerifySubmission(getClient: GetClient = loadClient) {
  const invalidate = useInvalidateAfterReview()
  return useMutation({
    mutationFn: async (args: VerifyArgs) => verifySubmission(await getClient(), args),
    onSettled: invalidate,
  })
}

export function useRejectSubmission(getClient: GetClient = loadClient) {
  const invalidate = useInvalidateAfterReview()
  return useMutation({
    mutationFn: async (args: RejectArgs) => rejectSubmission(await getClient(), args),
    onSettled: invalidate,
  })
}
