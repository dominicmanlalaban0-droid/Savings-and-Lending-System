/**
 * Reminder / monitoring due dates for a loan (D2 revised).
 *
 * These dates are for reminders and overdue monitoring ONLY. They are never used to compute
 * interest: interest accrues daily on the outstanding principal (see `interest.ts`).
 */
import { addMonths, parseISODate, type ISODate } from '@/lib/dates'

/**
 * Monthly due dates starting one month after release, each computed from the release date and
 * clamped to month end: release 2026-01-31, 3 months → 2026-02-28, 2026-03-31, 2026-04-30.
 */
export function reminderDueDates(releaseDate: ISODate, termMonths: number): ISODate[] {
  parseISODate(releaseDate)
  if (!Number.isSafeInteger(termMonths) || termMonths < 1) {
    throw new RangeError(`termMonths must be a positive integer, got ${String(termMonths)}`)
  }
  return Array.from({ length: termMonths }, (_, i) => addMonths(releaseDate, i + 1))
}
