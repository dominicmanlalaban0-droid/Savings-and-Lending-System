import { useQuery } from '@tanstack/react-query'
import { Card } from '@/components/ui/cards'
import { formatPHP } from '@/lib/money'
import {
  BALANCES_INCONSISTENT,
  BALANCES_LOAD_FAILED,
  fetchLoanBalances,
  fetchLoanQuote,
  fetchLoanStatement,
  INTEREST_DUE_NOTE,
  loanBalancesQueryKey,
  loanQuoteQueryKey,
  loanStatementQueryKey,
  STATEMENT_LOAD_FAILED,
  type LoanBalances,
  type LoanQuote,
} from './balances'
import type { GetClient } from './loans'

function loadError(err: unknown): string {
  return err instanceof RangeError ? BALANCES_INCONSISTENT : BALANCES_LOAD_FAILED
}

function BalancesPanel({ balances: b, quote: q }: { balances: LoanBalances; quote: LoanQuote }) {
  const rows: [string, string, string][] = [
    ['principal', 'Principal', formatPHP(b.principal)],
    ['principal-paid', 'Principal paid', formatPHP(b.principalPaid)],
    ['interest-paid', 'Interest paid', formatPHP(b.interestPaid)],
    ['remaining-principal', 'Remaining principal', formatPHP(q.principalOutstanding)],
    ['interest-due', `Interest due as of ${q.asOf}`, formatPHP(q.interestDue)],
    ['payoff', 'Total outstanding (payoff)', formatPHP(q.payoff)],
  ]
  return (
    <div className="flex flex-col gap-2">
      <dl
        data-testid="loan-balances"
        className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm"
      >
        {rows.map(([id, label, value]) => (
          <div key={id} className="contents" data-testid={`bal-${id}`}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        {`${INTEREST_DUE_NOTE} Unpaid interest posted ${formatPHP(q.unpaidInterestPosted)} + ` +
          `accrued since ${q.lastPostedOn} (${q.days} day${q.days === 1 ? '' : 's'}) ` +
          `${formatPHP(q.interestAccrued)}.`}
      </p>
    </div>
  )
}

/** Verified repayments with their interest-first allocation, in posting order. */
export function LoanStatement({ loanId, getClient }: { loanId: string; getClient: GetClient }) {
  const statement = useQuery({
    queryKey: loanStatementQueryKey(loanId),
    queryFn: async () => fetchLoanStatement(await getClient(), loanId),
  })
  if (statement.isError) {
    return (
      <p role="alert" className="text-sm text-danger">
        {statement.error instanceof RangeError ? BALANCES_INCONSISTENT : STATEMENT_LOAD_FAILED}
      </p>
    )
  }
  if (statement.isPending) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (statement.data.length === 0) {
    return <p className="text-sm text-muted-foreground">No verified repayments yet.</p>
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" aria-label="Loan statement">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="pr-4 font-medium">Repayment ID</th>
            <th className="pr-4 font-medium">Paid on</th>
            <th className="pr-4 text-right font-medium">Amount</th>
            <th className="pr-4 text-right font-medium">Interest posted</th>
            <th className="pr-4 text-right font-medium">Interest paid</th>
            <th className="pr-4 text-right font-medium">Principal paid</th>
            <th className="pr-4 text-right font-medium">Unpaid interest after</th>
            <th className="text-right font-medium">Principal after</th>
          </tr>
        </thead>
        <tbody>
          {statement.data.map((s) => (
            <tr key={s.id}>
              <td className="pr-4">{s.code}</td>
              <td className="pr-4">{s.paidOn}</td>
              <td className="pr-4 text-right tabular-nums">{formatPHP(s.amount)}</td>
              <td className="pr-4 text-right tabular-nums">{formatPHP(s.interestPosted)}</td>
              <td className="pr-4 text-right tabular-nums">{formatPHP(s.interestPaid)}</td>
              <td className="pr-4 text-right tabular-nums">{formatPHP(s.principalPaid)}</td>
              <td className="pr-4 text-right tabular-nums">{formatPHP(s.unpaidInterestAfter)}</td>
              <td className="text-right tabular-nums">{formatPHP(s.principalAfter)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Balances panel (from `loan_balances` + today's `loan_quote()`) and statement table of a
 * released loan. Used on the admin loan page and the member's loan page.
 */
export function LoanBalancesSection({
  loanId,
  getClient,
}: {
  loanId: string
  getClient: GetClient
}) {
  const balances = useQuery({
    queryKey: loanBalancesQueryKey(loanId),
    queryFn: async () => fetchLoanBalances(await getClient(), loanId),
  })
  const quote = useQuery({
    queryKey: loanQuoteQueryKey(loanId),
    queryFn: async () => fetchLoanQuote(await getClient(), loanId),
    enabled: Boolean(balances.data),
  })

  let panel: React.ReactNode
  if (balances.isError || quote.isError) {
    panel = (
      <p role="alert" className="text-sm text-danger">
        {loadError(balances.error ?? quote.error)}
      </p>
    )
  } else if (balances.isPending || (balances.data && quote.isPending)) {
    panel = <p className="text-sm text-muted-foreground">Loading…</p>
  } else if (!balances.data || !quote.data) {
    panel = <p className="text-sm text-muted-foreground">No balances yet (not released).</p>
  } else {
    panel = <BalancesPanel balances={balances.data} quote={quote.data} />
  }

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6" aria-labelledby={`balances-${loanId}`}>
      <div className="flex flex-col gap-1">
        <h2 id={`balances-${loanId}`} className="font-semibold">
          Balances
        </h2>
        <p className="text-sm text-muted-foreground">
          Verified repayments only. Each repayment pays interest due first, then principal.
        </p>
      </div>
      {panel}
      <h3 className="text-sm font-semibold">Statement</h3>
      <LoanStatement loanId={loanId} getClient={getClient} />
    </Card>
  )
}
