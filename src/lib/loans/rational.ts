/**
 * Exact rational arithmetic for the loan engine (D1, D15).
 *
 * Every value is a normalised BigInt fraction: `den > 0` and `gcd(|num|, den) = 1`, so two equal
 * values always have identical fields and can be compared with `===` on `num`/`den`.
 *
 * This is the ONLY file in `src/lib/loans/` that uses the `*`, `/` or `%` operators, and it
 * applies them to `bigint` operands only (TypeScript rejects mixing `bigint` with `number`).
 * A source-scan test enforces this.
 */
import { centavos, type Centavos } from '@/lib/money'

export interface Rational {
  readonly num: bigint
  readonly den: bigint
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) {
    const t = x % y
    x = y
    y = t
  }
  return x
}

/** Builds a normalised rational `num / den`; throws on a zero denominator. */
export function rational(num: bigint, den: bigint = 1n): Rational {
  if (typeof num !== 'bigint' || typeof den !== 'bigint') {
    throw new TypeError('rational: num and den must be bigint')
  }
  if (den === 0n) throw new RangeError('rational: division by zero')
  if (den < 0n) {
    num = -num
    den = -den
  }
  const g = gcd(num, den)
  return g > 1n ? { num: num / g, den: den / g } : { num, den }
}

export const ZERO: Rational = { num: 0n, den: 1n }

export function addR(a: Rational, b: Rational): Rational {
  return rational(a.num * b.den + b.num * a.den, a.den * b.den)
}

export function subR(a: Rational, b: Rational): Rational {
  return rational(a.num * b.den - b.num * a.den, a.den * b.den)
}

export function mulR(a: Rational, b: Rational): Rational {
  return rational(a.num * b.num, a.den * b.den)
}

export function divR(a: Rational, b: Rational): Rational {
  if (b.num === 0n) throw new RangeError('divR: division by zero')
  return rational(a.num * b.den, a.den * b.num)
}

/** -1 if a < b, 0 if equal, 1 if a > b. */
export function cmpR(a: Rational, b: Rational): -1 | 0 | 1 {
  const l = a.num * b.den
  const r = b.num * a.den
  return l < r ? -1 : l > r ? 1 : 0
}

export function isZeroR(a: Rational): boolean {
  return a.num === 0n
}

/** The integer `n` as a rational. */
export function fromInt(n: bigint | number): Rational {
  return rational(typeof n === 'bigint' ? n : BigInt(centavos(n)))
}

/** Renders as `"num/den"` (always with a denominator, e.g. `"0/1"`, `"-51/200"`). */
export function formatR(a: Rational): string {
  return `${a.num}/${a.den}`
}

const RATIONAL_PATTERN = /^(-?\d+)\/(\d+)$/

/** Parses `"num/den"` exactly. */
export function parseR(s: string): Rational {
  const m = RATIONAL_PATTERN.exec(s)
  if (!m) throw new RangeError(`Invalid rational: "${s}"`)
  return rational(BigInt(m[1] as string), BigInt(m[2] as string))
}

/**
 * Integer bigint → `Centavos`, throwing outside the safe-integer range (never silently rounds).
 */
export function toCentavos(value: bigint): Centavos {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    throw new RangeError(`Amount ${value} centavos is outside the safe-integer range`)
  }
  return centavos(Number(value))
}
