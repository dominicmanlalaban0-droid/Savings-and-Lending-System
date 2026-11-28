import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { SETTINGS_COLUMNS, type SystemSettings } from './settings'
import { D18_EXPLANATION, OVERDUE_MATURITY_EXPLANATION } from './settings'
import {
  ADMIN_LINK_EXPLANATION,
  LINK_FAILED,
  LINK_SAVED,
  SAVE_FAILED,
  SAVE_SUCCESS,
  SettingsPage,
} from './SettingsPage'
import { useSettings } from './useSettings'

const SEEDED: SystemSettings = {
  org_name: 'Savings & Lending',
  currency: 'PHP',
  locale: 'en-PH',
  member_code_prefix: 'M-',
  member_code_digits: 6,
  default_interest_rate_monthly: '5.0000',
  default_interest_method: 'daily_outstanding',
  member_interest_rate_monthly: '5.0000',
  nonmember_interest_rate_monthly: '10.0000',
  day_count_convention: 'actual_days_in_month',
  interest_compounding: false,
  allocation_order: ['penalty', 'interest', 'principal'],
  grace_period_days: 5,
  penalty_enabled: false,
  penalty_rate_monthly: '0.0000',
  reserve_percent: '0.00',
  require_second_admin_for_admin_loans: false,
  overdue_on_maturity_balance: true,
  updated_at: '2026-11-27T00:00:00Z',
  updated_by: null,
}

type Result = { data: unknown; error: { message: string } | null }

const ADMIN_ID = 'a0000001-0000-4000-8000-000000000001'
const ADMINS = [{ id: ADMIN_ID, linked_member_id: null as string | null }]
const MEMBERS = [
  { id: 'm-1', member_code: 'M-000001', full_name: 'Fake One' },
  { id: 'm-3', member_code: 'M-000003', full_name: 'Admin Person (Test)' },
]

function fakeClient(
  opts: { load?: Result; save?: Result; admins?: typeof ADMINS; linkError?: string } = {},
) {
  const loadSingle = vi.fn(async () => opts.load ?? { data: SEEDED, error: null })
  const saveSingle = vi.fn(async () => opts.save ?? { data: SEEDED, error: null })
  const saveSelect = vi.fn(() => ({ single: saveSingle }))
  const eq = vi.fn(() => ({ select: saveSelect }))
  const update = vi.fn((payload: Record<string, unknown>) => {
    void payload
    return { eq }
  })
  const select = vi.fn(() => ({ single: loadSingle }))
  const profilesOrder = vi.fn(async () => ({ data: opts.admins ?? ADMINS, error: null }))
  const profilesEq = vi.fn(() => ({ order: profilesOrder }))
  const profilesSelect = vi.fn(() => ({ eq: profilesEq }))
  const membersOrder = vi.fn(async () => ({ data: MEMBERS, error: null }))
  const from = vi.fn((table: string) => {
    if (table === 'profiles') return { select: profilesSelect }
    if (table === 'members') return { select: () => ({ order: membersOrder }) }
    return { select, update }
  })
  const rpc = vi.fn(async (fn: string, args?: unknown) => {
    void args
    if (fn !== 'set_admin_member_link') throw new Error(`unexpected rpc ${fn}`)
    return { data: null, error: opts.linkError ? { message: opts.linkError } : null }
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return {
    from,
    select,
    update,
    eq,
    saveSelect,
    rpc,
    profilesEq,
    profilesOrder,
    getClient: async () => client,
  }
}

function renderPage(fake: ReturnType<typeof fakeClient>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <SettingsPage getClient={fake.getClient} />
    </QueryClientProvider>,
  )
}

const field = (label: string | RegExp) => screen.getByLabelText(label) as HTMLInputElement
const change = (label: string | RegExp, value: string) =>
  fireEvent.change(field(label), { target: { value } })
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))

describe('useSettings', () => {
  it('loads the settings row with numeric columns as text', async () => {
    const fake = fakeClient()
    const qc = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useSettings(fake.getClient), { wrapper })
    await waitFor(() => expect(result.current.data).toEqual(SEEDED))
    expect(fake.from).toHaveBeenCalledWith('system_settings')
    expect(fake.select).toHaveBeenCalledWith(SETTINGS_COLUMNS)
  })
})

describe('SettingsPage', () => {
  it('shows the loaded settings', async () => {
    renderPage(fakeClient())
    expect(await screen.findByDisplayValue('Savings & Lending')).toBeInTheDocument()
    expect(field('Currency').value).toBe('PHP')
    expect(field('Currency')).toBeDisabled()
    expect(field('Grace period (days)').value).toBe('5')
    expect(field('Allocation step 1').value).toBe('penalty')
    expect(field('Allocation step 3').value).toBe('principal')
    expect(field('Member interest rate (% per month)').value).toBe('5.0000')
    expect(field('Non-member interest rate (% per month)').value).toBe('10.0000')
    expect(field('Daily rate convention').value).toBe('actual_days_in_month')
    expect(field('Interest method')).toBeDisabled()
    expect(screen.queryByLabelText(/Default interest/)).not.toBeInTheDocument()
  })

  it('offers exactly the three day-count conventions', async () => {
    renderPage(fakeClient())
    await screen.findByDisplayValue('Savings & Lending')
    const options = [...(field('Daily rate convention') as unknown as HTMLSelectElement).options]
    expect(options.map((o) => o.value)).toEqual([
      'actual_days_in_month',
      'actual_365',
      'thirty_day',
    ])
  })

  it('shows an error when loading fails', async () => {
    renderPage(fakeClient({ load: { data: null, error: { message: 'boom' } } }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load settings. boom')
  })

  it('blocks invalid values and does not call update', async () => {
    const fake = fakeClient()
    renderPage(fake)
    await screen.findByDisplayValue('Savings & Lending')
    change('Reserve (% of profit)', '100.01')
    change('Member interest rate (% per month)', '-1')
    change('Non-member interest rate (% per month)', '100')
    change('Penalty rate (% per month)', '2')
    change('Allocation step 2', 'penalty')
    submit()
    expect(
      await screen.findByText('Enter a percentage from 0 to 100, up to 2 decimal places.'),
    ).toBeInTheDocument()
    expect(
      screen.getAllByText('Enter a rate from 0 to below 100, up to 4 decimal places.'),
    ).toHaveLength(2)
    expect(screen.getByText('Set the penalty rate to 0 or enable penalties.')).toBeInTheDocument()
    expect(
      screen.getByText('Each of penalty, interest and principal must appear exactly once.'),
    ).toBeInTheDocument()
    expect(fake.update).not.toHaveBeenCalled()
  })

  it('saves valid values as exact decimal strings and confirms', async () => {
    const saved: SystemSettings = {
      ...SEEDED,
      reserve_percent: '12.50',
      default_interest_rate_monthly: '4.5000',
      member_interest_rate_monthly: '4.5000',
      nonmember_interest_rate_monthly: '12.2500',
      day_count_convention: 'actual_365',
      allocation_order: ['interest', 'penalty', 'principal'],
    }
    const fake = fakeClient({ save: { data: saved, error: null } })
    renderPage(fake)
    await screen.findByDisplayValue('Savings & Lending')
    change('Reserve (% of profit)', '12.50')
    change('Member interest rate (% per month)', '4.5')
    change('Non-member interest rate (% per month)', '12.25')
    change('Daily rate convention', 'actual_365')
    change('Allocation step 1', 'interest')
    change('Allocation step 2', 'penalty')
    submit()

    expect(await screen.findByRole('status')).toHaveTextContent(SAVE_SUCCESS)
    expect(fake.update).toHaveBeenCalledTimes(1)
    expect(fake.update).toHaveBeenCalledWith({
      org_name: 'Savings & Lending',
      locale: 'en-PH',
      member_code_prefix: 'M-',
      member_code_digits: 6,
      member_interest_rate_monthly: '4.5',
      nonmember_interest_rate_monthly: '12.25',
      day_count_convention: 'actual_365',
      allocation_order: ['interest', 'penalty', 'principal'],
      grace_period_days: 5,
      penalty_enabled: false,
      penalty_rate_monthly: '0.0000',
      reserve_percent: '12.50',
      require_second_admin_for_admin_loans: false,
      overdue_on_maturity_balance: true,
    })
    expect(fake.eq).toHaveBeenCalledWith('id', true)
    expect(fake.saveSelect).toHaveBeenCalledWith(SETTINGS_COLUMNS)
    await waitFor(() => expect(field('Member interest rate (% per month)').value).toBe('4.5000'))
    expect(field('Non-member interest rate (% per month)').value).toBe('12.2500')
  })

  it('shows the server error when the save is rejected', async () => {
    const fake = fakeClient({
      save: { data: null, error: { message: 'new row violates row-level security policy' } },
    })
    renderPage(fake)
    await screen.findByDisplayValue('Savings & Lending')
    change('Grace period (days)', '7')
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      `${SAVE_FAILED} new row violates row-level security policy`,
    )
  })

  it('shows the D18 toggle OFF by default with its explanation, and saves it', async () => {
    const saved: SystemSettings = { ...SEEDED, require_second_admin_for_admin_loans: true }
    const fake = fakeClient({ save: { data: saved, error: null } })
    renderPage(fake)
    await screen.findByDisplayValue('Savings & Lending')
    const toggle = screen.getByLabelText(
      'Require a different administrator for loans of an administrator',
    ) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(toggle).toHaveAccessibleDescription(`${D18_EXPLANATION} Off by default.`)
    fireEvent.click(toggle)
    submit()
    expect(await screen.findByRole('status')).toHaveTextContent(SAVE_SUCCESS)
    expect(fake.update).toHaveBeenCalledWith(
      expect.objectContaining({ require_second_admin_for_admin_loans: true }),
    )
    await waitFor(() => expect(toggle.checked).toBe(true))
  })

  it('shows the D19 maturity rule ON by default with its explanation, and saves it OFF', async () => {
    const saved: SystemSettings = { ...SEEDED, overdue_on_maturity_balance: false }
    const fake = fakeClient({ save: { data: saved, error: null } })
    renderPage(fake)
    await screen.findByDisplayValue('Savings & Lending')
    const toggle = screen.getByLabelText(
      'Overdue when a balance remains after the final reminder date + grace period',
    ) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    expect(toggle).toHaveAccessibleDescription(`${OVERDUE_MATURITY_EXPLANATION} On by default.`)
    fireEvent.click(toggle)
    submit()
    expect(await screen.findByRole('status')).toHaveTextContent(SAVE_SUCCESS)
    expect(fake.update).toHaveBeenCalledWith(
      expect.objectContaining({ overdue_on_maturity_balance: false }),
    )
    await waitFor(() => expect(toggle.checked).toBe(false))
  })

  it('links an admin account to a member record through the RPC (D18)', async () => {
    const fake = fakeClient()
    renderPage(fake)
    const select = (await screen.findByLabelText(
      /Personal member record of admin account a0000001/,
    )) as HTMLSelectElement
    expect(fake.profilesEq).toHaveBeenCalledWith('role', 'admin')
    expect(select.value).toBe('')
    const save = screen.getByRole('button', { name: 'Save link' })
    expect(save).toBeDisabled()
    fireEvent.change(select, { target: { value: 'm-3' } })
    fireEvent.click(save)
    expect(await screen.findByText(LINK_SAVED)).toBeInTheDocument()
    expect(fake.rpc).toHaveBeenCalledWith('set_admin_member_link', {
      p_admin_profile_id: ADMIN_ID,
      p_member_id: 'm-3',
    })
    // The admin list is refreshed after saving.
    await waitFor(() => expect(fake.profilesOrder).toHaveBeenCalledTimes(2))
  })

  it('explains the mandatory, set-once link and never offers clearing it (D18)', async () => {
    const fake = fakeClient({
      admins: [{ id: ADMIN_ID, linked_member_id: 'm-3' }],
      linkError:
        'your personal member record is already linked: only a different administrator can change it',
    })
    renderPage(fake)
    const select = (await screen.findByLabelText(
      /Personal member record of admin account/,
    )) as HTMLSelectElement
    expect(screen.getByText(ADMIN_LINK_EXPLANATION)).toBeInTheDocument()
    expect(ADMIN_LINK_EXPLANATION).toMatch(/before they can approve or reject loans/)
    expect(ADMIN_LINK_EXPLANATION).toMatch(/Set-once/)
    await waitFor(() => expect(select.value).toBe('m-3'))
    expect([...select.options].map((o) => o.value)).toEqual(['m-1', 'm-3'])
    fireEvent.change(select, { target: { value: 'm-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      `${LINK_FAILED} your personal member record is already linked`,
    )
    expect(fake.rpc).toHaveBeenCalledWith('set_admin_member_link', {
      p_admin_profile_id: ADMIN_ID,
      p_member_id: 'm-1',
    })
  })
})
