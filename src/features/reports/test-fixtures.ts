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
  const rpc = async (name: string, args?: unknown) => {
    rpcCalls.push([name, args])
    const fn = rpcs[name]
    return fn ? { data: fn(args), error: null } : { data: null, error: { message: `no ${name}` } }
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
