/**
 * Calendar-date helpers for due dates (D4).
 *
 * Dates are plain ISO calendar dates (`YYYY-MM-DD`) with no time or timezone component.
 * All arithmetic is done on UTC day numbers, so results never depend on the host timezone
 * or DST. "Today" for business rules is the current date in Asia/Manila.
 */

/** An ISO calendar date string, `YYYY-MM-DD`. */
export type ISODate = string

export interface CalendarDate {
  readonly year: number
  /** 1–12 */
  readonly month: number
  /** 1–31 */
  readonly day: number
}

export const MANILA_TIME_ZONE = 'Asia/Manila'
/** D4: an installment/loan is overdue only once today is after due date + 5 days. */
export const DEFAULT_GRACE_DAYS = 5

const MS_PER_DAY = 86_400_000
const ISO_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

function validate(year: number, month: number, day: number): CalendarDate {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month)
  ) {
    throw new RangeError(`Invalid calendar date: ${year}-${month}-${day}`)
  }
  return { year, month, day }
}

/** Parses a strict `YYYY-MM-DD` string into a validated calendar date (rejects 2025-02-30). */
export function parseISODate(iso: ISODate): CalendarDate {
  const match = typeof iso === 'string' ? ISO_PATTERN.exec(iso) : null
  if (!match) throw new RangeError(`Invalid ISO date: "${String(iso)}"`)
  return validate(Number(match[1]), Number(match[2]), Number(match[3]))
}

/** Formats a calendar date as `YYYY-MM-DD`. */
export function formatISODate(date: CalendarDate): ISODate {
  const { year, month, day } = validate(date.year, date.month, date.day)
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Day number since 1970-01-01, computed in UTC so no local timezone/DST is involved. */
function toDayNumber(d: CalendarDate): number {
  const date = new Date(0)
  date.setUTCFullYear(d.year, d.month - 1, d.day)
  return Math.round(date.getTime() / MS_PER_DAY)
}

function fromDayNumber(dayNumber: number): CalendarDate {
  const date = new Date(dayNumber * MS_PER_DAY)
  return validate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
}

function assertInteger(n: number, name: string): void {
  if (!Number.isSafeInteger(n)) throw new RangeError(`${name} must be an integer, got ${n}`)
}

export function addDays(iso: ISODate, days: number): ISODate {
  assertInteger(days, 'days')
  return formatISODate(fromDayNumber(toDayNumber(parseISODate(iso)) + days))
}

/**
 * Adds calendar months, clamping to the last day of the target month:
 * 2025-01-31 + 1 → 2025-02-28, 2024-01-31 + 1 → 2024-02-29, 2025-03-31 - 1 → 2025-02-28.
 */
export function addMonths(iso: ISODate, months: number): ISODate {
  assertInteger(months, 'months')
  const { year, month, day } = parseISODate(iso)
  const index = year * 12 + (month - 1) + months
  const newYear = Math.floor(index / 12)
  const newMonth = index - newYear * 12 + 1
  if (newYear < 1 || newYear > 9999) throw new RangeError('addMonths: result out of range')
  return formatISODate({
    year: newYear,
    month: newMonth,
    day: Math.min(day, daysInMonth(newYear, newMonth)),
  })
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: ISODate, to: ISODate): number {
  return toDayNumber(parseISODate(to)) - toDayNumber(parseISODate(from))
}

/** Today's calendar date in Asia/Manila (UTC+8), regardless of the host timezone. */
export function todayInManila(now: Date = new Date()): ISODate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: MANILA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value)
  return formatISODate({ year: get('year'), month: get('month'), day: get('day') })
}

/**
 * D4: true when `today` is strictly after `dueDate + graceDays`.
 * With the default 5-day grace, due 2025-01-10 is overdue from 2025-01-16, not on 2025-01-15.
 */
export function isAfterGrace(
  dueDate: ISODate,
  today: ISODate,
  graceDays: number = DEFAULT_GRACE_DAYS,
): boolean {
  assertInteger(graceDays, 'graceDays')
  if (graceDays < 0) throw new RangeError('graceDays must not be negative')
  return daysBetween(dueDate, today) > graceDays
}

/** D26: the validation message for an actual transaction dated after today (Asia/Manila). */
export const FUTURE_TRANSACTION_MESSAGE = 'Actual transactions cannot be dated in the future'

/**
 * D26: true when `iso` is after today's calendar date in Asia/Manila (`now` injectable for
 * tests). The Manila day flips at 16:00 UTC. Returns false for a value that is not a valid
 * `YYYY-MM-DD` date (format errors are reported by the field's own rule).
 */
export function isFutureManila(iso: ISODate, now: Date = new Date()): boolean {
  try {
    parseISODate(iso)
  } catch {
    return false
  }
  return daysBetween(todayInManila(now), iso) > 0
}
