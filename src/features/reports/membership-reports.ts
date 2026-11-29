/**
 * S35 · Membership reports (spec §4 M8): Active Members, Inactive Members, Membership
 * Applications. (Member Directory is the S34 sample in `member-directory.ts`.)
 * No residential addresses anywhere (spec M2).
 */
import { statusLabel } from '@/components/ui/status-badge'
import {
  APPLICATION_COLUMNS,
  type ApplicationStatus,
  type MembershipApplication,
} from '@/features/membership/applications'
import { MEMBER_BASE_COLUMNS, type MemberStatus } from '@/features/members/members'
import {
  fetchAllPages,
  manilaDateOf,
  manilaTimestampBounds,
  type GetClient,
  type ReportDefinition,
  type ReportFilters,
} from './framework'
import { memberDirectoryReport, type MemberDirectoryRow } from './member-directory'

/* ------------------------------------------------------------------------------------------ */
/* Active / inactive members                                                                   */
/* ------------------------------------------------------------------------------------------ */

const INACTIVE_STATUSES: readonly MemberStatus[] = ['inactive', 'suspended']

async function fetchMembersWithStatus(
  getClient: GetClient,
  statuses: readonly MemberStatus[],
  filters: ReportFilters,
): Promise<MemberDirectoryRow[]> {
  const client = await getClient()
  return fetchAllPages<MemberDirectoryRow>((from, to) => {
    let query = client
      .from('members')
      .select(MEMBER_BASE_COLUMNS)
      .in('status', [...statuses])
    if (filters.from) query = query.gte('date_joined', filters.from)
    if (filters.to) query = query.lte('date_joined', filters.to)
    return query.order('member_code', { ascending: true }).range(from, to)
  })
}

const memberColumns = memberDirectoryReport.columns

export const activeMembersReport: ReportDefinition<MemberDirectoryRow> = {
  id: 'active-members',
  title: 'Active Members',
  description: 'Members whose status is Active, with contact details and date joined.',
  columns: memberColumns.filter((c) => c.id !== 'status'),
  filters: { dateRange: { label: 'Date joined' } },
  getRowId: (m) => m.id,
  totals: { label: (rows) => `Active members: ${rows.length}` },
  fetch: (filters, getClient) => fetchMembersWithStatus(getClient, ['active'], filters),
}

export const inactiveMembersReport: ReportDefinition<MemberDirectoryRow> = {
  id: 'inactive-members',
  title: 'Inactive Members',
  description: 'Inactive and suspended members (filter by status), with date joined.',
  columns: memberColumns,
  filters: {
    dateRange: { label: 'Date joined' },
    status: { options: INACTIVE_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })) },
  },
  getRowId: (m) => m.id,
  totals: { label: (rows) => `Inactive / suspended members: ${rows.length}` },
  fetch: (filters, getClient) => {
    const chosen = INACTIVE_STATUSES.filter((s) => filters.statuses.includes(s))
    return fetchMembersWithStatus(
      getClient,
      chosen.length > 0 ? chosen : INACTIVE_STATUSES,
      filters,
    )
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Membership applications                                                                     */
/* ------------------------------------------------------------------------------------------ */

const APPLICATION_STATUSES: readonly ApplicationStatus[] = ['pending', 'approved', 'rejected']

export type ApplicationReportRow = MembershipApplication & {
  submittedOn: string
  reviewedOn: string | null
  reviewer: string | null
}

type ReviewerRow = {
  id: string
  linked_member: { member_code: string; full_name: string } | null
}

/** Reviewer label: the admin's linked member (D18) when set, otherwise a short admin id. */
export function reviewerLabel(id: string, linked: ReviewerRow['linked_member']): string {
  return linked ? `${linked.full_name} (${linked.member_code})` : `Admin ${id.slice(0, 8)}`
}

export const membershipApplicationsReport: ReportDefinition<ApplicationReportRow> = {
  id: 'membership-applications',
  title: 'Membership Applications',
  description: 'Applications by status and submission date, with reviewer and remarks.',
  columns: [
    { id: 'submitted', header: 'Submitted', type: 'date', value: (a) => a.submittedOn },
    { id: 'full_name', header: 'Applicant', type: 'text', value: (a) => a.full_name },
    { id: 'contact_number', header: 'Contact', type: 'text', value: (a) => a.contact_number },
    { id: 'email', header: 'Email', type: 'text', value: (a) => a.email },
    { id: 'status', header: 'Status', type: 'text', value: (a) => statusLabel(a.status) },
    { id: 'reviewed', header: 'Reviewed', type: 'date', value: (a) => a.reviewedOn },
    { id: 'reviewer', header: 'Reviewer', type: 'text', value: (a) => a.reviewer },
    { id: 'remarks', header: 'Remarks', type: 'text', value: (a) => a.review_remarks },
    { id: 'member_code', header: 'Member ID', type: 'text', value: (a) => a.member?.member_code },
  ],
  filters: {
    dateRange: { label: 'Submitted' },
    status: { options: APPLICATION_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })) },
  },
  getRowId: (a) => a.id,
  totals: {
    label: (rows) => {
      const n = (s: ApplicationStatus) => rows.filter((r) => r.status === s).length
      return `Applications: ${rows.length} (pending ${n('pending')}, approved ${n('approved')}, rejected ${n('rejected')})`
    },
  },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const bounds = manilaTimestampBounds(filters.from, filters.to)
    const chosen = APPLICATION_STATUSES.filter((s) => filters.statuses.includes(s))
    const apps = await fetchAllPages<MembershipApplication & { reviewed_by: string | null }>(
      (from, to) => {
        let query = client
          .from('membership_applications')
          .select(`${APPLICATION_COLUMNS}, reviewed_by`)
        if (chosen.length > 0) query = query.in('status', chosen)
        if (bounds.gte) query = query.gte('submitted_at', bounds.gte)
        if (bounds.lt) query = query.lt('submitted_at', bounds.lt)
        return query
          .order('submitted_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
      },
    )
    const reviewerIds = [...new Set(apps.flatMap((a) => (a.reviewed_by ? [a.reviewed_by] : [])))]
    const reviewers = new Map<string, string>()
    if (reviewerIds.length > 0) {
      const profiles = await fetchAllPages<ReviewerRow>((from, to) =>
        client
          .from('profiles')
          .select(
            'id, linked_member:members!profiles_linked_member_id_fkey(member_code, full_name)',
          )
          .in('id', reviewerIds)
          .order('id', { ascending: true })
          .range(from, to),
      )
      for (const p of profiles) reviewers.set(p.id, reviewerLabel(p.id, p.linked_member))
    }
    return apps.map(({ reviewed_by, ...a }) => ({
      ...a,
      submittedOn: manilaDateOf(a.submitted_at),
      reviewedOn: a.reviewed_at ? manilaDateOf(a.reviewed_at) : null,
      reviewer: reviewed_by
        ? (reviewers.get(reviewed_by) ?? reviewerLabel(reviewed_by, null))
        : null,
    }))
  },
}
