import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type Centavos,
  DEFAULT_CURRENCY,
  DEFAULT_LOCALE,
  add,
  allocate,
  centavos,
  compare,
  formatPHP,
  fromPesos,
  isZero,
  max,
  min,
  multiplyByRate,
  negate,
  parseRate,
  roundHalfUp,
  splitEvenly,
  sub,
  sum,
  toPesosString,
} from './money'

const c = centavos
const MAX = Number.MAX_SAFE_INTEGER

describe('centavos', () => {
  it('accepts safe integers and normalises -0', () => {
    expect(c(123)).toBe(123)
    expect(c(-5)).toBe(-5)
    expect(Object.is(c(-0), 0)).toBe(true)
    expect(c(MAX)).toBe(MAX)
    expect(c(-MAX)).toBe(-MAX)
  })

  it.each([0.5, 1.1, NaN, Infinity, -Infinity, MAX + 1, -(MAX + 1)])('rejects %s', (n) => {
    expect(() => c(n)).toThrow(RangeError)
  })
})

describe('fromPesos', () => {
  it.each([
    ['1,234.56', 123456],
    ['1234.5', 123450],
    ['1234', 123400],
    ['-0.01', -1],
    ['0', 0],
    ['-0', 0],
    ['0.10', 10],
    ['1,000,000.00', 100000000],
    [' 12.34 ', 1234],
    ['90071992547409.91', MAX],
    ['-90071992547409.91', -MAX],
  ])('parses %s exactly', (input, expected) => {
    const result = fromPesos(input)
    expect(result).toBe(expected)
    expect(Object.is(result, -0)).toBe(false)
  })

  it('parses values whose float conversion would be inexact', () => {
    // parseFloat('0.29') * 100 === 28.999999999999996
    expect(fromPesos('0.29')).toBe(29)
    expect(fromPesos('4.35')).toBe(435)
  })

  it.each([
    '1.234',
    '0.001',
    '',
    '-',
    'abc',
    '12a',
    '1,23.45',
    '12,34',
    '1,2345',
    ',123',
    '.5',
    '5.',
    '+5',
    '--1',
    '1e3',
    '1 000',
    '₱100',
    'NaN',
    'Infinity',
    '0x10',
    '90071992547409.92',
    '-90071992547409.92',
  ])('rejects %j', (input) => {
    expect(() => fromPesos(input)).toThrow()
  })
})

describe('toPesosString', () => {
  it.each([
    [123456, '1234.56'],
    [0, '0.00'],
    [-1, '-0.01'],
    [-50, '-0.50'],
    [5, '0.05'],
    [100, '1.00'],
    [MAX, '90071992547409.91'],
    [-MAX, '-90071992547409.91'],
  ])('%i → %s', (input, expected) => {
    expect(toPesosString(c(input))).toBe(expected)
  })

  it('rejects non-integer values that bypass the brand', () => {
    expect(() => toPesosString(0.5 as Centavos)).toThrow(RangeError)
  })
})

describe('arithmetic', () => {
  it('add / sub / negate', () => {
    expect(add(c(10), c(20))).toBe(30)
    expect(sub(c(10), c(20))).toBe(-10)
    expect(negate(c(7))).toBe(-7)
    expect(Object.is(negate(c(0)), 0)).toBe(true)
  })

  it('adds amounts where float addition would be inexact in pesos', () => {
    // 0.1 + 0.2 !== 0.3 in floats; in centavos it is exact.
    expect(add(fromPesos('0.10'), fromPesos('0.20'))).toBe(fromPesos('0.30'))
  })

  it('rejects results outside the safe range', () => {
    expect(() => add(c(MAX), c(1))).toThrow(RangeError)
    expect(() => sub(c(-MAX), c(1))).toThrow(RangeError)
    expect(() => add(c(MAX), c(MAX))).toThrow(RangeError)
  })

  it('sum handles empty lists and intermediate totals beyond the safe range', () => {
    expect(sum([])).toBe(0)
    expect(sum([c(1), c(2), c(3)])).toBe(6)
    expect(sum([c(MAX), c(MAX), c(-MAX)])).toBe(MAX)
    expect(() => sum([c(MAX), c(1)])).toThrow(RangeError)
  })

  it('isZero / compare / min / max', () => {
    expect(isZero(c(0))).toBe(true)
    expect(isZero(c(-1))).toBe(false)
    expect(compare(c(1), c(2))).toBe(-1)
    expect(compare(c(2), c(2))).toBe(0)
    expect(compare(c(3), c(2))).toBe(1)
    expect(min(c(-3), c(2))).toBe(-3)
    expect(max(c(-3), c(2))).toBe(2)
  })
})

describe('roundHalfUp', () => {
  it.each([
    [5n, 2n, 3n],
    [-5n, 2n, -3n],
    [3n, 2n, 2n],
    [-3n, 2n, -2n],
    [1n, 2n, 1n],
    [-1n, 2n, -1n],
    [4n, 3n, 1n],
    [-4n, 3n, -1n],
    [5n, 3n, 2n],
    [-5n, 3n, -2n],
    [6n, 3n, 2n],
    [-6n, 3n, -2n],
    [0n, 7n, 0n],
    [149n, 100n, 1n],
    [150n, 100n, 2n],
    [-150n, 100n, -2n],
    [-149n, 100n, -1n],
    [5n, -2n, -3n],
    [-5n, -2n, 3n],
  ])('%s / %s → %s', (num, den, expected) => {
    expect(roundHalfUp(num, den)).toBe(expected)
  })

  it('throws on division by zero', () => {
    expect(() => roundHalfUp(1n, 0n)).toThrow(RangeError)
  })
})

describe('multiplyByRate', () => {
  it('rounds 0.005 up to 0.01 (half-up) via a rate', () => {
    // 0.20 × 2.5% = 0.005 → 0.01
    expect(multiplyByRate(fromPesos('0.20'), '0.025')).toBe(1)
    // 0.19 × 2.5% = 0.00475 → 0.00
    expect(multiplyByRate(fromPesos('0.19'), '0.025')).toBe(0)
  })

  it('rounds negative ties away from zero (symmetric)', () => {
    expect(multiplyByRate(fromPesos('-0.20'), '0.025')).toBe(-1)
    expect(multiplyByRate(fromPesos('0.20'), '-0.025')).toBe(-1)
    expect(multiplyByRate(fromPesos('-0.20'), '-0.025')).toBe(1)
  })

  it('computes exact products', () => {
    expect(multiplyByRate(fromPesos('100.00'), '0.025')).toBe(250)
    expect(multiplyByRate(fromPesos('10,000.00'), '0.03')).toBe(30000)
    expect(multiplyByRate(fromPesos('1234.56'), '1')).toBe(123456)
    expect(multiplyByRate(fromPesos('1234.56'), '0')).toBe(0)
    // Floats would give 1.15 * 100 = 114.99999999999999
    expect(multiplyByRate(c(115), '100')).toBe(11500)
  })

  it('accepts exact bigint ratios', () => {
    // 100.00 / 3 = 33.333… → 33.33
    expect(multiplyByRate(fromPesos('100.00'), { num: 1n, den: 3n })).toBe(3333)
    // 200.00 / 3 = 66.666… → 66.67
    expect(multiplyByRate(fromPesos('200.00'), { num: 1n, den: 3n })).toBe(6667)
    expect(multiplyByRate(c(1), { num: 1n, den: 2n })).toBe(1)
    expect(multiplyByRate(c(-1), { num: 1n, den: 2n })).toBe(-1)
    expect(multiplyByRate(c(1), { num: -1n, den: -2n })).toBe(1)
  })

  it('stays exact for huge amounts where float multiplication is not', () => {
    // MAX × 0.5 = 4503599627370495.5 → 4503599627370496
    expect(multiplyByRate(c(MAX), '0.5')).toBe(4503599627370496)
    expect(multiplyByRate(c(MAX), '1.0')).toBe(MAX)
    expect(() => multiplyByRate(c(MAX), '1.01')).toThrow(RangeError)
  })

  it.each(['', 'abc', '1/3', '0.0.1', '.5', '1e-2', '0x1', '+0.1'])('rejects rate %j', (rate) => {
    expect(() => multiplyByRate(c(100), rate)).toThrow()
  })

  it('rejects zero-denominator ratios', () => {
    expect(() => multiplyByRate(c(100), { num: 1n, den: 0n })).toThrow(RangeError)
  })

  it('parseRate returns exact ratios', () => {
    expect(parseRate('0.025')).toEqual({ num: 25n, den: 1000n })
    expect(parseRate('-1.5')).toEqual({ num: -15n, den: 10n })
    expect(parseRate({ num: 1n, den: -4n })).toEqual({ num: -1n, den: 4n })
  })
})

describe('allocate', () => {
  it('splits 100.00 over [1,1,1] as 33.34, 33.33, 33.33', () => {
    expect(allocate(fromPesos('100.00'), [1, 1, 1])).toEqual([3334, 3333, 3333])
  })

  it('is symmetric for negative totals', () => {
    expect(allocate(fromPesos('-100.00'), [1, 1, 1])).toEqual([-3334, -3333, -3333])
  })

  it('gives leftovers to the largest remainders, then the lowest index', () => {
    // 10 over [1,2,3,4]: exact 1, 2, 3, 4
    expect(allocate(c(10), [1, 2, 3, 4])).toEqual([1, 2, 3, 4])
    // 1 over [1,1]: tie → index 0
    expect(allocate(c(1), [1, 1])).toEqual([1, 0])
    // 5 over [3,3,4]: exact 1.5, 1.5, 2 → floors 1,1,2 leftover 1 → tie on .5, index 0
    expect(allocate(c(5), [3, 3, 4])).toEqual([2, 1, 2])
    // 10 over [1, 3]: exact 2.5, 7.5 → tie → index 0
    expect(allocate(c(10), [1, 3])).toEqual([3, 7])
    // 100 over [1,1,1,1,1,1,1] = 14.2857… each → leftover 2 to first two
    expect(allocate(c(100), [1, 1, 1, 1, 1, 1, 1])).toEqual([15, 15, 14, 14, 14, 14, 14])
    // largest remainder wins over a lower index: 7 over [1,2] = 2.333, 4.666 → [2, 5]
    expect(allocate(c(7), [1, 2])).toEqual([2, 5])
  })

  it('gives zero weights 0', () => {
    expect(allocate(c(101), [0, 1, 0, 1, 0])).toEqual([0, 51, 0, 50, 0])
    expect(allocate(c(1), [0, 0, 1])).toEqual([0, 0, 1])
  })

  it('handles zero totals and a single weight', () => {
    expect(allocate(c(0), [1, 2, 3])).toEqual([0, 0, 0])
    expect(allocate(c(12345), [7])).toEqual([12345])
    expect(allocate(c(-12345), [7])).toEqual([-12345])
  })

  it('accepts bigint weights and huge totals without precision loss', () => {
    const parts = allocate(c(MAX), [1n, 1n, 1n])
    expect(parts).toEqual([3002399751580331, 3002399751580330, 3002399751580330])
    expect(sum(parts)).toBe(MAX)
    const weighted = allocate(c(-MAX), [c(MAX), c(1)])
    expect(sum(weighted)).toBe(-MAX)
  })

  it('throws on invalid weights', () => {
    expect(() => allocate(c(100), [])).toThrow(RangeError)
    expect(() => allocate(c(100), [0, 0])).toThrow(RangeError)
    expect(() => allocate(c(100), [1, -1])).toThrow(RangeError)
    expect(() => allocate(c(100), [1n, -1n])).toThrow(RangeError)
    expect(() => allocate(c(100), [1.5, 1])).toThrow(RangeError)
    expect(() => allocate(c(100), [NaN])).toThrow(RangeError)
  })
})

describe('splitEvenly', () => {
  it('splits into near-equal parts that sum to the total', () => {
    expect(splitEvenly(fromPesos('100.00'), 3)).toEqual([3334, 3333, 3333])
    expect(splitEvenly(c(-10), 4)).toEqual([-3, -3, -2, -2])
    expect(splitEvenly(c(0), 2)).toEqual([0, 0])
    expect(splitEvenly(c(9), 1)).toEqual([9])
  })

  it.each([0, -1, 1.5, NaN])('rejects n = %s', (n) => {
    expect(() => splitEvenly(c(100), n)).toThrow(RangeError)
  })
})

describe('formatPHP', () => {
  it('uses en-PH / PHP defaults', () => {
    expect(DEFAULT_LOCALE).toBe('en-PH')
    expect(DEFAULT_CURRENCY).toBe('PHP')
  })

  it.each([
    [123456, '₱1,234.56'],
    [-123456, '-₱1,234.56'],
    [0, '₱0.00'],
    [1, '₱0.01'],
    [-1, '-₱0.01'],
    [-50, '-₱0.50'],
    [100, '₱1.00'],
    [100000000, '₱1,000,000.00'],
    [29, '₱0.29'],
    [MAX, '₱90,071,992,547,409.91'],
    [-MAX, '-₱90,071,992,547,409.91'],
  ])('%i → %s', (input, expected) => {
    expect(formatPHP(c(input))).toBe(expected)
  })

  it('matches Intl.NumberFormat for ordinary amounts', () => {
    const nf = new Intl.NumberFormat(DEFAULT_LOCALE, {
      style: 'currency',
      currency: DEFAULT_CURRENCY,
    })
    for (const value of [0, 1, 99, 100, 123456, -123456, 987654321]) {
      expect(formatPHP(c(value))).toBe(nf.format(Number(toPesosString(c(value)))))
    }
  })
})

describe('no float arithmetic on money', () => {
  it('money.ts contains no number multiplication/division or parseFloat', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/lib/money.ts'), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(code).not.toMatch(/parseFloat|toFixed|Math\.round|Math\.floor|Math\.ceil/)
    // Every remaining `*` or `/` operator works on BigInt operands only.
    const ops = code.split('\n').filter((line) => /\s[*/]\s/.test(line))
    expect(ops.length).toBeGreaterThan(0)
    for (const line of ops) {
      expect(line).toMatch(/\b(abs|num|den|totalWeight|w|r|whole)\b|\d+n\b/)
    }
  })
})
