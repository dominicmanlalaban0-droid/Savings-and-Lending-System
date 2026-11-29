/**
 * S35 savings figures cross-checked against the SAVINGS_TABLES fixture. Every expectation below
 * is hand-computed (centavos) from the fixture comment in test-fixtures.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  annualRows,
  historyRows,
  loadSavingsData,
  monthlyRows,
  totalsByMember,
  type PeriodRow,
} from './savings-data'
import { SAVINGS_TABLES, fakeSupabase } from './test-fixtures'

const load = (q: Parameters<typeof loadSavingsData>[1] = {}) => {
  const fake = fakeSupabase(SAVINGS_TABLES)
  return { fake, data: loadSavingsData(fake.getClient, q) }
}

const pick = (r: PeriodRow) => [r.period, r.contributions, r.withdrawals, r.net, r.credits]

describe('loadSavingsData', () => {
  it('reads verified rows only, page by page, with member / through filters', async () => {
    const { fake, data } = load({ memberId: 'mem-ana', through: '2026-03-31' })
    const { entries } = await data
    expect(fake.opsOf('contribution_details')[0]).toEqual([
      ['eq', 'status', 'verified'],
      ['eq', 'member_id', 'mem-ana'],
      ['lte', 'txn_date', '2026-03-31'],
      ['order', 'id', { ascending: true }],
      ['range', 0, 999],
    ])
    expect(fake.opsOf('profit_share_credits')[0]).toContainEqual(['lte', 'posted_on', '2026-03-31'])
    expect(fake.opsOf('withdrawal_allocations')[0]).toContainEqual(['eq', 'member_id', 'mem-ana'])
    expect(entries.map((e) => e.code).sort()).toEqual([
      'CT-000001',
      'CT-000002',
      'CT-000004',
      'PSC-000001',
    ])
  })

  it('never includes the pending contribution, and a withdrawal reversal carries the original split', async () => {
    const { entries } = await load().data
    expect(entries.find((e) => e.code === 'CT-000006')).toBeUndefined()
    expect(entries.find((e) => e.code === 'CT-000008')?.split).toEqual({
      credits: 20000n,
      other: 0n,
      eligible: 10000n,
    })
  })
})

describe('totalsByMember (Total Contributions)', () => {
  it('all-time: separate D9/D23/D25 totals with reversals netted', async () => {
    const { entries } = await load().data
    const t = totalsByMember(entries, null)
    // Ana: contributions 1000 + 500 − 500 = 1000.00; withdrawals 300 − 300 = 0; credits 200.00;
    // savings 1000 − 0 + 200 = 1200.00; eligible 1000 − 100 + 100 = 1000.00; credits left 200.00.
    expect(t.get('mem-ana')).toEqual({
      contributions: 100000n,
      withdrawals: 0n,
      credits: 20000n,
      savings: 120000n,
      eligible: 100000n,
      creditBalance: 20000n,
    })
    // Ben: 100 + 300 = 400.00; credit 50 − 50 = 0.
    expect(t.get('mem-ben')).toEqual({
      contributions: 40000n,
      withdrawals: 0n,
      credits: 0n,
      savings: 40000n,
      eligible: 40000n,
      creditBalance: 0n,
    })
    expect(t.has('mem-carlo')).toBe(false)
  })

  it('as of 31 Mar 2026: later reversals are not yet applied; savings = eligible + credits', async () => {
    const { entries } = await load().data
    const t = totalsByMember(entries, '2026-03-31')
    // Ana: 1500.00 in; withdrew 300.00 (200 credits + 100 eligible).
    expect(t.get('mem-ana')).toEqual({
      contributions: 150000n,
      withdrawals: 30000n,
      credits: 20000n,
      savings: 140000n,
      eligible: 140000n,
      creditBalance: 0n,
    })
    expect(t.get('mem-ben')).toEqual({
      contributions: 40000n,
      withdrawals: 0n,
      credits: 5000n,
      savings: 45000n,
      eligible: 40000n,
      creditBalance: 5000n,
    })
    for (const v of t.values()) expect(v.savings).toBe(v.eligible + v.creditBalance)
  })
})

describe('historyRows (Individual Contribution History)', () => {
  it('lists each row with type, status, D25 split and running balance', async () => {
    const { entries } = await load({ memberId: 'mem-ana' }).data
    const rows = historyRows(entries, null, null)
    expect(
      rows.map((r) => [
        r.code,
        r.type,
        r.status,
        r.amount,
        r.fromCredits,
        r.fromEligible,
        r.balance,
      ]),
    ).toEqual([
      ['CT-000001', 'Contribution', 'Verified', 100000n, null, null, 100000n],
      ['CT-000002', 'Contribution', 'Reversed by CT-000005', 50000n, null, null, 150000n],
      ['PSC-000001', 'Profit-sharing credit', 'Posted', 20000n, null, null, 170000n],
      ['CT-000004', 'Withdrawal', 'Reversed by CT-000008', -30000n, 20000n, 10000n, 140000n],
      ['CT-000005', 'Contribution reversal', 'Reversal of CT-000002', -50000n, null, null, 90000n],
      [
        'CT-000008',
        'Withdrawal reversal',
        'Reversal of CT-000004',
        30000n,
        -20000n,
        -10000n,
        120000n,
      ],
    ])
    expect(rows[1]).toMatchObject({ method: 'bank_transfer', fundLocation: 'Fake Bank' })
    // Final running balance equals the all-time current savings.
    expect(rows.at(-1)?.balance).toBe(120000n)
  })

  it('a date range starts with the opening balance; the balance stays continuous', async () => {
    const { entries } = await load({ memberId: 'mem-ana' }).data
    const rows = historyRows(entries, '2026-03-01', '2026-04-30')
    expect(rows.map((r) => [r.type, r.amount, r.balance])).toEqual([
      ['Opening balance', null, 150000n],
      ['Profit-sharing credit', 20000n, 170000n],
      ['Withdrawal', -30000n, 140000n],
      ['Contribution reversal', -50000n, 90000n],
    ])
  })
})

describe('monthlyRows / annualRows', () => {
  it('monthly 2026: verified per month, reversals in their booking month, pending excluded', async () => {
    const { entries } = await load().data
    const rows = monthlyRows(entries, 2026)
    expect(rows).toHaveLength(12)
    expect(rows.slice(0, 6).map(pick)).toEqual([
      ['Jan 2026', 100000n, 0n, 100000n, 0n],
      ['Feb 2026', 80000n, 0n, 80000n, 0n],
      ['Mar 2026', 0n, 30000n, -30000n, 25000n],
      ['Apr 2026', -50000n, 0n, -50000n, 0n],
      ['May 2026', 0n, 0n, 0n, 0n],
      ['Jun 2026', 0n, -30000n, 30000n, -5000n],
    ])
  })

  it('annual 2025–2026, totals and per-member breakdown that sums to the same figures', async () => {
    const { entries, members } = await load().data
    expect(annualRows(entries, 2025, 2026, false, members).map(pick)).toEqual([
      ['2025', 10000n, 0n, 10000n, 0n],
      ['2026', 130000n, 0n, 130000n, 20000n],
    ])
    const per = annualRows(entries, 2025, 2026, true, members)
    expect(per.map((r) => [r.period, r.memberLabel, r.contributions, r.net, r.credits])).toEqual([
      ['2025', 'M-000002 · Fake Ben Cruz', 10000n, 10000n, 0n],
      ['2026', 'M-000001 · Fake Ana Reyes', 100000n, 100000n, 20000n],
      ['2026', 'M-000002 · Fake Ben Cruz', 30000n, 30000n, 0n],
    ])
  })
})
