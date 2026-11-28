import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { ContributionsPage } from './ContributionsPage'
import { CONTRIBUTION_DETAIL_COLUMNS, type ContributionDetailRow } from './contributions'
import { MEMBER_TOTALS_COLUMNS, type MemberTotalsRow } from './summaries'

const base: ContributionDetailRow = {
  id: 'c-1',
  contribution_code: 'CT-000001',
  member_id: 'm-1',
  member_code: 'M-000001',
  member_name: 'Fake Ana Reyes',
  txn_date: '2026-02-01',
  amount_centavos: '100000',
  kind: 'contribution',
  payment_method: 'cash',
  account_id: 'a-1',
  account_name: 'Cash on Hand',
  reference_no: 'OR-0101',
  status: 'verified',
  verified_by: 'u-1',
  verified_at: '2026-02-01T00:00:00Z',
  remarks: null,
  ledger_txn_code: 'TX-000005',
}

const ROWS: ContributionDetailRow[] = [
  base,
  {
    ...base,
    id: 'c-2',
    contribution_code: 'CT-000002',
    txn_date: '2026-03-20',
    amount_centavos: '25000',
    kind: 'withdrawal',
    reference_no: 'OR-0103',
  },
  {
    ...base,
    id: 'c-3',
    contribution_code: 'CT-000003',
    member_id: 'm-2',
    member_code: 'M-000002',
    member_name: 'Fake Ben Cruz',
    txn_date: '2026-03-01',
    amount_centavos: '75050',
    payment_method: 'e_wallet',
    reference_no: 'GC-1',
    status: 'pending',
    verified_by: null,
    verified_at: null,
  },
]

const TOTALS: MemberTotalsRow[] = [
  {
    member_id: 'm-1',
    member_code: 'M-000001',
    member_name: 'Fake Ana Reyes',
    total_contributions_centavos: '100000',
    total_withdrawals_centavos: '25000',
    total_savings_centavos: '75000',
    verified_count: 2,
    pending_count: 0,
  },
  {
    member_id: 'm-2',
    member_code: 'M-000002',
    member_name: 'Fake Ben Cruz',
    // Beyond 2^53: must render exactly.
    total_contributions_centavos: '9007199254740993',
    total_withdrawals_centavos: '0',
    total_savings_centavos: '9007199254740993',
    verified_count: 1,
    pending_count: 1,
  },
]

function fakeClient(opts: { rpcError?: { message: string }; rows?: ContributionDetailRow[] } = {}) {
  const detailsOrder = vi.fn(async () => ({ data: opts.rows ?? ROWS, error: null }))
  const detailsSelect = vi.fn(() => ({ order: detailsOrder }))
  const membersSelect = vi.fn(() => ({
    order: async () => ({
      data: [
        { id: 'm-1', member_code: 'M-000001', full_name: 'Fake Ana Reyes', status: 'active' },
        { id: 'm-2', member_code: 'M-000002', full_name: 'Fake Ben Cruz', status: 'active' },
        { id: 'm-3', member_code: 'M-000003', full_name: 'Fake Carlo Santos', status: 'inactive' },
      ],
      error: null,
    }),
  }))
  const accountsEq = vi.fn(() => ({
    order: async () => ({
      data: [
        { id: 'a-1', name: 'Cash on Hand' },
        { id: 'a-2', name: 'Bank Demo' },
      ],
      error: null,
    }),
  }))
  const totalsSelect = vi.fn(() => ({
    order: async () => ({ data: TOTALS, error: null }),
  }))
  const from = vi.fn((table: string) => {
    if (table === 'contribution_details') return { select: detailsSelect }
    if (table === 'member_contribution_totals') return { select: totalsSelect }
    if (table === 'members') return { select: membersSelect }
    if (table === 'financial_accounts') return { select: () => ({ eq: accountsEq }) }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async () =>
    opts.rpcError ? { data: null, error: opts.rpcError } : { data: 'new-id', error: null },
  )
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return {
    from,
    rpc,
    detailsOrder,
    detailsSelect,
    totalsSelect,
    membersSelect,
    accountsEq,
    getClient: async () => client,
  }
}

function renderPage(fake = fakeClient()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ContributionsPage getClient={fake.getClient} currentYear={2026} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fake
}

function codes(): string[] {
  const [, body] = screen.getAllByRole('rowgroup')
  return within(body!)
    .queryAllByRole('row')
    .map((row) => within(row).getAllByRole('cell')[0]!.textContent ?? '')
}

function rowOf(code: string): HTMLElement {
  const row = screen.getByText(code).closest('tr')
  if (!row) throw new Error(`no row for ${code}`)
  return row
}

async function openModal() {
  fireEvent.click(await screen.findByRole('button', { name: 'Record contribution' }))
  const modal = await screen.findByRole('dialog', { name: 'Record contribution' })
  await within(modal).findByRole('option', { name: 'M-000002 · Fake Ben Cruz' })
  return modal
}

describe('ContributionsPage', () => {
  it('lists contribution_details (amount as exact text) with M3 columns, newest first', async () => {
    const fake = renderPage()
    expect(await screen.findByText('CT-000001')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('contribution_details')
    expect(fake.detailsSelect).toHaveBeenCalledWith(CONTRIBUTION_DETAIL_COLUMNS)
    expect(CONTRIBUTION_DETAIL_COLUMNS).toContain('amount_centavos::text')
    for (const header of [
      'Transaction ID',
      'Member ID',
      'Member name',
      'Date',
      'Amount',
      'Method',
      'Fund location',
      'Reference no.',
      'Status',
      'Remarks',
    ]) {
      expect(screen.getByRole('columnheader', { name: new RegExp(header) })).toBeInTheDocument()
    }
    expect(codes()).toEqual(['CT-000002', 'CT-000003', 'CT-000001'])
    const row = rowOf('CT-000003')
    expect(within(row).getByText('₱750.50')).toBeInTheDocument()
    expect(within(row).getByText('Pending')).toHaveAttribute('data-tone', 'warning')
    const withdrawal = rowOf('CT-000002')
    expect(within(withdrawal).getByText('-₱250.00')).toBeInTheDocument()
    expect(within(withdrawal).getByText('Savings withdrawal')).toBeInTheDocument()
  })

  it('searches and filters by status', async () => {
    renderPage()
    await screen.findByText('CT-000001')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Contributions' }), {
      target: { value: 'ben' },
    })
    expect(codes()).toEqual(['CT-000003'])
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Contributions' }), {
      target: { value: '' },
    })
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'verified' } })
    expect(codes()).toEqual(['CT-000002', 'CT-000001'])
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'pending' } })
    expect(codes()).toEqual(['CT-000003'])
  })

  it('validates the form and does not call the RPC on invalid input', async () => {
    const fake = renderPage()
    const modal = await openModal()
    expect(fake.membersSelect).toHaveBeenCalledWith('id, member_code, full_name, status')
    expect(fake.accountsEq).toHaveBeenCalledWith('is_active', true)
    fireEvent.change(within(modal).getByLabelText('Amount (PHP)'), {
      target: { value: '12.345' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Record' }))
    expect(await within(modal).findByText('Choose a member.')).toBeInTheDocument()
    expect(within(modal).getByText('Choose a fund location.')).toBeInTheDocument()
    expect(within(modal).getByText(/Enter an amount in pesos/)).toBeInTheDocument()
    expect(within(modal).getByLabelText('Amount (PHP)')).toHaveAttribute('aria-invalid', 'true')

    fireEvent.change(within(modal).getByLabelText('Amount (PHP)'), { target: { value: '0' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Record' }))
    expect(
      await within(modal).findByText('The amount must be greater than zero.'),
    ).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()
  })

  it('records via record_contribution with integer centavos and closes', async () => {
    const fake = renderPage()
    const modal = await openModal()
    fireEvent.change(within(modal).getByLabelText('Type'), { target: { value: 'withdrawal' } })
    fireEvent.change(within(modal).getByLabelText('Member'), { target: { value: 'm-2' } })
    fireEvent.change(within(modal).getByLabelText('Transaction date'), {
      target: { value: '2026-04-15' },
    })
    fireEvent.change(within(modal).getByLabelText('Amount (PHP)'), {
      target: { value: '1,000.10' },
    })
    fireEvent.change(within(modal).getByLabelText('Payment method'), {
      target: { value: 'e_wallet' },
    })
    fireEvent.change(within(modal).getByLabelText('Fund location'), { target: { value: 'a-1' } })
    fireEvent.change(within(modal).getByLabelText('Reference number'), {
      target: { value: ' GC-77 ' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Record' }))

    await waitFor(() => expect(fake.rpc).toHaveBeenCalledTimes(1))
    expect(fake.rpc).toHaveBeenCalledWith('record_contribution', {
      p_member_id: 'm-2',
      p_txn_date: '2026-04-15',
      p_amount_centavos: 100010,
      p_payment_method: 'e_wallet',
      p_account_id: 'a-1',
      p_reference_no: 'GC-77',
      p_kind: 'withdrawal',
    })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Record contribution' })).not.toBeInTheDocument(),
    )
  })

  it('D13: inactive members are offered for withdrawals only', async () => {
    renderPage()
    const modal = await openModal()
    const member = within(modal).getByLabelText('Member')
    expect(
      within(member).queryByRole('option', { name: /Fake Carlo Santos/ }),
    ).not.toBeInTheDocument()
    fireEvent.change(within(modal).getByLabelText('Type'), { target: { value: 'withdrawal' } })
    expect(
      await within(member).findByRole('option', {
        name: 'M-000003 · Fake Carlo Santos (Inactive)',
      }),
    ).toBeInTheDocument()
    fireEvent.change(member, { target: { value: 'm-3' } })
    expect(member).toHaveValue('m-3')
    fireEvent.change(within(modal).getByLabelText('Type'), { target: { value: 'contribution' } })
    await waitFor(() => expect(member).toHaveValue(''))
  })

  it('shows the database error and keeps the modal open', async () => {
    const fake = renderPage(
      fakeClient({ rpcError: { message: 'withdrawal exceeds the member savings balance' } }),
    )
    const modal = await openModal()
    fireEvent.change(within(modal).getByLabelText('Member'), { target: { value: 'm-1' } })
    fireEvent.change(within(modal).getByLabelText('Amount (PHP)'), { target: { value: '5' } })
    fireEvent.change(within(modal).getByLabelText('Fund location'), { target: { value: 'a-1' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Record' }))
    expect(
      await within(modal).findByText('withdrawal exceeds the member savings balance'),
    ).toBeInTheDocument()
    expect(fake.rpc).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: 'Record contribution' })).toBeInTheDocument()
  })
})

describe('ContributionsPage reversal / adjustment (S18)', () => {
  const REV_ROWS: ContributionDetailRow[] = [
    { ...base, reverses_contribution_id: null },
    {
      ...base,
      id: 'c-9',
      contribution_code: 'CT-000009',
      txn_date: '2026-04-01',
      reference_no: 'REV-1',
      remarks: 'Reversal of CT-000001: wrong member',
      reverses_contribution_id: 'c-1',
    },
    ...ROWS.slice(1),
  ]

  it('marks a reversed row with a "Reversed" badge linking to its reversal (and back)', async () => {
    renderPage(fakeClient({ rows: REV_ROWS }))
    await screen.findByText('CT-000009')
    const original = rowOf('CT-000001')
    expect(within(original).getByText('Reversed')).toBeInTheDocument()
    expect(within(original).getByRole('link', { name: 'by CT-000009' })).toHaveAttribute(
      'href',
      '#contribution-c-9',
    )
    expect(document.getElementById('contribution-c-9')).not.toBeNull()
    expect(within(original).queryByRole('button', { name: /Reverse|Adjust/ })).toBeNull()

    const reversal = rowOf('CT-000009')
    expect(within(reversal).getByText('Reversal')).toBeInTheDocument()
    expect(within(reversal).getByRole('link', { name: 'of CT-000001' })).toHaveAttribute(
      'href',
      '#contribution-c-1',
    )
    // A contribution reversal is money out of savings.
    expect(within(reversal).getByText('-₱1,000.00')).toBeInTheDocument()
    expect(within(reversal).queryByRole('button', { name: /Reverse|Adjust/ })).toBeNull()

    // Pending rows cannot be reversed; the verified withdrawal can.
    expect(within(rowOf('CT-000003')).queryByRole('button', { name: /Reverse/ })).toBeNull()
    expect(
      within(rowOf('CT-000002')).getByRole('button', { name: 'Reverse CT-000002' }),
    ).toBeInTheDocument()
  })

  it('Reverse: reason required, then calls reverse_contribution and refreshes', async () => {
    const fake = renderPage(fakeClient({ rows: REV_ROWS }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse CT-000002' }))
    const dialog = await screen.findByRole('dialog', { name: 'Reverse contribution' })
    expect(dialog.textContent).toContain('CT-000002')
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: '   ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse' }))
    expect(await within(dialog).findByText('Enter a reason.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText('Reason'), {
      target: { value: ' duplicate entry ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse' }))
    await waitFor(() => expect(fake.rpc).toHaveBeenCalledTimes(1))
    expect(fake.rpc).toHaveBeenCalledWith('reverse_contribution', {
      p_contribution_id: 'c-2',
      p_reason: 'duplicate entry',
    })
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Reverse contribution' }),
      ).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(fake.detailsOrder).toHaveBeenCalledTimes(2))
  })

  it('Reverse: shows the database refusal (e.g. D12) and stays open', async () => {
    const fake = renderPage(
      fakeClient({ rows: REV_ROWS, rpcError: { message: 'insufficient funds: 25000 centavos' } }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse CT-000002' }))
    const dialog = await screen.findByRole('dialog', { name: 'Reverse contribution' })
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'typo' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse' }))
    expect(
      await within(dialog).findByText('insufficient funds: 25000 centavos'),
    ).toBeInTheDocument()
    expect(fake.rpc).toHaveBeenCalledTimes(1)
  })

  it('Adjust: prefilled, validates, sends integer centavos via adjust_contribution', async () => {
    const fake = renderPage(fakeClient({ rows: REV_ROWS }))
    fireEvent.click(await screen.findByRole('button', { name: 'Adjust CT-000002' }))
    const modal = await screen.findByRole('dialog', { name: 'Adjust contribution' })
    await within(modal).findByRole('option', { name: 'Bank Demo' })
    expect(within(modal).getByLabelText('New amount (PHP)')).toHaveValue('250.00')
    expect(within(modal).getByLabelText('Transaction date')).toHaveValue('2026-03-20')
    await waitFor(() => expect(within(modal).getByLabelText('Fund location')).toHaveValue('a-1'))

    fireEvent.change(within(modal).getByLabelText('New amount (PHP)'), {
      target: { value: '12.345' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Adjust' }))
    expect(await within(modal).findByText(/Enter an amount in pesos/)).toBeInTheDocument()
    expect(within(modal).getByText('Enter a reason.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()

    fireEvent.change(within(modal).getByLabelText('New amount (PHP)'), {
      target: { value: '1,234.50' },
    })
    fireEvent.change(within(modal).getByLabelText('Fund location'), { target: { value: 'a-2' } })
    fireEvent.change(within(modal).getByLabelText('Transaction date'), {
      target: { value: '2026-03-21' },
    })
    fireEvent.change(within(modal).getByLabelText('Reason'), {
      target: { value: 'amount mistyped' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Adjust' }))
    await waitFor(() => expect(fake.rpc).toHaveBeenCalledTimes(1))
    expect(fake.rpc).toHaveBeenCalledWith('adjust_contribution', {
      p_contribution_id: 'c-2',
      p_new_amount_centavos: 123450,
      p_new_account_id: 'a-2',
      p_new_txn_date: '2026-03-21',
      p_reason: 'amount mistyped',
    })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Adjust contribution' })).not.toBeInTheDocument(),
    )
  })
})

describe('ContributionsPage summaries (S17)', () => {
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

  it('does not query member totals until the per-member tab is opened', async () => {
    const fake = renderPage()
    await screen.findByText('CT-000001')
    expect(fake.totalsSelect).not.toHaveBeenCalled()
    expect(screen.getByRole('tab', { name: 'All contributions' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('per-member tab lists member_contribution_totals with exact PHP figures', async () => {
    const fake = renderPage()
    fireEvent.click(await screen.findByRole('tab', { name: 'Per-member summary' }))
    const table = await screen.findByRole('table', { name: 'Per-member summary' })
    expect(await within(table).findByText('Fake Ana Reyes')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('member_contribution_totals')
    expect(fake.totalsSelect).toHaveBeenCalledWith(MEMBER_TOTALS_COLUMNS)
    for (const header of [
      'Member ID',
      'Member name',
      'Total contributions',
      'Withdrawals',
      'Total savings',
    ]) {
      expect(
        within(table).getByRole('columnheader', { name: new RegExp(header) }),
      ).toBeInTheDocument()
    }
    const ana = within(table).getByText('M-000001').closest('tr')!
    expect(within(ana).getByText('₱1,000.00')).toBeInTheDocument()
    expect(within(ana).getByText('₱250.00')).toBeInTheDocument()
    expect(within(ana).getByText('₱750.00')).toBeInTheDocument()
    const ben = within(table).getByText('M-000002').closest('tr')!
    expect(within(ben).getAllByText('₱90,071,992,547,409.93')).toHaveLength(2)
    expect(within(ben).getByText('₱0.00')).toBeInTheDocument()
  })

  it('monthly tab: verified only, withdrawals subtract, empty months zero', async () => {
    renderPage()
    await screen.findByText('CT-000001')
    fireEvent.click(screen.getByRole('tab', { name: 'Monthly summary' }))
    const table = await screen.findByRole('table', { name: 'Monthly summary 2026' })
    const cells = (label: string) =>
      within(within(table).getByRole('rowheader', { name: label }).closest('tr')!)
        .getAllByRole('cell')
        .map((c) => c.textContent)
    expect(cells('Jan')).toEqual(['₱0.00', '₱0.00', '₱0.00'])
    expect(cells('Feb')).toEqual(['₱1,000.00', '₱0.00', '₱1,000.00'])
    // March: the pending ₱750.50 is not counted; the verified withdrawal subtracts.
    expect(cells('Mar')).toEqual(['₱0.00', '₱250.00', '-₱250.00'])
    expect(cells('Dec')).toEqual(['₱0.00', '₱0.00', '₱0.00'])
    expect(cells('Total')).toEqual(['₱1,000.00', '₱250.00', '₱750.00'])
    expect(screen.getByRole('region', { name: 'Monthly contributions 2026' })).toBeInTheDocument()
    expect(screen.getByTestId('chart-container')).toBeInTheDocument()
    const panel = screen.getByRole('tabpanel', { name: 'Monthly summary' })
    expect(panel.textContent).not.toContain('₱750.50')

    const year = screen.getByRole('combobox', { name: 'Summary year' })
    expect(
      within(year)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['2026'])
  })

  it('monthly tab shows the empty state for a year with no verified rows', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const fake = fakeClient()
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ContributionsPage getClient={fake.getClient} currentYear={2027} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('CT-000001')
    fireEvent.click(screen.getByRole('tab', { name: 'Monthly summary' }))
    expect(await screen.findByText('No verified contributions this year.')).toBeInTheDocument()
    const year = screen.getByRole('combobox', { name: 'Summary year' })
    expect(
      within(year)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['2027', '2026'])
    fireEvent.change(year, { target: { value: '2026' } })
    expect(await screen.findByRole('table', { name: 'Monthly summary 2026' })).toBeInTheDocument()
    expect(screen.queryByText('No verified contributions this year.')).not.toBeInTheDocument()
  })
})
