import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'
import { MEMBER_TOTALS_COLUMNS } from '@/features/contributions/summaries'
import {
  CONTRIBUTIONS_SUMMARY_NOTE,
  FINANCIAL_SUMMARY_DESCRIPTION,
  LOANS_SUMMARY_NOTE,
  MemberProfilePage,
  TOTALS_LOAD_FAILED,
} from './MemberProfilePage'
import { ANA, BEN, fakeMembersClient } from './test-utils'

function renderProfile(id = ANA.id, fake = fakeMembersClient()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/admin/members/${id}`]}>
        <Routes>
          <Route
            path="/admin/members/:id"
            element={<MemberProfilePage getClient={fake.getClient} />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fake
}

function statCard(container: HTMLElement, label: string) {
  return within(container).getByRole('heading', { name: label }).closest('section')
}

async function openEdit() {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  return screen.findByRole('dialog', { name: 'Edit member' })
}

describe('MemberProfilePage', () => {
  it('shows every M2 field and no address or delete', async () => {
    const fake = renderProfile()
    expect(await screen.findByRole('heading', { level: 1, name: ANA.full_name })).toBeVisible()
    expect(fake.selectEq).toHaveBeenCalledWith('id', ANA.id)
    const details = screen.getByRole('region', { name: 'Member details' })
    for (const label of [
      'Member ID',
      'Full name',
      'Contact number',
      'Email',
      'Date joined',
      'Membership status',
      'Notes',
    ]) {
      expect(within(details).getByText(label)).toBeInTheDocument()
    }
    expect(within(details).getByTestId('member-code')).toHaveTextContent('M-000001')
    expect(within(details).getByText('0917 111 2222')).toBeInTheDocument()
    expect(within(details).getByText('fake.ana@example.test')).toBeInTheDocument()
    expect(within(details).getByText('Jan 15, 2026')).toBeInTheDocument()
    expect(within(details).getByText('Founding member')).toBeInTheDocument()
    expect(within(details).getByText('Active')).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: /delete|remove/i })).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/address/i)
    expect(fake.del).not.toHaveBeenCalled()
  })

  it('shows a not-found message for an unknown id', async () => {
    renderProfile('missing')
    expect(await screen.findByRole('alert')).toHaveTextContent('Member not found.')
  })

  it('financial summary: real verified totals; loan figures stay placeholders', async () => {
    const fake = renderProfile(
      ANA.id,
      fakeMembersClient({
        totals: {
          [ANA.id]: { contributions: '150000', withdrawals: '25050', savings: '124950' },
        },
      }),
    )
    const summary = await screen.findByRole('region', { name: 'Financial summary' })
    expect(within(summary).getByText(FINANCIAL_SUMMARY_DESCRIPTION)).toBeInTheDocument()
    await waitFor(() =>
      expect(statCard(summary, 'Total Contributions')).toHaveTextContent('₱1,500.00'),
    )
    expect(statCard(summary, 'Total Savings')).toHaveTextContent('₱1,249.50')
    expect(statCard(summary, 'Total Contributions')).toHaveTextContent(CONTRIBUTIONS_SUMMARY_NOTE)
    expect(fake.from).toHaveBeenCalledWith('member_contribution_totals')
    expect(fake.totalsSelect).toHaveBeenCalledWith(MEMBER_TOTALS_COLUMNS)
    expect(fake.totalsEq).toHaveBeenCalledWith('member_id', ANA.id)
    for (const label of ['Outstanding Principal', 'Outstanding Interest']) {
      expect(statCard(summary, label)).toHaveTextContent('₱0.00')
      expect(statCard(summary, label)).toHaveTextContent(LOANS_SUMMARY_NOTE)
    }
    expect(statCard(summary, 'Active Loans')).toHaveTextContent(/^Active Loans0/)
  })

  it('financial summary: zero totals for a member with no verified rows', async () => {
    renderProfile(BEN.id)
    const summary = await screen.findByRole('region', { name: 'Financial summary' })
    await waitFor(() => expect(statCard(summary, 'Total Contributions')).toHaveTextContent('₱0.00'))
    expect(statCard(summary, 'Total Savings')).toHaveTextContent('₱0.00')
  })

  it('financial summary: shows an error instead of a fake zero when totals fail', async () => {
    renderProfile(ANA.id, fakeMembersClient({ totalsError: { message: 'boom' } }))
    expect(await screen.findByText(TOTALS_LOAD_FAILED)).toBeInTheDocument()
    const summary = screen.getByRole('region', { name: 'Financial summary' })
    expect(statCard(summary, 'Total Contributions')).toHaveTextContent('—')
    expect(statCard(summary, 'Total Contributions')).not.toHaveTextContent('₱0.00')
  })

  it('edit form: Member ID / date joined are not editable and there is no address field', async () => {
    renderProfile()
    const modal = await openEdit()
    const labels = within(modal)
      .getAllByRole('textbox')
      .map((el) => el.id)
    expect(labels).toEqual(['edit-full-name', 'edit-contact', 'edit-email', 'edit-notes'])
    expect(within(modal).queryByLabelText(/member id/i)).not.toBeInTheDocument()
    expect(within(modal).queryByLabelText(/date joined/i)).not.toBeInTheDocument()
    expect(within(modal).queryByLabelText(/address/i)).not.toBeInTheDocument()
    expect(within(modal).getByText(/Member ID and date joined cannot be changed/)).toBeVisible()
  })

  it('edit validation blocks bad input and sends nothing', async () => {
    const fake = renderProfile()
    const modal = await openEdit()
    fireEvent.change(within(modal).getByLabelText('Full name'), { target: { value: ' A ' } })
    fireEvent.change(within(modal).getByLabelText('Contact number'), {
      target: { value: 'call me' },
    })
    fireEvent.change(within(modal).getByLabelText('Email'), { target: { value: 'not-an-email' } })
    fireEvent.change(within(modal).getByLabelText('Notes'), {
      target: { value: 'x'.repeat(1001) },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Save' }))

    expect(await within(modal).findByText(/at least 2 characters/)).toBeInTheDocument()
    expect(within(modal).getByText(/valid contact number/)).toBeInTheDocument()
    expect(within(modal).getByText('Enter a valid email address.')).toBeInTheDocument()
    expect(within(modal).getByText('Use at most 1000 characters.')).toBeInTheDocument()
    expect(within(modal).getByLabelText('Full name')).toHaveAttribute('aria-invalid', 'true')
    expect(fake.update).not.toHaveBeenCalled()
  })

  it('saves only the editable fields (trimmed, blanks → null) and refreshes the profile', async () => {
    const fake = renderProfile()
    const modal = await openEdit()
    fireEvent.change(within(modal).getByLabelText('Full name'), {
      target: { value: '  Fake Ana Reyes-Lim ' },
    })
    fireEvent.change(within(modal).getByLabelText('Contact number'), { target: { value: '' } })
    fireEvent.change(within(modal).getByLabelText('Email'), {
      target: { value: 'fake.ana.lim@example.test' },
    })
    fireEvent.change(within(modal).getByLabelText('Notes'), { target: { value: '   ' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(fake.update).toHaveBeenCalledTimes(1))
    expect(fake.update).toHaveBeenCalledWith({
      full_name: 'Fake Ana Reyes-Lim',
      contact_number: null,
      email: 'fake.ana.lim@example.test',
    })
    const payload = fake.update.mock.calls[0]![0]
    // Notes are admin-only (S12): never written to `members`, only via the set_member_notes RPC.
    expect(Object.keys(payload).sort()).toEqual(['contact_number', 'email', 'full_name'])
    await waitFor(() => expect(fake.rpc).toHaveBeenCalledTimes(1))
    expect(fake.rpc).toHaveBeenCalledWith('set_member_notes', { p_member_id: ANA.id, p_notes: '' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Edit member' })).not.toBeInTheDocument(),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Fake Ana Reyes-Lim' }),
    ).toBeVisible()
  })

  it('saves edited notes through set_member_notes and shows them', async () => {
    const fake = renderProfile()
    const modal = await openEdit()
    fireEvent.change(within(modal).getByLabelText('Notes'), {
      target: { value: ' Prefers e-wallet ' },
    })
    fireEvent.click(within(modal).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('set_member_notes', {
        p_member_id: ANA.id,
        p_notes: 'Prefers e-wallet',
      }),
    )
    expect(fake.update.mock.calls[0]![0]).not.toHaveProperty('notes')
    const details = screen.getByRole('region', { name: 'Member details' })
    expect(await within(details).findByText('Prefers e-wallet')).toBeInTheDocument()
  })

  it('shows a notes save error and keeps the edit form open', async () => {
    renderProfile(ANA.id, fakeMembersClient({ notesError: { message: 'only admins' } }))
    const modal = await openEdit()
    fireEvent.click(within(modal).getByRole('button', { name: 'Save' }))
    expect(await within(modal).findByRole('alert')).toHaveTextContent('only admins')
  })

  it('shows a database error and keeps the edit form open', async () => {
    renderProfile(ANA.id, fakeMembersClient({ updateError: { message: 'permission denied' } }))
    const modal = await openEdit()
    fireEvent.click(within(modal).getByRole('button', { name: 'Save' }))
    expect(await within(modal).findByRole('alert')).toHaveTextContent('permission denied')
  })

  it('changes status only after confirmation', async () => {
    const fake = renderProfile()
    await screen.findByRole('heading', { level: 1, name: ANA.full_name })
    const actions = screen.getByRole('group', { name: 'Status actions' })
    expect(
      within(actions)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Deactivate', 'Suspend'])

    // Cancel: nothing is sent.
    fireEvent.click(within(actions).getByRole('button', { name: 'Suspend' }))
    let confirm = await screen.findByRole('dialog', { name: 'Suspend member?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(fake.update).not.toHaveBeenCalled()

    // Confirm: only the status is sent.
    fireEvent.click(within(actions).getByRole('button', { name: 'Deactivate' }))
    confirm = await screen.findByRole('dialog', { name: 'Deactivate member?' })
    expect(confirm).toHaveTextContent(`deactivate ${ANA.full_name} (${ANA.member_code})`)
    fireEvent.click(within(confirm).getByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(fake.update).toHaveBeenCalledWith({ status: 'inactive' }))
    expect(fake.rpc).not.toHaveBeenCalled()
    const details = screen.getByRole('region', { name: 'Member details' })
    expect(await within(details).findByText('Inactive')).toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: 'Status actions' }))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Activate', 'Suspend'])
  })

  it('offers Activate for an inactive member', async () => {
    const fake = renderProfile(BEN.id)
    const actions = await screen.findByRole('group', { name: 'Status actions' })
    fireEvent.click(within(actions).getByRole('button', { name: 'Activate' }))
    const confirm = await screen.findByRole('dialog', { name: 'Activate member?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Activate' }))
    await waitFor(() => expect(fake.update).toHaveBeenCalledWith({ status: 'active' }))
  })
})
