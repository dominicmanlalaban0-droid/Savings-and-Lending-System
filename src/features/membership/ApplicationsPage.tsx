import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  FormModal,
} from '@/components/ui/dialogs'
import { StatusBadge, statusLabel } from '@/components/ui/status-badge'
import { loadClient, type GetClient } from './application'
import {
  approveApplication,
  applicationsQueryKey,
  fetchApplications,
  rejectApplication,
  rejectSchema,
  REMARKS_MAX,
  STATUS_FILTERS,
  type IssuedCredentials,
  type MembershipApplication,
  type RejectValues,
  type StatusFilter,
} from './applications'

export const LOAD_FAILED = 'Could not load applications.'
export const PASSWORD_WARNING =
  'This temporary password will not be shown again. Copy it now and give it to the member ' +
  'in person; they must change it at first sign-in.'

const SELECT_CLASS =
  'flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm'
const TEXTAREA_CLASS =
  'flex min-h-20 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

const dateTime = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Manila',
})
const formatDateTime = (iso: string | null) => (iso ? dateTime.format(new Date(iso)) : '—')

/* ---------------------------------------------------------------------------------------------- */

function ApproveDialog({
  application,
  onOpenChange,
  onApprove,
}: {
  application: MembershipApplication | null
  onOpenChange: (open: boolean) => void
  onApprove: (application: MembershipApplication, remarks: string) => Promise<void>
}) {
  const [remarks, setRemarks] = useState('')
  return (
    <ConfirmDialog
      open={application !== null}
      onOpenChange={(open) => {
        if (!open) setRemarks('')
        onOpenChange(open)
      }}
      title="Approve application?"
      description={
        application
          ? `This creates member ${application.full_name} and a login for ${application.email} with a one-time temporary password.`
          : undefined
      }
      confirmLabel="Approve"
      onConfirm={async () => {
        if (application) await onApprove(application, remarks)
        setRemarks('')
      }}
    >
      <div className="space-y-2">
        <label htmlFor="approve-remarks" className="text-sm font-medium">
          Remarks (optional)
        </label>
        <textarea
          id="approve-remarks"
          className={TEXTAREA_CLASS}
          maxLength={REMARKS_MAX}
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
        />
      </div>
    </ConfirmDialog>
  )
}

function RejectDialog({
  application,
  onOpenChange,
  onReject,
}: {
  application: MembershipApplication | null
  onOpenChange: (open: boolean) => void
  onReject: (application: MembershipApplication, remarks: string) => Promise<void>
}) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<RejectValues>({ resolver: zodResolver(rejectSchema), defaultValues: { remarks: '' } })

  const close = (open: boolean) => {
    if (!open) reset({ remarks: '' })
    onOpenChange(open)
  }

  return (
    <FormModal
      open={application !== null}
      onOpenChange={close}
      title="Reject application"
      description={application ? `${application.full_name} · ${application.email}` : undefined}
      submitLabel="Reject"
      onSubmit={handleSubmit(async ({ remarks }) => {
        if (!application) return
        await onReject(application, remarks)
        close(false)
      })}
    >
      <div className="space-y-2">
        <label htmlFor="reject-remarks" className="text-sm font-medium">
          Remarks (required)
        </label>
        <textarea
          id="reject-remarks"
          className={TEXTAREA_CLASS}
          {...(errors.remarks
            ? { 'aria-invalid': true as const, 'aria-describedby': 'reject-remarks-error' }
            : {})}
          {...register('remarks')}
        />
        {errors.remarks ? (
          <p id="reject-remarks-error" className="text-sm text-destructive">
            {errors.remarks.message}
          </p>
        ) : null}
      </div>
    </FormModal>
  )
}

/** Shows the one-time credentials. Closing discards them (they live only in this dialog's prop). */
function CredentialsDialog({
  credentials,
  onClose,
}: {
  credentials: IssuedCredentials | null
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (!credentials) return
    try {
      await navigator.clipboard.writeText(credentials.temporary_password)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <Dialog
      open={credentials !== null}
      onOpenChange={(open) => {
        if (!open) {
          setCopied(false)
          onClose()
        }
      }}
    >
      <DialogContent>
        <div className="flex flex-col gap-2 pr-6">
          <DialogTitle className="text-lg font-semibold">Application approved</DialogTitle>
          <DialogDescription>Login details for the new member.</DialogDescription>
        </div>
        {credentials ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Member ID</dt>
            <dd className="font-medium">{credentials.member_code}</dd>
            <dt className="text-muted-foreground">Email</dt>
            <dd className="font-medium break-all">{credentials.email}</dd>
            <dt className="text-muted-foreground">Temporary password</dt>
            <dd className="flex items-center gap-2">
              <code data-testid="temporary-password" className="rounded bg-muted px-2 py-1">
                {credentials.temporary_password}
              </code>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void copy()}
                aria-label="Copy temporary password"
              >
                <Copy aria-hidden="true" />
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </dd>
          </dl>
        ) : null}
        <p role="alert" className="rounded-md bg-warning-soft p-3 text-sm text-warning">
          {PASSWORD_WARNING}
        </p>
        <div className="flex justify-end">
          <Button
            type="button"
            onClick={() => {
              setCopied(false)
              onClose()
            }}
          >
            Done
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/* ---------------------------------------------------------------------------------------------- */

export function ApplicationsPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<StatusFilter>('pending')
  const [approving, setApproving] = useState<MembershipApplication | null>(null)
  const [rejecting, setRejecting] = useState<MembershipApplication | null>(null)
  // The temporary password lives only here, never in the query/mutation cache, and is
  // dropped as soon as the dialog closes.
  const [credentials, setCredentials] = useState<IssuedCredentials | null>(null)

  const applications = useQuery({
    queryKey: applicationsQueryKey(status),
    queryFn: async () => fetchApplications(await getClient(), status),
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['membership-applications'] })

  const approve = async (application: MembershipApplication, remarks: string) => {
    const issued = await approveApplication(await getClient(), application.id, remarks)
    setCredentials(issued)
    void refresh()
  }

  const reject = async (application: MembershipApplication, remarks: string) => {
    await rejectApplication(await getClient(), application.id, remarks)
    void refresh()
  }

  const columns: DataTableColumn<MembershipApplication>[] = [
    {
      id: 'submitted_at',
      header: 'Submitted',
      accessor: (r) => r.submitted_at,
      cell: (r) => formatDateTime(r.submitted_at),
      sortable: true,
      searchable: false,
    },
    { id: 'full_name', header: 'Name', accessor: (r) => r.full_name, sortable: true },
    { id: 'contact_number', header: 'Contact', accessor: (r) => r.contact_number },
    { id: 'email', header: 'Email', accessor: (r) => r.email, sortable: true },
    {
      id: 'status',
      header: 'Status',
      accessor: (r) => r.status,
      cell: (r) => <StatusBadge status={r.status} />,
      sortable: true,
    },
    {
      id: 'member_code',
      header: 'Member ID',
      accessor: (r) => r.member?.member_code ?? null,
      cell: (r) => r.member?.member_code ?? '—',
    },
    {
      id: 'review_remarks',
      header: 'Remarks',
      accessor: (r) => r.review_remarks ?? r.notes,
      cell: (r) => r.review_remarks ?? (r.notes ? <span className="italic">{r.notes}</span> : '—'),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (r) =>
        r.status === 'pending' ? (
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={() => setApproving(r)} aria-label={`Approve ${r.full_name}`}>
              Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setRejecting(r)}
              aria-label={`Reject ${r.full_name}`}
            >
              Reject
            </Button>
          </div>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Applications"
        description="Review membership applications. Approving creates the member and a login."
      />
      <Card className="p-4 sm:p-6">
        {applications.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="Membership applications"
          data={applications.data ?? []}
          columns={columns}
          getRowId={(r) => r.id}
          loading={applications.isLoading}
          emptyMessage="No applications."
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

      <ApproveDialog
        application={approving}
        onOpenChange={(open) => !open && setApproving(null)}
        onApprove={approve}
      />
      <RejectDialog
        application={rejecting}
        onOpenChange={(open) => !open && setRejecting(null)}
        onReject={reject}
      />
      <CredentialsDialog credentials={credentials} onClose={() => setCredentials(null)} />
    </div>
  )
}
