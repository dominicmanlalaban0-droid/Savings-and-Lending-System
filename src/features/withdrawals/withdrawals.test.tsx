import type { Session } from '@supabase/supabase-js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { FUTURE_TRANSACTION_MESSAGE, addDays, todayInManila } from '@/lib/dates'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { MyWithdrawalsPage, OpenWithdrawalsSummary, REQUEST_SUBMITTED } from './MyWithdrawalsPage'
import {
  EXCEEDS_WARNING,
  WithdrawalRequestsEntry,
  WithdrawalRequestsPage,
} from './WithdrawalRequestsPage'
import {
  RELEASE_LIMIT_MESSAGE,
  defaultApproveAmount,
  openSummary,
  toPesoInput,
  toQueueItem,
  toRequest,
  validateApproval,
  validateRelease,
  validateRequest,
  type MyRequestRow,
  type QueueRow,
} from './withdrawals'

/* Fake rows (fake ids / amounts). */
const PENDING: MyRequestRow = {
  id: 'wr-1',
  code: 'WR-000001',
  status: 'pending',
  requested_amount_centavos: '500000',
  requested_release_date: null,
  member_reason: 'School fees',
  approved_amount_centavos: null,
  approved_at: null,
  decision_reason: null,
  rejection_reason: null,
  info_request: null,
  member_response: null,
  released_amount_centavos: null,
  released_on: null,
  created_at: '2026-11-20T01:00:00Z',
}
const NEEDS_INFO: MyRequestRow = {
  ...PENDING,
  id: 'wr-2',
  code: 'WR-000002',
  status: 'needs_info',
  info_request: 'What is it for?',
}
const APPROVED: MyRequestRow = {
  ...PENDING,
  id: 'wr-3',
  code: 'WR-000003',
  status: 'approved',
  approved_amount_centavos: '60000',
  approved_at: '2026-11-21T01:00:00Z',
  decision_reason: 'Limited to available savings',
}
const REJECTED: MyRequestRow = {
  ...PENDING,
  id: 'wr-4',
  code: 'WR-000004',
  status: 'rejected',
  rejection_reason: 'Not enough savings',
}
const RELEASED: MyRequestRow = {
  ...APPROVED,
  id: 'wr-5',
  code: 'WR-000005',
  status: 'released',
  released_amount_centavos: '50000',
  released_on: '2026-11-22',
}

function queueRow(r: MyRequestRow, extra: Partial<QueueRow> = {}): QueueRow {
  return {
    ...(r as unknown as QueueRow),
    member_id: 'm-1',
    member_code: 'M-000001',
    member_name: 'Fake Ana',
    member_status: 'active',
    requested_by: 'u-1',
    approved_by: '',
    approval_version: 0,
    self_approved: false,
    released_contribution_id: '',
    released_contribution_code: '',
    released_reference_no: '',
    released_at: '',
    updated_at: '',
    savings_centavos: '100000',
    reserved_by_others_centavos: '0',
    available_centavos: '100000',
    exceeds_available: false,
    ...extra,
  } as QueueRow
}

function authValue(role: 'member' | 'admin' = 'member'): AuthContextValue {
  return {
    session: { user: { id: 'user-1', email: 'fake.member@example.test' } } as Session,
    profile: { id: 'user-1', role, must_change_password: false, member_id: 'm-1' },
    role,
    loading: false,
    signIn: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {}),
    changePassword: vi.fn(async () => ({ error: null })),
  }
}

function renderWith(ui: React.ReactNode, role: 'member' | 'admin' = 'member') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={authValue(role)}>
        <MemoryRouter>{ui}</MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

function fakeClient(opts: { mine?: MyRequestRow[]; queue?: QueueRow[]; savings?: string } = {}) {
  const rpc = vi.fn(async (fn: string) => {
    if (fn === 'withdrawal_request_queue') return { data: opts.queue ?? [], error: null }
    return { data: 'new-id', error: null }
  })
  const from = vi.fn((table: string) => {
    if (table === 'withdrawal_requests') {
      return {
        select: () => ({ order: async () => ({ data: opts.mine ?? [], error: null }) }),
      }
    }
    if (table === 'member_contribution_totals') {
      return {
        select: () => ({
          maybeSingle: async () => ({
            data: {
              member_id: 'm-1',
              member_code: 'M-000001',
              member_name: 'Fake Ana',
              total_contributions_centavos: opts.savings ?? '100000',
              total_withdrawals_centavos: '0',
              total_savings_centavos: opts.savings ?? '100000',
              verified_count: 1,
              pending_count: 0,
            },
            error: null,
          }),
        }),
      }
    }
    if (table === 'financial_accounts') {
      return {
        select: () => ({
          eq: () => ({
            order: async () => ({ data: [{ id: 'acc-1', name: 'Fake Cash' }], error: null }),
          }),
        }),
      }
    }
    throw new Error(`unexpected table ${table}`)
  })
  return { rpc, from, client: { rpc, from } as unknown as TypedSupabaseClient }
}

const today = todayInManila()

/* ---------------------------------------------------------------------------------------------- */

describe('withdrawals · rules', () => {
  it('D32: any amount may be requested; past preferred dates refused', () => {
    const big = validateRequest({ amount: '999,999.99', releaseDate: '', reason: '' }, today)
    expect(big.ok && big.value.amount).toBe(99999999n)
    const past = validateRequest(
      { amount: '10', releaseDate: addDays(today, -1), reason: '' },
      today,
    )
    expect(past.ok).toBe(false)
    expect(validateRequest({ amount: '0', releaseDate: '', reason: '' }, today).ok).toBe(false)
    expect(validateRequest({ amount: '1.234', releaseDate: '', reason: '' }, today).ok).toBe(false)
  })

  it('approval: ≤ available savings; reason required when different from requested', () => {
    const ctx = { requested: 500000n, available: 100000n }
    const over = validateApproval({ amount: '1000.01', reason: 'x' }, ctx)
    expect(!over.ok && over.errors.amount).toMatch(/available savings/)
    const noReason = validateApproval({ amount: '600', reason: ' ' }, ctx)
    expect(!noReason.ok && noReason.errors.reason).toMatch(/reason is required/)
    const ok = validateApproval({ amount: '600', reason: 'partial' }, ctx)
    expect(ok.ok && ok.value).toEqual({ amount: 60000n, reason: 'partial' })
    const same = validateApproval({ amount: '5000', reason: '' }, { ...ctx, available: 500000n })
    expect(same.ok && same.value.reason).toBeNull()
  })

  it('D32: release amount ≤ approved; D26 release date not in the future', () => {
    const base = { date: today, method: 'cash' as const, accountId: 'acc-1', reference: '' }
    const over = validateRelease({ ...base, amount: '600.01' }, { approved: 60000n })
    expect(!over.ok && over.errors.amount).toBe(RELEASE_LIMIT_MESSAGE)
    const future = validateRelease(
      { ...base, amount: '600', date: addDays(today, 1) },
      { approved: 60000n },
    )
    expect(!future.ok && future.errors.date).toBe(FUTURE_TRANSACTION_MESSAGE)
    const ok = validateRelease({ ...base, amount: '600' }, { approved: 60000n })
    expect(ok.ok && ok.value.amount).toBe(60000n)
  })

  it('exact helpers', () => {
    expect(defaultApproveAmount(500000n, 100000n)).toBe(100000n)
    expect(defaultApproveAmount(5000n, 100000n)).toBe(5000n)
    expect(defaultApproveAmount(5000n, -10n)).toBe(0n)
    expect(toPesoInput(123456n)).toBe('1234.56')
    const item = toQueueItem(queueRow(APPROVED, { available_centavos: '9007199254740993' }))
    expect(item.available).toBe(9007199254740993n)
    const s = openSummary([PENDING, NEEDS_INFO, APPROVED, REJECTED, RELEASED].map(toRequest))
    expect(s).toEqual({
      count: 3,
      needsInfo: 1,
      approvedAwaitingRelease: 60000n,
      requestedPending: 1000000n,
    })
  })
})

describe('MyWithdrawalsPage', () => {
  it('shows savings informationally and submits a request larger than savings', async () => {
    const fake = fakeClient({ savings: '100000' })
    renderWith(<MyWithdrawalsPage getClient={async () => fake.client} today={today} />)
    await waitFor(() =>
      expect(screen.getByTestId('current-savings')).toHaveTextContent('₱1,000.00'),
    )
    fireEvent.change(screen.getByLabelText('Amount (PHP)'), { target: { value: '5000' } })
    fireEvent.change(screen.getByLabelText('Reason (optional)'), {
      target: { value: 'School fees' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }))
    expect(await screen.findByText(REQUEST_SUBMITTED)).toBeInTheDocument()
    expect(fake.rpc).toHaveBeenCalledWith('submit_withdrawal_request', {
      p_amount_centavos: 500000,
      p_requested_release_date: null,
      p_reason: 'School fees',
    })
  })

  it('D36: shows Pending Approved Withdrawal and available savings = savings − reserved', async () => {
    const fake = fakeClient({ mine: [APPROVED, PENDING], savings: '100000' })
    renderWith(<MyWithdrawalsPage getClient={async () => fake.client} today={today} />)
    await waitFor(() =>
      expect(screen.getByTestId('available-savings')).toHaveTextContent('₱400.00'),
    )
    expect(screen.getByTestId('pending-approved')).toHaveTextContent('₱600.00')
    expect(screen.getByTestId('current-savings')).toHaveTextContent('Current savings₱1,000.00')
  })

  it('lists own requests with the three amounts, rejection reason, and the info response box', async () => {
    const fake = fakeClient({ mine: [NEEDS_INFO, APPROVED, REJECTED, RELEASED] })
    renderWith(<MyWithdrawalsPage getClient={async () => fake.client} today={today} />)
    const list = await screen.findByRole('list', { name: 'My withdrawal requests' })
    const items = within(list).getAllByTestId('withdrawal-request')
    expect(items.map((i) => i.getAttribute('data-status'))).toEqual([
      'needs_info',
      'approved',
      'rejected',
      'released',
    ])
    const released = within(items[3] as HTMLElement).getByTestId('three-amounts')
    expect(released).toHaveTextContent('Requested₱5,000.00')
    expect(released).toHaveTextContent('Approved₱600.00')
    expect(released).toHaveTextContent('Released₱500.00')
    expect(within(items[2] as HTMLElement).getByTestId('rejection-reason')).toHaveTextContent(
      'Not enough savings',
    )
    expect(items[1]).toHaveTextContent('nothing is deducted until the withdrawal is released')
    expect(items[0]).toHaveTextContent('What is it for?')

    fireEvent.click(within(items[0] as HTMLElement).getByRole('button', { name: 'Send response' }))
    expect(await within(items[0] as HTMLElement).findByText('Response is required')).toBeVisible()
    fireEvent.change(within(items[0] as HTMLElement).getByLabelText('Your response'), {
      target: { value: 'Tuition' },
    })
    fireEvent.click(within(items[0] as HTMLElement).getByRole('button', { name: 'Send response' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('respond_withdrawal_request', {
        p_id: 'wr-2',
        p_response: 'Tuition',
      }),
    )
    // Cancel is offered only on pending / needs-info requests.
    expect(
      within(items[1] as HTMLElement).queryByRole('button', { name: 'Cancel request' }),
    ).toBeNull()
    fireEvent.click(within(items[0] as HTMLElement).getByRole('button', { name: 'Cancel request' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('cancel_withdrawal_request', { p_id: 'wr-2' }),
    )
  })

  it('dashboard summary of open requests', async () => {
    const fake = fakeClient({ mine: [NEEDS_INFO, APPROVED, RELEASED] })
    renderWith(<OpenWithdrawalsSummary getClient={async () => fake.client} />)
    expect(await screen.findByTestId('open-withdrawals-summary')).toHaveTextContent(
      '2 open requests · 1 needs your response · Pending Approved Withdrawal ₱600.00',
    )
    expect(screen.getByRole('link', { name: 'View requests' })).toHaveAttribute(
      'href',
      '/portal/withdrawals',
    )
  })
})

describe('WithdrawalRequestsPage (admin)', () => {
  const queue = [
    queueRow(PENDING, { exceeds_available: true }),
    queueRow(APPROVED, { self_approved: true }),
  ]

  it('contributions-page entry counts open requests and links to the queue', async () => {
    const fake = fakeClient({ queue: [...queue, queueRow(RELEASED)] })
    renderWith(<WithdrawalRequestsEntry getClient={async () => fake.client} />, 'admin')
    expect(
      await screen.findByText('1 awaiting a decision · 1 approved, awaiting release'),
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'Open withdrawal requests' })).toHaveAttribute(
      'href',
      '/admin/withdrawal-requests',
    )
  })

  it('shows all three amounts, available savings, exceeds warning and self-approved flag', async () => {
    const fake = fakeClient({ queue })
    renderWith(<WithdrawalRequestsPage getClient={async () => fake.client} />, 'admin')
    const items = await screen.findAllByTestId('queue-request')
    expect(within(items[0] as HTMLElement).getByTestId('exceeds-warning')).toHaveTextContent(
      EXCEEDS_WARNING,
    )
    expect(within(items[0] as HTMLElement).getByTestId('queue-savings')).toHaveTextContent(
      'Savings now₱1,000.00Pending Approved Withdrawal (member total)₱0.00Available savings₱1,000.00',
    )
    expect(within(items[1] as HTMLElement).getByTestId('queue-savings')).toHaveTextContent(
      'Pending Approved Withdrawal (member total)₱600.00Available savings for this request',
    )
    expect(within(items[1] as HTMLElement).getByText('Self-Approved')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'approved' } })
    expect(screen.getAllByTestId('queue-request')).toHaveLength(1)
  })

  it('approve defaults to min(requested, available) and requires a reason when different', async () => {
    const fake = fakeClient({ queue })
    renderWith(<WithdrawalRequestsPage getClient={async () => fake.client} />, 'admin')
    const items = await screen.findAllByTestId('queue-request')
    fireEvent.click(within(items[0] as HTMLElement).getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Approved amount (PHP)')).toHaveValue('1000.00')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    expect(
      await within(dialog).findByText(
        'A reason is required when the approved amount differs from the requested amount',
      ),
    ).toBeVisible()
    expect(fake.rpc).not.toHaveBeenCalledWith('approve_withdrawal_request', expect.anything())
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), {
      target: { value: 'Within savings' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('approve_withdrawal_request', {
        p_id: 'wr-1',
        p_approved_amount_centavos: 100000,
        p_reason: 'Within savings',
      }),
    )
  })

  it('D37: approving a needs-info request requires a reason even for the requested amount', async () => {
    const fake = fakeClient({ queue: [queueRow(NEEDS_INFO, { available_centavos: '900000' })] })
    renderWith(<WithdrawalRequestsPage getClient={async () => fake.client} />, 'admin')
    const item = await screen.findByTestId('queue-request')
    expect(item).toHaveTextContent('Asked: What is it for?')
    fireEvent.click(within(item).getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText(/^Reason/)).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Approved amount (PHP)')).toHaveValue('5000.00')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    expect(await within(dialog).findByText('A reason is required')).toBeVisible()
    expect(fake.rpc).not.toHaveBeenCalledWith('approve_withdrawal_request', expect.anything())
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), {
      target: { value: 'Enough information on file' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('approve_withdrawal_request', {
        p_id: 'wr-2',
        p_approved_amount_centavos: 500000,
        p_reason: 'Enough information on file',
      }),
    )
  })

  it('release: amount above the approved amount is blocked in the form', async () => {
    const fake = fakeClient({ queue })
    renderWith(<WithdrawalRequestsPage getClient={async () => fake.client} />, 'admin')
    const items = await screen.findAllByTestId('queue-request')
    fireEvent.click(within(items[1] as HTMLElement).getByRole('button', { name: 'Release' }))
    const dialog = await screen.findByRole('dialog')
    const amount = within(dialog).getByLabelText('Released amount (PHP)')
    expect(amount).toHaveValue('600.00')
    expect(within(dialog).getByLabelText('Release date')).toHaveAttribute('max', today)
    await within(dialog).findByRole('option', { name: 'Fake Cash' })
    fireEvent.change(within(dialog).getByLabelText('Fund location'), {
      target: { value: 'acc-1' },
    })
    fireEvent.change(amount, { target: { value: '600.01' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release' }))
    expect(await within(dialog).findByText(RELEASE_LIMIT_MESSAGE)).toBeVisible()
    expect(fake.rpc).not.toHaveBeenCalledWith('release_withdrawal_request', expect.anything())
    fireEvent.change(amount, { target: { value: '550' } })
    fireEvent.change(within(dialog).getByLabelText('Reference number (optional)'), {
      target: { value: 'REL-9' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('release_withdrawal_request', {
        p_id: 'wr-3',
        p_released_amount_centavos: 55000,
        p_release_date: today,
        p_payment_method: 'cash',
        p_account_id: 'acc-1',
        p_reference_no: 'REL-9',
      }),
    )
  })

  it('reject requires a reason; request info sends the message', async () => {
    const fake = fakeClient({ queue })
    renderWith(<WithdrawalRequestsPage getClient={async () => fake.client} />, 'admin')
    const items = await screen.findAllByTestId('queue-request')
    fireEvent.click(within(items[0] as HTMLElement).getByRole('button', { name: 'Reject' }))
    let dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(await within(dialog).findByText('Reason is required')).toBeVisible()
    fireEvent.change(within(dialog).getByLabelText('Rejection reason'), {
      target: { value: 'No savings' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('reject_withdrawal_request', {
        p_id: 'wr-1',
        p_reason: 'No savings',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(within(items[0] as HTMLElement).getByRole('button', { name: 'Request info' }))
    dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Message to the member'), {
      target: { value: 'Purpose?' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Request' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('request_withdrawal_info', {
        p_id: 'wr-1',
        p_message: 'Purpose?',
      }),
    )
  })
})
