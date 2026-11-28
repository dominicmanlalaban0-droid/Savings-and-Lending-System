import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { addDays, addMonths, type ISODate } from '@/lib/dates'
import { centavos, type Centavos } from '@/lib/money'
import {
  accrueExact,
  DAY_COUNT_CONVENTIONS,
  isFullyPaid,
  openLoan,
  postInterest,
  postPayment,
  quote,
  type DayCountConvention,
  type LoanState,
  type Rate,
} from './interest'
import { addR, cmpR, mulR, rational, ZERO, type Rational } from './rational'

/** Deterministic: fixed seed, fixed run count. */
const RUNS = { seed: 19, numRuns: 200 }

const c = (n: bigint | number): Centavos => centavos(Number(n))
const HALF = rational(1n, 2n)

const date = fc.integer({ min: 0, max: 3650 }).map((d) => addDays('2026-01-01', d))
const principal = fc.integer({ min: 1, max: 1_000_000_000 }).map(c)
/** 0–30% per month with up to 4 decimals of a percent (numeric(7,4)). */
const rate: fc.Arbitrary<Rate> = fc
  .integer({ min: 0, max: 300_000 })
  .map((k) => rational(BigInt(k), 1_000_000n))
const convention = fc.constantFrom<DayCountConvention>(...DAY_COUNT_CONVENTIONS)

/** A step: days to advance, and either a statement posting or a payment as a share of payoff. */
const step = fc.record({
  days: fc.integer({ min: 0, max: 120 }),
  pay: fc.option(fc.bigInt({ min: 0n, max: 1_000_000n }), { nil: undefined }),
})

interface Run {
  readonly payments: bigint[]
  readonly interestPaid: bigint[]
  readonly principalPaid: bigint[]
  readonly principals: bigint[]
  readonly posted: bigint
  readonly exact: Rational
  readonly carries: Rational[]
  readonly state: LoanState
}

function simulate(
  start: ISODate,
  p: Centavos,
  r: Rate,
  conv: DayCountConvention,
  steps: { days: number; pay: bigint | undefined }[],
): Run {
  let state = openLoan(start, p)
  let day = start
  const run = {
    payments: [] as bigint[],
    interestPaid: [] as bigint[],
    principalPaid: [] as bigint[],
    principals: [BigInt(p)],
    posted: 0n,
    exact: ZERO,
    carries: [] as Rational[],
  }
  for (const s of steps) {
    day = addDays(day, s.days)
    const payoff = BigInt(quote(state, day, r, conv).payoff)
    if (s.pay === undefined || payoff === 0n) {
      const res = postInterest(state, day, r, conv)
      run.posted += BigInt(res.interestPosted)
      run.exact = addR(run.exact, res.exactAccrued)
      state = res.newState
    } else {
      // Share of payoff in millionths, at least 1 centavo, at most the full payoff.
      const amount = 1n + ((payoff - 1n) * s.pay) / 1_000_000n
      const res = postPayment(state, day, c(amount), r, conv)
      run.payments.push(amount)
      run.interestPaid.push(BigInt(res.interestPaid))
      run.principalPaid.push(BigInt(res.principalPaid))
      run.posted += BigInt(res.interestPosted)
      run.exact = addR(run.exact, res.exactAccrued)
      state = res.newState
    }
    run.principals.push(BigInt(state.principal))
    run.carries.push(state.carry)
  }
  return { ...run, state }
}

const total = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n)

describe('loan engine properties', () => {
  const scenario = fc.tuple(date, principal, rate, convention, fc.array(step, { maxLength: 25 }))

  it('allocation identity: Σ interestPaid + Σ principalPaid = Σ payments (and per payment)', () => {
    fc.assert(
      fc.property(scenario, ([d, p, r, conv, steps]) => {
        const run = simulate(d, p, r, conv, steps)
        run.payments.forEach((amt, i) =>
          expect((run.interestPaid[i] as bigint) + (run.principalPaid[i] as bigint)).toBe(amt),
        )
        expect(total(run.interestPaid) + total(run.principalPaid)).toBe(total(run.payments))
        expect(total(run.principalPaid)).toBe(BigInt(p) - BigInt(run.state.principal))
      }),
      RUNS,
    )
  })

  it('principal is monotonic non-increasing and never negative; unpaid interest ≥ 0', () => {
    fc.assert(
      fc.property(scenario, ([d, p, r, conv, steps]) => {
        const run = simulate(d, p, r, conv, steps)
        for (let i = 1; i < run.principals.length; i++) {
          expect(run.principals[i] as bigint).toBeLessThanOrEqual(run.principals[i - 1] as bigint)
          expect(run.principals[i] as bigint).toBeGreaterThanOrEqual(0n)
        }
        expect(run.state.unpaidInterest).toBeGreaterThanOrEqual(0)
      }),
      RUNS,
    )
  })

  it('Σ posted + final carry = Σ exact accrual; carry always in [-½, ½)', () => {
    fc.assert(
      fc.property(scenario, ([d, p, r, conv, steps]) => {
        const run = simulate(d, p, r, conv, steps)
        expect(addR(rational(run.posted), run.state.carry)).toEqual(run.exact)
        for (const k of run.carries) {
          expect(cmpR(k, rational(-1n, 2n))).toBeGreaterThanOrEqual(0)
          expect(cmpR(k, HALF)).toBeLessThan(0)
        }
      }),
      RUNS,
    )
  })

  it('splitting a period into two postings (no payment between) keeps exact and posted totals', () => {
    fc.assert(
      fc.property(
        date,
        principal,
        rate,
        convention,
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 400 }),
        (d, p, r, conv, a, b) => {
          const mid = addDays(d, a)
          const end = addDays(mid, b)
          const s0 = openLoan(d, p)
          const whole = postInterest(s0, end, r, conv)
          const first = postInterest(s0, mid, r, conv)
          const second = postInterest(first.newState, end, r, conv)
          // Exact accrual is additive over [d, mid) + [mid, end).
          expect(addR(first.exactAccrued, second.exactAccrued)).toEqual(whole.exactAccrued)
          // Σ posted + carry = exact on both paths; both carries lie in [-½, ½), so the integer
          // posted totals differ by less than 1 centavo, i.e. they are equal.
          const split = BigInt(first.interestPosted) + BigInt(second.interestPosted)
          expect(addR(rational(split), second.newState.carry)).toEqual(whole.exactAccrued)
          expect(split).toBe(BigInt(whole.interestPosted))
          expect(second.newState.carry).toEqual(whole.newState.carry)
          expect(second.newState.unpaidInterest).toBe(whole.newState.unpaidInterest)
        },
      ),
      RUNS,
    )
  })

  it('actual_days_in_month: a full calendar month accrues exactly principal × monthly rate', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1200 }),
        principal,
        rate,
        fc.integer({ min: 1, max: 24 }),
        (m, p, r, months) => {
          const from = addMonths('2026-01-01', m)
          const to = addMonths(from, months)
          expect(accrueExact(p, r, from, to, 'actual_days_in_month')).toEqual(
            mulR(mulR(rational(BigInt(p)), r), rational(BigInt(months))),
          )
        },
      ),
      RUNS,
    )
  })

  it('thirty_day agrees with the monthly rate on any 30 days; actual_365 on 365 days = 12 months', () => {
    fc.assert(
      fc.property(date, principal, rate, (d, p, r) => {
        const pr = mulR(rational(BigInt(p)), r)
        expect(accrueExact(p, r, d, addDays(d, 30), 'thirty_day')).toEqual(pr)
        expect(accrueExact(p, r, d, addDays(d, 365), 'actual_365')).toEqual(mulR(pr, rational(12n)))
      }),
      RUNS,
    )
  })

  it('Fully Paid exactly when principal = 0 and unpaid interest = 0 (paying the payoff quote)', () => {
    fc.assert(
      fc.property(scenario, fc.integer({ min: 0, max: 400 }), ([d, p, r, conv, steps], extra) => {
        const run = simulate(d, p, r, conv, steps)
        expect(isFullyPaid(run.state)).toBe(
          run.state.principal === 0 && run.state.unpaidInterest === 0,
        )
        if (isFullyPaid(run.state)) return
        const day = addDays(run.state.accruedFrom, extra)
        const q = quote(run.state, day, r, conv)
        const paid = postPayment(run.state, day, q.payoff, r, conv)
        expect(isFullyPaid(paid.newState)).toBe(true)
        expect(() => postPayment(run.state, day, c(BigInt(q.payoff) + 1n), r, conv)).toThrow(
          RangeError,
        )
        if (q.payoff > 1) {
          const short = postPayment(run.state, day, c(BigInt(q.payoff) - 1n), r, conv)
          expect(isFullyPaid(short.newState)).toBe(false)
        }
      }),
      RUNS,
    )
  })
})
