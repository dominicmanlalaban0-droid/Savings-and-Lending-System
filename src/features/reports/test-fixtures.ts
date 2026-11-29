/** Fake report definition + rows shared by the report framework tests. */
import type { TypedSupabaseClient } from '@/lib/supabase'
import type { ReportDefinition } from './framework'

export type FakeRow = {
  id: string
  member: string
  branch: string
  amount: string
  n: number
  pct: string
}

export const sampleReport: ReportDefinition<FakeRow> = {
  id: 'fake-sample',
  title: 'Fake Sample',
  description: 'Fake rows for tests.',
  columns: [
    { id: 'member', header: 'Member', type: 'text', value: (r) => r.member },
    { id: 'amount', header: 'Amount', type: 'money', value: (r) => r.amount, total: true },
    { id: 'n', header: 'Count', type: 'count', value: (r) => r.n, total: true },
    { id: 'pct', header: 'Share', type: 'percent', value: (r) => r.pct },
  ],
  filters: {
    dateRange: { label: 'Date' },
    member: true,
    status: {
      options: [
        { value: 'verified', label: 'Verified' },
        { value: 'pending', label: 'Pending' },
      ],
    },
  },
  fetch: async () => [],
  getRowId: (r) => r.id,
  totals: { label: 'Total' },
}

export const ROWS: FakeRow[] = [
  { id: '1', member: 'Fake Ana', branch: 'A', amount: '0.10', n: 1, pct: '33.33' },
  { id: '2', member: 'Fake Ben', branch: 'B', amount: '0.20', n: 2, pct: '33.33' },
  { id: '3', member: 'Fake Carlo', branch: 'A', amount: '1234567.89', n: 3, pct: '33.34' },
]

/* ------------------------------------------------------------------------------------------ */
/* In-memory Supabase fake for S35 report fetches                                              */
/* ------------------------------------------------------------------------------------------ */

type TableRow = Record<string, unknown>
export type FakeQuery = { table: string; columns: string; ops: unknown[][] }

/**
 * Minimal PostgREST look-alike: `from(t).select(c)` then eq / in / gte / lte / lt filters
 * (applied in memory, string comparison), `order` (recorded only) and a terminal `range`.
 * `rpc(name, args)` answers from `rpcs`. Every query and RPC call is recorded.
 */
export function fakeSupabase(
  tables: Record<string, readonly TableRow[]>,
  rpcs: Record<string, (args: unknown) => unknown> = {},
) {
  const queries: FakeQuery[] = []
  const rpcCalls: [string, unknown][] = []
  const from = (table: string) => {
    if (table === 'system_settings') {
      return {
        select: () => ({ single: async () => ({ data: { org_name: 'Fake Coop' }, error: null }) }),
      }
    }
    return {
      select: (columns: string) => {
        const q: FakeQuery = { table, columns, ops: [] }
        queries.push(q)
        let rows = [...(tables[table] ?? [])]
        const cmp =
          (op: string, test: (a: string, b: string) => boolean) => (c: string, v: string) => {
            q.ops.push([op, c, v])
            rows = rows.filter((r) => test(String(r[c]), v))
            return builder
          }
        const builder = {
          eq: (c: string, v: unknown) => {
            q.ops.push(['eq', c, v])
            rows = rows.filter((r) => r[c] === v)
            return builder
          },
          in: (c: string, vs: readonly unknown[]) => {
            q.ops.push(['in', c, [...vs]])
            rows = rows.filter((r) => vs.includes(r[c]))
            return builder
          },
          gte: cmp('gte', (a, b) => a >= b),
          lte: cmp('lte', (a, b) => a <= b),
          lt: cmp('lt', (a, b) => a < b),
          /** Recorded only (PostgREST `or` filter); callers re-filter in memory. */
          or: (expr: string) => {
            q.ops.push(['or', expr])
            return builder
          },
          order: (c: string, o: unknown) => {
            q.ops.push(['order', c, o])
            return builder
          },
          range: async (f: number, t: number) => {
            q.ops.push(['range', f, t])
            return { data: rows.slice(f, t + 1), error: null }
          },
          /** Awaiting without `range` (e.g. the member picker) returns every matching row. */
          then: (resolve: (v: { data: TableRow[]; error: null }) => unknown) =>
            resolve({ data: rows, error: null }),
        }
        return builder
      },
    }
  }
  /** Awaitable directly, or after `.select(columns)` (set-returning RPCs, e.g. loan_quote). */
  const rpc = (name: string, args?: unknown) => {
    rpcCalls.push([name, args])
    const fn = rpcs[name]
    const result = () =>
      Promise.resolve(
        fn ? { data: fn(args), error: null } : { data: null, error: { message: `no ${name}` } },
      )
    return {
      select: () => result(),
      then: <T>(resolve: (v: Awaited<ReturnType<typeof result>>) => T) => result().then(resolve),
    }
  }
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return {
    getClient: async () => client,
    queries,
    rpcCalls,
    /** Recorded ops of every query on `table`. */
    opsOf: (table: string) => queries.filter((q) => q.table === table).map((q) => q.ops),
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Savings fixture (hand-computed expectations live in the tests)                              */
/* ------------------------------------------------------------------------------------------ */

export const FX_ANA = {
  id: 'mem-ana',
  member_code: 'M-000001',
  full_name: 'Fake Ana Reyes',
  status: 'active',
}
export const FX_BEN = {
  id: 'mem-ben',
  member_code: 'M-000002',
  full_name: 'Fake Ben Cruz',
  status: 'inactive',
}
export const FX_CARLO = {
  id: 'mem-carlo',
  member_code: 'M-000003',
  full_name: 'Fake Carlo Santos',
  status: 'suspended',
}

const contrib = (
  id: string,
  member: string,
  date: string,
  amount: string,
  kind: 'contribution' | 'withdrawal',
  extra: Partial<{ status: string; reverses: string; method: string; fund: string }> = {},
) => ({
  id,
  contribution_code: `CT-00000${id.slice(1)}`,
  member_id: member,
  txn_date: date,
  amount_centavos: amount,
  kind,
  payment_method: extra.method ?? 'cash',
  account_name: extra.fund ?? 'Fake Vault',
  reverses_contribution_id: extra.reverses ?? null,
  status: extra.status ?? 'verified',
  created_at: `${date}T01:00:00Z`,
})

const credit = (id: string, member: string, date: string, amount: string, reverses?: string) => ({
  id,
  credit_code: `PSC-00000${id.slice(1)}`,
  member_id: member,
  amount_centavos: amount,
  posted_on: date,
  posted_at: `${date}T02:00:00Z`,
  reverses_credit_id: reverses ?? null,
})

/**
 * Ana: +1,000.00 (15 Jan) · +500.00 (15 Feb, reversed 5 Apr) · credit 200.00 (1 Mar) ·
 * withdrawal 300.00 (10 Mar: 200.00 from credits + 100.00 eligible, D25) · reversal of that
 * withdrawal (10 Jun) · a PENDING 250.00 (1 May, never counted).
 * Ben: +100.00 (20 Dec 2025) · +300.00 (20 Feb) · credit 50.00 (1 Mar) reversed (1 Jun).
 * Carlo: nothing.
 */
export const SAVINGS_TABLES = {
  members: [FX_ANA, FX_BEN, FX_CARLO],
  contribution_details: [
    contrib('c1', 'mem-ana', '2026-01-15', '100000', 'contribution'),
    contrib('c2', 'mem-ana', '2026-02-15', '50000', 'contribution', {
      method: 'bank_transfer',
      fund: 'Fake Bank',
    }),
    contrib('c3', 'mem-ben', '2026-02-20', '30000', 'contribution'),
    contrib('c4', 'mem-ana', '2026-03-10', '30000', 'withdrawal'),
    contrib('c5', 'mem-ana', '2026-04-05', '50000', 'contribution', {
      reverses: 'c2',
      method: 'bank_transfer',
      fund: 'Fake Bank',
    }),
    contrib('c6', 'mem-ana', '2026-05-01', '25000', 'contribution', { status: 'pending' }),
    contrib('c7', 'mem-ben', '2025-12-20', '10000', 'contribution'),
    contrib('c8', 'mem-ana', '2026-06-10', '30000', 'withdrawal', { reverses: 'c4' }),
  ],
  withdrawal_allocations: [
    {
      contribution_id: 'c4',
      member_id: 'mem-ana',
      from_profit_credits_centavos: '20000',
      from_other_noneligible_centavos: '0',
      from_eligible_centavos: '10000',
    },
  ],
  profit_share_credits: [
    credit('k1', 'mem-ana', '2026-03-01', '20000'),
    credit('k2', 'mem-ben', '2026-03-01', '5000'),
    credit('k3', 'mem-ben', '2026-06-01', '5000', 'k2'),
  ],
}

/* ------------------------------------------------------------------------------------------ */
/* Loan fixture (S36) — view rows as the database returns them; expectations hand-computed     */
/* ------------------------------------------------------------------------------------------ */

/** The administrator's own member record (D18): loans of this member are self loans. */
export const FX_DINA = {
  id: 'mem-dina',
  member_code: 'M-000004',
  full_name: 'Fake Dina Admin',
  status: 'active',
}

const loanRow = (
  id: string,
  member: { id: string; member_code: string; full_name: string },
  status: string,
  over: Record<string, unknown>,
) => ({
  id,
  loan_code: `LN-00000${id.slice(3)}`,
  application_code: `LA-00000${id.slice(3)}`,
  member_id: member.id,
  member_code: member.member_code,
  borrower_name: member.full_name,
  status,
  requested_amount_centavos: '0',
  requested_term_months: 1,
  purpose: 'Fake purpose',
  submitted_by_admin: false,
  submitted_at: '2026-01-01T02:00:00Z',
  principal_centavos: null,
  monthly_rate_percent: null,
  day_count_convention: null,
  term_months: null,
  loan_date: null,
  due_date: null,
  reviewed_at: null,
  reviewed_by: null,
  review_remarks: null,
  released_at: null,
  released_by: null,
  self_approved: false,
  self_released: false,
  next_reminder_date: null,
  ...over,
})

const released = (principal: string, loanDate: string, dueDate: string, term: number) => ({
  requested_amount_centavos: principal,
  requested_term_months: term,
  principal_centavos: principal,
  monthly_rate_percent: '5.0000',
  day_count_convention: 'actual_days_in_month',
  term_months: term,
  loan_date: loanDate,
  due_date: dueDate,
  reviewed_by: 'adm-1',
  released_at: `${loanDate}T01:00:00Z`,
  released_by: 'adm-1',
})

/**
 * Loans (5% monthly, days-in-month convention, D14; "today" = 20 Mar 2026):
 * - LN-000001 Ana 10,000.00 released 1 Jan; RP-000001 on 1 Feb pays 300.00 of the 500.00
 *   January interest (PARTIAL interest payment: 200.00 unpaid after, principal untouched);
 *   overdue — reminder #2 (1 Mar) obligation 1,000.00, paid by grace 300.00, shortfall 700.00.
 * - LN-000002 Ben 5,000.00 released 10 Jan; RP-000002 on 10 Feb pays it off: interest
 *   5,500/31 + 2,250/28 = 257.776… → 257.78, total 5,257.78 (fully paid).
 * - LN-000003 Dina 2,000.00 released 1 Mar, SELF-APPROVED and SELF-RELEASED, no repayments.
 * - LN-000004 Dina 3,000.00 requested, REJECTED by the admin (self-reviewed, D18).
 * - LN-000005 Ben 1,500.00 requested, pending (entered by the admin).
 */
export const LOAN_TABLES = {
  members: [FX_ANA, FX_BEN, FX_DINA],
  loan_details: [
    loanRow('ln-1', FX_ANA, 'overdue', {
      ...released('1000000', '2026-01-01', '2026-04-01', 3),
      purpose: 'Fake store stock',
      submitted_at: '2025-12-20T02:00:00Z',
      reviewed_at: '2025-12-22T03:00:00Z',
      next_reminder_date: '2026-04-01',
    }),
    loanRow('ln-2', FX_BEN, 'fully_paid', {
      ...released('500000', '2026-01-10', '2026-02-10', 1),
      submitted_by_admin: true,
      submitted_at: '2026-01-05T02:00:00Z',
      reviewed_at: '2026-01-08T03:00:00Z',
      review_remarks: 'Fake: ok',
    }),
    loanRow('ln-3', FX_DINA, 'active', {
      ...released('200000', '2026-03-01', '2026-05-01', 2),
      submitted_at: '2026-02-25T02:00:00Z',
      reviewed_at: '2026-02-27T03:00:00Z',
      self_approved: true,
      self_released: true,
      next_reminder_date: '2026-04-01',
    }),
    loanRow('ln-4', FX_DINA, 'rejected', {
      requested_amount_centavos: '300000',
      requested_term_months: 6,
      submitted_at: '2026-03-02T02:00:00Z',
      reviewed_at: '2026-03-03T03:00:00Z',
      reviewed_by: 'adm-1',
      review_remarks: 'Fake: one loan at a time',
      self_approved: true,
    }),
    loanRow('ln-5', FX_BEN, 'pending', {
      requested_amount_centavos: '150000',
      requested_term_months: 2,
      submitted_by_admin: true,
      submitted_at: '2026-03-15T01:00:00Z',
    }),
  ],
  loan_balances: [
    {
      loan_id: 'ln-1',
      loan_code: 'LN-000001',
      member_id: 'mem-ana',
      status: 'overdue',
      loan_date: '2026-01-01',
      principal_centavos: '1000000',
      principal_paid_centavos: '0',
      interest_posted_centavos: '50000',
      interest_paid_centavos: '30000',
      principal_outstanding_centavos: '1000000',
      unpaid_interest_posted_centavos: '20000',
      last_posted_on: '2026-02-01',
      total_paid_centavos: '30000',
      repayment_count: 1,
    },
    {
      loan_id: 'ln-2',
      loan_code: 'LN-000002',
      member_id: 'mem-ben',
      status: 'fully_paid',
      loan_date: '2026-01-10',
      principal_centavos: '500000',
      principal_paid_centavos: '500000',
      interest_posted_centavos: '25778',
      interest_paid_centavos: '25778',
      principal_outstanding_centavos: '0',
      unpaid_interest_posted_centavos: '0',
      last_posted_on: '2026-02-10',
      total_paid_centavos: '525778',
      repayment_count: 1,
    },
    {
      loan_id: 'ln-3',
      loan_code: 'LN-000003',
      member_id: 'mem-dina',
      status: 'active',
      loan_date: '2026-03-01',
      principal_centavos: '200000',
      principal_paid_centavos: '0',
      interest_posted_centavos: '0',
      interest_paid_centavos: '0',
      principal_outstanding_centavos: '200000',
      unpaid_interest_posted_centavos: '0',
      last_posted_on: '2026-03-01',
      total_paid_centavos: '0',
      repayment_count: 0,
    },
  ],
  loan_statement: [
    {
      repayment_id: 'rp-1',
      loan_id: 'ln-1',
      loan_code: 'LN-000001',
      member_id: 'mem-ana',
      posting_seq: 1,
      repayment_code: 'RP-000001',
      paid_on: '2026-02-01',
      payment_method: 'cash',
      reference_no: null,
      amount_centavos: '30000',
      interest_posted_centavos: '50000',
      interest_paid_centavos: '30000',
      principal_paid_centavos: '0',
      unpaid_interest_after_centavos: '20000',
      principal_after_centavos: '1000000',
    },
    {
      repayment_id: 'rp-2',
      loan_id: 'ln-2',
      loan_code: 'LN-000002',
      member_id: 'mem-ben',
      posting_seq: 1,
      repayment_code: 'RP-000002',
      paid_on: '2026-02-10',
      payment_method: 'bank_transfer',
      reference_no: 'FAKE-REF-2',
      amount_centavos: '525778',
      interest_posted_centavos: '25778',
      interest_paid_centavos: '25778',
      principal_paid_centavos: '500000',
      unpaid_interest_after_centavos: '0',
      principal_after_centavos: '0',
    },
  ],
  loan_overdue_evaluations: [
    {
      id: 1,
      loan_id: 'ln-1',
      evaluated_on: '2026-02-07',
      grace_days: 5,
      reminder_no: 1,
      due_date: '2026-02-01',
      grace_ends_on: '2026-02-06',
      obligation_centavos: '50000',
      interest_paid_by_grace_centavos: '30000',
      interest_paid_to_date_centavos: '30000',
      interest_shortfall_centavos: '20000',
      balance_centavos: '1030714',
      result: 'overdue',
      reason: 'missed_reminder',
    },
    {
      id: 2,
      loan_id: 'ln-3',
      evaluated_on: '2026-03-02',
      grace_days: 5,
      reminder_no: null,
      due_date: null,
      grace_ends_on: null,
      obligation_centavos: '0',
      interest_paid_by_grace_centavos: '0',
      interest_paid_to_date_centavos: '0',
      interest_shortfall_centavos: '0',
      balance_centavos: '200000',
      result: 'not_due',
      reason: null,
    },
    {
      id: 5,
      loan_id: 'ln-1',
      evaluated_on: '2026-03-07',
      grace_days: 5,
      reminder_no: 2,
      due_date: '2026-03-01',
      grace_ends_on: '2026-03-06',
      obligation_centavos: '100000',
      interest_paid_by_grace_centavos: '30000',
      interest_paid_to_date_centavos: '30000',
      interest_shortfall_centavos: '70000',
      balance_centavos: '1079677',
      result: 'overdue',
      reason: 'missed_reminder',
    },
  ],
  financial_transactions: [
    { id: 't1', txn_type: 'loan_release', source_id: 'ln-1', account_id: 'acc-vault' },
    { id: 't2', txn_type: 'loan_release', source_id: 'ln-2', account_id: 'acc-bank' },
    { id: 't3', txn_type: 'loan_release', source_id: 'ln-3', account_id: 'acc-vault' },
    { id: 't4', txn_type: 'loan_repayment', source_id: 'ln-1', account_id: 'acc-bank' },
  ],
  financial_accounts: [
    { id: 'acc-bank', name: 'Fake Bank' },
    { id: 'acc-vault', name: 'Fake Vault' },
  ],
  profiles: [
    { id: 'adm-1', linked_member: { member_code: 'M-000004', full_name: 'Fake Dina Admin' } },
  ],
}

/**
 * `loan_quote()` rows by loan and date (server today = 20 Mar 2026), hand-computed:
 * LN-000001 from 1 Feb: Feb 28 days × 500/28 = 500.00; Mar 1–19: 19 × 500/31 = 306.4516…
 *   → 806.45 accrued; + 200.00 posted unpaid = 1,006.45; payoff 11,006.45.
 *   To 31 Mar: 500.00 + 30 × 500/31 = 983.87 → 1,183.87; payoff 11,183.87.
 * LN-000003 from 1 Mar: 19 × 100/31 = 61.29; to 31 Mar: 30 × 100/31 = 96.77.
 */
const QUOTES: Record<string, [string, string, string, number]> = {
  'ln-1@2026-03-20': ['2026-02-01', '1000000', '20000', 80645],
  'ln-1@2026-03-31': ['2026-02-01', '1000000', '20000', 98387],
  'ln-3@2026-03-20': ['2026-03-01', '200000', '0', 6129],
  'ln-3@2026-03-31': ['2026-03-01', '200000', '0', 9677],
}
export const FAKE_TODAY = '2026-03-20'

export function fakeLoanQuote(args: unknown) {
  const { p_loan_id: id, p_as_of: asOf = FAKE_TODAY } = args as {
    p_loan_id: string
    p_as_of?: string
  }
  const q = QUOTES[`${id}@${asOf}`]
  if (!q) throw new Error(`no fake quote for ${id}@${asOf}`)
  const [last, principal, posted, accrued] = q
  const due = BigInt(posted) + BigInt(accrued)
  return [
    {
      loan_id: id,
      as_of: asOf,
      last_posted_on: last,
      days: 0,
      principal_outstanding_centavos: principal,
      unpaid_interest_posted_centavos: posted,
      interest_accrued_since_last_posting_centavos: String(accrued),
      unpaid_interest_total_centavos: due.toString(),
      payoff_centavos: (due + BigInt(principal)).toString(),
    },
  ]
}
