import { describe, expect, it, vi } from 'vitest'
import { centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { LOAN_BALANCE_COLUMNS, type LoanQuote } from './balances'
import { toLoan, type LoanDetailRow } from './loans'
import {
  buildActivity,
  dayCountLabel,
  formatRate,
  EVALUATION_COLUMNS,
  fetchAllLoanBalances,
  fetchEvaluations,
  fetchLoanAudit,
  fetchMyPaymentDues,
  LOAN_AUDIT_COLUMNS,
  nextPaymentDueForLoan,
  pickNextPaymentDue,
  quoteDateFor,
  reminderStatuses,
  reminderStatusLabel,
  toEvaluation,
  type EvaluationRow,
} from './views'

const TODAY = '2026-03-01'

const ROW: LoanDetailRow = {
  id: 'l1',
  loan_code: 'LN-000001',
  application_code: 'LA-000001',
  member_id: 'm-a',
  member_code: 'M-000001',
  borrower_name: 'Fake Ana',
  status: 'partially_paid',
  requested_amount_centavos: '1000000',
  requested_term_months: 3,
  purpose: 'Fake capital',
  submitted_by_admin: false,
  submitted_at: '2026-01-10T01:00:00Z',
  principal_centavos: '1000000',
  monthly_rate_percent: '5.0000',
  interest_method: 'daily_outstanding',
  term_months: 3,
  loan_date: '2026-01-15',
  due_date: '2026-04-15',
  review_remarks: null,
  day_count_convention: 'actual_days_in_month',
  self_approved: false,
  self_released: false,
  next_reminder_date: '2026-03-15',
}

const loan = (over: Partial<LoanDetailRow> = {}) => toLoan({ ...ROW, ...over })

function quote(asOf: string, interestDue: number, principal = 852419): LoanQuote {
  return {
    loanId: 'l1',
    asOf,
    lastPostedOn: '2026-02-15',
    days: 10,
    principalOutstanding: centavos(principal),
    unpaidInterestPosted: centavos(0),
    interestAccrued: centavos(interestDue),
    interestDue: centavos(interestDue),
    payoff: centavos(principal + interestDue),
  }
}

const OVERDUE_FIELDS: Partial<LoanDetailRow> = {
  status: 'overdue',
  overdue_reason: 'missed_reminder',
  overdue_reminder_no: 1,
  overdue_reminder_due_date: '2026-02-15',
  overdue_grace_ends_on: '2026-02-20',
  overdue_interest_shortfall_centavos: '32419',
  overdue_balance_centavos: '1032419',
  overdue_evaluated_on: '2026-02-21',
}

describe('Next Payment Due (member)', () => {
  it('next reminder ≥ today: that date, interest needed to be current from the quote as of it', () => {
    const l = loan()
    expect(quoteDateFor(l, TODAY)).toBe('2026-03-15')
    const due = nextPaymentDueForLoan(l, quote('2026-03-15', 21311), TODAY)
    expect(due).toMatchObject({ kind: 'reminder', date: '2026-03-15', amount: 21311 })
    // A quote for another date is never used for this reminder.
    expect(nextPaymentDueForLoan(l, quote(TODAY, 999), TODAY)?.amount).toBeNull()
  })

  it('a reminder on today counts as the next one', () => {
    const l = loan({ next_reminder_date: TODAY })
    expect(nextPaymentDueForLoan(l, quote(TODAY, 500), TODAY)).toMatchObject({
      kind: 'reminder',
      date: TODAY,
      amount: 500,
    })
  })

  it('no future reminders (final reminder passed, not yet overdue): remaining balance today', () => {
    const l = loan({ next_reminder_date: null })
    expect(quoteDateFor(l, '2026-04-18')).toBe('2026-04-18')
    const due = nextPaymentDueForLoan(l, quote('2026-04-18', 4000), '2026-04-18')
    expect(due).toMatchObject({ kind: 'maturity', date: '2026-04-15', amount: 856419 })
    // A stale next_reminder_date in the past is treated the same way.
    const stale = loan({ next_reminder_date: '2026-02-15' })
    expect(nextPaymentDueForLoan(stale, quote(TODAY, 10), TODAY)?.kind).toBe('maturity')
  })

  it('fully paid, pending, approved and rejected loans have nothing due (no quote asked)', () => {
    for (const status of ['fully_paid', 'pending', 'approved', 'rejected'] as const) {
      const l = loan({ status })
      expect(quoteDateFor(l, TODAY)).toBeNull()
      expect(nextPaymentDueForLoan(l, quote(TODAY, 1), TODAY)).toBeNull()
    }
  })

  it('overdue (missed reminder): due now with the D19 interest shortfall', () => {
    const l = loan(OVERDUE_FIELDS)
    expect(quoteDateFor(l, TODAY)).toBe(TODAY)
    expect(nextPaymentDueForLoan(l, quote(TODAY, 40000), TODAY)).toMatchObject({
      kind: 'overdue',
      date: TODAY,
      amount: 32419,
    })
  })

  it('overdue at maturity: due now with today’s payoff (or the evaluated balance)', () => {
    const l = loan({ ...OVERDUE_FIELDS, overdue_reason: 'maturity', next_reminder_date: null })
    expect(nextPaymentDueForLoan(l, quote(TODAY, 1000), TODAY)?.amount).toBe(853419)
    expect(nextPaymentDueForLoan(l, null, TODAY)?.amount).toBe(1032419)
  })

  it('picks overdue first, then the earliest date', () => {
    const a = nextPaymentDueForLoan(loan({ id: 'a', loan_code: 'LN-A' }), null, TODAY)
    const b = nextPaymentDueForLoan(
      loan({ id: 'b', loan_code: 'LN-B', next_reminder_date: '2026-03-05' }),
      null,
      TODAY,
    )
    const c = nextPaymentDueForLoan(
      loan({ id: 'c', loan_code: 'LN-C', ...OVERDUE_FIELDS }),
      null,
      TODAY,
    )
    expect(pickNextPaymentDue([a, b, null])?.code).toBe('LN-B')
    expect(pickNextPaymentDue([a, b, c])?.code).toBe('LN-C')
    expect(pickNextPaymentDue([null])).toBeNull()
  })

  it('fetchMyPaymentDues: RLS-isolated list (no member filter), one quote per open loan', async () => {
    const rows = [ROW, { ...ROW, id: 'l2', loan_code: 'LN-000002', status: 'fully_paid' as const }]
    const order = vi.fn(async () => ({ data: rows, error: null }))
    const eq = vi.fn()
    const from = vi.fn(() => ({ select: () => ({ order, eq }) }))
    const rpc = vi.fn((_fn: string, args: { p_loan_id: string; p_as_of: string }) => ({
      select: async () => ({
        data: [
          {
            loan_id: args.p_loan_id,
            as_of: args.p_as_of,
            last_posted_on: '2026-02-15',
            days: 28,
            principal_outstanding_centavos: '852419',
            unpaid_interest_posted_centavos: '0',
            interest_accrued_since_last_posting_centavos: '21311',
            unpaid_interest_total_centavos: '21311',
            payoff_centavos: '873730',
          },
        ],
        error: null,
      }),
    }))
    const client = { from, rpc } as unknown as TypedSupabaseClient
    const dues = await fetchMyPaymentDues(client, TODAY)
    expect(dues).toHaveLength(1)
    expect(dues[0]).toMatchObject({ code: 'LN-000001', date: '2026-03-15', amount: 21311 })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('loan_quote', { p_loan_id: 'l1', p_as_of: '2026-03-15' })
    expect(eq).not.toHaveBeenCalled()
  })
})

/* ---------------------------------------------------------------------------------------------- */

const EVAL: EvaluationRow = {
  id: 1,
  evaluated_on: '2026-02-21',
  source: 'scheduled',
  grace_days: 5,
  reminder_no: 1,
  due_date: '2026-02-15',
  grace_ends_on: '2026-02-20',
  obligation_centavos: '52419',
  interest_paid_to_date_centavos: '20000',
  interest_shortfall_centavos: '32419',
  balance_centavos: '1032419',
  result: 'overdue',
  reason: 'missed_reminder',
  previous_status: 'active',
  new_status: 'overdue',
  created_at: '2026-02-21T00:05:00+00:00',
}

const REMINDERS = [
  { installment_no: 1, due_date: '2026-02-15' },
  { installment_no: 2, due_date: '2026-03-15' },
  { installment_no: 3, due_date: '2026-04-15' },
]

const kinds = (rows: ReturnType<typeof reminderStatuses>) => rows.map((r) => r.status.kind)

describe('reminder statuses (D19)', () => {
  it('parses money exactly and rejects unknown results', () => {
    expect(toEvaluation(EVAL)).toMatchObject({ obligation: 52419, shortfall: 32419 })
    expect(() => toEvaluation({ ...EVAL, result: 'late' })).toThrow(RangeError)
    expect(() => toEvaluation({ ...EVAL, obligation_centavos: '1.5' })).toThrow(RangeError)
  })

  it('upcoming / next / in grace before any evaluation', () => {
    expect(kinds(reminderStatuses(REMINDERS, [], 'active', '2026-02-10'))).toEqual([
      'next',
      'upcoming',
      'upcoming',
    ])
    const rows = reminderStatuses(REMINDERS, [], 'active', '2026-02-20')
    expect(rows[0]?.status).toEqual({ kind: 'grace', graceEndsOn: '2026-02-20' })
    expect(kinds(reminderStatuses(REMINDERS, [], 'active', '2026-02-21'))[0]).toBe('not_evaluated')
  })

  it('overdue with the remaining shortfall; covered late once paid; covered when current', () => {
    const overdue = reminderStatuses(REMINDERS, [toEvaluation(EVAL)], 'overdue', TODAY)
    expect(overdue[0]?.status).toEqual({ kind: 'overdue', shortfall: 32419 })
    expect(reminderStatusLabel(overdue[0]!.status)).toContain('₱324.19 interest unpaid')
    expect(overdue[1]?.status.kind).toBe('next')

    const cured = toEvaluation({
      ...EVAL,
      id: 2,
      result: 'current',
      reason: null,
      interest_paid_to_date_centavos: '52419',
      interest_shortfall_centavos: '0',
      new_status: 'partially_paid',
    })
    expect(
      reminderStatuses(REMINDERS, [toEvaluation(EVAL), cured], 'partially_paid', TODAY)[0]?.status,
    ).toEqual({ kind: 'covered' })
    const later = toEvaluation({
      ...EVAL,
      id: 3,
      reminder_no: 2,
      result: 'current',
      reason: null,
      interest_paid_to_date_centavos: '60000',
    })
    const rows = reminderStatuses(REMINDERS, [toEvaluation(EVAL), later], 'active', '2026-03-25')
    expect(kinds(rows)).toEqual(['covered_late', 'covered', 'next'])
  })

  it('maturity overdue on the last reminder; fully paid loans need nothing more', () => {
    const maturity = toEvaluation({
      ...EVAL,
      id: 4,
      reminder_no: 3,
      due_date: '2026-04-15',
      reason: 'maturity',
      balance_centavos: '512345',
    })
    const rows = reminderStatuses(REMINDERS, [maturity], 'overdue', '2026-04-25')
    expect(rows[2]?.status).toEqual({ kind: 'overdue_maturity', balance: 512345 })
    expect(kinds(reminderStatuses(REMINDERS, [], 'fully_paid', '2026-03-01'))).toEqual([
      'paid_off',
      'paid_off',
      'paid_off',
    ])
  })
})

describe('activity history', () => {
  it('merges status changes (audit) and evaluations in time order', () => {
    const entries = buildActivity(
      [
        {
          id: 10,
          occurred_at: '2026-01-10T01:00:00+00:00',
          actor_role: 'member',
          action: 'INSERT',
          changed_fields: null,
          old_status: null,
          new_status: 'pending',
        },
        {
          id: 11,
          occurred_at: '2026-01-12T01:00:00+00:00',
          actor_role: 'admin',
          action: 'UPDATE',
          changed_fields: ['principal_centavos', 'status'],
          old_status: 'pending',
          new_status: 'approved',
        },
        {
          id: 12,
          occurred_at: '2026-01-13T01:00:00+00:00',
          actor_role: 'admin',
          action: 'UPDATE',
          changed_fields: ['review_remarks'],
          old_status: 'approved',
          new_status: 'approved',
        },
      ],
      [toEvaluation(EVAL)],
    )
    expect(entries.map((e) => e.what)).toEqual([
      'Created as Pending',
      'Status Pending → Approved',
      'Overdue check as of 2026-02-21: Overdue: reminder #1, ₱324.19 interest unpaid',
    ])
    expect(entries.map((e) => e.by)).toEqual(['Member', 'Admin', 'daily check'])
  })
})

describe('queries', () => {
  it('select exact-text money columns, scoped by loan id', async () => {
    const order = vi.fn(async () => ({ data: [], error: null }))
    const eq2 = vi.fn(() => ({ order }))
    const eq = vi.fn(() => ({ order, eq: eq2 }))
    const select = vi.fn(() => ({ eq, order }))
    const from = vi.fn(() => ({ select }))
    const client = { from } as unknown as TypedSupabaseClient
    await fetchAllLoanBalances(client)
    expect(from).toHaveBeenLastCalledWith('loan_balances')
    expect(select).toHaveBeenLastCalledWith(LOAN_BALANCE_COLUMNS)
    await fetchEvaluations(client, 'l1')
    expect(from).toHaveBeenLastCalledWith('loan_overdue_evaluations')
    expect(select).toHaveBeenLastCalledWith(EVALUATION_COLUMNS)
    expect(EVALUATION_COLUMNS).toContain('obligation_centavos::text')
    expect(eq).toHaveBeenLastCalledWith('loan_id', 'l1')
    await fetchLoanAudit(client, 'l1')
    expect(from).toHaveBeenLastCalledWith('audit_logs')
    expect(select).toHaveBeenLastCalledWith(LOAN_AUDIT_COLUMNS)
    expect(eq).toHaveBeenLastCalledWith('table_name', 'loans')
    expect(eq2).toHaveBeenLastCalledWith('record_id', 'l1')
  })
})

describe('formatting', () => {
  it('formats the rate string without float math and labels the day-count convention', () => {
    expect(formatRate('5.0000')).toBe('5')
    expect(formatRate('3.5000')).toBe('3.5')
    expect(formatRate('0.1250')).toBe('0.125')
    expect(formatRate('10')).toBe('10')
    expect(dayCountLabel('thirty_day')).toBe('Monthly rate ÷ 30')
    expect(dayCountLabel(null)).toBe('— (set at approval)')
  })
})
