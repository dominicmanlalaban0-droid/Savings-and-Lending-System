import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, Tooltip, XAxis, YAxis } from 'recharts'
import { Card, ChartCard } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { toSafeCentavos } from '@/features/finance/ledger'
import { formatPHP, type Centavos } from '@/lib/money'
import { useMemberTotals } from './hooks'
import type { Contribution, GetClient } from './contributions'
import {
  formatExactPHP,
  monthlySummary,
  summaryYears,
  type MemberContributionTotals,
} from './summaries'

export const MEMBER_TOTALS_LOAD_FAILED = 'Could not load member totals.'
export const VERIFIED_ONLY_NOTE = 'Verified records only. Pending submissions are not counted.'

/**
 * Per-member summary from `member_contribution_totals` (verified only, D9). S33 (D23): total
 * savings include the Profit-Sharing Credits, shown in their own column.
 */
export function MemberTotalsTable({ getClient }: { getClient: GetClient }) {
  const totals = useMemberTotals(getClient)

  // S33: the credits column appears once any member has a Profit-Sharing Credit.
  const hasCredits = (totals.data ?? []).some((t) => t.totalProfitShareCredits !== 0n)
  const creditColumn: DataTableColumn<MemberContributionTotals>[] = hasCredits
    ? [
        {
          id: 'credits',
          header: 'Profit-sharing credits',
          accessor: (t) => t.totalProfitShareCredits,
          cell: (t) => formatExactPHP(t.totalProfitShareCredits),
          sortable: true,
          searchable: false,
          align: 'right',
        },
      ]
    : []
  const columns: DataTableColumn<MemberContributionTotals>[] = [
    { id: 'member_code', header: 'Member ID', accessor: (t) => t.memberCode, sortable: true },
    { id: 'member_name', header: 'Member name', accessor: (t) => t.memberName, sortable: true },
    {
      id: 'contributions',
      header: 'Total contributions',
      accessor: (t) => t.totalContributions,
      cell: (t) => formatExactPHP(t.totalContributions),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'withdrawals',
      header: 'Withdrawals',
      accessor: (t) => t.totalWithdrawals,
      cell: (t) => formatExactPHP(t.totalWithdrawals),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    ...creditColumn,
    {
      id: 'savings',
      header: 'Total savings',
      accessor: (t) => t.totalSavings,
      cell: (t) => formatExactPHP(t.totalSavings),
      sortable: true,
      searchable: false,
      align: 'right',
    },
  ]

  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-6">
      <p className="text-sm text-muted-foreground">{VERIFIED_ONLY_NOTE}</p>
      {totals.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {MEMBER_TOTALS_LOAD_FAILED}
        </p>
      ) : null}
      <DataTable
        caption="Per-member summary"
        searchPlaceholder="Search member…"
        data={totals.data ?? []}
        columns={columns}
        getRowId={(t) => t.memberId}
        loading={totals.isLoading}
        initialSort={{ columnId: 'member_code', direction: 'asc' }}
        emptyMessage="No members."
      />
    </Card>
  )
}

/* ---------------------------------------------------------------------------------------------- */

const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 12 }

/** Compact axis label from integer centavos without float maths: 9_865_000 → "₱98k". */
function compactPHP(value: number): string {
  if (!Number.isSafeInteger(value)) return ''
  const pesos = BigInt(value) / 100n
  const abs = pesos < 0n ? -pesos : pesos
  const sign = pesos < 0n ? '-' : ''
  if (abs >= 1_000_000n) return `${sign}₱${abs / 1_000_000n}M`
  if (abs >= 1_000n) return `${sign}₱${abs / 1_000n}k`
  return `${sign}₱${abs}`
}

function tooltipPHP(value: unknown): string {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? formatPHP(value as Centavos)
    : String(value)
}

/**
 * Monthly verified contributions and withdrawals for a selectable year. Rows come from the
 * already-loaded `contribution_details` list and are grouped client-side with exact bigint sums.
 */
export function MonthlySummaryView({
  contributions,
  loading,
  currentYear,
}: {
  contributions: readonly Contribution[]
  loading: boolean
  currentYear: number
}) {
  const [year, setYear] = useState(currentYear)
  const years = useMemo(
    () => summaryYears(contributions, currentYear),
    [contributions, currentYear],
  )
  const months = useMemo(() => monthlySummary(contributions, year), [contributions, year])
  const yearTotals = months.reduce(
    (acc, m) => ({
      contributions: acc.contributions + m.contributions,
      withdrawals: acc.withdrawals + m.withdrawals,
      savings: acc.savings + m.savings,
    }),
    { contributions: 0n, withdrawals: 0n, savings: 0n },
  )
  const isEmpty = yearTotals.contributions === 0n && yearTotals.withdrawals === 0n
  // Chart values are only drawn (never summed); out-of-range aggregates are omitted from the chart.
  const chartData = months.map((m) => ({
    month: m.label,
    contributions: toSafeCentavos(m.contributions),
    withdrawals: toSafeCentavos(m.withdrawals),
  }))

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{VERIFIED_ONLY_NOTE}</p>
        <label className="flex items-center gap-2 text-sm">
          <span className="font-medium">Year</span>
          <select
            aria-label="Summary year"
            className="flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
      </div>

      <ChartCard
        title={`Monthly contributions ${year}`}
        description={`Contributions ${formatExactPHP(yearTotals.contributions)} · Withdrawals ${formatExactPHP(yearTotals.withdrawals)}`}
        isEmpty={loading || isEmpty}
        emptyMessage={loading ? 'Loading…' : 'No verified contributions this year.'}
      >
        <BarChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="month" tickLine={false} axisLine={false} tick={AXIS_TICK} />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={56}
            tick={AXIS_TICK}
            tickFormatter={compactPHP}
          />
          <Tooltip cursor={{ fill: 'var(--muted)' }} formatter={(v) => tooltipPHP(v)} />
          <Legend />
          <Bar
            dataKey="contributions"
            name="Contributions"
            fill="var(--chart-1)"
            radius={[4, 4, 0, 0]}
            maxBarSize={32}
          />
          <Bar
            dataKey="withdrawals"
            name="Withdrawals"
            fill="var(--muted-foreground)"
            radius={[4, 4, 0, 0]}
            maxBarSize={32}
          />
        </BarChart>
      </ChartCard>

      <Card className="overflow-x-auto p-4 sm:p-6">
        <table className="w-full text-sm" aria-label={`Monthly summary ${year}`}>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th scope="col" className="py-2 font-medium">
                Month
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Contributions
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Withdrawals
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Net savings
              </th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month} className="border-b last:border-0">
                <th scope="row" className="py-2 text-left font-normal">
                  {m.label}
                </th>
                <td className="py-2 text-right tabular-nums">{formatExactPHP(m.contributions)}</td>
                <td className="py-2 text-right tabular-nums">{formatExactPHP(m.withdrawals)}</td>
                <td className="py-2 text-right tabular-nums">{formatExactPHP(m.savings)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t font-semibold">
              <th scope="row" className="py-2 text-left">
                Total
              </th>
              <td className="py-2 text-right tabular-nums">
                {formatExactPHP(yearTotals.contributions)}
              </td>
              <td className="py-2 text-right tabular-nums">
                {formatExactPHP(yearTotals.withdrawals)}
              </td>
              <td className="py-2 text-right tabular-nums">{formatExactPHP(yearTotals.savings)}</td>
            </tr>
          </tfoot>
        </table>
      </Card>
    </div>
  )
}
