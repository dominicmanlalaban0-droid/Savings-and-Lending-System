import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { centavos, type Centavos } from '@/lib/money'
import { MANILA_TIME_ZONE } from '@/lib/dates'
import type { TypedSupabaseClient } from '@/lib/supabase'

/**
 * Admin dashboard data (spec §4 M1), all REAL since S30: the admin-only RPCs
 * `admin_dashboard_metrics()` (14 KPIs) and `admin_dashboard_series(p_year)` (monthly charts,
 * loan portfolio, fund distribution). Both are computed in SQL from verified / approved rows
 * only (definitions: migration `*_dashboard_metrics.sql`). Money arrives as exact integer
 * centavo TEXT and is converted text → BigInt → `Centavos` (never through a float).
 */

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

export type AdminKpis = {
  totalMembers: number
  activeMembers: number
  totalContributions: Centavos
  totalSavings: Centavos
  totalLoansReleased: Centavos
  outstandingLoanPrincipal: Centavos
  outstandingInterest: Centavos
  totalCollections: Centavos
  availableFunds: Centavos
  cashBalance: Centavos
  bankBalance: Centavos
  eWalletBalance: Centavos
  pendingPaymentConfirmations: number
  pendingLoanApplications: number
}

export type KpiKey = keyof AdminKpis

/** Display order, labels (spec M1 wording), value kind and source RPC column for every KPI. */
export const ADMIN_KPI_DEFS: readonly {
  key: KpiKey
  label: string
  kind: 'money' | 'count'
  column: string
}[] = [
  { key: 'totalMembers', label: 'Total Members', kind: 'count', column: 'total_members' },
  { key: 'activeMembers', label: 'Active Members', kind: 'count', column: 'active_members' },
  {
    key: 'totalContributions',
    label: 'Total Contributions',
    kind: 'money',
    column: 'total_contributions_centavos',
  },
  { key: 'totalSavings', label: 'Total Savings', kind: 'money', column: 'total_savings_centavos' },
  {
    key: 'totalLoansReleased',
    label: 'Total Loans Released',
    kind: 'money',
    column: 'total_loans_released_centavos',
  },
  {
    key: 'outstandingLoanPrincipal',
    label: 'Outstanding Loan Principal',
    kind: 'money',
    column: 'outstanding_principal_centavos',
  },
  {
    key: 'outstandingInterest',
    label: 'Outstanding Interest',
    kind: 'money',
    column: 'outstanding_interest_centavos',
  },
  {
    key: 'totalCollections',
    label: 'Total Collections',
    kind: 'money',
    column: 'total_collections_centavos',
  },
  {
    key: 'availableFunds',
    label: 'Available Funds',
    kind: 'money',
    column: 'available_funds_centavos',
  },
  { key: 'cashBalance', label: 'Cash Balance', kind: 'money', column: 'cash_balance_centavos' },
  { key: 'bankBalance', label: 'Bank Balance', kind: 'money', column: 'bank_balance_centavos' },
  {
    key: 'eWalletBalance',
    label: 'E-Wallet Balance',
    kind: 'money',
    column: 'e_wallet_balance_centavos',
  },
  {
    key: 'pendingPaymentConfirmations',
    label: 'Pending Payment Confirmations',
    kind: 'count',
    column: 'pending_payment_confirmations',
  },
  {
    key: 'pendingLoanApplications',
    label: 'Pending Loan Applications',
    kind: 'count',
    column: 'pending_loan_applications',
  },
]

export const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

export type MonthlyPoint = {
  month: (typeof MONTH_LABELS)[number]
  contributions: Centavos
  loanReleases: Centavos
  repayments: Centavos
  repaymentInterest: Centavos
  repaymentPrincipal: Centavos
  newMembers: number
  cumulativeMembers: number
}

export type PortfolioSlice = { status: string; count: number; outstandingPrincipal: Centavos }
export type FundSlice = { accountId: string; account: string; type: string; amount: Centavos }

export type AdminDashboardData = {
  asOf: string
  year: number
  kpis: AdminKpis
  monthly: MonthlyPoint[]
  loanPortfolio: PortfolioSlice[]
  fundDistribution: FundSlice[]
}

const INTEGER_TEXT = /^-?\d+$/
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER)

/**
 * Exact integer centavo text → `Centavos` via BigInt (no float). Anything that is not a plain
 * base-10 integer string, or is outside the safe-integer range, is rejected (fail loud rather
 * than show a rounded figure).
 */
export function parseCentavoText(value: unknown, field = 'amount'): Centavos {
  if (typeof value !== 'string' || !INTEGER_TEXT.test(value)) {
    throw new RangeError(`Invalid ${field}: ${JSON.stringify(value)} (expected integer text)`)
  }
  const exact = BigInt(value)
  if (exact > MAX_SAFE || exact < MIN_SAFE) {
    throw new RangeError(`${field} ${value} centavos is outside the safe-integer range`)
  }
  return centavos(Number(exact))
}

function parseCount(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Invalid ${field}: ${String(value)}`)
  }
  return value
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RangeError(`Invalid ${what}`)
  }
  return value as Record<string, unknown>
}

function asArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new RangeError(`Invalid ${what}`)
  return value
}

/** Parses one `admin_dashboard_metrics` row. */
export function parseMetrics(row: unknown): { asOf: string; kpis: AdminKpis } {
  const r = asRecord(row, 'dashboard metrics')
  const kpis = {} as Record<KpiKey, number>
  for (const def of ADMIN_KPI_DEFS) {
    kpis[def.key] =
      def.kind === 'money'
        ? parseCentavoText(r[def.column], def.column)
        : parseCount(r[def.column], def.column)
  }
  if (typeof r.as_of !== 'string') throw new RangeError('Invalid as_of')
  return { asOf: r.as_of, kpis: kpis as AdminKpis }
}

/** Parses the `admin_dashboard_series` JSON (12 months, portfolio, fund distribution). */
export function parseSeries(
  json: unknown,
): Pick<AdminDashboardData, 'monthly' | 'loanPortfolio' | 'fundDistribution'> {
  const root = asRecord(json, 'dashboard series')
  const months = asArray(root.monthly, 'monthly series')
  if (months.length !== 12) throw new RangeError('Monthly series must have 12 months')
  const monthly = months.map((m, i): MonthlyPoint => {
    const r = asRecord(m, 'month')
    if (r.month !== i + 1) throw new RangeError(`Month ${i + 1} out of order`)
    return {
      month: MONTH_LABELS[i] ?? 'Jan',
      contributions: parseCentavoText(r.contributions_centavos, 'contributions_centavos'),
      loanReleases: parseCentavoText(r.loan_releases_centavos, 'loan_releases_centavos'),
      repayments: parseCentavoText(r.repayments_centavos, 'repayments_centavos'),
      repaymentInterest: parseCentavoText(
        r.repayment_interest_centavos,
        'repayment_interest_centavos',
      ),
      repaymentPrincipal: parseCentavoText(
        r.repayment_principal_centavos,
        'repayment_principal_centavos',
      ),
      newMembers: parseCount(r.new_members, 'new_members'),
      cumulativeMembers: parseCount(r.cumulative_members, 'cumulative_members'),
    }
  })
  const loanPortfolio = asArray(root.loan_portfolio, 'loan portfolio').map((p) => {
    const r = asRecord(p, 'portfolio row')
    if (typeof r.status !== 'string') throw new RangeError('Invalid portfolio status')
    return {
      status: r.status,
      count: parseCount(r.loan_count, 'loan_count'),
      outstandingPrincipal: parseCentavoText(
        r.outstanding_principal_centavos,
        'outstanding_principal_centavos',
      ),
    }
  })
  const fundDistribution = asArray(root.fund_distribution, 'fund distribution').map((f) => {
    const r = asRecord(f, 'fund row')
    if (
      typeof r.account_id !== 'string' ||
      typeof r.name !== 'string' ||
      typeof r.type !== 'string'
    )
      throw new RangeError('Invalid fund row')
    return {
      accountId: r.account_id,
      account: r.name,
      type: r.type,
      amount: parseCentavoText(r.balance_centavos, 'balance_centavos'),
    }
  })
  return { monthly, loanPortfolio, fundDistribution }
}

/**
 * Chart scale only: centavos → whole pesos by exact BigInt division, rounded half-up (ties away
 * from zero), e.g. 12_350 → 124, -150 → -2. The bar heights are therefore accurate to ±₱0.50;
 * every figure shown as text (descriptions, tooltips, cards) is the exact `formatPHP` amount.
 */
export function toChartPesos(c: Centavos): number {
  const v = BigInt(centavos(c))
  const abs = v < 0n ? -v : v
  const pesos = (abs + 50n) / 100n
  return Number(v < 0n ? -pesos : pesos)
}

/** The current calendar year in Asia/Manila. */
export function manilaYear(now: Date = new Date()): number {
  return Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: MANILA_TIME_ZONE, year: 'numeric' }).format(now),
  )
}

export async function fetchAdminDashboard(
  client: TypedSupabaseClient,
  year: number,
): Promise<AdminDashboardData> {
  const [metrics, series] = await Promise.all([
    client.rpc('admin_dashboard_metrics'),
    client.rpc('admin_dashboard_series', { p_year: year }),
  ])
  if (metrics.error) throw new Error(metrics.error.message)
  if (series.error) throw new Error(series.error.message)
  const rows = asArray(metrics.data, 'dashboard metrics')
  if (rows.length !== 1) throw new RangeError('Expected exactly one metrics row')
  return { ...parseMetrics(rows[0]), year, ...parseSeries(series.data) }
}

/** Prefix key: invalidating it refreshes every year's dashboard (see payments/hooks.ts). */
export const adminDashboardQueryKey = ['admin-dashboard'] as const

export function useAdminDashboard(year: number, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: [...adminDashboardQueryKey, year],
    queryFn: async () => fetchAdminDashboard(await getClient(), year),
    placeholderData: keepPreviousData,
  })
}
