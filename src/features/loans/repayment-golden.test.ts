import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatR, parseRatePercent, replay, type LoanEvent } from '@/lib/loans'
import { centavos } from '@/lib/money'

/**
 * Cross-check (S23): the SQL golden replay in supabase/tests/17_loan_repayments.test.sql
 * hard-codes its expectations in a `golden:begin … golden:end` VALUES block. This test parses
 * that block and asserts it equals BOTH the fixture file docs/fixtures/loan-golden.json and the
 * TypeScript engine (src/lib/loans replay) — so SQL, TS and the independent reference agree.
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
const sql = readFileSync(resolve(root, 'supabase/tests/17_loan_repayments.test.sql'), 'utf8')

type SqlRow = { fixture: string; seq: number } & GoldenEvent

function sqlRows(): SqlRow[] {
  const start = sql.indexOf('-- golden:begin')
  const end = sql.indexOf('-- golden:end')
  if (start < 0 || end < start) throw new Error('golden block not found in the pgTAP file')
  const block = sql.slice(start, end)
  const re =
    /\('(F\d)', (\d+), '(\d{4}-\d{2}-\d{2})', (\d+), (\d+), (\d+), (\d+), (\d+), (\d+), (-?\d+), (\d+)\)/g
  return [...block.matchAll(re)].map((m) => ({
    fixture: m[1] as string,
    seq: Number(m[2]),
    date: m[3] as string,
    payment: Number(m[4]),
    interest_posted: Number(m[5]),
    interest_paid: Number(m[6]),
    principal_paid: Number(m[7]),
    unpaid_interest: Number(m[8]),
    principal_after: Number(m[9]),
    carry: `${m[10]}/${m[11]}`,
  }))
}

const byName = (prefix: string) => {
  const f = fixtures.find((x) => x.name.startsWith(prefix))
  if (!f) throw new Error(`fixture ${prefix} missing`)
  return f
}

describe('SQL golden replay expectations = fixtures = TS engine', () => {
  const rows = sqlRows()

  it('the pgTAP block covers every event of F1, F2 and F3', () => {
    expect(rows.filter((r) => r.fixture === 'F1')).toHaveLength(byName('F1').events.length)
    expect(rows.filter((r) => r.fixture === 'F2')).toHaveLength(byName('F2').events.length)
    expect(rows.filter((r) => r.fixture === 'F3')).toHaveLength(byName('F3').events.length)
  })

  it.each(['F1', 'F2', 'F3'])('%s: SQL expectations equal the fixture file exactly', (name) => {
    const expected = byName(name).events
    const actual = rows
      .filter((r) => r.fixture === name)
      .sort((a, b) => a.seq - b.seq)
      .map(({ fixture, seq, ...event }) => {
        void fixture
        void seq
        return event
      })
    expect(actual).toEqual(
      expected.map(
        ({
          date,
          payment,
          interest_posted,
          interest_paid,
          principal_paid,
          unpaid_interest,
          principal_after,
          carry,
        }) => ({
          date,
          payment,
          interest_posted,
          interest_paid,
          principal_paid,
          unpaid_interest,
          principal_after,
          carry,
        }),
      ),
    )
  })

  it.each(['F1', 'F2', 'F3'])('%s: the TS engine computes the same sequence', (name) => {
    const f = byName(name)
    const sqlEvents = rows.filter((r) => r.fixture === name).sort((a, b) => a.seq - b.seq)
    const events: LoanEvent[] = sqlEvents.map((e) =>
      e.payment === 0
        ? { type: 'posting', date: e.date }
        : { type: 'payment', date: e.date, amount: centavos(e.payment) },
    )
    const { rows: out } = replay(f.release, centavos(f.principal), events, {
      rate: parseRatePercent(f.monthly_rate_percent),
    })
    out.forEach((row, i) => {
      const e = sqlEvents[i] as SqlRow
      expect(
        {
          interest_posted: row.interestPosted,
          interest_paid: row.interestPaid,
          principal_paid: row.principalPaid,
          unpaid_interest: row.unpaidInterest,
          principal_after: row.principalAfter,
          carry: formatR(row.carry),
        },
        `${name} event ${i + 1}`,
      ).toEqual({
        interest_posted: e.interest_posted,
        interest_paid: e.interest_paid,
        principal_paid: e.principal_paid,
        unpaid_interest: e.unpaid_interest,
        principal_after: e.principal_after,
        carry: e.carry,
      })
    })
  })

  it('the payoffs the SQL test posts (F2 433,329 and F3 343,903) clear the loans in the engine', () => {
    for (const [name, payoff] of [
      ['F2', 433329],
      ['F3', 343903],
    ] as const) {
      const f = byName(name)
      const sqlEvents = rows.filter((r) => r.fixture === name).sort((a, b) => a.seq - b.seq)
      const last = sqlEvents.at(-1) as SqlRow
      const events: LoanEvent[] = [
        ...sqlEvents
          .filter((e) => e.payment > 0)
          .map((e) => ({ type: 'payment' as const, date: e.date, amount: centavos(e.payment) })),
        { type: 'payment', date: last.date, amount: centavos(payoff) },
      ]
      const { state, rows: out } = replay(f.release, centavos(f.principal), events, {
        rate: parseRatePercent(f.monthly_rate_percent),
      })
      expect(state.principal).toBe(0)
      expect(state.unpaidInterest).toBe(0)
      expect(formatR(state.carry)).toBe(last.carry)
      expect(out.at(-1)?.interestPosted).toBe(last.interest_posted)
    }
  })
})
