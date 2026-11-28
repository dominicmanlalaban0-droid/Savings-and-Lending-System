import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { AppRoutes } from '@/app/router'
import { centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  CONTRIBUTION_DETAIL_COLUMNS,
  toContribution,
  type ContributionDetailRow,
} from '@/features/contributions/contributions'
import {
  MEMBER_TOTALS_COLUMNS,
  totalsOf,
  type MemberTotalsRow,
} from '@/features/contributions/summaries'
import { toSubmission, type SubmissionRow } from '@/features/payments/payments'
import {
  LOAN_BALANCE_COLUMNS,
  type LoanBalanceRow,
  type LoanQuoteRow,
} from '@/features/loans/balances'
import type { LoanDetailRow } from '@/features/loans/loans'
import { NEXT_PAYMENT_LOAD_FAILED } from '@/features/loans/views'
import { MyContributionsPage, PENDING_LABEL } from './MyContributionsPage'
import { MyProfilePage } from './MyProfilePage'
import { PortalDashboardPage } from './PortalDashboardPage'
import {
  CONTRIBUTIONS_NOTE,
  fetchMyMember,
  LOAN_TOTALS_NOTE,
  NEXT_PAYMENT_CARD_NOTE,
  MY_LOAN_TOTALS_LOAD_FAILED,
  MY_MEMBER_COLUMNS,
  MY_MEMBER_LOAD_FAILED,
  MY_MEMBER_NOT_LINKED,
  MY_TOTALS_LOAD_FAILED,
  myMemberQueryKey,
  PLACEHOLDER_PORTAL_SUMMARY,
  splitOwnContributions,
  TRANSACTIONS_NOTE,
  type MyMember,
  type PortalSummary,
} from './portal'

const ME: MyMember = {
  id: '0a8c5a52-6a37-4d3e-9a43-0d2a1d8f9c01',
  member_code: 'M-000007',
  full_name: 'Fake Portal Member',
  contact_number: '0917 555 0101',
  email: 'fake.portal@example.test',
  date_joined: '2026-01-15',
  status: 'active',
}

type ProfileRow = { member_id: string | null; member: MyMember | null }

const MY_TOTALS: MemberTotalsRow = {
  member_id: ME.id,
  member_code: ME.member_code,
  member_name: ME.full_name,
  total_contributions_centavos: '150000',
  total_withdrawals_centavos: '25050',
  total_savings_centavos: '124950',
  verified_count: 3,
  pending_count: 0,
}

const DETAIL: ContributionDetailRow = {
  id: 'c-1',
  contribution_code: 'CT-000011',
  member_id: ME.id,
  member_code: ME.member_code,
  member_name: ME.full_name,
  txn_date: '2026-02-01',
  amount_centavos: '100000',
  kind: 'contribution',
  payment_method: 'cash',
  account_id: 'a-1',
  // RLS hides financial_accounts from members, so the joined name is null.
  account_name: null,
  reference_no: 'OR-1',
  status: 'verified',
  verified_by: 'u-admin',
  verified_at: '2026-02-01T00:00:00Z',
  remarks: null,
  ledger_txn_code: null,
}

const MY_DETAILS: ContributionDetailRow[] = [
  DETAIL,
  {
    ...DETAIL,
    id: 'c-2',
    contribution_code: 'CT-000012',
    txn_date: '2026-03-05',
    amount_centavos: '50000',
  },
  {
    ...DETAIL,
    id: 'c-3',
    contribution_code: 'CT-000013',
    txn_date: '2026-04-10',
    amount_centavos: '25050',
    kind: 'withdrawal',
  },
  {
    ...DETAIL,
    id: 'c-4',
    contribution_code: 'CT-000014',
    txn_date: '2026-04-11',
    amount_centavos: '88800',
    status: 'rejected',
  },
]

const SUBMISSION: SubmissionRow = {
  id: 's-1',
  submission_code: 'PS-000021',
  amount_centavos: '77700',
  paid_on: '2026-05-02',
  payment_method: 'e_wallet',
  reference_no: 'GC-9',
  member_note: null,
  receipt_path: null,
  status: 'pending',
  review_remarks: null,
  submitted_at: '2026-05-02T01:00:00Z',
}

const MY_SUBMISSIONS: SubmissionRow[] = [
  SUBMISSION,
  {
    ...SUBMISSION,
    id: 's-2',
    submission_code: 'PS-000022',
    amount_centavos: '33300',
    status: 'verified',
  },
  {
    ...SUBMISSION,
    id: 's-3',
    submission_code: 'PS-000023',
    amount_centavos: '44400',
    status: 'rejected',
  },
]

/** Two own open loans (S24): balances from loan_balances, today's quote from loan_quote(). */
const BALANCE: LoanBalanceRow = {
  loan_id: 'l-1',
  loan_code: 'LN-000001',
  member_id: ME.id,
  status: 'partially_paid',
  loan_date: '2026-01-15',
  principal_centavos: '1000000',
  principal_paid_centavos: '147581',
  interest_posted_centavos: '52419',
  interest_paid_centavos: '52419',
  principal_outstanding_centavos: '852419',
  unpaid_interest_posted_centavos: '0',
  last_posted_on: '2026-02-15',
  total_paid_centavos: '200000',
  repayment_count: 1,
}
const BALANCE_2: LoanBalanceRow = {
  ...BALANCE,
  loan_id: 'l-2',
  loan_code: 'LN-000002',
  status: 'active',
  principal_centavos: '500000',
  principal_paid_centavos: '0',
  interest_posted_centavos: '24944',
  interest_paid_centavos: '10000',
  principal_outstanding_centavos: '500000',
  unpaid_interest_posted_centavos: '14944',
  total_paid_centavos: '10000',
}
const QUOTES: Record<string, LoanQuoteRow> = {
  'l-1': {
    loan_id: 'l-1',
    as_of: '2026-03-01',
    last_posted_on: '2026-02-15',
    days: 14,
    principal_outstanding_centavos: '852419',
    unpaid_interest_posted_centavos: '0',
    interest_accrued_since_last_posting_centavos: '21311',
    unpaid_interest_total_centavos: '21311',
    payoff_centavos: '873730',
  },
  'l-2': {
    loan_id: 'l-2',
    as_of: '2026-03-01',
    last_posted_on: '2026-02-15',
    days: 14,
    principal_outstanding_centavos: '500000',
    unpaid_interest_posted_centavos: '14944',
    interest_accrued_since_last_posting_centavos: '12500',
    unpaid_interest_total_centavos: '27444',
    payoff_centavos: '527444',
  },
}

/** Mocked client for the portal queries (table-aware); records every builder call. */
function fakePortalClient(
  opts: {
    row?: ProfileRow | null
    error?: { message: string } | null
    totals?: MemberTotalsRow | null
    totalsError?: { message: string } | null
    details?: ContributionDetailRow[]
    submissions?: SubmissionRow[]
    loanBalances?: LoanBalanceRow[]
    loanBalancesError?: { message: string } | null
    /** S26: own loans (loan_details) for the Next Payment Due card. */
    loanDetails?: LoanDetailRow[]
    loanDetailsError?: { message: string } | null
  } = {},
) {
  const row = opts.row === undefined ? { member_id: ME.id, member: ME } : opts.row
  const totals = opts.totals === undefined ? MY_TOTALS : opts.totals
  const eq = vi.fn()
  const filter = vi.fn()
  const match = vi.fn()
  const maybeSingle = vi.fn(async () => ({ data: row, error: opts.error ?? null }))
  const select = vi.fn(() => ({ maybeSingle, eq, filter, match }))
  const totalsMaybeSingle = vi.fn(async () =>
    opts.totalsError ? { data: null, error: opts.totalsError } : { data: totals, error: null },
  )
  const totalsSelect = vi.fn(() => ({ maybeSingle: totalsMaybeSingle, eq, filter, match }))
  const detailsSelect = vi.fn(() => ({
    order: async () => ({ data: opts.details ?? MY_DETAILS, error: null }),
    eq,
    filter,
    match,
  }))
  const submissionsSelect = vi.fn(() => ({
    order: async () => ({ data: opts.submissions ?? MY_SUBMISSIONS, error: null }),
    eq,
    filter,
    match,
  }))
  const balancesIn = vi.fn(async () =>
    opts.loanBalancesError
      ? { data: null, error: opts.loanBalancesError }
      : { data: opts.loanBalances ?? [], error: null },
  )
  const balancesSelect = vi.fn(() => ({ in: balancesIn, eq, filter, match }))
  const rpc = vi.fn((_fn: string, args: { p_loan_id: string; p_as_of?: string }) => ({
    select: async () => ({
      data: [{ ...QUOTES[args.p_loan_id], ...(args.p_as_of ? { as_of: args.p_as_of } : {}) }],
      error: null,
    }),
  }))
  const detailsOrder = vi.fn(async () =>
    opts.loanDetailsError
      ? { data: null, error: opts.loanDetailsError }
      : { data: opts.loanDetails ?? [], error: null },
  )
  const update = vi.fn()
  const del = vi.fn()
  const from = vi.fn((table: string) => {
    if (table === 'loan_balances') return { select: balancesSelect }
    if (table === 'loan_details') return { select: () => ({ order: detailsOrder }) }
    if (table === 'member_contribution_totals') return { select: totalsSelect }
    if (table === 'contribution_details') return { select: detailsSelect }
    if (table === 'contribution_payment_submissions') return { select: submissionsSelect }
    return { select, update, delete: del }
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return {
    from,
    rpc,
    balancesSelect,
    balancesIn,
    select,
    maybeSingle,
    eq,
    filter,
    match,
    update,
    del,
    totalsSelect,
    totalsMaybeSingle,
    detailsSelect,
    submissionsSelect,
    client,
  }
}

function authValue(userId = 'user-1'): AuthContextValue {
  return {
    session: { user: { id: userId, email: 'fake.portal@example.test' } } as Session,
    profile: { id: userId, role: 'member', must_change_password: false, member_id: ME.id },
    role: 'member',
    loading: false,
    signIn: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {}),
    changePassword: vi.fn(async () => ({ error: null })),
  }
}

function renderWith(ui: React.ReactNode, auth: AuthContextValue = authValue()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={auth}>
        <MemoryRouter>{ui}</MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

const SECTION5_CARDS = [
  'Total Contributions',
  'Total Savings',
  'Active Loans',
  'Outstanding Principal',
  'Outstanding Interest',
  'Next Payment Due',
] as const

const card = (label: string) =>
  screen.getByRole('heading', { level: 3, name: label }).closest('section') as HTMLElement

/* ---------------------------------------------------------------------------------------------- */

describe('fetchMyMember', () => {
  it('reads profiles → members with no client-side id filter (RLS isolates the rows)', async () => {
    const fake = fakePortalClient()
    await expect(fetchMyMember(fake.client)).resolves.toEqual(ME)
    expect(fake.from).toHaveBeenCalledTimes(1)
    expect(fake.from).toHaveBeenCalledWith('profiles')
    expect(fake.select).toHaveBeenCalledWith(
      `member_id, member:members!profiles_member_id_fkey(${MY_MEMBER_COLUMNS})`,
    )
    expect(fake.maybeSingle).toHaveBeenCalledTimes(1)
    expect(fake.eq).not.toHaveBeenCalled()
    expect(fake.filter).not.toHaveBeenCalled()
    expect(fake.match).not.toHaveBeenCalled()
  })

  it('never selects the admin notes column or any address', () => {
    expect(MY_MEMBER_COLUMNS.split(',').map((c) => c.trim())).toEqual([
      'id',
      'member_code',
      'full_name',
      'contact_number',
      'email',
      'date_joined',
      'status',
    ])
    expect(MY_MEMBER_COLUMNS).not.toMatch(/notes|address/i)
  })

  it('returns null when the account is not linked to a member', async () => {
    await expect(
      fetchMyMember(fakePortalClient({ row: { member_id: null, member: null } }).client),
    ).resolves.toBeNull()
    await expect(fetchMyMember(fakePortalClient({ row: null }).client)).resolves.toBeNull()
  })

  it('throws on a query error (e.g. more than one row — fails closed)', async () => {
    const fake = fakePortalClient({
      error: { message: 'JSON object requested, multiple (or no) rows returned' },
    })
    await expect(fetchMyMember(fake.client)).rejects.toThrow(/multiple/)
  })

  it('cache key is scoped to the signed-in user', () => {
    expect(myMemberQueryKey('user-a')).not.toEqual(myMemberQueryKey('user-b'))
  })
})

describe('PortalDashboardPage', () => {
  it('renders every spec §5 card: real verified totals, real loan totals and notes', async () => {
    const fake = fakePortalClient()
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)

    for (const label of SECTION5_CARDS) expect(card(label)).toBeInTheDocument()
    expect(await within(card('Total Contributions')).findByText('₱1,500.00')).toBeInTheDocument()
    expect(within(card('Total Contributions')).getByText(CONTRIBUTIONS_NOTE)).toBeInTheDocument()
    // D9: savings = contributions − withdrawals, straight from the view.
    expect(within(card('Total Savings')).getByText('₱1,249.50')).toBeInTheDocument()
    expect(within(card('Total Savings')).getByText(CONTRIBUTIONS_NOTE)).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('member_contribution_totals')
    expect(fake.totalsSelect).toHaveBeenCalledWith(MEMBER_TOTALS_COLUMNS)
    expect(await within(card('Active Loans')).findByText('0')).toBeInTheDocument()
    for (const label of ['Active Loans', 'Outstanding Principal', 'Outstanding Interest']) {
      expect(within(card(label)).getByText(LOAN_TOTALS_NOTE)).toBeInTheDocument()
    }
    expect(within(card('Outstanding Principal')).getByText('₱0.00')).toBeInTheDocument()
    expect(within(card('Outstanding Interest')).getByText('₱0.00')).toBeInTheDocument()
    expect(await within(card('Next Payment Due')).findByText('None')).toBeInTheDocument()
    expect(within(card('Next Payment Due')).getByText(NEXT_PAYMENT_CARD_NOTE)).toBeInTheDocument()

    expect(screen.getByRole('heading', { name: 'Recent Transactions' })).toBeInTheDocument()
    expect(screen.getByText(TRANSACTIONS_NOTE)).toBeInTheDocument()
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument()
    expect(await screen.findByText('Welcome, Fake Portal Member')).toBeInTheDocument()
  })

  it('greets the member by name with their Member ID', async () => {
    const fake = fakePortalClient()
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    const greeting = await screen.findByTestId('portal-greeting')
    expect(greeting).toHaveTextContent('Welcome, Fake Portal Member')
    expect(greeting).toHaveTextContent('Member ID M-000007')
    expect(screen.getByRole('heading', { level: 1, name: 'Member portal' })).toBeInTheDocument()
  })

  it('dashboard totals send no id filter (RLS isolates the row)', async () => {
    const fake = fakePortalClient()
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    await within(card('Total Contributions')).findByText('₱1,500.00')
    expect(fake.totalsMaybeSingle).toHaveBeenCalledTimes(1)
    expect(fake.eq).not.toHaveBeenCalled()
    expect(fake.filter).not.toHaveBeenCalled()
  })

  it('dashboard totals: zero when there is no totals row, "—" with an alert on error', async () => {
    const none = fakePortalClient({ totals: null })
    const { unmount } = renderWith(<PortalDashboardPage getClient={async () => none.client} />)
    await waitFor(() =>
      expect(within(card('Total Contributions')).getByText('₱0.00')).toBeInTheDocument(),
    )
    unmount()
    const failing = fakePortalClient({ totalsError: { message: 'boom' } })
    renderWith(<PortalDashboardPage getClient={async () => failing.client} />)
    expect(await screen.findByText(MY_TOTALS_LOAD_FAILED)).toBeInTheDocument()
    expect(within(card('Total Contributions')).getByText('—')).toBeInTheDocument()
    expect(within(card('Total Savings')).getByText('—')).toBeInTheDocument()
  })

  it('placeholder summary is empty (transactions arrive with S33)', () => {
    expect(PLACEHOLDER_PORTAL_SUMMARY).toEqual({ recentTransactions: [] })
  })

  it('loan cards are real (S24): own open loans, remaining principal, interest due today', async () => {
    const fake = fakePortalClient({ loanBalances: [BALANCE, BALANCE_2] })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    expect(await within(card('Active Loans')).findByText('2')).toBeInTheDocument()
    // 8,524.19 + 5,000.00
    expect(within(card('Outstanding Principal')).getByText('₱13,524.19')).toBeInTheDocument()
    // (0 + 213.11) + (149.44 + 125.00): paid interest (524.19 and 100.00) is never included.
    expect(within(card('Outstanding Interest')).getByText('₱487.55')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('loan_balances')
    expect(fake.balancesSelect).toHaveBeenCalledWith(LOAN_BALANCE_COLUMNS)
    expect(fake.balancesIn).toHaveBeenCalledWith('status', ['active', 'partially_paid', 'overdue'])
    // One server quote per open loan, as of the server's today (no client date, no member id).
    expect(fake.rpc).toHaveBeenCalledTimes(2)
    expect(fake.rpc).toHaveBeenCalledWith('loan_quote', { p_loan_id: 'l-1' })
    expect(fake.rpc).toHaveBeenCalledWith('loan_quote', { p_loan_id: 'l-2' })
    expect(fake.eq).not.toHaveBeenCalled()
  })

  it('loan cards show "—" with an alert when the balances cannot be loaded', async () => {
    const fake = fakePortalClient({ loanBalancesError: { message: 'boom' } })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    expect(await screen.findByText(MY_LOAN_TOTALS_LOAD_FAILED)).toBeInTheDocument()
    for (const label of ['Active Loans', 'Outstanding Principal', 'Outstanding Interest']) {
      expect(within(card(label)).getByText('—')).toBeInTheDocument()
    }
  })

  it('refuses inconsistent balances instead of showing wrong money', async () => {
    const fake = fakePortalClient({
      loanBalances: [{ ...BALANCE, principal_outstanding_centavos: '852420' }],
    })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    expect(await screen.findByText(MY_LOAN_TOTALS_LOAD_FAILED)).toBeInTheDocument()
    expect(within(card('Outstanding Principal')).getByText('—')).toBeInTheDocument()
  })

  it('formats typed Centavos / ISO date figures when a summary is supplied', async () => {
    const summary: PortalSummary = {
      recentTransactions: [
        { id: 't1', date: '2026-11-20', description: 'Contribution', amount: centavos(500_00) },
      ],
    }
    const fake = fakePortalClient()
    renderWith(<PortalDashboardPage getClient={async () => fake.client} summary={summary} />)
    const list = screen.getByRole('list', { name: 'Recent transactions list' })
    expect(within(list).getByText('Contribution')).toBeInTheDocument()
    expect(within(list).getByText('₱500.00')).toBeInTheDocument()
    expect(screen.queryByText('No transactions yet.')).not.toBeInTheDocument()
    await screen.findByTestId('portal-greeting')
  })

  it('shows a message when the account has no linked member', async () => {
    const fake = fakePortalClient({ row: { member_id: null, member: null } })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    expect(await screen.findByText(MY_MEMBER_NOT_LINKED)).toBeInTheDocument()
  })

  it('shows an error when the member cannot be loaded', async () => {
    const fake = fakePortalClient({ error: { message: 'boom' } })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} />)
    expect(await screen.findByText(MY_MEMBER_LOAD_FAILED)).toBeInTheDocument()
  })
})

/* ---------------------------------------------------------------------------------------------- */
/* S26 · Next Payment Due card                                                                     */
/* ---------------------------------------------------------------------------------------------- */

const OWN_LOAN: LoanDetailRow = {
  id: 'l-1',
  loan_code: 'LN-000001',
  application_code: 'LA-000001',
  member_id: ME.id,
  member_code: ME.member_code,
  borrower_name: ME.full_name,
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
}

describe('PortalDashboardPage · Next Payment Due (S26)', () => {
  it('is real: next reminder date ≥ today with the interest needed to be current (server quote)', async () => {
    const fake = fakePortalClient({ loanDetails: [OWN_LOAN] })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} today="2026-03-01" />)
    expect(await within(card('Next Payment Due')).findByText('Mar 15, 2026')).toBeInTheDocument()
    // Quote l-1 as of the reminder date: unpaid interest total ₱213.11 (never paid interest).
    expect(
      within(card('Next Payment Due')).getByText(/₱213\.11 · LN-000001 · Interest needed/),
    ).toBeInTheDocument()
    expect(fake.rpc).toHaveBeenCalledWith('loan_quote', { p_loan_id: 'l-1', p_as_of: '2026-03-15' })
  })

  it('an overdue loan is due now, with the D19 shortfall', async () => {
    const overdue: LoanDetailRow = {
      ...OWN_LOAN,
      status: 'overdue',
      overdue_reason: 'missed_reminder',
      overdue_reminder_no: 1,
      overdue_reminder_due_date: '2026-02-15',
      overdue_grace_ends_on: '2026-02-20',
      overdue_interest_shortfall_centavos: '32419',
      overdue_balance_centavos: '1032419',
      overdue_evaluated_on: '2026-02-21',
    }
    const fake = fakePortalClient({ loanDetails: [{ ...OWN_LOAN, id: 'l-2' }, overdue] })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} today="2026-03-01" />)
    expect(await within(card('Next Payment Due')).findByText('Now (overdue)')).toBeInTheDocument()
    expect(within(card('Next Payment Due')).getByText(/₱324\.19 · LN-000001/)).toBeInTheDocument()
  })

  it('"None" when no loan is open (fully paid / pending)', async () => {
    const fake = fakePortalClient({
      loanDetails: [
        { ...OWN_LOAN, status: 'fully_paid' },
        { ...OWN_LOAN, id: 'l-9', status: 'pending', principal_centavos: null },
      ],
    })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} today="2026-03-01" />)
    expect(await within(card('Next Payment Due')).findByText('None')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()
  })

  it('"—" with an alert when the loans cannot be loaded', async () => {
    const fake = fakePortalClient({ loanDetailsError: { message: 'boom' } })
    renderWith(<PortalDashboardPage getClient={async () => fake.client} today="2026-03-01" />)
    expect(await screen.findByText(NEXT_PAYMENT_LOAD_FAILED)).toBeInTheDocument()
    expect(within(card('Next Payment Due')).getByText('—')).toBeInTheDocument()
  })
})

describe('splitOwnContributions (S17)', () => {
  it('verified rows form the history; pending rows are separate and never in totals', () => {
    const contributions = [
      ...MY_DETAILS,
      {
        ...DETAIL,
        id: 'c-5',
        contribution_code: 'CT-000015',
        txn_date: '2026-06-01',
        amount_centavos: '99900',
        status: 'pending' as const,
      },
    ].map(toContribution)
    const submissions = MY_SUBMISSIONS.map(toSubmission)
    const { history, pending } = splitOwnContributions(contributions, submissions)

    expect(history.map((c) => c.code)).toEqual(['CT-000011', 'CT-000012', 'CT-000013'])
    expect(pending.map((p) => [p.code, p.amount, p.source])).toEqual([
      ['CT-000015', 99900, 'contribution'],
      ['PS-000021', 77700, 'submission'],
    ])
    // The official figure from the verified history excludes every pending/rejected amount.
    expect(totalsOf(history)).toEqual({
      totalContributions: 150000n,
      totalWithdrawals: 25050n,
      totalSavings: 124950n,
    })
    expect(totalsOf(contributions)).toEqual(totalsOf(history))
  })
})

describe('MyContributionsPage', () => {
  it('shows own verified history, view totals and pending confirmations separately', async () => {
    const fake = fakePortalClient()
    renderWith(<MyContributionsPage getClient={async () => fake.client} />)

    expect(await screen.findByText('CT-000011')).toBeInTheDocument()
    expect(fake.detailsSelect).toHaveBeenCalledWith(CONTRIBUTION_DETAIL_COLUMNS)
    expect(fake.eq).not.toHaveBeenCalled()
    expect(fake.filter).not.toHaveBeenCalled()

    // Totals come from member_contribution_totals (verified only).
    expect(await within(card('Total Contributions')).findByText('₱1,500.00')).toBeInTheDocument()
    expect(within(card('Savings Withdrawals')).getByText('₱250.50')).toBeInTheDocument()
    expect(within(card('Total Savings')).getByText('₱1,249.50')).toBeInTheDocument()

    const history = screen.getByRole('table', { name: 'My verified contributions' })
    for (const header of ['Date', 'Transaction ID', 'Amount', 'Method', 'Type']) {
      expect(
        within(history).getByRole('columnheader', { name: new RegExp(header) }),
      ).toBeInTheDocument()
    }
    // Fund location names are hidden from members by RLS → the column is omitted.
    expect(
      within(history).queryByRole('columnheader', { name: /Fund location/ }),
    ).not.toBeInTheDocument()
    const withdrawal = within(history).getByText('CT-000013').closest('tr')!
    expect(within(withdrawal).getByText('-₱250.50')).toBeInTheDocument()
    expect(within(withdrawal).getByText('Savings withdrawal')).toBeInTheDocument()
    expect(within(history).getByText('Feb 1, 2026')).toBeInTheDocument()
    // Rejected contributions are not part of the history.
    expect(screen.queryByText('CT-000014')).not.toBeInTheDocument()

    const pendingList = await screen.findByRole('list', { name: 'Pending confirmations list' })
    const items = within(pendingList).getAllByRole('listitem')
    expect(items).toHaveLength(1)
    expect(items[0]).toHaveTextContent('PS-000021')
    expect(items[0]).toHaveTextContent('₱777.00')
    expect(items[0]).toHaveTextContent(PENDING_LABEL)
    expect(within(history).queryByText('PS-000021')).not.toBeInTheDocument()
    // Verified / rejected submissions are not listed as pending.
    expect(screen.queryByText('PS-000022')).not.toBeInTheDocument()
    expect(screen.queryByText('PS-000023')).not.toBeInTheDocument()
    // Pending amounts never leak into the totals cards.
    expect(card('Total Contributions')).not.toHaveTextContent('₱777.00')
  })

  it('shows the fund location column when names are visible', async () => {
    const fake = fakePortalClient({
      details: [{ ...DETAIL, account_name: 'Cash on Hand' }],
      submissions: [],
    })
    renderWith(<MyContributionsPage getClient={async () => fake.client} />)
    const history = await screen.findByRole('table', { name: 'My verified contributions' })
    expect(await within(history).findByText('Cash on Hand')).toBeInTheDocument()
    expect(within(history).getByRole('columnheader', { name: /Fund location/ })).toBeInTheDocument()
    expect(await screen.findByText('No pending payment confirmations.')).toBeInTheDocument()
  })
})

describe('MyProfilePage', () => {
  it('shows the member’s own details read-only', async () => {
    const fake = fakePortalClient()
    renderWith(<MyProfilePage getClient={async () => fake.client} />)

    expect(await screen.findByText('M-000007')).toBeInTheDocument()
    const details = screen.getByRole('region', { name: 'Member details' })
    const value = (label: string) =>
      within(details).getByText(label).nextElementSibling?.textContent ?? ''
    expect(value('Member ID')).toBe('M-000007')
    expect(value('Full name')).toBe('Fake Portal Member')
    expect(value('Contact number')).toBe('0917 555 0101')
    expect(value('Email')).toBe('fake.portal@example.test')
    expect(value('Date joined')).toBe('Jan 15, 2026')
    expect(value('Status')).toMatch(/active/i)
    expect(fake.from).toHaveBeenCalledWith('profiles')
    expect(fake.eq).not.toHaveBeenCalled()
  })

  it('has no edit/delete controls, no inputs, no address and no notes', async () => {
    const fake = fakePortalClient()
    const { container } = renderWith(<MyProfilePage getClient={async () => fake.client} />)
    await screen.findByText('M-000007')

    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryByRole('link', { name: /edit|delete/i })).not.toBeInTheDocument()
    expect(container.querySelectorAll('input, textarea, select, form')).toHaveLength(0)
    expect(screen.queryByText(/edit|delete|remove/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/address/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/notes/i)).not.toBeInTheDocument()
    expect(fake.update).not.toHaveBeenCalled()
    expect(fake.del).not.toHaveBeenCalled()
  })

  it('shows placeholders for missing optional contact details', async () => {
    const fake = fakePortalClient({
      row: { member_id: ME.id, member: { ...ME, contact_number: null, email: null } },
    })
    renderWith(<MyProfilePage getClient={async () => fake.client} />)
    await screen.findByText('M-000007')
    const details = screen.getByRole('region', { name: 'Member details' })
    expect(within(details).getByText('Contact number').nextElementSibling).toHaveTextContent('—')
    expect(within(details).getByText('Email').nextElementSibling).toHaveTextContent('—')
  })

  it('shows a message when not linked / on error', async () => {
    const notLinked = fakePortalClient({ row: { member_id: null, member: null } })
    const { unmount } = renderWith(<MyProfilePage getClient={async () => notLinked.client} />)
    expect(await screen.findByText(MY_MEMBER_NOT_LINKED)).toBeInTheDocument()
    unmount()
    const failing = fakePortalClient({ error: { message: 'boom' } })
    renderWith(<MyProfilePage getClient={async () => failing.client} />)
    expect(await screen.findByText(MY_MEMBER_LOAD_FAILED)).toBeInTheDocument()
  })
})

/* ---------------------------------------------------------------------------------------------- */

const routed = vi.hoisted(() => ({ client: null as unknown }))
vi.mock('@/lib/supabase', () => ({
  get supabase() {
    return routed.client
  },
}))

describe('portal routes', () => {
  function renderRoute(path: string) {
    const fake = fakePortalClient()
    routed.client = fake.client
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue()}>
          <MemoryRouter initialEntries={[path]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    )
    return fake
  }

  it('/portal renders the member dashboard (default client, RLS-scoped query)', async () => {
    const fake = renderRoute('/portal')
    expect(await screen.findByText('Welcome, Fake Portal Member')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('profiles')
    expect(fake.eq).not.toHaveBeenCalled()
  })

  it('/portal/profile renders My profile (not "Coming soon") and the nav links to it', async () => {
    renderRoute('/portal/profile')
    expect(await screen.findByRole('heading', { level: 1, name: 'My profile' })).toBeInTheDocument()
    expect(await screen.findByText('Fake Portal Member')).toBeInTheDocument()
    expect(screen.queryByText('Coming soon')).not.toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(within(nav).getByRole('link', { name: 'Profile' })).toHaveAttribute(
      'href',
      '/portal/profile',
    )
  })

  it('/portal/contributions renders My contributions (not "Coming soon")', async () => {
    // Data rendering is covered by the MyContributionsPage tests above (explicit getClient).
    renderRoute('/portal/contributions')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'My contributions' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pending confirmations' })).toBeInTheDocument()
    expect(screen.queryByText('Coming soon')).not.toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(within(nav).getByRole('link', { name: 'Contributions' })).toHaveAttribute(
      'href',
      '/portal/contributions',
    )
  })
})
