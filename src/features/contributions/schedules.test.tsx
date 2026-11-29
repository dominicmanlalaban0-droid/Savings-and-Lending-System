import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { MembersPage } from '@/features/members/MembersPage'
import { ANA, BEN, fakeMembersClient } from '@/features/members/test-utils'
import { NewPaymentPage } from '@/features/payments/NewPaymentPage'
import { VerificationQueuePage } from '@/features/payments/VerificationQueuePage'
import {
  ContributionScheduleSettings,
  SCHEDULE_SETTINGS_SAVED,
} from '@/features/settings/ContributionScheduleSettings'
import { centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { ContributionsPage } from './ContributionsPage'
import {
  MemberContributionPlanPanel,
  MyContributionSchedulePanel,
  OverdueContributionsPanel,
  ScheduleStatusBadge,
} from './SchedulePanels'
import {
  countByStatus,
  fetchAllocationPreview,
  makeEndPlanSchema,
  makePlanSchema,
  parseDueDays,
  PREVIEW_HEADING,
  previewUnapplied,
  SCHEDULE_STATUS_LABELS,
  SCHEDULE_STATUSES,
  toCentavos,
  toCreatePlanArgs,
  toScheduleDefaultPayload,
  toScheduleDefaultValues,
  type AllocationPreviewLine,
  type PreviewAllocation,
  type ScheduleItem,
} from './schedules'

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

/* ---------------------------------------------------------------------------------------------- */
/* Fakes                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

type Result = { data: unknown; error: { message: string } | null }

/** A PostgREST-like builder: every method chains, awaiting it yields `result(table)`. */
function chain(result: () => Result) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'update', 'single', 'maybeSingle', 'in']) {
    b[m] = vi.fn(() => b)
  }
  b.then = (ok: (r: Result) => unknown, fail?: (e: unknown) => unknown) =>
    Promise.resolve(result()).then(ok, fail)
  return b
}

function fakeClient(
  tables: Record<string, () => Result>,
  rpcs: Record<string, (args: unknown) => Result>,
) {
  const builders: Record<string, ReturnType<typeof chain>> = {}
  const from = vi.fn((table: string) => {
    const r = tables[table]
    if (!r) throw new Error(`unexpected table ${table}`)
    builders[table] = chain(r)
    return builders[table]
  })
  const rpc = vi.fn(async (fn: string, args?: unknown) => {
    const r = rpcs[fn]
    if (!r) throw new Error(`unexpected rpc ${fn}`)
    return r(args)
  })
  const client = { from, rpc, storage: { from: vi.fn() } } as unknown as TypedSupabaseClient
  return { from, rpc, builders, client, getClient: async () => client }
}

const ok = (data: unknown): Result => ({ data, error: null })

function wrap(ui: React.ReactNode, path = '/', pattern = '/') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={pattern} element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const line = (
  dueDate: string,
  applied: number,
  statusAfter: AllocationPreviewLine['statusAfter'],
): AllocationPreviewLine => ({
  itemId: `item-${dueDate}`,
  dueDate,
  amountDue: centavos(50000),
  alreadyAllocated: centavos(0),
  applied: centavos(applied),
  statusAfter,
})

/** The owner's PHP 1,700 example on Nov 29: three items in advance + a partial. */
const PREVIEW_1700 = [
  line('2026-11-30', 50000, 'paid_in_advance'),
  line('2026-12-15', 50000, 'paid_in_advance'),
  line('2026-12-31', 50000, 'paid_in_advance'),
  line('2027-01-15', 20000, 'partially_paid'),
]

const ITEMS: ScheduleItem[] = [
  {
    id: 'i1',
    memberId: 'm1',
    dueDate: '2026-11-15',
    graceUntil: '2026-11-20',
    amountDue: centavos(50000),
    allocated: centavos(0),
    status: 'overdue',
    planId: null,
  },
  {
    id: 'i2',
    memberId: 'm1',
    dueDate: '2026-11-30',
    graceUntil: '2026-12-05',
    amountDue: centavos(50000),
    allocated: centavos(50000),
    status: 'paid_in_advance',
    planId: null,
  },
  {
    id: 'i3',
    memberId: 'm1',
    dueDate: '2026-12-15',
    graceUntil: '2026-12-20',
    amountDue: centavos(50000),
    allocated: centavos(20000),
    status: 'partially_paid',
    planId: null,
  },
]

const scheduleRows = ITEMS.map((i) => ({
  id: i.id,
  member_id: i.memberId,
  due_date: i.dueDate,
  grace_until: i.graceUntil,
  amount_due_centavos: Number(i.amountDue),
  amount_allocated_centavos: Number(i.allocated),
  status: i.status,
  plan_id: i.planId,
}))

/* ---------------------------------------------------------------------------------------------- */
/* Pure helpers                                                                                    */
/* ---------------------------------------------------------------------------------------------- */

describe('schedule helpers', () => {
  it('parses due days (1–6 distinct days, 1..31), sorted', () => {
    expect(parseDueDays('31, 15')).toEqual([15, 31])
    expect(parseDueDays('10 25')).toEqual([10, 25])
    expect(parseDueDays('0, 15')).toBeNull()
    expect(parseDueDays('15, 15')).toBeNull()
    expect(parseDueDays('32')).toBeNull()
    expect(parseDueDays('')).toBeNull()
    expect(parseDueDays('1,2,3,4,5,6,7')).toBeNull()
    expect(parseDueDays('1.5')).toBeNull()
  })

  it('reads exact integer centavos only', () => {
    expect(toCentavos(50000)).toBe(50000)
    expect(toCentavos('170000')).toBe(170000)
    expect(() => toCentavos('1.5')).toThrow(RangeError)
    expect(() => toCentavos(0.5)).toThrow(RangeError)
    expect(() => toCentavos('99999999999999999999')).toThrow(RangeError)
  })

  it('previewUnapplied is zero when the items cover the payment, exact otherwise', () => {
    expect(previewUnapplied(PREVIEW_1700, centavos(170000))).toBe(0n)
    expect(previewUnapplied(PREVIEW_1700.slice(0, 2), centavos(170000))).toBe(70000n)
  })

  it('counts statuses and labels every D27 status', () => {
    expect(countByStatus(ITEMS)).toEqual({
      paid: 0,
      partially_paid: 1,
      paid_in_advance: 1,
      unpaid: 0,
      overdue: 1,
    })
    expect(SCHEDULE_STATUSES.map((s) => SCHEDULE_STATUS_LABELS[s])).toEqual([
      'Paid',
      'Partially Paid',
      'Paid in Advance',
      'Unpaid',
      'Overdue',
    ])
  })

  it('plan form: reason required, no past start; args in integer centavos', () => {
    const schema = makePlanSchema('2026-11-29')
    const good = {
      amount: '300',
      due_days: '25, 10',
      effective_from: '2026-11-29',
      effective_to: '',
      reason: 'Fake arrangement',
    }
    expect(schema.safeParse(good).success).toBe(true)
    expect(schema.safeParse({ ...good, reason: '  ' }).success).toBe(false)
    expect(schema.safeParse({ ...good, effective_from: '2026-11-28' }).success).toBe(false)
    expect(schema.safeParse({ ...good, effective_to: '2026-11-01' }).success).toBe(false)
    expect(toCreatePlanArgs('m1', schema.parse(good))).toEqual({
      p_member_id: 'm1',
      p_amount_centavos: 30000,
      p_due_days: [10, 25],
      p_effective_from: '2026-11-29',
      p_reason: 'Fake arrangement',
    })
    const end = makeEndPlanSchema('2026-11-29')
    expect(end.safeParse({ effective_to: '2026-11-28', reason: 'x' }).success).toBe(true)
    expect(end.safeParse({ effective_to: '2026-11-27', reason: 'x' }).success).toBe(false)
  })

  it('default schedule form round-trips exactly (no float maths)', () => {
    const values = toScheduleDefaultValues({
      amount: centavos(50001),
      dueDays: [15, 31],
      graceDays: 5,
      start: null,
    })
    expect(values).toEqual({ amount: '500.01', due_days: '15, 31', grace_days: '5', start: '' })
    expect(toScheduleDefaultPayload({ ...values, amount: '1,234.56' })).toEqual({
      contribution_schedule_amount_centavos: 123456,
      contribution_schedule_due_days: [15, 31],
      contribution_schedule_grace_days: 5,
      contribution_schedule_start: null,
    })
  })

  it('fetchAllocationPreview calls the preview RPC and parses exact centavos', async () => {
    const fake = fakeClient(
      {},
      {
        preview_contribution_allocation: () =>
          ok([
            {
              schedule_item_id: 'x',
              due_date: '2026-11-30',
              amount_due_centavos: 50000,
              already_allocated_centavos: 0,
              amount_applied_centavos: 50000,
              status_after: 'paid_in_advance',
            },
          ]),
      },
    )
    const lines = await fetchAllocationPreview(fake.client, {
      memberId: null,
      amount: centavos(50000),
      receiptDate: '2026-11-22',
    })
    expect(fake.rpc).toHaveBeenCalledWith('preview_contribution_allocation', {
      p_member: null,
      p_amount_centavos: 50000,
      p_receipt_date: '2026-11-22',
    })
    expect(lines[0]).toMatchObject({ dueDate: '2026-11-30', applied: 50000 })
  })

  it('ScheduleStatusBadge shows the D27 label', () => {
    render(<ScheduleStatusBadge status="paid_in_advance" />)
    expect(screen.getByText('Paid in Advance')).toBeInTheDocument()
  })
})

/* ---------------------------------------------------------------------------------------------- */
/* Member portal                                                                                   */
/* ---------------------------------------------------------------------------------------------- */

function memberAuth(): AuthContextValue {
  return {
    session: { user: { id: 'u-a', email: 'a@example.test' } } as Session,
    profile: { id: 'u-a', role: 'member', must_change_password: false, member_id: 'm1' },
    role: 'member',
    loading: false,
    signIn: vi.fn(),
    signOut: vi.fn(),
    changePassword: vi.fn(),
  }
}

describe('member portal', () => {
  it('schedule view: status badges for own items (no member id sent: self)', async () => {
    const fake = fakeClient({}, { member_contribution_schedule: () => ok(scheduleRows) })
    wrap(<MyContributionSchedulePanel getClient={fake.getClient} />)
    const table = await screen.findByRole('table', { name: 'My contribution schedule' })
    expect(fake.rpc).toHaveBeenCalledWith('member_contribution_schedule', {})
    const rows = within(table).getAllByRole('row')
    expect(rows[1]?.textContent).toContain('Overdue')
    expect(rows[2]?.textContent).toContain('Paid in Advance')
    expect(rows[3]?.textContent).toContain('Partially Paid')
    expect(rows[3]?.textContent).toContain('₱200.00')
  })

  it('payment confirmation form shows a live preview before submission', async () => {
    const preview = vi.fn<PreviewAllocation>(async () => PREVIEW_1700)
    const fake = fakeClient(
      {},
      {
        payment_fund_locations: () => ok([]),
        submit_contribution_payment: () => ok('new-id'),
      },
    )
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <AuthContext.Provider value={memberAuth()}>
          <MemoryRouter>
            <NewPaymentPage
              getClient={fake.getClient}
              today="2026-11-29"
              previewAllocation={preview}
            />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    )
    expect(screen.queryByText(PREVIEW_HEADING)).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Amount paid (PHP)'), { target: { value: '1,700' } })
    const region = await screen.findByRole('region', { name: 'Schedule allocation preview' })
    expect(within(region).getByText(PREVIEW_HEADING)).toBeInTheDocument()
    const items = await within(region).findAllByRole('listitem')
    expect(items.map((i) => i.textContent)).toEqual([
      'Nov 30, 2026 — ₱500.00 (Paid in Advance)',
      'Dec 15, 2026 — ₱500.00 (Paid in Advance)',
      'Dec 31, 2026 — ₱500.00 (Paid in Advance)',
      'Jan 15, 2027 — ₱200.00 (Partially Paid)',
    ])
    expect(preview).toHaveBeenCalledWith({
      memberId: null,
      amount: 170000,
      receiptDate: '2026-11-29',
    })
    // Nothing was submitted by previewing.
    expect(fake.rpc).not.toHaveBeenCalledWith('submit_contribution_payment', expect.anything())
  })

  it('without a preview function the form is unchanged (no preview region)', async () => {
    const fake = fakeClient({}, { payment_fund_locations: () => ok([]) })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <AuthContext.Provider value={memberAuth()}>
          <MemoryRouter>
            <NewPaymentPage getClient={fake.getClient} today="2026-11-29" />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    )
    fireEvent.change(screen.getByLabelText('Amount paid (PHP)'), { target: { value: '500' } })
    await waitFor(() => expect(fake.rpc).toHaveBeenCalledWith('payment_fund_locations'))
    expect(screen.queryByRole('region', { name: 'Schedule allocation preview' })).toBeNull()
  })
})

/* ---------------------------------------------------------------------------------------------- */
/* Admin                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

describe('admin dialogs show the preview before confirming', () => {
  it('record contribution dialog: preview for the chosen member, amount and date', async () => {
    const preview = vi.fn<PreviewAllocation>(async () => PREVIEW_1700.slice(0, 2))
    const fake = fakeClient(
      {
        contribution_details: () => ok([]),
        withdrawal_allocations: () => ok([]),
        members: () =>
          ok([{ id: 'm1', member_code: 'M-000001', full_name: 'Fake Ana', status: 'active' }]),
        financial_accounts: () => ok([{ id: 'acc-1', name: 'Cash on Hand' }]),
      },
      {},
    )
    wrap(<ContributionsPage getClient={fake.getClient} previewAllocation={preview} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Record contribution' }))
    const modal = await screen.findByRole('dialog', { name: 'Record contribution' })
    await within(modal).findByRole('option', { name: 'M-000001 · Fake Ana' })
    fireEvent.change(within(modal).getByLabelText('Member'), { target: { value: 'm1' } })
    fireEvent.change(within(modal).getByLabelText('Transaction date'), {
      target: { value: '2026-11-29' },
    })
    fireEvent.change(within(modal).getByLabelText('Amount (PHP)'), { target: { value: '1000' } })
    const region = await within(modal).findByRole('region', {
      name: 'Schedule allocation preview',
    })
    expect(await within(region).findAllByRole('listitem')).toHaveLength(2)
    expect(region.textContent).toContain('Dec 15, 2026 — ₱500.00 (Paid in Advance)')
    expect(preview).toHaveBeenLastCalledWith({
      memberId: 'm1',
      amount: 100000,
      receiptDate: '2026-11-29',
    })
    expect(fake.rpc).not.toHaveBeenCalled() // nothing recorded by previewing

    // Withdrawals never touch schedules: no preview.
    fireEvent.change(within(modal).getByLabelText('Type'), { target: { value: 'withdrawal' } })
    await waitFor(() =>
      expect(
        within(modal).queryByRole('region', { name: 'Schedule allocation preview' }),
      ).toBeNull(),
    )
  })

  it('verify dialog and its confirmation show the preview for the submission', async () => {
    const preview = vi.fn<PreviewAllocation>(async () => [
      line('2026-11-30', 50000, 'paid_in_advance'),
    ])
    const fake = fakeClient(
      {
        contribution_payment_submissions: () =>
          ok([
            {
              id: 's1',
              submission_code: 'PS-000001',
              member_id: 'm1',
              amount_centavos: '50000',
              paid_on: '2026-11-22',
              payment_method: 'cash',
              reference_no: null,
              account_hint: null,
              receipt_path: null,
              status: 'pending',
              submitted_at: '2026-11-22T01:00:00Z',
              member_note: null,
              reviewed_at: null,
              review_remarks: null,
              contribution_id: null,
              member: { member_code: 'M-000001', full_name: 'Fake Ana' },
              hint: null,
            },
          ]),
      },
      {
        payment_fund_locations: () => ok([{ id: 'acc-1', name: 'Cash on Hand' }]),
        verify_payment_submission: () => ok('c1'),
      },
    )
    wrap(<VerificationQueuePage getClient={fake.getClient} previewAllocation={preview} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Verify PS-000001' }))
    const dialog = await screen.findByRole('dialog', { name: 'Verify payment confirmation' })
    const region = await within(dialog).findByRole('region', {
      name: 'Schedule allocation preview',
    })
    expect(
      await within(region).findByText('Nov 30, 2026 — ₱500.00 (Paid in Advance)'),
    ).toBeVisible()
    expect(preview).toHaveBeenCalledWith({
      memberId: 'm1',
      amount: 50000,
      receiptDate: '2026-11-22',
    })
    fireEvent.change(within(dialog).getByLabelText('Fund location'), {
      target: { value: 'acc-1' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
    const confirm = await screen.findByRole('dialog', { name: 'Verify PS-000001?' })
    expect(
      await within(confirm).findByText('Nov 30, 2026 — ₱500.00 (Paid in Advance)'),
    ).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalledWith('verify_payment_submission', expect.anything())
  })
})

describe('admin schedule views', () => {
  it('dashboard panel: overdue item and member counts', async () => {
    const fake = fakeClient(
      {},
      {
        contribution_overdue_counts: () =>
          ok([
            { member_id: 'm1', overdue_count: 2, overdue_amount_centavos: 100000 },
            { member_id: 'm2', overdue_count: 1, overdue_amount_centavos: 30000 },
          ]),
      },
    )
    wrap(<OverdueContributionsPanel getClient={fake.getClient} />)
    const card = (label: string) =>
      screen.getByRole('heading', { name: label }).closest('section') as HTMLElement
    await waitFor(() => expect(card('Overdue Contribution Items').textContent).toContain('3'))
    expect(card('Members With Overdue Items').textContent).toContain('2')
    expect(card('Overdue Amount').textContent).toContain('₱1,300.00')
  })

  it('members list shows each member’s overdue count', async () => {
    const members = fakeMembersClient()
    const rpc = vi.fn(async (fn: string) =>
      fn === 'contribution_overdue_counts'
        ? ok([{ member_id: ANA.id, overdue_count: 2, overdue_amount_centavos: 100000 }])
        : { data: null, error: { message: `unexpected ${fn}` } },
    )
    const client = { from: members.from, rpc } as unknown as TypedSupabaseClient
    wrap(<MembersPage getClient={async () => client} />)
    expect(await screen.findByRole('columnheader', { name: /Overdue items/ })).toBeInTheDocument()
    const anaRow = (await screen.findByText(ANA.member_code)).closest('tr') as HTMLElement
    await within(anaRow).findByText('2 overdue')
    const benRow = screen.getByText(BEN.member_code).closest('tr') as HTMLElement
    expect(within(benRow).getByText('0')).toBeInTheDocument()
  })

  it('member profile: contribution plan section approves a plan with a reason', async () => {
    let plans: unknown[] = []
    const fake = fakeClient(
      { member_contribution_plans: () => ok(plans) },
      {
        member_contribution_schedule: () => ok(scheduleRows),
        create_member_contribution_plan: () => {
          plans = [
            {
              id: 'p1',
              member_id: 'm1',
              amount_centavos: '30000',
              due_days: [10, 25],
              effective_from: '2026-11-29',
              effective_to: null,
              reason: 'Fake arrangement',
              approved_at: '2026-11-29T01:00:00Z',
              end_reason: null,
            },
          ]
          return ok('p1')
        },
      },
    )
    wrap(
      <MemberContributionPlanPanel getClient={fake.getClient} today="2026-11-29" />,
      '/admin/members/m1',
      '/admin/members/:id',
    )
    expect(
      await screen.findByText('No individual plan — the organisation default schedule applies.'),
    ).toBeInTheDocument()
    expect(fake.rpc).toHaveBeenCalledWith('member_contribution_schedule', { p_member: 'm1' })
    expect(await screen.findByRole('table', { name: 'Member contribution schedule' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Approve plan' }))
    const modal = await screen.findByRole('dialog', { name: 'Approve contribution plan' })
    fireEvent.change(within(modal).getByLabelText('Amount per due date (PHP)'), {
      target: { value: '300' },
    })
    fireEvent.change(within(modal).getByLabelText('Due days of the month'), {
      target: { value: '10, 25' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Approve plan' }))
    expect(await within(modal).findByText('Enter the reason for this arrangement.')).toBeVisible()
    expect(fake.rpc).not.toHaveBeenCalledWith('create_member_contribution_plan', expect.anything())

    fireEvent.change(within(modal).getByLabelText('Reason'), {
      target: { value: 'Fake arrangement' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Approve plan' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('create_member_contribution_plan', {
        p_member_id: 'm1',
        p_amount_centavos: 30000,
        p_due_days: [10, 25],
        p_effective_from: '2026-11-29',
        p_reason: 'Fake arrangement',
      }),
    )
    expect(await screen.findByText('₱300.00 on day(s) 10, 25')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End plan' })).toBeInTheDocument()
  })

  it('settings: edits the default schedule (exact centavos, due days)', async () => {
    const row = {
      contribution_schedule_amount_centavos: '50000',
      contribution_schedule_due_days: [15, 31],
      contribution_schedule_grace_days: 5,
      contribution_schedule_start: null,
    }
    const fake = fakeClient({ system_settings: () => ok(row) }, {})
    wrap(<ContributionScheduleSettings getClient={fake.getClient} />)
    const amount = await screen.findByLabelText('Amount per due date (PHP)')
    expect(amount).toHaveValue('500.00')
    expect(screen.getByLabelText('Due days of the month')).toHaveValue('15, 31')
    expect(screen.getByLabelText('Grace period (days)')).toHaveValue('5')
    fireEvent.change(amount, { target: { value: '600' } })
    fireEvent.change(screen.getByLabelText('Due days of the month'), {
      target: { value: '15, 15' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    expect(
      await screen.findByText('Enter 1–6 different days of the month (1–31), e.g. 15, 31.'),
    ).toBeVisible()
    fireEvent.change(screen.getByLabelText('Due days of the month'), {
      target: { value: '15, 31' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    expect(await screen.findByText(SCHEDULE_SETTINGS_SAVED)).toBeInTheDocument()
    const update = fake.builders.system_settings?.update as ReturnType<typeof vi.fn>
    expect(update).toHaveBeenCalledWith({
      contribution_schedule_amount_centavos: 60000,
      contribution_schedule_due_days: [15, 31],
      contribution_schedule_grace_days: 5,
      contribution_schedule_start: null,
    })
  })
})
