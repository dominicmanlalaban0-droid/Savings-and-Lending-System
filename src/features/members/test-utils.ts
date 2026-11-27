import { vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import type { Member, MemberUpdate } from './members'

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

/** Mocked supabase client covering the `members` queries this feature makes. */
export function fakeMembersClient(
  opts: { rows?: Member[]; updateError?: { message: string } | null } = {},
) {
  let rows = [...(opts.rows ?? [ANA, BEN, CARLO])]

  const order = vi.fn(async () => ({ data: rows, error: null }))
  const selectEq = vi.fn((_col: string, id: string) => ({
    maybeSingle: async () => ({ data: rows.find((r) => r.id === id) ?? null, error: null }),
  }))
  const select = vi.fn(() => ({ order, eq: selectEq }))

  const update = vi.fn((patch: MemberUpdate) => ({
    eq: (_col: string, id: string) => ({
      select: () => ({
        single: async () => {
          if (opts.updateError) return { data: null, error: opts.updateError }
          rows = rows.map((r) => (r.id === id ? { ...r, ...patch } : r))
          return { data: rows.find((r) => r.id === id) ?? null, error: null }
        },
      }),
    }),
  }))
  const del = vi.fn()

  const from = vi.fn(() => ({ select, update, delete: del }))
  const client = { from } as unknown as TypedSupabaseClient
  return { from, select, order, selectEq, update, del, client, getClient: async () => client }
}
