import { useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { PageHeader } from '@/app/pages'
import { ChartCard, StatCard } from '@/components/ui/cards'
import { formatPHP, sum, type Centavos } from '@/lib/money'
import {
  ADMIN_KPI_DEFS,
  loadClient,
  manilaYear,
  toChartPesos,
  useAdminDashboard,
  type GetClient,
  type KpiKey,
} from './useAdminDashboard'

/** KPI groups, in spec M1 order. */
const SECTIONS: readonly { title: string; keys: readonly KpiKey[] }[] = [
  {
    title: 'Members & queues',
    keys: [
      'totalMembers',
      'activeMembers',
      'pendingPaymentConfirmations',
      'pendingLoanApplications',
    ],
  },
  {
    title: 'Savings & loans',
    keys: [
      'totalContributions',
      'totalSavings',
      'totalLoansReleased',
      'outstandingLoanPrincipal',
      'outstandingInterest',
      'totalCollections',
    ],
  },
  { title: 'Funds', keys: ['availableFunds', 'cashBalance', 'bankBalance', 'eWalletBalance'] },
]

const DEF_BY_KEY = new Map(ADMIN_KPI_DEFS.map((d) => [d.key, d]))
const countFormat = new Intl.NumberFormat('en-PH')

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  approved: 'Approved',
  released: 'Released',
  active: 'Active',
  partially_paid: 'Partially paid',
  fully_paid: 'Fully paid',
  overdue: 'Overdue',
  rejected: 'Rejected',
}

/** Number of selectable years (the current Manila year and the ones before it). */
const YEAR_OPTIONS = 6

/** Compact axis label from whole pesos (BigInt, no float): 98_650 → "₱98k". */
function compactPesos(value: number): string {
  const pesos = BigInt(Math.trunc(value))
  const abs = pesos < 0n ? -pesos : pesos
  const sign = pesos < 0n ? '-' : ''
  if (abs >= 1_000_000n) return `${sign}₱${abs / 1_000_000n}M`
  if (abs >= 1_000n) return `${sign}₱${abs / 1_000n}k`
  return `${sign}₱${abs}`
}

/** Tooltip text: the exact centavo amount stored next to the plotted peso value. */
function exactTooltip(exactKey: string) {
  return (_value: unknown, name: unknown, item: { payload?: Record<string, unknown> }) => {
    const exact = item.payload?.[exactKey]
    return [
      typeof exact === 'number' && Number.isSafeInteger(exact) ? formatPHP(exact as Centavos) : '—',
      String(name),
    ]
  }
}

const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 12 }
const GRID = <CartesianGrid vertical={false} stroke="var(--border)" />
const SELECT_CLASS =
  'flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm'

export function AdminDashboardPage({
  getClient = loadClient,
  currentYear = manilaYear(),
}: {
  getClient?: GetClient
  currentYear?: number
}) {
  const [year, setYear] = useState(currentYear)
  const { data, isPending, isError } = useAdminDashboard(year, getClient)
  const kpis = data?.kpis

  const monthly = (data?.monthly ?? []).map((m) => ({
    ...m,
    contributionsPesos: toChartPesos(m.contributions),
    loanReleasesPesos: toChartPesos(m.loanReleases),
    repaymentInterestPesos: toChartPesos(m.repaymentInterest),
    repaymentPrincipalPesos: toChartPesos(m.repaymentPrincipal),
  }))
  const portfolio = (data?.loanPortfolio ?? []).map((p) => ({
    ...p,
    label: STATUS_LABELS[p.status] ?? p.status,
    outstandingPesos: toChartPesos(p.outstandingPrincipal),
  }))
  const funds = (data?.fundDistribution ?? []).map((f) => ({
    ...f,
    amountPesos: toChartPesos(f.amount),
  }))
  const total = (pick: (m: (typeof monthly)[number]) => Centavos) =>
    formatPHP(sum(monthly.map(pick)))
  const yearLabel = data ? String(data.year) : String(year)
  const hasData = Boolean(data)

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Key financial indicators from verified and approved records only."
      />

      {isError ? (
        <p role="alert" className="text-sm text-danger">
          The dashboard could not be loaded. Please refresh the page.
        </p>
      ) : null}

      {SECTIONS.map((section) => (
        <section
          key={section.title}
          aria-labelledby={`kpi-${section.title}`}
          className="flex flex-col gap-3"
        >
          <h2
            id={`kpi-${section.title}`}
            className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
          >
            {section.title}
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {section.keys.map((key) => {
              const def = DEF_BY_KEY.get(key)
              if (!def) return null
              const raw = kpis?.[key]
              const value =
                raw === undefined
                  ? '—'
                  : def.kind === 'money'
                    ? formatPHP(raw as Centavos)
                    : countFormat.format(raw)
              return <StatCard key={key} label={def.label} value={value} loading={isPending} />
            })}
          </div>
        </section>
      ))}

      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Charts
        </h2>
        <label className="flex items-center gap-2 text-sm">
          <span>Year</span>
          <select
            aria-label="Chart year"
            className={SELECT_CLASS}
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {Array.from({ length: YEAR_OPTIONS }, (_, i) => currentYear - i).map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          title="Monthly contributions"
          description={
            hasData
              ? `${yearLabel} · ${total((m) => m.contributions)} (net of reversals)`
              : yearLabel
          }
          isEmpty={!hasData}
        >
          <BarChart data={monthly} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {GRID}
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={AXIS_TICK} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              tick={AXIS_TICK}
              tickFormatter={compactPesos}
            />
            <Tooltip cursor={{ fill: 'var(--muted)' }} formatter={exactTooltip('contributions')} />
            <Bar
              dataKey="contributionsPesos"
              name="Contributions"
              fill="var(--chart-1)"
              radius={[4, 4, 0, 0]}
              maxBarSize={40}
            />
          </BarChart>
        </ChartCard>

        <ChartCard
          title="Monthly loan releases"
          description={hasData ? `${yearLabel} · ${total((m) => m.loanReleases)}` : yearLabel}
          isEmpty={!hasData}
        >
          <BarChart data={monthly} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {GRID}
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={AXIS_TICK} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              tick={AXIS_TICK}
              tickFormatter={compactPesos}
            />
            <Tooltip cursor={{ fill: 'var(--muted)' }} formatter={exactTooltip('loanReleases')} />
            <Bar
              dataKey="loanReleasesPesos"
              name="Released"
              fill="var(--chart-2)"
              radius={[4, 4, 0, 0]}
              maxBarSize={40}
            />
          </BarChart>
        </ChartCard>

        <ChartCard
          title="Monthly loan repayments"
          description={
            hasData
              ? `${yearLabel} · ${total((m) => m.repayments)} (interest ${total(
                  (m) => m.repaymentInterest,
                )} · principal ${total((m) => m.repaymentPrincipal)})`
              : yearLabel
          }
          isEmpty={!hasData}
        >
          <BarChart data={monthly} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {GRID}
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={AXIS_TICK} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              tick={AXIS_TICK}
              tickFormatter={compactPesos}
            />
            <Tooltip cursor={{ fill: 'var(--muted)' }} />
            <Legend />
            <Bar
              dataKey="repaymentInterestPesos"
              name="Interest"
              stackId="r"
              fill="var(--chart-3)"
              maxBarSize={40}
            />
            <Bar
              dataKey="repaymentPrincipalPesos"
              name="Principal"
              stackId="r"
              fill="var(--chart-1)"
              radius={[4, 4, 0, 0]}
              maxBarSize={40}
            />
          </BarChart>
        </ChartCard>

        <ChartCard
          title="Loan portfolio performance"
          description={
            hasData
              ? `Now · ${countFormat.format(portfolio.reduce((n, p) => n + p.count, 0))} loans · outstanding ${formatPHP(
                  sum(portfolio.map((p) => p.outstandingPrincipal)),
                )}`
              : undefined
          }
          isEmpty={!hasData || portfolio.length === 0}
        >
          <BarChart data={portfolio} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {GRID}
            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={AXIS_TICK} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              tick={AXIS_TICK}
              tickFormatter={compactPesos}
            />
            <Tooltip
              cursor={{ fill: 'var(--muted)' }}
              formatter={(v, n, item: { payload?: Record<string, unknown> }) => {
                const [text, name] = exactTooltip('outstandingPrincipal')(v, n, item)
                return [`${text} · ${String(item.payload?.count ?? 0)} loans`, name]
              }}
            />
            <Bar
              dataKey="outstandingPesos"
              name="Outstanding principal"
              fill="var(--chart-4)"
              radius={[4, 4, 0, 0]}
              maxBarSize={40}
            />
          </BarChart>
        </ChartCard>

        <ChartCard
          title="Fund distribution"
          description={kpis ? `Now · available funds ${formatPHP(kpis.availableFunds)}` : undefined}
          isEmpty={!hasData || funds.length === 0}
        >
          <BarChart
            data={funds}
            layout="vertical"
            margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
          >
            <CartesianGrid horizontal={false} stroke="var(--border)" />
            <XAxis
              type="number"
              tickLine={false}
              axisLine={false}
              tick={AXIS_TICK}
              tickFormatter={compactPesos}
            />
            <YAxis
              type="category"
              dataKey="account"
              tickLine={false}
              axisLine={false}
              width={96}
              tick={AXIS_TICK}
            />
            <Tooltip cursor={{ fill: 'var(--muted)' }} formatter={exactTooltip('amount')} />
            <Bar
              dataKey="amountPesos"
              name="Balance"
              fill="var(--chart-1)"
              radius={[0, 4, 4, 0]}
              maxBarSize={32}
            />
          </BarChart>
        </ChartCard>

        <ChartCard
          title="Member growth"
          description={
            hasData
              ? `${yearLabel} · ${countFormat.format(
                  monthly.reduce((n, m) => n + m.newMembers, 0),
                )} new · ${countFormat.format(monthly.at(-1)?.cumulativeMembers ?? 0)} total`
              : yearLabel
          }
          isEmpty={!hasData}
        >
          <ComposedChart data={monthly} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {GRID}
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={AXIS_TICK} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={40}
              tick={AXIS_TICK}
              allowDecimals={false}
            />
            <Tooltip cursor={{ fill: 'var(--muted)' }} />
            <Legend />
            <Bar dataKey="newMembers" name="New members" fill="var(--chart-2)" maxBarSize={32} />
            <Line
              dataKey="cumulativeMembers"
              name="Total members"
              stroke="var(--chart-1)"
              dot={false}
            />
          </ComposedChart>
        </ChartCard>
      </div>
    </>
  )
}
