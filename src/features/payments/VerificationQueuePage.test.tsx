import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { QUEUE_LOAD_FAILED, VerificationQueuePage } from './VerificationQueuePage'
import { QUEUE_COLUMNS, REJECT_REMARKS_REQUIRED, type QueueRow } from './verification'

const base = {
  member_note: null,
  reviewed_at: null,
  review_remarks: null,
  contribution_id: null,
  member: { member_code: 'M-000001', full_name: 'Fake Member One' },
  hint: null,
} as const

const ROWS: QueueRow[] = [
  {
    ...base,
    id: 's1',
    submission_code: 'PS-000001',
    member_id: 'm1',
    amount_centavos: '150050',
    paid_on: '2026-04-10',
    payment_method: 'bank_transfer',
    reference_no: 'BT-1',
    account_hint: 'acc-2',
    receipt_path: 'u1/a0000000-0000-4000-8000-000000000001.png',
    status: 'pending',
    submitted_at: '2026-04-10T01:00:00Z',
    hint: { name: 'Bank Demo' },
  },
  {
    ...base,
    id: 's2',
    submission_code: 'PS-000002',
    member_id: 'm2',
    amount_centavos: '5000',
    paid_on: '2026-04-11',
    payment_method: 'cash',
    reference_no: null,
    account_hint: null,
    receipt_path: null,
    status: 'pending',
    submitted_at: '2026-04-11T01:00:00Z',
    member: { member_code: 'M-000002', full_name: 'Fake Member Two' },
  },
  {
    ...base,
    id: 's3',
    submission_code: 'PS-000003',
    member_id: 'm1',
    amount_centavos: '7000',
    paid_on: '2026-03-01',
    payment_method: 'e_wallet',
    reference_no: 'GC-9',
    account_hint: null,
    receipt_path: null,
    status: 'rejected',
    reviewed_at: '2026-03-02T00:00:00Z',
    review_remarks: 'No matching deposit',
    submitted_at: '2026-03-01T01:00:00Z',
  },
]

function fakeClient(opts: { listError?: boolean; verifyError?: string } = {}) {
  const order = vi.fn(async () =>
    opts.listError ? { data: null, error: { message: 'boom' } } : { data: ROWS, error: null },
  )
  const select = vi.fn(() => ({ order }))
  const from = vi.fn((table: string) => {
    if (table === 'contribution_payment_submissions') return { select }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async (fn: string, args?: unknown) => {
    void args
    if (fn === 'payment_fund_locations') {
      return {
        data: [
          { id: 'acc-1', name: 'Cash on Hand' },
          { id: 'acc-2', name: 'Bank Demo' },
        ],
        error: null,
      }
    }
    if (fn === 'verify_payment_submission') {
      return opts.verifyError
        ? { data: null, error: { message: opts.verifyError } }
        : { data: 'contribution-id', error: null }
    }
    if (fn === 'reject_payment_submission') return { data: null, error: null }
    throw new Error(`unexpected rpc ${fn}`)
  })
  const createSignedUrl = vi.fn(async () => ({
    data: { signedUrl: 'https://local.test/signed/receipt.png?token=t' },
    error: null,
  }))
  const storageFrom = vi.fn(() => ({ createSignedUrl }))
  const client = { from, rpc, storage: { from: storageFrom } } as unknown as TypedSupabaseClient
  return { from, select, order, rpc, storageFrom, createSignedUrl, getClient: async () => client }
}

function renderPage(fake = fakeClient()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <VerificationQueuePage getClient={fake.getClient} />
    </QueryClientProvider>,
  )
  return fake
}

const rowOf = (code: string) => {
  const row = screen.getByText(code).closest('tr')
  if (!row) throw new Error(`no row for ${code}`)
  return row
}

const reviewCalls = (fake: ReturnType<typeof fakeClient>) =>
  fake.rpc.mock.calls.filter((c) => c[0] !== 'payment_fund_locations')

describe('VerificationQueuePage', () => {
  it('lists pending confirmations with member, formatted amount, method and reference', async () => {
    const fake = renderPage()
    expect(await screen.findByText('PS-000001')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('contribution_payment_submissions')
    expect(fake.select).toHaveBeenCalledWith(QUEUE_COLUMNS)

    const r1 = rowOf('PS-000001')
    expect(within(r1).getByText('Fake Member One')).toBeInTheDocument()
    expect(within(r1).getByText('M-000001')).toBeInTheDocument()
    expect(r1.textContent).toContain('₱1,500.50')
    expect(within(r1).getByText('Bank transfer')).toBeInTheDocument()
    expect(within(r1).getByText('BT-1')).toBeInTheDocument()
    expect(within(r1).getByText('Pending')).toBeInTheDocument()
    expect(within(r1).getByRole('button', { name: 'Verify PS-000001' })).toBeInTheDocument()

    expect(rowOf('PS-000002').textContent).toContain('₱50.00')
    // Default filter = pending: the rejected one is history.
    expect(screen.queryByText('PS-000003')).not.toBeInTheDocument()
  })

  it('status filter shows history without actions', async () => {
    renderPage()
    await screen.findByText('PS-000001')
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'rejected' } })
    const r3 = rowOf('PS-000003')
    expect(within(r3).getByText('Rejected')).toBeInTheDocument()
    expect(within(r3).getByText('No matching deposit')).toBeInTheDocument()
    expect(within(r3).queryByRole('button', { name: /verify|reject/i })).not.toBeInTheDocument()
    expect(screen.queryByText('PS-000001')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'all' } })
    expect(screen.getByText('PS-000001')).toBeInTheDocument()
    expect(screen.getByText('PS-000003')).toBeInTheDocument()
  })

  it('opens the receipt through a short-lived signed URL from the private bucket', async () => {
    const fake = renderPage()
    await screen.findByText('PS-000001')
    expect(within(rowOf('PS-000002')).queryByRole('button', { name: /receipt/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'View receipt for PS-000001' }))
    const link = await screen.findByRole('link', { name: 'Open receipt' })
    expect(link).toHaveAttribute('href', 'https://local.test/signed/receipt.png?token=t')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(fake.storageFrom).toHaveBeenCalledWith('payment-receipts')
    expect(fake.createSignedUrl).toHaveBeenCalledWith(
      'u1/a0000000-0000-4000-8000-000000000001.png',
      300,
    )
  })

  it('verify: defaults to the hinted fund location and paid-on date, confirms, sends no amount', async () => {
    const fake = renderPage()
    await screen.findByText('PS-000001')
    fireEvent.click(screen.getByRole('button', { name: 'Verify PS-000001' }))
    const dialog = await screen.findByRole('dialog', { name: 'Verify payment confirmation' })
    await within(dialog).findByRole('option', { name: 'Bank Demo' })
    await waitFor(() => expect(within(dialog).getByLabelText('Fund location')).toHaveValue('acc-2'))
    expect(within(dialog).getByLabelText('Transaction date')).toHaveValue('2026-04-10')
    expect(within(dialog).getByText('₱1,500.50')).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('Remarks (optional)'), {
      target: { value: ' Matched statement ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))

    const confirm = await screen.findByRole('dialog', { name: 'Verify PS-000001?' })
    expect(confirm.textContent).toContain('₱1,500.50')
    expect(confirm.textContent).toContain('Bank Demo')
    expect(reviewCalls(fake)).toHaveLength(0) // nothing sent before confirming
    fireEvent.click(within(confirm).getByRole('button', { name: 'Verify' }))

    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('verify_payment_submission', {
        p_submission_id: 's1',
        p_account_id: 'acc-2',
        p_txn_date: '2026-04-10',
        p_remarks: 'Matched statement',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The queue is refetched after the decision.
    await waitFor(() => expect(fake.order).toHaveBeenCalledTimes(2))
  })

  it('verify: requires a fund location when the member gave no hint', async () => {
    const fake = renderPage()
    await screen.findByText('PS-000002')
    fireEvent.click(screen.getByRole('button', { name: 'Verify PS-000002' }))
    const dialog = await screen.findByRole('dialog', { name: 'Verify payment confirmation' })
    await within(dialog).findByRole('option', { name: 'Cash on Hand' })
    expect(within(dialog).getByLabelText('Fund location')).toHaveValue('')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
    expect(
      await within(dialog).findByText('Choose the fund location that received the payment.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Verify PS-000002?' })).toBeNull()
    expect(reviewCalls(fake)).toHaveLength(0)
  })

  it('verify: shows the server error (e.g. already decided / inactive member)', async () => {
    renderPage(fakeClient({ verifyError: 'payment confirmation PS-000001 is already verified' }))
    await screen.findByText('PS-000001')
    fireEvent.click(screen.getByRole('button', { name: 'Verify PS-000001' }))
    const dialog = await screen.findByRole('dialog', { name: 'Verify payment confirmation' })
    await waitFor(() => expect(within(dialog).getByLabelText('Fund location')).toHaveValue('acc-2'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
    const confirm = await screen.findByRole('dialog', { name: 'Verify PS-000001?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Verify' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent('already verified')
  })

  it('reject: remarks are required, then sent trimmed', async () => {
    const fake = renderPage()
    await screen.findByText('PS-000002')
    fireEvent.click(screen.getByRole('button', { name: 'Reject PS-000002' }))
    const dialog = await screen.findByRole('dialog', { name: 'Reject payment confirmation' })
    fireEvent.change(within(dialog).getByLabelText('Remarks (required)'), {
      target: { value: '   ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(await within(dialog).findByText(REJECT_REMARKS_REQUIRED)).toBeInTheDocument()
    expect(reviewCalls(fake)).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText('Remarks (required)'), {
      target: { value: '  No cash received  ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('reject_payment_submission', {
        p_submission_id: 's2',
        p_remarks: 'No cash received',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(fake.rpc).not.toHaveBeenCalledWith('verify_payment_submission', expect.anything())
  })

  it('shows an error when the queue cannot be loaded', async () => {
    renderPage(fakeClient({ listError: true }))
    expect(await screen.findByText(QUEUE_LOAD_FAILED)).toBeInTheDocument()
  })
})
