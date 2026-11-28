import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/app/auth/auth-context'
import {
  activeMembersQueryKey,
  adminCreateLoanApplication,
  adminLoansQueryKey,
  fetchActiveMembers,
  fetchLoans,
  loadClient,
  myLoansQueryKey,
  runOverdueCheck,
  submitLoanApplication,
  toAdminCreateLoanArgs,
  toSubmitLoanArgs,
  type AdminLoanRequestValues,
  type GetClient,
  type LoanRequestValues,
} from './loans'
import type { ISODate } from '@/lib/dates'
import {
  allLoanBalancesQueryKey,
  fetchAllLoanBalances,
  fetchMyPaymentDues,
  myPaymentDuesQueryKey,
  pickNextPaymentDue,
} from './views'

function useUserId(): string {
  const { session } = useAuth()
  return session?.user.id ?? ''
}

/** The caller's own loans (RLS-isolated; no id is sent). */
export function useMyLoans(getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: myLoansQueryKey(userId),
    queryFn: async () => fetchLoans(await getClient()),
    enabled: userId !== '',
  })
}

/** Creates the caller's application + pending loan (zero balance effect). */
export function useSubmitLoanApplication(getClient: GetClient = loadClient) {
  const userId = useUserId()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (values: LoanRequestValues) => {
      if (userId === '') throw new Error('You are not signed in.')
      return submitLoanApplication(await getClient(), toSubmitLoanArgs(values))
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: myLoansQueryKey(userId) })
    },
  })
}

/** Every loan (admin-only by RLS); the status filter is applied client-side. */
export function useAdminLoans(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: adminLoansQueryKey,
    queryFn: async () => fetchLoans(await getClient()),
  })
}

export function useActiveMembers(getClient: GetClient = loadClient, enabled = true) {
  return useQuery({
    queryKey: activeMembersQueryKey,
    queryFn: async () => fetchActiveMembers(await getClient()),
    enabled,
  })
}

export function useAdminCreateLoanApplication(getClient: GetClient = loadClient) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (values: AdminLoanRequestValues) =>
      adminCreateLoanApplication(await getClient(), toAdminCreateLoanArgs(values)),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: adminLoansQueryKey })
    },
  })
}

/** S25 · admin "Run overdue check now" (D19); refreshes the loan list afterwards. */
export function useRunOverdueCheck(getClient: GetClient = loadClient) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => runOverdueCheck(await getClient()),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: adminLoansQueryKey })
    },
  })
}

/** S26 · every released loan's balances for the admin list (admin RLS). */
export function useAllLoanBalances(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: allLoanBalancesQueryKey,
    queryFn: async () => fetchAllLoanBalances(await getClient()),
  })
}

/**
 * S26 · the caller's own open loans' next payment due (RLS-isolated; quotes from the server).
 * `next` is the most urgent one (overdue first, then the earliest date).
 */
export function useMyPaymentDues(getClient: GetClient, today: ISODate) {
  const userId = useUserId()
  const query = useQuery({
    queryKey: myPaymentDuesQueryKey(userId, today),
    queryFn: async () => fetchMyPaymentDues(await getClient(), today),
    enabled: userId !== '',
  })
  return { ...query, next: query.data ? pickNextPaymentDue(query.data) : null }
}
