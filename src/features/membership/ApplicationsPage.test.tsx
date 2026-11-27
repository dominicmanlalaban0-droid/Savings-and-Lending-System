import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { ApplicationsPage, PASSWORD_WARNING } from './ApplicationsPage'
import { APPLICATION_COLUMNS, approveApplication, type MembershipApplication } from './applications'

const PENDING: MembershipApplication = {
  id: '6f0c2a52-6a37-4d3e-9a43-0d2a1d8f9b10',
  full_name: 'Fake Pending Applicant',
  contact_number: '0917 111 2222',
  email: 'fake.pending@example.test',
  notes: 'Fake notes',
  status: 'pending',
  submitted_at: '2026-11-27T01:00:00Z',
  reviewed_at: null,
  review_remarks: null,
  member: null,
}
const APPROVED: MembershipApplication = {
  ...PENDING,
  id: '7f0c2a52-6a37-4d3e-9a43-0d2a1d8f9b11',
  full_name: 'Fake Approved Applicant',
  email: 'fake.approved@example.test',
  status: 'approved',
  reviewed_at: '2026-11-27T02:00:00Z',
  member: { member_code: 'M-000007' },
}

const SECRET = 'TempPassw0rdTempPass'

type InvokeResult = { data: unknown; error: unknown }

function fakeClient(
  opts: {
    rows?: MembershipApplication[]
    invoke?: InvokeResult
    rpc?: { error: { message: string } | null }
  } = {},
) {
  const eq = vi.fn((_col: string, value: string) =>
    Promise.resolve({
      data: (opts.rows ?? [PENDING]).filter((r) => r.status === value),
      error: null,
    }),
  )
  const order = vi.fn(() => {
    const all = Promise.resolve({ data: opts.rows ?? [PENDING], error: null })
    return Object.assign(all, { eq })
  })
  const select = vi.fn(() => ({ order }))
  const from = vi.fn(() => ({ select }))
  const invoke = vi.fn(async (name: string, options: { body: unknown }): Promise<InvokeResult> => {
    void name
    void options
    return (
      opts.invoke ?? {
        data: { member_code: 'M-000042', email: PENDING.email, temporary_password: SECRET },
        error: null,
      }
    )
  })
  const rpc = vi.fn(async (fn: string, args: unknown) => {
    void fn
    void args
    return opts.rpc ?? { error: null }
  })
  const client = { from, rpc, functions: { invoke } } as unknown as TypedSupabaseClient
  return { from, select, order, eq, invoke, rpc, client, getClient: async () => client }
}

function renderPage(fake: ReturnType<typeof fakeClient>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ApplicationsPage getClient={fake.getClient} />
    </QueryClientProvider>,
  )
  return qc
}

describe('ApplicationsPage', () => {
  it('lists pending applications by default and filters by status', async () => {
    const fake = fakeClient({ rows: [PENDING, APPROVED] })
    renderPage(fake)
    expect(await screen.findByText('Fake Pending Applicant')).toBeInTheDocument()
    expect(screen.queryByText('Fake Approved Applicant')).not.toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('membership_applications')
    expect(fake.select).toHaveBeenCalledWith(APPLICATION_COLUMNS)
    expect(fake.eq).toHaveBeenCalledWith('status', 'pending')

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'approved' } })
    expect(await screen.findByText('Fake Approved Applicant')).toBeInTheDocument()
    expect(screen.getByText('M-000007')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Approve Fake Approved/ })).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'all' } })
    await waitFor(() => expect(screen.getByText('Fake Pending Applicant')).toBeInTheDocument())
    expect(screen.getByText('Fake Approved Applicant')).toBeInTheDocument()
  })

  it('approves via the Edge Function and shows the password once, then forgets it', async () => {
    const fake = fakeClient()
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const qc = renderPage(fake)

    fireEvent.click(await screen.findByRole('button', { name: 'Approve Fake Pending Applicant' }))
    const confirm = await screen.findByRole('dialog', { name: 'Approve application?' })
    fireEvent.change(within(confirm).getByLabelText('Remarks (optional)'), {
      target: { value: ' Welcome ' },
    })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Approve' }))

    const done = await screen.findByRole('dialog', { name: 'Application approved' })
    expect(fake.invoke).toHaveBeenCalledWith('approve-application', {
      body: { application_id: PENDING.id, remarks: 'Welcome' },
    })
    expect(within(done).getByTestId('temporary-password')).toHaveTextContent(SECRET)
    expect(within(done).getByText('M-000042')).toBeInTheDocument()
    expect(within(done).getByText(PASSWORD_WARNING)).toBeInTheDocument()

    fireEvent.click(within(done).getByRole('button', { name: 'Copy temporary password' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SECRET))

    // Not kept in the query or mutation cache.
    const cached = JSON.stringify([
      qc
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
      qc
        .getMutationCache()
        .getAll()
        .map((m) => m.state.data),
    ])
    expect(cached).not.toContain(SECRET)

    fireEvent.click(within(done).getByRole('button', { name: 'Done' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Application approved' }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument()
    expect(document.body.innerHTML).not.toContain(SECRET)
  })

  it('shows the function error and no credentials when approval fails', async () => {
    const context = new Response(
      JSON.stringify({ error: 'This application has already been approved.' }),
      {
        status: 409,
      },
    )
    const fake = fakeClient({
      invoke: { data: null, error: Object.assign(new Error('x'), { context }) },
    })
    renderPage(fake)
    fireEvent.click(await screen.findByRole('button', { name: 'Approve Fake Pending Applicant' }))
    const confirm = await screen.findByRole('dialog', { name: 'Approve application?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Approve' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(
      'This application has already been approved.',
    )
    expect(screen.queryByRole('dialog', { name: 'Application approved' })).not.toBeInTheDocument()
  })

  it('reject requires remarks, then calls reject_application', async () => {
    const fake = fakeClient()
    renderPage(fake)
    fireEvent.click(await screen.findByRole('button', { name: 'Reject Fake Pending Applicant' }))
    const modal = await screen.findByRole('dialog', { name: 'Reject application' })
    fireEvent.click(within(modal).getByRole('button', { name: 'Reject' }))
    expect(
      await within(modal).findByText('Enter the reason for rejecting this application.'),
    ).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()

    fireEvent.change(within(modal).getByLabelText('Remarks (required)'), {
      target: { value: '  Incomplete details  ' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Reject' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('reject_application', {
        p_application_id: PENDING.id,
        p_remarks: 'Incomplete details',
      }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Reject application' })).not.toBeInTheDocument(),
    )
  })

  it('shows a reject error from the database', async () => {
    const fake = fakeClient({
      rpc: { error: { message: 'membership application has already been rejected' } },
    })
    renderPage(fake)
    fireEvent.click(await screen.findByRole('button', { name: 'Reject Fake Pending Applicant' }))
    const modal = await screen.findByRole('dialog', { name: 'Reject application' })
    fireEvent.change(within(modal).getByLabelText('Remarks (required)'), {
      target: { value: 'No' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Reject' }))
    expect(await within(modal).findByRole('alert')).toHaveTextContent('already been rejected')
  })
})

describe('approveApplication', () => {
  it('omits blank remarks and rejects malformed responses', async () => {
    const fake = fakeClient({ invoke: { data: { member_code: 'M-1' }, error: null } })
    await expect(approveApplication(fake.client, PENDING.id, '   ')).rejects.toThrow(
      'Could not approve the application',
    )
    expect(fake.invoke).toHaveBeenCalledWith('approve-application', {
      body: { application_id: PENDING.id },
    })
  })
})
