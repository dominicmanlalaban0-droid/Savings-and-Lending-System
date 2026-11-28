import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { StatusBadge } from '@/components/ui/status-badge'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { LoansPage, RUN_OVERDUE_LABEL } from './LoansPage'
import { MyLoansPage } from './MyLoansPage'
import {
  LOAN_DETAIL_COLUMNS,
  overdueNotice,
  overdueReasonText,
  overdueRunSummary,
  toLoan,
  type LoanDetailRow,
} from './loans'

/** S25 · D19 overdue UI: badge reason tooltip, admin filter + "run now", member notice. */

const released: LoanDetailRow = {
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
  self_approved: false,
  self_released: false,
  next_reminder_date: '2026-03-15',
  overdue_reason: null,
  overdue_reminder_no: null,
  overdue_reminder_due_date: null,
  overdue_grace_ends_on: null,
  overdue_interest_shortfall_centavos: null,
  overdue_balance_centavos: null,
  overdue_evaluated_on: null,
}

const missed: LoanDetailRow = {
  ...released,
  id: 'l2',
  loan_code: 'LN-000002',
  application_code: 'LA-000002',
  status: 'overdue',
  overdue_reason: 'missed_reminder',
  overdue_reminder_no: 1,
  overdue_reminder_due_date: '2026-02-15',
  overdue_grace_ends_on: '2026-02-20',
  overdue_interest_shortfall_centavos: '32419',
  overdue_balance_centavos: '1012345',
  overdue_evaluated_on: '2026-02-25',
}

const matured: LoanDetailRow = {
  ...released,
  id: 'l3',
  loan_code: 'LN-000003',
  application_code: 'LA-000003',
  status: 'overdue',
  overdue_reason: 'maturity',
  overdue_reminder_no: 3,
  overdue_reminder_due_date: '2026-04-15',
  overdue_grace_ends_on: '2026-04-20',
  overdue_interest_shortfall_centavos: '0',
  overdue_balance_centavos: '512345',
  overdue_evaluated_on: '2026-04-21',
}

const ROWS = [released, missed, matured]

function fakeClient(opts: { runError?: boolean } = {}) {
  const order = vi.fn(async () => ({ data: ROWS, error: null }))
  const select = vi.fn(() => ({ order }))
  const from = vi.fn((table: string) => {
    if (table === 'loan_details') return { select }
    // S26: the admin list joins loan_balances (none here → "—").
    if (table === 'loan_balances') {
      return { select: () => ({ order: async () => ({ data: [], error: null }) }) }
    }
    throw new Error(`unexpected table ${table}`)
  })
  // S26: My loans asks loan_quote() for the Next Payment Due of an open, non-overdue loan.
  const quote = (args: { p_loan_id: string; p_as_of?: string }) => ({
    select: async () => ({
      data: [
        {
          loan_id: args.p_loan_id,
          as_of: args.p_as_of ?? '2026-03-01',
          last_posted_on: '2026-02-15',
          days: 28,
          principal_outstanding_centavos: '1000000',
          unpaid_interest_posted_centavos: '0',
          interest_accrued_since_last_posting_centavos: '45000',
          unpaid_interest_total_centavos: '45000',
          payoff_centavos: '1045000',
        },
      ],
      error: null,
    }),
  })
  const runRpc = async (fn: string) => {
    if (fn !== 'run_overdue_evaluation') throw new Error(`unexpected rpc ${fn}`)
    return opts.runError
      ? { data: null, error: { message: 'only administrators can run the overdue check' } }
      : {
          data: [
            {
              as_of: '2026-11-28',
              evaluated: 3,
              overdue: 2,
              newly_overdue: 1,
              cured: 1,
              rows_written: 2,
            },
          ],
          error: null,
        }
  }
  const rpc = vi.fn((fn: string, args?: { p_loan_id: string; p_as_of?: string }) =>
    fn === 'loan_quote' && args ? quote(args) : runRpc(fn),
  )
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, select, order, rpc, getClient: async () => client }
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
            <Route path="/portal/loans" element={<MyLoansPage getClient={fake.getClient} />} />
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

describe('overdue mapping and texts', () => {
  it('selects the overdue columns (money as exact text) and maps them only for overdue loans', () => {
    expect(LOAN_DETAIL_COLUMNS).toContain('overdue_reason')
    expect(LOAN_DETAIL_COLUMNS).toContain('overdue_interest_shortfall_centavos::text')
    expect(LOAN_DETAIL_COLUMNS).toContain('overdue_balance_centavos::text')
    expect(toLoan(released).overdue).toBeNull()
    expect(toLoan(missed).overdue).toEqual({
      reason: 'missed_reminder',
      reminderNo: 1,
      reminderDueDate: '2026-02-15',
      graceEndsOn: '2026-02-20',
      interestShortfall: 32419,
      balance: 1012345,
      evaluatedOn: '2026-02-25',
    })
    // A stale reason on a loan that is no longer overdue is ignored.
    expect(toLoan({ ...missed, status: 'partially_paid' }).overdue).toBeNull()
    // Rows from before S25 (no overdue columns) still map.
    const legacy = { ...released, status: 'overdue' as const }
    delete legacy.overdue_reason
    expect(toLoan(legacy).overdue).toBeNull()
  })

  it('explains the reason and the amount needed to become current', () => {
    const m = toLoan(missed)
    const info = m.overdue
    if (!info) throw new Error('expected overdue info')
    expect(overdueReasonText(info)).toBe(
      'Missed reminder #1 (due 2026-02-15), grace ended 2026-02-20: ₱324.19 interest unpaid',
    )
    expect(overdueNotice({ code: m.code, overdue: info })).toContain(
      'Pay at least ₱324.19 of interest to become current.',
    )
    expect(overdueNotice({ code: m.code, overdue: info })).toContain('No penalty is charged')
    const t = toLoan(matured)
    if (!t.overdue) throw new Error('expected overdue info')
    expect(overdueReasonText(t.overdue)).toMatch(/final reminder date \+ grace period/)
    expect(overdueNotice({ code: t.code, overdue: t.overdue })).toContain(
      '₱5,123.45 remained on 2026-04-21. Pay the full balance to become current',
    )
    expect(
      overdueRunSummary({
        asOf: '2026-11-28',
        evaluated: 3,
        overdue: 2,
        newlyOverdue: 1,
        cured: 1,
        rowsWritten: 2,
      }),
    ).toBe(
      'Overdue check done (as of 2026-11-28): 3 open loan(s) evaluated, 2 overdue (1 newly), 1 cured.',
    )
  })

  it('StatusBadge shows the reason as a tooltip and accessible description', () => {
    render(<StatusBadge status="overdue" tooltip="Missed reminder #2" />)
    const badge = screen.getByText('Overdue')
    expect(badge).toHaveAttribute('title', 'Missed reminder #2')
    expect(badge).toHaveAttribute('data-tone', 'danger')
    expect(badge).toHaveAccessibleDescription('Missed reminder #2')
  })

  it('StatusBadge without a tooltip has no title', () => {
    render(<StatusBadge status="active" />)
    expect(screen.getByText('Active')).not.toHaveAttribute('title')
  })
})

describe('admin loans list (S25)', () => {
  it('shows the Overdue badge with its reason and filters to overdue loans', async () => {
    renderAt('/admin/loans')
    expect(await screen.findByText('LN-000002')).toBeInTheDocument()
    const row = rowOf('LN-000002')
    expect(within(row).getByText('Overdue')).toHaveAttribute(
      'title',
      'Missed reminder #1 (due 2026-02-15), grace ended 2026-02-20: ₱324.19 interest unpaid',
    )
    expect(within(row).getByText('Missed reminder #1')).toBeInTheDocument()
    expect(within(rowOf('LN-000003')).getByText('Past maturity')).toBeInTheDocument()
    expect(within(rowOf('LN-000001')).getByText('Partially Paid')).not.toHaveAttribute('title')

    const only = screen.getByRole('button', { name: 'Overdue only (2)' })
    expect(only).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(only)
    expect(only).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText('LN-000001')).not.toBeInTheDocument()
    expect(screen.getByText('LN-000002')).toBeInTheDocument()
    expect(screen.getByText('LN-000003')).toBeInTheDocument()
    expect(screen.getByLabelText('Filter by status')).toHaveValue('overdue')
    fireEvent.click(only)
    expect(await screen.findByText('LN-000001')).toBeInTheDocument()
  })

  it('"Run overdue check now" calls the RPC (no arguments: today) and shows the counts', async () => {
    const fake = renderAt('/admin/loans')
    await screen.findByText('LN-000002')
    expect(fake.order).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: RUN_OVERDUE_LABEL }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Overdue check done (as of 2026-11-28): 3 open loan(s) evaluated, 2 overdue (1 newly), 1 cured.',
    )
    expect(fake.rpc).toHaveBeenCalledWith('run_overdue_evaluation')
    // The list is refreshed afterwards.
    await waitFor(() => expect(fake.order).toHaveBeenCalledTimes(2))
  })

  it('shows the database error when the check is refused', async () => {
    renderAt('/admin/loans', fakeClient({ runError: true }))
    await screen.findByText('LN-000002')
    fireEvent.click(screen.getByRole('button', { name: RUN_OVERDUE_LABEL }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The overdue check failed: only administrators can run the overdue check',
    )
  })
})

describe('member portal (S25)', () => {
  it('shows an overdue notice per overdue loan with the amount needed to become current', async () => {
    renderAt('/portal/loans')
    expect(await screen.findByText('LN-000002')).toBeInTheDocument()
    const notice = screen.getByTestId('overdue-notice-LN-000002')
    expect(notice).toHaveTextContent('LN-000002 is overdue')
    expect(notice).toHaveTextContent('Pay at least ₱324.19 of interest to become current.')
    expect(screen.getByTestId('overdue-notice-LN-000003')).toHaveTextContent(
      'Pay the full balance to become current',
    )
    expect(screen.queryByTestId('overdue-notice-LN-000001')).not.toBeInTheDocument()
    expect(within(rowOf('LN-000002')).getByText('Overdue')).toHaveAttribute(
      'title',
      expect.stringContaining('Missed reminder #1'),
    )
    // Members have no "run" button.
    expect(screen.queryByRole('button', { name: RUN_OVERDUE_LABEL })).not.toBeInTheDocument()
  })

  it('shows no notice when nothing is overdue', async () => {
    const fake = fakeClient()
    fake.order.mockResolvedValueOnce({ data: [released], error: null })
    renderAt('/portal/loans', fake)
    expect(await screen.findByText('LN-000001')).toBeInTheDocument()
    expect(screen.queryByText(/is overdue/)).not.toBeInTheDocument()
  })
})
