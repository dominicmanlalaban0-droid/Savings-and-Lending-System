/**
 * D19 overdue support (S25): the interest obligation of a loan at a reminder date.
 *
 * obligation(asOf) = interest accrued on [release, asOf) along the ACTUAL principal path (every
 * event dated before `asOf` is replayed, so the principal changes on each payment date), rounded
 * half-up once. Because the engine posts roundHalfUp(exact + carry) and keeps |carry| at most
 * one half (D15), Σ posted up to `asOf` equals roundHalfUp(Σ exact): this helper sums the
 * engine's postings, while the SQL twin `public.loan_interest_obligation()` rounds the exact sum
 * directly — the Vitest cross-check proves both agree on the golden fixture paths.
 *
 * A loan is overdue (D19) when the interest paid has not covered obligation(due date of the
 * latest reminder whose grace has ended); see docs/overdue.md. Pure: no I/O, no clock.
 */
import { daysBetween, type ISODate } from '@/lib/dates'
import { centavos, type Centavos } from '@/lib/money'
import {
  DEFAULT_DAY_COUNT_CONVENTION,
  openLoan,
  postInterest,
  postPayment,
  type LoanEvent,
  type LoanTerms,
} from './interest'
import { toCentavos } from './rational'

/**
 * Interest accrued on [release, asOf) along the principal path given by `events` (chronological;
 * events dated on or after `asOf` are ignored), rounded half-up (carry-consistent, D15).
 * `asOf` on or before the release date → 0.
 */
export function interestObligation(
  release: ISODate,
  principal: Centavos,
  events: readonly LoanEvent[],
  asOf: ISODate,
  terms: LoanTerms,
): Centavos {
  const convention = terms.convention ?? DEFAULT_DAY_COUNT_CONVENTION
  let state = openLoan(release, principal)
  if (daysBetween(release, asOf) <= 0) return centavos(0)
  let posted = 0n
  for (const ev of events) {
    if (daysBetween(ev.date, asOf) <= 0) continue
    const r =
      ev.type === 'payment'
        ? postPayment(state, ev.date, ev.amount, terms.rate, convention)
        : postInterest(state, ev.date, terms.rate, convention)
    posted += BigInt(r.interestPosted)
    state = r.newState
  }
  posted += BigInt(postInterest(state, asOf, terms.rate, convention).interestPosted)
  return toCentavos(posted)
}
