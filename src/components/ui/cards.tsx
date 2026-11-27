import type { ReactElement, ReactNode } from 'react'
import { ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3 } from 'lucide-react'
import { ResponsiveContainer } from 'recharts'

import { cn } from '@/lib/utils'

export function Card({ className, ...props }: React.ComponentProps<'section'>) {
  return (
    <section
      className={cn('rounded-xl border bg-card text-card-foreground shadow-xs', className)}
      {...props}
    />
  )
}

export type Trend = { direction: 'up' | 'down' | 'flat'; label: string }

const TREND_ICON = { up: ArrowUpRight, down: ArrowDownRight, flat: ArrowRight } as const
const TREND_CLASS = {
  up: 'text-success',
  down: 'text-danger',
  flat: 'text-muted-foreground',
} as const

export type StatCardProps = {
  label: string
  value: ReactNode
  hint?: ReactNode
  trend?: Trend
  icon?: ReactNode
  loading?: boolean
  className?: string
}

/** A single KPI tile: label, headline value, optional hint/trend. Shows a skeleton while loading. */
export function StatCard({ label, value, hint, trend, icon, loading, className }: StatCardProps) {
  const TrendIcon = trend ? TREND_ICON[trend.direction] : null
  return (
    <Card className={cn('flex flex-col gap-2 p-4', className)} aria-busy={loading || undefined}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-medium text-muted-foreground">{label}</h3>
        {icon ? (
          <span className="text-muted-foreground [&_svg]:size-4" aria-hidden="true">
            {icon}
          </span>
        ) : null}
      </div>
      {loading ? (
        <div data-testid="stat-card-skeleton" className="flex flex-col gap-2">
          <span className="sr-only">Loading {label}</span>
          <div className="h-7 w-2/3 animate-pulse rounded-md bg-muted" />
          <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
        </div>
      ) : (
        <>
          <p className="text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
          {trend || hint ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              {trend && TrendIcon ? (
                <span
                  className={cn(
                    'inline-flex items-center gap-0.5 font-medium',
                    TREND_CLASS[trend.direction],
                  )}
                >
                  <TrendIcon className="size-3.5" aria-hidden="true" />
                  {trend.label}
                </span>
              ) : null}
              {hint ? <span className="text-muted-foreground">{hint}</span> : null}
            </div>
          ) : null}
        </>
      )}
    </Card>
  )
}

export type ChartCardProps = {
  title: string
  description?: ReactNode
  /** When true (or when there is no chart child) the empty state is shown instead of the chart. */
  isEmpty?: boolean
  emptyMessage?: string
  height?: number
  actions?: ReactNode
  className?: string
  /** A single Recharts chart element (e.g. <BarChart>); it is wrapped in a ResponsiveContainer. */
  children?: ReactElement
}

/** Titled card holding one responsive Recharts chart, with a built-in empty state. */
export function ChartCard({
  title,
  description,
  isEmpty,
  emptyMessage = 'No data to display yet.',
  height = 260,
  actions,
  className,
  children,
}: ChartCardProps) {
  const empty = isEmpty || !children
  return (
    <Card className={cn('flex flex-col gap-4 p-4', className)} aria-label={title}>
      <header className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {actions}
      </header>
      {empty ? (
        <div
          className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed text-sm text-muted-foreground"
          style={{ height }}
        >
          <BarChart3 className="size-5" aria-hidden="true" />
          <p>{emptyMessage}</p>
        </div>
      ) : (
        <div style={{ height }} data-testid="chart-container">
          <ResponsiveContainer width="100%" height="100%">
            {children}
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  )
}
