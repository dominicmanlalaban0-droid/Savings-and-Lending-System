import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { centavos, formatPHP } from '@/lib/money'
import { useMember, useMembers, useUpdateMember } from './hooks'
import {
  memberEditSchema,
  memberQueryKey,
  membersQueryKey,
  PLACEHOLDER_FINANCIAL_SUMMARY,
  toMemberUpdate,
} from './members'
import { BEN, fakeMembersClient } from './test-utils'

function wrapper(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
}

describe('member hooks', () => {
  it('useUpdateMember invalidates the list and refreshes the cached profile', async () => {
    const fake = fakeMembersClient()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    const { result } = renderHook(
      () => ({
        list: useMembers(fake.getClient),
        one: useMember(BEN.id, fake.getClient),
        update: useUpdateMember(fake.getClient),
      }),
      { wrapper: wrapper(qc) },
    )
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true))
    await waitFor(() => expect(result.current.one.data?.status).toBe('inactive'))
    expect(fake.order).toHaveBeenCalledTimes(1)

    await act(async () => {
      await result.current.update.mutateAsync({ id: BEN.id, patch: { status: 'active' } })
    })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: membersQueryKey })
    await waitFor(() => expect(fake.order).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(result.current.list.data?.find((m) => m.id === BEN.id)?.status).toBe('active'),
    )
    expect(qc.getQueryData(memberQueryKey(BEN.id))).toMatchObject({ status: 'active' })
  })

  it('useMember is disabled without an id', () => {
    const fake = fakeMembersClient()
    const qc = new QueryClient()
    const { result } = renderHook(() => useMember(undefined, fake.getClient), {
      wrapper: wrapper(qc),
    })
    expect(result.current.fetchStatus).toBe('idle')
    expect(fake.from).not.toHaveBeenCalled()
  })
})

describe('memberEditSchema', () => {
  const valid = { full_name: 'Ana', contact_number: '', email: '', notes: '' }

  it.each([
    ['full_name', 'A', false],
    ['full_name', 'x'.repeat(120), true],
    ['full_name', 'x'.repeat(121), false],
    ['contact_number', '+63 917-123-4567', true],
    ['contact_number', '12345', false],
    ['contact_number', '0917abc4567', false],
    ['email', 'ana@example.test', true],
    ['email', 'ana@', false],
    ['notes', 'x'.repeat(1000), true],
    ['notes', 'x'.repeat(1001), false],
  ] as const)('%s = %j → valid %s', (field, value, ok) => {
    expect(memberEditSchema.safeParse({ ...valid, [field]: value }).success).toBe(ok)
  })

  it('maps parsed values to an editable-only payload with blanks as null', () => {
    const parsed = memberEditSchema.parse({
      full_name: '  Ana  ',
      contact_number: ' ',
      email: ' ana@example.test ',
      notes: '',
    })
    expect(toMemberUpdate(parsed)).toEqual({
      full_name: 'Ana',
      contact_number: null,
      email: 'ana@example.test',
      notes: null,
    })
    expect(toMemberUpdate(parsed)).not.toHaveProperty('member_code')
    expect(toMemberUpdate(parsed)).not.toHaveProperty('date_joined')
  })
})

describe('placeholder financial summary', () => {
  it('holds integer centavos that format as PHP', () => {
    const s = PLACEHOLDER_FINANCIAL_SUMMARY
    for (const v of [
      s.totalContributions,
      s.totalSavings,
      s.outstandingPrincipal,
      s.outstandingInterest,
    ]) {
      expect(v).toBe(centavos(0))
      expect(formatPHP(v)).toBe('₱0.00')
    }
  })
})
