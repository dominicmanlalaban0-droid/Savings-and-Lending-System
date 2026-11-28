import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { centavos } from '@/lib/money'
import { parseRatePercent, replay, type LoanEvent } from './interest'
import { formatR } from './rational'

/**
 * Golden fixtures computed by the independent exact-fraction reference
 * `docs/fixtures/loan-golden-reference.py` (default convention). A zero `payment` there is an
 * interest posting without payment (statement) and carries a `payoff_quote`.
 */
interface GoldenEvent {
  date: string
  payment: number
  interest_posted: number
  interest_paid: number
  principal_paid: number
  unpaid_interest: number
  principal_after: number
  carry: string
  payoff_quote?: number
}
interface Golden {
  name: string
  principal: number
  monthly_rate_percent: string
  release: string
  events: GoldenEvent[]
}

const fixtures = JSON.parse(
  readFileSync(resolve(process.cwd(), 'docs/fixtures/loan-golden.json'), 'utf8'),
) as Golden[]

describe('golden fixtures (docs/fixtures/loan-golden.json)', () => {
  it('contains F1, F2 and F3', () => {
    expect(fixtures.map((f) => f.name.slice(0, 2))).toEqual(['F1', 'F2', 'F3'])
  })

  it.each(fixtures.map((f) => [f.name, f] as const))('%s replays exactly', (_name, f) => {
    const events: LoanEvent[] = f.events.map((e) =>
      e.payment === 0
        ? { type: 'posting', date: e.date }
        : { type: 'payment', date: e.date, amount: centavos(e.payment) },
    )
    const { rows, state } = replay(f.release, centavos(f.principal), events, {
      rate: parseRatePercent(f.monthly_rate_percent),
    })
    expect(rows).toHaveLength(f.events.length)
    rows.forEach((row, i) => {
      const e = f.events[i] as GoldenEvent
      const actual: GoldenEvent = {
        date: row.date,
        payment: row.payment,
        interest_posted: row.interestPosted,
        interest_paid: row.interestPaid,
        principal_paid: row.principalPaid,
        unpaid_interest: row.unpaidInterest,
        principal_after: row.principalAfter,
        carry: formatR(row.carry),
      }
      // payoff_quote = principal + unpaid interest after posting on that date (= quote before).
      if (e.payoff_quote !== undefined) actual.payoff_quote = row.payoffBefore
      expect(actual, `${f.name} event ${i + 1}`).toEqual(e)
    })
    const last = f.events.at(-1) as GoldenEvent
    expect(state.principal).toBe(last.principal_after)
    expect(state.unpaidInterest).toBe(last.unpaid_interest)
    expect(formatR(state.carry)).toBe(last.carry)
  })

  it('F1 ends Fully Paid with the exact payoff amount', () => {
    const f = fixtures[0] as Golden
    const { state } = replay(
      f.release,
      centavos(f.principal),
      f.events.map((e) => ({ type: 'payment', date: e.date, amount: centavos(e.payment) })),
      { rate: parseRatePercent(f.monthly_rate_percent) },
    )
    expect(state.principal).toBe(0)
    expect(state.unpaidInterest).toBe(0)
  })
})
