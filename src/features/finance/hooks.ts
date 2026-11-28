import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  accountBalancesQueryKey,
  approveTransaction,
  fetchAccountBalances,
  fetchGeneralTransactions,
  financeQueryKey,
  generalTransactionsQueryKey,
  loadClient,
  recordGeneralTransaction,
  rejectTransaction,
  reverseTransaction,
  type GetClient,
  type RecordGeneralArgs,
} from './general'
import {
  approveFundTransfer,
  fetchFundTransfers,
  fundTransfersQueryKey,
  recordFundTransfer,
  rejectFundTransfer,
  reverseFundTransfer,
  type RecordTransferArgs,
} from './transfers'
import {
  balanceAsOfQueryKey,
  fetchBalanceAsOf,
  fetchLatestReconciliations,
  fetchReconciliationHistory,
  latestReconciliationsQueryKey,
  reconciliationHistoryQueryKey,
  recordReconciliation,
  type RecordReconciliationArgs,
} from './reconciliation'

/** Receipts, disbursements, deposits, withdrawals and their reversals (admin-only by RLS). */
export function useGeneralTransactions(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: generalTransactionsQueryKey,
    queryFn: async () => fetchGeneralTransactions(await getClient()),
  })
}

/** Per fund location: Σ approved in − Σ approved out (`account_balances`). */
export function useAccountBalances(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: accountBalancesQueryKey,
    queryFn: async () => fetchAccountBalances(await getClient()),
  })
}

/** Every write changes both the list and the balances: refresh everything under `finance`. */
function useFinanceMutation<A>(
  getClient: GetClient,
  fn: (client: Awaited<ReturnType<GetClient>>, args: A) => Promise<void>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (args: A) => fn(await getClient(), args),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: financeQueryKey })
    },
  })
}

export function useRecordGeneralTransaction(getClient: GetClient = loadClient) {
  return useFinanceMutation<RecordGeneralArgs>(getClient, recordGeneralTransaction)
}

export function useApproveTransaction(getClient: GetClient = loadClient) {
  return useFinanceMutation<string>(getClient, approveTransaction)
}

export function useRejectTransaction(getClient: GetClient = loadClient) {
  return useFinanceMutation<{ id: string; reason: string }>(getClient, (client, a) =>
    rejectTransaction(client, a.id, a.reason),
  )
}

export function useReverseTransaction(getClient: GetClient = loadClient) {
  return useFinanceMutation<{ id: string; reason: string }>(getClient, (client, a) =>
    reverseTransaction(client, a.id, a.reason),
  )
}

/* S28 · fund transfers ------------------------------------------------------------------------ */

/** Fund transfers and reversal transfers (`fund_transfer_details`, admin-only by RLS). */
export function useFundTransfers(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: fundTransfersQueryKey,
    queryFn: async () => fetchFundTransfers(await getClient()),
  })
}

export function useRecordFundTransfer(getClient: GetClient = loadClient) {
  return useFinanceMutation<RecordTransferArgs>(getClient, recordFundTransfer)
}

export function useApproveFundTransfer(getClient: GetClient = loadClient) {
  return useFinanceMutation<string>(getClient, approveFundTransfer)
}

export function useRejectFundTransfer(getClient: GetClient = loadClient) {
  return useFinanceMutation<{ id: string; reason: string }>(getClient, (client, a) =>
    rejectFundTransfer(client, a.id, a.reason),
  )
}

export function useReverseFundTransfer(getClient: GetClient = loadClient) {
  return useFinanceMutation<{ id: string; reason: string }>(getClient, (client, a) =>
    reverseFundTransfer(client, a.id, a.reason),
  )
}

/* S29 · reconciliation ------------------------------------------------------------------------ */

/** One row per fund location with its latest reconciliation (`latest_reconciliations`). */
export function useLatestReconciliations(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: latestReconciliationsQueryKey,
    queryFn: async () => fetchLatestReconciliations(await getClient()),
  })
}

/** Every reconciliation ever recorded, newest first (immutable history). */
export function useReconciliationHistory(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: reconciliationHistoryQueryKey,
    queryFn: async () => fetchReconciliationHistory(await getClient()),
  })
}

/** Ledger balance of a fund location as of a date (for the form's variance preview). */
export function useBalanceAsOf(accountId: string, asOf: string, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: balanceAsOfQueryKey(accountId, asOf),
    queryFn: async () => fetchBalanceAsOf(await getClient(), accountId, asOf),
    enabled: accountId !== '' && /^\d{4}-\d{2}-\d{2}$/.test(asOf),
  })
}

export function useRecordReconciliation(getClient: GetClient = loadClient) {
  return useFinanceMutation<RecordReconciliationArgs>(getClient, recordReconciliation)
}
