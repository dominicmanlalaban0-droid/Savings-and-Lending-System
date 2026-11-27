import { PageHeader } from '@/app/pages'
import { Card } from '@/components/ui/cards'
import { StatusBadge } from '@/components/ui/status-badge'
import { formatDateJoined, loadClient, type GetClient } from '@/features/members/members'
import { useMyMember } from './hooks'
import { MY_MEMBER_LOAD_FAILED, MY_MEMBER_NOT_LINKED } from './portal'

const DESCRIPTION = 'Your membership details. Contact the administrator to change them.'

/** Read-only view of the caller's own member record. No edit or delete controls. */
export function MyProfilePage({ getClient = loadClient }: { getClient?: GetClient }) {
  const me = useMyMember(getClient)

  if (me.isPending || me.isError || !me.data) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="My profile" description={DESCRIPTION} />
        {me.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading…
          </p>
        ) : (
          <p role="alert" className="text-sm text-danger">
            {me.isError ? MY_MEMBER_LOAD_FAILED : MY_MEMBER_NOT_LINKED}
          </p>
        )}
      </div>
    )
  }

  const m = me.data
  const fields: readonly [string, React.ReactNode][] = [
    ['Member ID', m.member_code],
    ['Full name', m.full_name],
    ['Contact number', m.contact_number ?? '—'],
    ['Email', m.email ?? '—'],
    ['Date joined', formatDateJoined(m.date_joined)],
    ['Status', <StatusBadge key="status" status={m.status} />],
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="My profile" description={DESCRIPTION} />
      <Card className="p-4 sm:p-6" aria-labelledby="my-details">
        <h2 id="my-details" className="mb-4 text-lg font-semibold">
          Member details
        </h2>
        <dl className="grid gap-4 sm:grid-cols-2">
          {fields.map(([label, value]) => (
            <div key={label} className="flex flex-col gap-1">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="text-sm font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </div>
  )
}
