import { describe, expect, it } from 'vitest'
import {
  adjustContributionSchema,
  canReverse,
  CONTRIBUTION_DETAIL_COLUMNS,
  membersFor,
  recordContributionSchema,
  reversalsByOriginal,
  reverseContributionSchema,
  signedAmount,
  toAdjustArgs,
  toContribution,
  toRecordArgs,
  toReverseArgs,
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

describe('reversals (S18)', () => {
  const orig = toContribution(ROW)
  const rev = toContribution({
    ...ROW,
    id: 'c-2',
    contribution_code: 'CT-000002',
    reverses_contribution_id: 'c-1',
  })
  const wd = toContribution({ ...ROW, id: 'c-3', kind: 'withdrawal' })
  const wdRev = toContribution({
    ...ROW,
    id: 'c-4',
    kind: 'withdrawal',
    reverses_contribution_id: 'c-3',
  })

  it('selects and maps reverses_contribution_id', () => {
    expect(CONTRIBUTION_DETAIL_COLUMNS).toContain('reverses_contribution_id')
    expect(orig.reversesId).toBeNull()
    expect(rev.reversesId).toBe('c-1')
  })

  it('signedAmount: a reversal has the opposite sign of its kind', () => {
    expect(signedAmount(orig)).toBe(123456)
    expect(signedAmount(rev)).toBe(-123456)
    expect(signedAmount(wd)).toBe(-123456)
    expect(signedAmount(wdRev)).toBe(123456)
  })

  it('canReverse: only verified, non-reversal, not-yet-reversed rows', () => {
    const map = reversalsByOriginal([orig, rev, wd])
    expect(map.get('c-1')?.id).toBe('c-2')
    expect(canReverse(orig, map)).toBe(false)
    expect(canReverse(rev, map)).toBe(false)
    expect(canReverse(wd, map)).toBe(true)
    expect(canReverse({ ...wd, status: 'pending' }, map)).toBe(false)
    expect(canReverse({ ...wd, status: 'rejected' }, map)).toBe(false)
  })

  it('reason must contain non-whitespace', () => {
    for (const reason of ['', '   ', '\t\n']) {
      expect(reverseContributionSchema.safeParse({ reason }).success).toBe(false)
    }
    expect(toReverseArgs('c-1', reverseContributionSchema.parse({ reason: ' typo ' }))).toEqual({
      p_contribution_id: 'c-1',
      p_reason: 'typo',
    })
  })

  it('toAdjustArgs sends the new amount as exact integer centavos', () => {
    const values = adjustContributionSchema.parse({
      amount: '1,000.10',
      account_id: 'a-2',
      txn_date: '2026-04-02',
      reason: ' wrong amount ',
    })
    expect(toAdjustArgs('c-1', values)).toEqual({
      p_contribution_id: 'c-1',
      p_new_amount_centavos: 100010,
      p_new_account_id: 'a-2',
      p_new_txn_date: '2026-04-02',
      p_reason: 'wrong amount',
    })
    for (const amount of ['0', '1.234', 'abc', '-1']) {
      expect(adjustContributionSchema.safeParse({ ...values, amount, reason: 'x' }).success).toBe(
        false,
      )
    }
    expect(adjustContributionSchema.safeParse({ ...values, account_id: '' }).success).toBe(false)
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
