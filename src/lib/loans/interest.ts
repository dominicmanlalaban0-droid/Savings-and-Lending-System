/**
 * Loan interest engine — daily simple interest on the outstanding principal
 * (D2 revised, D3, D4, D14, D15, D17; spec §4 M4/M5, §11). Pure: no I/O, no clock.
 *
 * Model
 * -----
 * - Interest accrues for every day in the half-open range [from, to): the release day accrues,
 *   a payment day accrues from then on on the NEW principal (D14).
 * - Accrual is exact (BigInt rationals, never rounded per day). Interest is rounded half-up to
 *   the centavo only when it is POSTED (at a payment or a statement); the sub-centavo residual is
 *   carried forward in `carry` so that  Σ posted + final carry = Σ exact accrual  (D15).
 * - Simple interest (D17): only principal earns interest; unpaid posted interest is owed but
 *   never earns interest.
 * - Every payment goes to owed interest first, then principal (D3; no penalties — D4). Paying
 *   more than owed interest + principal is rejected. Interest after a payment accrues on the new
 *   principal.
 * - A loan is Fully Paid exactly when principal = 0 and unpaid interest = 0. Carry is then a
 *   sub-centavo residual in [-½, ½) that can never post a centavo (principal 0 accrues nothing).
 *
 * Day-count conventions (`monthlyRate` is a fraction per month, e.g. 5% = 1/20)
 * ------------------------------------------------------------------------------
 * Worked example for all three: principal ₱10,000.00 (1,000,000 centavos), 5% per month,
 * from 2026-01-15 to 2026-02-15 (31 days: 17 in January, 14 in February).
 *
 * - `actual_days_in_month` (default, D14): each day earns monthlyRate ÷ (days in THAT day's
 *   calendar month: 28/29/30/31). A full calendar month therefore earns exactly monthlyRate.
 *     1,000,000 × 1/20 × (17/31 + 14/28) = 52,419 + 11/31 centavos → posts ₱524.19, carry 11/31.
 * - `actual_365`: each day earns monthlyRate × 12 ÷ 365 (also in leap years).
 *     1,000,000 × 1/20 × 12 × 31/365 = 50,958 + 330/365 centavos → posts ₱509.59.
 * - `thirty_day`: each day earns monthlyRate ÷ 30 (actual days counted).
 *     1,000,000 × 1/20 × 31/30 = 51,666 + 2/3 centavos → posts ₱516.67.
 *
 * Rounding at posting: half-up (ties away from zero) via `roundHalfUp` (D7). The value being
 * rounded is exact accrual + carry, which is always ≥ -½; a negative value (only possible when
 * zero days accrue after a carry of exactly -½) posts 0 and stays in carry, so posted interest
 * is never negative.
 */
import { addMonths, daysBetween, daysInMonth, parseISODate, type ISODate } from '@/lib/dates'
import { centavos, roundHalfUp, type Centavos } from '@/lib/money'
import {
  addR,
  divR,
  fromInt,
  mulR,
  rational,
  subR,
  toCentavos,
  ZERO,
  type Rational,
} from './rational'

/** A monthly interest rate as an exact non-negative fraction, e.g. 5% per month = {1n, 20n}. */
export type Rate = Rational

export const DAY_COUNT_CONVENTIONS = ['actual_days_in_month', 'actual_365', 'thirty_day'] as const
export type DayCountConvention = (typeof DAY_COUNT_CONVENTIONS)[number]
export const DEFAULT_DAY_COUNT_CONVENTION: DayCountConvention = 'actual_days_in_month'

export interface LoanState {
  /** Outstanding principal, centavos. */
  readonly principal: Centavos
  /** Posted interest not yet paid, centavos (never earns interest — D17). */
  readonly unpaidInterest: Centavos
  /** Exact accrued-but-unposted residual (exact − posted), in centavos. */
  readonly carry: Rational
  /** Interest has been accrued up to (not including) this date. */
  readonly accruedFrom: ISODate
}

const DECIMAL_PATTERN = /^(\d+)(?:\.(\d+))?$/
const HUNDRED: Rational = rational(100n)

/** Parses a non-negative exact decimal string (e.g. "0.05") into a rate. No float conversion. */
export function parseRateDecimal(decimal: string): Rate {
  const m = typeof decimal === 'string' ? DECIMAL_PATTERN.exec(decimal.trim()) : null
  if (!m) throw new RangeError(`Invalid rate: "${String(decimal)}"`)
  const [, intPart = '0', frac = ''] = m
  return rational(BigInt(intPart + frac), BigInt(`1${'0'.repeat(frac.length)}`))
}

/** Parses a percent-per-month decimal string as stored in settings (e.g. "5.0000" → 1/20). */
export function parseRatePercent(percent: string): Rate {
  return divR(parseRateDecimal(percent), HUNDRED)
}

function assertRate(rate: Rate): Rate {
  const r = rational(rate.num, rate.den)
  if (r.num < 0n) throw new RangeError('Interest rate must not be negative')
  return r
}

function assertConvention(c: DayCountConvention): DayCountConvention {
  if (!DAY_COUNT_CONVENTIONS.includes(c)) throw new RangeError(`Unknown convention: ${String(c)}`)
  return c
}

/** First day of the month after `iso`'s month. */
function nextMonthStart(iso: ISODate): ISODate {
  const { year, month } = parseISODate(iso)
  const first = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
  return addMonths(first, 1)
}

/** Exact Σ over days in [from, to) of each day's fraction of a month under the convention. */
function monthFraction(from: ISODate, to: ISODate, convention: DayCountConvention): Rational {
  const days = daysBetween(from, to)
  if (days < 0) throw new RangeError(`accrual range is reversed: ${from} > ${to}`)
  if (convention === 'actual_365') return mulR(rational(BigInt(days)), rational(12n, 365n))
  if (convention === 'thirty_day') return rational(BigInt(days), 30n)
  let total = ZERO
  let cursor = from
  while (daysBetween(cursor, to) > 0) {
    const boundary = nextMonthStart(cursor)
    const segmentEnd = daysBetween(boundary, to) < 0 ? to : boundary
    const { year, month } = parseISODate(cursor)
    total = addR(
      total,
      rational(BigInt(daysBetween(cursor, segmentEnd)), BigInt(daysInMonth(year, month))),
    )
    cursor = segmentEnd
  }
  return total
}

/**
 * Exact interest in centavos (rational) on `principal` for the days in [from, to).
 * from > to throws; from == to → 0.
 */
export function accrueExact(
  principal: Centavos,
  monthlyRate: Rate,
  from: ISODate,
  to: ISODate,
  convention: DayCountConvention = DEFAULT_DAY_COUNT_CONVENTION,
): Rational {
  const p = fromInt(principal)
  if (p.num < 0n) throw new RangeError('principal must not be negative')
  const fraction = monthFraction(from, to, assertConvention(convention))
  return mulR(mulR(p, assertRate(monthlyRate)), fraction)
}

/** Posting rounding: half-up to the centavo; never negative (see header). */
function postRound(exact: Rational): bigint {
  return exact.num < 0n ? 0n : roundHalfUp(exact.num, exact.den)
}

/** A loan freshly released on `release` with `principal` outstanding. */
export function openLoan(release: ISODate, principal: Centavos): LoanState {
  parseISODate(release)
  if (centavos(principal) <= 0) throw new RangeError('principal must be positive')
  return { principal, unpaidInterest: centavos(0), carry: ZERO, accruedFrom: release }
}

function assertState(state: LoanState): void {
  if (centavos(state.principal) < 0) throw new RangeError('state.principal is negative')
  if (centavos(state.unpaidInterest) < 0) throw new RangeError('state.unpaidInterest is negative')
  rational(state.carry.num, state.carry.den)
  parseISODate(state.accruedFrom)
}

export interface InterestPosting {
  /** Exact interest accrued for [state.accruedFrom, date) (excluding carry). */
  readonly exactAccrued: Rational
  /** Centavos posted: roundHalfUp(exactAccrued + carry). */
  readonly interestPosted: Centavos
  readonly newState: LoanState
}

/**
 * Posts accrued interest up to `date` without a payment (statement / quote basis).
 * Throws if `date` is before `state.accruedFrom`.
 */
export function postInterest(
  state: LoanState,
  date: ISODate,
  rate: Rate,
  convention: DayCountConvention = DEFAULT_DAY_COUNT_CONVENTION,
): InterestPosting {
  assertState(state)
  if (daysBetween(state.accruedFrom, date) < 0) {
    throw new RangeError(`date ${date} is before accruedFrom ${state.accruedFrom}`)
  }
  const exactAccrued = accrueExact(state.principal, rate, state.accruedFrom, date, convention)
  const withCarry = addR(exactAccrued, state.carry)
  const posted = postRound(withCarry)
  const carry = subR(withCarry, rational(posted))
  return {
    exactAccrued,
    interestPosted: toCentavos(posted),
    newState: {
      principal: state.principal,
      unpaidInterest: toCentavos(BigInt(state.unpaidInterest) + posted),
      carry,
      accruedFrom: date,
    },
  }
}

export interface PaymentResult {
  readonly exactAccrued: Rational
  readonly interestPosted: Centavos
  readonly interestPaid: Centavos
  readonly principalPaid: Centavos
  readonly newState: LoanState
}

export class OverpaymentError extends RangeError {
  constructor(
    readonly amount: Centavos,
    readonly payoff: Centavos,
  ) {
    super(`Payment ${amount} exceeds the total owed ${payoff} (D3: overpayments are rejected)`)
    this.name = 'OverpaymentError'
  }
}

/**
 * Applies a payment on `date`: posts accrued interest, then pays owed interest first and the
 * rest to principal (D3). Rejects amount ≤ 0, amount > owed interest + principal, and a date
 * before `state.accruedFrom`. Several payments on one date are fine (the later ones accrue 0 days).
 */
export function postPayment(
  state: LoanState,
  date: ISODate,
  amount: Centavos,
  rate: Rate,
  convention: DayCountConvention = DEFAULT_DAY_COUNT_CONVENTION,
): PaymentResult {
  const amt = BigInt(centavos(amount))
  if (amt <= 0n) throw new RangeError('payment amount must be positive')
  const {
    exactAccrued,
    interestPosted,
    newState: posted,
  } = postInterest(state, date, rate, convention)
  const owedInterest = BigInt(posted.unpaidInterest)
  const principal = BigInt(posted.principal)
  if (amt > owedInterest + principal) {
    throw new OverpaymentError(amount, toCentavos(owedInterest + principal))
  }
  const interestPaid = amt < owedInterest ? amt : owedInterest
  const principalPaid = amt - interestPaid
  return {
    exactAccrued,
    interestPosted,
    interestPaid: toCentavos(interestPaid),
    principalPaid: toCentavos(principalPaid),
    newState: {
      ...posted,
      principal: toCentavos(principal - principalPaid),
      unpaidInterest: toCentavos(owedInterest - interestPaid),
    },
  }
}

export interface Quote {
  /** Unpaid interest + interest that would post on `date`. */
  readonly interestDue: Centavos
  readonly principal: Centavos
  /** interestDue + principal: the exact amount that fully pays the loan on `date`. */
  readonly payoff: Centavos
}

/** What is owed on `date`, without changing `state`. */
export function quote(
  state: LoanState,
  date: ISODate,
  rate: Rate,
  convention: DayCountConvention = DEFAULT_DAY_COUNT_CONVENTION,
): Quote {
  const { newState } = postInterest(state, date, rate, convention)
  return {
    interestDue: newState.unpaidInterest,
    principal: newState.principal,
    payoff: toCentavos(BigInt(newState.unpaidInterest) + BigInt(newState.principal)),
  }
}

/** Fully Paid exactly when principal = 0 and unpaid interest = 0. */
export function isFullyPaid(state: LoanState): boolean {
  return state.principal === 0 && state.unpaidInterest === 0
}

export type LoanEvent =
  | { readonly type: 'payment'; readonly date: ISODate; readonly amount: Centavos }
  /** Interest posting without payment (statement). */
  | { readonly type: 'posting'; readonly date: ISODate }

export interface LoanTerms {
  readonly rate: Rate
  readonly convention?: DayCountConvention
}

export interface ReplayRow {
  readonly type: LoanEvent['type']
  readonly date: ISODate
  readonly payment: Centavos
  readonly exactAccrued: Rational
  readonly interestPosted: Centavos
  readonly interestPaid: Centavos
  readonly principalPaid: Centavos
  readonly unpaidInterest: Centavos
  readonly principalAfter: Centavos
  readonly carry: Rational
  /** Payoff quote on the event date, before the event is applied. */
  readonly payoffBefore: Centavos
}

export interface ReplayResult {
  readonly state: LoanState
  readonly rows: readonly ReplayRow[]
}

/**
 * Recomputes a loan from its release and events, in the given order (audit / recalculation).
 * Throws if any event is invalid (non-chronological, overpayment, non-positive payment).
 */
export function replay(
  release: ISODate,
  principal: Centavos,
  events: readonly LoanEvent[],
  terms: LoanTerms,
): ReplayResult {
  const convention = terms.convention ?? DEFAULT_DAY_COUNT_CONVENTION
  let state = openLoan(release, principal)
  const rows: ReplayRow[] = []
  for (const ev of events) {
    const payoffBefore = quote(state, ev.date, terms.rate, convention).payoff
    const zero = centavos(0)
    const r =
      ev.type === 'payment'
        ? postPayment(state, ev.date, ev.amount, terms.rate, convention)
        : {
            ...postInterest(state, ev.date, terms.rate, convention),
            interestPaid: zero,
            principalPaid: zero,
          }
    state = r.newState
    rows.push({
      type: ev.type,
      date: ev.date,
      payment: ev.type === 'payment' ? centavos(ev.amount) : zero,
      exactAccrued: r.exactAccrued,
      interestPosted: r.interestPosted,
      interestPaid: r.interestPaid,
      principalPaid: r.principalPaid,
      unpaidInterest: state.unpaidInterest,
      principalAfter: state.principal,
      carry: state.carry,
      payoffBefore,
    })
  }
  return { state, rows }
}
