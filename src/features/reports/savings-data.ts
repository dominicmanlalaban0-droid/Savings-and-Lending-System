/**
 * S35 · Savings report data (spec §4 M8 Savings; D9, D23, D25, D26).
 *
 * Every figure is derived here from the immutable source rows, exactly like the
 * `member_contribution_totals` view (S33) — but with an optional as-of / period cut-off:
 *   - VERIFIED contributions / withdrawals only (`status = 'verified'` is part of every query;
 *     pending or rejected rows never reach these sums);
 *   - an S18 reversal row has the SAME kind as its original and counts with the opposite sign,
 *     on its own booking date;
 *   - Profit-Sharing Credits (D23) are their own component (never a contribution); a credit
 *     reversal counts negatively on its posting date;
 *   - D25: each withdrawal records how much it took from credits / other / eligible; a reversal
 *     restores exactly the original's parts. A withdrawal without an allocation counts as 100 %
 *     eligible (the S33 backfill rule, as in the view).
 * All arithmetic is bigint centavos. No float ever touches money.
 */
import type { ContributionKind, PaymentMethod } from '@/features/contributions/contributions'
import { MONTH_LABELS } from '@/features/contributions/summaries'
import { parseExactCentavos, type BigintValue } from '@/features/finance/ledger'
import type { MemberStatus } from '@/features/members/members'
import type { ISODate } from '@/lib/dates'
import { fetchAllPages, type GetClient } from './framework'

export type EntryKind = ContributionKind | 'credit'

/** One verified money movement on a member's savings. `amount` is always > 0. */
export type SavingsEntry = {
  id: string
  code: string
  memberId: string
  kind: EntryKind
  date: ISODate
  /** Posting timestamp, for a stable order within a day. */
  at: string
  amount: bigint
  /** The original this row reverses (same kind), or null. */
  reversesId: string | null
  method: PaymentMethod | null
  fundLocation: string | null
  /** D25 split of a withdrawal (the original's split for a withdrawal reversal). */
  split: { credits: bigint; other: bigint; eligible: bigint } | null
}

export type MemberInfo = { id: string; code: string; name: string; status: MemberStatus }

export type SavingsData = {
  entries: SavingsEntry[]
  members: Map<string, MemberInfo>
}

/* ------------------------------------------------------------------------------------------ */
/* Signed effects                                                                              */
/* ------------------------------------------------------------------------------------------ */

const sign = (e: Pick<SavingsEntry, 'reversesId'>): bigint => (e.reversesId ? -1n : 1n)

/** Effect on current savings (D9 + D23): contributions and credits +, withdrawals −. */
export function savingsEffect(e: SavingsEntry): bigint {
  return (e.kind === 'withdrawal' ? -1n : 1n) * sign(e) * e.amount
}

/** Effect on the eligible-contribution balance (D25). Credits never count as eligible. */
export function eligibleEffect(e: SavingsEntry): bigint {
  if (e.kind === 'contribution') return sign(e) * e.amount
  if (e.kind === 'withdrawal') return -sign(e) * (e.split?.eligible ?? e.amount)
  return 0n
}

/** Effect on the profit-sharing credit balance (D25: withdrawals take credits first). */
export function creditEffect(e: SavingsEntry): bigint {
  if (e.kind === 'credit') return sign(e) * e.amount
  if (e.kind === 'withdrawal') return -sign(e) * (e.split?.credits ?? 0n)
  return 0n
}

/** Signed split parts of a withdrawal row (negative for its reversal), else null. */
export function signedSplit(e: SavingsEntry) {
  if (e.kind !== 'withdrawal') return null
  const s = e.split ?? { credits: 0n, other: 0n, eligible: e.amount }
  const k = sign(e)
  return { credits: k * s.credits, other: k * s.other, eligible: k * s.eligible }
}

export function compareEntries(a: SavingsEntry, b: SavingsEntry): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1
  if (a.at !== b.at) return a.at < b.at ? -1 : 1
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0
}

/* ------------------------------------------------------------------------------------------ */
/* Total Contributions (per member, as of a date)                                              */
/* ------------------------------------------------------------------------------------------ */

export type MemberTotals = {
  contributions: bigint
  withdrawals: bigint
  credits: bigint
  savings: bigint
  eligible: bigint
  creditBalance: bigint
}

export const ZERO_MEMBER_TOTALS: MemberTotals = {
  contributions: 0n,
  withdrawals: 0n,
  credits: 0n,
  savings: 0n,
  eligible: 0n,
  creditBalance: 0n,
}

/** Separate D9/D23/D25 totals per member over entries dated on or before `asOf` (null = all). */
export function totalsByMember(
  entries: readonly SavingsEntry[],
  asOf: ISODate | null,
): Map<string, MemberTotals> {
  const out = new Map<string, MemberTotals>()
  for (const e of entries) {
    if (asOf && e.date > asOf) continue
    const t = { ...(out.get(e.memberId) ?? ZERO_MEMBER_TOTALS) }
    if (e.kind === 'contribution') t.contributions += sign(e) * e.amount
    else if (e.kind === 'withdrawal') t.withdrawals += sign(e) * e.amount
    else t.credits += sign(e) * e.amount
    t.savings += savingsEffect(e)
    t.eligible += eligibleEffect(e)
    t.creditBalance += creditEffect(e)
    out.set(e.memberId, t)
  }
  return out
}

/* ------------------------------------------------------------------------------------------ */
/* Individual history with running balance                                                     */
/* ------------------------------------------------------------------------------------------ */

export type HistoryRow = {
  id: string
  date: ISODate | null
  code: string | null
  type: string
  status: string
  /** Signed effect on savings (null for the opening-balance row). */
  amount: bigint | null
  method: PaymentMethod | null
  fundLocation: string | null
  fromCredits: bigint | null
  fromEligible: bigint | null
  balance: bigint
}

const TYPE_LABELS: Record<EntryKind, string> = {
  contribution: 'Contribution',
  withdrawal: 'Withdrawal',
  credit: 'Profit-sharing credit',
}

/**
 * Chronological history of one member's verified entries within [from, to] with a running
 * savings balance. Entries before `from` are folded into an opening-balance row.
 */
export function historyRows(
  entries: readonly SavingsEntry[],
  from: ISODate | null,
  to: ISODate | null,
): HistoryRow[] {
  const sorted = [...entries].sort(compareEntries)
  const codes = new Map(sorted.map((e) => [e.id, e.code] as const))
  const reversedBy = new Map(
    sorted.flatMap((e) => (e.reversesId ? [[e.reversesId, e.code] as const] : [])),
  )
  let balance = 0n
  const rows: HistoryRow[] = []
  for (const e of sorted) {
    if (to && e.date > to) break
    balance += savingsEffect(e)
    if (from && e.date < from) continue
    const split = signedSplit(e)
    const reversedCode = reversedBy.get(e.id)
    rows.push({
      id: e.id,
      date: e.date,
      code: e.code,
      type: e.reversesId ? `${TYPE_LABELS[e.kind]} reversal` : TYPE_LABELS[e.kind],
      status: e.reversesId
        ? `Reversal of ${codes.get(e.reversesId) ?? 'original'}`
        : reversedCode
          ? `Reversed by ${reversedCode}`
          : e.kind === 'credit'
            ? 'Posted'
            : 'Verified',
      amount: savingsEffect(e),
      method: e.method,
      fundLocation: e.fundLocation,
      fromCredits: split ? split.credits : null,
      fromEligible: split ? split.eligible : null,
      balance,
    })
  }
  if (from) {
    const opening = balance - rows.reduce((s, r) => s + (r.amount ?? 0n), 0n)
    rows.unshift({
      id: 'opening-balance',
      date: from,
      code: null,
      type: 'Opening balance',
      status: '',
      amount: null,
      method: null,
      fundLocation: null,
      fromCredits: null,
      fromEligible: null,
      balance: opening,
    })
  }
  return rows
}

/* ------------------------------------------------------------------------------------------ */
/* Monthly / annual                                                                            */
/* ------------------------------------------------------------------------------------------ */

export type PeriodRow = {
  id: string
  period: string
  year: number
  memberLabel: string | null
  contributions: bigint
  withdrawals: bigint
  /** contributions − withdrawals (D9) */
  net: bigint
  credits: bigint
}

function addTo(row: PeriodRow, e: SavingsEntry) {
  const v = sign(e) * e.amount
  if (e.kind === 'contribution') row.contributions += v
  else if (e.kind === 'withdrawal') row.withdrawals += v
  else row.credits += v
  row.net = row.contributions - row.withdrawals
}

const yearOf = (iso: ISODate) => Number(iso.slice(0, 4))
const monthOf = (iso: ISODate) => Number(iso.slice(5, 7))

/** Twelve month rows of `year` (empty months are zero), reversals in their booking month. */
export function monthlyRows(entries: readonly SavingsEntry[], year: number): PeriodRow[] {
  const rows: PeriodRow[] = MONTH_LABELS.map((label, i) => ({
    id: `${year}-${String(i + 1).padStart(2, '0')}`,
    period: `${label} ${year}`,
    year,
    memberLabel: null,
    contributions: 0n,
    withdrawals: 0n,
    net: 0n,
    credits: 0n,
  }))
  for (const e of entries) {
    if (yearOf(e.date) !== year) continue
    const row = rows[monthOf(e.date) - 1]
    if (row) addTo(row, e)
  }
  return rows
}

/**
 * One row per year in [yearFrom, yearTo]; with `perMember`, one row per member with activity in
 * that year instead (their sum equals the year's total).
 */
export function annualRows(
  entries: readonly SavingsEntry[],
  yearFrom: number,
  yearTo: number,
  perMember: boolean,
  members: ReadonlyMap<string, MemberInfo>,
): PeriodRow[] {
  const rows = new Map<string, PeriodRow>()
  if (!perMember) {
    for (let y = yearFrom; y <= yearTo; y++) {
      rows.set(String(y), {
        id: String(y),
        period: String(y),
        year: y,
        memberLabel: null,
        contributions: 0n,
        withdrawals: 0n,
        net: 0n,
        credits: 0n,
      })
    }
  }
  for (const e of entries) {
    const y = yearOf(e.date)
    if (y < yearFrom || y > yearTo) continue
    const key = perMember ? `${y}:${e.memberId}` : String(y)
    let row = rows.get(key)
    if (!row) {
      const m = members.get(e.memberId)
      row = {
        id: key,
        period: String(y),
        year: y,
        memberLabel: m ? `${m.code} · ${m.name}` : e.memberId,
        contributions: 0n,
        withdrawals: 0n,
        net: 0n,
        credits: 0n,
      }
      rows.set(key, row)
    }
    addTo(row, e)
  }
  return [...rows.values()].sort((a, b) =>
    a.year !== b.year ? a.year - b.year : (a.memberLabel ?? '').localeCompare(b.memberLabel ?? ''),
  )
}

/* ------------------------------------------------------------------------------------------ */
/* Loading (verified rows only, every page)                                                    */
/* ------------------------------------------------------------------------------------------ */

export const SAVINGS_CONTRIBUTION_COLUMNS =
  'id, contribution_code, member_id, txn_date, amount_centavos::text, kind, payment_method, ' +
  'account_name, reverses_contribution_id, created_at'

export const SAVINGS_ALLOCATION_COLUMNS =
  'contribution_id, from_profit_credits_centavos::text, from_other_noneligible_centavos::text, ' +
  'from_eligible_centavos::text'

export const SAVINGS_CREDIT_COLUMNS =
  'id, credit_code, member_id, amount_centavos::text, posted_on, posted_at, reverses_credit_id'

type ContributionRow = {
  id: string
  contribution_code: string
  member_id: string
  txn_date: string
  amount_centavos: BigintValue
  kind: ContributionKind
  payment_method: PaymentMethod
  account_name: string | null
  reverses_contribution_id: string | null
  created_at: string
}

type AllocationRow = {
  contribution_id: string
  from_profit_credits_centavos: BigintValue
  from_other_noneligible_centavos: BigintValue
  from_eligible_centavos: BigintValue
}

type CreditRow = {
  id: string
  credit_code: string
  member_id: string
  amount_centavos: BigintValue
  posted_on: string
  posted_at: string
  reverses_credit_id: string | null
}

type MemberRow = { id: string; member_code: string; full_name: string; status: MemberStatus }

export type SavingsQuery = { memberId?: string | null; through?: ISODate | null }

/** Verified contributions/withdrawals, their D25 splits, credits and the member list. */
export async function loadSavingsData(
  getClient: GetClient,
  q: SavingsQuery = {},
): Promise<SavingsData> {
  const client = await getClient()
  const [contribs, allocations, credits, members] = await Promise.all([
    fetchAllPages<ContributionRow>((from, to) => {
      let query = client
        .from('contribution_details')
        .select(SAVINGS_CONTRIBUTION_COLUMNS)
        .eq('status', 'verified')
      if (q.memberId) query = query.eq('member_id', q.memberId)
      if (q.through) query = query.lte('txn_date', q.through)
      return query.order('id', { ascending: true }).range(from, to)
    }),
    fetchAllPages<AllocationRow>((from, to) => {
      let query = client.from('withdrawal_allocations').select(SAVINGS_ALLOCATION_COLUMNS)
      if (q.memberId) query = query.eq('member_id', q.memberId)
      return query.order('contribution_id', { ascending: true }).range(from, to)
    }),
    fetchAllPages<CreditRow>((from, to) => {
      let query = client.from('profit_share_credits').select(SAVINGS_CREDIT_COLUMNS)
      if (q.memberId) query = query.eq('member_id', q.memberId)
      if (q.through) query = query.lte('posted_on', q.through)
      return query.order('id', { ascending: true }).range(from, to)
    }),
    fetchAllPages<MemberRow>((from, to) => {
      let query = client.from('members').select('id, member_code, full_name, status')
      if (q.memberId) query = query.eq('id', q.memberId)
      return query.order('member_code', { ascending: true }).range(from, to)
    }),
  ])
  const splits = new Map(
    allocations.map((a) => [
      a.contribution_id,
      {
        credits: parseExactCentavos(a.from_profit_credits_centavos),
        other: parseExactCentavos(a.from_other_noneligible_centavos),
        eligible: parseExactCentavos(a.from_eligible_centavos),
      },
    ]),
  )
  const entries: SavingsEntry[] = [
    ...contribs.map((c) => ({
      id: c.id,
      code: c.contribution_code,
      memberId: c.member_id,
      kind: c.kind,
      date: c.txn_date,
      at: c.created_at,
      amount: parseExactCentavos(c.amount_centavos),
      reversesId: c.reverses_contribution_id,
      method: c.payment_method,
      fundLocation: c.account_name,
      split:
        c.kind === 'withdrawal' ? (splits.get(c.reverses_contribution_id ?? c.id) ?? null) : null,
    })),
    ...credits.map((k) => ({
      id: k.id,
      code: k.credit_code,
      memberId: k.member_id,
      kind: 'credit' as const,
      date: k.posted_on,
      at: k.posted_at,
      amount: parseExactCentavos(k.amount_centavos),
      reversesId: k.reverses_credit_id,
      method: null,
      fundLocation: null,
      split: null,
    })),
  ]
  for (const e of entries) {
    if (e.amount <= 0n) throw new RangeError(`Invalid amount on ${e.code}`)
  }
  return {
    entries,
    members: new Map(
      members.map((m) => [
        m.id,
        { id: m.id, code: m.member_code, name: m.full_name, status: m.status },
      ]),
    ),
  }
}
