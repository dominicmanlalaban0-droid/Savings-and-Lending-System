import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { formatPHP, sum } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { AdminDashboardPage } from './AdminDashboardPage'
import {
  ADMIN_KPI_DEFS,
  fetchPendingPaymentConfirmations,
  placeholderAdminDashboard,
  useAdminDashboard,
} from './useAdminDashboard'

/** Live pending-confirmations count returned by the mocked RPC (≠ the placeholder's 7). */
const PENDING = 12

function fakeClient(
  result: { data: unknown; error: { message: string } | null } = {
    data: PENDING,
    error: null,
  },
) {
  const rpc = vi.fn(async (fn: string) => {
    if (fn !== 'pending_payment_confirmations_count') throw new Error(`unexpected rpc ${fn}`)
    return result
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
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {children}
    </QueryClientProvider>
  )
}

describe('useAdminDashboard', () => {
  it('returns typed values for every M1 indicator', async () => {
    const { getClient } = fakeClient()
    const { result } = renderHook(() => useAdminDashboard(getClient), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    const kpis = result.current.data!.kpis
    expect(ADMIN_KPI_DEFS.map((d) => d.label)).toEqual(M1_LABELS)
    for (const def of ADMIN_KPI_DEFS) {
      expect(Number.isSafeInteger(kpis[def.key])).toBe(true) // centavos / counts are integers
    }
    expect(kpis.availableFunds).toBe(sum([kpis.cashBalance, kpis.bankBalance, kpis.eWalletBalance]))
    expect(result.current.data!.isPlaceholder).toBe(true)
  })

  it('uses the real pending payment confirmations count from the RPC', async () => {
    const { getClient, rpc } = fakeClient()
    const { result } = renderHook(() => useAdminDashboard(getClient), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(rpc).toHaveBeenCalledWith('pending_payment_confirmations_count')
    expect(result.current.data!.kpis.pendingPaymentConfirmations).toBe(PENDING)
    // Other KPIs remain placeholders until S30.
    expect(result.current.data!.kpis.pendingLoanApplications).toBe(
      placeholderAdminDashboard().kpis.pendingLoanApplications,
    )
  })

  it('surfaces an RPC error instead of showing a made-up count', async () => {
    const { getClient } = fakeClient({ data: null, error: { message: 'forbidden' } })
    const { result } = renderHook(() => useAdminDashboard(getClient), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error?.message).toBe('forbidden')
  })

  it('rejects a count that is not a non-negative safe integer', async () => {
    for (const data of [-1, 1.5, '3', null]) {
      const { client } = fakeClient({ data, error: null })
      await expect(fetchPendingPaymentConfirmations(client)).rejects.toThrow(RangeError)
    }
  })
})

describe('AdminDashboardPage', () => {
  it('renders every M1 label with money formatted via formatPHP', async () => {
    render(<AdminDashboardPage getClient={fakeClient().getClient} />, { wrapper })
    const kpis = { ...placeholderAdminDashboard().kpis, pendingPaymentConfirmations: PENDING }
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
    const pendingCard = screen
      .getByRole('heading', { name: 'Pending Payment Confirmations' })
      .closest('section')!
    expect(within(pendingCard).getByText('12')).toBeInTheDocument()
  })

  it('shows loading skeletons before data arrives', () => {
    render(<AdminDashboardPage getClient={fakeClient().getClient} />, { wrapper })
    expect(screen.getAllByTestId('stat-card-skeleton')).toHaveLength(M1_LABELS.length)
  })

  it('renders placeholder charts in ChartCards', async () => {
    render(<AdminDashboardPage getClient={fakeClient().getClient} />, { wrapper })
    const chart = screen.getByRole('region', { name: 'Monthly contributions' })
    expect(await within(chart).findByTestId('chart-container')).toBeInTheDocument()
    const total = sum(placeholderAdminDashboard().monthlyContributions.map((m) => m.amount))
    expect(within(chart).getByText(`Last 6 months · ${formatPHP(total)}`)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Fund distribution' })).toBeInTheDocument()
  })
})
