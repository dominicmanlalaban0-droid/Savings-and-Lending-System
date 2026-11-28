import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { PayLoanPage, NOT_PAYABLE } from '@/features/portal/PayLoanPage'
import { centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { LoanPaymentsQueuePage } from './LoanPaymentsQueuePage'
import { LoanReviewPage } from './LoanReviewPage'
import { MyLoansPage } from './MyLoansPage'
import type { LoanBalanceRow, LoanQuoteRow, LoanStatementRow } from './balances'
import type { LoanDetailRow } from './loans'
import {
  allocationPreview,
  PENDING_NOT_APPLIED,
  REJECT_REMARKS_REQUIRED,
  recordRepaymentSchema,
  repaymentQuote,
  toLoanState,
  toRecordRepaymentArgs,
  toRepaymentSubmission,
  toSubmitRepaymentArgs,
  type LoanStateRow,
  type SubmissionRow,
} from './repayments'

const TODAY = '2026-02-15'

/** Golden F1: ₱10,000.00 at 5%/month released 2026-01-15 (default convention). */
const LOAN: LoanDetailRow = {
  id: 'l1',
  loan_code: 'LN-000001',
  application_code: 'LA-000001',
  member_id: 'm-a',
  member_code: 'M-000001',
  borrower_name: 'Fake Ana',
  status: 'active',
  requested_amount_centavos: '1000000',
  requested_term_months: 4,
  purpose: 'Fake capital',
  submitted_by_admin: false,
  submitted_at: '2026-01-10T01:00:00Z',
  principal_centavos: '1000000',
  monthly_rate_percent: '5.0000',
  interest_method: 'daily_outstanding',
  term_months: 4,
  loan_date: '2026-01-15',
  due_date: '2026-05-15',
  review_remarks: null,
  day_count_convention: 'actual_days_in_month',
  self_approved: false,
  self_released: false,
  next_reminder_date: '2026-02-15',
}

const STATE: LoanStateRow = {
  loan_id: 'l1',
  principal_outstanding_centavos: '1000000',
  unpaid_interest_centavos: '0',
  interest_carry_num: '0',
  interest_carry_den: '1',
  accrued_from: '2026-01-15',
}

/** S24 · loan_balances / loan_quote() / loan_statement at release (nothing paid yet). */
const BALANCES_AT_RELEASE: LoanBalanceRow = {
  loan_id: 'l1',
  loan_code: 'LN-000001',
  member_id: 'm-a',
  status: 'active',
  loan_date: '2026-01-15',
  principal_centavos: '1000000',
  principal_paid_centavos: '0',
  interest_posted_centavos: '0',
  interest_paid_centavos: '0',
  principal_outstanding_centavos: '1000000',
  unpaid_interest_posted_centavos: '0',
  last_posted_on: '2026-01-15',
  total_paid_centavos: '0',
  repayment_count: 0,
}
const QUOTE_AT_RELEASE: LoanQuoteRow = {
  loan_id: 'l1',
  as_of: TODAY,
  last_posted_on: '2026-01-15',
  days: 31,
  principal_outstanding_centavos: '1000000',
  unpaid_interest_posted_centavos: '0',
  interest_accrued_since_last_posting_centavos: '52419',
  unpaid_interest_total_centavos: '52419',
  payoff_centavos: '1052419',
}

const TERMS = { monthlyRatePercent: '5.0000', dayCountConvention: 'actual_days_in_month' }

const SUBMISSION: SubmissionRow = {
  id: 's1',
  submission_code: 'RS-000001',
  loan_id: 'l1',
  amount_centavos: '200000',
  paid_on: '2026-02-14',
  payment_method: 'e_wallet',
  reference_no: 'GC-1',
  account_hint: 'acc-1',
  member_note: 'Fake note',
  receipt_path: null,
  status: 'pending',
  review_remarks: null,
  submitted_at: '2026-02-14T03:00:00Z',
  loan: { loan_code: 'LN-000001' },
  member: { member_code: 'M-000001', full_name: 'Fake Ana' },
  hint: { name: 'Fake Vault' },
}

const FUNDS = [
  {
    account_id: 'acc-1',
    name: 'Fake Vault',
    type: 'cash',
    is_active: true,
    balance_centavos: '5000000',
    approved_in_centavos: '5000000',
    approved_out_centavos: '0',
    approved_count: 1,
    pending_count: 0,
    rejected_count: 0,
  },
]

function fakeClient(
  opts: {
    loan?: LoanDetailRow
    submissions?: SubmissionRow[]
    rpcError?: { message: string }
    balances?: LoanBalanceRow | null
    quote?: LoanQuoteRow
    statement?: LoanStatementRow[]
  } = {},
) {
  const loan = opts.loan ?? LOAN
  const submissions = opts.submissions ?? [SUBMISSION]
  const order = (data: unknown) => vi.fn(async () => ({ data, error: null }))
  const submissionsEq = vi.fn(() => ({ order: order(submissions) }))
  const from = vi.fn((table: string) => {
    if (table === 'loan_details') {
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: loan, error: null }) }),
          order: order([loan]),
        }),
      }
    }
    if (table === 'system_settings') {
      return {
        select: () => ({
          single: async () => ({
            data: {
              member_interest_rate_monthly: '5.0000',
              day_count_convention: 'actual_days_in_month',
              require_second_admin_for_admin_loans: false,
            },
            error: null,
          }),
        }),
      }
    }
    if (table === 'loan_state') {
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: STATE, error: null }) }) }),
      }
    }
    if (table === 'loan_repayments') {
      return { select: () => ({ eq: () => ({ order: order([]) }) }) }
    }
    if (table === 'loan_balances') {
      const balances = opts.balances === undefined ? BALANCES_AT_RELEASE : opts.balances
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: balances, error: null }) }),
        }),
      }
    }
    if (table === 'loan_statement') {
      return { select: () => ({ eq: () => ({ order: order(opts.statement ?? []) }) }) }
    }
    if (table === 'loan_reminder_schedule') {
      return { select: () => ({ eq: () => ({ order: order([]) }) }) }
    }
    if (table === 'account_balances') {
      return { select: () => ({ eq: () => ({ order: order(FUNDS) }) }) }
    }
    if (table === 'loan_repayment_submissions') {
      return { select: () => ({ eq: submissionsEq, order: order(submissions) }) }
    }
    // S26 detail page: overdue evaluations (reminder status, history) and the audit trail.
    if (table === 'loan_overdue_evaluations') {
      return { select: () => ({ eq: () => ({ order: order([]) }) }) }
    }
    if (table === 'audit_logs') {
      return { select: () => ({ eq: () => ({ eq: () => ({ order: order([]) }) }) }) }
    }
    throw new Error(`unexpected table ${table}`)
  })
  const rpcAsync = async (fn: string, args?: unknown) => {
    void args
    if (fn === 'is_self_loan') return { data: false, error: null }
    if (fn === 'payment_fund_locations') {
      return { data: [{ id: 'acc-1', name: 'Fake Vault' }], error: null }
    }
    if (
      fn === 'record_loan_repayment' ||
      fn === 'verify_loan_repayment_submission' ||
      fn === 'submit_loan_repayment' ||
      fn === 'reject_loan_repayment_submission'
    ) {
      if (opts.rpcError) return { data: null, error: opts.rpcError }
      return { data: fn === 'reject_loan_repayment_submission' ? null : 'new-id', error: null }
    }
    throw new Error(`unexpected rpc ${fn}`)
  }
  const quoteSelect = vi.fn(async () => ({ data: [opts.quote ?? QUOTE_AT_RELEASE], error: null }))
  const rpc = vi.fn((fn: string, args?: unknown) =>
    fn === 'loan_quote' ? { select: quoteSelect } : rpcAsync(fn, args),
  )
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, rpc, quoteSelect, submissionsEq, getClient: async () => client }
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

function renderAt(path: string, fake = fakeClient(), role: 'admin' | 'member' = 'admin') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <AuthContext.Provider value={auth(role)}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/admin/loans/:id/review"
              element={<LoanReviewPage getClient={fake.getClient} today={TODAY} />}
            />
            <Route
              path="/admin/loan-payments"
              element={<LoanPaymentsQueuePage getClient={fake.getClient} today={TODAY} />}
            />
            <Route
              path="/portal/loans/:id/pay"
              element={<PayLoanPage getClient={fake.getClient} today={TODAY} />}
            />
            <Route path="/portal/loans" element={<MyLoansPage getClient={fake.getClient} />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
  return fake
}

describe('repayment helpers (engine preview = golden F1)', () => {
  const state = toLoanState(STATE)

  it('parses the stored state exactly (carry as a rational)', () => {
    expect(state).toEqual({
      principal: 1000000,
      unpaidInterest: 0,
      carry: { num: 0n, den: 1n },
      accruedFrom: '2026-01-15',
    })
    expect(
      toLoanState({ ...STATE, interest_carry_num: '-51', interest_carry_den: '200' }).carry,
    ).toEqual({ num: -51n, den: 200n })
    expect(() => toLoanState({ ...STATE, interest_carry_num: '1.5' })).toThrow(RangeError)
  })

  it('quotes interest due and payoff on a date; null before the last posting', () => {
    expect(repaymentQuote(state, '2026-02-15', TERMS)).toEqual({
      interestDue: 52419,
      principal: 1000000,
      payoff: 1052419,
      days: 31,
    })
    expect(repaymentQuote(state, '2026-01-14', TERMS)).toBeNull()
    expect(repaymentQuote(state, 'not-a-date', TERMS)).toBeNull()
  })

  it('previews interest-first allocation and flags overpayment (D3)', () => {
    expect(allocationPreview(state, '2026-02-15', centavos(200000), TERMS)).toEqual({
      kind: 'ok',
      interestPosted: 52419,
      interestPaid: 52419,
      principalPaid: 147581,
      principalAfter: 852419,
      unpaidInterestAfter: 0,
      fullyPaid: false,
    })
    expect(allocationPreview(state, '2026-02-15', centavos(10000), TERMS)).toMatchObject({
      kind: 'ok',
      interestPaid: 10000,
      principalPaid: 0,
      unpaidInterestAfter: 42419,
    })
    expect(allocationPreview(state, '2026-02-15', centavos(1052419), TERMS)).toMatchObject({
      kind: 'ok',
      fullyPaid: true,
    })
    expect(allocationPreview(state, '2026-02-15', centavos(1052420), TERMS)).toEqual({
      kind: 'overpayment',
      payoff: 1052419,
    })
    expect(allocationPreview(state, '2026-02-15', null, TERMS)).toBeNull()
  })

  it('validates the admin form: no future date, no date before the last posting', () => {
    const schema = recordRepaymentSchema(TODAY, '2026-01-20')
    const base = {
      amount: '2,000.00',
      paid_on: TODAY,
      payment_method: 'cash' as const,
      account_id: 'acc-1',
      reference_no: '',
      remarks: '',
    }
    expect(schema.safeParse(base).success).toBe(true)
    expect(schema.safeParse({ ...base, paid_on: '2026-02-16' }).success).toBe(false)
    expect(schema.safeParse({ ...base, paid_on: '2026-01-19' }).success).toBe(false)
    expect(schema.safeParse({ ...base, amount: '0' }).success).toBe(false)
    expect(schema.safeParse({ ...base, amount: '1.005' }).success).toBe(false)
    expect(schema.safeParse({ ...base, account_id: '' }).success).toBe(false)
  })

  it('builds RPC args in integer centavos; the member args carry no member id', () => {
    expect(
      toRecordRepaymentArgs('l1', {
        amount: '2,000.50',
        paid_on: TODAY,
        payment_method: 'cash',
        account_id: 'acc-1',
        reference_no: ' OR-1 ',
        remarks: ' ',
      }),
    ).toEqual({
      p_loan_id: 'l1',
      p_amount_centavos: 200050,
      p_paid_on: TODAY,
      p_payment_method: 'cash',
      p_account_id: 'acc-1',
      p_reference_no: 'OR-1',
    })
    const args = toSubmitRepaymentArgs(
      'l1',
      {
        amount: '100',
        paid_on: TODAY,
        payment_method: 'e_wallet',
        reference_no: '',
        account_hint: '',
        member_note: '',
      },
      null,
    )
    expect(args).toEqual({
      p_loan_id: 'l1',
      p_amount_centavos: 10000,
      p_paid_on: TODAY,
      p_payment_method: 'e_wallet',
    })
    expect(Object.keys(args).some((k) => k.includes('member'))).toBe(false)
  })

  it('maps a submission row exactly', () => {
    expect(toRepaymentSubmission(SUBMISSION)).toMatchObject({
      code: 'RS-000001',
      loanCode: 'LN-000001',
      memberLabel: 'M-000001 · Fake Ana',
      amount: 200000,
      accountHintName: 'Fake Vault',
    })
  })
})

describe('Record repayment (admin loan page)', () => {
  async function openForm() {
    // The button is enabled once the loan state (and so the quote) has loaded.
    await screen.findByTestId('rp-quote')
    fireEvent.click(screen.getByRole('button', { name: 'Record repayment' }))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByRole('option', { name: /Fake Vault/ })
    return dialog
  }

  it('shows a live quote, previews the allocation, confirms, then calls the RPC', async () => {
    const fake = renderAt('/admin/loans/l1/review')
    const quote = await screen.findByTestId('rp-quote')
    expect(quote).toHaveTextContent(/524\.19/)
    expect(quote).toHaveTextContent(/10,524\.19/)
    const form = await openForm()
    fireEvent.change(within(form).getByLabelText('Amount (PHP)'), {
      target: { value: '2,000.00' },
    })
    const allocation = await within(form).findByTestId('rp-allocation')
    expect(allocation).toHaveTextContent(/524\.19/)
    expect(allocation).toHaveTextContent(/1,475\.81/)
    fireEvent.change(within(form).getByLabelText('Fund location'), { target: { value: 'acc-1' } })
    fireEvent.change(within(form).getByLabelText('Reference no. (optional)'), {
      target: { value: 'OR-9' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }))

    const title = await screen.findByText('Record repayment for LN-000001?')
    const confirm = title.closest('[role="dialog"]') as HTMLElement
    expect(within(confirm).getByTestId('rp-allocation')).toHaveTextContent(/1,475\.81/)
    expect(fake.rpc).not.toHaveBeenCalledWith('record_loan_repayment', expect.anything())
    fireEvent.click(within(confirm).getByRole('button', { name: 'Record repayment' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('record_loan_repayment', {
        p_loan_id: 'l1',
        p_amount_centavos: 200000,
        p_paid_on: TODAY,
        p_payment_method: 'cash',
        p_account_id: 'acc-1',
        p_reference_no: 'OR-9',
      }),
    )
  })

  it('warns on overpayment and refuses a date before the last posting', async () => {
    const fake = renderAt('/admin/loans/l1/review')
    const form = await openForm()
    fireEvent.change(within(form).getByLabelText('Amount (PHP)'), {
      target: { value: '10,524.20' },
    })
    expect(await within(form).findByTestId('rp-overpayment')).toHaveTextContent(/10,524\.19/)
    fireEvent.change(within(form).getByLabelText('Payment date'), {
      target: { value: '2026-01-14' },
    })
    fireEvent.change(within(form).getByLabelText('Fund location'), { target: { value: 'acc-1' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }))
    expect(await within(form).findByText(/before the last posting date/)).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalledWith('record_loan_repayment', expect.anything())
  })

  it('keeps the confirm dialog open with the database error', async () => {
    renderAt('/admin/loans/l1/review', fakeClient({ rpcError: { message: 'overpayment: x' } }))
    const form = await openForm()
    fireEvent.change(within(form).getByLabelText('Amount (PHP)'), { target: { value: '100' } })
    fireEvent.change(within(form).getByLabelText('Fund location'), { target: { value: 'acc-1' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }))
    const title = await screen.findByText('Record repayment for LN-000001?')
    const confirm = title.closest('[role="dialog"]') as HTMLElement
    fireEvent.click(within(confirm).getByRole('button', { name: 'Record repayment' }))
    expect(await within(confirm).findByText('overpayment: x')).toBeInTheDocument()
  })

  it('offers no Record repayment button for a fully paid loan', async () => {
    renderAt('/admin/loans/l1/review', fakeClient({ loan: { ...LOAN, status: 'fully_paid' } }))
    expect(await screen.findByText('No repayments recorded yet.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record repayment' })).toBeNull()
  })
})

describe('Loan repayment confirmations queue (admin)', () => {
  it('lists pending confirmations as not yet applied and verifies with the hint and date', async () => {
    const fake = renderAt('/admin/loan-payments')
    const code = await screen.findByText('RS-000001')
    const row = code.closest('tr') as HTMLElement
    expect(within(row).getByText(PENDING_NOT_APPLIED)).toBeInTheDocument()
    expect(within(row).getByText('LN-000001')).toBeInTheDocument()
    fireEvent.click(within(row).getByRole('button', { name: 'Verify RS-000001' }))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByRole('option', { name: 'Fake Vault' })
    expect((within(dialog).getByLabelText('Fund location') as HTMLSelectElement).value).toBe(
      'acc-1',
    )
    expect((within(dialog).getByLabelText('Payment date') as HTMLInputElement).value).toBe(
      '2026-02-14',
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Verify and post' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('verify_loan_repayment_submission', {
        p_submission_id: 's1',
        p_account_id: 'acc-1',
        p_paid_on: '2026-02-14',
      }),
    )
  })

  it('rejects only with remarks', async () => {
    const fake = renderAt('/admin/loan-payments')
    const code = await screen.findByText('RS-000001')
    const row = code.closest('tr') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Reject RS-000001' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(await within(dialog).findByText(REJECT_REMARKS_REQUIRED)).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalledWith('reject_loan_repayment_submission', expect.anything())
    fireEvent.change(within(dialog).getByLabelText('Remarks'), {
      target: { value: ' Not received ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('reject_loan_repayment_submission', {
        p_submission_id: 's1',
        p_remarks: 'Not received',
      }),
    )
  })
})

describe('Pay my loan (member portal)', () => {
  it('submits a pending confirmation (no member id) and lists it as not yet applied', async () => {
    const fake = renderAt('/portal/loans/l1/pay', fakeClient(), 'member')
    const list = await screen.findByRole('table', { name: 'My repayment confirmations' })
    expect(within(list).getByText(PENDING_NOT_APPLIED)).toBeInTheDocument()
    expect(fake.submissionsEq).toHaveBeenCalledWith('loan_id', 'l1')
    fireEvent.change(screen.getByLabelText('Amount paid (PHP)'), { target: { value: '1,500' } })
    fireEvent.change(screen.getByLabelText('Reference no. (optional)'), {
      target: { value: 'BT-77' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Submit repayment confirmation' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('submit_loan_repayment', {
        p_loan_id: 'l1',
        p_amount_centavos: 150000,
        p_paid_on: TODAY,
        p_payment_method: 'bank_transfer',
        p_reference_no: 'BT-77',
      }),
    )
    expect(await screen.findByRole('status')).toHaveTextContent(/Pending — not yet applied/)
  })

  it('refuses a future date and a date before the loan date', async () => {
    const fake = renderAt('/portal/loans/l1/pay', fakeClient(), 'member')
    fireEvent.change(await screen.findByLabelText('Amount paid (PHP)'), {
      target: { value: '100' },
    })
    fireEvent.change(screen.getByLabelText('Date paid'), { target: { value: '2026-02-16' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit repayment confirmation' }))
    expect(await screen.findByText('The payment date cannot be in the future.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Date paid'), { target: { value: '2026-01-14' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit repayment confirmation' }))
    expect(
      await screen.findByText('The payment date cannot be before the loan date.'),
    ).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalledWith('submit_loan_repayment', expect.anything())
  })

  it('shows no form for a loan that is not open for repayment', async () => {
    renderAt(
      '/portal/loans/l1/pay',
      fakeClient({ loan: { ...LOAN, status: 'fully_paid' }, submissions: [] }),
      'member',
    )
    expect(await screen.findByText(NOT_PAYABLE)).toBeInTheDocument()
    expect(screen.queryByLabelText('Amount paid (PHP)')).toBeNull()
  })

  it('My loans links payable loans to the pay page', async () => {
    renderAt('/portal/loans', fakeClient(), 'member')
    expect(await screen.findByRole('link', { name: 'Pay LN-000001' })).toHaveAttribute(
      'href',
      '/portal/loans/l1/pay',
    )
  })
})

/* ---------------------------------------------------------------------------------------------- */
/* S24 · balances panel + statement on the admin and member loan pages                             */
/* ---------------------------------------------------------------------------------------------- */

/** Golden F1 after payment #1 (₱2,000.00 on 2026-02-15 cleared the ₱524.19 interest). */
const BALANCES_AFTER_1: LoanBalanceRow = {
  ...BALANCES_AT_RELEASE,
  status: 'partially_paid',
  principal_paid_centavos: '147581',
  interest_posted_centavos: '52419',
  interest_paid_centavos: '52419',
  principal_outstanding_centavos: '852419',
  last_posted_on: '2026-02-15',
  total_paid_centavos: '200000',
  repayment_count: 1,
}
const QUOTE_AFTER_1: LoanQuoteRow = {
  ...QUOTE_AT_RELEASE,
  last_posted_on: '2026-02-15',
  days: 0,
  principal_outstanding_centavos: '852419',
  interest_accrued_since_last_posting_centavos: '0',
  unpaid_interest_total_centavos: '0',
  payoff_centavos: '852419',
}
const STATEMENT_1: LoanStatementRow = {
  repayment_id: 'r1',
  posting_seq: 1,
  repayment_code: 'RP-000001',
  paid_on: '2026-02-15',
  amount_centavos: '200000',
  accrued_from: '2026-01-15',
  accrued_to: '2026-02-15',
  days: 31,
  interest_posted_centavos: '52419',
  interest_paid_centavos: '52419',
  principal_paid_centavos: '147581',
  unpaid_interest_after_centavos: '0',
  principal_after_centavos: '852419',
}

const balanceValue = (id: string) =>
  within(screen.getByTestId(`bal-${id}`)).getByRole('definition').textContent

describe('balances panel & statement (S24)', () => {
  it('admin loan page: balances at release, interest due as of today from the server quote', async () => {
    const fake = renderAt('/admin/loans/l1/review')
    await screen.findByTestId('loan-balances')
    expect(balanceValue('principal')).toBe('₱10,000.00')
    expect(balanceValue('principal-paid')).toBe('₱0.00')
    expect(balanceValue('interest-paid')).toBe('₱0.00')
    expect(balanceValue('remaining-principal')).toBe('₱10,000.00')
    expect(balanceValue('interest-due')).toBe('₱524.19')
    expect(screen.getByText(`Interest due as of ${TODAY}`)).toBeInTheDocument()
    expect(balanceValue('payoff')).toBe('₱10,524.19')
    expect(fake.from).toHaveBeenCalledWith('loan_balances')
    // The quote is the server's (today in Asia/Manila): no client date is sent.
    expect(fake.rpc).toHaveBeenCalledWith('loan_quote', { p_loan_id: 'l1' })
    expect(await screen.findByText('No verified repayments yet.')).toBeInTheDocument()
  })

  it('paid interest is never shown as unpaid: after a payment that clears it, interest due is 0', async () => {
    renderAt(
      '/admin/loans/l1/review',
      fakeClient({ balances: BALANCES_AFTER_1, quote: QUOTE_AFTER_1, statement: [STATEMENT_1] }),
    )
    await screen.findByTestId('loan-balances')
    expect(balanceValue('interest-paid')).toBe('₱524.19')
    expect(balanceValue('interest-due')).toBe('₱0.00')
    expect(balanceValue('principal-paid')).toBe('₱1,475.81')
    expect(balanceValue('remaining-principal')).toBe('₱8,524.19')
    expect(balanceValue('payoff')).toBe('₱8,524.19')
    const table = await screen.findByRole('table', { name: 'Loan statement' })
    const row = within(table).getByRole('row', { name: /RP-000001/ })
    expect(
      within(row)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual([
      'RP-000001',
      '2026-02-15',
      '₱2,000.00',
      '₱524.19',
      '₱524.19',
      '₱1,475.81',
      '₱0.00',
      '₱8,524.19',
    ])
  })

  it('partial interest payment: interest due = posted − paid + accrued, exactly', async () => {
    renderAt(
      '/portal/loans/l1/pay',
      fakeClient({
        balances: {
          ...BALANCES_AFTER_1,
          principal_paid_centavos: '0',
          interest_paid_centavos: '10000',
          principal_outstanding_centavos: '1000000',
          unpaid_interest_posted_centavos: '42419',
          total_paid_centavos: '10000',
        },
        quote: {
          ...QUOTE_AFTER_1,
          principal_outstanding_centavos: '1000000',
          unpaid_interest_posted_centavos: '42419',
          unpaid_interest_total_centavos: '42419',
          payoff_centavos: '1042419',
        },
      }),
      'member',
    )
    await screen.findByTestId('loan-balances')
    expect(balanceValue('interest-paid')).toBe('₱100.00')
    expect(balanceValue('interest-due')).toBe('₱424.19')
    expect(balanceValue('payoff')).toBe('₱10,424.19')
  })

  it('member loan page shows the balances panel and statement of their loan', async () => {
    renderAt(
      '/portal/loans/l1/pay',
      fakeClient({ balances: BALANCES_AFTER_1, quote: QUOTE_AFTER_1, statement: [STATEMENT_1] }),
      'member',
    )
    await screen.findByTestId('loan-balances')
    expect(balanceValue('remaining-principal')).toBe('₱8,524.19')
    expect(await screen.findByRole('table', { name: 'Loan statement' })).toHaveTextContent(
      'RP-000001',
    )
  })

  it('inconsistent balances are refused, not displayed', async () => {
    renderAt(
      '/admin/loans/l1/review',
      fakeClient({ balances: { ...BALANCES_AFTER_1, interest_paid_centavos: '52418' } }),
    )
    expect(
      await screen.findByText('The loan balances do not reconcile. Please contact support.'),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('loan-balances')).not.toBeInTheDocument()
  })

  it('my loans: released loans that are no longer payable link to their details & statement', async () => {
    renderAt('/portal/loans', fakeClient({ loan: { ...LOAN, status: 'fully_paid' } }), 'member')
    const link = await screen.findByRole('link', { name: 'View LN-000001' })
    expect(link).toHaveAttribute('href', '/portal/loans/l1')
    expect(link).toHaveTextContent('Details & statement')
    expect(screen.queryByRole('link', { name: 'Pay LN-000001' })).not.toBeInTheDocument()
  })
})
