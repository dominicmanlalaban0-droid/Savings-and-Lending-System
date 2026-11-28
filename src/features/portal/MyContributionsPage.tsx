import { useMemo } from 'react'
import { PageHeader } from '@/app/pages'
import { Card, StatCard } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { StatusBadge } from '@/components/ui/status-badge'
import {
  formatTxnDate,
  KIND_LABELS,
  PAYMENT_METHOD_LABELS,
  signedAmount,
  type Contribution,
} from '@/features/contributions/contributions'
import { formatExactPHP, ZERO_TOTALS, type TotalsFigures } from '@/features/contributions/summaries'
import { loadClient, type GetClient } from '@/features/members/members'
import { useMySubmissions } from '@/features/payments/hooks'
import { PENDING_NOT_COUNTED } from '@/features/payments/payments'
import { formatPHP } from '@/lib/money'
import { useMyContributions, useMyContributionTotals } from './hooks'
import { MY_TOTALS_LOAD_FAILED, splitOwnContributions, type PendingItem } from './portal'

export const MY_CONTRIBUTIONS_LOAD_FAILED = 'Your contribution history could not be loaded.'
export const MY_PENDING_LOAD_FAILED = 'Your pending payment confirmations could not be loaded.'
export const PENDING_LABEL = 'Pending — not yet counted'

/**
 * Signed display: withdrawals are money out of the member's savings; a correction reversal (S18)
 * shows the opposite sign of its kind, so it visibly cancels the original.
 */
const displayAmount = (c: Contribution) => formatPHP(signedAmount(c))

/** The member's own verified contribution history, totals and pending confirmations (spec §5). */
export function MyContributionsPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const totals = useMyContributionTotals(getClient)
  const contributions = useMyContributions(getClient)
  const submissions = useMySubmissions(getClient)

  const { history, pending } = useMemo(
    () => splitOwnContributions(contributions.data ?? [], submissions.data ?? []),
    [contributions.data, submissions.data],
  )
  // Fund location names are only shown when RLS lets the member see them.
  const showAccount = history.some((c) => c.accountName !== null)

  const columns: DataTableColumn<Contribution>[] = [
    {
      id: 'txn_date',
      header: 'Date',
      accessor: (c) => c.txnDate,
      cell: (c) => formatTxnDate(c.txnDate),
      sortable: true,
      searchable: false,
    },
    { id: 'code', header: 'Transaction ID', accessor: (c) => c.code, sortable: true },
    {
      id: 'amount',
      header: 'Amount',
      accessor: (c) => c.amount,
      cell: displayAmount,
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'method',
      header: 'Method',
      accessor: (c) => PAYMENT_METHOD_LABELS[c.paymentMethod],
      searchable: false,
    },
    ...(showAccount
      ? [
          {
            id: 'account',
            header: 'Fund location',
            accessor: (c: Contribution) => c.accountName ?? '',
          },
        ]
      : []),
    {
      id: 'kind',
      header: 'Type',
      accessor: (c) => KIND_LABELS[c.kind],
      searchable: false,
    },
  ]

  const money = (pick: (t: TotalsFigures) => bigint) =>
    totals.isError ? '—' : formatExactPHP(pick(totals.data ?? ZERO_TOTALS))

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="My contributions"
        description="Your verified contributions and savings withdrawals. Only verified records count in your totals."
      />

      <section aria-labelledby="my-totals" className="flex flex-col gap-3">
        <h2
          id="my-totals"
          className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
        >
          My totals
        </h2>
        {totals.isError ? (
          <p role="alert" className="text-sm text-danger">
            {MY_TOTALS_LOAD_FAILED}
          </p>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatCard
            label="Total Contributions"
            value={money((t) => t.totalContributions)}
            hint="Verified only"
            loading={totals.isPending}
          />
          <StatCard
            label="Savings Withdrawals"
            value={money((t) => t.totalWithdrawals)}
            hint="Verified only"
            loading={totals.isPending}
          />
          <StatCard
            label="Total Savings"
            value={money((t) => t.totalSavings)}
            hint="Contributions − withdrawals"
            loading={totals.isPending}
          />
        </div>
      </section>

      <Card className="flex flex-col gap-3 p-4 sm:p-6" aria-labelledby="pending-confirmations">
        <div>
          <h2 id="pending-confirmations" className="text-sm font-semibold">
            Pending confirmations
          </h2>
          <p className="text-xs text-muted-foreground">{PENDING_NOT_COUNTED}</p>
        </div>
        {submissions.isError ? (
          <p role="alert" className="text-sm text-danger">
            {MY_PENDING_LOAD_FAILED}
          </p>
        ) : null}
        {pending.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pending payment confirmations.</p>
        ) : (
          <ul className="divide-y" aria-label="Pending confirmations list">
            {pending.map((p: PendingItem) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span className="text-sm">
                  <span className="block font-medium">{p.code}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatTxnDate(p.date)} · {PAYMENT_METHOD_LABELS[p.paymentMethod]}
                    {p.referenceNo ? ` · ${p.referenceNo}` : ''}
                  </span>
                </span>
                <span className="flex flex-col items-end gap-1">
                  <span className="text-sm tabular-nums">{formatPHP(p.amount)}</span>
                  <span className="flex items-center gap-2">
                    <StatusBadge status="pending" />
                    <span className="text-xs text-muted-foreground">{PENDING_LABEL}</span>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex flex-col gap-3 p-4 sm:p-6" aria-labelledby="verified-history">
        <h2 id="verified-history" className="text-sm font-semibold">
          Contribution history
        </h2>
        {contributions.isError ? (
          <p role="alert" className="text-sm text-danger">
            {MY_CONTRIBUTIONS_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="My verified contributions"
          searchPlaceholder="Search transaction ID…"
          data={history}
          columns={columns}
          getRowId={(c) => c.id}
          loading={contributions.isLoading}
          initialSort={{ columnId: 'txn_date', direction: 'desc' }}
          emptyMessage="No verified contributions yet."
        />
      </Card>
    </div>
  )
}
