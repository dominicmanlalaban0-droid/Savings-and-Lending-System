import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { LoanReviewPage } from './LoanReviewPage'
import { MyLoansPage } from './MyLoansPage'
import type { LoanDetailRow } from './loans'
import {
  formatBalance,
  isReleasedStatus,
  REMINDER_NOTE,
  releaseSchema,
  SECOND_ADMIN_RELEASE_REQUIRED,
  SELF_RELEASE_WARNING,
  SELF_RELEASED_LABEL,
  toReleaseArgs,
} from './release'

const TODAY = '2026-04-10'

const APPROVED: LoanDetailRow = {
  id: 'l1',
  loan_code: 'LN-000001',
  application_code: 'LA-000001',
  member_id: 'm-a',
  member_code: 'M-000001',
  borrower_name: 'Fake Ana',
  status: 'approved',
  requested_amount_centavos: '2500050',
  requested_term_months: 6,
  purpose: 'Fake capital',
  submitted_by_admin: false,
  submitted_at: '2026-04-01T01:00:00Z',
  principal_centavos: '2000000',
  monthly_rate_percent: '5.0000',
  interest_method: 'daily_outstanding',
  term_months: 3,
  loan_date: null,
  due_date: null,
  review_remarks: null,
  day_count_convention: 'actual_days_in_month',
  self_approved: false,
  self_released: false,
  next_reminder_date: null,
}

const ACTIVE: LoanDetailRow = {
  ...APPROVED,
  status: 'active',
  loan_date: '2026-01-31',
  due_date: '2026-04-30',
  next_reminder_date: '2026-04-30',
  self_released: true,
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
  {
    account_id: 'acc-2',
    name: 'Fake Wallet',
    type: 'e_wallet',
    is_active: true,
    balance_centavos: '150000',
    approved_in_centavos: '150000',
    approved_out_centavos: '0',
    approved_count: 1,
    pending_count: 0,
    rejected_count: 0,
  },
]

const REMINDERS = [
  { installment_no: 1, due_date: '2026-02-28' },
  { installment_no: 2, due_date: '2026-03-31' },
  { installment_no: 3, due_date: '2026-04-30' },
]

function fakeClient(
  opts: {
    loan?: LoanDetailRow
    isSelf?: boolean
    requireSecond?: boolean
    rpcError?: { message: string }
  } = {},
) {
  let loan = opts.loan ?? APPROVED
  const maybeSingle = vi.fn(async () => ({ data: loan, error: null }))
  const loanOrder = vi.fn(async () => ({ data: [loan], error: null }))
  const loanSelect = vi.fn(() => ({ eq: () => ({ maybeSingle }), order: loanOrder }))
  const fundsEq = vi.fn(() => ({ order: async () => ({ data: FUNDS, error: null }) }))
  const fundsSelect = vi.fn(() => ({ eq: fundsEq }))
  const remindersEq = vi.fn(() => ({ order: async () => ({ data: REMINDERS, error: null }) }))
  const settings = {
    member_interest_rate_monthly: '5.0000',
    day_count_convention: 'actual_days_in_month',
    require_second_admin_for_admin_loans: opts.requireSecond ?? false,
  }
  const from = vi.fn((table: string) => {
    if (table === 'loan_details') return { select: loanSelect }
    if (table === 'system_settings') {
      return { select: () => ({ single: async () => ({ data: settings, error: null }) }) }
    }
    if (table === 'account_balances') return { select: fundsSelect }
    if (table === 'loan_reminder_schedule') return { select: () => ({ eq: remindersEq }) }
    // S26 detail page: overdue evaluations (reminder status, history) and the audit trail.
    const empty = async () => ({ data: [], error: null })
    if (table === 'loan_overdue_evaluations')
      return { select: () => ({ eq: () => ({ order: empty }) }) }
    if (table === 'audit_logs') {
      return { select: () => ({ eq: () => ({ eq: () => ({ order: empty }) }) }) }
    }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async (fn: string, args?: unknown) => {
    void args
    if (fn === 'is_self_loan') return { data: opts.isSelf ?? false, error: null }
    if (fn === 'release_loan') {
      if (opts.rpcError) return { data: null, error: opts.rpcError }
      loan = ACTIVE
      return { data: 'l1', error: null }
    }
    throw new Error(`unexpected rpc ${fn}`)
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, rpc, fundsEq, remindersEq, getClient: async () => client }
}

function auth(): AuthContextValue {
  return {
    session: { user: { id: 'user-a', email: 'a@example.test' } } as Session,
    profile: { id: 'user-a', role: 'admin', must_change_password: false, member_id: null },
    role: 'admin',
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
            <Route
              path="/admin/loans/:id/review"
              element={<LoanReviewPage getClient={fake.getClient} today={TODAY} />}
            />
            <Route path="/portal/loans" element={<MyLoansPage getClient={fake.getClient} />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
  return fake
}

async function openReleaseForm() {
  fireEvent.click(await screen.findByRole('button', { name: 'Release loan' }))
  const dialog = await screen.findByRole('dialog')
  await within(dialog).findByRole('option', { name: /Fake Vault/ })
  return dialog
}

async function confirmDialog() {
  const title = await screen.findByText('Release loan LN-000001?')
  const dialog = title.closest('[role="dialog"]')
  if (!(dialog instanceof HTMLElement)) throw new Error('no confirm dialog')
  return dialog
}

describe('release helpers', () => {
  it('validates fund location, date (no future) and lengths', () => {
    const schema = releaseSchema(TODAY)
    const ok = schema.safeParse({
      account_id: 'acc-1',
      release_date: TODAY,
      reference_no: '',
      remarks: '',
    })
    expect(ok.success).toBe(true)
    const bad = schema.safeParse({
      account_id: '',
      release_date: '2026-04-11',
      reference_no: 'R'.repeat(101),
      remarks: '',
    })
    expect(bad.success).toBe(false)
    const paths = bad.success ? [] : bad.error.issues.map((i) => String(i.path[0]))
    expect(paths).toEqual(expect.arrayContaining(['account_id', 'release_date', 'reference_no']))
    expect(
      schema.safeParse({
        account_id: 'a',
        release_date: '2026-02-30',
        reference_no: '',
        remarks: '',
      }).success,
    ).toBe(false)
  })

  it('builds RPC args with trimmed optional fields omitted when blank', () => {
    expect(
      toReleaseArgs('l1', {
        account_id: 'acc-1',
        release_date: ' 2026-04-01 ',
        reference_no: '  ',
        remarks: '',
      }),
    ).toEqual({ p_loan_id: 'l1', p_account_id: 'acc-1', p_release_date: '2026-04-01' })
    expect(
      toReleaseArgs('l1', {
        account_id: 'acc-1',
        release_date: TODAY,
        reference_no: ' OR-1 ',
        remarks: ' cash ',
      }),
    ).toEqual({
      p_loan_id: 'l1',
      p_account_id: 'acc-1',
      p_release_date: TODAY,
      p_reference_no: 'OR-1',
      p_remarks: 'cash',
    })
  })

  it('formats exact balances and classifies released statuses', () => {
    expect(formatBalance(5000000n)).toContain('50,000.00')
    expect(formatBalance(2n ** 60n)).toBe('over PHP 90 trillion')
    expect(isReleasedStatus('approved')).toBe(false)
    expect(isReleasedStatus('pending')).toBe(false)
    expect(isReleasedStatus('rejected')).toBe(false)
    expect(isReleasedStatus('active')).toBe(true)
    expect(isReleasedStatus('overdue')).toBe(true)
  })
})

describe('Release loan (admin)', () => {
  it('releases through FormModal → ConfirmDialog and then shows the reminder schedule', async () => {
    const fake = renderAt('/admin/loans/l1/review')
    const form = await openReleaseForm()
    expect(fake.fundsEq).toHaveBeenCalledWith('is_active', true)
    expect(
      within(form).getByRole('option', { name: /Fake Vault — balance .*50,000\.00/ }),
    ).toBeInTheDocument()
    expect((within(form).getByLabelText('Release date') as HTMLInputElement).value).toBe(TODAY)
    fireEvent.change(within(form).getByLabelText('Fund location'), { target: { value: 'acc-1' } })
    fireEvent.change(within(form).getByLabelText('Reference no. (optional)'), {
      target: { value: ' OR-777 ' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }))

    const confirm = await confirmDialog()
    expect(within(confirm).getByText('Release loan LN-000001?')).toBeInTheDocument()
    expect(within(confirm).getByText('Fake Vault')).toBeInTheDocument()
    expect(within(confirm).queryByText(SELF_RELEASE_WARNING)).toBeNull()
    expect(fake.rpc).not.toHaveBeenCalledWith('release_loan', expect.anything())
    fireEvent.click(within(confirm).getByRole('button', { name: 'Release loan' }))

    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('release_loan', {
        p_loan_id: 'l1',
        p_account_id: 'acc-1',
        p_release_date: TODAY,
        p_reference_no: 'OR-777',
      }),
    )
    const table = await screen.findByRole('table', { name: 'Reminder schedule' })
    expect(within(table).getByText('2026-02-28')).toBeInTheDocument()
    expect(within(table).getAllByRole('row')).toHaveLength(4)
    expect(screen.getByText(REMINDER_NOTE)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Release loan' })).toBeNull()
  })

  it('requires a fund location and refuses a future date before confirming', async () => {
    const fake = renderAt('/admin/loans/l1/review')
    const form = await openReleaseForm()
    fireEvent.change(within(form).getByLabelText('Release date'), {
      target: { value: '2026-04-11' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }))
    expect(await within(form).findByText('Choose the fund location.')).toBeInTheDocument()
    expect(within(form).getByText('The release date cannot be in the future.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalledWith('release_loan', expect.anything())
  })

  it('warns when the chosen fund location holds less than the principal', async () => {
    renderAt('/admin/loans/l1/review')
    const form = await openReleaseForm()
    expect(within(form).queryByTestId('rl-insufficient')).toBeNull()
    fireEvent.change(within(form).getByLabelText('Fund location'), { target: { value: 'acc-2' } })
    expect(await within(form).findByTestId('rl-insufficient')).toHaveTextContent('1,500.00')
  })

  it('keeps the confirm dialog open with the database error (e.g. insufficient funds)', async () => {
    renderAt(
      '/admin/loans/l1/review',
      fakeClient({ rpcError: { message: 'insufficient funds: 2000000 centavos out' } }),
    )
    const form = await openReleaseForm()
    fireEvent.change(within(form).getByLabelText('Fund location'), { target: { value: 'acc-1' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }))
    const confirm = await confirmDialog()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Release loan' }))
    expect(await within(confirm).findByText(/insufficient funds/)).toBeInTheDocument()
  })

  it('warns on a self loan in the page and in the confirm dialog (D18)', async () => {
    renderAt('/admin/loans/l1/review', fakeClient({ isSelf: true }))
    expect(await screen.findByText(SELF_RELEASE_WARNING)).toBeInTheDocument()
    const form = await openReleaseForm()
    fireEvent.change(within(form).getByLabelText('Fund location'), { target: { value: 'acc-1' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Continue' }))
    const confirm = await confirmDialog()
    expect(within(confirm).getByText(SELF_RELEASED_LABEL)).toBeInTheDocument()
    expect(within(confirm).getByText(SELF_RELEASE_WARNING)).toBeInTheDocument()
  })

  it('blocks a self release when a second admin is required (D18 setting)', async () => {
    renderAt('/admin/loans/l1/review', fakeClient({ isSelf: true, requireSecond: true }))
    expect(await screen.findByText(SECOND_ADMIN_RELEASE_REQUIRED)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Release loan' })).toBeDisabled()
  })

  it('shows an active loan with loan date, reminders and the self-released badge', async () => {
    const fake = renderAt('/admin/loans/l1/review', fakeClient({ loan: ACTIVE }))
    const table = await screen.findByRole('table', { name: 'Reminder schedule' })
    expect(fake.remindersEq).toHaveBeenCalledWith('loan_id', 'l1')
    expect(within(table).getByText('2026-03-31')).toBeInTheDocument()
    expect(screen.getByText(SELF_RELEASED_LABEL)).toBeInTheDocument()
    expect(screen.getByText('2026-01-31')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Release loan' })).toBeNull()
  })
})

describe('My loans (member portal)', () => {
  it('shows an active loan with its loan date and next reminder date', async () => {
    renderAt('/portal/loans', fakeClient({ loan: ACTIVE }))
    const code = await screen.findByText('LN-000001')
    const row = code.closest('tr')
    if (!row) throw new Error('no row')
    expect(within(row).getByText('Active')).toBeInTheDocument()
    expect(within(row).getByText('2026-01-31')).toBeInTheDocument()
    expect(within(row).getByText('2026-04-30')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /Next reminder/ })).toBeInTheDocument()
  })
})
