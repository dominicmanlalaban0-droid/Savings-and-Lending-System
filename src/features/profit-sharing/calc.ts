/**
 * S32 · Profit-share allocation mirror (D7, D20) for preview and cross-check.
 *
 * The database (`calculate_profit_shares`) is the source of truth. This module repeats the same
 * allocation with exact BigInt arithmetic so the UI can prove, line by line, that a run's figures
 * follow the rule:
 *   - weights are the eligible members' exact integer "units" (centavos, or centavo-days for the
 *     average-daily-balance basis — the day count cancels out of every ratio);
 *   - floor_i = ⌊D·u_i / U⌋; the leftover D − Σ floor centavos go one each to the largest
 *     remainders D·u_i mod U, ties to the lowest member code — exactly `allocate()` from
 *     `@/lib/money` applied to the members sorted by code;
 *   - Σ final shares = D exactly; adjustments are 0 or 1.
 * Never an equal split: an equal split is not an option anywhere.
 */
import { allocate, centavos } from '@/lib/money'

export type ShareInput = {
  memberId: string
  memberCode: string
  /** Exact integer units of the eligible contribution. */
  units: bigint
  eligible: boolean
}

export type ShareResult = {
  memberId: string
  memberCode: string
  eligible: boolean
  units: bigint
  floor: bigint
  remainder: bigint
  adjustment: bigint
  final: bigint
}

export type Allocation = {
  totalUnits: bigint
  leftover: bigint
  lines: ShareResult[]
}

export const NO_ELIGIBLE_MEMBERS = 'no eligible members'

/** Code-unit order (= PostgreSQL "C" collation for the ASCII member codes). */
export const compareCodes = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** The database caps money at 1e18 centavos; `Centavos` (and so `allocate`) stop at 2^53 − 1. */
export const MAX_SAFE_CENTAVOS = BigInt(Number.MAX_SAFE_INTEGER)
export const MAX_DB_CENTAVOS = 10n ** 18n

/**
 * BigInt largest remainder with exactly `allocate()`'s rule (floors, then the leftover to the
 * largest remainders, ties → lowest index). Used above the safe-integer range, up to the DB cap.
 */
export function allocateBig(total: bigint, weights: readonly bigint[]): bigint[] {
  if (total < 0n) throw new RangeError('allocateBig: total must not be negative')
  if (weights.length === 0 || weights.some((w) => w < 0n)) {
    throw new RangeError('allocateBig: weights must be non-negative and not empty')
  }
  const sumW = weights.reduce((acc, w) => acc + w, 0n)
  if (sumW === 0n) throw new RangeError('allocateBig: weights must not all be zero')
  const parts = weights.map((w) => (total * w) / sumW)
  const rems = weights.map((w) => (total * w) % sumW)
  let leftover = total - parts.reduce((acc, p) => acc + p, 0n)
  const order = weights
    .map((_, i) => i)
    .sort((i, j) => {
      const ri = rems[i] as bigint
      const rj = rems[j] as bigint
      return ri !== rj ? (ri > rj ? -1 : 1) : i - j
    })
  for (const i of order) {
    if (leftover === 0n) break
    parts[i] = (parts[i] as bigint) + 1n
    leftover -= 1n
  }
  return parts
}

/** Largest-remainder allocation of `distributable` centavos over the eligible members. */
export function allocateShares(distributable: bigint, inputs: readonly ShareInput[]): Allocation {
  if (distributable < 0n) throw new RangeError('The distributable profit cannot be negative.')
  if (distributable > MAX_DB_CENTAVOS)
    throw new RangeError('The distributable profit exceeds 1e18.')
  const eligible = inputs
    .filter((i) => i.eligible && i.units > 0n)
    .sort((a, b) => compareCodes(a.memberCode, b.memberCode))
  const totalUnits = eligible.reduce((acc, i) => acc + i.units, 0n)
  if (totalUnits === 0n) throw new RangeError(NO_ELIGIBLE_MEMBERS)

  const weights = eligible.map((i) => i.units)
  const parts =
    distributable <= MAX_SAFE_CENTAVOS
      ? allocate(centavos(Number(distributable)), weights).map((p) => BigInt(p))
      : allocateBig(distributable, weights)
  const byId = new Map<string, bigint>()
  eligible.forEach((i, n) => byId.set(i.memberId, parts[n] as bigint))

  let floors = 0n
  const lines = inputs.map((i): ShareResult => {
    const final = byId.get(i.memberId)
    if (final === undefined) {
      return { ...i, eligible: false, floor: 0n, remainder: 0n, adjustment: 0n, final: 0n }
    }
    const floor = (distributable * i.units) / totalUnits
    floors += floor
    return {
      ...i,
      eligible: true,
      floor,
      remainder: (distributable * i.units) % totalUnits,
      adjustment: final - floor,
      final,
    }
  })
  return { totalUnits, leftover: distributable - floors, lines }
}

/** A stored line, as read from `profit_share_lines` (exact values). */
export type StoredLine = {
  memberId: string
  memberCode: string
  eligible: boolean
  units: bigint
  floor: bigint
  remainder: bigint
  adjustment: bigint
  final: bigint
}

/**
 * Recomputes a run from its stored units and compares every figure. Returns the list of
 * discrepancies (empty = the run reconciles exactly).
 */
export function crossCheckRun(
  run: { distributable: bigint; totalUnits: bigint },
  lines: readonly StoredLine[],
): string[] {
  const problems: string[] = []
  let expected: Allocation
  try {
    expected = allocateShares(run.distributable, lines)
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)]
  }
  if (expected.totalUnits !== run.totalUnits) {
    problems.push(`total eligible units ${run.totalUnits} ≠ ${expected.totalUnits}`)
  }
  const sumFinal = lines.reduce((acc, l) => acc + l.final, 0n)
  if (sumFinal !== run.distributable) {
    problems.push(`Σ final shares ${sumFinal} ≠ distributable ${run.distributable}`)
  }
  lines.forEach((l, n) => {
    const e = expected.lines[n] as ShareResult
    for (const key of ['floor', 'remainder', 'adjustment', 'final'] as const) {
      if (l[key] !== e[key]) problems.push(`${l.memberCode}: ${key} ${l[key]} ≠ ${e[key]}`)
    }
  })
  return problems
}

/** Exact ratio num/den as a percentage string, rounded half-up to `decimals` places. */
export function formatPercent(num: bigint, den: bigint, decimals = 4): string {
  if (den <= 0n) throw new RangeError('formatPercent: denominator must be positive')
  const scale = 10n ** BigInt(decimals)
  const scaled = num * 100n * scale
  let q = scaled / den
  if ((scaled % den) * 2n >= den) q += 1n
  const whole = q / scale
  const frac = (q % scale).toString().padStart(decimals, '0')
  return decimals === 0 ? `${whole}%` : `${whole}.${frac}%`
}

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/

/**
 * A decimal centavo text (e.g. "575068.4931…") rounded half-up to whole centavos, plus whether
 * the value was already whole. No floats.
 */
export function roundDecimalCentavos(text: string): { value: bigint; exact: boolean } {
  const m = DECIMAL.exec(text.trim())
  if (!m) throw new RangeError(`Invalid decimal: "${text}"`)
  const [, sign, int = '0', frac = ''] = m
  const trimmed = frac.replace(/0+$/, '')
  let value = BigInt(int)
  if (trimmed !== '' && Number(trimmed[0]) >= 5) value += 1n
  return { value: sign ? -value : value, exact: trimmed === '' }
}
