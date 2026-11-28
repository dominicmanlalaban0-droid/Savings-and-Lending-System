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
  'total_withdrawals_centavos::text, total_savings_centavos::text, verified_count, pending_count'

export type MemberTotalsRow = {
  member_id: string | null
  member_code: string | null
  member_name: string | null
  total_contributions_centavos: BigintValue | null
  total_withdrawals_centavos: BigintValue | null
  total_savings_centavos: BigintValue | null
  verified_count: number | null
  pending_count: number | null
}

/** Verified-only totals for one member (D9: savings = contributions − withdrawals). */
export type MemberContributionTotals = {
  memberId: string
  memberCode: string
  memberName: string
  totalContributions: bigint
  totalWithdrawals: bigint
  totalSavings: bigint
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
