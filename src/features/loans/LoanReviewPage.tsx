import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ShieldAlert } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { ConfirmDialog, FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { DAY_COUNT_LABELS } from '@/features/settings/settings'
import { useSettings } from '@/features/settings/useSettings'
import { todayInManila, type ISODate } from '@/lib/dates'
import { DEFAULT_DAY_COUNT_CONVENTION } from '@/lib/loans'
import { formatPHP, toPesosString } from '@/lib/money'
import { Field, TEXTAREA_CLASS } from './ApplyLoanPage'
import {
  adminLoanQueryKey,
  adminLoansQueryKey,
  fetchLoan,
  formatSubmittedAt,
  formatTerm,
  INTEREST_METHOD_LABEL,
  loadClient,
  parsePesos,
  selfLoanQueryKey,
  type GetClient,
  type Loan,
} from './loans'
import { LoanBalancesSection } from './LoanBalancesSection'
import { RecordRepaymentSection } from './RecordRepaymentSection'
import { isReleasedStatus } from './release'
import { ReleaseLoanSection, ReminderSchedule, SelfReleasedBadge } from './ReleaseLoanSection'
import {
  approveLoan,
  approveSchema,
  fetchIsSelfLoan,
  interestPreview,
  isDayCountConvention,
  PREVIEW_NOTE,
  REMARKS_MAX,
  rejectLoan,
  rejectSchema,
  SECOND_ADMIN_REQUIRED,
  SELF_APPROVED_LABEL,
  selfFlagLabel,
  SELF_LOAN_WARNING,
  toApproveArgs,
  toRejectArgs,
  type ApproveValues,
  type RejectValues,
} from './review'

/* Data hooks (admin RLS; every rule is re-checked by the database functions). */
function useAdminLoan(id: string, getClient: GetClient) {
  return useQuery({
    queryKey: adminLoanQueryKey(id),
    queryFn: async () => fetchLoan(await getClient(), id),
    enabled: id !== '',
  })
}

/** D18: is the signed-in admin the borrower (linked member record or own member id)? */
function useIsSelfLoan(id: string, getClient: GetClient) {
  return useQuery({
    queryKey: selfLoanQueryKey(id),
    queryFn: async () => fetchIsSelfLoan(await getClient(), id),
    enabled: id !== '',
  })
}

function useReviewMutation<V>(
  getClient: GetClient,
  run: (client: Awaited<ReturnType<GetClient>>, values: V) => Promise<string>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (values: V) => run(await getClient(), values),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: adminLoansQueryKey })
    },
  })
}

export const LOAN_LOAD_FAILED = 'Could not load the loan.'
export const LOAN_NOT_FOUND = 'Loan not found.'

const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

/** D18 badge, shown wherever a self-approved loan is listed. */
export function SelfApprovedBadge({ status }: { status: string }) {
  return (
    <span
      data-tone="warning"
      className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-soft px-2 py-0.5 text-xs font-medium whitespace-nowrap text-warning"
    >
      <ShieldAlert className="size-3" aria-hidden="true" />
      {selfFlagLabel(status)}
    </span>
  )
}

function SelfLoanWarning({ blocked }: { blocked: boolean }) {
  return (
    <div
      role="alert"
      className="flex gap-2 rounded-md border border-warning/40 bg-warning-soft p-3 text-sm text-warning"
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <strong>{SELF_APPROVED_LABEL}</strong>
        <span>{blocked ? SECOND_ADMIN_REQUIRED : SELF_LOAN_WARNING}</span>
      </div>
    </div>
  )
}

function Summary({ loan }: { loan: Loan }) {
  const rows: [string, string][] = [
    ['Loan ID', loan.code],
    ['Application ID', loan.applicationCode],
    ['Borrower', `${loan.memberCode} · ${loan.borrowerName}`],
    ['Amount requested', formatPHP(loan.requestedAmount)],
    ['Term requested', formatTerm(loan.requestedTermMonths)],
    ['Purpose', loan.purpose],
    ['Applied on', formatSubmittedAt(loan.submittedAt)],
    ['Entered by', loan.submittedByAdmin ? 'Admin' : 'Member'],
    ['Interest method', INTEREST_METHOD_LABEL],
  ]
  if (loan.principal !== null) rows.push(['Approved principal', formatPHP(loan.principal)])
  if (loan.loanDate !== null) rows.push(['Loan date', loan.loanDate])
  if (loan.dueDate !== null) rows.push(['Last reminder date', loan.dueDate])
  if (loan.nextReminderDate !== null) rows.push(['Next reminder', loan.nextReminderDate])
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="font-medium text-muted-foreground">{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function ReviewForm({
  loan,
  isSelf,
  blocked,
  defaultRate,
  convention,
  today,
  getClient,
}: {
  loan: Loan
  isSelf: boolean
  blocked: boolean
  defaultRate: string
  convention: string
  today: ISODate
  getClient: GetClient
}) {
  const navigate = useNavigate()
  const approve = useReviewMutation<ApproveValues>(getClient, (client, values) =>
    approveLoan(client, toApproveArgs(loan.id, values)),
  )
  const reject = useReviewMutation<RejectValues>(getClient, (client, values) =>
    rejectLoan(client, toRejectArgs(loan.id, values)),
  )
  const [confirming, setConfirming] = useState<ApproveValues | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<ApproveValues>({
    resolver: zodResolver(approveSchema),
    defaultValues: {
      principal: toPesosString(loan.requestedAmount),
      rate: defaultRate,
      term_months: String(loan.requestedTermMonths),
      remarks: '',
    },
  })
  const rejectForm = useForm<RejectValues>({
    resolver: zodResolver(rejectSchema),
    defaultValues: { remarks: '' },
  })

  const conv = isDayCountConvention(convention) ? convention : DEFAULT_DAY_COUNT_CONVENTION
  const principalText = useWatch({ control, name: 'principal' })
  const rateText = useWatch({ control, name: 'rate' })
  const preview = interestPreview(parsePesos(principalText), rateText, conv, today)

  return (
    <>
      <form
        noValidate
        aria-label="Loan review"
        className="flex flex-col gap-4"
        onSubmit={handleSubmit((values) => setConfirming(values))}
      >
        <fieldset disabled={blocked} className="grid gap-4 sm:grid-cols-3">
          <Field
            id="rv-principal"
            label="Approved principal (PHP)"
            error={errors.principal?.message}
          >
            <Input
              id="rv-principal"
              inputMode="decimal"
              autoComplete="off"
              {...invalidProps('rv-principal', errors.principal)}
              {...register('principal')}
            />
          </Field>
          <Field id="rv-rate" label="Monthly interest rate (%)" error={errors.rate?.message}>
            <Input
              id="rv-rate"
              inputMode="decimal"
              autoComplete="off"
              {...invalidProps('rv-rate', errors.rate)}
              {...register('rate')}
            />
          </Field>
          <Field id="rv-term" label="Reminder term (months)" error={errors.term_months?.message}>
            <Input
              id="rv-term"
              inputMode="numeric"
              autoComplete="off"
              {...invalidProps('rv-term', errors.term_months)}
              {...register('term_months')}
            />
          </Field>
          <div className="sm:col-span-3">
            <Field id="rv-remarks" label="Remarks (optional)" error={errors.remarks?.message}>
              <textarea
                id="rv-remarks"
                className={TEXTAREA_CLASS}
                {...invalidProps('rv-remarks', errors.remarks)}
                {...register('remarks')}
              />
            </Field>
          </div>
        </fieldset>

        <section aria-label="Interest preview" className="rounded-md border p-4 text-sm">
          <h2 className="mb-1 font-semibold">Interest preview (estimate)</h2>
          <p className="mb-3 text-xs text-muted-foreground">
            {PREVIEW_NOTE} Day-count convention: {DAY_COUNT_LABELS[conv]}.
          </p>
          {preview ? (
            <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
              <dt className="text-muted-foreground">Assumed release date</dt>
              <dd data-testid="preview-start">{preview.startDate}</dd>
              <dt className="text-muted-foreground">Interest for the first 30 days</dt>
              <dd data-testid="preview-30">{formatPHP(preview.interest30Days)}</dd>
              <dt className="text-muted-foreground">{`Payoff quote on ${preview.oneMonthDate}`}</dt>
              <dd data-testid="preview-payoff">
                {`${formatPHP(preview.oneMonthPayoff)} (interest ${formatPHP(preview.oneMonthInterest)})`}
              </dd>
            </dl>
          ) : (
            <p className="text-muted-foreground">
              Enter a valid principal and rate to see a preview.
            </p>
          )}
        </section>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" asChild>
            <Link to="/admin/loans">Back to loans</Link>
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={blocked}
            onClick={() => setRejecting(true)}
          >
            Reject
          </Button>
          <Button type="submit" disabled={blocked}>
            Approve
          </Button>
        </div>
      </form>

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null)
        }}
        title={`Approve loan ${loan.code}?`}
        description="The loan becomes Approved with these terms. Nothing is released or posted to any balance until it is released."
        confirmLabel="Approve loan"
        onConfirm={async () => {
          if (!confirming) return
          await approve.mutateAsync(confirming)
          await navigate('/admin/loans')
        }}
      >
        {isSelf ? <SelfLoanWarning blocked={false} /> : null}
        {confirming ? (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Principal</dt>
            <dd>{formatPHP(parsePesos(confirming.principal) ?? loan.requestedAmount)}</dd>
            <dt className="text-muted-foreground">Monthly rate</dt>
            <dd>{`${confirming.rate.trim()}%`}</dd>
            <dt className="text-muted-foreground">Reminder term</dt>
            <dd>{formatTerm(Number.parseInt(confirming.term_months, 10))}</dd>
          </dl>
        ) : null}
      </ConfirmDialog>

      <FormModal
        open={rejecting}
        onOpenChange={setRejecting}
        title={`Reject loan ${loan.code}?`}
        description="The application is closed as Rejected. The reason is shown to the member."
        submitLabel="Reject loan"
        onSubmit={rejectForm.handleSubmit(async (values) => {
          await reject.mutateAsync(values)
          setRejecting(false)
          await navigate('/admin/loans')
        })}
      >
        {isSelf ? <SelfLoanWarning blocked={false} /> : null}
        <Field
          id="rj-remarks"
          label="Reason for rejecting"
          error={rejectForm.formState.errors.remarks?.message}
        >
          <textarea
            id="rj-remarks"
            className={TEXTAREA_CLASS}
            {...invalidProps('rj-remarks', rejectForm.formState.errors.remarks)}
            {...rejectForm.register('remarks')}
          />
          <p className="text-xs text-muted-foreground">Up to {REMARKS_MAX} characters.</p>
        </Field>
      </FormModal>
    </>
  )
}

/** `/admin/loans/:id/review` — approve (with terms) or reject a pending loan (S21, D18). */
export function LoanReviewPage({
  getClient = loadClient,
  today,
}: {
  getClient?: GetClient
  /** Preview start / default release date; defaults to today in Asia/Manila (tests inject). */
  today?: ISODate
}) {
  const { id = '' } = useParams<{ id: string }>()
  const loan = useAdminLoan(id, getClient)
  const self = useIsSelfLoan(id, getClient)
  const settings = useSettings(getClient)
  const start = today ?? todayInManila()

  let body: React.ReactNode
  if (loan.isError || settings.isError || self.isError) {
    body = (
      <p role="alert" className="text-sm text-danger">
        {LOAN_LOAD_FAILED}
      </p>
    )
  } else if (loan.isPending || settings.isPending || self.isPending) {
    body = <p className="text-sm text-muted-foreground">Loading…</p>
  } else if (!loan.data) {
    body = <p className="text-sm text-muted-foreground">{LOAN_NOT_FOUND}</p>
  } else {
    const l = loan.data
    const isSelf = self.data
    const blocked = isSelf && settings.data.require_second_admin_for_admin_loans
    body = (
      <div className="flex flex-col gap-6">
        <Card className="flex flex-col gap-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={l.status} />
            {l.selfApproved ? <SelfApprovedBadge status={l.status} /> : null}
            {l.selfReleased ? <SelfReleasedBadge /> : null}
          </div>
          <Summary loan={l} />
        </Card>
        {l.status === 'approved' ? (
          <ReleaseLoanSection
            loan={l}
            isSelf={isSelf}
            blocked={blocked}
            today={start}
            getClient={getClient}
          />
        ) : null}
        {isReleasedStatus(l.status) ? (
          <LoanBalancesSection loanId={l.id} getClient={getClient} />
        ) : null}
        {isReleasedStatus(l.status) ? (
          <RecordRepaymentSection loan={l} today={start} getClient={getClient} />
        ) : null}
        {isReleasedStatus(l.status) ? (
          <ReminderSchedule loanId={l.id} getClient={getClient} />
        ) : null}
        {l.status !== 'pending' ? (
          <p className="text-sm text-muted-foreground">
            {`This loan is ${l.status.replace('_', ' ')} and can no longer be reviewed.`}
          </p>
        ) : (
          <Card className="flex flex-col gap-4 p-4 sm:p-6">
            {isSelf ? <SelfLoanWarning blocked={blocked} /> : null}
            <ReviewForm
              loan={l}
              isSelf={isSelf}
              blocked={blocked}
              defaultRate={settings.data.member_interest_rate_monthly}
              convention={settings.data.day_count_convention}
              today={start}
              getClient={getClient}
            />
          </Card>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Review loan"
        description="Set the final principal, monthly rate and reminder term, then approve or reject. Approval has no effect on any balance until the loan is released."
      />
      {body}
    </div>
  )
}
