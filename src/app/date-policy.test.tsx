/**
 * S33a · D26 transaction date policy in the admin forms: actual transactions cannot be dated
 * after today in Asia/Manila. The clock is faked (Date only) so results are deterministic:
 * 2026-03-10T15:59:59Z is 23:59:59 on 2026-03-10 in Manila; 16:00:00Z is 2026-03-11 there.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContributionsPage } from '@/features/contributions/ContributionsPage'
import { AdjustContributionModal } from '@/features/contributions/CorrectionDialogs'
import {
  adjustContributionSchema,
  recordContributionSchema,
  type Contribution,
} from '@/features/contributions/contributions'
import { newTransactionSchema } from '@/features/finance/general'
import { transferSchema } from '@/features/finance/transfers'
import { verifySchema } from '@/features/payments/verification'
import { FUTURE_TRANSACTION_MESSAGE } from '@/lib/dates'
import type { Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'

const BEFORE_FLIP = new Date('2026-03-10T15:59:59Z')
const AFTER_FLIP = new Date('2026-03-10T16:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(BEFORE_FLIP)
})
afterEach(() => {
  vi.useRealTimers()
})

type Parser = { safeParse: (v: unknown) => { success: boolean; error?: { issues: Issue[] } } }
type Issue = { path: PropertyKey[]; message: string }

function dateIssues(schema: Parser, values: Record<string, unknown>, field: string): string[] {
  const r = schema.safeParse(values)
  if (r.success) return []
  return (r.error?.issues ?? []).filter((i) => i.path[0] === field).map((i) => i.message)
}

const CASES: { name: string; schema: Parser; field: string; values: Record<string, unknown> }[] = [
  {
    name: 'record contribution / withdrawal',
    schema: recordContributionSchema,
    field: 'txn_date',
    values: {
      member_id: 'm-1',
      amount: '100.00',
      payment_method: 'cash',
      account_id: 'a-1',
      reference_no: '',
      remarks: '',
      kind: 'withdrawal',
    },
  },
  {
    name: 'adjust contribution',
    schema: adjustContributionSchema,
    field: 'txn_date',
    values: { amount: '100.00', account_id: 'a-1', reason: 'Fake' },
  },
  {
    name: 'verify payment confirmation',
    schema: verifySchema,
    field: 'txn_date',
    values: { account_id: 'a-1', remarks: '' },
  },
  {
    name: 'general receipt / disbursement / deposit / withdrawal',
    schema: newTransactionSchema,
    field: 'txn_date',
    values: {
      txn_type: 'deposit',
      category: 'none',
      amount: '100.00',
      account_id: 'a-1',
      reference_no: '',
      description: 'Fake',
      approve: true,
    },
  },
  {
    name: 'fund transfer',
    schema: transferSchema,
    field: 'transfer_date',
    values: {
      from_account_id: 'a-1',
      to_account_id: 'a-2',
      amount: '100.00',
      reference_no: '',
      description: '',
      approve: true,
    },
  },
]

describe.each(CASES)('D26 date rule: $name', ({ schema, field, values }) => {
  it('refuses tomorrow (Manila) with the D26 message', () => {
    expect(dateIssues(schema, { ...values, [field]: '2026-03-11' }, field)).toEqual([
      FUTURE_TRANSACTION_MESSAGE,
    ])
  })

  it('accepts today and past dates', () => {
    expect(schema.safeParse({ ...values, [field]: '2026-03-10' }).success).toBe(true)
    expect(schema.safeParse({ ...values, [field]: '2025-12-31' }).success).toBe(true)
  })

  it('follows the Manila day boundary (16:00 UTC)', () => {
    vi.setSystemTime(AFTER_FLIP)
    expect(schema.safeParse({ ...values, [field]: '2026-03-11' }).success).toBe(true)
    expect(dateIssues(schema, { ...values, [field]: '2026-03-12' }, field)).toEqual([
      FUTURE_TRANSACTION_MESSAGE,
    ])
  })
})

/* ---------------------------------------------------------------------------------------------- */

function fakeClient() {
  const rpc = vi.fn(async () => ({ data: 'new-id', error: null }))
  const from = vi.fn((table: string) => {
    if (table === 'contribution_details')
      return { select: () => ({ order: async () => ({ data: [], error: null }) }) }
    if (table === 'member_contribution_totals')
      return { select: () => ({ order: async () => ({ data: [], error: null }) }) }
    if (table === 'members')
      return {
        select: () => ({
          order: async () => ({
            data: [{ id: 'm-1', member_code: 'M-000001', full_name: 'Fake Ana', status: 'active' }],
            error: null,
          }),
        }),
      }
    if (table === 'financial_accounts')
      return {
        select: () => ({
          eq: () => ({
            order: async () => ({ data: [{ id: 'a-1', name: 'Cash on Hand' }], error: null }),
          }),
        }),
      }
    throw new Error(`unexpected table ${table}`)
  })
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return { rpc, getClient: async () => client }
}

function withQuery(ui: React.ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('D26 admin date inputs', () => {
  it('record contribution: max = Manila today and a future date is refused before the RPC', async () => {
    const fake = fakeClient()
    withQuery(<ContributionsPage getClient={fake.getClient} currentYear={2026} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Record contribution' }))
    const modal = await screen.findByRole('dialog', { name: 'Record contribution' })
    await within(modal).findByRole('option', { name: 'M-000001 · Fake Ana' })
    const date = within(modal).getByLabelText('Transaction date')
    expect(date).toHaveAttribute('max', '2026-03-10')
    expect(date).toHaveValue('2026-03-10')

    fireEvent.change(within(modal).getByLabelText('Member'), { target: { value: 'm-1' } })
    fireEvent.change(date, { target: { value: '2026-03-11' } })
    fireEvent.change(within(modal).getByLabelText('Amount (PHP)'), { target: { value: '10.00' } })
    fireEvent.change(within(modal).getByLabelText('Fund location'), { target: { value: 'a-1' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Record' }))
    expect(await within(modal).findByText(FUTURE_TRANSACTION_MESSAGE)).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()
  })

  it('adjust contribution: max = Manila today', async () => {
    const fake = fakeClient()
    const contribution: Contribution = {
      id: 'c-1',
      code: 'CT-000001',
      memberId: 'm-1',
      memberCode: 'M-000001',
      memberName: 'Fake Ana',
      txnDate: '2026-02-01',
      amount: 100000 as Centavos,
      kind: 'contribution',
      paymentMethod: 'cash',
      accountId: 'a-1',
      accountName: 'Cash on Hand',
      referenceNo: null,
      status: 'verified',
      verifiedBy: null,
      verifiedAt: null,
      remarks: null,
      ledgerTxnCode: null,
      reversesId: null,
    }
    withQuery(
      <AdjustContributionModal
        contribution={contribution}
        onOpenChange={() => {}}
        onAdjust={async () => {}}
        getClient={fake.getClient}
      />,
    )
    const date = await screen.findByLabelText('Transaction date')
    expect(date).toHaveAttribute('max', '2026-03-10')
  })
})
