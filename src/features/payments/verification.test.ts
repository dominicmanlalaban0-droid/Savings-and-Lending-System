import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  filterQueue,
  QUEUE_COLUMNS,
  receiptSignedUrl,
  RECEIPT_URL_TTL_SECONDS,
  REJECT_REMARKS_REQUIRED,
  rejectSchema,
  toQueueItem,
  toRejectArgs,
  toVerifyArgs,
  verifyDefaults,
  verifySchema,
  type QueueRow,
} from './verification'

const ROW: QueueRow = {
  id: 's1',
  submission_code: 'PS-000001',
  member_id: 'm1',
  amount_centavos: '9007199254740991',
  paid_on: '2026-04-10',
  payment_method: 'bank_transfer',
  reference_no: 'BT-1',
  account_hint: 'acc-1',
  member_note: null,
  receipt_path: 'u/r.png',
  status: 'pending',
  reviewed_at: null,
  review_remarks: null,
  contribution_id: null,
  submitted_at: '2026-04-10T01:00:00Z',
  member: { member_code: 'M-000001', full_name: 'Fake Member' },
  hint: { name: 'GCash Demo' },
}

describe('toQueueItem', () => {
  it('parses the ::text amount exactly and maps joined member/hint', () => {
    expect(QUEUE_COLUMNS).toContain('amount_centavos::text')
    const item = toQueueItem({ ...ROW, amount_centavos: '150050' })
    expect(item.amount).toBe(150050)
    expect(item.memberCode).toBe('M-000001')
    expect(item.memberName).toBe('Fake Member')
    expect(item.accountHintName).toBe('GCash Demo')
    expect(item.receiptPath).toBe('u/r.png')
  })

  it('refuses out-of-range or non-integer amounts instead of losing precision', () => {
    expect(() => toQueueItem({ ...ROW, amount_centavos: '0' })).toThrow(RangeError)
    expect(() => toQueueItem({ ...ROW, amount_centavos: '100000000000001' })).toThrow(RangeError)
    expect(() => toQueueItem({ ...ROW, amount_centavos: '12.5' })).toThrow()
  })
})

describe('filterQueue', () => {
  const items = (['pending', 'verified', 'rejected'] as const).map((status, i) =>
    toQueueItem({ ...ROW, id: `s${i}`, amount_centavos: '100', status }),
  )
  it('filters by status; all returns everything', () => {
    expect(filterQueue(items, 'pending').map((i) => i.id)).toEqual(['s0'])
    expect(filterQueue(items, 'rejected').map((i) => i.id)).toEqual(['s2'])
    expect(filterQueue(items, 'all')).toHaveLength(3)
  })
})

describe('verify payload', () => {
  it('defaults the fund location to an active hint and the date to paid_on', () => {
    expect(verifyDefaults({ accountHint: 'acc-1', paidOn: '2026-04-10' }, ['acc-1'])).toEqual({
      account_id: 'acc-1',
      txn_date: '2026-04-10',
      remarks: '',
    })
    expect(
      verifyDefaults({ accountHint: 'acc-x', paidOn: '2026-04-10' }, ['acc-1']).account_id,
    ).toBe('')
    expect(verifyDefaults({ accountHint: null, paidOn: '2026-04-10' }, ['acc-1']).account_id).toBe(
      '',
    )
  })

  it('never sends an amount or member — only submission, fund location, date, remarks', () => {
    const values = verifySchema.parse({
      account_id: 'acc-2',
      txn_date: '2026-04-11',
      remarks: '  ok  ',
    })
    expect(toVerifyArgs('s1', values)).toEqual({
      p_submission_id: 's1',
      p_account_id: 'acc-2',
      p_txn_date: '2026-04-11',
      p_remarks: 'ok',
    })
    const noRemarks = toVerifyArgs('s1', verifySchema.parse({ ...values, remarks: '   ' }))
    expect(noRemarks).not.toHaveProperty('p_remarks')
    expect(Object.keys(noRemarks).some((k) => /amount|member/.test(k))).toBe(false)
  })

  it('requires a fund location and a date', () => {
    expect(
      verifySchema.safeParse({ account_id: '', txn_date: '2026-04-11', remarks: '' }).success,
    ).toBe(false)
    expect(verifySchema.safeParse({ account_id: 'a', txn_date: '', remarks: '' }).success).toBe(
      false,
    )
  })
})

describe('reject payload', () => {
  it('requires non-whitespace remarks and trims them', () => {
    for (const remarks of ['', '   ', '\t\n ']) {
      const r = rejectSchema.safeParse({ remarks })
      expect(r.success).toBe(false)
      expect(r.error?.issues[0]?.message).toBe(REJECT_REMARKS_REQUIRED)
    }
    expect(rejectSchema.safeParse({ remarks: 'x'.repeat(501) }).success).toBe(false)
    expect(toRejectArgs('s1', rejectSchema.parse({ remarks: '  No deposit  ' }))).toEqual({
      p_submission_id: 's1',
      p_remarks: 'No deposit',
    })
  })
})

describe('receiptSignedUrl', () => {
  it('asks the private bucket for a short-lived signed URL', async () => {
    const createSignedUrl = vi.fn(async () => ({
      data: { signedUrl: 'https://local/signed' },
      error: null,
    }))
    const bucket = vi.fn(() => ({ createSignedUrl }))
    const client = { storage: { from: bucket } } as unknown as TypedSupabaseClient
    await expect(receiptSignedUrl(client, 'u/r.png')).resolves.toBe('https://local/signed')
    expect(bucket).toHaveBeenCalledWith('payment-receipts')
    expect(createSignedUrl).toHaveBeenCalledWith('u/r.png', RECEIPT_URL_TTL_SECONDS)
  })

  it('throws when storage refuses', async () => {
    const createSignedUrl = vi.fn(async () => ({ data: null, error: { message: 'denied' } }))
    const client = {
      storage: { from: () => ({ createSignedUrl }) },
    } as unknown as TypedSupabaseClient
    await expect(receiptSignedUrl(client, 'u/r.png')).rejects.toThrow('denied')
  })
})
