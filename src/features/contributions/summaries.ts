/**
 * Contribution history & summaries (S17, spec M3/§5, D9).
 *
 * Official totals come from the `member_contribution_totals` view (verified rows only; exact
 * `numeric` sums). They are selected as `::text` and parsed with `parseExactCentavos` into
 * `bigint`, because an aggregate may legitimately exceed 2^53. Client-side summaries (monthly
 * figures) are summed with `bigint` too — never with floating-point `number` arithmetic.
 *
 * Pending rows (pending contributions or pending payment submissions) are never added to any
 * total here: they are listed separately and labelled "Pending — not yet counted".
 */
import { useQuery } from '@tanstack/react-query'
import { parseExactCentavos, toSafeCentavos, type BigintValue } from '@/features/finance/ledger'
import { DEFAULT_CURRENCY, DEFAULT_LOCALE, formatPHP } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  CONTRIBUTION_DETAIL_COLUMNS,
  reversalSign,
  toContribution,
  type Contribution,
  type ContributionDetailRow,
} from './contributions'

/* ---------------------------------------------------------------------------------------------- */
/* Exact formatting                                                                                */
/* ---------------------------------------------------------------------------------------------- */

/**
 * Formats an exact `bigint` centavo amount as PHP. Safe-range values use `formatPHP`; larger
 * aggregates are formatted from BigInt parts (no float conversion, no precision loss).
 */
export function formatExactPHP(value: bigint): string {
  const safe = toSafeCentavos(value)
  if (safe !== null) return formatPHP(safe)
  const negative = value < 0n
  const abs = negative ? -value : value
  const pesos = abs / 100n
  const cents = (abs % 100n).toString().padStart(2, '0')
  const formatter = new Intl.NumberFormat(DEFAULT_LOCALE, {
    style: 'currency',
    currency: DEFAULT_CURRENCY,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  // Outside the safe range |pesos| >= 1, so the sign is always carried by the integer part.
  return formatter
    .formatToParts(negative ? -pesos : pesos)
    .map((part) => (part.type === 'fraction' ? cents : part.value))
    .join('')
}

/* ---------------------------------------------------------------------------------------------- */
/* member_contribution_totals                                                                      */
/* ---------------------------------------------------------------------------------------------- */

/** Select list for `member_contribution_totals` with every money column cast to exact text. */
export const MEMBER_TOTALS_COLUMNS =
  'member_id, member_code, member_name, total_contributions_centavos::text, ' +
  'total_withdrawals_centavos::text, total_savings_centavos::text, verified_count, pending_count, ' +
  'total_profit_share_credits_centavos::text, total_adjustments_centavos::text, ' +
  'eligible_balance_centavos::text, profit_share_credit_balance_centavos::text'

export type MemberTotalsRow = {
  member_id: string | null
  member_code: string | null
  member_name: string | null
  total_contributions_centavos: BigintValue | null
  total_withdrawals_centavos: BigintValue | null
  total_savings_centavos: BigintValue | null
  verified_count: number | null
  pending_count: number | null
  /** S33 (D23): Profit-Sharing Credits net of reversals. Optional for older fixtures. */
  total_profit_share_credits_centavos?: BigintValue | null
  /** D25: signed S18 corrections (already netted in the totals) and the component balances. */
  total_adjustments_centavos?: BigintValue | null
  eligible_balance_centavos?: BigintValue | null
  profit_share_credit_balance_centavos?: BigintValue | null
}

/**
 * Verified-only totals for one member. D9 + D23 (S33): savings = contributions − withdrawals +
 * Profit-Sharing Credits (net of credit reversals); each part is shown as its own total.
 */
export type MemberContributionTotals = {
  memberId: string
  memberCode: string
  memberName: string
  totalContributions: bigint
  totalWithdrawals: bigint
  totalSavings: bigint
  totalProfitShareCredits: bigint
  /** Signed corrections (reversals) — informational, already netted in the totals above. */
  totalAdjustments: bigint
  /** D25: eligible regular contribution balance (counts toward profit sharing). */
  eligibleBalance: bigint
  /** D25: profit-sharing credit balance (never eligible). eligible + credit = total savings. */
  creditBalance: bigint
  verifiedCount: number
  pendingCount: number
}

const orZero = (value: BigintValue | null): bigint =>
  value === null ? 0n : parseExactCentavos(value)

export function toMemberTotals(row: MemberTotalsRow): MemberContributionTotals {
  if (row.member_id === null) throw new Error('member_contribution_totals.member_id is null')
  return {
    memberId: row.member_id,
    memberCode: row.member_code ?? '',
    memberName: row.member_name ?? '',
    totalContributions: orZero(row.total_contributions_centavos),
    totalWithdrawals: orZero(row.total_withdrawals_centavos),
    totalSavings: orZero(row.total_savings_centavos),
    totalProfitShareCredits: orZero(row.total_profit_share_credits_centavos ?? null),
    totalAdjustments: orZero(row.total_adjustments_centavos ?? null),
    eligibleBalance: orZero(row.eligible_balance_centavos ?? row.total_savings_centavos),
    creditBalance: orZero(row.profit_share_credit_balance_centavos ?? null),
    verifiedCount: row.verified_count ?? 0,
    pendingCount: row.pending_count ?? 0,
  }
}

/** Zero totals, for a member with no verified rows yet (or not linked). */
export const ZERO_TOTALS: TotalsFigures = {
  totalContributions: 0n,
  totalWithdrawals: 0n,
  totalSavings: 0n,
}

export type TotalsFigures = Pick<
  MemberContributionTotals,
  'totalContributions' | 'totalWithdrawals' | 'totalSavings'
>

export const memberTotalsQueryKey = ['contributions', 'member-totals'] as const
export const memberTotalsByIdQueryKey = (memberId: string) =>
  ['contributions', 'member-totals', memberId] as const

/** Every member's totals (admin; RLS). */
export async function fetchMemberTotals(
  client: TypedSupabaseClient,
): Promise<MemberContributionTotals[]> {
  const { data, error } = await client
    .from('member_contribution_totals')
    .select(MEMBER_TOTALS_COLUMNS)
    .order('member_code', { ascending: true })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as MemberTotalsRow[]).map(toMemberTotals)
}

/** One member's totals (admin profile). `null` when the view has no row for that id. */
export async function fetchMemberTotalsById(
  client: TypedSupabaseClient,
  memberId: string,
): Promise<MemberContributionTotals | null> {
  const { data, error } = await client
    .from('member_contribution_totals')
    .select(MEMBER_TOTALS_COLUMNS)
    .eq('member_id', memberId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? toMemberTotals(data as unknown as MemberTotalsRow) : null
}

/**
 * The caller's own totals (member portal). No id filter is sent: RLS on the security_invoker
 * view returns only the caller's row; `maybeSingle()` fails closed if it ever returned more.
 */
export async function fetchMyTotals(
  client: TypedSupabaseClient,
): Promise<MemberContributionTotals | null> {
  const { data, error } = await client
    .from('member_contribution_totals')
    .select(MEMBER_TOTALS_COLUMNS)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? toMemberTotals(data as unknown as MemberTotalsRow) : null
}

/** The caller's own contributions (RLS-isolated; no id is sent). */
export async function fetchMyContributions(client: TypedSupabaseClient): Promise<Contribution[]> {
  const { data, error } = await client
    .from('contribution_details')
    .select(CONTRIBUTION_DETAIL_COLUMNS)
    .order('txn_date', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as ContributionDetailRow[]).map(toContribution)
}

/* ---------------------------------------------------------------------------------------------- */
/* D25 withdrawal allocations (savings components)                                                 */
/* ---------------------------------------------------------------------------------------------- */

export const ALLOCATION_COLUMNS =
  'contribution_id, from_profit_credits_centavos::text, from_other_noneligible_centavos::text, ' +
  'from_eligible_centavos::text, credits_balance_after::text, eligible_balance_after::text, ' +
  'total_savings_after::text'

export type AllocationRow = {
  contribution_id: string
  from_profit_credits_centavos: BigintValue
  from_other_noneligible_centavos: BigintValue
  from_eligible_centavos: BigintValue
  credits_balance_after: BigintValue
  eligible_balance_after: BigintValue
  total_savings_after: BigintValue
}

/** How one withdrawal was taken from the savings components, and the balances after it. */
export type WithdrawalAllocation = {
  contributionId: string
  fromCredits: bigint
  fromOther: bigint
  fromEligible: bigint
  creditsAfter: bigint
  eligibleAfter: bigint
  totalAfter: bigint
}

export function toAllocation(r: AllocationRow): WithdrawalAllocation {
  return {
    contributionId: r.contribution_id,
    fromCredits: parseExactCentavos(r.from_profit_credits_centavos),
    fromOther: parseExactCentavos(r.from_other_noneligible_centavos),
    fromEligible: parseExactCentavos(r.from_eligible_centavos),
    creditsAfter: parseExactCentavos(r.credits_balance_after),
    eligibleAfter: parseExactCentavos(r.eligible_balance_after),
    totalAfter: parseExactCentavos(r.total_savings_after),
  }
}

/** Allocations visible to the caller (RLS: admins all, members their own), keyed by withdrawal. */
export async function fetchWithdrawalAllocations(
  client: TypedSupabaseClient,
): Promise<Map<string, WithdrawalAllocation>> {
  const { data, error } = await client.from('withdrawal_allocations').select(ALLOCATION_COLUMNS)
  if (error) throw new Error(error.message)
  const rows = ((data ?? []) as unknown as AllocationRow[]).map(toAllocation)
  return new Map(rows.map((a) => [a.contributionId, a] as const))
}

/** `scope` keeps the admin list and each signed-in member's own rows in separate caches. */
export function useWithdrawalAllocations(
  getClient: () => Promise<TypedSupabaseClient>,
  scope: string,
) {
  return useQuery({
    queryKey: ['contributions', 'withdrawal-allocations', scope],
    queryFn: async () => fetchWithdrawalAllocations(await getClient()),
    enabled: scope !== '',
  })
}

/**
 * D25 statement text for a withdrawal (or its reversal, which restores exactly the same parts):
 * the amount from each component and the component balances right after the withdrawal.
 */
export function withdrawalSplitText(
  c: Pick<Contribution, 'id' | 'kind' | 'reversesId'>,
  allocations: ReadonlyMap<string, WithdrawalAllocation> | undefined,
): string {
  if (c.kind !== 'withdrawal' || !allocations) return ''
  const a = allocations.get(c.reversesId ?? c.id)
  if (!a) return ''
  const parts =
    `credits ${formatExactPHP(a.fromCredits)} · ` +
    (a.fromOther !== 0n ? `other ${formatExactPHP(a.fromOther)} · ` : '') +
    `eligible ${formatExactPHP(a.fromEligible)}`
  if (c.reversesId) return `Restores ${parts}`
  return (
    `From ${parts} → left: credits ${formatExactPHP(a.creditsAfter)} · eligible ` +
    `${formatExactPHP(a.eligibleAfter)} · total ${formatExactPHP(a.totalAfter)}`
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Client-side aggregation (verified only, bigint)                                                 */
/* ---------------------------------------------------------------------------------------------- */

/** Verified rows only: the only rows that count in official figures. */
export function verifiedOnly<T extends { status: string }>(rows: readonly T[]): T[] {
  return rows.filter((r) => r.status === 'verified')
}

/** Row shape for client-side sums. `reversesId` set ⇒ a reversal row (S18), counted negatively. */
type SummableRow = Pick<Contribution, 'amount' | 'kind' | 'status'> & {
  reversesId?: string | null
}

/**
 * Mirror of the view for a list of rows: Σ verified contributions / withdrawals, savings (D9).
 * S18: a reversal row has the same kind as its original and is subtracted from that kind's sum,
 * so a reversed original and its reversal net to zero (never double-counted).
 */
export function totalsOf(rows: readonly SummableRow[]): TotalsFigures {
  let contributions = 0n
  let withdrawals = 0n
  for (const r of verifiedOnly(rows)) {
    const amount = reversalSign(r) * BigInt(r.amount)
    if (r.kind === 'contribution') contributions += amount
    else withdrawals += amount
  }
  return {
    totalContributions: contributions,
    totalWithdrawals: withdrawals,
    totalSavings: contributions - withdrawals,
  }
}

export const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

export type MonthlySummary = {
  /** 1–12 */
  month: number
  label: (typeof MONTH_LABELS)[number]
  contributions: bigint
  withdrawals: bigint
  /** contributions − withdrawals (D9) */
  savings: bigint
}

const ISO_DATE = /^(\d{4})-(\d{2})-\d{2}$/

/**
 * Twelve months of verified contributions/withdrawals for `year` (empty months are zero).
 * The month is read from the calendar date string ('YYYY-MM-DD'), so there is no timezone shift
 * at month boundaries. Pending and rejected rows contribute zero.
 * S18: a reversal is subtracted in the month it was booked (its own txn date, like the ledger),
 * so the year's total nets the reversed original out exactly once.
 */
export function monthlySummary(
  rows: readonly (SummableRow & Pick<Contribution, 'txnDate'>)[],
  year: number,
): MonthlySummary[] {
  const months = MONTH_LABELS.map((label, i) => ({
    month: i + 1,
    label,
    contributions: 0n,
    withdrawals: 0n,
    savings: 0n,
  }))
  for (const r of verifiedOnly(rows)) {
    const match = ISO_DATE.exec(r.txnDate)
    if (!match || Number(match[1]) !== year) continue
    const m = months[Number(match[2]) - 1]
    if (!m) continue
    const amount = reversalSign(r) * BigInt(r.amount)
    if (r.kind === 'contribution') m.contributions += amount
    else m.withdrawals += amount
  }
  for (const m of months) m.savings = m.contributions - m.withdrawals
  return months
}

/** Years with any verified row, plus `currentYear`, newest first. */
export function summaryYears(
  rows: readonly Pick<Contribution, 'status' | 'txnDate'>[],
  currentYear: number,
): number[] {
  const years = new Set<number>([currentYear])
  for (const r of verifiedOnly(rows)) {
    const match = ISO_DATE.exec(r.txnDate)
    if (match) years.add(Number(match[1]))
  }
  return [...years].sort((a, b) => b - a)
}
