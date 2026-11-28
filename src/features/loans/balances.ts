/**
 * Loan balances, quotes and statements (S24, spec §4 M4/M5, §5, §11; D2 revised, D3, D14, D15,
 * D17).
 *
 * Everything here is READ from the database, which derives it (nothing is hand-maintained):
 *   - `loan_balances` (view): principal, Σ principal / interest / total paid from the verified
 *     repayments' allocations, outstanding principal and posted-but-unpaid interest from
 *     `loan_state` (the replay of those allocations), last posting date.
 *   - `loan_quote()` (read-only RPC): interest accrued since the last posting as of a date
 *     (default: today in Asia/Manila, decided by the server), unpaid interest total and payoff.
 *   - `loan_statement` (view): one row per verified repayment and its allocation.
 *
 * Paid interest is never shown as unpaid: "interest due" is only the posted-unpaid interest
 * plus interest accrued after the last posting; interest paid comes from the allocations.
 * The parsers check the identities (outstanding = principal − paid, unpaid = posted − paid,
 * payoff = interest due + principal) with bigint arithmetic and refuse inconsistent rows rather
 * than display wrong money. bigint columns are selected as text and parsed exactly.
 */
import { parseCentavos } from '@/features/finance/ledger'
import type { Database } from '@/lib/database.types'
import type { Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { loanStateQueryKey, PAYABLE_STATUSES } from './repayments'

type LoanStatus = Database['public']['Enums']['loan_status']
type BigintText = string | number

export const BALANCES_LOAD_FAILED = 'Could not load the loan balances.'
export const STATEMENT_LOAD_FAILED = 'Could not load the loan statement.'
export const BALANCES_INCONSISTENT = 'The loan balances do not reconcile. Please contact support.'
export const INTEREST_DUE_NOTE =
  'Interest accrues daily on the remaining principal. Interest already paid is never included.'

const big = (c: Centavos): bigint => BigInt(c)

function inconsistent(what: string): never {
  throw new RangeError(`Inconsistent loan balances: ${what}`)
}

/* ---------------------------------------------------------------------------------------------- */
/* loan_balances                                                                                   */
/* ---------------------------------------------------------------------------------------------- */

export const LOAN_BALANCE_COLUMNS =
  'loan_id, loan_code, member_id, status, loan_date, principal_centavos::text, ' +
  'principal_paid_centavos::text, interest_posted_centavos::text, ' +
  'interest_paid_centavos::text, principal_outstanding_centavos::text, ' +
  'unpaid_interest_posted_centavos::text, last_posted_on, total_paid_centavos::text, ' +
  'repayment_count'

export type LoanBalanceRow = {
  loan_id: string
  loan_code: string
  member_id: string
  status: LoanStatus
  loan_date: string | null
  principal_centavos: BigintText
  principal_paid_centavos: BigintText
  interest_posted_centavos: BigintText
  interest_paid_centavos: BigintText
  principal_outstanding_centavos: BigintText
  unpaid_interest_posted_centavos: BigintText
  last_posted_on: string
  total_paid_centavos: BigintText
  repayment_count: number
}

export type LoanBalances = {
  loanId: string
  code: string
  status: LoanStatus
  principal: Centavos
  principalPaid: Centavos
  interestPosted: Centavos
  interestPaid: Centavos
  principalOutstanding: Centavos
  /** Posted at repayments and not yet paid. */
  unpaidInterestPosted: Centavos
  lastPostedOn: string
  totalPaid: Centavos
  repaymentCount: number
}

export function toLoanBalances(row: LoanBalanceRow): LoanBalances {
  const b: LoanBalances = {
    loanId: row.loan_id,
    code: row.loan_code,
    status: row.status,
    principal: parseCentavos(row.principal_centavos),
    principalPaid: parseCentavos(row.principal_paid_centavos),
    interestPosted: parseCentavos(row.interest_posted_centavos),
    interestPaid: parseCentavos(row.interest_paid_centavos),
    principalOutstanding: parseCentavos(row.principal_outstanding_centavos),
    unpaidInterestPosted: parseCentavos(row.unpaid_interest_posted_centavos),
    lastPostedOn: row.last_posted_on,
    totalPaid: parseCentavos(row.total_paid_centavos),
    repaymentCount: row.repayment_count,
  }
  if (big(b.principalOutstanding) !== big(b.principal) - big(b.principalPaid)) {
    inconsistent('remaining principal ≠ principal − principal paid')
  }
  if (big(b.unpaidInterestPosted) !== big(b.interestPosted) - big(b.interestPaid)) {
    inconsistent('unpaid interest ≠ interest posted − interest paid')
  }
  if (big(b.totalPaid) !== big(b.principalPaid) + big(b.interestPaid)) {
    inconsistent('total paid ≠ principal paid + interest paid')
  }
  if (b.principalOutstanding < 0 || b.unpaidInterestPosted < 0) inconsistent('negative balance')
  return b
}

/** One released loan's balances (RLS: admins, or the borrower); null when not released. */
export async function fetchLoanBalances(
  client: TypedSupabaseClient,
  loanId: string,
): Promise<LoanBalances | null> {
  const { data, error } = await client
    .from('loan_balances')
    .select(LOAN_BALANCE_COLUMNS)
    .eq('loan_id', loanId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? toLoanBalances(data as unknown as LoanBalanceRow) : null
}

/* ---------------------------------------------------------------------------------------------- */
/* loan_quote()                                                                                    */
/* ---------------------------------------------------------------------------------------------- */

export const LOAN_QUOTE_COLUMNS =
  'loan_id, as_of, last_posted_on, days, principal_outstanding_centavos::text, ' +
  'unpaid_interest_posted_centavos::text, interest_accrued_since_last_posting_centavos::text, ' +
  'unpaid_interest_total_centavos::text, payoff_centavos::text'

export type LoanQuoteRow = {
  loan_id: string
  as_of: string
  last_posted_on: string
  days: number
  principal_outstanding_centavos: BigintText
  unpaid_interest_posted_centavos: BigintText
  interest_accrued_since_last_posting_centavos: BigintText
  unpaid_interest_total_centavos: BigintText
  payoff_centavos: BigintText
}

export type LoanQuote = {
  loanId: string
  asOf: string
  lastPostedOn: string
  days: number
  principalOutstanding: Centavos
  unpaidInterestPosted: Centavos
  /** Interest accrued since the last posting (rounded with the carry, D15) — not yet posted. */
  interestAccrued: Centavos
  /** Interest due on `asOf`: posted unpaid + newly accrued. Never includes paid interest. */
  interestDue: Centavos
  payoff: Centavos
}

export function toLoanQuote(row: LoanQuoteRow): LoanQuote {
  const q: LoanQuote = {
    loanId: row.loan_id,
    asOf: row.as_of,
    lastPostedOn: row.last_posted_on,
    days: row.days,
    principalOutstanding: parseCentavos(row.principal_outstanding_centavos),
    unpaidInterestPosted: parseCentavos(row.unpaid_interest_posted_centavos),
    interestAccrued: parseCentavos(row.interest_accrued_since_last_posting_centavos),
    interestDue: parseCentavos(row.unpaid_interest_total_centavos),
    payoff: parseCentavos(row.payoff_centavos),
  }
  if (big(q.interestDue) !== big(q.unpaidInterestPosted) + big(q.interestAccrued)) {
    inconsistent('interest due ≠ unpaid posted + accrued')
  }
  if (big(q.payoff) !== big(q.interestDue) + big(q.principalOutstanding)) {
    inconsistent('payoff ≠ interest due + principal')
  }
  return q
}

/** Read-only quote; `asOf` omitted → the server's today (Asia/Manila). */
export async function fetchLoanQuote(
  client: TypedSupabaseClient,
  loanId: string,
  asOf?: string,
): Promise<LoanQuote> {
  const args = asOf === undefined ? { p_loan_id: loanId } : { p_loan_id: loanId, p_as_of: asOf }
  const { data, error } = await client.rpc('loan_quote', args).select(LOAN_QUOTE_COLUMNS)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as unknown as LoanQuoteRow[]
  const row = rows[0]
  if (rows.length !== 1 || !row) throw new Error('The loan quote is unavailable.')
  return toLoanQuote(row)
}

/* ---------------------------------------------------------------------------------------------- */
/* loan_statement                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

export const LOAN_STATEMENT_COLUMNS =
  'repayment_id, posting_seq, repayment_code, paid_on, amount_centavos::text, accrued_from, ' +
  'accrued_to, days, interest_posted_centavos::text, interest_paid_centavos::text, ' +
  'principal_paid_centavos::text, unpaid_interest_after_centavos::text, ' +
  'principal_after_centavos::text'

export type LoanStatementRow = {
  repayment_id: string
  posting_seq: number
  repayment_code: string
  paid_on: string
  amount_centavos: BigintText
  accrued_from: string
  accrued_to: string
  days: number
  interest_posted_centavos: BigintText
  interest_paid_centavos: BigintText
  principal_paid_centavos: BigintText
  unpaid_interest_after_centavos: BigintText
  principal_after_centavos: BigintText
}

export type StatementLine = {
  id: string
  seq: number
  code: string
  paidOn: string
  amount: Centavos
  days: number
  interestPosted: Centavos
  interestPaid: Centavos
  principalPaid: Centavos
  unpaidInterestAfter: Centavos
  principalAfter: Centavos
}

export function toStatementLine(row: LoanStatementRow): StatementLine {
  const s: StatementLine = {
    id: row.repayment_id,
    seq: row.posting_seq,
    code: row.repayment_code,
    paidOn: row.paid_on,
    amount: parseCentavos(row.amount_centavos),
    days: row.days,
    interestPosted: parseCentavos(row.interest_posted_centavos),
    interestPaid: parseCentavos(row.interest_paid_centavos),
    principalPaid: parseCentavos(row.principal_paid_centavos),
    unpaidInterestAfter: parseCentavos(row.unpaid_interest_after_centavos),
    principalAfter: parseCentavos(row.principal_after_centavos),
  }
  if (big(s.amount) !== big(s.interestPaid) + big(s.principalPaid)) {
    inconsistent(`${s.code}: amount ≠ interest paid + principal paid`)
  }
  return s
}

/** The loan's statement (verified repayments only), in posting order. */
export async function fetchLoanStatement(
  client: TypedSupabaseClient,
  loanId: string,
): Promise<StatementLine[]> {
  const { data, error } = await client
    .from('loan_statement')
    .select(LOAN_STATEMENT_COLUMNS)
    .eq('loan_id', loanId)
    .order('posting_seq')
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as LoanStatementRow[]).map(toStatementLine)
}

/* ---------------------------------------------------------------------------------------------- */
/* Member dashboard totals                                                                         */
/* ---------------------------------------------------------------------------------------------- */

export type MyLoanTotals = {
  activeLoans: number
  /** Σ remaining principal of the caller's active / partially paid / overdue loans. */
  outstandingPrincipal: bigint
  /** Σ interest due today (posted unpaid + accrued since the last posting) of those loans. */
  outstandingInterest: bigint
}

export const ZERO_LOAN_TOTALS: MyLoanTotals = {
  activeLoans: 0,
  outstandingPrincipal: 0n,
  outstandingInterest: 0n,
}

/**
 * The caller's own open loans (RLS isolates the rows; no member id is sent), summed exactly in
 * bigint. Interest is the server's quote as of today for each loan.
 */
export async function fetchMyLoanTotals(client: TypedSupabaseClient): Promise<MyLoanTotals> {
  const { data, error } = await client
    .from('loan_balances')
    .select(LOAN_BALANCE_COLUMNS)
    .in('status', [...PAYABLE_STATUSES])
  if (error) throw new Error(error.message)
  const loans = ((data ?? []) as unknown as LoanBalanceRow[]).map(toLoanBalances)
  const quotes = await Promise.all(loans.map((l) => fetchLoanQuote(client, l.loanId)))
  let principal = 0n
  let interest = 0n
  for (const q of quotes) {
    principal += big(q.principalOutstanding)
    interest += big(q.interestDue)
  }
  return {
    activeLoans: loans.length,
    outstandingPrincipal: principal,
    outstandingInterest: interest,
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Cache keys — nested under the loan-state key so recording a repayment refreshes them.          */
/* ---------------------------------------------------------------------------------------------- */

export const loanBalancesQueryKey = (loanId: string) =>
  [...loanStateQueryKey(loanId), 'balances'] as const
export const loanQuoteQueryKey = (loanId: string) =>
  [...loanStateQueryKey(loanId), 'quote-today'] as const
export const loanStatementQueryKey = (loanId: string) =>
  [...loanStateQueryKey(loanId), 'statement'] as const
export const myLoanTotalsQueryKey = (userId: string) =>
  ['portal', 'my-loan-totals', userId] as const
