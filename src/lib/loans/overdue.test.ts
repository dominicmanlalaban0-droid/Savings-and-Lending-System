import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { centavos } from '@/lib/money'
import { parseRatePercent, replay, type LoanEvent } from './interest'
import { interestObligation } from './overdue'

/**
 * Cross-check (S25): supabase/tests/19_loan_overdue.test.sql asserts that the SQL
 * `loan_interest_obligation()` returns, on the golden F1 / F2 paths, the values in its
 * `obligation:begin … obligation:end` block. This test parses that block (and the fixture
 * payments in `payments:begin … payments:end`) and recomputes each value with the TS engine, so
 * SQL obligation = TS interestObligation() on the same inputs.
 */
interface Golden {
  name: string
  principal: number
  monthly_rate_percent: string
  release: string
}

const root = process.cwd()
const fixtures = JSON.parse(
  readFileSync(resolve(root, 'docs/fixtures/loan-golden.json'), 'utf8'),
) as Golden[]
const sql = readFileSync(resolve(root, 'supabase/tests/19_loan_overdue.test.sql'), 'utf8')

const block = (name: string) => {
  const start = sql.indexOf(`-- ${name}:begin`)
  const end = sql.indexOf(`-- ${name}:end`)
  if (start < 0 || end < start) throw new Error(`${name} block not found in the pgTAP file`)
  return sql.slice(start, end)
}

const checkpoints = [
  ...block('obligation').matchAll(/\('(F\d)', '(\d{4}-\d{2}-\d{2})', (\d+)\)/g),
].map((m) => ({ fixture: m[1] as string, asOf: m[2] as string, obligation: Number(m[3]) }))

function payments(fixture: string): LoanEvent[] {
  const re = new RegExp(`\\('${fixture}', (\\d+), '(\\d{4}-\\d{2}-\\d{2})', (\\d+)\\)`, 'g')
  return [...block('payments').matchAll(re)]
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((m) => ({ type: 'payment', date: m[2] as string, amount: centavos(Number(m[3])) }))
}

const fixture = (prefix: string) => {
  const f = fixtures.find((x) => x.name.startsWith(prefix))
  if (!f) throw new Error(`fixture ${prefix} missing`)
  return f
}

const obligationOf = (prefix: string, asOf: string) => {
  const f = fixture(prefix)
  return interestObligation(f.release, centavos(f.principal), payments(prefix), asOf, {
    rate: parseRatePercent(f.monthly_rate_percent),
  })
}

describe('SQL loan_interest_obligation() = TS interestObligation()', () => {
  it('the pgTAP block has F1 and F2 checkpoints and the fixture payments', () => {
    expect(checkpoints.filter((c) => c.fixture === 'F1').length).toBeGreaterThanOrEqual(8)
    expect(checkpoints.filter((c) => c.fixture === 'F2').length).toBeGreaterThanOrEqual(5)
    expect(payments('F1')).toHaveLength(4)
    expect(payments('F2')).toHaveLength(3)
  })

  it.each(checkpoints.map((c) => [`${c.fixture} ${c.asOf}`, c] as const))('%s', (_label, c) => {
    expect(obligationOf(c.fixture, c.asOf)).toBe(c.obligation)
  })
})

describe('interestObligation()', () => {
  it('hard-coded F1 values (reminders 02-15 … 05-15) match the SQL test expectations', () => {
    expect(obligationOf('F1', '2026-02-15')).toBe(52419)
    expect(obligationOf('F1', '2026-03-15')).toBe(92978)
    expect(obligationOf('F1', '2026-04-15')).toBe(123033)
    expect(obligationOf('F1', '2026-05-15')).toBe(151997)
  })

  it('is 0 on or before the release date', () => {
    expect(obligationOf('F1', '2026-01-15')).toBe(0)
    expect(obligationOf('F1', '2026-01-01')).toBe(0)
  })

  it('ignores events dated on or after the as-of date', () => {
    const f = fixture('F1')
    const terms = { rate: parseRatePercent(f.monthly_rate_percent) }
    const none = interestObligation(f.release, centavos(f.principal), [], '2026-03-15', terms)
    // Without the 02-15 payment the full principal accrues for two calendar-month fractions.
    expect(none).toBe(100000)
    const onDate = interestObligation(
      f.release,
      centavos(f.principal),
      payments('F1').slice(0, 1),
      '2026-02-15',
      terms,
    )
    expect(onDate).toBe(52419)
  })

  it('equals the Σ of interest posted by the full replay at the final payment (carry-consistent)', () => {
    const f = fixture('F1')
    const terms = { rate: parseRatePercent(f.monthly_rate_percent) }
    const { rows } = replay(f.release, centavos(f.principal), payments('F1'), terms)
    const posted = rows.reduce((s, r) => s + r.interestPosted, 0)
    expect(obligationOf('F1', '2026-05-20')).toBe(posted)
    expect(posted).toBe(156740)
  })

  it('also follows a principal path with posting-only events', () => {
    const f = fixture('F2')
    const terms = { rate: parseRatePercent(f.monthly_rate_percent) }
    const events: LoanEvent[] = [...payments('F2'), { type: 'posting', date: '2028-06-01' }]
    expect(interestObligation(f.release, centavos(f.principal), events, '2028-06-01', terms)).toBe(
      93329,
    )
  })
})
