import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { ApplyLoanPage } from './ApplyLoanPage'
import { LOAN_LOAD_FAILED, LoanReviewPage } from './LoanReviewPage'
import { LOANS_LOAD_FAILED, LoansPage } from './LoansPage'
import { MY_LOANS_LOAD_FAILED, MyLoansPage } from './MyLoansPage'
import { LOAN_DETAIL_COLUMNS, PENDING_LOAN_NOTE, type LoanDetailRow } from './loans'
import {
  SECOND_ADMIN_REQUIRED,
  SELF_APPROVED_LABEL,
  SELF_LOAN_WARNING,
  SELF_REVIEWED_LABEL,
} from './review'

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
  day_count_convention: null,
  self_approved: false,
  self_released: false,
  next_reminder_date: null,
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
  {
    ...base,
    id: 'l3',
    loan_code: 'LN-000003',
    application_code: 'LA-000003',
    member_id: 'm-t',
    member_code: 'M-000003',
    borrower_name: 'Fake Treasurer Person',
    status: 'approved',
    principal_centavos: '900000',
    monthly_rate_percent: '5.0000',
    term_months: 4,
    day_count_convention: 'actual_days_in_month',
    self_approved: true,
  },
]

const EMPTY = { data: [], error: null }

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
    if (table === 'loan_balances') return { select: () => ({ order: async () => EMPTY }) }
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
  it('lists all loans with borrower, principal (requested until approved), rate and a status filter', async () => {
    renderAt('/admin/loans')
    expect(await screen.findByText('LN-000001')).toBeInTheDocument()
    const ana = rowOf('LN-000001')
    expect(within(ana).getByText('Fake Ana')).toBeInTheDocument()
    expect(within(ana).getByText('requested')).toBeInTheDocument()
    expect(ana.textContent).toContain('25,000.50')
    expect(rowOf('LN-000003').textContent).toContain('5%')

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

describe('LoansPage (admin) · S21', () => {
  it('offers Review on pending loans and badges self-approved loans', async () => {
    renderAt('/admin/loans')
    await screen.findByText('LN-000001')
    expect(
      within(rowOf('LN-000001')).getByRole('link', { name: 'Review LN-000001' }),
    ).toHaveAttribute('href', '/admin/loans/l1')
    expect(within(rowOf('LN-000002')).queryByRole('link', { name: /review/i })).toBeNull()
    expect(within(rowOf('LN-000003')).getByText(SELF_APPROVED_LABEL)).toBeInTheDocument()
    expect(within(rowOf('LN-000001')).queryByText(SELF_APPROVED_LABEL)).toBeNull()
    expect(screen.getAllByText(SELF_APPROVED_LABEL)).toHaveLength(1)
  })
})

/* ---------------------------------------------------------------------------------------------- */
/* LoanReviewPage                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

const SETTINGS = {
  member_interest_rate_monthly: '5.0000',
  day_count_convention: 'actual_days_in_month',
  require_second_admin_for_admin_loans: false,
}

function reviewClient(
  opts: {
    loan?: LoanDetailRow | null
    isSelf?: boolean
    requireSecond?: boolean
    loadError?: boolean
    rpcError?: { message: string }
  } = {},
) {
  const maybeSingle = vi.fn(async () =>
    opts.loadError
      ? { data: null, error: { message: 'boom' } }
      : { data: opts.loan === undefined ? base : opts.loan, error: null },
  )
  const eq = vi.fn(() => ({ maybeSingle }))
  const order = vi.fn(async () => ({ data: ROWS, error: null }))
  const select = vi.fn(() => ({ eq, order }))
  const settingsSingle = vi.fn(async () => ({
    data: { ...SETTINGS, require_second_admin_for_admin_loans: opts.requireSecond ?? false },
    error: null,
  }))
  const from = vi.fn((table: string) => {
    if (table === 'loan_details') return { select }
    if (table === 'system_settings') return { select: () => ({ single: settingsSingle }) }
    // S26 detail page: activity history (audit log + overdue evaluations).
    if (table === 'audit_logs') {
      return { select: () => ({ eq: () => ({ eq: () => ({ order: async () => EMPTY }) }) }) }
    }
    if (table === 'loan_overdue_evaluations') {
      return { select: () => ({ eq: () => ({ order: async () => EMPTY }) }) }
    }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async (fn: string, args?: unknown) => {
    void args
    if (fn === 'is_self_loan') return { data: opts.isSelf ?? false, error: null }
    if (fn === 'approve_loan' || fn === 'reject_loan') {
      return opts.rpcError ? { data: null, error: opts.rpcError } : { data: 'l1', error: null }
    }
    throw new Error(`unexpected rpc ${fn}`)
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, select, eq, rpc, getClient: async () => client }
}

function renderReview(fake = reviewClient()) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <AuthContext.Provider value={auth()}>
        <MemoryRouter initialEntries={['/admin/loans/l1/review']}>
          <Routes>
            <Route
              path="/admin/loans/:id/review"
              element={<LoanReviewPage getClient={fake.getClient} today="2026-04-10" />}
            />
            <Route path="/admin/loans" element={<p>Loans list</p>} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
  return fake
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement

describe('LoanReviewPage', () => {
  it('shows the application, defaults (requested amount/term, settings rate) and a preview', async () => {
    const fake = renderReview()
    expect(await screen.findByTestId('loan-overview')).toBeInTheDocument()
    expect(fake.eq).toHaveBeenCalledWith('id', 'l1')
    expect(fake.rpc).toHaveBeenCalledWith('is_self_loan', { p_loan_id: 'l1' })
    expect(screen.getByText('Fake capital')).toBeInTheDocument()
    expect(input('Approved principal (PHP)').value).toBe('25000.50')
    expect(input('Monthly interest rate (%)').value).toBe('5.0000')
    expect(input('Reminder term (months)').value).toBe('6')
    expect(screen.getByText(/Estimate only/)).toBeInTheDocument()
    // 2,500,050 c × 5% × (21/30 + 9/31) → ₱1,237.93 (S19 engine, exact).
    expect(screen.getByTestId('preview-start')).toHaveTextContent('2026-04-10')
    expect(screen.getByTestId('preview-30').textContent).toContain('1,237.93')
    expect(screen.getByTestId('preview-payoff').textContent).toContain('26,238.43')
    expect(screen.queryByText(SELF_APPROVED_LABEL)).toBeNull()

    fireEvent.change(input('Approved principal (PHP)'), { target: { value: '20,000' } })
    fireEvent.change(input('Monthly interest rate (%)'), { target: { value: '3.5' } })
    // 2,000,000 c × 3.5% × (21/30 + 9/31) → ₱693.23.
    expect(screen.getByTestId('preview-30').textContent).toContain('693.23')
    fireEvent.change(input('Monthly interest rate (%)'), { target: { value: '5.12345' } })
    expect(screen.queryByTestId('preview-30')).toBeNull()
  })

  it('approves through a ConfirmDialog with integer centavos and the exact rate string', async () => {
    const fake = renderReview()
    await screen.findByTestId('loan-overview')
    fireEvent.change(input('Approved principal (PHP)'), { target: { value: '20,000.00' } })
    fireEvent.change(input('Monthly interest rate (%)'), { target: { value: '3.5' } })
    fireEvent.change(input('Reminder term (months)'), { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Approve loan LN-000001?')).toBeInTheDocument()
    expect(within(dialog).queryByText(SELF_LOAN_WARNING)).toBeNull()
    expect(fake.rpc).not.toHaveBeenCalledWith('approve_loan', expect.anything())
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve loan' }))
    expect(await screen.findByText('Loans list')).toBeInTheDocument()
    expect(fake.rpc).toHaveBeenCalledWith('approve_loan', {
      p_loan_id: 'l1',
      p_principal_centavos: 2000000,
      p_monthly_rate_percent: '3.5',
      p_term_months: 9,
    })
  })

  it('validates before opening the dialog', async () => {
    const fake = renderReview()
    await screen.findByTestId('loan-overview')
    fireEvent.change(input('Approved principal (PHP)'), { target: { value: '0' } })
    fireEvent.change(input('Monthly interest rate (%)'), { target: { value: '100' } })
    fireEvent.change(input('Reminder term (months)'), { target: { value: '121' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(await screen.findByText('The principal must be greater than zero.')).toBeInTheDocument()
    expect(screen.getByText(/Enter a rate from 0 to below 100/)).toBeInTheDocument()
    expect(screen.getByText(/Enter a term of 1 to 120/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fake.rpc).toHaveBeenCalledTimes(1) // only is_self_loan
  })

  it('keeps the dialog open with the database error', async () => {
    renderReview(reviewClient({ rpcError: { message: 'loan LN-000001 is approved' } }))
    await screen.findByTestId('loan-overview')
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve loan' }))
    expect(await within(dialog).findByText('loan LN-000001 is approved')).toBeInTheDocument()
  })

  it('rejects with required remarks', async () => {
    const fake = renderReview()
    await screen.findByTestId('loan-overview')
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject loan' }))
    expect(await within(dialog).findByText('Give the reason for rejecting.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalledWith('reject_loan', expect.anything())
    fireEvent.change(within(dialog).getByLabelText('Reason for rejecting'), {
      target: { value: '  Too risky  ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject loan' }))
    expect(await screen.findByText('Loans list')).toBeInTheDocument()
    expect(fake.rpc).toHaveBeenCalledWith('reject_loan', {
      p_loan_id: 'l1',
      p_remarks: 'Too risky',
    })
  })

  it('warns prominently on a self loan, in the page and in the dialogs (D18)', async () => {
    renderReview(reviewClient({ isSelf: true }))
    await screen.findByTestId('loan-overview')
    expect(screen.getByRole('alert')).toHaveTextContent(SELF_APPROVED_LABEL)
    expect(screen.getByRole('alert')).toHaveTextContent(SELF_LOAN_WARNING)
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(SELF_APPROVED_LABEL)).toBeInTheDocument()
    expect(within(dialog).getByText(SELF_LOAN_WARNING)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(
      within(await screen.findByRole('dialog')).getByText(SELF_LOAN_WARNING),
    ).toBeInTheDocument()
  })

  it('blocks review of a self loan when a second admin is required (D18 setting)', async () => {
    renderReview(reviewClient({ isSelf: true, requireSecond: true }))
    await screen.findByTestId('loan-overview')
    expect(screen.getByRole('alert')).toHaveTextContent(SECOND_ADMIN_REQUIRED)
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled()
  })

  it('does not block other admins when the setting is on', async () => {
    renderReview(reviewClient({ isSelf: false, requireSecond: true }))
    await screen.findByTestId('loan-overview')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
  })

  it('shows a reviewed loan read-only with its self-approved badge', async () => {
    renderReview(reviewClient({ loan: ROWS[2] ?? null }))
    expect(await screen.findByText(/can no longer be reviewed/)).toBeInTheDocument()
    expect(screen.getByText(SELF_APPROVED_LABEL)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  it('labels a self-rejected loan "Self-reviewed", not "Self-Approved"', async () => {
    const rejectedSelf: LoanDetailRow = {
      ...base,
      status: 'rejected',
      review_remarks: 'Withdrawn',
      self_approved: true,
    }
    renderReview(reviewClient({ loan: rejectedSelf }))
    expect(await screen.findByText(SELF_REVIEWED_LABEL)).toBeInTheDocument()
    expect(screen.queryByText(SELF_APPROVED_LABEL)).toBeNull()
  })

  it('handles a missing loan', async () => {
    renderReview(reviewClient({ loan: null }))
    expect(await screen.findByText('Loan not found.')).toBeInTheDocument()
  })

  it('shows an error when loading fails', async () => {
    renderReview(reviewClient({ loadError: true }))
    expect(await screen.findByText(LOAN_LOAD_FAILED)).toBeInTheDocument()
  })
})
