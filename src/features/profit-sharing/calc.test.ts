import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { allocate, centavos } from '@/lib/money'
import {
  allocateBig,
  allocateShares,
  crossCheckRun,
  formatPercent,
  NO_ELIGIBLE_MEMBERS,
  roundDecimalCentavos,
  type ShareInput,
} from './calc'

// The same fixture as supabase/tests/25_profit_calculation.test.sql (member codes A < B < … < F).
const A = 'PSA-9700001'
const B = 'PSB-9700002'
const C = 'PSC-9700003'
const D = 'PSD-9700004'
const E = 'PSE-9700005'
const F = 'PSF-9700006'

const input = (code: string, units: bigint, eligible = true): ShareInput => ({
  memberId: code.toLowerCase(),
  memberCode: code,
  units,
  eligible,
})

const finals = (lines: { memberCode: string; final: bigint }[]) =>
  Object.fromEntries(lines.map((l) => [l.memberCode, l.final]))

describe('allocateShares mirrors calculate_profit_shares (pgTAP fixture)', () => {
  it('PP-2023 average daily balance: exact centavo-days, A/B tie goes to the lowest code', () => {
    const r = allocateShares(99_999n, [
      input(E, 209_900_000n),
      input(B, 365_000_000n),
      input(A, 365_000_000n),
      input(C, 182_500_000n, false),
      input(D, 18_250_000n, false),
      input(F, 55_200_000n, false),
    ])
    expect(r.totalUnits).toBe(939_900_000n)
    expect(r.leftover).toBe(2n)
    expect(finals(r.lines)).toEqual({
      [E]: 22_332n,
      [B]: 38_833n,
      [A]: 38_834n,
      [C]: 0n,
      [D]: 0n,
      [F]: 0n,
    })
    const a = r.lines.find((l) => l.memberCode === A)!
    expect([a.floor, a.remainder, a.adjustment]).toEqual([38_833n, 498_300_000n, 1n])
    const e = r.lines.find((l) => l.memberCode === E)!
    expect([e.floor, e.remainder, e.adjustment]).toEqual([22_331n, 883_200_000n, 1n])
  })

  it('PP-2024 contributions in period: 4/11, 2/11, 5/11 — never an equal split', () => {
    const r = allocateShares(100_000n, [
      input(A, 200_000n),
      input(B, 100_000n),
      input(D, 60_000n, false),
      input(E, 250_000n),
    ])
    expect(finals(r.lines)).toEqual({ [A]: 36_364n, [B]: 18_182n, [D]: 0n, [E]: 45_454n })
    expect(r.lines.map((l) => l.adjustment)).toEqual([1n, 1n, 0n, 0n])
    expect(new Set(r.lines.filter((l) => l.eligible).map((l) => l.final)).size).toBe(3)
  })

  it('PP-2025 balance at cutoff: runs 1 and 3 (overrides)', () => {
    const run1 = allocateShares(1_000_000n, [
      input(A, 1_200_000n),
      input(B, 1_200_000n),
      input(E, 783_333n),
    ])
    expect(finals(run1.lines)).toEqual({ [A]: 376_964n, [B]: 376_963n, [E]: 246_073n })
    const run3 = allocateShares(1_000_000n, [
      input(A, 1_200_000n),
      input(B, 1_200_000n),
      input(D, 110_000n),
      input(E, 783_333n, false),
    ])
    expect(finals(run3.lines)).toEqual({ [A]: 478_088n, [B]: 478_087n, [D]: 43_825n, [E]: 0n })
    expect(run3.lines.map((l) => l.adjustment)).toEqual([1n, 0n, 1n, 0n])
  })

  it('refuses a run with no eligible members', () => {
    expect(() => allocateShares(100n, [input(A, 0n), input(B, 5n, false)])).toThrow(
      NO_ELIGIBLE_MEMBERS,
    )
  })
})

describe('crossCheckRun', () => {
  const lines = allocateShares(100_000n, [
    input(A, 200_000n),
    input(B, 100_000n),
    input(E, 250_000n),
  ]).lines

  it('accepts the exact figures', () => {
    expect(crossCheckRun({ distributable: 100_000n, totalUnits: 550_000n }, lines)).toEqual([])
  })

  it('reports a moved centavo and a wrong total', () => {
    const tampered = lines.map((l) =>
      l.memberCode === E ? { ...l, final: l.final + 1n, adjustment: 1n } : l,
    )
    const problems = crossCheckRun({ distributable: 100_000n, totalUnits: 550_001n }, tampered)
    expect(problems).toContain('total eligible units 550001 ≠ 550000')
    expect(problems).toContain('Σ final shares 100001 ≠ distributable 100000')
    expect(problems).toContain(`${E}: final 45455 ≠ 45454`)
  })
})

describe('formatting', () => {
  it('formats exact weights as percentages (half-up)', () => {
    expect(formatPercent(4n, 11n)).toBe('36.3636%')
    expect(formatPercent(2n, 11n)).toBe('18.1818%')
    expect(formatPercent(3650n, 9399n, 2)).toBe('38.83%')
    expect(formatPercent(1n, 1n)).toBe('100.0000%')
  })

  it('rounds decimal centavos half-up without floats', () => {
    expect(roundDecimalCentavos('575068.493150684931506849315068493151')).toEqual({
      value: 575068n,
      exact: false,
    })
    expect(roundDecimalCentavos('151232.876712328767123287671232876712').value).toBe(151233n)
    expect(roundDecimalCentavos('1200000')).toEqual({ value: 1200000n, exact: true })
    expect(roundDecimalCentavos('10.000')).toEqual({ value: 10n, exact: true })
  })
})

describe('property: random weights → Σ exact', () => {
  it('Σ final = distributable, adjustments are 0/1 and go to the largest remainders', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 15n }),
        fc.array(fc.tuple(fc.bigInt({ min: 0n, max: 10n ** 12n }), fc.boolean()), {
          minLength: 1,
          maxLength: 30,
        }),
        (d, ws) => {
          const inputs = ws.map(([u, el], i) =>
            input(`M-${String(1000 + ((i * 7919) % 9000)).padStart(6, '0')}-${i}`, u, el),
          )
          if (!inputs.some((i) => i.eligible && i.units > 0n)) {
            expect(() => allocateShares(d, inputs)).toThrow(NO_ELIGIBLE_MEMBERS)
            return
          }
          const r = allocateShares(d, inputs)
          expect(r.lines.reduce((acc, l) => acc + l.final, 0n)).toBe(d)
          expect(r.lines.every((l) => l.adjustment === 0n || l.adjustment === 1n)).toBe(true)
          expect(r.lines.reduce((acc, l) => acc + l.adjustment, 0n)).toBe(r.leftover)
          const adjusted = r.lines.filter((l) => l.adjustment === 1n)
          const notAdjusted = r.lines.filter((l) => l.eligible && l.adjustment === 0n)
          for (const x of adjusted) {
            for (const y of notAdjusted) {
              expect(
                y.remainder < x.remainder ||
                  (y.remainder === x.remainder && y.memberCode > x.memberCode),
              ).toBe(true)
            }
          }
          expect(crossCheckRun({ distributable: d, totalUnits: r.totalUnits }, r.lines)).toEqual([])
        },
      ),
      { seed: 32, numRuns: 300 },
    )
  })
})

describe('bigint-safe up to the database cap (1e18 centavos)', () => {
  it('allocates and cross-checks a distributable above 2^53 exactly', () => {
    const d = 10n ** 18n - 1n
    const r = allocateShares(d, [input(A, 3n), input(B, 3n), input(E, 1n)])
    expect(r.lines.reduce((acc, l) => acc + l.final, 0n)).toBe(d)
    expect(finals(r.lines)).toEqual({
      [A]: 428_571_428_571_428_571n,
      [B]: 428_571_428_571_428_571n,
      [E]: 142_857_142_857_142_857n,
    })
    expect(crossCheckRun({ distributable: d, totalUnits: 7n }, r.lines)).toEqual([])
    expect(() => allocateShares(10n ** 18n + 1n, [input(A, 1n)])).toThrow('exceeds 1e18')
  })

  it('allocateBig equals allocate() wherever allocate() applies', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
        fc.array(fc.bigInt({ min: 0n, max: 10n ** 9n }), { minLength: 1, maxLength: 12 }),
        (t, ws) => {
          fc.pre(ws.some((w) => w > 0n))
          expect(allocateBig(BigInt(t), ws)).toEqual(
            allocate(centavos(t), ws).map((p) => BigInt(p)),
          )
        },
      ),
      { seed: 53, numRuns: 300 },
    )
  })
})
