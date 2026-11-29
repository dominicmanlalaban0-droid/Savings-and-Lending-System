import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { ALLOCATION_COLUMNS, withdrawalSplitText } from '@/features/contributions/summaries'
import { MyContributionsPage } from '@/features/portal/MyContributionsPage'
import { MyProfitSharePage } from '@/features/portal/MyProfitSharePage'
import { toProfitPeriod, type ProfitPeriodRow } from './periods'
import { PostDistributionPanel, ProfitShareSummaryPage } from './PostingViews'
import {
  CREDIT_COLUMNS,
  POSTING_WARNING,
  toCredits,
  weightPercent,
  type CreditRow,
} from './posting'
import type { RunRow } from './shares'

// Figures of supabase/tests/26_profit_share_posting.test.sql (PP-2020, D = 100,001).
const PERIOD: ProfitPeriodRow = {
  id: 'p-20',
  period_code: 'PP-2020',
  name: 'Financial year 2020',
  period_start: '2020-01-01',
  period_end: '2020-12-31',
  cutoff_date: '2020-12-31',
  calculation_date: '2020-12-31',
  status: 'approved',
  basis: 'savings_balance_at_cutoff',
  eligibility_rules: { require_active: true, min_eligible_centavos: 1, joined_before: null },
  computed_net_profit_centavos: '0',
  override_net_profit_centavos: '100001',
  override_reason: 'Fake',
  approved_net_profit_centavos: '100001',
  profit_approved_by: 'u-1',
  profit_approved_at: '2021-01-05T00:00:00Z',
  reserve_mode: 'fixed',
  reserve_value: '0',
  approved_reserve_centavos: '0',
  distributable_profit_centavos: '100001',
  reserve_approved_by: 'u-1',
  reserve_approved_at: '2021-01-05T00:00:00Z',
  created_by: 'u-1',
  created_at: '2021-01-01T00:00:00Z',
}

const RUN: RunRow = {
  id: 'r-1',
  period_id: 'p-20',
  run_no: 1,
  status: 'approved',
  basis: 'savings_balance_at_cutoff',
  basis_days: 1,
  net_profit_centavos: '100001',
  reserve_centavos: '0',
  distributable_centavos: '100001',
  total_eligible: '1000000',
  total_eligible_units: '1000000',
  eligible_count: 3,
  member_count: 6,
  calculated_at: '2021-01-06T00:00:00Z',
  approved_by: 'u-1',
  approved_at: '2021-01-07T00:00:00Z',
  self_approved: true,
  notes: null,
}

const SUMMARY = {
  run_id: 'r-1',
  run_no: 1,
  run_status: 'approved',
  period_id: 'p-20',
  period_code: 'PP-2020',
  period_name: 'Financial year 2020',
  period_start: '2020-01-01',
  period_end: '2020-12-31',
  period_status: 'approved',
  net_profit_centavos: '100001',
  reserve_centavos: '0',
  distributable_centavos: '100001',
  eligible_member_count: 3,
  credited_member_count: 3,
  total_distribution_centavos: '100001',
  total_to_credit_centavos: '100001',
  posted_credit_count: 0,
  posted_credit_total_centavos: '0',
  already_posted: false,
  books_current: true,
  posted_by: null,
  posted_at: null,
  posting_self_approved: false,
  own_credit_centavos: '60001',
}

const credit = (over: Partial<CreditRow>): CreditRow => ({
  id: 'k-x',
  credit_code: 'PSC-000001',
  run_id: 'r-1',
  period_id: 'p-20',
  member_id: 'm-a',
  amount_centavos: '60001',
  posted_on: '2026-11-29',
  posted_at: '2026-11-29T01:00:00Z',
  self_posted: false,
  reverses_credit_id: null,
  reason: null,
  member: { member_code: 'PTA-9800001', full_name: 'Fake Alpha' },
  ...over,
})

const CREDITS: CreditRow[] = [
  credit({ id: 'k-a', self_posted: true }),
  credit({
    id: 'k-b',
    credit_code: 'PSC-000002',
    member_id: 'm-b',
    amount_centavos: '30000',
    member: { member_code: 'PTB-9800002', full_name: 'Fake Bravo' },
  }),
  credit({
    id: 'k-d',
    credit_code: 'PSC-000003',
    member_id: 'm-d',
    amount_centavos: '10000',
    member: { member_code: 'PTD-9800004', full_name: 'Fake Delta' },
  }),
  credit({
    id: 'k-rb',
    credit_code: 'PSC-000004',
    member_id: 'm-b',
    amount_centavos: '30000',
    reverses_credit_id: 'k-b',
    reason: 'Fake correction',
    member: { member_code: 'PTB-9800002', full_name: 'Fake Bravo' },
  }),
]

const MY_ROWS = [
  {
    credit_id: 'k-b',
    credit_code: 'PSC-000002',
    reverses_credit_id: null,
    reason: null,
    amount_centavos: '30000',
    posted_on: '2026-11-29',
    period_code: 'PP-2020',
    period_name: 'Financial year 2020',
    period_start: '2020-01-01',
    period_end: '2020-12-31',
    cutoff_date: '2020-12-31',
    basis: 'savings_balance_at_cutoff',
    net_profit_centavos: '100001',
    reserve_centavos: '0',
    distributable_centavos: '100001',
    total_eligible: '1000000',
    eligible_amount: '300000',
    weight: '0.3',
    raw_share: '30000.3',
    rounding_adjustment_centavos: '0',
    final_share_centavos: '30000',
  },
]

type Result = { data: unknown; error: { message: string } | null }

/** A chainable query stub: every builder method returns itself; awaiting it yields `list`. */
function chain(list: Result, single: Result = { data: null, error: null }) {
  const c: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'in', 'filter', 'match', 'neq']) {
    c[m] = vi.fn(() => c)
  }
  c.maybeSingle = vi.fn(async () => single)
  c.then = (resolve: (r: Result) => unknown) => Promise.resolve(list).then(resolve)
  return c
}

function fakeClient(
  opts: {
    period?: ProfitPeriodRow
    runs?: RunRow[]
    summary?: typeof SUMMARY
    credits?: CreditRow[]
    rpcError?: string
    totals?: Record<string, unknown>
    details?: Record<string, unknown>[]
    allocations?: Record<string, unknown>[]
  } = {},
) {
  const tables: Record<string, ReturnType<typeof chain>> = {
    profit_share_runs: chain({ data: opts.runs ?? [RUN], error: null }),
    profit_sharing_periods: chain(
      { data: [], error: null },
      { data: opts.period ?? PERIOD, error: null },
    ),
    profit_share_credits: chain({ data: opts.credits ?? CREDITS, error: null }),
    contribution_details: chain({ data: opts.details ?? [], error: null }),
    withdrawal_allocations: chain({ data: opts.allocations ?? [], error: null }),
    member_contribution_totals: chain(
      { data: [], error: null },
      { data: opts.totals ?? null, error: null },
    ),
  }
  const from = vi.fn((t: string) => tables[t] ?? chain({ data: [], error: null }))
  const rpc = vi.fn(async (fn: string) => {
    if (opts.rpcError) return { data: null, error: { message: opts.rpcError } }
    if (fn === 'profit_share_posting_summary')
      return { data: [opts.summary ?? SUMMARY], error: null }
    if (fn === 'post_profit_share_distribution')
      return {
        data: [
          {
            run_id: 'r-1',
            period_id: 'p-20',
            period_code: 'PP-2020',
            status: 'posted',
            already_posted: false,
            credit_count: 3,
            total_credited_centavos: '100001',
            posted_by: 'u-1',
            posted_at: '2026-11-29T01:00:00Z',
            posting_self_approved: true,
          },
        ],
        error: null,
      }
    if (fn === 'my_profit_share_credits') return { data: MY_ROWS, error: null }
    if (fn === 'supersede_approved_profit_share_run') return { data: true, error: null }
    if (fn === 'reverse_profit_share_credit') return { data: 'k-new', error: null }
    return { data: null, error: null }
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { from, rpc, tables, getClient: async () => client }
}

const AUTH: AuthContextValue = {
  session: { user: { id: 'user-b', email: 'fake.b@example.test' } } as Session,
  profile: { id: 'user-b', role: 'member', must_change_password: false, member_id: 'm-b' },
  role: 'member',
  loading: false,
  signIn: vi.fn(async () => ({ error: null })),
  signOut: vi.fn(async () => {}),
  changePassword: vi.fn(async () => ({ error: null })),
}

function renderUi(ui: React.ReactNode, path = '/') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <AuthContext.Provider value={AUTH}>
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

function renderPanel(fake = fakeClient(), row: ProfitPeriodRow = PERIOD) {
  renderUi(<PostDistributionPanel period={toProfitPeriod(row)} getClient={fake.getClient} />)
  return fake
}

describe('withdrawalSplitText (D25)', () => {
  it('a reversal restores exactly the parts of its original; other rows show nothing', () => {
    const a = new Map([
      [
        'w-1',
        {
          contributionId: 'w-1',
          fromCredits: 50000n,
          fromOther: 0n,
          fromEligible: 30000n,
          creditsAfter: 0n,
          eligibleAfter: 970000n,
          totalAfter: 970000n,
        },
      ],
    ])
    expect(withdrawalSplitText({ id: 'r-1', kind: 'withdrawal', reversesId: 'w-1' }, a)).toBe(
      'Restores credits ₱500.00 · eligible ₱300.00',
    )
    expect(withdrawalSplitText({ id: 'c-1', kind: 'contribution', reversesId: null }, a)).toBe('')
    expect(
      withdrawalSplitText({ id: 'w-1', kind: 'withdrawal', reversesId: null }, undefined),
    ).toBe('')
  })
})

describe('weightPercent', () => {
  it('formats exact decimal weights as percentages without floats', () => {
    expect(weightPercent('0.3')).toBe('30.0000%')
    expect(weightPercent('0.38833918501968294499414831365')).toBe('38.8339%')
    expect(weightPercent('1')).toBe('100.0000%')
    expect(() => weightPercent('0.3e1')).toThrow()
  })
})

describe('PostDistributionPanel (S33, D24)', () => {
  it('Approved – Ready to Post: confirmation shows the D24 summary, warning and needs the typed code', async () => {
    const fake = renderPanel()
    expect(await screen.findByTestId('post-status')).toHaveTextContent('Approved – Ready to Post')
    expect(fake.rpc).toHaveBeenCalledWith('profit_share_posting_summary', { p_run_id: 'r-1' })
    const post = screen.getByRole('button', { name: 'Post Distribution' })
    expect(post).toBeEnabled()
    fireEvent.click(post)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByTestId('ps-period')).toHaveTextContent(
      'PP-2020 · Financial year 2020',
    )
    expect(within(dialog).getByTestId('ps-distributable')).toHaveTextContent('₱1,000.01')
    expect(within(dialog).getByTestId('ps-eligible')).toHaveTextContent('3')
    expect(within(dialog).getByTestId('ps-distribution')).toHaveTextContent('₱1,000.01')
    expect(within(dialog).getByTestId('ps-reserve')).toHaveTextContent('₱0.00')
    expect(within(dialog).getByTestId('ps-to-credit')).toHaveTextContent('₱1,000.01 to 3 member(s)')
    expect(within(dialog).getByTestId('posting-warning')).toHaveTextContent(POSTING_WARNING)
    expect(within(dialog).getByTestId('posting-warning')).toHaveTextContent(
      'Posting cannot be casually undone',
    )
    expect(within(dialog).getByTestId('self-posting-warning')).toHaveTextContent('₱600.01')
    const submit = within(dialog).getByRole('button', { name: 'Post distribution' })
    expect(submit).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Type PP-2020 to confirm'), {
      target: { value: 'PP-2021' },
    })
    expect(submit).toBeDisabled()
    expect(fake.rpc).not.toHaveBeenCalledWith('post_profit_share_distribution', expect.anything())
    fireEvent.change(within(dialog).getByLabelText('Type PP-2020 to confirm'), {
      target: { value: 'PP-2020' },
    })
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('post_profit_share_distribution', {
        p_run_id: 'r-1',
        p_confirm_code: 'PP-2020',
      }),
    )
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Posted: 3 credit(s) totalling ₱1,000.01.',
    )
  })

  it('is disabled before the final approval (approval and posting are separate)', async () => {
    const fake = renderPanel(fakeClient({ runs: [{ ...RUN, status: 'preliminary' }] }), {
      ...PERIOD,
      status: 'calculated',
    })
    expect(
      await screen.findByText(
        'Approve the final distribution first. Approval never posts anything.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Post Distribution' })).not.toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()
  })

  it('Posted: shows the posted credits, both actions disabled, link to the summary', async () => {
    renderPanel(
      fakeClient({
        runs: [{ ...RUN, status: 'posted' }],
        summary: {
          ...SUMMARY,
          run_status: 'posted',
          already_posted: true,
          books_current: null as unknown as boolean,
          posted_credit_count: 3,
          posted_credit_total_centavos: '100001',
          posting_self_approved: true,
        },
      }),
      { ...PERIOD, status: 'posted' },
    )
    expect(await screen.findByTestId('post-status')).toHaveTextContent('Status: Posted')
    expect(screen.getByRole('note')).toHaveTextContent(
      'Posted: 3 Profit-Sharing Credit(s) totalling ₱1,000.01 · self-posted (D18).',
    )
    expect(screen.getByRole('button', { name: 'Post Distribution' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Withdraw approval & recalculate' })).toBeDisabled()
    expect(screen.getByRole('link', { name: 'View distribution summary' })).toHaveAttribute(
      'href',
      '/admin/profit-sharing/p-20/distribution',
    )
  })

  it('stale books: warns, and the approval can be withdrawn with a reason', async () => {
    const fake = renderPanel(fakeClient({ summary: { ...SUMMARY, books_current: false } }))
    expect(await screen.findByTestId('books-stale')).toHaveTextContent('posting will be refused')
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw approval & recalculate' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw approval' }))
    expect(await within(dialog).findByText('Enter a reason.')).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalledWith(
      'supersede_approved_profit_share_run',
      expect.anything(),
    )
    fireEvent.change(within(dialog).getByLabelText('Reason'), {
      target: { value: '  Fake: late contribution ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw approval' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('supersede_approved_profit_share_run', {
        p_run_id: 'r-1',
        p_reason: 'Fake: late contribution',
      }),
    )
  })
})

describe('ProfitShareSummaryPage (S33)', () => {
  const renderPage = (fake = fakeClient({ runs: [{ ...RUN, status: 'posted' }] })) => {
    renderUi(
      <Routes>
        <Route
          path="/admin/profit-sharing/:id/distribution"
          element={<ProfitShareSummaryPage getClient={fake.getClient} />}
        />
      </Routes>,
      '/admin/profit-sharing/p-20/distribution',
    )
    return fake
  }

  it('lists the credits with signed reversals and reconciled totals', async () => {
    const fake = renderPage()
    const table = await screen.findByRole('table', { name: 'Profit-Sharing Credits' })
    expect(fake.tables.profit_share_credits!.select).toHaveBeenCalledWith(CREDIT_COLUMNS)
    expect(fake.tables.profit_share_credits!.eq).toHaveBeenCalledWith('period_id', 'p-20')
    expect(await within(table).findByTestId('credit-PSC-000001')).toHaveTextContent('₱600.01')
    expect(within(table).getByTestId('credit-PSC-000004')).toHaveTextContent('-₱300.00')
    const reversal = within(table).getByText('PSC-000004').closest('tr')!
    expect(reversal).toHaveTextContent('Profit-Sharing Credit reversal')
    expect(reversal).toHaveTextContent('Reason: Fake correction')
    expect(within(table).getByText('PSC-000001').closest('tr')).toHaveTextContent(
      'Self-posted (D18)',
    )
    expect(await screen.findByTestId('sum-reversed')).toHaveTextContent('₱300.00')
    expect(screen.getByTestId('sum-net')).toHaveTextContent('₱700.01')
    // Reversed originals and reversals cannot be reversed again.
    expect(screen.queryByRole('button', { name: 'Reverse PSC-000002' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reverse PSC-000004' })).not.toBeInTheDocument()
  })

  it('reverses a credit only with a reason', async () => {
    const fake = renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse PSC-000003' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse credit' }))
    expect(await within(dialog).findByText('Enter a reason.')).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Fake fix' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse credit' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('reverse_profit_share_credit', {
        p_credit_id: 'k-d',
        p_reason: 'Fake fix',
      }),
    )
  })

  it('derives "reversed by" from the unique link', () => {
    const rows = toCredits(CREDITS)
    expect(rows.find((c) => c.id === 'k-b')?.reversedById).toBe('k-rb')
    expect(rows.find((c) => c.id === 'k-a')?.reversedById).toBeNull()
  })
})

describe('Member portal profit share (S33, D20/D23)', () => {
  it('My profit share: own credits per year with amount, period, weight and breakdown', async () => {
    const fake = fakeClient()
    renderUi(<MyProfitSharePage getClient={fake.getClient} />)
    expect(await screen.findByRole('heading', { name: 'Financial year 2020' })).toBeInTheDocument()
    // No member id is sent: the RPC filters by the caller.
    expect(fake.rpc).toHaveBeenCalledWith('my_profit_share_credits')
    expect(screen.getByTestId('amount-PSC-000002')).toHaveTextContent('₱300.00')
    expect(screen.getByTestId('year-total-2020')).toHaveTextContent('₱300.00')
    const list = screen.getByRole('list', { name: 'Profit share 2020' })
    expect(list).toHaveTextContent('PP-2020 · Financial year 2020')
    expect(list).toHaveTextContent('weight 30.0000%')
    expect(screen.getByTestId('breakdown-PSC-000002')).toHaveTextContent(
      'Your eligible amount ₱3,000.00 of a total eligible ₱10,000.00 = weight 30.0000%; × distributable ₱1,000.01 (net profit ₱1,000.01 − reserve ₱0.00) = calculated share ₱300.003; rounding adjustment ₱0.00; final share ₱300.00.',
    )
  })

  it('My contributions: separate credits total and credits in the savings history', async () => {
    const fake = fakeClient({
      totals: {
        member_id: 'm-b',
        member_code: 'PTB-9800002',
        member_name: 'Fake Bravo',
        total_contributions_centavos: '300000',
        total_withdrawals_centavos: '0',
        total_savings_centavos: '330000',
        verified_count: 1,
        pending_count: 0,
        total_profit_share_credits_centavos: '30000',
      },
    })
    renderUi(<MyContributionsPage getClient={fake.getClient} />)
    const card = (label: string) =>
      screen.getByRole('heading', { level: 3, name: label }).closest('section') as HTMLElement
    expect(await within(card('Profit-Sharing Credits')).findByText('₱300.00')).toBeInTheDocument()
    expect(within(card('Total Savings')).getByText('₱3,300.00')).toBeInTheDocument()
    expect(within(card('Total Contributions')).getByText('₱3,000.00')).toBeInTheDocument()
    const history = await screen.findByRole('table', { name: 'My profit-sharing credits' })
    const row = (await within(history).findByText('PSC-000002')).closest('tr')!
    expect(row).toHaveTextContent('Profit-Sharing Credit')
    expect(row).toHaveTextContent('PP-2020')
    expect(row).toHaveTextContent('₱300.00')
  })

  it('D25 statement: withdrawal split, remaining component balances and separate totals', async () => {
    const detail = (over: Record<string, unknown>) => ({
      id: 'c-1',
      contribution_code: 'CT-000101',
      member_id: 'm-b',
      member_code: 'PTB-9800002',
      member_name: 'Fake Bravo',
      txn_date: '2026-11-20',
      amount_centavos: '50000',
      kind: 'withdrawal',
      payment_method: 'cash',
      account_id: 'a-1',
      account_name: null,
      reference_no: null,
      status: 'verified',
      verified_by: 'u-1',
      verified_at: '2026-11-20T01:00:00Z',
      remarks: null,
      ledger_txn_code: null,
      reverses_contribution_id: null,
      ...over,
    })
    const fake = fakeClient({
      totals: {
        member_id: 'm-b',
        member_code: 'PTB-9800002',
        member_name: 'Fake Bravo',
        total_contributions_centavos: '1000000',
        total_withdrawals_centavos: '100000',
        total_savings_centavos: '950000',
        verified_count: 3,
        pending_count: 0,
        total_profit_share_credits_centavos: '50000',
        total_adjustments_centavos: '0',
        eligible_balance_centavos: '950000',
        profit_share_credit_balance_centavos: '0',
      },
      details: [
        detail({}),
        detail({ id: 'c-2', contribution_code: 'CT-000102', txn_date: '2026-11-21' }),
      ],
      allocations: [
        {
          contribution_id: 'c-1',
          from_profit_credits_centavos: '50000',
          from_other_noneligible_centavos: '0',
          from_eligible_centavos: '0',
          credits_balance_after: '0',
          eligible_balance_after: '1000000',
          total_savings_after: '1000000',
        },
        {
          contribution_id: 'c-2',
          from_profit_credits_centavos: '0',
          from_other_noneligible_centavos: '0',
          from_eligible_centavos: '50000',
          credits_balance_after: '0',
          eligible_balance_after: '950000',
          total_savings_after: '950000',
        },
      ],
    })
    renderUi(<MyContributionsPage getClient={fake.getClient} />)
    const card = (label: string) =>
      screen.getByRole('heading', { level: 3, name: label }).closest('section') as HTMLElement
    expect(
      await within(card('Eligible Contributions Balance')).findByText('₱9,500.00'),
    ).toBeInTheDocument()
    expect(within(card('Profit-Sharing Credit Balance')).getByText('₱0.00')).toBeInTheDocument()
    expect(within(card('Profit-Sharing Credits')).getByText('₱500.00')).toBeInTheDocument()
    expect(within(card('Savings Withdrawals')).getByText('₱1,000.00')).toBeInTheDocument()
    expect(within(card('Adjustments')).getByText('₱0.00')).toBeInTheDocument()
    expect(within(card('Total Savings')).getByText('₱9,500.00')).toBeInTheDocument()
    const history = screen.getByRole('table', { name: 'My verified contributions' })
    const first = (await within(history).findByText('CT-000101')).closest('tr')!
    await waitFor(() =>
      expect(first).toHaveTextContent(
        'From credits ₱500.00 · eligible ₱0.00 → left: credits ₱0.00 · eligible ₱10,000.00 · total ₱10,000.00',
      ),
    )
    expect(within(history).getByText('CT-000102').closest('tr')).toHaveTextContent(
      'From credits ₱0.00 · eligible ₱500.00 → left: credits ₱0.00 · eligible ₱9,500.00 · total ₱9,500.00',
    )
    expect(fake.tables.withdrawal_allocations!.select).toHaveBeenCalledWith(ALLOCATION_COLUMNS)
    expect(fake.tables.withdrawal_allocations!.eq).not.toHaveBeenCalled()
  })
})
