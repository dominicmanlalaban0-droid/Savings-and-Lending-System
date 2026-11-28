import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts'
import { PageHeader } from '@/app/pages'
import { ChartCard, StatCard } from '@/components/ui/cards'
import { centavos, formatPHP, sum, type Centavos } from '@/lib/money'
import {
  ADMIN_KPI_DEFS,
  loadClient,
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

/** Compact axis label from integer centavos without float maths: 9_865_000 → "₱98k". */
function compactPHP(value: number): string {
  const pesos = BigInt(centavos(Math.trunc(value))) / 100n
  if (pesos >= 1_000_000n) return `₱${pesos / 1_000_000n}M`
  if (pesos >= 1_000n) return `₱${pesos / 1_000n}k`
  return `₱${pesos}`
}

function tooltipPHP(value: unknown): string {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? formatPHP(value as Centavos)
    : String(value)
}

const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 12 }

export function AdminDashboardPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const { data, isPending, isError } = useAdminDashboard(getClient)
  const kpis = data?.kpis

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={
          data?.isPlaceholder
            ? 'Sample figures for layout preview (except Pending Payment Confirmations, which is live) — verified totals are connected later.'
            : 'Key financial indicators for the organisation.'
        }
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

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          title="Monthly contributions"
          description={
            data
              ? `Last 6 months · ${formatPHP(sum(data.monthlyContributions.map((m) => m.amount)))}`
              : 'Last 6 months'
          }
          isEmpty={!data || data.monthlyContributions.length === 0}
        >
          <BarChart
            data={data?.monthlyContributions}
            margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={AXIS_TICK} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              tick={AXIS_TICK}
              tickFormatter={compactPHP}
            />
            <Tooltip
              cursor={{ fill: 'var(--muted)' }}
              formatter={(v) => [tooltipPHP(v), 'Contributions']}
            />
            <Bar dataKey="amount" fill="var(--chart-1)" radius={[4, 4, 0, 0]} maxBarSize={40} />
          </BarChart>
        </ChartCard>

        <ChartCard
          title="Fund distribution"
          description={kpis ? `Available funds · ${formatPHP(kpis.availableFunds)}` : undefined}
          isEmpty={!data || data.fundDistribution.length === 0}
        >
          <BarChart
            data={data?.fundDistribution}
            layout="vertical"
            margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
          >
            <CartesianGrid horizontal={false} stroke="var(--border)" />
            <XAxis
              type="number"
              tickLine={false}
              axisLine={false}
              tick={AXIS_TICK}
              tickFormatter={compactPHP}
            />
            <YAxis
              type="category"
              dataKey="account"
              tickLine={false}
              axisLine={false}
              width={72}
              tick={AXIS_TICK}
            />
            <Tooltip
              cursor={{ fill: 'var(--muted)' }}
              formatter={(v) => [tooltipPHP(v), 'Balance']}
            />
            <Bar dataKey="amount" fill="var(--chart-1)" radius={[0, 4, 4, 0]} maxBarSize={32} />
          </BarChart>
        </ChartCard>
      </div>
    </>
  )
}
