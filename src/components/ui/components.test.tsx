import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Bar, BarChart } from 'recharts'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ChartCard, StatCard } from './cards'
import { ConfirmDialog, FormModal } from './dialogs'
import { StatusBadge, statusLabel, statusTone } from './status-badge'

beforeAll(() => {
  // jsdom has no ResizeObserver (used by Recharts' ResponsiveContainer).
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

describe('StatusBadge', () => {
  it.each([
    ['Pending', 'warning'],
    ['Verified', 'success'],
    ['Approved', 'success'],
    ['Active', 'success'],
    ['Fully Paid', 'success'],
    ['fully_paid', 'success'],
    ['Released', 'info'],
    ['Rejected', 'danger'],
    ['Overdue', 'danger'],
    ['Inactive', 'neutral'],
    ['Suspended', 'danger'],
    ['Something new', 'neutral'],
  ])('%s → %s', (status, tone) => {
    expect(statusTone(status)).toBe(tone)
    const { unmount } = render(<StatusBadge status={status} />)
    expect(screen.getByText(statusLabel(status))).toHaveAttribute('data-tone', tone)
    unmount()
  })

  it('humanises labels and maps the same status consistently regardless of casing', () => {
    expect(statusLabel('fully_paid')).toBe('Fully Paid')
    expect(statusTone('OVERDUE')).toBe(statusTone('overdue'))
  })
})

describe('StatCard', () => {
  it('shows a skeleton instead of the value while loading', () => {
    const { rerender } = render(<StatCard label="Total Savings" value="₱1,000.00" loading />)
    expect(screen.getByTestId('stat-card-skeleton')).toBeInTheDocument()
    expect(screen.queryByText('₱1,000.00')).not.toBeInTheDocument()
    expect(screen.getByText('Total Savings').closest('section')).toHaveAttribute(
      'aria-busy',
      'true',
    )

    rerender(
      <StatCard
        label="Total Savings"
        value="₱1,000.00"
        hint="vs last month"
        trend={{ direction: 'up', label: '+4%' }}
      />,
    )
    expect(screen.queryByTestId('stat-card-skeleton')).not.toBeInTheDocument()
    expect(screen.getByText('₱1,000.00')).toBeInTheDocument()
    expect(screen.getByText('+4%')).toBeInTheDocument()
    expect(screen.getByText('vs last month')).toBeInTheDocument()
  })
})

describe('ChartCard', () => {
  it('renders an empty state when there is no data', () => {
    render(
      <ChartCard title="Monthly loans" isEmpty emptyMessage="No releases yet.">
        <BarChart data={[]}>
          <Bar dataKey="v" />
        </BarChart>
      </ChartCard>,
    )
    expect(screen.getByRole('heading', { name: 'Monthly loans' })).toBeInTheDocument()
    expect(screen.getByText('No releases yet.')).toBeInTheDocument()
    expect(screen.queryByTestId('chart-container')).not.toBeInTheDocument()
  })

  it('wraps its chart in a responsive container', () => {
    render(
      <ChartCard title="Monthly loans">
        <BarChart data={[{ v: 1 }]}>
          <Bar dataKey="v" />
        </BarChart>
      </ChartCard>,
    )
    expect(
      screen.getByTestId('chart-container').querySelector('.recharts-responsive-container'),
    ).not.toBeNull()
  })
})

function ConfirmHarness({
  onConfirm,
  destructive,
}: {
  onConfirm: () => void | Promise<void>
  destructive?: boolean
}) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <output data-testid="open">{String(open)}</output>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Reject payment?"
        description="The member will be notified."
        confirmLabel="Reject"
        destructive={destructive}
        onConfirm={onConfirm}
      />
    </>
  )
}

describe('ConfirmDialog', () => {
  it('is an accessible dialog and confirm calls onConfirm then closes', async () => {
    const onConfirm = vi.fn()
    render(<ConfirmHarness onConfirm={onConfirm} />)
    const dialog = screen.getByRole('dialog', { name: 'Reject payment?' })
    expect(dialog).toHaveAccessibleDescription('The member will be notified.')
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await waitFor(() => expect(screen.getByTestId('open')).toHaveTextContent('false'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('cancel closes without confirming', () => {
    const onConfirm = vi.fn()
    render(<ConfirmHarness onConfirm={onConfirm} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('Escape closes without confirming', () => {
    const onConfirm = vi.fn()
    render(<ConfirmHarness onConfirm={onConfirm} />)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('moves focus into the dialog', () => {
    render(<ConfirmHarness onConfirm={vi.fn()} />)
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)
  })

  it('uses the destructive variant when asked', () => {
    render(<ConfirmHarness onConfirm={vi.fn()} destructive />)
    expect(screen.getByRole('button', { name: 'Reject' }).className).toMatch(/bg-destructive/)
  })

  it('shows a pending state during an async confirm and cannot be dismissed meanwhile', async () => {
    let resolve!: () => void
    const onConfirm = vi.fn(() => new Promise<void>((r) => (resolve = r)))
    render(<ConfirmHarness onConfirm={onConfirm} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))

    const working = await screen.findByRole('button', { name: 'Working…' })
    expect(working).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await act(async () => resolve())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('stays open and shows the error when the async confirm fails', async () => {
    render(<ConfirmHarness onConfirm={() => Promise.reject(new Error('Network down'))} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Network down')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled()
  })
})

describe('FormModal', () => {
  function Harness({ onSubmit }: { onSubmit: (name: string) => void | Promise<void> }) {
    const [open, setOpen] = useState(true)
    return (
      <FormModal
        open={open}
        onOpenChange={setOpen}
        title="Add note"
        submitLabel="Save note"
        onSubmit={async (e) => {
          const data = new FormData(e.currentTarget)
          await onSubmit(String(data.get('note')))
          setOpen(false)
        }}
      >
        <label>
          Note
          <input name="note" defaultValue="" />
        </label>
      </FormModal>
    )
  }

  it('submits the form contents and closes', async () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)
    expect(screen.getByRole('dialog', { name: 'Add note' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Paid in cash' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(onSubmit).toHaveBeenCalledWith('Paid in cash')
  })

  it('shows a pending state while submitting and disables the fields', async () => {
    let resolve!: () => void
    render(<Harness onSubmit={() => new Promise<void>((r) => (resolve = r))} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }))
    expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(screen.getByLabelText('Note')).toBeDisabled()
    await act(async () => resolve())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('honours an externally controlled pending flag and closes on Cancel / Escape', () => {
    const onOpenChange = vi.fn()
    const { rerender } = render(
      <FormModal open onOpenChange={onOpenChange} title="Edit" pending onSubmit={vi.fn()}>
        <input aria-label="x" />
      </FormModal>,
    )
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    rerender(
      <FormModal open onOpenChange={onOpenChange} title="Edit" onSubmit={vi.fn()}>
        <input aria-label="x" />
      </FormModal>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    onOpenChange.mockClear()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
