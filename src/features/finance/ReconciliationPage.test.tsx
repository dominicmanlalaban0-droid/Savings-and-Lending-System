import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { todayInManila } from '@/lib/dates'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  formatVariance,
  LATEST_RECONCILIATION_COLUMNS,
  RECONCILIATION_HISTORY_COLUMNS,
  type LatestReconciliationRow,
  type ReconciliationHistoryRow,
} from './reconciliation'
import { RECON_LOAD_FAILED, ReconciliationPage } from './ReconciliationPage'

const cash: LatestReconciliationRow = {
  account_id: 'a-1',
  account_name: 'Cash on Hand',
  account_type: 'cash',
  is_active: true,
  current_balance_centavos: '100550',
  reconciliation_id: 'r-3',
  recon_code: 'RC-000003',
  as_of_date: '2026-04-19',
  counted_balance_centavos: '99000',
  ledger_balance_centavos: '100000',
  variance_centavos: '-1000',
  status: 'variance',
  notes: 'short by 10 pesos',
  recorded_by: 'u-1',
  recorded_by_name: 'Fake Treasurer',
  recorded_at: '2026-04-19T08:00:00Z',
  ledger_balance_now_centavos: '100250',
  changed_since_reconciliation: true,
}

const LATEST: LatestReconciliationRow[] = [
  cash,
  {
    ...cash,
    account_id: 'a-2',
    account_name: 'Bank Demo',
    account_type: 'bank',
    current_balance_centavos: '9007199254740993',
    reconciliation_id: 'r-9',
    recon_code: 'RC-000009',
    as_of_date: '2026-04-30',
    counted_balance_centavos: '500000',
    ledger_balance_centavos: '500000',
    variance_centavos: '0',
    status: 'reconciled',
    notes: null,
    ledger_balance_now_centavos: '500000',
    changed_since_reconciliation: false,
  },
  {
    ...cash,
    account_id: 'a-3',
    account_name: 'GCash Demo',
    account_type: 'e_wallet',
    current_balance_centavos: '0',
    reconciliation_id: null,
    recon_code: null,
    as_of_date: null,
    counted_balance_centavos: null,
    ledger_balance_centavos: null,
    variance_centavos: null,
    status: null,
    notes: null,
    recorded_by: null,
    recorded_by_name: null,
    recorded_at: null,
    ledger_balance_now_centavos: null,
    changed_since_reconciliation: null,
  },
]

const hist: ReconciliationHistoryRow = {
  id: 'r-1',
  recon_code: 'RC-000001',
  account_id: 'a-1',
  as_of_date: '2026-04-07',
  counted_balance_centavos: '80000',
  ledger_balance_centavos: '80000',
  variance_centavos: '0',
  status: 'reconciled',
  notes: null,
  recorded_by: 'u-1',
  recorded_at: '2026-04-07T08:00:00Z',
  supersedes_id: null,
  financial_accounts: { name: 'Cash on Hand' },
}

const HISTORY: ReconciliationHistoryRow[] = [
  {
    ...hist,
    id: 'r-2',
    recon_code: 'RC-000002',
    counted_balance_centavos: '79950',
    variance_centavos: '-50',
    status: 'variance',
    notes: 'recount: coin miscount',
    supersedes_id: 'r-1',
  },
  hist,
]

function fakeClient(
  opts: { rpcError?: { message: string }; loadError?: boolean; ledger?: number } = {},
) {
  const latestSelect = vi.fn(() => ({
    order: async () =>
      opts.loadError ? { data: null, error: { message: 'boom' } } : { data: LATEST, error: null },
  }))
  const historySelect = vi.fn(() => ({
    order: async () => ({ data: HISTORY, error: null }),
  }))
  const from = vi.fn((table: string) => {
    if (table === 'latest_reconciliations') return { select: latestSelect }
    if (table === 'account_reconciliations') return { select: historySelect }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async (fn: string) => {
    if (fn === 'account_balance_as_of') return { data: opts.ledger ?? 100000, error: null }
    return opts.rpcError ? { data: null, error: opts.rpcError } : { data: 'new-id', error: null }
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, rpc, latestSelect, historySelect, getClient: async () => client }
}

function renderPage(fake = fakeClient()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ReconciliationPage getClient={fake.getClient} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fake
}

const recordCalls = (rpc: ReturnType<typeof fakeClient>['rpc']) =>
  rpc.mock.calls.filter((c) => (c as unknown[])[0] === 'record_reconciliation')

describe('formatVariance', () => {
  it('signs over-counts and keeps shortages negative', () => {
    expect(formatVariance(500n)).toBe('+₱5.00')
    expect(formatVariance(-1000n)).toBe('-₱10.00')
    expect(formatVariance(0n)).toBe('₱0.00')
  })
})

describe('ReconciliationPage', () => {
  it('shows one card per fund location with balance, last count, variance and changed flag', async () => {
    const fake = renderPage()
    const card = await screen.findByRole('region', { name: 'Cash on Hand' })
    expect(fake.latestSelect).toHaveBeenCalledWith(LATEST_RECONCILIATION_COLUMNS)
    expect(within(card).getByText('₱1,005.50')).toBeInTheDocument()
    expect(within(card).getByText('Variance -₱10.00')).toBeInTheDocument()
    expect(within(card).getByText('Ledger changed since count')).toBeInTheDocument()

    const bank = screen.getByRole('region', { name: 'Bank Demo' })
    expect(within(bank).getByText('₱90,071,992,547,409.93')).toBeInTheDocument()
    expect(within(bank).getByText('Reconciled')).toBeInTheDocument()
    expect(within(bank).queryByText('Ledger changed since count')).not.toBeInTheDocument()

    const wallet = screen.getByRole('region', { name: 'GCash Demo' })
    expect(within(wallet).getByText('Never')).toBeInTheDocument()
  })

  it('lists the immutable history with re-count links', async () => {
    const fake = renderPage()
    const table = await screen.findByRole('table', { name: 'Reconciliation history' })
    await within(table).findByText('RC-000002')
    expect(fake.historySelect).toHaveBeenCalledWith(RECONCILIATION_HISTORY_COLUMNS)
    expect(within(table).getByText('re-count of RC-000001')).toBeInTheDocument()
    expect(within(table).getByText('superseded by RC-000002')).toBeInTheDocument()
    expect(within(table).getByText('Variance -₱0.50')).toBeInTheDocument()
  })

  it('records a zero-variance count from a card as exact centavos (no notes needed)', async () => {
    const fake = renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Reconcile Cash on Hand' }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(within(dialog).getByLabelText('Fund location')).toHaveValue('a-1'))
    fireEvent.change(within(dialog).getByLabelText('Counted amount (PHP)'), {
      target: { value: '1,000.00' },
    })
    await waitFor(() =>
      expect(within(dialog).getByTestId('rc-ledger')).toHaveTextContent('₱1,000.00'),
    )
    expect(within(dialog).getByTestId('rc-variance')).toHaveTextContent('₱0.00')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record count' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('record_reconciliation', {
        p_account_id: 'a-1',
        p_as_of: todayInManila(),
        p_counted_centavos: 100000,
      }),
    )
    expect(fake.rpc).toHaveBeenCalledWith('account_balance_as_of', {
      p_account_id: 'a-1',
      p_as_of: todayInManila(),
    })
  })

  it('requires notes when the count differs from the ledger, then sends them', async () => {
    const fake = renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Reconcile' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Fund location'), { target: { value: 'a-2' } })
    fireEvent.change(within(dialog).getByLabelText('Count date'), {
      target: { value: '2026-04-30' },
    })
    fireEvent.change(within(dialog).getByLabelText('Counted amount (PHP)'), {
      target: { value: '999.90' },
    })
    await waitFor(() =>
      expect(within(dialog).getByTestId('rc-variance')).toHaveTextContent('-₱0.10'),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record count' }))
    expect(
      await within(dialog).findByText('Explain the variance in the notes.'),
    ).toBeInTheDocument()
    expect(recordCalls(fake.rpc)).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText('Notes'), { target: { value: ' coin short ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record count' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('record_reconciliation', {
        p_account_id: 'a-2',
        p_as_of: '2026-04-30',
        p_counted_centavos: 99990,
        p_notes: 'coin short',
      }),
    )
  })

  it('refuses a negative count in the form and shows database errors', async () => {
    const fake = renderPage(fakeClient({ rpcError: { message: 'notes are required' } }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reconcile Bank Demo' }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(within(dialog).getByLabelText('Fund location')).toHaveValue('a-2'))
    fireEvent.change(within(dialog).getByLabelText('Counted amount (PHP)'), {
      target: { value: '-1' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record count' }))
    expect(
      await within(dialog).findByText('The counted amount cannot be negative.'),
    ).toBeInTheDocument()
    expect(recordCalls(fake.rpc)).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText('Counted amount (PHP)'), {
      target: { value: '1000' },
    })
    await waitFor(() =>
      expect(within(dialog).getByTestId('rc-variance')).toHaveTextContent('₱0.00'),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record count' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('notes are required')
  })

  it('shows a load error', async () => {
    renderPage(fakeClient({ loadError: true }))
    expect(await screen.findByText(RECON_LOAD_FAILED)).toBeInTheDocument()
  })
})
