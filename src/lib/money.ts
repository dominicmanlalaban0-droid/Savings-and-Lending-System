/**
 * Money primitives (D1, D7; AGENTS.md money rules).
 *
 * - Every amount is an integer number of centavos (`Centavos`), always inside the JS safe-integer
 *   range. Anything outside it is rejected rather than silently rounded.
 * - No floating-point arithmetic is ever performed on money. Anything beyond exact integer
 *   addition/subtraction (rates, ratios, splits) is computed with BigInt rational arithmetic.
 * - Rounding is half-up to the centavo. "Half-up" is applied to the magnitude, i.e. ties round
 *   AWAY FROM ZERO: 0.5 → 1 and -0.5 → -1. This keeps rounding symmetric, so
 *   `round(-x) === -round(x)` and a reversal always exactly cancels the original amount.
 * - Splits use the largest-remainder method (`allocate`) so the parts always sum to the total.
 */

declare const centavosBrand: unique symbol

/** An integer amount of centavos (1 PHP = 100 centavos) within the safe-integer range. */
export type Centavos = number & { readonly [centavosBrand]: 'Centavos' }

/** A rate as an exact ratio of integers, e.g. 2.5% = `{ num: 25n, den: 1000n }`. */
export interface Ratio {
  readonly num: bigint
  readonly den: bigint
}

/** A rate as a decimal string (e.g. `"0.025"` = 2.5%) or an exact BigInt ratio. */
export type Rate = string | Ratio

export const DEFAULT_LOCALE = 'en-PH'
export const DEFAULT_CURRENCY = 'PHP'

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER)

/** Converts an exact BigInt centavo count to `Centavos`, throwing if it is out of range. */
function fromBigInt(value: bigint): Centavos {
  if (value > MAX_SAFE || value < MIN_SAFE) {
    throw new RangeError(`Amount ${value} centavos is outside the safe-integer range`)
  }
  // Number(-0n) is 0, so negative zero can never be produced here.
  return Number(value) as Centavos
}

/** Validates that `n` is an integer centavo amount in the safe-integer range. */
export function centavos(n: number): Centavos {
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) {
    throw new RangeError(`Invalid centavo amount: ${String(n)} (must be a safe integer)`)
  }
  // Normalise -0 to 0.
  return (n === 0 ? 0 : n) as Centavos
}

const PESOS_PATTERN = /^(-)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/

/**
 * Parses a peso amount string exactly (no float conversion).
 * Accepts "1234", "1234.5", "1,234.56", "-0.01". Rejects more than two decimals, malformed
 * thousands separators, signs other than a leading "-", whitespace inside, and anything else.
 */
export function fromPesos(input: string): Centavos {
  if (typeof input !== 'string') {
    throw new TypeError('fromPesos expects a string')
  }
  const match = PESOS_PATTERN.exec(input.trim())
  if (!match) {
    throw new RangeError(`Invalid peso amount: "${input}"`)
  }
  const [, sign, intPart = '0', fracPart = ''] = match
  const whole = BigInt(intPart.replaceAll(',', ''))
  const frac = BigInt(fracPart.padEnd(2, '0'))
  const magnitude = whole * 100n + frac
  return fromBigInt(sign ? -magnitude : magnitude)
}

/** Splits a centavo amount into sign and exact peso/centavo parts (BigInt, no float). */
function toParts(c: Centavos): { negative: boolean; pesos: bigint; cents: string } {
  const value = BigInt(centavos(c))
  const negative = value < 0n
  const abs = negative ? -value : value
  return { negative, pesos: abs / 100n, cents: (abs % 100n).toString().padStart(2, '0') }
}

/** Plain decimal peso string with exactly two decimals, e.g. 123456 → "1234.56", -1 → "-0.01". */
export function toPesosString(c: Centavos): string {
  const { negative, pesos, cents } = toParts(c)
  return `${negative ? '-' : ''}${pesos}.${cents}`
}

export function add(a: Centavos, b: Centavos): Centavos {
  return fromBigInt(BigInt(centavos(a)) + BigInt(centavos(b)))
}

export function sub(a: Centavos, b: Centavos): Centavos {
  return fromBigInt(BigInt(centavos(a)) - BigInt(centavos(b)))
}

/** Exact sum of a list (0 for an empty list). Intermediate totals may exceed the safe range. */
export function sum(list: readonly Centavos[]): Centavos {
  let total = 0n
  for (const c of list) total += BigInt(centavos(c))
  return fromBigInt(total)
}

export function negate(a: Centavos): Centavos {
  return fromBigInt(-BigInt(centavos(a)))
}

export function isZero(a: Centavos): boolean {
  return centavos(a) === 0
}

/** -1 if a < b, 0 if equal, 1 if a > b. */
export function compare(a: Centavos, b: Centavos): -1 | 0 | 1 {
  const x = centavos(a)
  const y = centavos(b)
  return x < y ? -1 : x > y ? 1 : 0
}

export function min(a: Centavos, b: Centavos): Centavos {
  return compare(a, b) <= 0 ? centavos(a) : centavos(b)
}

export function max(a: Centavos, b: Centavos): Centavos {
  return compare(a, b) >= 0 ? centavos(a) : centavos(b)
}

/**
 * Divides `num` by `den` and rounds half-up (ties away from zero) to an integer.
 * Examples: 5/2 → 3, -5/2 → -3, 4/3 → 1, -4/3 → -1, 6/3 → 2.
 */
export function roundHalfUp(num: bigint, den: bigint): bigint {
  if (den === 0n) throw new RangeError('roundHalfUp: division by zero')
  if (den < 0n) {
    num = -num
    den = -den
  }
  const negative = num < 0n
  const abs = negative ? -num : num
  let q = abs / den
  const r = abs % den
  if (r * 2n >= den) q += 1n
  return negative ? -q : q
}

const DECIMAL_RATE_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/

/** Parses a rate into an exact ratio with a positive denominator. */
export function parseRate(rate: Rate): Ratio {
  if (typeof rate === 'string') {
    const match = DECIMAL_RATE_PATTERN.exec(rate.trim())
    if (!match) throw new RangeError(`Invalid rate: "${rate}"`)
    const [, sign, intPart = '0', fracPart = ''] = match
    const num = BigInt(intPart + fracPart)
    return { num: sign ? -num : num, den: 10n ** BigInt(fracPart.length) }
  }
  if (typeof rate !== 'object' || rate === null) throw new TypeError('Invalid rate')
  const { num, den } = rate
  if (typeof num !== 'bigint' || typeof den !== 'bigint') {
    throw new TypeError('Rate ratio must use bigint num/den')
  }
  if (den === 0n) throw new RangeError('Rate denominator must not be zero')
  return den < 0n ? { num: -num, den: -den } : { num, den }
}

/**
 * `amount × rate`, computed exactly with BigInt and rounded half-up (ties away from zero) to
 * the centavo. Example: 100.00 × "0.025" = 2.50; 0.20 × "0.025" = 0.005 → 0.01.
 */
export function multiplyByRate(amount: Centavos, rate: Rate): Centavos {
  const { num, den } = parseRate(rate)
  return fromBigInt(roundHalfUp(BigInt(centavos(amount)) * num, den))
}

function toWeight(w: bigint | number): bigint {
  if (typeof w === 'bigint') return w
  if (typeof w !== 'number' || !Number.isSafeInteger(w)) {
    throw new RangeError(`Invalid weight: ${String(w)} (must be an integer)`)
  }
  return BigInt(w)
}

/**
 * Splits `total` into parts proportional to `weights` using the largest-remainder method.
 *
 * - Parts always sum exactly to `total`, and each part is within one centavo of its exact share.
 * - Each part first gets the floor of its exact share (of |total|); leftover centavos go one each
 *   to the largest fractional remainders, ties broken by lowest index (deterministic).
 * - Zero weights always receive 0.
 * - Negative totals are split symmetrically: allocate(-t, w) = allocate(t, w) negated.
 * - Throws on an empty list, any negative or non-integer weight, or all-zero weights.
 *
 * Example: allocate(10000, [1, 1, 1]) → [3334, 3333, 3333].
 */
export function allocate(total: Centavos, weights: readonly (bigint | number)[]): Centavos[] {
  const t = BigInt(centavos(total))
  if (weights.length === 0) throw new RangeError('allocate: weights must not be empty')
  const ws = weights.map(toWeight)
  if (ws.some((w) => w < 0n)) throw new RangeError('allocate: weights must not be negative')
  const totalWeight = ws.reduce((acc, w) => acc + w, 0n)
  if (totalWeight === 0n) throw new RangeError('allocate: weights must not all be zero')

  const negative = t < 0n
  const abs = negative ? -t : t
  const parts = ws.map((w) => (abs * w) / totalWeight)
  const remainders = ws.map((w) => (abs * w) % totalWeight)
  let leftover = abs - parts.reduce((acc, p) => acc + p, 0n)

  const order = ws
    .map((_, i) => i)
    .sort((i, j) => {
      const ri = remainders[i] as bigint
      const rj = remainders[j] as bigint
      if (ri !== rj) return ri > rj ? -1 : 1
      return i - j
    })
  for (const i of order) {
    if (leftover === 0n) break
    parts[i] = (parts[i] as bigint) + 1n
    leftover -= 1n
  }

  return parts.map((p) => fromBigInt(negative ? -p : p))
}

/** Splits `total` into `n` near-equal parts (earlier parts get the extra centavos). */
export function splitEvenly(total: Centavos, n: number): Centavos[] {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new RangeError(`splitEvenly: n must be a positive integer, got ${String(n)}`)
  }
  return allocate(total, new Array<number>(n).fill(1))
}

/**
 * Formats centavos as a currency string, e.g. 123456 → "₱1,234.56", -123456 → "-₱1,234.56".
 *
 * The number is never converted to a float: the whole-peso part is formatted from an exact
 * BigInt and the two centavo digits are substituted into the formatter's fraction part.
 */
export function formatPHP(
  c: Centavos,
  locale: string = DEFAULT_LOCALE,
  currency: string = DEFAULT_CURRENCY,
): string {
  const { negative, pesos, cents } = toParts(c)
  const formatter = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  // -0n is not negative, so for amounts like -0.50 format -1 and substitute "0" as the integer.
  const zeroNegative = negative && pesos === 0n
  const seed = zeroNegative ? -1n : negative ? -pesos : pesos
  return formatter
    .formatToParts(seed)
    .map((part) => {
      if (part.type === 'fraction') return cents
      if (part.type === 'integer' && zeroNegative) return '0'
      return part.value
    })
    .join('')
}
