import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  add,
  allocate,
  centavos,
  fromPesos,
  multiplyByRate,
  roundHalfUp,
  splitEvenly,
  sub,
  sum,
  toPesosString,
} from './money'

const MAX = Number.MAX_SAFE_INTEGER
/** Amounts small enough that a sum or difference of two stays in range. */
const HALF = Math.floor(MAX / 2)

const anyCentavos = fc.integer({ min: -MAX, max: MAX }).map(centavos)
const halfCentavos = fc.integer({ min: -HALF, max: HALF }).map(centavos)
const weights = fc
  .array(fc.integer({ min: 0, max: 1_000_000 }), { minLength: 1, maxLength: 25 })
  .filter((ws) => ws.some((w) => w > 0))

/** Independent reference: half-up (ties away from zero) of num/den via 2·num vs den comparison. */
function referenceRound(num: bigint, den: bigint): bigint {
  const sign = num < 0n !== den < 0n ? -1n : 1n
  const a = num < 0n ? -num : num
  const d = den < 0n ? -den : den
  // floor((2a + d) / 2d) == floor(a/d + 1/2)
  return sign * ((2n * a + d) / (2n * d))
}

describe('money properties', () => {
  it('allocate preserves the total and keeps each part within 1 centavo of its exact share', () => {
    fc.assert(
      fc.property(anyCentavos, weights, (total, ws) => {
        const parts = allocate(total, ws)
        expect(parts).toHaveLength(ws.length)
        expect(sum(parts)).toBe(total)
        const W = ws.reduce((a, w) => a + BigInt(w), 0n)
        parts.forEach((p, i) => {
          // |p - total·w/W| < 1  ⇔  |p·W - total·w| < W
          const diff = BigInt(p) * W - BigInt(total) * BigInt(ws[i] as number)
          expect(diff < 0n ? -diff : diff).toBeLessThan(W)
          if (ws[i] === 0) expect(p).toBe(0)
        })
      }),
      { numRuns: 500 },
    )
  })

  it('allocate is symmetric for negative totals', () => {
    fc.assert(
      fc.property(anyCentavos, weights, (total, ws) => {
        expect(allocate(centavos(-total), ws)).toEqual(allocate(total, ws).map((p) => -p || 0))
      }),
    )
  })

  it('splitEvenly parts sum to the total and differ by at most 1 centavo', () => {
    fc.assert(
      fc.property(anyCentavos, fc.integer({ min: 1, max: 50 }), (total, n) => {
        const parts = splitEvenly(total, n)
        expect(sum(parts)).toBe(total)
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1)
      }),
    )
  })

  it('add and sub are inverses', () => {
    fc.assert(
      fc.property(halfCentavos, halfCentavos, (a, b) => {
        expect(sub(add(a, b), b)).toBe(a)
        expect(add(sub(a, b), b)).toBe(a)
      }),
      { numRuns: 500 },
    )
  })

  it('fromPesos ∘ toPesosString is the identity', () => {
    fc.assert(
      fc.property(anyCentavos, (c) => {
        expect(fromPesos(toPesosString(c))).toBe(c)
      }),
      { numRuns: 1000 },
    )
  })

  it('roundHalfUp matches the reference for all signs', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 30n), max: 10n ** 30n }),
        fc.bigInt({ min: -(10n ** 12n), max: 10n ** 12n }).filter((d) => d !== 0n),
        (num, den) => {
          expect(roundHalfUp(num, den)).toBe(referenceRound(num, den))
        },
      ),
      { numRuns: 1000 },
    )
  })

  it('multiplyByRate on decimal strings matches exact rational half-up', () => {
    const decimalRate = fc
      .tuple(
        fc.boolean(),
        fc.nat({ max: 99 }),
        fc.string({ unit: fc.constantFrom(...'0123456789'), maxLength: 8 }),
      )
      .map(([neg, int, frac]) => `${neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`)
    fc.assert(
      fc.property(
        fc.integer({ min: -(10 ** 12), max: 10 ** 12 }).map(centavos),
        decimalRate,
        (amount, rate) => {
          const [intPart = '0', fracPart = ''] = rate.replace('-', '').split('.')
          const num = BigInt(intPart + fracPart) * (rate.startsWith('-') ? -1n : 1n)
          const den = 10n ** BigInt(fracPart.length)
          expect(BigInt(multiplyByRate(amount, rate))).toBe(
            referenceRound(BigInt(amount) * num, den),
          )
        },
      ),
      { numRuns: 1000 },
    )
  })

  it('multiplyByRate on bigint ratios matches exact rational half-up', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -(10 ** 12), max: 10 ** 12 }).map(centavos),
        fc.bigInt({ min: -1000n, max: 1000n }),
        fc.bigInt({ min: 1n, max: 100_000n }),
        (amount, num, den) => {
          expect(BigInt(multiplyByRate(amount, { num, den }))).toBe(
            referenceRound(BigInt(amount) * num, den),
          )
        },
      ),
      { numRuns: 1000 },
    )
  })
})
