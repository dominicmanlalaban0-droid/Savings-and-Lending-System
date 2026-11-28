import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { ApplyLoanPage } from './ApplyLoanPage'
import { LOANS_LOAD_FAILED, LoansPage } from './LoansPage'
import { MY_LOANS_LOAD_FAILED, MyLoansPage } from './MyLoansPage'
import {
  INTEREST_METHOD_LABEL,
  LOAN_DETAIL_COLUMNS,
  PENDING_LOAN_NOTE,
  type LoanDetailRow,
} from './loans'

const USER_ID = 'user-a'

const base: LoanDetailRow = {
  id: 'l1',
  loan_code: 'LN-000001',
  application_code: 'LA-000001',
  member_id: 'm-a',
  member_code: 'M-000001',
  borrower_name: 'Fake Ana',
  status: 'pending',
  requested_amount_centavos: '2500050',
  requested_term_months: 6,
  purpose: 'Fake capital',
  submitted_by_admin: false,
  submitted_at: '2026-04-10T01:00:00Z',
  principal_centavos: null,
  monthly_rate_percent: null,
  interest_method: 'daily_outstanding',
  term_months: null,
  loan_date: null,
  due_date: null,
  review_remarks: null,
}

const ROWS: LoanDetailRow[] = [
  base,
  {
    ...base,
    id: 'l2',
    loan_code: 'LN-000002',
    application_code: 'LA-000002',
    member_id: 'm-b',
    member_code: 'M-000002',
    borrower_name: 'Fake Ben',
    status: 'rejected',
    requested_amount_centavos: '100000',
    requested_term_months: 1,
    purpose: 'Fake fees',
    submitted_by_admin: true,
    submitted_at: '2026-03-01T01:00:00Z',
    review_remarks: 'Fake reason',
  },
]

function fakeClient(opts: { listError?: boolean; rpcError?: { message: string } } = {}) {
  const order = vi.fn(async () =>
    opts.listError ? { data: null, error: { message: 'boom' } } : { data: ROWS, error: null },
  )
  const select = vi.fn(() => ({ order }))
  const membersOrder = vi.fn(async () => ({
    data: [
      { id: 'm-a', member_code: 'M-000001', full_name: 'Fake Ana' },
      { id: 'm-b', member_code: 'M-000002', full_name: 'Fake Ben' },
    ],
    error: null,
  }))
  const membersEq = vi.fn(() => ({ order: membersOrder }))
  const membersSelect = vi.fn(() => ({ eq: membersEq }))
  const from = vi.fn((table: string) => {
    if (table === 'loan_details') return { select }
    if (table === 'members') return { select: membersSelect }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async (fn: string, args?: unknown) => {
    void args
    if (fn === 'submit_loan_application' || fn === 'admin_create_loan_application') {
      return opts.rpcError
        ? { data: null, error: opts.rpcError }
        : { data: 'new-loan', error: null }
    }
    throw new Error(`unexpected rpc ${fn}`)
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, select, order, membersSelect, membersEq, rpc, getClient: async () => client }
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
            <Route path="/portal/loans" element={<MyLoansPage getClient={fake.getClient} />} />
            <Route
              path="/portal/loans/apply"
              element={<ApplyLoanPage getClient={fake.getClient} />}
            />
            <Route path="/admin/loans" element={<LoansPage getClient={fake.getClient} />} />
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

describe('MyLoansPage', () => {
  it('lists own loans with status badges and the pending note, no member filter', async () => {
    const fake = renderAt('/portal/loans')
    expect(await screen.findByText('LN-000001')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('loan_details')
    expect(fake.select).toHaveBeenCalledWith(LOAN_DETAIL_COLUMNS)

    const pending = rowOf('LN-000001')
    expect(within(pending).getByText('Pending')).toHaveAttribute('data-tone', 'warning')
    expect(within(pending).getByText(PENDING_LOAN_NOTE)).toBeInTheDocument()
    expect(pending.textContent).toContain('25,000.50')
    expect(within(pending).getByText('6 months')).toBeInTheDocument()

    const rejected = rowOf('LN-000002')
    expect(within(rejected).getByText('Rejected')).toHaveAttribute('data-tone', 'danger')
    expect(within(rejected).getByText('Fake reason')).toBeInTheDocument()
    expect(screen.getAllByText(PENDING_LOAN_NOTE)).toHaveLength(1)

    expect(screen.getByRole('link', { name: /apply for a loan/i })).toHaveAttribute(
      'href',
      '/portal/loans/apply',
    )
  })

  it('shows an error when loading fails', async () => {
    renderAt('/portal/loans', fakeClient({ listError: true }))
    expect(await screen.findByText(MY_LOANS_LOAD_FAILED)).toBeInTheDocument()
  })
})

function fillRequest(amount: string, term: string, purpose: string) {
  fireEvent.change(screen.getByLabelText('Loan amount (PHP)'), { target: { value: amount } })
  fireEvent.change(screen.getByLabelText('Term (months)'), { target: { value: term } })
  fireEvent.change(screen.getByLabelText('Purpose'), { target: { value: purpose } })
}

describe('ApplyLoanPage', () => {
  it('submits integer centavos without a member id and returns to the list', async () => {
    const fake = renderAt('/portal/loans/apply')
    fillRequest('25,000.50', '6', '  Fake capital  ')
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }))
    await screen.findByText('LN-000001')
    expect(fake.rpc).toHaveBeenCalledTimes(1)
    expect(fake.rpc).toHaveBeenCalledWith('submit_loan_application', {
      p_amount_centavos: 2500050,
      p_term_months: 6,
      p_purpose: 'Fake capital',
    })
  })

  it('validates before calling the database', async () => {
    const fake = renderAt('/portal/loans/apply')
    fillRequest('1.005', '121', '   ')
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }))
    expect(await screen.findByText(/enter an amount in pesos/i)).toBeInTheDocument()
    expect(screen.getByText(/enter a term of 1 to 120 whole months/i)).toBeInTheDocument()
    expect(screen.getByText(/what the loan is for/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Loan amount (PHP)')).toHaveAttribute('aria-invalid', 'true')
    expect(fake.rpc).not.toHaveBeenCalled()
  })

  it('shows the database error and stays on the form', async () => {
    renderAt(
      '/portal/loans/apply',
      fakeClient({
        rpcError: { message: 'member M-1 is inactive: only active members can apply' },
      }),
    )
    fillRequest('100', '3', 'x')
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/only active members/)
    expect(screen.getByRole('heading', { name: 'Apply for a loan' })).toBeInTheDocument()
  })
})

describe('LoansPage (admin)', () => {
  it('lists all loans with borrower, source, interest method and a status filter', async () => {
    renderAt('/admin/loans')
    expect(await screen.findByText('LN-000001')).toBeInTheDocument()
    const ana = rowOf('LN-000001')
    expect(within(ana).getByText('Fake Ana')).toBeInTheDocument()
    expect(within(ana).getByText('Member')).toBeInTheDocument()
    expect(within(ana).getByText(INTEREST_METHOD_LABEL)).toBeInTheDocument()
    expect(within(rowOf('LN-000002')).getByText('Admin')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'rejected' } })
    expect(screen.queryByText('LN-000001')).not.toBeInTheDocument()
    expect(screen.getByText('LN-000002')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'active' } })
    expect(screen.getByText('No loans in this status.')).toBeInTheDocument()
  })

  it('creates an application for a chosen active member', async () => {
    const fake = renderAt('/admin/loans')
    await screen.findByText('LN-000001')
    fireEvent.click(screen.getByRole('button', { name: 'New application for member' }))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByRole('option', { name: 'M-000002 · Fake Ben' })
    expect(fake.membersEq).toHaveBeenCalledWith('status', 'active')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Create application' }))
    expect(await within(dialog).findByText('Choose the member.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText('Member'), { target: { value: 'm-b' } })
    fillRequest('7,500.25', '12', 'Entered by treasurer')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create application' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(fake.rpc).toHaveBeenCalledWith('admin_create_loan_application', {
      p_member_id: 'm-b',
      p_amount_centavos: 750025,
      p_term_months: 12,
      p_purpose: 'Entered by treasurer',
    })
    // The list is refreshed after creating.
    await waitFor(() => expect(fake.order).toHaveBeenCalledTimes(2))
  })

  it('keeps the modal open with the database error', async () => {
    renderAt('/admin/loans', fakeClient({ rpcError: { message: 'member not found' } }))
    await screen.findByText('LN-000001')
    fireEvent.click(screen.getByRole('button', { name: 'New application for member' }))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByRole('option', { name: 'M-000001 · Fake Ana' })
    fireEvent.change(within(dialog).getByLabelText('Member'), { target: { value: 'm-a' } })
    fillRequest('100', '1', 'x')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create application' }))
    expect(await within(dialog).findByText('member not found')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('shows an error when loading fails', async () => {
    renderAt('/admin/loans', fakeClient({ listError: true }))
    expect(await screen.findByText(LOANS_LOAD_FAILED)).toBeInTheDocument()
  })
})
