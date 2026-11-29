import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GRACE_DAYS,
  FUTURE_TRANSACTION_MESSAGE,
  addDays,
  addMonths,
  daysBetween,
  daysInMonth,
  formatISODate,
  isAfterGrace,
  isFutureManila,
  parseISODate,
  todayInManila,
} from './dates'

describe('parseISODate / formatISODate', () => {
  it('round-trips valid dates', () => {
    expect(parseISODate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 })
    expect(formatISODate({ year: 2025, month: 1, day: 5 })).toBe('2025-01-05')
    expect(formatISODate(parseISODate('0001-01-01'))).toBe('0001-01-01')
  })

  it.each([
    '2025-02-29',
    '2025-02-30',
    '2025-04-31',
    '2025-13-01',
    '2025-00-10',
    '2025-01-00',
    '2025-1-1',
    '2025-01-01T00:00:00Z',
    '20250101',
    '',
    'not a date',
    '1900-02-29',
  ])('rejects %j', (input) => {
    expect(() => parseISODate(input)).toThrow(RangeError)
  })

  it('accepts century leap years', () => {
    expect(parseISODate('2000-02-29').day).toBe(29)
  })

  it('rejects invalid date parts when formatting', () => {
    expect(() => formatISODate({ year: 2025, month: 2, day: 29 })).toThrow(RangeError)
  })
})

describe('addDays / daysBetween', () => {
  it('crosses month, year and leap boundaries', () => {
    expect(addDays('2025-01-31', 1)).toBe('2025-02-01')
    expect(addDays('2024-12-31', 1)).toBe('2025-01-01')
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2025-02-28', 1)).toBe('2025-03-01')
    expect(addDays('2025-03-01', -1)).toBe('2025-02-28')
    expect(addDays('2025-06-15', 0)).toBe('2025-06-15')
    expect(addDays('0099-12-31', 1)).toBe('0100-01-01')
  })

  it('counts days between dates', () => {
    expect(daysBetween('2025-01-01', '2025-12-31')).toBe(364)
    expect(daysBetween('2024-01-01', '2025-01-01')).toBe(366)
    expect(daysBetween('2025-03-10', '2025-03-01')).toBe(-9)
    expect(daysBetween('2025-03-30', '2025-03-31')).toBe(1)
  })

  it('rejects non-integer day counts', () => {
    expect(() => addDays('2025-01-01', 1.5)).toThrow(RangeError)
  })

  it('daysBetween ∘ addDays is consistent', () => {
    const iso = fc
      .date({
        min: new Date('1900-01-01T00:00:00Z'),
        max: new Date('2200-12-31T00:00:00Z'),
        noInvalidDate: true,
      })
      .map((d) => d.toISOString().slice(0, 10))
    fc.assert(
      fc.property(iso, fc.integer({ min: -100_000, max: 100_000 }), (date, n) => {
        expect(daysBetween(date, addDays(date, n))).toBe(n)
      }),
    )
  })
})

describe('addMonths', () => {
  it('clamps to month end', () => {
    expect(addMonths('2025-01-31', 1)).toBe('2025-02-28')
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
    expect(addMonths('2025-03-31', 1)).toBe('2025-04-30')
    expect(addMonths('2025-03-31', -1)).toBe('2025-02-28')
    expect(addMonths('2025-01-15', 1)).toBe('2025-02-15')
    expect(addMonths('2025-11-30', 2)).toBe('2026-01-30')
    expect(addMonths('2025-01-31', 12)).toBe('2026-01-31')
    expect(addMonths('2025-01-31', -13)).toBe('2023-12-31')
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28')
  })

  it('does not chain clamping (each call is from the original day)', () => {
    expect(addMonths('2025-01-31', 2)).toBe('2025-03-31')
  })

  it('never overflows into the next month', () => {
    const iso = fc
      .record({
        year: fc.integer({ min: 1900, max: 2200 }),
        month: fc.integer({ min: 1, max: 12 }),
        day: fc.integer({ min: 1, max: 31 }),
      })
      .filter(({ year, month, day }) => day <= daysInMonth(year, month))
      .map(formatISODate)
    fc.assert(
      fc.property(iso, fc.integer({ min: -1200, max: 1200 }), (date, n) => {
        const start = parseISODate(date)
        const result = parseISODate(addMonths(date, n))
        const monthIndex = start.year * 12 + start.month - 1 + n
        expect(result.year * 12 + result.month - 1).toBe(monthIndex)
        expect(result.day).toBe(Math.min(start.day, daysInMonth(result.year, result.month)))
      }),
      { numRuns: 1000 },
    )
  })
})

describe('todayInManila', () => {
  it('uses UTC+8 regardless of host timezone', () => {
    // 2025-01-31T15:59:59Z is 23:59:59 in Manila; 16:00:00Z is the next day there.
    expect(todayInManila(new Date('2025-01-31T15:59:59Z'))).toBe('2025-01-31')
    expect(todayInManila(new Date('2025-01-31T16:00:00Z'))).toBe('2025-02-01')
    expect(todayInManila(new Date('2024-12-31T16:00:00Z'))).toBe('2025-01-01')
  })

  it('defaults to now', () => {
    expect(todayInManila()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('isAfterGrace (D4)', () => {
  it('defaults to a 5-day grace period', () => {
    expect(DEFAULT_GRACE_DAYS).toBe(5)
  })

  it('is overdue only when today > due + grace', () => {
    expect(isAfterGrace('2025-01-10', '2025-01-10')).toBe(false)
    expect(isAfterGrace('2025-01-10', '2025-01-15')).toBe(false)
    expect(isAfterGrace('2025-01-10', '2025-01-16')).toBe(true)
    expect(isAfterGrace('2025-01-10', '2025-01-09')).toBe(false)
    expect(isAfterGrace('2025-02-26', '2025-03-03')).toBe(false)
    expect(isAfterGrace('2025-02-26', '2025-03-04')).toBe(true)
  })

  it('supports a custom grace period', () => {
    expect(isAfterGrace('2025-01-10', '2025-01-11', 0)).toBe(true)
    expect(isAfterGrace('2025-01-10', '2025-01-10', 0)).toBe(false)
    expect(() => isAfterGrace('2025-01-10', '2025-01-11', -1)).toThrow(RangeError)
    expect(() => isAfterGrace('2025-01-10', '2025-01-11', 1.5)).toThrow(RangeError)
  })
})

describe('isFutureManila (D26)', () => {
  const beforeFlip = new Date('2026-03-10T15:59:59Z') // 23:59:59 on 2026-03-10 in Manila
  const afterFlip = new Date('2026-03-10T16:00:00Z') // 00:00:00 on 2026-03-11 in Manila

  it('is true only for dates after today in Manila', () => {
    expect(isFutureManila('2026-03-11', beforeFlip)).toBe(true)
    expect(isFutureManila('2026-03-10', beforeFlip)).toBe(false)
    expect(isFutureManila('2025-03-10', beforeFlip)).toBe(false)
  })

  it('flips at 16:00 UTC (Manila midnight)', () => {
    expect(isFutureManila('2026-03-11', afterFlip)).toBe(false)
    expect(isFutureManila('2026-03-12', afterFlip)).toBe(true)
    expect(isFutureManila('2026-01-01', new Date('2025-12-31T15:59:59Z'))).toBe(true)
    expect(isFutureManila('2026-01-01', new Date('2025-12-31T16:00:00Z'))).toBe(false)
  })

  it('returns false for values that are not valid ISO dates (format rules report those)', () => {
    expect(isFutureManila('', beforeFlip)).toBe(false)
    expect(isFutureManila('2999-02-30', beforeFlip)).toBe(false)
    expect(isFutureManila('tomorrow', beforeFlip)).toBe(false)
  })

  it('agrees with todayInManila for any instant', () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date('2000-01-01T00:00:00Z'),
          max: new Date('2099-12-31T00:00:00Z'),
          noInvalidDate: true,
        }),
        fc.integer({ min: -400, max: 400 }),
        (now, offset) => {
          const day = addDays(todayInManila(now), offset)
          expect(isFutureManila(day, now)).toBe(offset > 0)
        },
      ),
      { numRuns: 500 },
    )
  })

  it('exposes the D26 validation message', () => {
    expect(FUTURE_TRANSACTION_MESSAGE).toBe('Actual transactions cannot be dated in the future')
  })
})
