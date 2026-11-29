import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { NET_PROFIT_COLUMNS, PERIOD_COLUMNS, type ProfitPeriodRow } from './periods'
import { ProfitPeriodPage } from './ProfitPeriodPage'
import { ProfitPeriodsPage } from './ProfitPeriodsPage'

const DRAFT: ProfitPeriodRow = {
  id: 'p-23',
  period_code: 'PP-2023',
  name: 'Financial year 2023',
  period_start: '2023-01-01',
  period_end: '2023-12-31',
  cutoff_date: '2023-12-31',
  calculation_date: '2023-12-31',
  status: 'draft',
  basis: 'savings_balance_at_cutoff',
  eligibility_rules: { require_active: true, min_eligible_centavos: 1, joined_before: null },
  computed_net_profit_centavos: null,
  override_net_profit_centavos: null,
  override_reason: null,
  approved_net_profit_centavos: null,
  profit_approved_by: null,
  profit_approved_at: null,
  reserve_mode: null,
  reserve_value: null,
  approved_reserve_centavos: null,
  distributable_profit_centavos: null,
  reserve_approved_by: null,
  reserve_approved_at: null,
  created_by: 'u-1',
  created_at: '2024-01-05T00:00:00Z',
}

const PROFIT_APPROVED: ProfitPeriodRow = {
  ...DRAFT,
  status: 'profit_approved',
  computed_net_profit_centavos: '199549',
  approved_net_profit_centavos: '199549',
  profit_approved_by: 'u-1',
  profit_approved_at: '2024-01-06T00:00:00Z',
}

const RESERVE_APPROVED: ProfitPeriodRow = {
  ...PROFIT_APPROVED,
  status: 'reserve_approved',
  computed_net_profit_centavos: '199549',
  override_net_profit_centavos: '180000',
  override_reason: 'Restated by PA-000001: late statement',
  approved_net_profit_centavos: '180000',
  reserve_mode: 'percent',
  reserve_value: '12.5',
  approved_reserve_centavos: '22500',
  distributable_profit_centavos: '157500',
  reserve_approved_by: 'u-1',
  reserve_approved_at: '2024-01-07T00:00:00Z',
}

const BREAKDOWN = [
  { category: 'loan_interest', kind: 'income', amount_centavos: '50000' },
  { category: 'fee', kind: 'income', amount_centavos: '150000' },
  { category: 'penalty', kind: 'income', amount_centavos: '25050' },
  { category: 'other_income', kind: 'income', amount_centavos: '9999' },
  { category: 'operating', kind: 'expense', amount_centavos: '30000' },
  { category: 'bank_charge', kind: 'expense', amount_centavos: '1500' },
  { category: 'other_expense', kind: 'expense', amount_centavos: '4000' },
  { category: 'net_profit', kind: 'total', amount_centavos: '199549' },
]

function fakeClient(
  opts: { period?: ProfitPeriodRow; list?: ProfitPeriodRow[]; rpcError?: string } = {},
) {
  const period = opts.period ?? DRAFT
  const periodSelect = vi.fn(() => ({
    order: async () => ({
      data: opts.list ?? [DRAFT, { ...RESERVE_APPROVED, id: 'p-22', period_code: 'PP-2022' }],
      error: null,
    }),
    eq: () => ({ maybeSingle: async () => ({ data: period, error: null }) }),
  }))
  const adjustmentSelect = vi.fn(() => ({
    eq: () => ({
      order: async () => ({
        data:
          period.status === 'reserve_approved'
            ? [
                {
                  id: 'a-1',
                  adjustment_code: 'PA-000001',
                  kind: 'restatement',
                  reason: 'late statement',
                  status: 'approved',
                  adjustment_centavos: '-19549',
                  requested_at: '2024-01-07T00:00:00Z',
                  approved_at: '2024-01-07T00:00:00Z',
                  self_approved: true,
                  rejection_reason: null,
                },
              ]
            : [],
        error: null,
      }),
    }),
  }))
  const from = vi.fn((table: string) => {
    if (table === 'profit_sharing_periods') return { select: periodSelect }
    if (table === 'profit_period_adjustments') return { select: adjustmentSelect }
    if (table === 'late_posted_transaction_details')
      return { select: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) }) }
    // S32 · no profit-share run yet (the panel is covered by ProfitSharePanel.test.tsx).
    if (table === 'profit_share_runs')
      return { select: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) }) }
    throw new Error(`unexpected table ${table}`)
  })
  const netSelect = vi.fn(async () => ({ data: BREAKDOWN, error: null }))
  const rpc = vi.fn((fn: string) => {
    if (fn === 'compute_net_profit') return { select: netSelect }
    if (opts.rpcError) return Promise.resolve({ data: null, error: { message: opts.rpcError } })
    return Promise.resolve({ data: fn === 'create_profit_period' ? 'p-new' : null, error: null })
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, rpc, periodSelect, netSelect, getClient: async () => client }
}

function renderAt(path: string, fake = fakeClient()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/admin/profit-sharing"
            element={<ProfitPeriodsPage getClient={fake.getClient} />}
          />
          <Route
            path="/admin/profit-sharing/:id"
            element={<ProfitPeriodPage getClient={fake.getClient} />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fake
}

const rpcCalls = (rpc: ReturnType<typeof fakeClient>['rpc'], fn: string) =>
  rpc.mock.calls.filter((c) => (c as unknown[])[0] === fn).map((c) => (c as unknown[])[1])

afterEach(() => {
  vi.useRealTimers()
})

describe('ProfitPeriodsPage', () => {
  it('lists periods with status and exact distributable amounts', async () => {
    const fake = renderAt('/admin/profit-sharing')
    const table = await screen.findByRole('table', { name: 'Profit-sharing periods' })
    await within(table).findByText('PP-2023')
    expect(fake.periodSelect).toHaveBeenCalledWith(PERIOD_COLUMNS)
    expect(within(table).getByText('Draft')).toBeInTheDocument()
    expect(within(table).getByText('Reserve approved')).toBeInTheDocument()
    expect(within(table).getByText('₱1,575.00')).toBeInTheDocument()
    expect(within(table).getByText('₱1,800.00')).toBeInTheDocument()
  })

  it('"New period" defaults to the calendar year and creates a draft', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-15T04:00:00Z'))
    const fake = renderAt('/admin/profit-sharing')
    fireEvent.click(await screen.findByRole('button', { name: 'New period' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Financial year')).toHaveValue('2026')
    expect(within(dialog).getByLabelText('Period start')).toHaveValue('2026-01-01')
    expect(within(dialog).getByLabelText('Period end')).toHaveValue('2026-12-31')
    expect(within(dialog).getByLabelText('Contribution cutoff date')).toHaveValue('2026-12-31')

    fireEvent.change(within(dialog).getByLabelText('Financial year'), { target: { value: '2025' } })
    expect(within(dialog).getByLabelText('Period start')).toHaveValue('2025-01-01')
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Financial year 2025')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create period' }))
    await waitFor(() =>
      expect(rpcCalls(fake.rpc, 'create_profit_period')).toEqual([
        {
          p_name: 'Financial year 2025',
          p_period_start: '2025-01-01',
          p_period_end: '2025-12-31',
          p_cutoff_date: '2025-12-31',
          p_calculation_date: '2025-12-31',
          p_basis: 'savings_balance_at_cutoff',
          p_eligibility_rules: {
            require_active: true,
            min_eligible_centavos: 1,
            joined_before: null,
          },
        },
      ]),
    )
  })

  it('validates the new period before calling the database', async () => {
    const fake = renderAt('/admin/profit-sharing')
    fireEvent.click(await screen.findByRole('button', { name: 'New period' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Contribution cutoff date'), {
      target: { value: '1999-01-01' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create period' }))
    expect(await within(dialog).findByText('Cutoff must be within the period')).toBeInTheDocument()
    expect(rpcCalls(fake.rpc, 'create_profit_period')).toEqual([])
  })
})

describe('ProfitPeriodPage', () => {
  it('step 1–2 on a draft: editable configuration and the computed D6 breakdown', async () => {
    const fake = renderAt('/admin/profit-sharing/p-23')
    const steps = await screen.findByRole('list', { name: 'Workflow steps' })
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    expect(within(steps).getByText('1. Configure').closest('li')).toHaveAttribute(
      'aria-current',
      'step',
    )
    await waitFor(() => expect(screen.getByTestId('np-net_profit')).toHaveTextContent('₱1,995.49'))
    expect(fake.netSelect).toHaveBeenCalledWith(NET_PROFIT_COLUMNS)
    expect(rpcCalls(fake.rpc, 'compute_net_profit')).toEqual([
      { p_start: '2023-01-01', p_end: '2023-12-31' },
    ])
    expect(screen.getByTestId('np-loan_interest')).toHaveTextContent('₱500.00')
    expect(screen.getByTestId('np-penalty')).toHaveTextContent('₱250.50')
    expect(screen.getByTestId('np-other_expense')).toHaveTextContent('₱40.00')

    const form = screen.getByRole('form', { name: 'Period configuration' })
    fireEvent.change(within(form).getByLabelText('Contribution cutoff date'), {
      target: { value: '2023-12-15' },
    })
    fireEvent.change(within(form).getByLabelText('Minimum eligible amount (PHP)'), {
      target: { value: '50.00' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Save configuration' }))
    await waitFor(() =>
      expect(rpcCalls(fake.rpc, 'update_profit_period_draft')).toEqual([
        expect.objectContaining({
          p_period_id: 'p-23',
          p_cutoff_date: '2023-12-15',
          p_eligibility_rules: {
            require_active: true,
            min_eligible_centavos: 5000,
            joined_before: null,
          },
        }),
      ]),
    )
  })

  it('approves the computed net profit after confirmation', async () => {
    const fake = renderAt('/admin/profit-sharing/p-23')
    await waitFor(() => expect(screen.getByTestId('np-net_profit')).toHaveTextContent('₱1,995.49'))
    fireEvent.click(screen.getByRole('button', { name: 'Approve net profit' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('₱1,995.49')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(rpcCalls(fake.rpc, 'approve_net_profit')).toEqual([{ p_period_id: 'p-23' }]),
    )
  })

  it('an override requires a reason and is sent as exact centavos', async () => {
    const fake = renderAt('/admin/profit-sharing/p-23')
    await waitFor(() => expect(screen.getByTestId('np-net_profit')).toHaveTextContent('₱1,995.49'))
    const form = screen.getByRole('form', { name: 'Approve net profit' })
    fireEvent.change(within(form).getByLabelText('Override net profit (PHP, optional)'), {
      target: { value: '1,800.00' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Approve net profit' }))
    expect(
      await within(form).findByText('A reason is required for an override'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.change(within(form).getByLabelText('Override reason'), {
      target: { value: '  Audit correction ' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Approve net profit' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Approve' }),
    )
    await waitFor(() =>
      expect(rpcCalls(fake.rpc, 'approve_net_profit')).toEqual([
        { p_period_id: 'p-23', p_override_centavos: 180000, p_reason: 'Audit correction' },
      ]),
    )
  })

  it('does not offer approval before the period has ended', async () => {
    renderAt(
      '/admin/profit-sharing/p-99',
      fakeClient({
        period: {
          ...DRAFT,
          id: 'p-99',
          period_start: '2099-01-01',
          period_end: '2099-12-31',
          cutoff_date: '2099-12-31',
          calculation_date: '2099-12-31',
        },
      }),
    )
    await waitFor(() => expect(screen.getByTestId('np-net_profit')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Approve net profit' })).toBeDisabled()
    expect(screen.getByText(/can be approved from the next day/)).toBeInTheDocument()
  })

  it('step 3: live reserve preview (half-up) and approval with the exact value', async () => {
    const fake = renderAt('/admin/profit-sharing/p-23', fakeClient({ period: PROFIT_APPROVED }))
    const steps = await screen.findByRole('list', { name: 'Workflow steps' })
    expect(within(steps).getByText('3. Reserve').closest('li')).toHaveAttribute(
      'aria-current',
      'step',
    )
    expect(screen.getByTestId('np-approved')).toHaveTextContent('₱1,995.49')
    // Configuration is read-only once the net profit is approved.
    expect(screen.queryByRole('button', { name: 'Save configuration' })).not.toBeInTheDocument()

    const form = screen.getByRole('form', { name: 'Approve reserve' })
    fireEvent.change(within(form).getByLabelText('Reserve (%)'), { target: { value: '12.5' } })
    expect(screen.getByTestId('rs-preview-reserve')).toHaveTextContent('₱249.44')
    expect(screen.getByTestId('rs-preview-distributable')).toHaveTextContent('₱1,746.05')

    fireEvent.change(within(form).getByLabelText('Reserve (%)'), { target: { value: '101' } })
    expect(within(form).getByText('The percentage cannot exceed 100.')).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Approve reserve' })).toBeDisabled()

    fireEvent.change(within(form).getByLabelText('Reserve type'), { target: { value: 'fixed' } })
    fireEvent.change(within(form).getByLabelText('Reserve (PHP)'), {
      target: { value: '1,995.50' },
    })
    expect(within(form).getByText('The reserve cannot exceed the net profit.')).toBeInTheDocument()
    fireEvent.change(within(form).getByLabelText('Reserve (PHP)'), { target: { value: '500' } })
    expect(screen.getByTestId('rs-preview-distributable')).toHaveTextContent('₱1,495.49')
    fireEvent.click(within(form).getByRole('button', { name: 'Approve reserve' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Approve' }),
    )
    await waitFor(() =>
      expect(rpcCalls(fake.rpc, 'approve_reserve')).toEqual([
        { p_period_id: 'p-23', p_mode: 'fixed', p_value: '50000' },
      ]),
    )
  })

  it('shows a database refusal in the confirmation dialog', async () => {
    renderAt(
      '/admin/profit-sharing/p-23',
      fakeClient({
        period: PROFIT_APPROVED,
        rpcError: 'the reserve exceeds the approved net profit',
      }),
    )
    const form = await screen.findByRole('form', { name: 'Approve reserve' })
    fireEvent.change(within(form).getByLabelText('Reserve (%)'), { target: { value: '10' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Approve reserve' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'exceeds the approved net profit',
    )
  })

  it('a reserve-approved period is read-only: snapshot, override, reserve, distributable, adjustments', async () => {
    renderAt('/admin/profit-sharing/p-23', fakeClient({ period: RESERVE_APPROVED }))
    await waitFor(() =>
      expect(screen.getByTestId('rs-distributable')).toHaveTextContent('₱1,575.00'),
    )
    expect(screen.getByTestId('rs-reserve')).toHaveTextContent('₱225.00 (12.5%)')
    expect(screen.getByRole('note')).toHaveTextContent(
      'Postings dated 2023-01-01 – 2023-12-31 entered from now on are flagged as late',
    )
    expect(screen.getByTestId('np-computed')).toHaveTextContent('₱1,995.49')
    expect(screen.getByTestId('np-approved')).toHaveTextContent('₱1,800.00')
    expect(screen.getByText('Restated by PA-000001: late statement')).toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Approve reserve' })).not.toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Approve net profit' })).not.toBeInTheDocument()
    const history = await screen.findByRole('list', { name: 'Adjustment history' })
    expect(history).toHaveTextContent(
      'PA-000001 · restatement · approved · Δ -₱195.49 · self-approved',
    )
  })

  it('step 4 on a reserve-approved period: Calculate shares calls calculate_profit_shares', async () => {
    const fake = fakeClient({ period: RESERVE_APPROVED })
    renderAt('/admin/profit-sharing/p-23', fake)
    const steps = await screen.findByRole('list', { name: 'Workflow steps' })
    expect(within(steps).getByText('4. Calculate').closest('li')).toHaveAttribute(
      'aria-current',
      'step',
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Calculate shares' }))
    await waitFor(() =>
      expect(rpcCalls(fake.rpc, 'calculate_profit_shares')).toEqual([{ p_period: 'p-23' }]),
    )
  })

  it('warns when the books changed after the net profit was approved', async () => {
    renderAt(
      '/admin/profit-sharing/p-23',
      fakeClient({
        period: {
          ...PROFIT_APPROVED,
          computed_net_profit_centavos: '100000',
          approved_net_profit_centavos: '100000',
        },
      }),
    )
    expect(await screen.findByRole('status')).toHaveTextContent(
      'The books for this period changed after approval (now ₱1,995.49)',
    )
  })
})
