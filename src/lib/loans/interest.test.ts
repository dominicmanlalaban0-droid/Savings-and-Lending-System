import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { centavos, type Centavos } from '@/lib/money'
import {
  accrueExact,
  isFullyPaid,
  openLoan,
  OverpaymentError,
  parseRateDecimal,
  parseRatePercent,
  postInterest,
  postPayment,
  quote,
  replay,
  type LoanState,
} from './interest'
import { formatR, parseR, rational, ZERO } from './rational'
import { reminderDueDates } from './reminders'

const c = (n: number): Centavos => centavos(n)
const FIVE = parseRatePercent('5')

describe('rates', () => {
  it('parses decimal and percent strings exactly', () => {
    expect(parseRateDecimal('0.05')).toEqual(rational(1n, 20n))
    expect(parseRatePercent('5.0000')).toEqual(rational(1n, 20n))
    expect(parseRatePercent('2.5')).toEqual(rational(1n, 40n))
    expect(parseRatePercent('0.0001')).toEqual(rational(1n, 1_000_000n))
  })
  it.each(['-1', '1e2', '', 'abc', '1.2.3', '.5'])('rejects %o', (s) => {
    expect(() => parseRatePercent(s)).toThrow(RangeError)
  })
  it('rejects a negative rational rate', () => {
    expect(() => accrueExact(c(100), rational(-1n, 20n), '2026-01-01', '2026-01-02')).toThrow(
      /negative/,
    )
  })
})

describe('accrueExact', () => {
  const P = c(1_000_000)
  it('actual_days_in_month (default): rate ÷ days in each day’s month (worked example)', () => {
    const x = accrueExact(P, FIVE, '2026-01-15', '2026-02-15')
    expect(formatR(x)).toBe('1625000/31') // 52,419 + 11/31
    expect(x).toEqual(accrueExact(P, FIVE, '2026-01-15', '2026-02-15', 'actual_days_in_month'))
  })
  it('actual_365: rate × 12 ÷ 365 per day (worked example)', () => {
    expect(accrueExact(P, FIVE, '2026-01-15', '2026-02-15', 'actual_365')).toEqual(
      rational(18_600_000n, 365n),
    )
  })
  it('thirty_day: rate ÷ 30 per day (worked example)', () => {
    expect(accrueExact(P, FIVE, '2026-01-15', '2026-02-15', 'thirty_day')).toEqual(
      rational(1_550_000n, 30n),
    )
  })
  it('counts [from, to): one day accrues the from-day only', () => {
    expect(accrueExact(c(2_800), FIVE, '2026-02-10', '2026-02-11')).toEqual(rational(5n))
    expect(accrueExact(c(2_900), FIVE, '2028-02-29', '2028-03-01')).toEqual(rational(5n))
    expect(accrueExact(c(3_100), FIVE, '2026-01-31', '2026-02-01')).toEqual(rational(5n))
  })
  it('uses the leap-February day count', () => {
    expect(accrueExact(P, FIVE, '2028-02-01', '2028-03-01')).toEqual(rational(50_000n))
    expect(accrueExact(P, FIVE, '2028-02-01', '2028-02-02')).toEqual(rational(50_000n, 29n))
  })
  it('from == to → 0; from > to throws', () => {
    expect(accrueExact(P, FIVE, '2026-03-01', '2026-03-01')).toEqual(ZERO)
    expect(() => accrueExact(P, FIVE, '2026-03-02', '2026-03-01')).toThrow(/reversed/)
  })
  it('rejects unknown conventions', () => {
    expect(() =>
      accrueExact(P, FIVE, '2026-03-01', '2026-03-02', 'banker' as 'actual_365'),
    ).toThrow(/convention/)
  })
})

describe('postPayment', () => {
  const start = openLoan('2026-01-15', c(1_000_000))

  it('posts rounded interest, carries the residual, pays interest first', () => {
    const r = postPayment(start, '2026-02-15', c(200_000), FIVE)
    expect(r.interestPosted).toBe(52_419)
    expect(r.interestPaid).toBe(52_419)
    expect(r.principalPaid).toBe(147_581)
    expect(r.newState).toEqual({
      principal: 852_419,
      unpaidInterest: 0,
      carry: parseR('11/31'),
      accruedFrom: '2026-02-15',
    })
  })

  it('a payment below the interest leaves unpaid interest and principal untouched', () => {
    const r = postPayment(start, '2026-02-15', c(10_000), FIVE)
    expect(r.interestPaid).toBe(10_000)
    expect(r.principalPaid).toBe(0)
    expect(r.newState.unpaidInterest).toBe(42_419)
    expect(r.newState.principal).toBe(1_000_000)
  })

  it('unpaid interest never earns interest (D17)', () => {
    const owing = postPayment(start, '2026-02-15', c(1), FIVE).newState
    const fresh: LoanState = { ...owing, unpaidInterest: c(0) }
    expect(postInterest(owing, '2026-03-15', FIVE).interestPosted).toBe(
      postInterest(fresh, '2026-03-15', FIVE).interestPosted,
    )
  })

  it('interest after a payment accrues on the new principal', () => {
    const paid = postPayment(start, '2026-02-15', c(200_000), FIVE).newState
    const next = postInterest(paid, '2026-03-15', FIVE)
    expect(next.exactAccrued).toEqual(accrueExact(c(852_419), FIVE, '2026-02-15', '2026-03-15'))
  })

  it('two payments on the same date: the second accrues zero days', () => {
    const a = postPayment(start, '2026-02-15', c(50_000), FIVE)
    const b = postPayment(a.newState, '2026-02-15', c(100_000), FIVE)
    expect(b.exactAccrued).toEqual(ZERO)
    expect(b.interestPosted).toBe(0)
    expect(b.interestPaid).toBe(2_419)
    expect(b.principalPaid).toBe(97_581)
    expect(b.newState.carry).toEqual(a.newState.carry)
  })

  it('rejects amount ≤ 0, overpayment, and dates before accruedFrom', () => {
    expect(() => postPayment(start, '2026-02-15', c(0), FIVE)).toThrow(/positive/)
    expect(() => postPayment(start, '2026-02-15', c(-1), FIVE)).toThrow(/positive/)
    expect(() => postPayment(start, '2026-02-15', c(1_052_420), FIVE)).toThrow(OverpaymentError)
    expect(() => postPayment(start, '2026-01-14', c(100), FIVE)).toThrow(/before accruedFrom/)
    expect(() => postPayment(start, '2026-02-15', 1.5 as Centavos, FIVE)).toThrow(RangeError)
  })

  it('the exact payoff amount makes the loan Fully Paid', () => {
    const q = quote(start, '2026-02-15', FIVE)
    expect(q).toEqual({ interestDue: 52_419, principal: 1_000_000, payoff: 1_052_419 })
    const r = postPayment(start, '2026-02-15', q.payoff, FIVE)
    expect(isFullyPaid(r.newState)).toBe(true)
    expect(isFullyPaid(start)).toBe(false)
    // Nothing further accrues or posts after payoff.
    expect(postInterest(r.newState, '2027-02-15', FIVE).interestPosted).toBe(0)
    expect(() => postPayment(r.newState, '2027-02-15', c(1), FIVE)).toThrow(OverpaymentError)
  })

  it('never posts negative interest when the carry is exactly -1/2', () => {
    const s: LoanState = { ...start, carry: rational(-1n, 2n) }
    const r = postInterest(s, '2026-01-15', FIVE)
    expect(r.interestPosted).toBe(0)
    expect(r.newState.carry).toEqual(rational(-1n, 2n))
  })

  it('half-up rounding at posting: exactly ½ rounds up', () => {
    const s: LoanState = { ...start, carry: rational(1n, 2n) }
    const r = postInterest(s, '2026-01-15', FIVE)
    expect(r.interestPosted).toBe(1)
    expect(r.newState.carry).toEqual(rational(-1n, 2n))
  })
})

describe('quote', () => {
  it('does not mutate the state', () => {
    const s = openLoan('2026-01-15', c(1_000_000))
    const copy = structuredClone(s)
    quote(s, '2026-03-01', FIVE)
    expect(s).toEqual(copy)
  })
})

describe('replay', () => {
  it('returns rows and final state; postings without payment leave unpaid interest', () => {
    const { rows, state } = replay(
      '2026-01-15',
      c(1_000_000),
      [
        { type: 'posting', date: '2026-02-15' },
        { type: 'payment', date: '2026-02-15', amount: c(52_419) },
      ],
      { rate: FIVE },
    )
    expect(rows[0]).toMatchObject({ interestPosted: 52_419, unpaidInterest: 52_419, payment: 0 })
    expect(rows[1]).toMatchObject({ interestPosted: 0, interestPaid: 52_419, principalPaid: 0 })
    expect(state.unpaidInterest).toBe(0)
  })
  it('rejects out-of-order events', () => {
    expect(() =>
      replay(
        '2026-01-15',
        c(1_000),
        [
          { type: 'posting', date: '2026-02-15' },
          { type: 'posting', date: '2026-02-14' },
        ],
        { rate: FIVE },
      ),
    ).toThrow(/before accruedFrom/)
  })
  it('honours the convention', () => {
    const { rows } = replay('2026-01-15', c(1_000_000), [{ type: 'posting', date: '2026-02-15' }], {
      rate: FIVE,
      convention: 'thirty_day',
    })
    expect(rows[0]?.interestPosted).toBe(51_667)
  })
})

describe('openLoan', () => {
  it('rejects non-positive principal and bad dates', () => {
    expect(() => openLoan('2026-01-15', c(0))).toThrow(RangeError)
    expect(() => openLoan('2026-02-30', c(1))).toThrow(RangeError)
  })
})

describe('reminderDueDates (reminders/monitoring only)', () => {
  it('starts one month after release and clamps to month end', () => {
    expect(reminderDueDates('2026-01-31', 4)).toEqual([
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
    ])
    expect(reminderDueDates('2027-12-31', 2)).toEqual(['2028-01-31', '2028-02-29'])
    expect(reminderDueDates('2026-01-15', 1)).toEqual(['2026-02-15'])
  })
  it('rejects invalid terms', () => {
    expect(() => reminderDueDates('2026-01-15', 0)).toThrow(RangeError)
    expect(() => reminderDueDates('2026-01-15', 1.5)).toThrow(RangeError)
  })
})

describe('no float arithmetic in src/lib/loans', () => {
  const dir = resolve(process.cwd(), 'src/lib/loans')
  const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  /** Drops comments, regex literals and string literals so only executable code is scanned. */
  const strip = (s: string) =>
    s
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, '""')
      .replace(/(?<=[=(,]\s*)\/(?:\\.|[^/\n\\])+\/[gimsuy]*/g, 'RE')
      .replace(/\b(export|import) \* (from|as)\b/g, '$1 ALL $2')
  const code = (f: string) => strip(readFileSync(resolve(dir, f), 'utf8'))

  it('scans the engine sources', () => {
    expect(sources).toEqual(
      expect.arrayContaining(['interest.ts', 'rational.ts', 'reminders.ts', 'index.ts']),
    )
  })

  it.each(sources)('%s has no float helpers, float literals or Number() conversions', (f) => {
    expect(code(f)).not.toMatch(/parseFloat|toFixed|toPrecision|Math\.|\d\.\d|Number\.parse/)
    if (f !== 'rational.ts') expect(code(f)).not.toMatch(/\bNumber\(/)
  })

  it.each(sources.filter((f) => f !== 'rational.ts'))(
    '%s uses no * / %% operators (all arithmetic goes through BigInt rationals)',
    (f) => {
      expect(code(f).match(/[*/%]/g) ?? []).toEqual([])
    },
  )

  /** Operands that are bigint-typed in rational.ts (params/locals declared `bigint`). */
  const BIGINT = /^(x|y|g|num|den|[ab]\.(num|den))$/
  it('rational.ts applies * / % only to bigint operands', () => {
    const lines = code('rational.ts')
      .split('\n')
      .filter((l) => /[*/%]/.test(l))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      const ops = [...line.matchAll(/([\w.]+)\s*[*/%]\s*([\w.]+)/g)]
      expect(ops.length, line).toBe(line.match(/[*/%]/g)?.length)
      for (const [op, left, right] of ops) {
        expect([left, right], op).toEqual([
          expect.stringMatching(BIGINT),
          expect.stringMatching(BIGINT),
        ])
      }
    }
  })
})
