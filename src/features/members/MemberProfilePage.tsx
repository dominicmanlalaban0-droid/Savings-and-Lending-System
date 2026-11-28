import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link, useParams } from 'react-router'
import { ArrowLeft, Pencil } from 'lucide-react'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card, StatCard } from '@/components/ui/cards'
import { ConfirmDialog, FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { useMemberTotalsById } from '@/features/contributions/hooks'
import { formatExactPHP, ZERO_TOTALS, type TotalsFigures } from '@/features/contributions/summaries'
import { formatPHP } from '@/lib/money'
import { useMember, useUpdateMember } from './hooks'
import {
  editValuesFromMember,
  formatDateJoined,
  loadClient,
  memberEditSchema,
  NOTES_MAX,
  PLACEHOLDER_FINANCIAL_SUMMARY,
  toMemberUpdate,
  type GetClient,
  type Member,
  type MemberEditValues,
  type MemberStatus,
} from './members'

export const MEMBER_LOAD_FAILED = 'Could not load this member.'
export const MEMBER_NOT_FOUND = 'Member not found.'
export const FINANCIAL_SUMMARY_DESCRIPTION =
  'Contribution figures count verified records only. Loan figures are available after the loans module.'
export const CONTRIBUTIONS_SUMMARY_NOTE = 'Verified only'
export const LOANS_SUMMARY_NOTE = 'Available after the loans module'
export const TOTALS_LOAD_FAILED = 'Could not load contribution totals.'

const TEXTAREA_CLASS =
  'flex min-h-24 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

/** Status actions offered from the profile. There is intentionally no delete action. */
const STATUS_ACTIONS: readonly {
  status: MemberStatus
  label: string
  verb: string
  destructive: boolean
}[] = [
  { status: 'active', label: 'Activate', verb: 'activate', destructive: false },
  { status: 'inactive', label: 'Deactivate', verb: 'deactivate', destructive: true },
  { status: 'suspended', label: 'Suspend', verb: 'suspend', destructive: true },
]

/* ---------------------------------------------------------------------------------------------- */

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string
  label: string
  error?: string | undefined
  children: React.ReactNode
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

function EditMemberModal({
  member,
  open,
  onOpenChange,
  onSave,
}: {
  member: Member
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (values: MemberEditValues) => Promise<void>
}) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<MemberEditValues>({
    resolver: zodResolver(memberEditSchema),
    defaultValues: editValuesFromMember(member),
  })

  const change = (next: boolean) => {
    reset(editValuesFromMember(member))
    onOpenChange(next)
  }

  return (
    <FormModal
      open={open}
      onOpenChange={change}
      title="Edit member"
      description={`${member.member_code} · Member ID and date joined cannot be changed.`}
      onSubmit={handleSubmit(async (values) => {
        await onSave(values)
        onOpenChange(false)
      })}
    >
      <Field id="edit-full-name" label="Full name" error={errors.full_name?.message}>
        <Input
          id="edit-full-name"
          autoComplete="off"
          {...invalidProps('edit-full-name', errors.full_name)}
          {...register('full_name')}
        />
      </Field>
      <Field id="edit-contact" label="Contact number" error={errors.contact_number?.message}>
        <Input
          id="edit-contact"
          type="tel"
          autoComplete="off"
          {...invalidProps('edit-contact', errors.contact_number)}
          {...register('contact_number')}
        />
      </Field>
      <Field id="edit-email" label="Email" error={errors.email?.message}>
        <Input
          id="edit-email"
          type="email"
          autoComplete="off"
          {...invalidProps('edit-email', errors.email)}
          {...register('email')}
        />
      </Field>
      <Field id="edit-notes" label="Notes" error={errors.notes?.message}>
        <textarea
          id="edit-notes"
          className={TEXTAREA_CLASS}
          {...invalidProps('edit-notes', errors.notes)}
          {...register('notes')}
        />
        <p className="text-xs text-muted-foreground">Up to {NOTES_MAX} characters.</p>
      </Field>
    </FormModal>
  )
}

function FinancialSummary({ memberId, getClient }: { memberId: string; getClient: GetClient }) {
  // Loan figures stay placeholders until S26; contribution figures are real (S17).
  const s = PLACEHOLDER_FINANCIAL_SUMMARY
  const hint = LOANS_SUMMARY_NOTE
  const totals = useMemberTotalsById(memberId, getClient)
  const money = (pick: (t: TotalsFigures) => bigint) =>
    totals.isError ? '—' : formatExactPHP(pick(totals.data ?? ZERO_TOTALS))
  return (
    <section aria-labelledby="financial-summary" className="flex flex-col gap-3">
      <div>
        <h2 id="financial-summary" className="text-lg font-semibold">
          Financial summary
        </h2>
        <p className="text-sm text-muted-foreground">{FINANCIAL_SUMMARY_DESCRIPTION}</p>
        {totals.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {TOTALS_LOAD_FAILED}
          </p>
        ) : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Total Contributions"
          value={money((t) => t.totalContributions)}
          hint={CONTRIBUTIONS_SUMMARY_NOTE}
          loading={totals.isPending}
        />
        <StatCard
          label="Total Savings"
          value={money((t) => t.totalSavings)}
          hint={CONTRIBUTIONS_SUMMARY_NOTE}
          loading={totals.isPending}
        />
        <StatCard label="Active Loans" value={String(s.activeLoans)} hint={hint} />
        <StatCard
          label="Outstanding Principal"
          value={formatPHP(s.outstandingPrincipal)}
          hint={hint}
        />
        <StatCard
          label="Outstanding Interest"
          value={formatPHP(s.outstandingInterest)}
          hint={hint}
        />
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------------------------------------- */

export function MemberProfilePage({ getClient = loadClient }: { getClient?: GetClient }) {
  const { id } = useParams<{ id: string }>()
  const member = useMember(id, getClient)
  const update = useUpdateMember(getClient)
  const [editing, setEditing] = useState(false)
  const [pendingStatus, setPendingStatus] = useState<(typeof STATUS_ACTIONS)[number] | null>(null)

  const back = (
    <Button asChild variant="outline" size="sm">
      <Link to="/admin/members">
        <ArrowLeft aria-hidden="true" />
        Back to members
      </Link>
    </Button>
  )

  if (member.isLoading) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Member" actions={back} />
        <p role="status" className="text-sm text-muted-foreground">
          Loading…
        </p>
      </div>
    )
  }

  if (member.isError || !member.data) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Member" actions={back} />
        <p role="alert" className="text-sm text-destructive">
          {member.isError ? MEMBER_LOAD_FAILED : MEMBER_NOT_FOUND}
        </p>
      </div>
    )
  }

  const m = member.data
  const save = async (values: MemberEditValues) => {
    await update.mutateAsync({ id: m.id, patch: toMemberUpdate(values) })
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={m.full_name}
        description={`Member ID ${m.member_code}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {back}
            <Button type="button" size="sm" onClick={() => setEditing(true)}>
              <Pencil aria-hidden="true" />
              Edit
            </Button>
          </div>
        }
      />

      <Card className="flex flex-col gap-4 p-4 sm:p-6" aria-labelledby="member-details">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="member-details" className="text-lg font-semibold">
            Member details
          </h2>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Status actions">
            {STATUS_ACTIONS.filter((a) => a.status !== m.status).map((a) => (
              <Button
                key={a.status}
                type="button"
                size="sm"
                variant={a.destructive ? 'outline' : 'default'}
                onClick={() => setPendingStatus(a)}
              >
                {a.label}
              </Button>
            ))}
          </div>
        </div>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">Member ID</dt>
          <dd className="font-medium" data-testid="member-code">
            {m.member_code}
          </dd>
          <dt className="text-muted-foreground">Full name</dt>
          <dd>{m.full_name}</dd>
          <dt className="text-muted-foreground">Contact number</dt>
          <dd>{m.contact_number ?? '—'}</dd>
          <dt className="text-muted-foreground">Email</dt>
          <dd className="break-all">{m.email ?? '—'}</dd>
          <dt className="text-muted-foreground">Date joined</dt>
          <dd>{formatDateJoined(m.date_joined)}</dd>
          <dt className="text-muted-foreground">Membership status</dt>
          <dd>
            <StatusBadge status={m.status} />
          </dd>
          <dt className="text-muted-foreground">Notes</dt>
          <dd className="whitespace-pre-wrap">{m.notes ?? '—'}</dd>
        </dl>
      </Card>

      <FinancialSummary memberId={m.id} getClient={getClient} />

      <EditMemberModal
        key={`${m.id}:${editing ? 'open' : 'closed'}`}
        member={m}
        open={editing}
        onOpenChange={setEditing}
        onSave={save}
      />

      <ConfirmDialog
        open={pendingStatus !== null}
        onOpenChange={(open) => !open && setPendingStatus(null)}
        title={pendingStatus ? `${pendingStatus.label} member?` : ''}
        description={
          pendingStatus
            ? `This will ${pendingStatus.verb} ${m.full_name} (${m.member_code}).`
            : undefined
        }
        confirmLabel={pendingStatus?.label ?? 'Confirm'}
        destructive={pendingStatus?.destructive ?? false}
        onConfirm={async () => {
          if (!pendingStatus) return
          await update.mutateAsync({ id: m.id, patch: { status: pendingStatus.status } })
        }}
      />
    </div>
  )
}
