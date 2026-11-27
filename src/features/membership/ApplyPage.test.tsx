import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '@/app/auth/auth-context'
import { AppRoutes } from '@/app/router'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  applicationErrorMessage,
  applicationSchema,
  DUPLICATE_PENDING,
  INVALID_DETAILS,
  RATE_LIMITED,
  SUBMIT_FAILED,
} from './application'
import { ApplyPage, NO_ADDRESS_NOTE } from './ApplyPage'

// The real client is never needed: every submit goes through an injected fake.
vi.mock('@/lib/supabase', () => ({ supabase: {} }))

type InsertResult = { data: null; error: { code?: string; message: string } | null }

function fakeClient(result: InsertResult = { data: null, error: null }) {
  // `.insert()` resolves directly (no `.select()` → Prefer: return=minimal).
  const insert = vi.fn(async (row: Record<string, unknown>) => {
    void row
    return result
  })
  const select = vi.fn()
  const from = vi.fn(() => ({ insert, select }))
  const client = { from } as unknown as TypedSupabaseClient
  return { from, insert, select, getClient: vi.fn(async () => client) }
}

function renderPage(fake: ReturnType<typeof fakeClient>) {
  return render(
    <MemoryRouter>
      <ApplyPage getClient={fake.getClient} />
    </MemoryRouter>,
  )
}

const change = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Submit application' }))

function fillValid() {
  change('Full name', '  Fake Applicant ')
  change('Contact number', '+63 917 123 4567')
  change('Email', ' Fake.Applicant@Example.TEST ')
}

describe('applicationSchema', () => {
  const base = {
    full_name: 'Fake Applicant',
    contact_number: '0917-123-4567',
    email: 'a@example.test',
    notes: '',
  }
  it.each(['0917 123 4567', '+63 917 123 4567', '0917-123-4567', '1234567'])(
    'accepts contact number %s',
    (contact_number) => {
      expect(applicationSchema.safeParse({ ...base, contact_number }).success).toBe(true)
    },
  )
  it.each([
    '12-34',
    '0917 abc 4567',
    '+63 917 123 4567 8901',
    '++639171234567',
    '0917-',
    '1-2-3-4',
  ])('rejects contact number %s', (contact_number) => {
    expect(applicationSchema.safeParse({ ...base, contact_number }).success).toBe(false)
  })
  it('rejects a one-character name, a 121-character name and notes over 1000 characters', () => {
    expect(applicationSchema.safeParse({ ...base, full_name: 'F' }).success).toBe(false)
    expect(applicationSchema.safeParse({ ...base, full_name: 'x'.repeat(121) }).success).toBe(false)
    expect(applicationSchema.safeParse({ ...base, notes: 'x'.repeat(1001) }).success).toBe(false)
    expect(applicationSchema.safeParse({ ...base, notes: 'x'.repeat(1000) }).success).toBe(true)
  })
  it('has no address field', () => {
    expect(Object.keys(applicationSchema.shape).some((k) => /address/i.test(k))).toBe(false)
  })
})

describe('applicationErrorMessage', () => {
  it('maps database error codes to friendly messages', () => {
    expect(applicationErrorMessage({ code: '23505' })).toBe(DUPLICATE_PENDING)
    expect(applicationErrorMessage({ code: 'PT429' })).toBe(RATE_LIMITED)
    expect(applicationErrorMessage({ code: '23514' })).toBe(INVALID_DETAILS)
    expect(applicationErrorMessage({ code: '42501' })).toBe(SUBMIT_FAILED)
    expect(applicationErrorMessage({})).toBe(SUBMIT_FAILED)
  })
})

describe('<ApplyPage />', () => {
  it('states that no home address is collected and has no address field', () => {
    renderPage(fakeClient())
    expect(screen.getByText(new RegExp(NO_ADDRESS_NOTE))).toBeInTheDocument()
    expect(screen.queryByLabelText(/address/i)).toBeNull()
  })

  it('shows validation errors and does not submit invalid input', async () => {
    const fake = fakeClient()
    renderPage(fake)
    change('Full name', 'F')
    change('Contact number', '12ab')
    change('Email', 'not-an-email')
    submit()
    expect(await screen.findByText('Enter your full name.')).toBeInTheDocument()
    expect(screen.getByText(/Enter a valid contact number/)).toBeInTheDocument()
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument()
    expect(screen.getByLabelText('Full name')).toHaveAttribute('aria-invalid', 'true')
    expect(fake.insert).not.toHaveBeenCalled()
  })

  it('requires every mandatory field', async () => {
    const fake = fakeClient()
    renderPage(fake)
    submit()
    expect(await screen.findByText('Enter your contact number.')).toBeInTheDocument()
    expect(screen.getByText('Enter your email address.')).toBeInTheDocument()
    expect(fake.insert).not.toHaveBeenCalled()
  })

  it('submits only the applicant columns (trimmed, email lower-cased) without reading back', async () => {
    const fake = fakeClient()
    renderPage(fake)
    fillValid()
    change('Notes (optional)', '  Referred by a fake member  ')
    submit()
    expect(await screen.findByText(/your application was submitted/)).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('membership_applications')
    expect(fake.insert).toHaveBeenCalledTimes(1)
    expect(fake.insert.mock.calls[0]?.[0]).toEqual({
      full_name: 'Fake Applicant',
      contact_number: '+63 917 123 4567',
      email: 'fake.applicant@example.test',
      notes: 'Referred by a fake member',
    })
    // No `.select()` chained → supabase-js sends Prefer: return=minimal.
    expect(fake.select).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent(/pending review/)
    expect(screen.queryByRole('button', { name: 'Submit application' })).toBeNull()
  })

  it('sends empty notes as null', async () => {
    const fake = fakeClient()
    renderPage(fake)
    fillValid()
    submit()
    await waitFor(() => expect(fake.insert).toHaveBeenCalled())
    expect(fake.insert.mock.calls[0]?.[0]).toMatchObject({ notes: null })
  })

  it.each([
    ['23505', DUPLICATE_PENDING],
    ['PT429', RATE_LIMITED],
    ['XX000', SUBMIT_FAILED],
  ])('shows a friendly error for database code %s and keeps the form', async (code, message) => {
    const fake = fakeClient({ data: null, error: { code, message: 'raw database text' } })
    renderPage(fake)
    fillValid()
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByText('raw database text')).toBeNull()
    expect(screen.getByRole('button', { name: 'Submit application' })).toBeEnabled()
    expect(screen.getByLabelText('Email')).toHaveValue('Fake.Applicant@Example.TEST')
  })

  it('shows a generic error when the client cannot be loaded', async () => {
    const fake = fakeClient()
    fake.getClient.mockRejectedValueOnce(new Error('offline'))
    renderPage(fake)
    fillValid()
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent(SUBMIT_FAILED)
  })
})

describe('/apply route', () => {
  const signedOut: AuthContextValue = {
    session: null,
    profile: null,
    role: null,
    loading: false,
    signIn: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {}),
    changePassword: vi.fn(async () => ({ error: null })),
  }

  function renderAt(path: string) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthContext.Provider value={signedOut}>
          <MemoryRouter initialEntries={[path]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    )
  }

  it('is reachable while signed out (outside the auth guards)', () => {
    renderAt('/apply')
    expect(screen.getByRole('heading', { name: 'Apply for membership' })).toBeInTheDocument()
  })

  it('is linked from the sign-in page', () => {
    renderAt('/login')
    fireEvent.click(screen.getByRole('link', { name: 'Apply for membership' }))
    expect(screen.getByRole('heading', { name: 'Apply for membership' })).toBeInTheDocument()
  })
})
