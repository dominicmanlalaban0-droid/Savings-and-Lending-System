/** S34 sample report — spec M8 Membership: Member Directory (no addresses, spec M2). */
import { statusLabel } from '@/components/ui/status-badge'
import {
  MEMBER_BASE_COLUMNS,
  MEMBER_STATUSES,
  type Member,
  type MemberStatus,
} from '@/features/members/members'
import type { ReportDefinition, ReportFilters } from './framework'

export type MemberDirectoryRow = Omit<Member, 'notes'>

export const memberDirectoryReport: ReportDefinition<MemberDirectoryRow> = {
  id: 'member-directory',
  title: 'Member Directory',
  description: 'All members with contact details, date joined and status.',
  columns: [
    { id: 'member_code', header: 'Member ID', type: 'text', value: (m) => m.member_code },
    { id: 'full_name', header: 'Name', type: 'text', value: (m) => m.full_name },
    { id: 'contact_number', header: 'Contact', type: 'text', value: (m) => m.contact_number },
    { id: 'email', header: 'Email', type: 'text', value: (m) => m.email },
    { id: 'date_joined', header: 'Date joined', type: 'date', value: (m) => m.date_joined },
    { id: 'status', header: 'Status', type: 'text', value: (m) => statusLabel(m.status) },
  ],
  filters: {
    dateRange: { label: 'Date joined' },
    status: { options: MEMBER_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })) },
  },
  getRowId: (m) => m.id,
  totals: { label: (rows) => `Total members: ${rows.length}` },
  fetch: async (filters: ReportFilters, getClient) => {
    const client = await getClient()
    let query = client.from('members').select(MEMBER_BASE_COLUMNS)
    if (filters.statuses.length > 0) {
      query = query.in('status', filters.statuses as MemberStatus[])
    }
    if (filters.from) query = query.gte('date_joined', filters.from)
    if (filters.to) query = query.lte('date_joined', filters.to)
    const { data, error } = await query.order('member_code', { ascending: true })
    if (error) throw new Error(error.message)
    return (data ?? []) as MemberDirectoryRow[]
  },
}
