/**
 * S33 · Profit-share posting (D23/D24): confirmation summary, "Post Distribution", withdrawn
 * approvals, Profit-Sharing Credits and their reversals, and the member's own credits.
 *
 * The database does every money rule (`post_profit_share_distribution` is atomic, idempotent and
 * requires the typed period code). Money is selected / returned as integer text and parsed with
 * BigInt; weights are exact decimal text. No floats.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/app/auth/auth-context'
import { parseExactCentavos } from '@/features/finance/ledger'
import type { Database } from '@/lib/database.types'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { formatPercent } from './calc'
import { formatAmount, loadClient, profitQueryKey, type GetClient } from './periods'
import { formatDecimalAmount, formatRawShare } from './shares'

export const SUMMARY_LOAD_FAILED = 'Could not load the posting summary.'
export const CREDITS_LOAD_FAILED = 'Could not load the Profit-Sharing Credits.'
export const MY_CREDITS_LOAD_FAILED = 'Your profit share could not be loaded.'
export const POSTING_WARNING =
  'Posting cannot be casually undone: each eligible member receives a Profit-Sharing Credit in their savings, and the posted distribution can only be corrected later by an authorized reversal with a reason.'
export const CREDIT_TYPE_LABEL = 'Profit-Sharing Credit'
export const CREDIT_REVERSAL_LABEL = 'Profit-Sharing Credit reversal'

const int = (text: string): bigint => parseExactCentavos(text)

/** Exact decimal ratio text (e.g. "0.3") as a percentage with 4 decimals, half-up. */
export function weightPercent(text: string): string {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text.trim())
  if (!m) throw new RangeError(`Invalid weight: "${text}"`)
  const frac = m[2] ?? ''
  return formatPercent(BigInt(`${m[1]}${frac}`), 10n ** BigInt(frac.length))
}

/* ---------------------------------------------------------------------------------------------- */
/* Posting summary (D24 confirmation)                                                              */
/* ---------------------------------------------------------------------------------------------- */

type SummaryRow = Database['public']['Functions']['profit_share_posting_summary']['Returns'][number]

export type PostingSummary = {
  runId: string
  runNo: number
  runStatus: string
  periodId: string
  periodCode: string
  periodName: string
  periodStart: string
  periodEnd: string
  netProfit: bigint
  reserve: bigint
  distributable: bigint
  eligibleMembers: number
  creditedMembers: number
  totalDistribution: bigint
  totalToCredit: bigint
  postedCreditCount: number
  postedCreditTotal: bigint
  alreadyPosted: boolean
  /** null once posted. */
  booksCurrent: boolean | null
  postedAt: string | null
  postingSelfApproved: boolean
  ownCredit: bigint
}

export function toPostingSummary(r: SummaryRow): PostingSummary {
  return {
    runId: r.run_id,
    runNo: r.run_no,
    runStatus: r.run_status,
    periodId: r.period_id,
    periodCode: r.period_code,
    periodName: r.period_name,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    netProfit: int(r.net_profit_centavos),
    reserve: int(r.reserve_centavos),
    distributable: int(r.distributable_centavos),
    eligibleMembers: r.eligible_member_count,
    creditedMembers: r.credited_member_count,
    totalDistribution: int(r.total_distribution_centavos),
    totalToCredit: int(r.total_to_credit_centavos),
    postedCreditCount: r.posted_credit_count,
    postedCreditTotal: int(r.posted_credit_total_centavos),
    alreadyPosted: r.already_posted,
    booksCurrent: r.books_current ?? null,
    postedAt: r.posted_at ?? null,
    postingSelfApproved: r.posting_self_approved,
    ownCredit: int(r.own_credit_centavos),
  }
}

export const postingSummaryQueryKey = (runId: string) =>
  ['profit-sharing', 'posting-summary', runId] as const

export async function fetchPostingSummary(
  client: TypedSupabaseClient,
  runId: string,
): Promise<PostingSummary> {
  const { data, error } = await client.rpc('profit_share_posting_summary', { p_run_id: runId })
  if (error) throw new Error(error.message)
  const row = (data ?? [])[0]
  if (!row) throw new Error('posting summary not found')
  return toPostingSummary(row)
}

export type PostResult = {
  status: string
  alreadyPosted: boolean
  creditCount: number
  totalCredited: bigint
  selfApproved: boolean
}

export type PostArgs = { runId: string; confirmCode: string }

/** D24 "Post Distribution". The typed period code is the explicit confirmation. */
export async function postDistribution(
  client: TypedSupabaseClient,
  args: PostArgs,
): Promise<PostResult> {
  const { data, error } = await client.rpc('post_profit_share_distribution', {
    p_run_id: args.runId,
    p_confirm_code: args.confirmCode.trim(),
  })
  if (error) throw new Error(error.message)
  const row = (data ?? [])[0]
  if (!row) throw new Error('posting returned no result')
  return {
    status: row.status,
    alreadyPosted: row.already_posted,
    creditCount: row.credit_count,
    totalCredited: int(row.total_credited_centavos),
    selfApproved: row.posting_self_approved,
  }
}

export type SupersedeArgs = { runId: string; reason: string }

/** "Withdraw approval & recalculate" — approved, never-posted runs only (the DB enforces it). */
export async function supersedeApprovedRun(
  client: TypedSupabaseClient,
  args: SupersedeArgs,
): Promise<boolean> {
  const { data, error } = await client.rpc('supersede_approved_profit_share_run', {
    p_run_id: args.runId,
    p_reason: args.reason.trim(),
  })
  if (error) throw new Error(error.message)
  return data
}

/* ---------------------------------------------------------------------------------------------- */
/* Credits (admin)                                                                                 */
/* ---------------------------------------------------------------------------------------------- */

export const CREDIT_COLUMNS =
  'id, credit_code, run_id, period_id, member_id, amount_centavos::text, posted_on, posted_at, ' +
  'self_posted, reverses_credit_id, reason, member:members(member_code, full_name)'

export type CreditRow = {
  id: string
  credit_code: string
  run_id: string
  period_id: string
  member_id: string
  amount_centavos: string
  posted_on: string
  posted_at: string
  self_posted: boolean
  reverses_credit_id: string | null
  reason: string | null
  member: { member_code: string; full_name: string } | null
}

export type Credit = {
  id: string
  code: string
  runId: string
  memberId: string
  memberCode: string
  memberName: string
  amount: bigint
  postedOn: string
  selfPosted: boolean
  reversesId: string | null
  reason: string | null
  /** Set on an original credit that has been reversed (derived from the unique link). */
  reversedById: string | null
}

export function toCredits(rows: readonly CreditRow[]): Credit[] {
  const reversedBy = new Map<string, string>()
  for (const r of rows) if (r.reverses_credit_id) reversedBy.set(r.reverses_credit_id, r.id)
  return rows.map((r) => ({
    id: r.id,
    code: r.credit_code,
    runId: r.run_id,
    memberId: r.member_id,
    memberCode: r.member?.member_code ?? '',
    memberName: r.member?.full_name ?? '',
    amount: int(r.amount_centavos),
    postedOn: r.posted_on,
    selfPosted: r.self_posted,
    reversesId: r.reverses_credit_id,
    reason: r.reason,
    reversedById: reversedBy.get(r.id) ?? null,
  }))
}

/** Signed effect on savings: an original +, its reversal −. */
export const signedCredit = (c: Pick<Credit, 'amount' | 'reversesId'>): bigint =>
  c.reversesId ? -c.amount : c.amount

export const creditsQueryKey = (periodId: string) =>
  ['profit-sharing', 'credits', periodId] as const

export async function fetchPeriodCredits(
  client: TypedSupabaseClient,
  periodId: string,
): Promise<Credit[]> {
  const { data, error } = await client
    .from('profit_share_credits')
    .select(CREDIT_COLUMNS)
    .eq('period_id', periodId)
    .order('credit_code', { ascending: true })
  if (error) throw new Error(error.message)
  return toCredits((data ?? []) as unknown as CreditRow[])
}

export type ReverseCreditArgs = { creditId: string; reason: string }

export async function reverseCredit(
  client: TypedSupabaseClient,
  args: ReverseCreditArgs,
): Promise<string> {
  const { data, error } = await client.rpc('reverse_profit_share_credit', {
    p_credit_id: args.creditId,
    p_reason: args.reason.trim(),
  })
  if (error) throw new Error(error.message)
  return data
}

/* ---------------------------------------------------------------------------------------------- */
/* My profit share (member)                                                                        */
/* ---------------------------------------------------------------------------------------------- */

type MyRow = Database['public']['Functions']['my_profit_share_credits']['Returns'][number]

export type MyCredit = {
  id: string
  code: string
  reversesId: string | null
  reason: string | null
  amount: bigint
  postedOn: string
  periodCode: string
  periodName: string
  periodStart: string
  periodEnd: string
  /** Financial year (from the period start). */
  year: number
  netProfit: bigint
  reserve: bigint
  distributable: bigint
  totalEligible: string
  eligibleAmount: string
  weight: string
  rawShare: string
  roundingAdjustment: bigint
  finalShare: bigint
}

export function toMyCredit(r: MyRow): MyCredit {
  return {
    id: r.credit_id,
    code: r.credit_code,
    reversesId: r.reverses_credit_id ?? null,
    reason: r.reason ?? null,
    amount: int(r.amount_centavos),
    postedOn: r.posted_on,
    periodCode: r.period_code,
    periodName: r.period_name,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    year: Number(r.period_start.slice(0, 4)),
    netProfit: int(r.net_profit_centavos),
    reserve: int(r.reserve_centavos),
    distributable: int(r.distributable_centavos),
    totalEligible: r.total_eligible,
    eligibleAmount: r.eligible_amount,
    weight: r.weight,
    rawShare: r.raw_share,
    roundingAdjustment: int(r.rounding_adjustment_centavos),
    finalShare: int(r.final_share_centavos),
  }
}

/** Cache key scoped to the signed-in user (never sent as a filter). */
export const myCreditsQueryKey = (userId: string) => ['portal', 'my-profit-share', userId] as const

/** The caller's own credits (the RPC filters by the caller's linked member; no id is sent). */
export async function fetchMyCredits(client: TypedSupabaseClient): Promise<MyCredit[]> {
  const { data, error } = await client.rpc('my_profit_share_credits')
  if (error) throw new Error(error.message)
  return (data ?? []).map(toMyCredit)
}

/* ---------------------------------------------------------------------------------------------- */
/* Hooks                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

export function usePostingSummary(runId: string | null, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: postingSummaryQueryKey(runId ?? ''),
    queryFn: async () => fetchPostingSummary(await getClient(), runId!),
    enabled: runId !== null,
  })
}

export function usePeriodCredits(
  periodId: string,
  enabled: boolean,
  getClient: GetClient = loadClient,
) {
  return useQuery({
    queryKey: creditsQueryKey(periodId),
    queryFn: async () => fetchPeriodCredits(await getClient(), periodId),
    enabled,
  })
}

function usePostingMutation<A, R>(
  getClient: GetClient,
  fn: (client: TypedSupabaseClient, args: A) => Promise<R>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (args: A) => fn(await getClient(), args),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: profitQueryKey })
      // Savings totals / portal figures change with credits.
      await queryClient.invalidateQueries({ queryKey: ['contributions'] })
      await queryClient.invalidateQueries({ queryKey: ['portal'] })
    },
  })
}

export function usePostDistribution(getClient: GetClient = loadClient) {
  return usePostingMutation<PostArgs, PostResult>(getClient, postDistribution)
}

export function useSupersedeRun(getClient: GetClient = loadClient) {
  return usePostingMutation<SupersedeArgs, boolean>(getClient, supersedeApprovedRun)
}

export function useReverseCredit(getClient: GetClient = loadClient) {
  return usePostingMutation<ReverseCreditArgs, string>(getClient, reverseCredit)
}

/** The caller's own Profit-Sharing Credits (cache key scoped to the signed-in user). */
export function useMyProfitShareCredits(getClient: GetClient = loadClient) {
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  return useQuery({
    queryKey: myCreditsQueryKey(userId),
    queryFn: async () => fetchMyCredits(await getClient()),
    enabled: userId !== '',
  })
}

/** D20 transparency: how the member's share was computed. */
export function breakdownLine(c: MyCredit): string {
  return (
    `Your eligible amount ${formatDecimalAmount(c.eligibleAmount)} of a total eligible ` +
    `${formatDecimalAmount(c.totalEligible)} = weight ${weightPercent(c.weight)}; ` +
    `× distributable ${formatAmount(c.distributable)} (net profit ${formatAmount(c.netProfit)} ` +
    `− reserve ${formatAmount(c.reserve)}) = calculated share ${formatRawShare(c.rawShare)}; ` +
    `rounding adjustment ${formatAmount(c.roundingAdjustment)}; final share ${formatAmount(c.finalShare)}.`
  )
}
