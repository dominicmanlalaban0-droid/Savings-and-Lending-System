import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { DAY_COUNT_LABELS } from '@/features/settings/settings'
import type { TypedSupabaseClient } from '@/lib/supabase'
import type { LoanBalanceRow } from './balances'
import { LoanDetailPage } from './LoanReviewPage'
import { LoansPage } from './LoansPage'
import { MyLoanDetailPage } from './MyLoanDetailPage'
import { MyLoansPage } from './MyLoansPage'
import { INTEREST_METHOD_LABEL, type LoanDetailRow } from './loans'
import { SELF_RELEASED_LABEL } from './release'
import { SELF_APPROVED_LABEL } from './review'
import type { EvaluationRow, LoanAuditRow } from './views'

/* S26 · loan views. All data is mocked; dates are injected (deterministic). */

const TODAY = '2026-03-01'

const ACTIVE: LoanDetailRow = {
  id: 'l1',
  loan_code: 'LN-000001',
  application_code: 'LA-000001',
  member_id: 'm-a',
  member_code: 'M-000001',
  borrower_name: 'Fake Ana',
  status: 'partially_paid',
  requested_amount_centavos: '1000000',
  requested_term_months: 3,
  purpose: 'Fake capital',
  submitted_by_admin: false,
  submitted_at: '2026-01-10T01:00:00Z',
  principal_centavos: '1000000',
  monthly_rate_percent: '5.0000',
  interest_method: 'daily_outstanding',
  term_months: 3,
  loan_date: '2026-01-15',
  due_date: '2026-04-15',
  review_remarks: null,
  day_count_convention: 'actual_days_in_month',
  self_approved: true,
  self_released: true,
  next_reminder_date: '2026-03-15',
}

const OVERDUE: LoanDetailRow = {
  ...ACTIVE,
  id: 'l2',
  loan_code: 'LN-000002',
  application_code: 'LA-000002',
  member_id: 'm-b',
  member_code: 'M-000002',
  borrower_name: 'Fake Ben',
  status: 'overdue',
  principal_centavos: '500000',
  monthly_rate_percent: '10.0000',
  self_approved: false,
  self_released: false,
  submitted_at: '2026-01-05T01:00:00Z',
  overdue_reason: 'missed_reminder',
  overdue_reminder_no: 1,
  overdue_reminder_due_date: '2026-02-15',
  overdue_grace_ends_on: '2026-02-20',
  overdue_interest_shortfall_centavos: '32419',
  overdue_balance_centavos: '532419',
  overdue_evaluated_on: '2026-02-21',
}

const PENDING: LoanDetailRow = {
  ...ACTIVE,
  id: 'l3',
  loan_code: 'LN-000003',
  application_code: 'LA-000003',
  status: 'pending',
  principal_centavos: null,
  monthly_rate_percent: null,
  term_months: null,
  loan_date: null,
  due_date: null,
  day_count_convention: null,
  self_approved: false,
  self_released: false,
  next_reminder_date: null,
  submitted_at: '2026-02-20T01:00:00Z',
}

const balance = (
  loanId: string,
  code: string,
  principal: string,
  outstanding: string,
  unpaid: string,
): LoanBalanceRow => {
  const p = BigInt(principal)
  const o = BigInt(outstanding)
  const u = BigInt(unpaid)
  return {
    loan_id: loanId,
    loan_code: code,
    member_id: 'm',
    status: 'active',
    loan_date: '2026-01-15',
    principal_centavos: principal,
    principal_paid_centavos: String(p - o),
    interest_posted_centavos: String(u + 20000n),
    interest_paid_centavos: '20000',
    principal_outstanding_centavos: outstanding,
    unpaid_interest_posted_centavos: unpaid,
    last_posted_on: '2026-02-15',
    total_paid_centavos: String(p - o + 20000n),
    repayment_count: 1,
  }
}

const BALANCES = [
  balance('l1', 'LN-000001', '1000000', '852419', '0'),
  balance('l2', 'LN-000002', '500000', '500000', '1234'),
]

const REMINDERS = [
  { installment_no: 1, due_date: '2026-02-15' },
  { installment_no: 2, due_date: '2026-03-15' },
  { installment_no: 3, due_date: '2026-04-15' },
]

const EVALS: EvaluationRow[] = [
  {
    id: 1,
    evaluated_on: '2026-02-21',
    source: 'scheduled',
    grace_days: 5,
    reminder_no: 1,
    due_date: '2026-02-15',
    grace_ends_on: '2026-02-20',
    obligation_centavos: '52419',
    interest_paid_to_date_centavos: '20000',
    interest_shortfall_centavos: '32419',
    balance_centavos: '1032419',
    result: 'overdue',
    reason: 'missed_reminder',
    previous_status: 'active',
    new_status: 'overdue',
    created_at: '2026-02-21T00:05:00+00:00',
  },
]

const AUDIT: LoanAuditRow[] = [
  {
    id: 1,
    occurred_at: '2026-01-10T01:00:00+00:00',
    actor_role: 'member',
    action: 'INSERT',
    changed_fields: null,
    old_status: null,
    new_status: 'pending',
  },
  {
    id: 2,
    occurred_at: '2026-01-12T01:00:00+00:00',
    actor_role: 'admin',
    action: 'UPDATE',
    changed_fields: ['status'],
    old_status: 'pending',
    new_status: 'approved',
  },
]

function quoteRow(loanId: string, asOf: string) {
  return {
    loan_id: loanId,
    as_of: asOf,
    last_posted_on: '2026-02-15',
    days: 14,
    principal_outstanding_centavos: '852419',
    unpaid_interest_posted_centavos: '0',
    interest_accrued_since_last_posting_centavos: '21311',
    unpaid_interest_total_centavos: '21311',
    payoff_centavos: '873730',
  }
}

function fakeClient(
  opts: { loans?: LoanDetailRow[]; detail?: LoanDetailRow; balancesError?: boolean } = {},
) {
  const loans = opts.loans ?? [ACTIVE, OVERDUE, PENDING]
  const detail = opts.detail ?? ACTIVE
  const ok = (data: unknown) => async () => ({ data, error: null })
  const detailsEq = vi.fn(() => ({ maybeSingle: ok(detail) }))
  const from = vi.fn((table: string) => {
    switch (table) {
      case 'loan_details':
        return { select: () => ({ order: ok(loans), eq: detailsEq }) }
      case 'loan_balances':
        return {
          select: () => ({
            order: opts.balancesError
              ? async () => ({ data: null, error: { message: 'boom' } })
              : ok(BALANCES),
            eq: () => ({ maybeSingle: ok(BALANCES[0]) }),
          }),
        }
      case 'system_settings':
        return {
          select: () => ({
            single: ok({
              member_interest_rate_monthly: '5.0000',
              day_count_convention: 'actual_days_in_month',
              require_second_admin_for_admin_loans: false,
            }),
          }),
        }
      case 'loan_reminder_schedule':
        return { select: () => ({ eq: () => ({ order: ok(REMINDERS) }) }) }
      case 'loan_overdue_evaluations':
        return { select: () => ({ eq: () => ({ order: ok(EVALS) }) }) }
      case 'audit_logs':
        return { select: () => ({ eq: () => ({ eq: () => ({ order: ok(AUDIT) }) }) }) }
      case 'loan_statement':
      case 'loan_repayments':
        return { select: () => ({ eq: () => ({ order: ok([]) }) }) }
      case 'loan_state':
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: ok({
                loan_id: 'l1',
                principal_outstanding_centavos: '852419',
                unpaid_interest_centavos: '0',
                interest_carry_num: '0',
                interest_carry_den: '1',
                accrued_from: '2026-02-15',
              }),
            }),
          }),
        }
      case 'account_balances':
        return { select: () => ({ eq: () => ({ order: ok([]) }) }) }
      default:
        throw new Error(`unexpected table ${table}`)
    }
  })
  const rpc = vi.fn((fn: string, args?: { p_loan_id: string; p_as_of?: string }) => {
    if (fn === 'loan_quote' && args) {
      return { select: ok([quoteRow(args.p_loan_id, args.p_as_of ?? TODAY)]) }
    }
    if (fn === 'is_self_loan') return Promise.resolve({ data: false, error: null })
    if (fn === 'payment_fund_locations') return Promise.resolve({ data: [], error: null })
    throw new Error(`unexpected rpc ${fn}`)
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, rpc, detailsEq, getClient: async () => client }
}

function auth(role: 'admin' | 'member'): AuthContextValue {
  return {
    session: { user: { id: 'user-a', email: 'a@example.test' } } as Session,
    profile: { id: 'user-a', role, must_change_password: false, member_id: 'm-a' },
    role,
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
      <AuthContext.Provider value={auth(path.startsWith('/admin') ? 'admin' : 'member')}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/admin/loans" element={<LoansPage getClient={fake.getClient} />} />
            <Route
              path="/admin/loans/:id"
              element={<LoanDetailPage getClient={fake.getClient} today={TODAY} />}
            />
            <Route
              path="/portal/loans"
              element={<MyLoansPage getClient={fake.getClient} today={TODAY} />}
            />
            <Route
              path="/portal/loans/:id"
              element={<MyLoanDetailPage getClient={fake.getClient} today={TODAY} />}
            />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
  return fake
}

const rowOf = (code: string) => {
  const cell = screen.getAllByText(code).find((el) => el.closest('tr'))
  const row = cell?.closest('tr')
  if (!row) throw new Error(`no row for ${code}`)
  return row
}
const codesInOrder = () =>
  within(screen.getByRole('table', { name: 'Loans' }))
    .getAllByRole('row')
    .slice(1)
    .map((r) => r.querySelector('td')?.textContent)

/* ---------------------------------------------------------------------------------------------- */

describe('admin /admin/loans (S26)', () => {
  it('shows principal, rate, status badges, loan date, balances and next reminder per loan', async () => {
    const fake = renderAt('/admin/loans')
    await screen.findByText('LN-000001')
    // Balances arrive from loan_balances (exact text → centavos).
    expect(await within(rowOf('LN-000001')).findByText('₱8,524.19')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('loan_balances')
    const a = rowOf('LN-000001')
    expect(a.textContent).toContain('₱10,000.00')
    expect(within(a).getByText('5%')).toBeInTheDocument()
    expect(within(a).getByText('2026-01-15')).toBeInTheDocument()
    expect(within(a).getByText('₱0.00')).toBeInTheDocument()
    expect(within(a).getByText('2026-03-15')).toBeInTheDocument()
    expect(within(a).getByText(SELF_APPROVED_LABEL)).toBeInTheDocument()
    expect(within(a).getByText(SELF_RELEASED_LABEL)).toBeInTheDocument()

    const b = rowOf('LN-000002')
    expect(within(b).getByText('10%')).toBeInTheDocument()
    expect(within(b).getByText('₱12.34')).toBeInTheDocument()
    expect(within(b).getByText('Overdue')).toHaveAttribute(
      'title',
      expect.stringContaining('Missed reminder #1'),
    )
    expect(within(b).getByText('Missed reminder #1')).toBeInTheDocument()
    expect(within(b).queryByText(SELF_APPROVED_LABEL)).toBeNull()

    // Pending: requested amount, no rate / balances yet.
    const c = rowOf('LN-000003')
    expect(within(c).getByText('requested')).toBeInTheDocument()
    expect(within(c).getAllByText('—').length).toBeGreaterThanOrEqual(3)
    expect(within(c).getByRole('link', { name: 'Review LN-000003' })).toHaveAttribute(
      'href',
      '/admin/loans/l3',
    )
    expect(within(a).getByRole('link', { name: 'View LN-000001' })).toHaveAttribute(
      'href',
      '/admin/loans/l1',
    )
  })

  it('filters by status, searches and sorts by outstanding principal', async () => {
    renderAt('/admin/loans')
    await within(await waitRow('LN-000001')).findByText('₱8,524.19')
    expect(codesInOrder()).toEqual(['LN-000003', 'LN-000001', 'LN-000002']) // applied on, desc

    fireEvent.click(screen.getByRole('button', { name: /Outstanding principal/ }))
    // Ascending; loans without balances (pending) sort last.
    expect(codesInOrder()).toEqual(['LN-000002', 'LN-000001', 'LN-000003'])

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'overdue' } })
    expect(codesInOrder()).toEqual(['LN-000002'])
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'all' } })

    fireEvent.change(screen.getByLabelText('Search Loans'), { target: { value: 'fake ben' } })
    expect(codesInOrder()).toEqual(['LN-000002'])
  })

  it('shows an alert when the list balances cannot be loaded', async () => {
    renderAt('/admin/loans', fakeClient({ balancesError: true }))
    expect(
      await screen.findByText('Could not load the loan balances for the list.'),
    ).toBeInTheDocument()
  })
})

async function waitRow(code: string) {
  await screen.findByText(code)
  return rowOf(code)
}

const overviewValue = (label: string) =>
  within(screen.getByTestId(`ov-${label}`)).getByRole('definition').textContent

describe('admin /admin/loans/:id (S26)', () => {
  it('Overview shows every M4 field incl. method and day-count convention', async () => {
    const fake = renderAt('/admin/loans/l1')
    await screen.findByTestId('loan-overview')
    expect(fake.detailsEq).toHaveBeenCalledWith('id', 'l1')
    expect(overviewValue('Loan ID')).toBe('LN-000001')
    expect(overviewValue('Member ID')).toBe('M-000001')
    expect(overviewValue('Borrower')).toBe('Fake Ana')
    expect(overviewValue('Loan Amount')).toBe('₱10,000.00')
    expect(overviewValue('Loan Date')).toBe('2026-01-15')
    expect(overviewValue('Interest Rate')).toBe('5% per month')
    expect(overviewValue('Interest Method')).toBe(INTEREST_METHOD_LABEL)
    expect(overviewValue('Day-count convention')).toBe(DAY_COUNT_LABELS.actual_days_in_month)
    expect(overviewValue('Loan Term')).toBe('3 months')
    expect(overviewValue('Due Date')).toBe('2026-04-15')
    expect(overviewValue('Status')).toContain('Partially Paid')
    expect(overviewValue('Status')).toContain(SELF_APPROVED_LABEL)
    expect(screen.getByRole('heading', { level: 1, name: 'Loan LN-000001' })).toBeInTheDocument()
  })

  it('has balances, statement, reminder schedule with per-reminder status, and history', async () => {
    renderAt('/admin/loans/l1')
    expect(await screen.findByTestId('loan-balances')).toBeInTheDocument()
    expect(await screen.findByText('No verified repayments yet.')).toBeInTheDocument()
    const table = await screen.findByRole('table', { name: 'Reminder schedule' })
    expect(within(table).getByTestId('reminder-1')).toHaveTextContent(
      'Overdue — ₱324.19 interest unpaid',
    )
    expect(within(table).getByTestId('reminder-2')).toHaveTextContent('Next reminder')
    expect(within(table).getByTestId('reminder-3')).toHaveTextContent('Upcoming')

    const history = await screen.findByRole('list', { name: 'Loan history' })
    const items = within(history)
      .getAllByRole('listitem')
      .map((li) => li.textContent)
    expect(items[0]).toContain('Created as Pending')
    expect(items[1]).toContain('Status Pending → Approved')
    expect(items[2]).toContain('Overdue check as of 2026-02-21')
    expect(screen.getByRole('navigation', { name: 'Loan sections' })).toHaveTextContent(
      'Activity history',
    )
  })

  it('a pending loan shows the overview (requested amounts) and the review form', async () => {
    renderAt('/admin/loans/l3', fakeClient({ detail: PENDING }))
    await screen.findByTestId('loan-overview')
    expect(overviewValue('Loan Amount')).toBe('₱10,000.00 (requested)')
    expect(overviewValue('Interest Rate')).toBe('— (set at approval)')
    expect(overviewValue('Loan Date')).toBe('— (not released)')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'Reminder schedule' })).toBeNull()
  })
})

describe('member /portal/loans (S26)', () => {
  it('lists own loans with the Next Payment Due and links to the detail page', async () => {
    const fake = renderAt('/portal/loans', fakeClient({ loans: [ACTIVE, PENDING] }))
    const due = await screen.findByTestId('next-payment-due')
    expect(due).toHaveTextContent('Loan LN-000001')
    expect(due).toHaveTextContent('2026-03-15')
    expect(due).toHaveTextContent('₱213.11')
    expect(fake.rpc).toHaveBeenCalledWith('loan_quote', { p_loan_id: 'l1', p_as_of: '2026-03-15' })
    expect(screen.getByRole('link', { name: 'View LN-000001' })).toHaveAttribute(
      'href',
      '/portal/loans/l1',
    )
    expect(screen.getByRole('link', { name: 'Pay LN-000001' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Pay LN-000003' })).toBeNull()
  })

  it('says no payment is due when nothing is open', async () => {
    const fake = renderAt('/portal/loans', fakeClient({ loans: [PENDING] }))
    expect(await screen.findByText(/No payment due/)).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()
  })
})

describe('member /portal/loans/:id (S26)', () => {
  it('shows the loan, next payment due, balances, statement and reminder schedule — no admin history', async () => {
    renderAt('/portal/loans/l1')
    await screen.findByTestId('loan-overview')
    expect(overviewValue('Interest Method')).toBe(INTEREST_METHOD_LABEL)
    expect(overviewValue('Due Date')).toBe('2026-04-15')
    expect(await screen.findByTestId('next-payment-due')).toHaveTextContent('₱213.11')
    expect(await screen.findByTestId('loan-balances')).toBeInTheDocument()
    expect(await screen.findByText('No verified repayments yet.')).toBeInTheDocument()
    const table = await screen.findByRole('table', { name: 'Reminder schedule' })
    expect(within(table).getByTestId('reminder-2')).toHaveTextContent('Next reminder')
    expect(screen.queryByText('Activity history')).toBeNull()
    expect(screen.getByRole('link', { name: 'Pay this loan' })).toHaveAttribute(
      'href',
      '/portal/loans/l1/pay',
    )
  })

  it('an overdue loan shows the notice and is due now', async () => {
    renderAt('/portal/loans/l2', fakeClient({ detail: OVERDUE }))
    const due = await screen.findByTestId('next-payment-due')
    expect(due).toHaveTextContent('Now (overdue)')
    expect(due).toHaveTextContent('₱324.19')
    expect(screen.getByText(/LN-000002 is overdue/)).toBeInTheDocument()
  })

  it('handles a loan that is not visible (RLS) as not found', async () => {
    const fake = fakeClient()
    fake.detailsEq.mockReturnValueOnce({ maybeSingle: async () => ({ data: null, error: null }) })
    renderAt('/portal/loans/x', fake)
    expect(await screen.findByText('Loan not found.')).toBeInTheDocument()
  })
})
