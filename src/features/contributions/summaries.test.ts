import { describe, expect, it, vi } from 'vitest'
import { centavos, formatPHP } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import type { Contribution } from './contributions'
import {
  fetchMemberTotals,
  fetchMemberTotalsById,
  fetchMyTotals,
  formatExactPHP,
  MEMBER_TOTALS_COLUMNS,
  monthlySummary,
  summaryYears,
  toMemberTotals,
  totalsOf,
  type MemberTotalsRow,
} from './summaries'

type Row = Pick<Contribution, 'amount' | 'kind' | 'status' | 'txnDate'>
const row = (
  txnDate: string,
  amount: number,
  kind: Row['kind'] = 'contribution',
  status: Row['status'] = 'verified',
): Row => ({ txnDate, amount: centavos(amount), kind, status })

const TOTALS_ROW: MemberTotalsRow = {
  member_id: 'm-1',
  member_code: 'M-000001',
  member_name: 'Fake Ana Reyes',
  total_contributions_centavos: '150000',
  total_withdrawals_centavos: '25000',
  total_savings_centavos: '125000',
  verified_count: 3,
  pending_count: 1,
}

describe('formatExactPHP', () => {
  it('matches formatPHP inside the safe range', () => {
    for (const v of [0, 1, 99, 100, 123456, -123456, -50]) {
      expect(formatExactPHP(BigInt(v))).toBe(formatPHP(centavos(v)))
    }
  })

  it('formats aggregates beyond 2^53 exactly', () => {
    expect(formatExactPHP(12345678901234567891n)).toBe('₱123,456,789,012,345,678.91')
    expect(formatExactPHP(-9007199254740993n)).toBe('-₱90,071,992,547,409.93')
  })
})

describe('toMemberTotals', () => {
  it('parses exact text sums to bigint (no Number())', () => {
    const t = toMemberTotals({ ...TOTALS_ROW, total_contributions_centavos: '9007199254740993' })
    expect(t.totalContributions).toBe(9007199254740993n)
    expect(t.totalWithdrawals).toBe(25000n)
    expect(t.totalSavings).toBe(125000n)
    expect(t.pendingCount).toBe(1)
  })

  it('treats null sums as zero and rejects malformed values', () => {
    const t = toMemberTotals({
      ...TOTALS_ROW,
      total_contributions_centavos: null,
      total_withdrawals_centavos: null,
      total_savings_centavos: null,
    })
    expect([t.totalContributions, t.totalWithdrawals, t.totalSavings]).toEqual([0n, 0n, 0n])
    expect(() => toMemberTotals({ ...TOTALS_ROW, total_savings_centavos: '1.5' })).toThrow()
  })

  it('selects every money column as ::text', () => {
    for (const col of [
      'total_contributions_centavos',
      'total_withdrawals_centavos',
      'total_savings_centavos',
    ]) {
      expect(MEMBER_TOTALS_COLUMNS).toContain(`${col}::text`)
    }
  })
})

describe('totals fetchers', () => {
  function fake(data: unknown) {
    const maybeSingle = vi.fn(async () => ({ data, error: null }))
    const eq = vi.fn(() => ({ maybeSingle }))
    const order = vi.fn(async () => ({ data: [data], error: null }))
    const select = vi.fn(() => ({ eq, maybeSingle, order }))
    const from = vi.fn(() => ({ select }))
    return {
      from,
      select,
      eq,
      maybeSingle,
      order,
      client: { from } as unknown as TypedSupabaseClient,
    }
  }

  it('admin list and by-id read member_contribution_totals', async () => {
    const f = fake(TOTALS_ROW)
    await expect(fetchMemberTotals(f.client)).resolves.toHaveLength(1)
    expect(f.from).toHaveBeenCalledWith('member_contribution_totals')
    expect(f.select).toHaveBeenCalledWith(MEMBER_TOTALS_COLUMNS)
    const one = await fetchMemberTotalsById(f.client, 'm-1')
    expect(f.eq).toHaveBeenCalledWith('member_id', 'm-1')
    expect(one?.totalSavings).toBe(125000n)
  })

  it('member totals send no id filter (RLS isolates) and null → no row', async () => {
    const f = fake(TOTALS_ROW)
    await expect(fetchMyTotals(f.client)).resolves.toMatchObject({ totalContributions: 150000n })
    expect(f.eq).not.toHaveBeenCalled()
    await expect(fetchMyTotals(fake(null).client)).resolves.toBeNull()
  })
})

describe('totalsOf / monthlySummary (verified only, bigint)', () => {
  const mixed: Row[] = [
    row('2026-01-31', 100_00),
    row('2026-02-01', 200_00),
    row('2026-02-15', 50_00, 'withdrawal'),
    row('2026-02-20', 999_99, 'contribution', 'pending'),
    row('2026-03-01', 777_77, 'contribution', 'rejected'),
    row('2026-03-02', 10_00, 'withdrawal', 'pending'),
    row('2025-12-31', 300_00),
    row('2027-01-01', 400_00),
  ]

  it('pending and rejected amounts never reach the totals', () => {
    expect(totalsOf(mixed)).toEqual({
      totalContributions: 1000_00n,
      totalWithdrawals: 50_00n,
      totalSavings: 950_00n,
    })
    const onlyPending = mixed.filter((r) => r.status !== 'verified')
    expect(totalsOf(onlyPending)).toEqual({
      totalContributions: 0n,
      totalWithdrawals: 0n,
      totalSavings: 0n,
    })
  })

  it('groups by calendar month: boundaries, withdrawals subtract, empty months zero', () => {
    const months = monthlySummary(mixed, 2026)
    expect(months).toHaveLength(12)
    expect(months[0]).toMatchObject({
      label: 'Jan',
      contributions: 100_00n,
      withdrawals: 0n,
      savings: 100_00n,
    })
    expect(months[1]).toMatchObject({
      label: 'Feb',
      contributions: 200_00n,
      withdrawals: 50_00n,
      savings: 150_00n,
    })
    // March has only pending/rejected rows; every other month is empty.
    for (const m of months.slice(2)) {
      expect([m.contributions, m.withdrawals, m.savings]).toEqual([0n, 0n, 0n])
    }
    // Year boundaries: Dec 31 belongs to 2025, Jan 1 to 2027.
    expect(monthlySummary(mixed, 2025)[11]!.contributions).toBe(300_00n)
    expect(monthlySummary(mixed, 2027)[0]!.contributions).toBe(400_00n)
    expect(monthlySummary(mixed, 2024).every((m) => m.contributions === 0n)).toBe(true)
  })

  it('can go negative for a month with more withdrawals than contributions', () => {
    const months = monthlySummary(
      [row('2026-05-10', 10_00), row('2026-05-11', 30_00, 'withdrawal')],
      2026,
    )
    expect(months[4]!.savings).toBe(-20_00n)
  })

  it('sums beyond 2^53 exactly', () => {
    const big = Array.from({ length: 200 }, () => row('2026-06-01', 100_000_000_000_000))
    expect(monthlySummary(big, 2026)[5]!.contributions).toBe(20_000_000_000_000_000n)
  })

  it('S18: a reversed original and its reversal net to zero (totals and monthly)', () => {
    type RRow = Row & { reversesId?: string | null }
    const rows: RRow[] = [
      row('2026-01-10', 100_00), // stays
      row('2026-01-11', 40_00), // reversed in March
      { ...row('2026-03-05', 40_00), reversesId: 'orig-1' },
      row('2026-02-01', 30_00, 'withdrawal'), // reversed in February
      { ...row('2026-02-02', 30_00, 'withdrawal'), reversesId: 'orig-2' },
      // A pending "reversal" can never count (the DB only creates verified ones anyway).
      { ...row('2026-03-06', 99_00, 'contribution', 'pending'), reversesId: 'orig-3' },
    ]
    expect(totalsOf(rows)).toEqual({
      totalContributions: 100_00n,
      totalWithdrawals: 0n,
      totalSavings: 100_00n,
    })
    const months = monthlySummary(rows, 2026)
    expect(months[0]).toMatchObject({ contributions: 140_00n, withdrawals: 0n, savings: 140_00n })
    expect(months[1]).toMatchObject({ contributions: 0n, withdrawals: 0n, savings: 0n })
    expect(months[2]).toMatchObject({ contributions: -40_00n, withdrawals: 0n, savings: -40_00n })
    const year = months.reduce((s, m) => s + m.savings, 0n)
    expect(year).toBe(100_00n)
  })

  it('summaryYears lists verified years plus the current year, newest first', () => {
    expect(summaryYears(mixed, 2026)).toEqual([2027, 2026, 2025])
    expect(summaryYears([], 2030)).toEqual([2030])
  })
})
