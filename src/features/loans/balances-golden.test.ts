import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openLoan, parseRatePercent, postInterest, postPayment, quote } from '@/lib/loans'
import { centavos } from '@/lib/money'

/**
 * Cross-check (S24): supabase/tests/18_loan_balances.test.sql asserts that the SQL
 * `loan_quote()` returns, at every checkpoint of the golden fixtures F1 / F2, the values in its
 * `quote:begin … quote:end` block. This test parses that block and recomputes every row with the
 * TS engine (`src/lib/loans`: replay the fixture's payments from docs/fixtures/loan-golden.json,
 * then `quote()`), so SQL loan_quote() = TS quote() on the same inputs.
 */
interface GoldenEvent {
  date: string
  payment: number
}
interface Golden {
  name: string
  principal: number
  monthly_rate_percent: string
  release: string
  events: GoldenEvent[]
}

const root = process.cwd()
const fixtures = JSON.parse(
  readFileSync(resolve(root, 'docs/fixtures/loan-golden.json'), 'utf8'),
) as Golden[]
const sql = readFileSync(resolve(root, 'supabase/tests/18_loan_balances.test.sql'), 'utf8')

type Checkpoint = {
  fixture: string
  afterSeq: number
  asOf: string
  accrued: number
  unpaidTotal: number
  principal: number
  payoff: number
}

function checkpoints(): Checkpoint[] {
  const start = sql.indexOf('-- quote:begin')
  const end = sql.indexOf('-- quote:end')
  if (start < 0 || end < start) throw new Error('quote block not found in the pgTAP file')
  const re = /\('(F\d)', (\d+), '(\d{4}-\d{2}-\d{2})', (\d+), (\d+), (\d+), (\d+)\)/g
  return [...sql.slice(start, end).matchAll(re)].map((m) => ({
    fixture: m[1] as string,
    afterSeq: Number(m[2]),
    asOf: m[3] as string,
    accrued: Number(m[4]),
    unpaidTotal: Number(m[5]),
    principal: Number(m[6]),
    payoff: Number(m[7]),
  }))
}

function sqlPayments(fixture: string): GoldenEvent[] {
  const re = new RegExp(`\\('${fixture}', (\\d+), '(\\d{4}-\\d{2}-\\d{2})', (\\d+)\\)`, 'g')
  const block = sql.slice(
    sql.indexOf('insert into _pay values'),
    sql.indexOf('create temporary table _got'),
  )
  return [...block.matchAll(re)]
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((m) => ({ date: m[2] as string, payment: Number(m[3]) }))
}

const byName = (prefix: string) => {
  const f = fixtures.find((x) => x.name.startsWith(prefix))
  if (!f) throw new Error(`fixture ${prefix} missing`)
  return f
}

describe('SQL loan_quote() checkpoints = TS engine quote()', () => {
  const rows = checkpoints()

  it('the pgTAP block has F1 and F2 checkpoints (incl. both fixture payoff quotes)', () => {
    expect(rows.filter((r) => r.fixture === 'F1').length).toBeGreaterThanOrEqual(5)
    expect(rows.filter((r) => r.fixture === 'F2').length).toBeGreaterThanOrEqual(5)
    expect(rows).toContainEqual(
      expect.objectContaining({ fixture: 'F2', asOf: '2028-06-01', payoff: 433329 }),
    )
  })

  it.each(['F1', 'F2'])('%s: the SQL replay posts exactly the fixture payments', (name) => {
    expect(sqlPayments(name)).toEqual(
      byName(name)
        .events.filter((e) => e.payment > 0)
        .map(({ date, payment }) => ({ date, payment })),
    )
  })

  it.each(['F1', 'F2'])('%s: every checkpoint equals quote() on the replayed state', (name) => {
    const f = byName(name)
    const rate = parseRatePercent(f.monthly_rate_percent)
    const payments = f.events.filter((e) => e.payment > 0)
    for (const cp of rows.filter((r) => r.fixture === name)) {
      let state = openLoan(f.release, centavos(f.principal))
      for (const e of payments.slice(0, cp.afterSeq)) {
        state = postPayment(state, e.date, centavos(e.payment), rate).newState
      }
      const q = quote(state, cp.asOf, rate)
      const accrued = postInterest(state, cp.asOf, rate).interestPosted
      expect(
        {
          accrued,
          unpaidTotal: q.interestDue,
          principal: q.principal,
          payoff: q.payoff,
        },
        `${name} after #${cp.afterSeq} on ${cp.asOf}`,
      ).toEqual({
        accrued: cp.accrued,
        unpaidTotal: cp.unpaidTotal,
        principal: cp.principal,
        payoff: cp.payoff,
      })
      // Paid interest never counted as unpaid: due = posted unpaid + newly accrued.
      expect(BigInt(q.interestDue)).toBe(BigInt(state.unpaidInterest) + BigInt(accrued))
    }
  })

  it('F2: the 2028-06-01 checkpoint equals the fixture payoff_quote', () => {
    const last = byName('F2').events.at(-1) as GoldenEvent & { payoff_quote?: number }
    const cp = rows.find((r) => r.fixture === 'F2' && r.asOf === last.date)
    expect(cp?.payoff).toBe(last.payoff_quote)
  })
})
