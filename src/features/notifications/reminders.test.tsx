import type { Session } from '@supabase/supabase-js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { PortalDashboardPage } from '@/features/portal/PortalDashboardPage'
import {
  REMINDER_SETTINGS_LOAD_FAILED,
  REMINDER_SETTINGS_SAVED,
  ReminderSettings,
} from '@/features/settings/ReminderSettings'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { RemindersSection } from './RemindersSection'
import {
  CONTRIBUTION_EXPIRED_NOTICE,
  CONTRIBUTION_GRACE_WARNING,
  REMINDERS_EMPTY,
  REMINDERS_LOAD_FAILED,
  dueText,
  graceText,
  reminderSettingsSchema,
  toReminder,
  toReminderSettingsPayload,
  type ReminderRow,
} from './reminders'

/* Fake rows (fake ids / amounts). */
const UPCOMING: ReminderRow = {
  kind: 'contribution',
  entity_id: 'item-3',
  entity_ref: 'SCH-20260315',
  due_date: '2026-03-15',
  grace_until: '2026-03-20',
  reminder_status: 'upcoming',
  official_status: 'unpaid',
  amount_due_centavos: 50000,
  scheduled_amount_centavos: 50000,
  amount_paid_centavos: 0,
  principal_outstanding_centavos: null,
  accrued_interest_centavos: null,
  total_outstanding_centavos: null,
  days_to_due: 3,
  days_left_in_grace: null,
  link_path: '/portal/contributions',
}
const GRACE_PARTIAL: ReminderRow = {
  ...UPCOMING,
  entity_id: 'item-2',
  entity_ref: 'SCH-20260228',
  due_date: '2026-02-28',
  grace_until: '2026-03-05',
  reminder_status: 'grace_period',
  official_status: 'partially_paid',
  amount_due_centavos: 30000,
  amount_paid_centavos: 20000,
  days_to_due: -1,
  days_left_in_grace: 4,
}
const LAST_DAY: ReminderRow = { ...GRACE_PARTIAL, entity_id: 'item-2b', days_left_in_grace: 0 }
const EXPIRED: ReminderRow = {
  ...UPCOMING,
  entity_id: 'item-1',
  entity_ref: 'SCH-20260215',
  due_date: '2026-02-15',
  grace_until: '2026-02-20',
  reminder_status: 'overdue',
  official_status: 'overdue',
  days_to_due: -13,
}
const LOAN_DUE: ReminderRow = {
  kind: 'loan',
  entity_id: 'loan-1',
  entity_ref: 'LN-000009',
  due_date: '2026-03-12',
  grace_until: '2026-03-17',
  reminder_status: 'due_today',
  official_status: 'active',
  amount_due_centavos: 52419,
  scheduled_amount_centavos: null,
  amount_paid_centavos: null,
  principal_outstanding_centavos: 1000000,
  accrued_interest_centavos: 45000,
  total_outstanding_centavos: 1045000,
  days_to_due: 0,
  days_left_in_grace: null,
  link_path: '/portal/loans/loan-1',
}

function authValue(userId = 'user-1'): AuthContextValue {
  return {
    session: { user: { id: userId, email: 'fake.member@example.test' } } as Session,
    profile: { id: userId, role: 'member', must_change_password: false, member_id: 'm-1' },
    role: 'member',
    loading: false,
    signIn: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {}),
    changePassword: vi.fn(async () => ({ error: null })),
  }
}

function renderWith(ui: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={authValue()}>
        <MemoryRouter>{ui}</MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

function fakeRemindersClient(rows: ReminderRow[] | null, error: { message: string } | null = null) {
  const rpc = vi.fn(async () => ({ data: rows, error }))
  return { rpc, client: { rpc } as unknown as TypedSupabaseClient }
}

describe('reminders · mapping', () => {
  it('validates rows and keeps exact centavos', () => {
    const r = toReminder(LOAN_DUE)
    expect(r.amountDue).toBe(52419)
    expect(r.totalOutstanding).toBe(1045000)
    expect(() => toReminder({ ...UPCOMING, reminder_status: 'paid' })).toThrow()
    expect(() => toReminder({ ...UPCOMING, amount_due_centavos: 1.5 })).toThrow()
    expect(() => toReminder({ ...UPCOMING, link_path: 'https://evil.example' })).toThrow()
  })

  it('days to due and grace wording', () => {
    expect(dueText(toReminder(UPCOMING))).toBe('Due in 3 days')
    expect(dueText(toReminder(LOAN_DUE))).toBe('Due today')
    expect(dueText(toReminder(EXPIRED))).toBe('Due date passed 13 days ago')
    expect(graceText(toReminder(GRACE_PARTIAL))).toBe(
      '5 days left in the grace period (until Mar 5, 2026)',
    )
    expect(graceText(toReminder(LAST_DAY))).toBe('Last day of the grace period (Mar 5, 2026)')
    expect(graceText(toReminder(EXPIRED))).toBeNull()
  })
})

describe('RemindersSection', () => {
  it('lists own reminders nearest first with colour-coded status badges', async () => {
    const fake = fakeRemindersClient([UPCOMING, LOAN_DUE, GRACE_PARTIAL, EXPIRED])
    renderWith(<RemindersSection getClient={async () => fake.client} />)
    const list = await screen.findByRole('list', { name: 'Reminders list' })
    const items = within(list).getAllByTestId('reminder')
    expect(items.map((i) => i.getAttribute('data-status'))).toEqual([
      'overdue',
      'grace_period',
      'due_today',
      'upcoming',
    ])
    // One RPC, no member id / filter from the client: the server scopes to the caller.
    expect(fake.rpc).toHaveBeenCalledTimes(1)
    expect(fake.rpc).toHaveBeenCalledWith('my_reminders')
    const badge = (i: number, text: string) =>
      within(items[i] as HTMLElement)
        .getByText(text)
        .closest('[data-tone]')
    expect(badge(0, 'Overdue / Unpaid')).toHaveAttribute('data-tone', 'danger')
    expect(badge(1, 'Grace Period')).toHaveAttribute('data-tone', 'warning')
    expect(badge(2, 'Due Today')).toHaveAttribute('data-tone', 'neutral')
    expect(badge(3, 'Upcoming')).toHaveAttribute('data-tone', 'info')
  })

  it('expired item: D27 notice, never asks to pay it', async () => {
    const fake = fakeRemindersClient([EXPIRED])
    renderWith(<RemindersSection getClient={async () => fake.client} />)
    const item = await screen.findByTestId('reminder')
    expect(within(item).getByTestId('expired-notice')).toHaveTextContent(
      CONTRIBUTION_EXPIRED_NOTICE,
    )
    expect(item).toHaveTextContent('can no longer be paid')
    expect(item).toHaveTextContent('next eligible schedule item')
    expect(within(item).getByText('Unpaid amount')).toBeInTheDocument()
    expect(within(item).getByText('Overdue')).toBeInTheDocument() // official item status
    expect(item.textContent).not.toMatch(/amount due|pay (it|now|by)/i)
  })

  it('grace period: remaining amount, official Partially Paid, days left and expiry warning', async () => {
    const fake = fakeRemindersClient([GRACE_PARTIAL])
    renderWith(<RemindersSection getClient={async () => fake.client} />)
    const item = await screen.findByTestId('reminder')
    expect(within(item).getByText('₱300.00')).toBeInTheDocument()
    expect(within(item).getByText('₱200.00')).toBeInTheDocument()
    expect(within(item).getByText('Partially Paid')).toBeInTheDocument()
    expect(item).toHaveTextContent('5 days left in the grace period (until Mar 5, 2026)')
    expect(within(item).getByTestId('grace-warning')).toHaveTextContent(CONTRIBUTION_GRACE_WARNING)
    expect(within(item).getByRole('link', { name: 'View contribution schedule' })).toHaveAttribute(
      'href',
      '/portal/contributions',
    )
  })

  it('last grace day is highlighted', async () => {
    const fake = fakeRemindersClient([LAST_DAY])
    renderWith(<RemindersSection getClient={async () => fake.client} />)
    const item = await screen.findByTestId('reminder')
    expect(within(item).getByTestId('grace-warning')).toHaveTextContent('Today is the last day.')
  })

  it('loan: ref, date, amount due, principal, accrued interest, total, link to the loan', async () => {
    const fake = fakeRemindersClient([LOAN_DUE])
    renderWith(<RemindersSection getClient={async () => fake.client} />)
    const item = await screen.findByTestId('reminder')
    expect(item).toHaveTextContent('Loan LN-000009 · reminder date Mar 12, 2026')
    expect(within(item).getByText('₱524.19')).toBeInTheDocument()
    expect(within(item).getByText('₱10,000.00')).toBeInTheDocument()
    expect(within(item).getByText('₱450.00')).toBeInTheDocument()
    expect(within(item).getByText('₱10,450.00')).toBeInTheDocument()
    expect(within(item).getByRole('link', { name: 'View loan LN-000009' })).toHaveAttribute(
      'href',
      '/portal/loans/loan-1',
    )
  })

  it('empty state and error state', async () => {
    const empty = fakeRemindersClient([])
    const { unmount } = renderWith(<RemindersSection getClient={async () => empty.client} />)
    expect(await screen.findByText(REMINDERS_EMPTY)).toBeInTheDocument()
    unmount()
    const failing = fakeRemindersClient(null, { message: 'boom' })
    renderWith(<RemindersSection getClient={async () => failing.client} />)
    expect(await screen.findByText(REMINDERS_LOAD_FAILED)).toBeInTheDocument()
  })

  it('is shown on the member dashboard', async () => {
    const fake = fakeRemindersClient([UPCOMING])
    const dashboardClient = {
      from: () => ({
        select: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
          in: async () => ({ data: [], error: null }),
          order: async () => ({ data: [], error: null }),
        }),
      }),
      rpc: vi.fn(),
    } as unknown as TypedSupabaseClient
    renderWith(
      <PortalDashboardPage
        getClient={async () => dashboardClient}
        reminders={<RemindersSection getClient={async () => fake.client} />}
      />,
    )
    expect(
      screen.getByRole('heading', { name: 'Reminders / Upcoming Payments' }),
    ).toBeInTheDocument()
    expect(await screen.findByTestId('reminder')).toHaveTextContent('Contribution due Mar 15, 2026')
  })
})

describe('ReminderSettings (admin)', () => {
  function fakeSettingsClient() {
    const row = {
      reminders_enabled: true,
      contribution_reminders_enabled: true,
      loan_reminders_enabled: true,
      admin_schedule_digest_enabled: true,
      contribution_lead_days: 3,
      loan_lead_days: 3,
      reminder_timezone: 'Asia/Manila',
    }
    const update = vi.fn((payload: Record<string, unknown>) => ({
      eq: () => ({
        select: () => ({ single: async () => ({ data: { ...row, ...payload }, error: null }) }),
      }),
    }))
    const from = vi.fn(() => ({
      select: () => ({ single: async () => ({ data: row, error: null }) }),
      update,
    }))
    return { from, update, client: { from } as unknown as TypedSupabaseClient }
  }

  it('loads, edits and saves switches and lead days', async () => {
    const fake = fakeSettingsClient()
    renderWith(<ReminderSettings getClient={async () => fake.client} />)
    const loanSwitch = await screen.findByLabelText('Loan reminders to members')
    expect(loanSwitch).toBeChecked()
    fireEvent.click(loanSwitch)
    const lead = screen.getByLabelText('Contribution reminder: days before due')
    fireEvent.change(lead, { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save reminders' }))
    expect(await screen.findByText(REMINDER_SETTINGS_SAVED)).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('system_settings')
    expect(fake.update).toHaveBeenCalledWith({
      reminders_enabled: true,
      contribution_reminders_enabled: true,
      loan_reminders_enabled: false,
      admin_schedule_digest_enabled: true,
      contribution_lead_days: 5,
      loan_lead_days: 3,
    })
    expect(screen.getByText(/Time zone: Asia\/Manila/)).toBeInTheDocument()
  })

  it('rejects lead days outside 0–14', async () => {
    const fake = fakeSettingsClient()
    renderWith(<ReminderSettings getClient={async () => fake.client} />)
    const lead = await screen.findByLabelText('Loan reminder: days before the reminder date')
    fireEvent.change(lead, { target: { value: '15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save reminders' }))
    expect(await screen.findByText('Lead days must be between 0 and 14.')).toBeInTheDocument()
    expect(fake.update).not.toHaveBeenCalled()
    expect(
      reminderSettingsSchema.safeParse({ ...toReminderSettingsPayloadInput(), loan_lead_days: '0' })
        .success,
    ).toBe(true)
  })

  it('load failure', async () => {
    const failing = {
      from: () => ({
        select: () => ({ single: async () => ({ data: null, error: { message: 'x' } }) }),
      }),
    } as unknown as TypedSupabaseClient
    renderWith(<ReminderSettings getClient={async () => failing} />)
    await waitFor(() => expect(screen.getByText(REMINDER_SETTINGS_LOAD_FAILED)).toBeInTheDocument())
  })

  it('payload converts lead days to integers', () => {
    expect(toReminderSettingsPayload(toReminderSettingsPayloadInput()).loan_lead_days).toBe(2)
  })
})

function toReminderSettingsPayloadInput() {
  return {
    reminders_enabled: true,
    contribution_reminders_enabled: false,
    loan_reminders_enabled: true,
    admin_schedule_digest_enabled: false,
    contribution_lead_days: '0',
    loan_lead_days: '2',
  }
}
