import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  MAX_RECEIPT_BYTES,
  makeSubmitPaymentSchema,
  RECEIPT_BAD_TYPE,
  RECEIPT_TOO_LARGE,
  receiptFileError,
  receiptObjectPath,
  toSubmission,
  toSubmitArgs,
  uploadReceipt,
  type SubmitPaymentValues,
} from './payments'

const TODAY = '2026-04-15'
const schema = makeSubmitPaymentSchema(TODAY)

const valid: SubmitPaymentValues = {
  amount: '1,500.50',
  paid_on: '2026-04-10',
  payment_method: 'bank_transfer',
  reference_no: 'BT-1',
  account_hint: '',
  member_note: '',
}

describe('submit payment schema', () => {
  it('accepts a valid confirmation', () => {
    expect(schema.safeParse(valid).success).toBe(true)
  })

  it.each([
    ['', 'Enter the amount you paid.'],
    ['12.345', 'Enter an amount in pesos, e.g. 1,500.00.'],
    ['1e3', 'Enter an amount in pesos, e.g. 1,500.00.'],
    ['0', 'The amount must be greater than zero.'],
    ['-1', 'The amount must be greater than zero.'],
    ['1000000000000.01', 'The amount is too large.'],
  ])('rejects amount %j', (amount, message) => {
    const r = schema.safeParse({ ...valid, amount })
    expect(r.success).toBe(false)
    expect(r.error?.issues.map((i) => i.message)).toContain(message)
  })

  it('accepts the 1e14-centavo cap exactly', () => {
    expect(schema.safeParse({ ...valid, amount: '1000000000000.00' }).success).toBe(true)
  })

  it('rejects a future date and accepts today', () => {
    expect(schema.safeParse({ ...valid, paid_on: '2026-04-16' }).success).toBe(false)
    expect(schema.safeParse({ ...valid, paid_on: TODAY }).success).toBe(true)
    expect(schema.safeParse({ ...valid, paid_on: '1999-12-31' }).success).toBe(false)
  })

  it('limits reference and note length', () => {
    expect(schema.safeParse({ ...valid, reference_no: 'x'.repeat(101) }).success).toBe(false)
    expect(schema.safeParse({ ...valid, member_note: 'x'.repeat(501) }).success).toBe(false)
  })
})

describe('toSubmitArgs', () => {
  it('sends integer centavos, omits empty optionals and never a member id', () => {
    const args = toSubmitArgs(schema.parse(valid), null)
    expect(args).toEqual({
      p_amount_centavos: 150050,
      p_paid_on: '2026-04-10',
      p_payment_method: 'bank_transfer',
      p_reference_no: 'BT-1',
    })
    expect(Number.isInteger(args.p_amount_centavos)).toBe(true)
    expect(Object.keys(args).some((k) => k.includes('member_id'))).toBe(false)
  })

  it('includes hint, trimmed note and receipt path when given', () => {
    const args = toSubmitArgs(
      schema.parse({ ...valid, amount: '0.10', account_hint: 'acc-1', member_note: '  hi  ' }),
      'u1/r.png',
    )
    expect(args).toMatchObject({
      p_amount_centavos: 10,
      p_account_hint: 'acc-1',
      p_member_note: 'hi',
      p_receipt_path: 'u1/r.png',
    })
  })
})

describe('receipt validation', () => {
  it.each(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])('accepts %s', (type) => {
    expect(receiptFileError({ type, size: 1024 })).toBeNull()
  })

  it('accepts exactly 5 MB and rejects one byte more', () => {
    expect(receiptFileError({ type: 'image/png', size: MAX_RECEIPT_BYTES })).toBeNull()
    expect(receiptFileError({ type: 'image/png', size: MAX_RECEIPT_BYTES + 1 })).toBe(
      RECEIPT_TOO_LARGE,
    )
    expect(receiptFileError({ type: 'image/png', size: 0 })).toBe(RECEIPT_TOO_LARGE)
  })

  it.each(['image/gif', 'text/html', 'image/svg+xml', ''])('rejects %j', (type) => {
    expect(receiptFileError({ type, size: 10 })).toBe(RECEIPT_BAD_TYPE)
  })

  it('builds <uid>/<uuid>.<ext> object names', () => {
    expect(receiptObjectPath('user-1', 'image/jpeg', () => 'abc')).toBe('user-1/abc.jpg')
    expect(receiptObjectPath('user-1', 'application/pdf', () => 'abc')).toBe('user-1/abc.pdf')
    expect(() => receiptObjectPath('user-1', 'image/gif')).toThrow(RECEIPT_BAD_TYPE)
  })

  it('uploads into the caller folder without upsert', async () => {
    const upload = vi.fn(async () => ({ data: {}, error: null }))
    const storageFrom = vi.fn(() => ({ upload }))
    const client = { storage: { from: storageFrom } } as unknown as TypedSupabaseClient
    const file = new File(['x'], 'r.webp', { type: 'image/webp' })
    const path = await uploadReceipt(client, 'user-9', file)
    expect(storageFrom).toHaveBeenCalledWith('payment-receipts')
    expect(path).toMatch(/^user-9\/[0-9a-f-]{36}\.webp$/)
    expect(upload).toHaveBeenCalledWith(path, file, { contentType: 'image/webp', upsert: false })
  })

  it('refuses to upload an invalid file', async () => {
    const upload = vi.fn()
    const client = { storage: { from: () => ({ upload }) } } as unknown as TypedSupabaseClient
    await expect(
      uploadReceipt(client, 'u', new File(['x'], 'a.gif', { type: 'image/gif' })),
    ).rejects.toThrow(RECEIPT_BAD_TYPE)
    expect(upload).not.toHaveBeenCalled()
  })
})

describe('toSubmission', () => {
  const row = {
    id: 's1',
    submission_code: 'PS-000001',
    amount_centavos: '150050',
    paid_on: '2026-04-10',
    payment_method: 'cash' as const,
    reference_no: null,
    member_note: null,
    receipt_path: 'u/r.png',
    status: 'pending' as const,
    review_remarks: null,
    submitted_at: '2026-04-10T01:00:00Z',
  }

  it('parses the exact text amount', () => {
    expect(toSubmission(row)).toMatchObject({ amount: 150050, hasReceipt: true, code: 'PS-000001' })
  })

  it('rejects malformed or out-of-range amounts', () => {
    expect(() => toSubmission({ ...row, amount_centavos: '1.5' })).toThrow(RangeError)
    expect(() => toSubmission({ ...row, amount_centavos: '0' })).toThrow(RangeError)
    expect(() => toSubmission({ ...row, amount_centavos: '100000000000001' })).toThrow(RangeError)
  })
})
