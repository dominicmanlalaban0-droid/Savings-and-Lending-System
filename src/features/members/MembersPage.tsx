import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { StatusBadge, statusLabel } from '@/components/ui/status-badge'
import { OverdueCountCell } from '@/features/contributions/SchedulePanels'
import { useOverdueCounts } from '@/features/contributions/schedules'
import { useMembers } from './hooks'
import {
  STATUS_FILTERS,
  formatDateJoined,
  loadClient,
  memberPath,
  type GetClient,
  type Member,
  type StatusFilter,
} from './members'

export const MEMBERS_LOAD_FAILED = 'Could not load members.'

const SELECT_CLASS =
  'flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm'

export function MembersPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const navigate = useNavigate()
  const [status, setStatus] = useState<StatusFilter>('all')
  const members = useMembers(getClient)
  // S33b (D27): overdue contribution schedule items per member (tracking only).
  const overdue = useOverdueCounts(getClient)
  const overdueByMember = useMemo(() => {
    if (!overdue.data) return null
    return new Map(overdue.data.map((o) => [o.memberId, o.count] as const))
  }, [overdue.data])

  const rows = useMemo(() => {
    const all = members.data ?? []
    return status === 'all' ? all : all.filter((m) => m.status === status)
  }, [members.data, status])

  const columns: DataTableColumn<Member>[] = [
    {
      id: 'member_code',
      header: 'Member ID',
      accessor: (m) => m.member_code,
      cell: (m) => (
        <Link
          to={memberPath(m)}
          className="font-medium underline-offset-4 hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          {m.member_code}
        </Link>
      ),
      sortable: true,
    },
    { id: 'full_name', header: 'Full name', accessor: (m) => m.full_name, sortable: true },
    {
      id: 'contact_number',
      header: 'Contact number',
      accessor: (m) => m.contact_number,
      searchable: false,
    },
    { id: 'email', header: 'Email', accessor: (m) => m.email, sortable: true },
    {
      id: 'date_joined',
      header: 'Date joined',
      accessor: (m) => m.date_joined,
      cell: (m) => formatDateJoined(m.date_joined),
      sortable: true,
      searchable: false,
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (m) => m.status,
      cell: (m) => <StatusBadge status={m.status} />,
      sortable: true,
      searchable: false,
    },
    {
      id: 'overdue_items',
      header: 'Overdue items',
      accessor: (m) => overdueByMember?.get(m.id) ?? 0,
      cell: (m) => (
        <OverdueCountCell count={overdueByMember ? (overdueByMember.get(m.id) ?? 0) : undefined} />
      ),
      sortable: true,
      searchable: false,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Members"
        description="Member directory. New members are added by approving applications."
      />
      <Card className="p-4 sm:p-6">
        {members.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {MEMBERS_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="Members"
          searchPlaceholder="Search name, Member ID or email…"
          data={rows}
          columns={columns}
          getRowId={(m) => m.id}
          loading={members.isLoading}
          initialSort={{ columnId: 'member_code', direction: 'asc' }}
          emptyMessage="No members."
          onRowClick={(m) => void navigate(memberPath(m))}
          rowLabel={(m) => `${m.member_code} ${m.full_name}`}
          toolbar={
            <label className="flex items-center gap-2 text-sm">
              <span className="font-medium">Status</span>
              <select
                aria-label="Filter by status"
                className={SELECT_CLASS}
                value={status}
                onChange={(e) => setStatus(e.target.value as StatusFilter)}
              >
                {STATUS_FILTERS.map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(s)}
                  </option>
                ))}
              </select>
            </label>
          }
        />
      </Card>
    </div>
  )
}
