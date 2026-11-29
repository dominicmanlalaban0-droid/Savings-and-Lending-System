import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { toProfitPeriod, type ProfitPeriodRow } from './periods'
import { ProfitSharePanel } from './ProfitSharePanel'
import { LINE_COLUMNS, RUN_COLUMNS, type LineRow, type RunRow } from './shares'

// The PP-2024 run of supabase/tests/25_profit_calculation.test.sql (contributions in period).
const PERIOD: ProfitPeriodRow = {
  id: 'p-24',
  period_code: 'PP-2024',
  name: 'Financial year 2024',
  period_start: '2024-01-01',
  period_end: '2024-12-31',
  cutoff_date: '2024-12-31',
  calculation_date: '2024-12-31',
  status: 'calculated',
  basis: 'contributions_in_period',
  eligibility_rules: {
    require_active: true,
    min_eligible_centavos: 100000,
    joined_before: '2023-07-01',
  },
  computed_net_profit_centavos: '0',
  override_net_profit_centavos: '125000',
  override_reason: 'Fake',
  approved_net_profit_centavos: '125000',
  profit_approved_by: 'u-1',
  profit_approved_at: '2025-01-05T00:00:00Z',
  reserve_mode: 'percent',
  reserve_value: '20',
  approved_reserve_centavos: '25000',
  distributable_profit_centavos: '100000',
  reserve_approved_by: 'u-1',
  reserve_approved_at: '2025-01-05T00:00:00Z',
  created_by: 'u-1',
  created_at: '2025-01-01T00:00:00Z',
}

const RUN: RunRow = {
  id: 'r-2',
  period_id: 'p-24',
  run_no: 2,
  status: 'preliminary',
  basis: 'contributions_in_period',
  basis_days: 1,
  net_profit_centavos: '125000',
  reserve_centavos: '25000',
  distributable_centavos: '100000',
  total_eligible: '550000',
  total_eligible_units: '550000',
  eligible_count: 3,
  member_count: 5,
  calculated_at: '2025-01-06T00:00:00Z',
  approved_by: null,
  approved_at: null,
  self_approved: false,
  notes: null,
}

const SUPERSEDED: RunRow = { ...RUN, id: 'r-1', run_no: 1, status: 'superseded', notes: 'first' }

const line = (over: Partial<LineRow>): LineRow => ({
  member_id: 'm-x',
  member_code: 'X',
  member_name: 'X',
  date_joined: '2022-01-01',
  status_at_cutoff: 'active',
  eligibility_status: 'eligible',
  ineligibility_reason: null,
  eligible_amount: '0',
  eligible_units: '0',
  weight: '0',
  raw_share: '0',
  floor_share_centavos: '0',
  share_remainder: '0',
  rounding_adjustment_centavos: '0',
  final_share_centavos: '0',
  admin_override: null,
  override_reason: null,
  ...over,
})

const LINES: LineRow[] = [
  line({
    member_id: 'm-a',
    member_code: 'PSA-9700001',
    member_name: 'Fake Alpha',
    eligible_amount: '200000',
    eligible_units: '200000',
    weight: '0.363636363636363636363636363636',
    raw_share: '36363.636363636363636363636363636364',
    floor_share_centavos: '36363',
    share_remainder: '350000',
    rounding_adjustment_centavos: '1',
    final_share_centavos: '36364',
  }),
  line({
    member_id: 'm-b',
    member_code: 'PSB-9700002',
    member_name: 'Fake Bravo',
    eligible_amount: '100000',
    eligible_units: '100000',
    weight: '0.181818181818181818181818181818',
    raw_share: '18181.818181818181818181818181818182',
    floor_share_centavos: '18181',
    share_remainder: '450000',
    rounding_adjustment_centavos: '1',
    final_share_centavos: '18182',
  }),
  line({
    member_id: 'm-c',
    member_code: 'PSC-9700003',
    member_name: 'Fake Charlie',
    status_at_cutoff: 'inactive',
    eligibility_status: 'ineligible',
    ineligibility_reason: 'Not active at cutoff (inactive); No eligible contribution',
  }),
  line({
    member_id: 'm-d',
    member_code: 'PSD-9700004',
    member_name: 'Fake Delta',
    eligibility_status: 'ineligible',
    ineligibility_reason: 'Below the minimum eligible amount (1,000.00)',
    eligible_amount: '60000',
    eligible_units: '60000',
  }),
  line({
    member_id: 'm-e',
    member_code: 'PSE-9700005',
    member_name: 'Fake Echo',
    eligible_amount: '250000',
    eligible_units: '250000',
    weight: '0.454545454545454545454545454545',
    raw_share: '45454.545454545454545454545454545455',
    floor_share_centavos: '45454',
    share_remainder: '300000',
    final_share_centavos: '45454',
  }),
]

function fakeClient(opts: { runs?: RunRow[]; lines?: LineRow[]; rpcError?: string } = {}) {
  const runSelect = vi.fn(() => ({
    eq: () => ({ order: async () => ({ data: opts.runs ?? [RUN, SUPERSEDED], error: null }) }),
  }))
  const lineEq = vi.fn(() => ({ order: async () => ({ data: opts.lines ?? LINES, error: null }) }))
  const lineSelect = vi.fn(() => ({ eq: lineEq }))
  const from = vi.fn((table: string) => {
    if (table === 'profit_share_runs') return { select: runSelect }
    if (table === 'profit_share_lines') return { select: lineSelect }
    if (table === 'profiles')
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { linked_member_id: 'm-a', member_id: null },
              error: null,
            }),
          }),
        }),
      }
    throw new Error(`unexpected table ${table}`)
  })
  const rpc = vi.fn(async () =>
    opts.rpcError
      ? { data: null, error: { message: opts.rpcError } }
      : { data: 'r-3', error: null },
  )
  const auth = { getUser: async () => ({ data: { user: { id: 'u-1' } } }) }
  const client = { from, rpc, auth } as unknown as TypedSupabaseClient
  return { from, runSelect, lineSelect, lineEq, rpc, getClient: async () => client }
}

function renderPanel(fake = fakeClient(), row: ProfitPeriodRow = PERIOD) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <ProfitSharePanel period={toProfitPeriod(row)} getClient={fake.getClient} />
    </QueryClientProvider>,
  )
  return fake
}

const rowOf = async (code: string) => {
  const table = await screen.findByRole('table', { name: 'Preliminary profit-sharing report' })
  return within(table).getByText(code).closest('tr')!
}

describe('ProfitSharePanel (S32)', () => {
  it('shows the preliminary report with every owner column, exact figures and reasons', async () => {
    const fake = renderPanel()
    const table = await screen.findByRole('table', { name: 'Preliminary profit-sharing report' })
    expect(fake.runSelect).toHaveBeenCalledWith(RUN_COLUMNS)
    expect(fake.lineSelect).toHaveBeenCalledWith(LINE_COLUMNS)
    expect(fake.lineEq).toHaveBeenCalledWith('run_id', 'r-2')
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent)
    for (const h of [
      'Member ID',
      'Name',
      'Eligible amount',
      'Total eligible',
      'Weight %',
      'Net profit',
      'Reserve',
      'Distributable',
      'Calculated share',
      'Rounding adjustment',
      'Final share',
      'Eligibility',
    ]) {
      expect(headers.some((t) => t?.includes(h))).toBe(true)
    }
    const a = await rowOf('PSA-9700001')
    expect(a).toHaveTextContent('Fake Alpha')
    expect(a).toHaveTextContent('₱2,000.00')
    expect(a).toHaveTextContent('₱5,500.00')
    expect(a).toHaveTextContent('36.3636%')
    expect(a).toHaveTextContent('₱1,250.00')
    expect(a).toHaveTextContent('₱250.00')
    expect(a).toHaveTextContent('₱1,000.00')
    expect(a).toHaveTextContent('₱363.636363…')
    expect(a).toHaveTextContent('₱0.01')
    expect(within(a).getByTestId('final-PSA-9700001')).toHaveTextContent('₱363.64')
    expect(await rowOf('PSC-9700003')).toHaveTextContent(
      'Ineligible — Not active at cutoff (inactive); No eligible contribution',
    )
    expect(await rowOf('PSD-9700004')).toHaveTextContent(
      'Ineligible — Below the minimum eligible amount (1,000.00)',
    )
    expect(screen.getByTestId('run-status')).toHaveTextContent('#2 · Preliminary')
    expect(screen.getByRole('list', { name: 'Superseded runs' })).toHaveTextContent(
      'Run #1 · Superseded',
    )
  })

  it('totals row reconciles to the distributable profit and the browser cross-check agrees', async () => {
    renderPanel()
    await screen.findByRole('table', { name: 'Report totals' })
    expect(screen.getByTestId('tot-final')).toHaveTextContent('₱1,000.00')
    expect(screen.getByTestId('tot-eligible')).toHaveTextContent('₱5,500.00')
    expect(screen.getByTestId('tot-weight')).toHaveTextContent('100.0000%')
    expect(screen.getByTestId('tot-floor')).toHaveTextContent('₱999.98')
    expect(screen.getByTestId('tot-adjustment')).toHaveTextContent('₱0.02')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Reconciles: Σ final shares ₱1,000.00 = distributable ₱1,000.00.',
    )
    expect(screen.getByTestId('cross-check')).toHaveTextContent('identical')
    expect(screen.getByRole('button', { name: 'Approve final distribution' })).toBeEnabled()
  })

  it('a tampered line fails the cross-check and approval is not offered', async () => {
    renderPanel(
      fakeClient({
        lines: LINES.map((l) =>
          l.member_code === 'PSE-9700005'
            ? { ...l, final_share_centavos: '45455', rounding_adjustment_centavos: '1' }
            : l,
        ),
      }),
    )
    await screen.findByTestId('cross-check')
    expect(screen.getByTestId('cross-check')).toHaveTextContent('PSE-9700005: final 45455 ≠ 45454')
    expect(screen.getByRole('status')).toHaveTextContent('Does not reconcile')
    expect(screen.getByRole('button', { name: 'Approve final distribution' })).toBeDisabled()
  })

  it('opens the per-member breakdown drawer', async () => {
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Breakdown for PSB-9700002' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('PSB-9700002 · Fake Bravo')
    const dl = within(dialog).getByLabelText('Share breakdown')
    expect(dl).toHaveTextContent('Units (centavos)100000')
    expect(dl).toHaveTextContent('Total eligible units (U)550000')
    expect(dl).toHaveTextContent('18.1818%')
    expect(dl).toHaveTextContent('Remainder (of U)450000')
    expect(within(dialog).getByTestId('bd-final')).toHaveTextContent('₱181.82')
  })

  it('exclude needs a reason, then calls set_profit_share_override', async () => {
    const fake = renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Exclude PSE-9700005' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Exclude PSE-9700005?')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save and recalculate' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a reason.')
    expect(fake.rpc).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('Reason'), {
      target: { value: '  under review ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save and recalculate' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('set_profit_share_override', {
        p_run: 'r-2',
        p_member: 'm-e',
        p_action: 'exclude',
        p_reason: 'under review',
      }),
    )
  })

  it('offers include for an ineligible member with a contribution, never for one without', async () => {
    renderPanel()
    expect(await screen.findByRole('button', { name: 'Include PSD-9700004' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Include PSC-9700003' })).toBeDisabled()
  })

  it('re-calculates on request', async () => {
    const fake = renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Re-calculate' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('calculate_profit_shares', { p_period: 'p-24' }),
    )
  })

  it('final approval: ConfirmDialog with the D18 self-approval warning; nothing is posted', async () => {
    const fake = renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve final distribution' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('₱1,000.00 to 3 member(s)')
    expect(dialog).toHaveTextContent('Approved – Ready to Post. Nothing is posted or credited now.')
    expect(await within(dialog).findByTestId('self-approval-warning')).toHaveTextContent(
      'your own member record PSA-9700001 receives ₱363.64',
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve final' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('approve_profit_share_run', { p_run: 'r-2' }),
    )
    expect(fake.rpc).toHaveBeenCalledTimes(1)
  })

  it('an approved run is read-only and labelled "Approved – Ready to Post"', async () => {
    renderPanel(
      fakeClient({
        runs: [
          {
            ...RUN,
            status: 'approved',
            approved_by: 'u-1',
            approved_at: '2025-01-07T00:00:00Z',
            self_approved: true,
          },
        ],
      }),
      { ...PERIOD, status: 'approved' },
    )
    await screen.findByRole('table', { name: 'Approved profit-sharing report' })
    expect(screen.getByTestId('run-status')).toHaveTextContent('#2 · Approved – Ready to Post')
    expect(screen.getByTestId('run-self-approved')).toHaveTextContent('Self-approved (D18)')
    expect(screen.getByRole('note')).toHaveTextContent(
      "Nothing has been posted to members' savings",
    )
    expect(
      screen.queryByRole('button', { name: 'Approve final distribution' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Re-calculate' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Exclude / })).not.toBeInTheDocument()
  })

  it('shows a database refusal on calculate', async () => {
    renderPanel(fakeClient({ runs: [], rpcError: 'no eligible members: …' }), {
      ...PERIOD,
      status: 'reserve_approved',
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Calculate shares' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no eligible members')
  })

  it('formats ADB eligible amounts as rounded approximations', async () => {
    renderPanel(
      fakeClient({
        runs: [{ ...RUN, basis: 'average_daily_balance', basis_days: 365 }],
        lines: [
          line({
            member_id: 'm-e',
            member_code: 'PSE-9700005',
            eligible_amount: '575068.493150684931506849315068493151',
            eligible_units: '209900000',
            weight: '1',
            raw_share: '100000',
            floor_share_centavos: '100000',
            final_share_centavos: '100000',
          }),
        ],
      }),
    )
    expect(await rowOf('PSE-9700005')).toHaveTextContent('≈ ₱5,750.68')
  })

  it('asks to approve the reserve first on earlier stages', () => {
    const fake = renderPanel(fakeClient(), { ...PERIOD, status: 'profit_approved' })
    expect(screen.getByText('Approve the reserve first.')).toBeInTheDocument()
    expect(fake.from).not.toHaveBeenCalled()
  })
})
