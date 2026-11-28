import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { centavos, formatPHP } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { AdminDashboardPage } from './AdminDashboardPage'
import {
  ADMIN_KPI_DEFS,
  fetchAdminDashboard,
  manilaYear,
  parseCentavoText,
  toChartPesos,
  useAdminDashboard,
} from './useAdminDashboard'

/** Mocked `admin_dashboard_metrics` row (exact integer centavo text, as PostgREST returns it). */
const METRICS = {
  as_of: '2026-11-28',
  total_members: 1234,
  active_members: 1180,
  total_contributions_centavos: '125000000',
  total_savings_centavos: '118420075',
  total_loans_released_centavos: '86000000',
  outstanding_principal_centavos: '41235000',
  outstanding_interest_centavos: '1856040',
  total_collections_centavos: '49721060',
  available_funds_centavos: '38651075',
  cash_balance_centavos: '4525000',
  bank_balance_centavos: '31280050',
  e_wallet_balance_centavos: '2843025',
  pending_payment_confirmations: 12,
  pending_loan_applications: 3,
}

/** Expected card text per M1 label (money via formatPHP of the exact centavos). */
const EXPECTED: Record<string, string> = {
  'Total Members': '1,234',
  'Active Members': '1,180',
  'Total Contributions': '₱1,250,000.00',
  'Total Savings': '₱1,184,200.75',
  'Total Loans Released': '₱860,000.00',
  'Outstanding Loan Principal': '₱412,350.00',
  'Outstanding Interest': '₱18,560.40',
  'Total Collections': '₱497,210.60',
  'Available Funds': '₱386,510.75',
  'Cash Balance': '₱45,250.00',
  'Bank Balance': '₱312,800.50',
  'E-Wallet Balance': '₱28,430.25',
  'Pending Payment Confirmations': '12',
  'Pending Loan Applications': '3',
}

function month(n: number, over: Record<string, unknown> = {}) {
  return {
    month: n,
    contributions_centavos: '0',
    loan_releases_centavos: '0',
    repayments_centavos: '0',
    repayment_interest_centavos: '0',
    repayment_principal_centavos: '0',
    new_members: 0,
    cumulative_members: 10,
    ...over,
  }
}

function series(year: number) {
  const monthly = Array.from({ length: 12 }, (_, i) => month(i + 1))
  monthly[0] = month(1, {
    contributions_centavos: '100050',
    new_members: 2,
    cumulative_members: 12,
  })
  monthly[2] = month(3, {
    contributions_centavos: '80000',
    loan_releases_centavos: '1000000',
    cumulative_members: 12,
  })
  monthly[1] = month(2, {
    repayments_centavos: '200000',
    repayment_interest_centavos: '52419',
    repayment_principal_centavos: '147581',
    new_members: 1,
    cumulative_members: 13,
  })
  for (let i = 3; i < 12; i += 1) monthly[i] = month(i + 1, { cumulative_members: 13 })
  return {
    year,
    monthly,
    loan_portfolio: [
      { status: 'pending', loan_count: 2, outstanding_principal_centavos: '0' },
      { status: 'active', loan_count: 1, outstanding_principal_centavos: '500000' },
      { status: 'overdue', loan_count: 1, outstanding_principal_centavos: '852419' },
    ],
    fund_distribution: [
      { account_id: 'a1', name: 'Cash on Hand', type: 'cash', balance_centavos: '4525000' },
      { account_id: 'a2', name: 'Bank', type: 'bank', balance_centavos: '31280050' },
    ],
  }
}

type RpcResult = { data: unknown; error: { message: string } | null }

function fakeClient(opts: { metrics?: RpcResult; series?: (year: number) => RpcResult } = {}) {
  const rpc = vi.fn(async (fn: string, args?: { p_year?: number }) => {
    if (fn === 'admin_dashboard_metrics') return opts.metrics ?? { data: [METRICS], error: null }
    if (fn === 'admin_dashboard_series') {
      const year = args?.p_year ?? 0
      return opts.series ? opts.series(year) : { data: series(year), error: null }
    }
    throw new Error(`unexpected rpc ${fn}`)
  })
  const client = { rpc } as unknown as TypedSupabaseClient
  return { rpc, getClient: async () => client, client }
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

/** Spec §4 M1 key financial indicators, verbatim. */
const M1_LABELS = Object.keys(EXPECTED)

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {children}
    </QueryClientProvider>
  )
}

describe('money conversions', () => {
  it('parses exact integer text via BigInt and rejects anything else', () => {
    expect(parseCentavoText('125000000')).toBe(125000000)
    expect(parseCentavoText('-1')).toBe(-1)
    expect(parseCentavoText('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER)
    for (const bad of ['9007199254740992', '1.5', '1e3', '', ' 1', 100, null]) {
      expect(() => parseCentavoText(bad)).toThrow(RangeError)
    }
  })

  it('converts centavos to whole chart pesos with half-up BigInt rounding', () => {
    expect(toChartPesos(centavos(0))).toBe(0)
    expect(toChartPesos(centavos(49))).toBe(0)
    expect(toChartPesos(centavos(50))).toBe(1)
    expect(toChartPesos(centavos(12_349))).toBe(123)
    expect(toChartPesos(centavos(12_350))).toBe(124)
    expect(toChartPesos(centavos(-150))).toBe(-2)
    // 0.1 + 0.2 style float error cannot occur: 10 + 20 centavos stay exact.
    expect(toChartPesos(centavos(100_030))).toBe(1_000)
    expect(toChartPesos(centavos(Number.MAX_SAFE_INTEGER))).toBe(90_071_992_547_410)
  })

  it('computes the current year in Asia/Manila', () => {
    expect(manilaYear(new Date('2026-12-31T16:30:00Z'))).toBe(2027)
    expect(manilaYear(new Date('2026-12-31T15:59:00Z'))).toBe(2026)
  })
})

describe('useAdminDashboard', () => {
  it('maps every M1 indicator from the RPC row to exact typed values', async () => {
    const { getClient, rpc } = fakeClient()
    const { result } = renderHook(() => useAdminDashboard(2026, getClient), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(rpc).toHaveBeenCalledWith('admin_dashboard_metrics')
    expect(rpc).toHaveBeenCalledWith('admin_dashboard_series', { p_year: 2026 })
    const data = result.current.data!
    expect(ADMIN_KPI_DEFS.map((d) => d.label)).toEqual(M1_LABELS)
    for (const def of ADMIN_KPI_DEFS) {
      const raw = METRICS[def.column as keyof typeof METRICS]
      expect(data.kpis[def.key]).toBe(def.kind === 'money' ? Number(BigInt(raw)) : raw)
    }
    expect(data.asOf).toBe('2026-11-28')
    expect(data.monthly).toHaveLength(12)
    expect(data.monthly[1]).toMatchObject({
      month: 'Feb',
      repayments: 200000,
      repaymentInterest: 52419,
      repaymentPrincipal: 147581,
    })
    expect(data.loanPortfolio[2]).toEqual({
      status: 'overdue',
      count: 1,
      outstandingPrincipal: 852419,
    })
    expect(data.fundDistribution[0]).toEqual({
      accountId: 'a1',
      account: 'Cash on Hand',
      type: 'cash',
      amount: 4525000,
    })
  })

  it('surfaces an RPC error instead of showing made-up figures', async () => {
    const { getClient } = fakeClient({ metrics: { data: null, error: { message: 'forbidden' } } })
    const { result } = renderHook(() => useAdminDashboard(2026, getClient), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error?.message).toBe('forbidden')
  })

  it('rejects lossy JSON numbers and malformed series', async () => {
    const lossy = fakeClient({
      metrics: { data: [{ ...METRICS, total_savings_centavos: 118420075 }], error: null },
    })
    await expect(fetchAdminDashboard(lossy.client, 2026)).rejects.toThrow(RangeError)
    const short = fakeClient({
      series: (y) => ({ data: { ...series(y), monthly: series(y).monthly.slice(1) }, error: null }),
    })
    await expect(fetchAdminDashboard(short.client, 2026)).rejects.toThrow(RangeError)
  })
})

describe('AdminDashboardPage', () => {
  it('renders all 14 M1 cards with exact values and no sample-data notice', async () => {
    render(<AdminDashboardPage getClient={fakeClient().getClient} currentYear={2026} />, {
      wrapper,
    })
    await screen.findByText('₱1,250,000.00')
    for (const label of M1_LABELS) {
      const card = screen.getByRole('heading', { name: label }).closest('section')!
      expect(within(card).getByText(EXPECTED[label]!)).toBeInTheDocument()
    }
    expect(screen.queryByText(/sample/i)).not.toBeInTheDocument()
    expect(
      screen.getByText('Key financial indicators from verified and approved records only.'),
    ).toBeInTheDocument()
  })

  it('shows loading skeletons before data arrives', () => {
    render(<AdminDashboardPage getClient={fakeClient().getClient} currentYear={2026} />, {
      wrapper,
    })
    expect(screen.getAllByTestId('stat-card-skeleton')).toHaveLength(M1_LABELS.length)
  })

  it('renders the six charts with exact totals', async () => {
    render(<AdminDashboardPage getClient={fakeClient().getClient} currentYear={2026} />, {
      wrapper,
    })
    const expectations: [string, string][] = [
      ['Monthly contributions', `2026 · ${formatPHP(centavos(180050))} (net of reversals)`],
      ['Monthly loan releases', '2026 · ₱10,000.00'],
      ['Monthly loan repayments', '2026 · ₱2,000.00 (interest ₱524.19 · principal ₱1,475.81)'],
      ['Loan portfolio performance', 'Now · 4 loans · outstanding ₱13,524.19'],
      ['Fund distribution', 'Now · available funds ₱386,510.75'],
      ['Member growth', '2026 · 3 new · 13 total'],
    ]
    for (const [title, description] of expectations) {
      const chart = await screen.findByRole('region', { name: title })
      expect(await within(chart).findByText(description)).toBeInTheDocument()
      expect(within(chart).getByTestId('chart-container')).toBeInTheDocument()
    }
  })

  it('reloads the series for the selected year', async () => {
    const fake = fakeClient()
    render(<AdminDashboardPage getClient={fake.getClient} currentYear={2026} />, { wrapper })
    await screen.findByText('₱1,250,000.00')
    const select = screen.getByRole('combobox', { name: 'Chart year' })
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['2026', '2025', '2024', '2023', '2022', '2021'])
    fireEvent.change(select, { target: { value: '2024' } })
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('admin_dashboard_series', { p_year: 2024 }),
    )
    const chart = screen.getByRole('region', { name: 'Monthly loan releases' })
    expect(await within(chart).findByText('2024 · ₱10,000.00')).toBeInTheDocument()
  })

  it('shows an alert when the dashboard cannot be loaded', async () => {
    const fake = fakeClient({ series: () => ({ data: null, error: { message: 'boom' } }) })
    render(<AdminDashboardPage getClient={fake.getClient} currentYear={2026} />, { wrapper })
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
  })
})
