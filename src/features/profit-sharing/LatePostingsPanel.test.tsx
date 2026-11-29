import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { LatePostingsPanel } from './LatePostingsPanel'
import { LATE_POSTING_COLUMNS, type LatePostingRow } from './periods'

const PROBE: LatePostingRow = {
  id: 'l-1',
  transaction_id: 't-1',
  txn_code: 'TX-000777',
  approval_status: 'approved',
  affected_period_id: 'p-25',
  affected_period_code: 'PP-2025',
  affected_period_status: 'profit_approved',
  original_txn_date: '2025-05-01',
  entered_at: '2026-11-29T01:02:03+00:00',
  booking_on: '2026-11-29',
  entered_by: 'u-1',
  entered_by_name: 'Fake Treasurer',
  amount_centavos: '777',
  txn_type: 'receipt',
  direction: 'in',
  category: 'other_income',
  status: 'flagged',
  resolution_reason: null,
  resolved_at: null,
  self_resolved: false,
  attributed_period_code: 'PP-2026',
  attributed_period_status: 'draft',
  can_restate: false,
}

const ROWS: LatePostingRow[] = [
  PROBE,
  {
    ...PROBE,
    id: 'l-2',
    txn_code: 'TX-000778',
    txn_type: 'reversal',
    direction: 'out',
    amount_centavos: '200000',
    affected_period_id: 'p-23',
    affected_period_code: 'PP-2023',
    affected_period_status: 'draft',
    attributed_period_code: null,
    attributed_period_status: null,
    can_restate: true,
  },
  {
    ...PROBE,
    id: 'l-3',
    txn_code: 'TX-000779',
    status: 'resolved_current_period',
    resolution_reason: 'keep',
    attributed_period_code: 'PP-2026',
    self_resolved: true,
  },
]

function fakeClient(opts: { rpcError?: string } = {}) {
  const eq = vi.fn(() => ({ order: async () => ({ data: [PROBE], error: null }) }))
  const select = vi.fn(() => ({ eq, order: async () => ({ data: ROWS, error: null }) }))
  const from = vi.fn(() => ({ select }))
  const rpc = vi.fn(async () =>
    opts.rpcError ? { data: null, error: { message: opts.rpcError } } : { data: 'p', error: null },
  )
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, select, eq, rpc, getClient: async () => client }
}

function renderPanel(fake = fakeClient(), periodId: string | null = null) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <LatePostingsPanel periodId={periodId} getClient={fake.getClient} />
    </QueryClientProvider>,
  )
  return fake
}

describe('LatePostingsPanel (D22)', () => {
  it('lists flagged items with original date, entry time, user, amount and affected period', async () => {
    const fake = renderPanel()
    const table = await screen.findByRole('table', { name: 'Late-posted transactions' })
    expect(fake.from).toHaveBeenCalledWith('late_posted_transaction_details')
    expect(fake.select).toHaveBeenCalledWith(LATE_POSTING_COLUMNS)
    const probe = within(table).getByText('TX-000777 · receipt').closest('tr')!
    expect(probe).toHaveTextContent('2025-05-01')
    expect(probe).toHaveTextContent('2026-11-29T01:02:03+00:00')
    expect(probe).toHaveTextContent('Fake Treasurer')
    expect(probe).toHaveTextContent('₱7.77')
    expect(probe).toHaveTextContent('PP-2025')
    expect(probe).toHaveTextContent('Flagged — counted in an open period')
    expect(probe).toHaveTextContent('booked 2026-11-29 · counted in PP-2026')
    const reversal = within(table).getByText('TX-000778 · reversal').closest('tr')!
    expect(reversal).toHaveTextContent('-₱2,000.00')
    expect(reversal).toHaveTextContent('unassigned until an open period exists')
    const resolved = within(table).getByText('TX-000779 · receipt').closest('tr')!
    expect(resolved).toHaveTextContent('Kept in current period')
    expect(resolved).toHaveTextContent('PP-2026 · self-resolved · keep')
    expect(within(resolved).queryByRole('button')).not.toBeInTheDocument()
  })

  it('filters by period on the period page', async () => {
    const fake = renderPanel(fakeClient(), 'p-25')
    await screen.findByText('TX-000777 · receipt')
    expect(fake.eq).toHaveBeenCalledWith('affected_period_id', 'p-25')
    expect(screen.queryByText('TX-000778 · reversal')).not.toBeInTheDocument()
  })

  it('Option A needs a reason, then calls resolve_late_posting_current_period', async () => {
    const fake = renderPanel()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Keep TX-000777 in the current period' }),
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a reason.')
    expect(fake.rpc).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('Reason'), {
      target: { value: '  entered late, keep in 2026 ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('resolve_late_posting_current_period', {
        p_id: 'l-1',
        p_reason: 'entered late, keep in 2026',
      }),
    )
  })

  it('Option B is only offered after a reopen and calls resolve_late_posting_restate', async () => {
    const fake = renderPanel()
    expect(
      await screen.findByRole('button', { name: 'Restate TX-000777 into PP-2025' }),
    ).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Restate TX-000778 into PP-2023' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Restate into PP-2023?')
    fireEvent.change(within(dialog).getByLabelText('Reason'), {
      target: { value: 'belongs there' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('resolve_late_posting_restate', {
        p_id: 'l-2',
        p_reason: 'belongs there',
      }),
    )
  })

  it('shows a database refusal in the dialog', async () => {
    renderPanel(fakeClient({ rpcError: 'period PP-2023 is profit_approved: reopen it first' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restate TX-000778 into PP-2023' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'x' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('reopen it first')
  })
})
