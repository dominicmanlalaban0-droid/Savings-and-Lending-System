import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  adjustmentsQueryKey,
  approveNetProfit,
  approveReserve,
  createPeriod,
  fetchAdjustments,
  fetchLatePostings,
  latePostingsQueryKey,
  resolveLatePosting,
  type ResolveLateArgs,
  fetchNetProfit,
  fetchPeriod,
  fetchPeriods,
  loadClient,
  netProfitQueryKey,
  periodQueryKey,
  periodsQueryKey,
  profitQueryKey,
  updateDraft,
  type GetClient,
  type NetProfitArgs,
  type PeriodConfigArgs,
  type ReserveArgs,
} from './periods'
import {
  approveRun,
  calculateShares,
  fetchLines,
  fetchOwnMemberIds,
  fetchRuns,
  linesQueryKey,
  ownMemberQueryKey,
  runsQueryKey,
  setOverride,
  type CalculateArgs,
  type OverrideArgs,
} from './shares'

export function useProfitPeriods(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: periodsQueryKey,
    queryFn: async () => fetchPeriods(await getClient()),
  })
}

export function useProfitPeriod(id: string, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: periodQueryKey(id),
    queryFn: async () => fetchPeriod(await getClient(), id),
  })
}

export function usePeriodAdjustments(id: string, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: adjustmentsQueryKey(id),
    queryFn: async () => fetchAdjustments(await getClient(), id),
  })
}

/** Live D6 breakdown for a date range (recomputed from the books on every load). */
export function useNetProfit(
  range: { start: string; end: string } | null,
  getClient: GetClient = loadClient,
) {
  return useQuery({
    queryKey: netProfitQueryKey(range?.start ?? '', range?.end ?? ''),
    queryFn: async () => fetchNetProfit(await getClient(), range!.start, range!.end),
    enabled: range !== null,
  })
}

/** Every write refreshes everything under `profit-sharing`. */
function useProfitMutation<A, R = void>(
  getClient: GetClient,
  fn: (client: Awaited<ReturnType<GetClient>>, args: A) => Promise<R>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (args: A) => fn(await getClient(), args),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: profitQueryKey })
    },
  })
}

export function useCreatePeriod(getClient: GetClient = loadClient) {
  return useProfitMutation<PeriodConfigArgs, string>(getClient, createPeriod)
}

export function useUpdateDraft(getClient: GetClient = loadClient) {
  return useProfitMutation<{ id: string; args: PeriodConfigArgs }>(getClient, (client, a) =>
    updateDraft(client, a.id, a.args),
  )
}

export function useApproveNetProfit(getClient: GetClient = loadClient) {
  return useProfitMutation<NetProfitArgs>(getClient, approveNetProfit)
}

export function useApproveReserve(getClient: GetClient = loadClient) {
  return useProfitMutation<ReserveArgs>(getClient, approveReserve)
}

/** D22 late postings, all or those affecting one period (admin-only view). */
export function useLatePostings(periodId: string | null, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: latePostingsQueryKey(periodId),
    queryFn: async () => fetchLatePostings(await getClient(), periodId),
  })
}

export function useResolveLatePosting(getClient: GetClient = loadClient) {
  return useProfitMutation<ResolveLateArgs>(getClient, resolveLatePosting)
}

/* S32 · profit-share runs (calculation, preliminary report, overrides, final approval) */

/** Runs of a period (newest first); only loaded once the reserve is approved. */
export function useShareRuns(
  periodId: string,
  enabled: boolean,
  getClient: GetClient = loadClient,
) {
  return useQuery({
    queryKey: runsQueryKey(periodId),
    queryFn: async () => fetchRuns(await getClient(), periodId),
    enabled,
  })
}

export function useShareLines(runId: string | null, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: linesQueryKey(runId ?? ''),
    queryFn: async () => fetchLines(await getClient(), runId!),
    enabled: runId !== null,
  })
}

/** D18: the signed-in admin's own member record ids (self-approval warning). */
export function useOwnMemberIds(enabled: boolean, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: ownMemberQueryKey,
    queryFn: async () => fetchOwnMemberIds(await getClient()),
    enabled,
  })
}

export function useCalculateShares(getClient: GetClient = loadClient) {
  return useProfitMutation<CalculateArgs, string>(getClient, calculateShares)
}

export function useSetOverride(getClient: GetClient = loadClient) {
  return useProfitMutation<OverrideArgs, string>(getClient, setOverride)
}

export function useApproveRun(getClient: GetClient = loadClient) {
  return useProfitMutation<string, boolean>(getClient, approveRun)
}
