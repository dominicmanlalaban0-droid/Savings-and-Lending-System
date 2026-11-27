import { describe, expect, it } from 'vitest'
import {
  membersFor,
  recordContributionSchema,
  toContribution,
  toRecordArgs,
  type ContributionDetailRow,
  type RecordContributionValues,
} from './contributions'

const ROW: ContributionDetailRow = {
  id: 'c-1',
  contribution_code: 'CT-000001',
  member_id: 'm-1',
  member_code: 'M-000001',
  member_name: 'Fake Ana Reyes',
  txn_date: '2026-04-01',
  amount_centavos: '123456',
  kind: 'contribution',
  payment_method: 'cash',
  account_id: 'a-1',
  account_name: 'Cash on Hand',
  reference_no: 'OR-1',
  status: 'verified',
  verified_by: 'u-1',
  verified_at: '2026-04-01T01:00:00Z',
  remarks: null,
  ledger_txn_code: 'TX-000001',
}

const VALUES: RecordContributionValues = {
  member_id: 'm-1',
  txn_date: '2026-04-01',
  amount: '1,234.56',
  payment_method: 'bank_transfer',
  account_id: 'a-1',
  reference_no: '',
  remarks: '',
  kind: 'contribution',
}

describe('toContribution', () => {
  it('parses the exact text amount into integer centavos', () => {
    const c = toContribution(ROW)
    expect(c.amount).toBe(123456)
    expect(c.code).toBe('CT-000001')
    expect(c.memberName).toBe('Fake Ana Reyes')
  })

  it('rejects non-integer, non-positive, over-cap or unsafe amounts instead of rounding', () => {
    for (const bad of ['12.5', '0', '-1', '100000000000001', '9007199254740993', 'abc']) {
      expect(() => toContribution({ ...ROW, amount_centavos: bad })).toThrow()
    }
    expect(() => toContribution({ ...ROW, amount_centavos: null })).toThrow()
  })
})

describe('recordContributionSchema', () => {
  const parse = (patch: Partial<RecordContributionValues>) =>
    recordContributionSchema.safeParse({ ...VALUES, ...patch })

  it('accepts a valid peso string', () => {
    expect(parse({}).success).toBe(true)
    expect(parse({ amount: ' 1500 ' }).success).toBe(true)
    expect(parse({ amount: '0.01' }).success).toBe(true)
  })

  it.each(['', '0', '0.00', '-5', '1.234', '1,23', 'abc', '1e3', '10000000000000.01'])(
    'rejects amount %j',
    (amount) => {
      expect(parse({ amount }).success).toBe(false)
    },
  )

  it('requires member, date and fund location', () => {
    expect(parse({ member_id: '' }).success).toBe(false)
    expect(parse({ account_id: '' }).success).toBe(false)
    expect(parse({ txn_date: '' }).success).toBe(false)
  })
})

describe('toRecordArgs', () => {
  it('sends the amount as exact integer centavos (no float math)', () => {
    const args = toRecordArgs(recordContributionSchema.parse({ ...VALUES, amount: '0.29' }))
    expect(args.p_amount_centavos).toBe(29)
    expect(Number.isSafeInteger(args.p_amount_centavos)).toBe(true)
    expect(toRecordArgs(recordContributionSchema.parse(VALUES))).toEqual({
      p_member_id: 'm-1',
      p_txn_date: '2026-04-01',
      p_amount_centavos: 123456,
      p_payment_method: 'bank_transfer',
      p_account_id: 'a-1',
      p_kind: 'contribution',
    })
  })

  it('includes trimmed reference and remarks only when given', () => {
    const args = toRecordArgs(
      recordContributionSchema.parse({
        ...VALUES,
        reference_no: '  OR-9 ',
        remarks: ' note ',
        kind: 'withdrawal',
      }),
    )
    expect(args.p_reference_no).toBe('OR-9')
    expect(args.p_remarks).toBe('note')
    expect(args.p_kind).toBe('withdrawal')
  })
})

describe('membersFor (D13)', () => {
  const members = [
    { id: '1', member_code: 'M-1', full_name: 'A', status: 'active' as const },
    { id: '2', member_code: 'M-2', full_name: 'B', status: 'inactive' as const },
    { id: '3', member_code: 'M-3', full_name: 'C', status: 'suspended' as const },
  ]
  it('contributions need an active member; withdrawals allow any member', () => {
    expect(membersFor(members, 'contribution').map((m) => m.id)).toEqual(['1'])
    expect(membersFor(members, 'withdrawal').map((m) => m.id)).toEqual(['1', '2', '3'])
  })
})
