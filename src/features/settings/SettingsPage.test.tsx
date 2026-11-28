import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { SETTINGS_COLUMNS, type SystemSettings } from './settings'
import { SAVE_FAILED, SAVE_SUCCESS, SettingsPage } from './SettingsPage'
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
  updated_at: '2026-11-27T00:00:00Z',
  updated_by: null,
}

type Result = { data: unknown; error: { message: string } | null }

function fakeClient(opts: { load?: Result; save?: Result } = {}) {
  const loadSingle = vi.fn(async () => opts.load ?? { data: SEEDED, error: null })
  const saveSingle = vi.fn(async () => opts.save ?? { data: SEEDED, error: null })
  const saveSelect = vi.fn(() => ({ single: saveSingle }))
  const eq = vi.fn(() => ({ select: saveSelect }))
  const update = vi.fn((payload: Record<string, unknown>) => {
    void payload
    return { eq }
  })
  const select = vi.fn(() => ({ single: loadSingle }))
  const from = vi.fn(() => ({ select, update }))
  const client = { from } as unknown as TypedSupabaseClient
  return { from, select, update, eq, saveSelect, getClient: async () => client }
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
})
