import { z } from 'zod'
import type { Database } from '@/lib/database.types'
import { centavos, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

export type MemberStatus = Database['public']['Enums']['member_status']
export type StatusFilter = MemberStatus | 'all'

export const MEMBER_STATUSES: readonly MemberStatus[] = ['active', 'inactive', 'suspended']
export const STATUS_FILTERS: readonly StatusFilter[] = ['all', ...MEMBER_STATUSES]

/** Spec M2 member information. There is deliberately no address of any kind. */
export type Member = {
  id: string
  member_code: string
  full_name: string
  contact_number: string | null
  email: string | null
  date_joined: string
  status: MemberStatus
  notes: string | null
}

/** Columns of `members` itself. Notes are NOT here: they live in admin-only `member_notes`. */
export const MEMBER_BASE_COLUMNS =
  'id, member_code, full_name, contact_number, email, date_joined, status'

/**
 * Admin read: member columns plus the embedded admin-only notes (S12: `member_notes`, RLS
 * admin-only — a member's session gets `member_notes: null`).
 */
export const MEMBER_COLUMNS = `${MEMBER_BASE_COLUMNS}, member_notes(notes)`

/** Row shape returned by `MEMBER_COLUMNS`. */
export type MemberRow = Omit<Member, 'notes'> & { member_notes: { notes: string | null } | null }

export function toMember({ member_notes, ...row }: MemberRow): Member {
  return { ...row, notes: member_notes?.notes ?? null }
}

export const memberPath = (member: Pick<Member, 'id'>) => `/admin/members/${member.id}`

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' })
/** `date_joined` is a calendar date ('YYYY-MM-DD'); format it without shifting the day. */
export const formatDateJoined = (iso: string) => dateFormat.format(new Date(`${iso}T00:00:00Z`))

export const membersQueryKey = ['members'] as const
export const memberQueryKey = (id: string) => ['members', id] as const

export async function fetchMembers(client: TypedSupabaseClient): Promise<Member[]> {
  const { data, error } = await client
    .from('members')
    .select(MEMBER_COLUMNS)
    .order('member_code', { ascending: true })
  if (error) throw new Error(error.message)
  return ((data ?? []) as MemberRow[]).map(toMember)
}

export async function fetchMember(client: TypedSupabaseClient, id: string): Promise<Member | null> {
  const { data, error } = await client
    .from('members')
    .select(MEMBER_COLUMNS)
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data ? toMember(data as MemberRow) : null
}

/* ---------------------------------------------------------------------------------------------- */

export const NAME_MIN = 2
export const NAME_MAX = 120
export const CONTACT_MIN = 7
export const CONTACT_MAX = 20
export const EMAIL_MAX = 254
export const NOTES_MAX = 1000

const CONTACT_PATTERN = /^\+?[0-9]([0-9 -]*[0-9])?$/

/** Edit form. Contact number and email are optional on members, but validated when given. */
export const memberEditSchema = z.object({
  full_name: z
    .string()
    .trim()
    .min(NAME_MIN, `Enter the full name (at least ${NAME_MIN} characters).`)
    .max(NAME_MAX, `Use at most ${NAME_MAX} characters.`),
  contact_number: z
    .string()
    .trim()
    .refine(
      (v) =>
        v === '' ||
        (v.length >= CONTACT_MIN &&
          v.length <= CONTACT_MAX &&
          CONTACT_PATTERN.test(v) &&
          v.replace(/[^0-9]/g, '').length >= CONTACT_MIN),
      'Enter a valid contact number (digits, spaces, dashes, optional leading +), e.g. 0917 123 4567.',
    ),
  email: z
    .string()
    .trim()
    .max(EMAIL_MAX, 'Email address is too long.')
    .refine((v) => v === '' || z.email().safeParse(v).success, 'Enter a valid email address.'),
  notes: z.string().trim().max(NOTES_MAX, `Use at most ${NOTES_MAX} characters.`),
})

export type MemberEditValues = z.infer<typeof memberEditSchema>

/** Only these columns may be changed from the UI. Member ID and date joined are read-only. */
export type MemberUpdate = {
  full_name?: string
  contact_number?: string | null
  email?: string | null
  notes?: string | null
  status?: MemberStatus
}

export function editValuesFromMember(member: Member): MemberEditValues {
  return {
    full_name: member.full_name,
    contact_number: member.contact_number ?? '',
    email: member.email ?? '',
    notes: member.notes ?? '',
  }
}

/** Parsed (trimmed) form values → update payload; blanks become NULL. */
export function toMemberUpdate(values: MemberEditValues): MemberUpdate {
  return {
    full_name: values.full_name,
    contact_number: values.contact_number || null,
    email: values.email || null,
    notes: values.notes || null,
  }
}

/**
 * Updates `members` columns, then (when `notes` is in the patch) the admin-only notes through
 * the `set_member_notes` RPC (admin check, trim and audit happen in the database).
 */
export async function updateMember(
  client: TypedSupabaseClient,
  id: string,
  patch: MemberUpdate,
): Promise<Member> {
  const { notes, ...fields } = patch
  const hasNotes = 'notes' in patch
  let member: Member | null
  if (Object.keys(fields).length > 0) {
    const { data, error } = await client
      .from('members')
      .update(fields)
      .eq('id', id)
      .select(MEMBER_COLUMNS)
      .single()
    if (error) throw new Error(error.message)
    member = toMember(data as MemberRow)
  } else {
    member = await fetchMember(client, id)
    if (!member) throw new Error('Member not found.')
  }
  if (!hasNotes) return member
  const { data: saved, error } = await client.rpc('set_member_notes', {
    p_member_id: id,
    p_notes: notes ?? '',
  })
  if (error) throw new Error(error.message)
  return { ...member, notes: saved ?? null }
}

/* ---------------------------------------------------------------------------------------------- */

export type MemberFinancialSummary = {
  totalContributions: Centavos
  totalSavings: Centavos
  activeLoans: number
  outstandingPrincipal: Centavos
  outstandingInterest: Centavos
}

export const FINANCIAL_SUMMARY_NOTE = 'Available after contributions/loans modules'

/** PLACEHOLDER: real verified-only figures arrive with S17 (contributions) and S26 (loans). */
export const PLACEHOLDER_FINANCIAL_SUMMARY: MemberFinancialSummary = {
  totalContributions: centavos(0),
  totalSavings: centavos(0),
  activeLoans: 0,
  outstandingPrincipal: centavos(0),
  outstandingInterest: centavos(0),
}
