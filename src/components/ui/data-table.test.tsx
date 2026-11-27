import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DataTable, type DataTableColumn } from './data-table'

type Row = { id: string; name: string; amount: number; status: string }

const ROWS: Row[] = Array.from({ length: 23 }, (_, i) => ({
  id: `m-${i + 1}`,
  name: `Member ${String(i + 1).padStart(2, '0')}`,
  amount: ((i * 37) % 23) * 100,
  status: i % 3 === 0 ? 'Pending' : 'Verified',
}))

const COLUMNS: DataTableColumn<Row>[] = [
  { id: 'name', header: 'Name', accessor: (r) => r.name, sortable: true },
  { id: 'amount', header: 'Amount', accessor: (r) => r.amount, sortable: true, align: 'right' },
  { id: 'status', header: 'Status', accessor: (r) => r.status },
]

function renderTable(props: Partial<React.ComponentProps<typeof DataTable<Row>>> = {}) {
  return render(
    <DataTable
      data={ROWS}
      columns={COLUMNS}
      getRowId={(r) => r.id}
      caption="Members"
      initialPageSize={10}
      {...props}
    />,
  )
}

/** Text of the first cell of each body row. */
function firstColumn(): string[] {
  const [, body] = screen.getAllByRole('rowgroup')
  return within(body!)
    .getAllByRole('row')
    .map((row) => within(row).getAllByRole('cell')[0]!.textContent ?? '')
}

describe('DataTable', () => {
  it('paginates with the chosen page size', () => {
    renderTable()
    expect(firstColumn()).toHaveLength(10)
    expect(screen.getByText('Showing 1–10 of 23')).toBeInTheDocument()
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /previous page/i })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: /next page/i }))
    expect(firstColumn()[0]).toBe('Member 11')
    fireEvent.click(screen.getByRole('button', { name: /next page/i }))
    expect(firstColumn()).toEqual(['Member 21', 'Member 22', 'Member 23'])
    expect(screen.getByRole('button', { name: /next page/i })).toBeDisabled()

    fireEvent.change(screen.getByLabelText(/rows per page/i), { target: { value: '25' } })
    expect(firstColumn()).toHaveLength(23)
    expect(screen.getByText('Page 1 of 1')).toBeInTheDocument()
  })

  it('searches across searchable columns (case-insensitive) and resets to page 1', () => {
    renderTable()
    fireEvent.click(screen.getByRole('button', { name: /next page/i }))
    fireEvent.change(screen.getByRole('searchbox', { name: /search members/i }), {
      target: { value: 'member 2' },
    })
    expect(firstColumn()).toEqual(['Member 20', 'Member 21', 'Member 22', 'Member 23'])
    expect(screen.getByText('Page 1 of 1')).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'PENDING' } })
    expect(firstColumn()).toHaveLength(8) // ids 1,4,7,...,22
  })

  it('shows a no-results message when the search matches nothing', () => {
    renderTable()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } })
    expect(screen.getByText('No results for “zzz”.')).toBeInTheDocument()
    expect(screen.getByText('0 records')).toBeInTheDocument()
  })

  it('sorts asc → desc → unsorted when a sortable header is clicked', () => {
    renderTable({ initialPageSize: 25 })
    const amountHeader = screen.getByRole('columnheader', { name: /amount/i })
    expect(amountHeader).toHaveAttribute('aria-sort', 'none')
    const amounts = () => {
      const [, body] = screen.getAllByRole('rowgroup')
      return within(body!)
        .getAllByRole('row')
        .map((r) => Number(within(r).getAllByRole('cell')[1]!.textContent))
    }
    const original = amounts()

    fireEvent.click(within(amountHeader).getByRole('button'))
    expect(amountHeader).toHaveAttribute('aria-sort', 'ascending')
    expect(amounts()).toEqual([...original].sort((a, b) => a - b))

    fireEvent.click(within(amountHeader).getByRole('button'))
    expect(amountHeader).toHaveAttribute('aria-sort', 'descending')
    expect(amounts()).toEqual([...original].sort((a, b) => b - a))

    fireEvent.click(within(amountHeader).getByRole('button'))
    expect(amountHeader).toHaveAttribute('aria-sort', 'none')
    expect(amounts()).toEqual(original)
  })

  it('sorts strings naturally and does not make unsortable columns clickable', () => {
    renderTable({ initialPageSize: 25 })
    const nameHeader = screen.getByRole('columnheader', { name: /name/i })
    fireEvent.click(within(nameHeader).getByRole('button'))
    fireEvent.click(within(nameHeader).getByRole('button'))
    expect(firstColumn()[0]).toBe('Member 23')
    expect(
      within(screen.getByRole('columnheader', { name: /status/i })).queryByRole('button'),
    ).not.toBeInTheDocument()
  })

  it('renders the empty state and custom cells', () => {
    const { unmount } = renderTable({ data: [], emptyMessage: 'No members yet.' })
    expect(screen.getByText('No members yet.')).toBeInTheDocument()
    unmount()
    renderTable({
      columns: [{ id: 'x', header: 'X', accessor: (r) => r.name, cell: (r) => <b>{r.id}</b> }],
    })
    expect(screen.getByText('m-1').tagName).toBe('B')
  })

  it('calls onRowClick on click and Enter; rows are not focusable without it', () => {
    const onRowClick = vi.fn()
    const { unmount } = renderTable({ onRowClick, rowLabel: (r) => `Open ${r.name}` })
    const row = screen.getByRole('row', { name: 'Open Member 02' })
    expect(row).toHaveAttribute('tabindex', '0')
    fireEvent.click(row)
    expect(onRowClick).toHaveBeenLastCalledWith(ROWS[1])
    fireEvent.keyDown(screen.getByRole('row', { name: 'Open Member 03' }), { key: 'Enter' })
    expect(onRowClick).toHaveBeenLastCalledWith(ROWS[2])
    expect(onRowClick).toHaveBeenCalledTimes(2)
    unmount()
    renderTable()
    const [, body] = screen.getAllByRole('rowgroup')
    expect(within(body!).getAllByRole('row')[0]).not.toHaveAttribute('tabindex')
  })
})
