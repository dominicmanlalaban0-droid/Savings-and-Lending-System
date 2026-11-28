import { vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import type { Member, MemberRow, MemberUpdate } from './members'

export const ANA: Member = {
  id: '0a8c5a52-6a37-4d3e-9a43-0d2a1d8f9b01',
  member_code: 'M-000001',
  full_name: 'Fake Ana Reyes',
  contact_number: '0917 111 2222',
  email: 'fake.ana@example.test',
  date_joined: '2026-01-15',
  status: 'active',
  notes: 'Founding member',
}
export const BEN: Member = {
  id: '0a8c5a52-6a37-4d3e-9a43-0d2a1d8f9b02',
  member_code: 'M-000002',
  full_name: 'Fake Ben Cruz',
  contact_number: null,
  email: 'fake.ben@example.test',
  date_joined: '2026-03-01',
  status: 'inactive',
  notes: null,
}
export const CARLO: Member = {
  id: '0a8c5a52-6a37-4d3e-9a43-0d2a1d8f9b03',
  member_code: 'M-000003',
  full_name: 'Fake Carlo Santos',
  contact_number: '+63 917 333 4444',
  email: null,
  date_joined: '2026-06-30',
  status: 'suspended',
  notes: null,
}

/** DB row shape (notes embedded from the admin-only `member_notes` table). */
export function toRow({ notes, ...member }: Member): MemberRow {
  return { ...member, member_notes: notes === null ? null : { notes } }
}

/** Mocked supabase client covering the `members` queries and the `set_member_notes` RPC. */
export function fakeMembersClient(
  opts: {
    rows?: Member[]
    updateError?: { message: string } | null
    notesError?: { message: string } | null
    /** Exact-text totals per member id; members without an entry get '0'. */
    totals?: Record<string, { contributions: string; withdrawals: string; savings: string }>
    totalsError?: { message: string } | null
  } = {},
) {
  let rows = [...(opts.rows ?? [ANA, BEN, CARLO])]

  const order = vi.fn(async () => ({ data: rows.map(toRow), error: null }))
  const selectEq = vi.fn((_col: string, id: string) => ({
    maybeSingle: async () => {
      const row = rows.find((r) => r.id === id)
      return { data: row ? toRow(row) : null, error: null }
    },
  }))
  const select = vi.fn(() => ({ order, eq: selectEq }))

  const update = vi.fn((patch: Omit<MemberUpdate, 'notes'>) => ({
    eq: (_col: string, id: string) => ({
      select: () => ({
        single: async () => {
          if (opts.updateError) return { data: null, error: opts.updateError }
          rows = rows.map((r) => (r.id === id ? { ...r, ...patch } : r))
          const row = rows.find((r) => r.id === id)
          return { data: row ? toRow(row) : null, error: null }
        },
      }),
    }),
  }))
  const del = vi.fn()

  /** Mirrors the DB function: trims, blank → null. */
  const rpc = vi.fn(async (_fn: string, args: { p_member_id: string; p_notes: string }) => {
    if (opts.notesError) return { data: null, error: opts.notesError }
    const notes = args.p_notes.trim() || null
    rows = rows.map((r) => (r.id === args.p_member_id ? { ...r, notes } : r))
    return { data: notes, error: null }
  })

  /** S17: `member_contribution_totals` by member id (verified-only totals, exact text). */
  const totalsEq = vi.fn((_col: string, id: string) => ({
    maybeSingle: async () => {
      if (opts.totalsError) return { data: null, error: opts.totalsError }
      const member = rows.find((r) => r.id === id)
      const t = opts.totals?.[id]
      if (!member) return { data: null, error: null }
      return {
        data: {
          member_id: member.id,
          member_code: member.member_code,
          member_name: member.full_name,
          total_contributions_centavos: t?.contributions ?? '0',
          total_withdrawals_centavos: t?.withdrawals ?? '0',
          total_savings_centavos: t?.savings ?? '0',
          verified_count: 0,
          pending_count: 0,
        },
        error: null,
      }
    },
  }))
  const totalsSelect = vi.fn(() => ({ eq: totalsEq }))

  const from = vi.fn((table: string) =>
    table === 'member_contribution_totals'
      ? { select: totalsSelect }
      : { select, update, delete: del },
  )
  const client = { from, rpc } as unknown as TypedSupabaseClient
  return {
    from,
    select,
    order,
    selectEq,
    update,
    del,
    rpc,
    totalsSelect,
    totalsEq,
    client,
    getClient: async () => client,
  }
}
