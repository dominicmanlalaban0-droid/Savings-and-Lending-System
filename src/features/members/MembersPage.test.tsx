import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router'
import { describe, expect, it } from 'vitest'
import { MembersPage } from './MembersPage'
import { MEMBER_COLUMNS } from './members'
import { ANA, BEN, CARLO, fakeMembersClient } from './test-utils'

function ProfileProbe() {
  const { id } = useParams()
  return <p>Profile of {id}</p>
}

function renderPage(fake = fakeMembersClient()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/admin/members']}>
        <Routes>
          <Route path="/admin/members" element={<MembersPage getClient={fake.getClient} />} />
          <Route path="/admin/members/:id" element={<ProfileProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fake
}

/** Member IDs of the rendered body rows, in order. */
function memberIds(): string[] {
  const [, body] = screen.getAllByRole('rowgroup')
  return within(body!)
    .queryAllByRole('row')
    .map((row) => within(row).getAllByRole('cell')[0]!.textContent ?? '')
}

describe('MembersPage', () => {
  it('lists members with the M2 columns and a status badge', async () => {
    const fake = renderPage()
    expect(await screen.findByText('Fake Ana Reyes')).toBeInTheDocument()
    expect(fake.from).toHaveBeenCalledWith('members')
    expect(fake.select).toHaveBeenCalledWith(MEMBER_COLUMNS)
    for (const header of [
      'Member ID',
      'Full name',
      'Contact number',
      'Email',
      'Date joined',
      'Status',
    ]) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument()
    }
    const row = screen.getByRole('row', { name: 'M-000001 Fake Ana Reyes' })
    expect(within(row).getByText('0917 111 2222')).toBeInTheDocument()
    expect(within(row).getByText('fake.ana@example.test')).toBeInTheDocument()
    expect(within(row).getByText('Jan 15, 2026')).toBeInTheDocument()
    expect(within(row).getByText('Active')).toHaveAttribute('data-tone', 'success')
    expect(memberIds()).toEqual(['M-000001', 'M-000002', 'M-000003'])
  })

  it('searches by name, Member ID and email', async () => {
    renderPage()
    await screen.findByText('Fake Ana Reyes')
    const search = screen.getByRole('searchbox', { name: 'Search Members' })

    fireEvent.change(search, { target: { value: 'carlo' } })
    expect(memberIds()).toEqual([CARLO.member_code])
    fireEvent.change(search, { target: { value: 'm-000002' } })
    expect(memberIds()).toEqual([BEN.member_code])
    fireEvent.change(search, { target: { value: 'fake.ana@' } })
    expect(memberIds()).toEqual([ANA.member_code])
  })

  it('filters by status', async () => {
    renderPage()
    await screen.findByText('Fake Ana Reyes')
    const filter = screen.getByLabelText('Filter by status')
    expect(
      within(filter)
        .getAllByRole('option')
        .map((o) => o.getAttribute('value')),
    ).toEqual(['all', 'active', 'inactive', 'suspended'])

    fireEvent.change(filter, { target: { value: 'active' } })
    expect(memberIds()).toEqual([ANA.member_code])
    fireEvent.change(filter, { target: { value: 'inactive' } })
    expect(memberIds()).toEqual([BEN.member_code])
    fireEvent.change(filter, { target: { value: 'suspended' } })
    expect(memberIds()).toEqual([CARLO.member_code])
    fireEvent.change(filter, { target: { value: 'all' } })
    expect(memberIds()).toHaveLength(3)
  })

  it('sorts by date joined', async () => {
    renderPage(fakeMembersClient({ rows: [CARLO, ANA, BEN] }))
    await screen.findByText('Fake Ana Reyes')
    const header = screen.getByRole('columnheader', { name: 'Date joined' })
    fireEvent.click(within(header).getByRole('button'))
    expect(memberIds()).toEqual(['M-000001', 'M-000002', 'M-000003'])
    fireEvent.click(within(header).getByRole('button'))
    expect(memberIds()).toEqual(['M-000003', 'M-000002', 'M-000001'])
  })

  it('opens the profile when a row is clicked', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('row', { name: 'M-000002 Fake Ben Cruz' }))
    expect(await screen.findByText(`Profile of ${BEN.id}`)).toBeInTheDocument()
  })

  it('has no delete or address anywhere', async () => {
    renderPage()
    await screen.findByText('Fake Ana Reyes')
    expect(screen.queryByRole('button', { name: /delete|remove/i })).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/address/i)
  })
})
