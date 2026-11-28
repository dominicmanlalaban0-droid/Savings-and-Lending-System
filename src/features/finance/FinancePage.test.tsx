import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { FinancePage } from './FinancePage'
import { GENERAL_TRANSACTION_COLUMNS, type GeneralTransactionRow } from './general'
import { ACCOUNT_BALANCE_COLUMNS, type AccountBalanceRow } from './ledger'

const base: GeneralTransactionRow = {
  id: 't-1',
  txn_code: 'TX-000101',
  txn_date: '2026-04-05',
  txn_type: 'receipt',
  base_type: 'receipt',
  direction: 'in',
  amount_centavos: '500050',
  account_id: 'a-1',
  account_name: 'Cash on Hand',
  category: 'fee',
  reference_no: 'OR-1',
  description: 'Membership fee',
  approval_status: 'approved',
  recorded_by: 'u-1',
  recorded_by_name: 'Fake Treasurer',
  recorded_at: '2026-04-05T01:00:00Z',
  approved_by: 'u-1',
  approved_by_name: 'Fake Treasurer',
  approved_at: '2026-04-05T01:00:00Z',
  rejected_at: null,
  rejection_reason: null,
  reverses_transaction_id: null,
  reverses_txn_code: null,
  reversed_by_transaction_id: null,
  reversed_by_txn_code: null,
}

const ROWS: GeneralTransactionRow[] = [
  base,
  {
    ...base,
    id: 't-2',
    txn_code: 'TX-000102',
    txn_date: '2026-04-10',
    txn_type: 'disbursement',
    base_type: 'disbursement',
    direction: 'out',
    amount_centavos: '120000',
    category: 'operating',
    reference_no: null,
    description: 'Office supplies',
    approval_status: 'pending',
    approved_by: null,
    approved_by_name: null,
    approved_at: null,
  },
  {
    ...base,
    id: 't-3',
    txn_code: 'TX-000103',
    txn_date: '2026-04-12',
    txn_type: 'deposit',
    base_type: 'deposit',
    amount_centavos: '1000000',
    account_id: 'a-2',
    account_name: 'Bank Demo',
    category: 'none',
    description: 'Capital in',
    reversed_by_transaction_id: 't-4',
    reversed_by_txn_code: 'TX-000104',
  },
  {
    ...base,
    id: 't-4',
    txn_code: 'TX-000104',
    txn_date: '2026-04-13',
    txn_type: 'reversal',
    base_type: 'deposit',
    direction: 'out',
    amount_centavos: '1000000',
    account_id: 'a-2',
    account_name: 'Bank Demo',
    category: 'none',
    description: 'Reversal of TX-000103: wrong account',
    reverses_transaction_id: 't-3',
    reverses_txn_code: 'TX-000103',
  },
]

const BALANCES: AccountBalanceRow[] = [
  {
    account_id: 'a-2',
    name: 'Bank Demo',
    type: 'bank',
    is_active: true,
    // Beyond 2^53: must render exactly.
    balance_centavos: '9007199254740993',
    approved_in_centavos: '9007199254740993',
    approved_out_centavos: '0',
    approved_count: 1,
    pending_count: 0,
    rejected_count: 0,
  },
  {
    account_id: 'a-1',
    name: 'Cash on Hand',
    type: 'cash',
    is_active: true,
    balance_centavos: '500050',
    approved_in_centavos: '500050',
    approved_out_centavos: '0',
    approved_count: 1,
    pending_count: 1,
    rejected_count: 0,
  },
  {
    account_id: 'a-3',
    name: 'Old Wallet',
    type: 'e_wallet',
    is_active: false,
    balance_centavos: '0',
    approved_in_centavos: '0',
    approved_out_centavos: '0',
    approved_count: 0,
    pending_count: 0,
    rejected_count: 0,
  },
]

function fakeClient(opts: { rpcError?: { message: string } } = {}) {
  const txSelect = vi.fn(() => ({ order: async () => ({ data: ROWS, error: null }) }))
  const balSelect = vi.fn(() => ({ order: async () => ({ data: BALANCES, error: null }) }))
  const from = vi.fn((table: string) => {
    if (table === 'general_transactions') return { select: txSelect }
    if (table === 'account_balances') return { select: balSelect }
    if (table === 'fund_transfer_details')
      return { select: () => ({ order: async () => ({ data: [], error: null }) }) }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async () =>
    opts.rpcError ? { data: null, error: opts.rpcError } : { data: 'new-id', error: null },
  )
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, rpc, txSelect, balSelect, getClient: async () => client }
}

function renderPage(fake = fakeClient()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <FinancePage getClient={fake.getClient} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fake
}

const table = () => screen.getByRole('table', { name: 'General transactions' })
const rowCodes = () =>
  within(table())
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[0]?.textContent ?? '')

describe('FinancePage', () => {
  it('lists general transactions with exact signed amounts, selecting money as text', async () => {
    const fake = renderPage()
    expect(await screen.findByText('TX-000101')).toBeInTheDocument()
    expect(fake.txSelect).toHaveBeenCalledWith(GENERAL_TRANSACTION_COLUMNS)
    expect(GENERAL_TRANSACTION_COLUMNS).toContain('amount_centavos::text')
    expect(fake.balSelect).toHaveBeenCalledWith(ACCOUNT_BALANCE_COLUMNS)
    const t = table()
    expect(within(t).getByText('₱5,000.50')).toBeInTheDocument()
    expect(within(t).getByText('-₱1,200.00')).toBeInTheDocument()
    expect(within(t).getAllByText('Fee').length).toBeGreaterThan(0)
    expect(within(t).getByText('by TX-000104')).toBeInTheDocument()
    expect(within(t).getByText('reverses TX-000103')).toBeInTheDocument()
    expect(within(t).getAllByText('Fake Treasurer').length).toBeGreaterThan(0)
  })

  it('shows account balances from account_balances exactly (beyond 2^53)', async () => {
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Fund location balances' })
    expect(await within(panel).findByText('₱90,071,992,547,409.93')).toBeInTheDocument()
    expect(within(panel).getByText('₱5,000.50')).toBeInTheDocument()
    expect(within(panel).getByText('1 pending')).toBeInTheDocument()
    expect(within(panel).getByText('Old Wallet (inactive)')).toBeInTheDocument()
  })

  it('filters by type, status, category and date', async () => {
    renderPage()
    await screen.findByText('TX-000101')
    fireEvent.change(screen.getByLabelText('Filter by type'), { target: { value: 'disbursement' } })
    expect(rowCodes()).toEqual(['TX-000102'])
    fireEvent.change(screen.getByLabelText('Filter by type'), { target: { value: 'all' } })
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'pending' } })
    expect(rowCodes()).toEqual(['TX-000102'])
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'all' } })
    fireEvent.change(screen.getByLabelText('Filter by category'), { target: { value: 'none' } })
    expect(
      rowCodes()
        .map((c) => c.slice(0, 9))
        .sort(),
    ).toEqual(['TX-000103', 'TX-000104'])
    fireEvent.change(screen.getByLabelText('Filter by category'), { target: { value: 'all' } })
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-04-06' } })
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-04-12' } })
    expect(
      rowCodes()
        .map((c) => c.slice(0, 9))
        .sort(),
    ).toEqual(['TX-000102', 'TX-000103'])
  })

  it('offers approve/reject only on pending rows and reverse only on approved, unreversed rows', async () => {
    renderPage()
    await screen.findByText('TX-000101')
    expect(screen.getByRole('button', { name: 'Approve TX-000102' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reject TX-000102' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reverse TX-000102' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reverse TX-000101' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve TX-000101' })).not.toBeInTheDocument()
    // Already reversed, and the reversal row itself: no actions.
    expect(screen.queryByRole('button', { name: 'Reverse TX-000103' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reverse TX-000104' })).not.toBeInTheDocument()
  })

  it('approves through approve_transaction after confirmation', async () => {
    const fake = renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve TX-000102' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(/TX-000102 · Cash disbursement of ₱1,200.00/),
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('approve_transaction', { p_transaction_id: 't-2' }),
    )
  })

  it('rejecting requires a reason; then calls reject_transaction', async () => {
    const fake = renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Reject TX-000102' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a reason.')
    expect(fake.rpc).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: ' duplicate ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('reject_transaction', {
        p_transaction_id: 't-2',
        p_reason: 'duplicate',
      }),
    )
  })

  it('reverses with a reason and shows a database refusal (D12)', async () => {
    const fake = renderPage(
      fakeClient({
        rpcError: {
          message: 'insufficient funds: 500050 centavos out exceeds the fund location balance',
        },
      }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse TX-000101' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'error' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('insufficient funds')
    expect(fake.rpc).toHaveBeenCalledWith('reverse_transaction', {
      p_transaction_id: 't-1',
      p_reason: 'error',
    })
  })

  it('new transaction: type drives the allowed categories; pesos → integer centavos', async () => {
    const fake = renderPage()
    await screen.findByText('TX-000101')
    fireEvent.click(screen.getByRole('button', { name: /new transaction/i }))
    const dialog = await screen.findByRole('dialog')
    const category = within(dialog).getByLabelText('Category')
    const options = () =>
      within(category)
        .getAllByRole('option')
        .map((o) => o.textContent)
    expect(options()).toEqual(['Fee', 'Penalty', 'Other income'])
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'disbursement' } })
    expect(options()).toEqual(['Operating expense', 'Bank charge', 'Other expense'])
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'withdrawal' } })
    expect(options()).toEqual(['None'])

    // Fund locations: active only, each with its balance.
    const account = within(dialog).getByLabelText('Fund location')
    expect(
      within(account)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      'Choose a fund location…',
      'Bank Demo — balance ₱90,071,992,547,409.93',
      'Cash on Hand — balance ₱5,000.50',
    ])

    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'receipt' } })
    fireEvent.change(category, { target: { value: 'penalty' } })
    fireEvent.change(within(dialog).getByLabelText('Amount (PHP)'), {
      target: { value: '1,000,000.10' },
    })
    fireEvent.change(within(dialog).getByLabelText('Transaction date'), {
      target: { value: '2026-04-15' },
    })
    fireEvent.change(account, { target: { value: 'a-1' } })
    fireEvent.change(within(dialog).getByLabelText('Reference number'), {
      target: { value: 'OR-77' },
    })
    fireEvent.change(within(dialog).getByLabelText('Description'), {
      target: { value: 'Late fee' },
    })
    fireEvent.click(within(dialog).getByLabelText(/approve now/i))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('record_general_transaction', {
        p_txn_type: 'receipt',
        p_category: 'penalty',
        p_amount_centavos: 100000010,
        p_account_id: 'a-1',
        p_txn_date: '2026-04-15',
        p_description: 'Late fee',
        p_reference_no: 'OR-77',
        p_approve: true,
      }),
    )
  })

  it('new transaction: validation blocks bad input before any call', async () => {
    const fake = renderPage()
    await screen.findByText('TX-000101')
    fireEvent.click(screen.getByRole('button', { name: /new transaction/i }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Amount (PHP)'), { target: { value: '1.005' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record' }))
    expect(
      await within(dialog).findByText('Enter an amount in pesos, e.g. 1,500.00.'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Choose a fund location.')).toBeInTheDocument()
    expect(within(dialog).getByText('Enter a description.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()
  })
})
