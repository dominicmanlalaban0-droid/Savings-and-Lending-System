import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { NewPaymentPage } from './NewPaymentPage'
import { PaymentsPage, SUBMISSIONS_LOAD_FAILED } from './PaymentsPage'
import {
  MAX_RECEIPT_BYTES,
  PENDING_NOT_COUNTED,
  RECEIPT_BAD_TYPE,
  RECEIPT_TOO_LARGE,
  SUBMISSION_COLUMNS,
  type SubmissionRow,
} from './payments'

const USER_ID = 'user-a'
const TODAY = '2026-04-15'

const ROWS: SubmissionRow[] = [
  {
    id: 's1',
    submission_code: 'PS-000001',
    amount_centavos: '150050',
    paid_on: '2026-04-10',
    payment_method: 'bank_transfer',
    reference_no: 'BT-1',
    member_note: null,
    receipt_path: `${USER_ID}/r.png`,
    status: 'pending',
    review_remarks: null,
    submitted_at: '2026-04-10T01:00:00Z',
  },
  {
    id: 's2',
    submission_code: 'PS-000002',
    amount_centavos: '100000',
    paid_on: '2026-03-01',
    payment_method: 'cash',
    reference_no: null,
    member_note: null,
    receipt_path: null,
    status: 'verified',
    review_remarks: null,
    submitted_at: '2026-03-01T01:00:00Z',
  },
  {
    id: 's3',
    submission_code: 'PS-000003',
    amount_centavos: '5000',
    paid_on: '2026-02-01',
    payment_method: 'e_wallet',
    reference_no: 'GC-9',
    member_note: null,
    receipt_path: null,
    status: 'rejected',
    review_remarks: 'No matching deposit',
    submitted_at: '2026-02-01T01:00:00Z',
  },
]

function fakeClient(
  opts: { listError?: boolean; rpcError?: { message: string }; uploadError?: boolean } = {},
) {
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
      return { data: [{ id: 'acc-1', name: 'GCash Demo' }], error: null }
    }
    if (fn === 'submit_contribution_payment') {
      return opts.rpcError ? { data: null, error: opts.rpcError } : { data: 'new-id', error: null }
    }
    throw new Error(`unexpected rpc ${fn}`)
  })
  const upload = vi.fn(async () =>
    opts.uploadError
      ? { data: null, error: { message: 'upload refused' } }
      : { data: { path: 'x' }, error: null },
  )
  const storageFrom = vi.fn(() => ({ upload }))
  const client = { from, rpc, storage: { from: storageFrom } } as unknown as TypedSupabaseClient
  return { from, select, order, rpc, upload, storageFrom, getClient: async () => client }
}

function auth(): AuthContextValue {
  return {
    session: { user: { id: USER_ID, email: 'a@example.test' } } as Session,
    profile: { id: USER_ID, role: 'member', must_change_password: false, member_id: 'm-a' },
    role: 'member',
    loading: false,
    signIn: vi.fn(),
    signOut: vi.fn(),
    changePassword: vi.fn(),
  }
}

function renderAt(path: string, fake = fakeClient()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <AuthContext.Provider value={auth()}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/portal/payments" element={<PaymentsPage getClient={fake.getClient} />} />
            <Route
              path="/portal/payments/new"
              element={<NewPaymentPage getClient={fake.getClient} today={TODAY} />}
            />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
  return fake
}

const rowOf = (code: string) => {
  const row = screen.getByText(code).closest('tr')
  if (!row) throw new Error(`no row for ${code}`)
  return row
}

describe('PaymentsPage', () => {
  it('lists own submissions with status badges and the pending label', async () => {
    const fake = renderAt('/portal/payments')
    expect(await screen.findByText('PS-000001')).toBeInTheDocument()
    // No member filter is sent: RLS isolates rows.
    expect(fake.from).toHaveBeenCalledWith('contribution_payment_submissions')
    expect(fake.select).toHaveBeenCalledWith(SUBMISSION_COLUMNS)
    expect(SUBMISSION_COLUMNS).toContain('amount_centavos::text')

    const pending = rowOf('PS-000001')
    expect(within(pending).getByText('Pending')).toBeInTheDocument()
    expect(within(pending).getByText(PENDING_NOT_COUNTED)).toBeInTheDocument()
    expect(within(pending).getByText('Attached')).toBeInTheDocument()
    expect(pending.textContent).toContain('1,500.50')

    const verified = rowOf('PS-000002')
    expect(within(verified).getByText('Verified')).toBeInTheDocument()
    expect(within(verified).queryByText(PENDING_NOT_COUNTED)).not.toBeInTheDocument()

    const rejected = rowOf('PS-000003')
    expect(within(rejected).getByText('Rejected')).toBeInTheDocument()
    expect(within(rejected).getByText('No matching deposit')).toBeInTheDocument()
    expect(screen.getAllByText(PENDING_NOT_COUNTED)).toHaveLength(1)

    expect(screen.getByRole('link', { name: /submit payment confirmation/i })).toHaveAttribute(
      'href',
      '/portal/payments/new',
    )
  })

  it('shows an error when loading fails', async () => {
    renderAt('/portal/payments', fakeClient({ listError: true }))
    expect(await screen.findByText(SUBMISSIONS_LOAD_FAILED)).toBeInTheDocument()
  })
})

async function fillForm() {
  fireEvent.change(screen.getByLabelText('Amount paid (PHP)'), { target: { value: '1,500.50' } })
  fireEvent.change(screen.getByLabelText('Date paid'), { target: { value: '2026-04-10' } })
  fireEvent.change(screen.getByLabelText('Payment method'), { target: { value: 'e_wallet' } })
  fireEvent.change(screen.getByLabelText('Reference number'), { target: { value: ' GC-77 ' } })
  await screen.findByRole('option', { name: 'GCash Demo' })
  fireEvent.change(screen.getByLabelText('Paid to (optional)'), { target: { value: 'acc-1' } })
}

const pickFile = (file: File) =>
  fireEvent.change(screen.getByLabelText('Receipt (optional)'), { target: { files: [file] } })

describe('NewPaymentPage', () => {
  it('submits integer centavos without a member id and returns to the list', async () => {
    const fake = renderAt('/portal/payments/new')
    await fillForm()
    fireEvent.click(screen.getByRole('button', { name: 'Submit confirmation' }))
    await screen.findByText('PS-000001')
    expect(fake.upload).not.toHaveBeenCalled()
    expect(fake.rpc).toHaveBeenCalledWith('submit_contribution_payment', {
      p_amount_centavos: 150050,
      p_paid_on: '2026-04-10',
      p_payment_method: 'e_wallet',
      p_reference_no: 'GC-77',
      p_account_hint: 'acc-1',
    })
  })

  it('uploads the receipt to payment-receipts/<uid>/<uuid>.<ext> before calling the RPC', async () => {
    const fake = renderAt('/portal/payments/new')
    await fillForm()
    const file = new File(['%PDF'], 'receipt.pdf', { type: 'application/pdf' })
    pickFile(file)
    fireEvent.click(screen.getByRole('button', { name: 'Submit confirmation' }))
    await screen.findByText('PS-000001')
    expect(fake.storageFrom).toHaveBeenCalledWith('payment-receipts')
    const [path, body, options] = fake.upload.mock.calls[0] as unknown as [string, File, object]
    expect(path).toMatch(new RegExp(`^${USER_ID}/[0-9a-f-]{36}\\.pdf$`))
    expect(body).toBe(file)
    expect(options).toEqual({ contentType: 'application/pdf', upsert: false })
    const submitCall = fake.rpc.mock.calls.find((c) => c[0] === 'submit_contribution_payment')
    expect(submitCall?.[1]).toMatchObject({ p_receipt_path: path, p_amount_centavos: 150050 })
    expect(fake.upload.mock.invocationCallOrder[0]!).toBeLessThan(
      fake.rpc.mock.invocationCallOrder[fake.rpc.mock.calls.indexOf(submitCall!)]!,
    )
  })

  it('rejects a receipt over 5 MB without uploading or submitting', async () => {
    const fake = renderAt('/portal/payments/new')
    await fillForm()
    const big = new File(['x'], 'big.png', { type: 'image/png' })
    Object.defineProperty(big, 'size', { value: MAX_RECEIPT_BYTES + 1 })
    pickFile(big)
    expect(await screen.findByText(RECEIPT_TOO_LARGE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Submit confirmation' })).toBeDisabled()
    expect(fake.upload).not.toHaveBeenCalled()
    expect(fake.rpc).not.toHaveBeenCalledWith('submit_contribution_payment', expect.anything())
  })

  it('rejects a receipt of a disallowed type', async () => {
    renderAt('/portal/payments/new')
    pickFile(new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }))
    expect(await screen.findByText(RECEIPT_BAD_TYPE)).toBeInTheDocument()
  })

  it('validates amount and date before calling anything', async () => {
    const fake = renderAt('/portal/payments/new')
    fireEvent.change(screen.getByLabelText('Amount paid (PHP)'), { target: { value: '12.345' } })
    fireEvent.change(screen.getByLabelText('Date paid'), { target: { value: '2026-04-16' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit confirmation' }))
    expect(await screen.findByText('Enter an amount in pesos, e.g. 1,500.00.')).toBeInTheDocument()
    expect(screen.getByText('The payment date cannot be in the future.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalledWith('submit_contribution_payment', expect.anything())
  })

  it('shows the server error and stays on the form', async () => {
    renderAt(
      '/portal/payments/new',
      fakeClient({ rpcError: { message: 'member M-1 is suspended' } }),
    )
    await fillForm()
    fireEvent.click(screen.getByRole('button', { name: 'Submit confirmation' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('member M-1 is suspended')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Submit confirmation' })).toBeEnabled(),
    )
  })

  it('does not call the RPC when the receipt upload fails', async () => {
    const fake = renderAt('/portal/payments/new', fakeClient({ uploadError: true }))
    await fillForm()
    pickFile(new File(['x'], 'r.jpg', { type: 'image/jpeg' }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit confirmation' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('upload refused')
    expect(fake.rpc).not.toHaveBeenCalledWith('submit_contribution_payment', expect.anything())
  })
})
