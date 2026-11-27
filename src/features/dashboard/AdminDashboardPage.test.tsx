import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { formatPHP, sum } from '@/lib/money'
import { AdminDashboardPage } from './AdminDashboardPage'
import { ADMIN_KPI_DEFS, placeholderAdminDashboard, useAdminDashboard } from './useAdminDashboard'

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
const M1_LABELS = [
  'Total Members',
  'Active Members',
  'Total Contributions',
  'Total Savings',
  'Total Loans Released',
  'Outstanding Loan Principal',
  'Outstanding Interest',
  'Total Collections',
  'Available Funds',
  'Cash Balance',
  'Bank Balance',
  'E-Wallet Balance',
  'Pending Payment Confirmations',
  'Pending Loan Applications',
]

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
}

describe('useAdminDashboard', () => {
  it('returns typed placeholder values for every M1 indicator', async () => {
    const { result } = renderHook(() => useAdminDashboard(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    const kpis = result.current.data!.kpis
    expect(ADMIN_KPI_DEFS.map((d) => d.label)).toEqual(M1_LABELS)
    for (const def of ADMIN_KPI_DEFS) {
      expect(Number.isSafeInteger(kpis[def.key])).toBe(true) // centavos / counts are integers
    }
    expect(kpis.availableFunds).toBe(sum([kpis.cashBalance, kpis.bankBalance, kpis.eWalletBalance]))
    expect(result.current.data!.isPlaceholder).toBe(true)
  })
})

describe('AdminDashboardPage', () => {
  it('renders every M1 label with money formatted via formatPHP', async () => {
    render(<AdminDashboardPage />, { wrapper })
    const { kpis } = placeholderAdminDashboard()
    await screen.findByText(formatPHP(kpis.totalSavings))

    for (const def of ADMIN_KPI_DEFS) {
      const card = screen.getByRole('heading', { name: def.label }).closest('section')!
      const expected =
        def.kind === 'money'
          ? formatPHP(kpis[def.key] as Parameters<typeof formatPHP>[0])
          : String(kpis[def.key])
      expect(within(card).getByText(expected)).toBeInTheDocument()
    }
    expect(screen.getByText('₱1,250,000.00')).toBeInTheDocument() // Total Contributions
  })

  it('shows loading skeletons before data arrives', () => {
    render(<AdminDashboardPage />, { wrapper })
    expect(screen.getAllByTestId('stat-card-skeleton')).toHaveLength(M1_LABELS.length)
  })

  it('renders placeholder charts in ChartCards', async () => {
    render(<AdminDashboardPage />, { wrapper })
    const chart = screen.getByRole('region', { name: 'Monthly contributions' })
    expect(await within(chart).findByTestId('chart-container')).toBeInTheDocument()
    const total = sum(placeholderAdminDashboard().monthlyContributions.map((m) => m.amount))
    expect(within(chart).getByText(`Last 6 months · ${formatPHP(total)}`)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Fund distribution' })).toBeInTheDocument()
  })
})
