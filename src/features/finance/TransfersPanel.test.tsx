import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { FinancePage } from './FinancePage'
import { toAccountBalance, type AccountBalance, type AccountBalanceRow } from './ledger'
import { TransfersPanel } from './TransfersPanel'
import { FUND_TRANSFER_COLUMNS, type FundTransferRow } from './transfers'

const base: FundTransferRow = {
  id: 'f-1',
  transfer_code: 'TF-000001',
  transfer_date: '2026-04-10',
  from_account_id: 'a-1',
  from_account_name: 'Cash on Hand',
  to_account_id: 'a-2',
  to_account_name: 'Bank Demo',
  amount_centavos: '2500075',
  reference_no: 'DS-1',
  description: 'Bank deposit of cash',
  status: 'approved',
  recorded_by: 'u-1',
  recorded_by_name: 'Fake Treasurer',
  created_at: '2026-04-10T01:00:00Z',
  approved_by: 'u-1',
  approved_by_name: 'Fake Treasurer',
  approved_at: '2026-04-10T01:00:00Z',
  rejected_at: null,
  rejection_reason: null,
  reverses_transfer_id: null,
  reverses_transfer_code: null,
  reversed_by_transfer_id: null,
  reversed_by_transfer_code: null,
  out_transaction_id: 't-1',
  out_txn_code: 'TX-000201',
  in_transaction_id: 't-2',
  in_txn_code: 'TX-000202',
}

const ROWS: FundTransferRow[] = [
  base,
  {
    ...base,
    id: 'f-2',
    transfer_code: 'TF-000002',
    from_account_id: 'a-2',
    from_account_name: 'Bank Demo',
    to_account_id: 'a-3',
    to_account_name: 'GCash Demo',
    amount_centavos: '10000',
    description: null,
    status: 'pending',
    approved_by: null,
    approved_by_name: null,
    approved_at: null,
    out_txn_code: 'TX-000203',
    in_txn_code: 'TX-000204',
  },
  {
    ...base,
    id: 'f-3',
    transfer_code: 'TF-000003',
    from_account_id: 'a-3',
    from_account_name: 'GCash Demo',
    to_account_id: 'a-1',
    to_account_name: 'Cash on Hand',
    amount_centavos: '5000',
    reversed_by_transfer_id: 'f-4',
    reversed_by_transfer_code: 'TF-000004',
    out_txn_code: 'TX-000205',
    in_txn_code: 'TX-000206',
  },
  {
    ...base,
    id: 'f-4',
    transfer_code: 'TF-000004',
    transfer_date: '2026-04-12',
    from_account_id: 'a-1',
    from_account_name: 'Cash on Hand',
    to_account_id: 'a-3',
    to_account_name: 'GCash Demo',
    amount_centavos: '5000',
    reference_no: 'TF-000003',
    description: 'Reversal of TF-000003: wrong wallet',
    reverses_transfer_id: 'f-3',
    reverses_transfer_code: 'TF-000003',
    out_txn_code: 'TX-000207',
    in_txn_code: 'TX-000208',
  },
]

const balanceRow = (id: string, name: string, balance: string): AccountBalanceRow => ({
  account_id: id,
  name,
  type: 'cash',
  is_active: true,
  balance_centavos: balance,
  approved_in_centavos: balance,
  approved_out_centavos: '0',
  approved_count: 1,
  pending_count: 0,
  rejected_count: 0,
})

const BALANCE_ROWS: AccountBalanceRow[] = [
  balanceRow('a-2', 'Bank Demo', '9007199254740993'),
  balanceRow('a-1', 'Cash on Hand', '500050'),
]
const ACCOUNTS: AccountBalance[] = BALANCE_ROWS.map(toAccountBalance)

function fakeClient(opts: { rpcError?: { message: string } } = {}) {
  const tfSelect = vi.fn(() => ({ order: async () => ({ data: ROWS, error: null }) }))
  const from = vi.fn((table: string) => {
    if (table === 'fund_transfer_details') return { select: tfSelect }
    if (table === 'general_transactions')
      return { select: () => ({ order: async () => ({ data: [], error: null }) }) }
    if (table === 'account_balances')
      return { select: () => ({ order: async () => ({ data: BALANCE_ROWS, error: null }) }) }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async () =>
    opts.rpcError ? { data: null, error: opts.rpcError } : { data: 'new-id', error: null },
  )
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, rpc, tfSelect, getClient: async () => client }
}

function wrap(children: React.ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

function renderPanel(fake = fakeClient()) {
  render(wrap(<TransfersPanel accounts={ACCOUNTS} getClient={fake.getClient} />))
  return fake
}

const table = () => screen.getByRole('table', { name: 'Fund transfers' })

describe('TransfersPanel', () => {
  it('lists transfers with exact amounts, accounts, ledger codes and reversal links', async () => {
    const fake = renderPanel()
    expect(await screen.findByText('TF-000001')).toBeInTheDocument()
    expect(fake.tfSelect).toHaveBeenCalledWith(FUND_TRANSFER_COLUMNS)
    const t = table()
    expect(within(t).getByText('₱25,000.75')).toBeInTheDocument()
    expect(within(t).getByText('TX-000201 / TX-000202')).toBeInTheDocument()
    expect(within(t).getByText('by TF-000004')).toBeInTheDocument()
    expect(within(t).getByText('reverses TF-000003')).toBeInTheDocument()
  })

  it('offers approve/reject on pending transfers and reverse only on approved, unreversed ones', async () => {
    renderPanel()
    await screen.findByText('TF-000001')
    expect(screen.getByRole('button', { name: 'Approve TF-000002' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reject TF-000002' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reverse TF-000002' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reverse TF-000001' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve TF-000001' })).not.toBeInTheDocument()
    // Already reversed, and the reversal transfer itself: no actions.
    expect(screen.queryByRole('button', { name: 'Reverse TF-000003' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reverse TF-000004' })).not.toBeInTheDocument()
  })

  it('approves both legs through approve_fund_transfer', async () => {
    const fake = renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve TF-000002' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/TF-000002 · ₱100.00 from Bank Demo to GCash Demo/),
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('approve_fund_transfer', { p_transfer_id: 'f-2' }),
    )
  })

  it('rejecting requires a reason; then calls reject_fund_transfer', async () => {
    const fake = renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Reject TF-000002' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a reason.')
    expect(fake.rpc).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: ' typo ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('reject_fund_transfer', {
        p_transfer_id: 'f-2',
        p_reason: 'typo',
      }),
    )
  })

  it('reverses the pair with a reason and shows a database refusal (D12)', async () => {
    const fake = renderPanel(
      fakeClient({ rpcError: { message: 'insufficient funds: 2500075 centavos out exceeds' } }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse TF-000001' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'wrong bank' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('insufficient funds')
    expect(fake.rpc).toHaveBeenCalledWith('reverse_fund_transfer', {
      p_transfer_id: 'f-1',
      p_reason: 'wrong bank',
    })
  })

  it('transfer funds: from/to show balances; pesos → integer centavos; approve now by default', async () => {
    const fake = renderPanel()
    await screen.findByText('TF-000001')
    fireEvent.click(screen.getByRole('button', { name: /transfer funds/i }))
    const dialog = await screen.findByRole('dialog')
    const from = within(dialog).getByLabelText('From')
    const to = within(dialog).getByLabelText('To')
    expect(
      within(from)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      'Choose the source…',
      'Bank Demo — balance ₱90,071,992,547,409.93',
      'Cash on Hand — balance ₱5,000.50',
    ])
    expect(within(dialog).getByLabelText(/approve now/i)).toBeChecked()

    fireEvent.change(from, { target: { value: 'a-1' } })
    fireEvent.change(to, { target: { value: 'a-2' } })
    fireEvent.change(within(dialog).getByLabelText('Amount (PHP)'), {
      target: { value: '1,000,000.10' },
    })
    fireEvent.change(within(dialog).getByLabelText('Transfer date'), {
      target: { value: '2026-04-15' },
    })
    fireEvent.change(within(dialog).getByLabelText('Reference number'), {
      target: { value: 'DS-77' },
    })
    fireEvent.change(within(dialog).getByLabelText('Description'), {
      target: { value: 'Cash to bank' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Transfer' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('record_fund_transfer', {
        p_from: 'a-1',
        p_to: 'a-2',
        p_amount_centavos: 100000010,
        p_date: '2026-04-15',
        p_reference_no: 'DS-77',
        p_description: 'Cash to bank',
        p_approve: true,
      }),
    )
  })

  it('transfer funds: validation blocks bad input (same account, bad amount) before any call', async () => {
    const fake = renderPanel()
    await screen.findByText('TF-000001')
    fireEvent.click(screen.getByRole('button', { name: /transfer funds/i }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('From'), { target: { value: 'a-1' } })
    fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: 'a-1' } })
    fireEvent.change(within(dialog).getByLabelText('Amount (PHP)'), { target: { value: '0' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Transfer' }))
    expect(
      await within(dialog).findByText('The destination must differ from the source.'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('The amount must be greater than zero.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()
  })
})

describe('FinancePage · fund transfers', () => {
  it('shows the transfers panel and its Transfer funds action on /admin/finance', async () => {
    const fake = fakeClient()
    render(wrap(<FinancePage getClient={fake.getClient} />))
    const panel = await screen.findByRole('region', { name: 'Fund transfers' })
    expect(await within(panel).findByText('TF-000001')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /transfer funds/i })).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('fund_transfer_details')
  })
})
