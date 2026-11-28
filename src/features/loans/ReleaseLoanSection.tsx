import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { ConfirmDialog, FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import type { ISODate } from '@/lib/dates'
import { formatPHP } from '@/lib/money'
import { Field, TEXTAREA_CLASS } from './ApplyLoanPage'
import { adminLoansQueryKey, formatTerm, type GetClient, type Loan } from './loans'
import {
  fetchFundLocations,
  fetchReminderSchedule,
  formatBalance,
  fundLocationsQueryKey,
  REFERENCE_MAX,
  releaseLoan,
  releaseSchema,
  REMINDER_NOTE,
  reminderScheduleQueryKey,
  SECOND_ADMIN_RELEASE_REQUIRED,
  SELF_RELEASE_WARNING,
  SELF_RELEASED_LABEL,
  toReleaseArgs,
  type ReleaseValues,
} from './release'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

export const FUND_LOCATIONS_LOAD_FAILED = 'Could not load the fund locations.'
export const REMINDERS_LOAD_FAILED = 'Could not load the reminder schedule.'

/** D18 badge for a loan released by an admin linked to the borrower. */
export function SelfReleasedBadge() {
  return (
    <span
      data-tone="warning"
      className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning-soft px-2 py-0.5 text-xs font-medium whitespace-nowrap text-warning"
    >
      <ShieldAlert className="size-3" aria-hidden="true" />
      {SELF_RELEASED_LABEL}
    </span>
  )
}

function SelfReleaseWarning({ blocked }: { blocked: boolean }) {
  return (
    <div
      role="alert"
      className="flex gap-2 rounded-md border border-warning/40 bg-warning-soft p-3 text-sm text-warning"
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <strong>{SELF_RELEASED_LABEL}</strong>
        <span>{blocked ? SECOND_ADMIN_RELEASE_REQUIRED : SELF_RELEASE_WARNING}</span>
      </div>
    </div>
  )
}

/** "Release loan" for an APPROVED loan: FormModal → ConfirmDialog → release_loan(). */
export function ReleaseLoanSection({
  loan,
  isSelf,
  blocked,
  today,
  getClient,
}: {
  loan: Loan
  isSelf: boolean
  blocked: boolean
  today: ISODate
  getClient: GetClient
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState<ReleaseValues | null>(null)
  const funds = useQuery({
    queryKey: fundLocationsQueryKey,
    queryFn: async () => fetchFundLocations(await getClient()),
    enabled: open,
  })
  const release = useMutation({
    mutationFn: async (values: ReleaseValues) =>
      releaseLoan(await getClient(), toReleaseArgs(loan.id, values)),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: adminLoansQueryKey })
      await queryClient.invalidateQueries({ queryKey: fundLocationsQueryKey })
    },
  })
  const {
    register,
    handleSubmit,
    control,
    reset,
    formState: { errors },
  } = useForm<ReleaseValues>({
    resolver: zodResolver(releaseSchema(today)),
    defaultValues: { account_id: '', release_date: today, reference_no: '', remarks: '' },
  })
  const accountId = useWatch({ control, name: 'account_id' })
  const chosen = funds.data?.find((f) => f.accountId === accountId)
  const principal = loan.principal

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">Release</h2>
        <p className="text-sm text-muted-foreground">
          Releasing pays out the approved principal from a fund location, sets the loan date and
          starts daily interest on the outstanding principal. It can only be done once.
        </p>
      </div>
      {isSelf ? <SelfReleaseWarning blocked={blocked} /> : null}
      <div className="flex justify-end">
        <Button
          type="button"
          disabled={blocked}
          onClick={() => {
            reset({ account_id: '', release_date: today, reference_no: '', remarks: '' })
            setOpen(true)
          }}
        >
          Release loan
        </Button>
      </div>

      <FormModal
        open={open}
        onOpenChange={setOpen}
        title={`Release loan ${loan.code}`}
        description={`Pays out ${principal === null ? '—' : formatPHP(principal)} to ${loan.borrowerName}.`}
        submitLabel="Continue"
        onSubmit={handleSubmit((values) => {
          setOpen(false)
          setConfirming(values)
        })}
      >
        <Field id="rl-account" label="Fund location" error={errors.account_id?.message}>
          <select
            id="rl-account"
            className={SELECT_CLASS}
            {...invalidProps('rl-account', errors.account_id)}
            {...register('account_id')}
          >
            <option value="">{funds.isLoading ? 'Loading…' : 'Choose a fund location'}</option>
            {(funds.data ?? []).map((f) => (
              <option key={f.accountId} value={f.accountId}>
                {`${f.name} — balance ${formatBalance(f.balance)}`}
              </option>
            ))}
          </select>
          {funds.isError ? (
            <p role="alert" className="text-sm text-danger">
              {FUND_LOCATIONS_LOAD_FAILED}
            </p>
          ) : null}
          {chosen && principal !== null && chosen.balance < BigInt(principal) ? (
            <p data-testid="rl-insufficient" className="text-sm text-danger">
              {`This fund location holds ${formatBalance(chosen.balance)}, less than the principal. The release will be refused.`}
            </p>
          ) : null}
        </Field>
        <Field id="rl-date" label="Release date" error={errors.release_date?.message}>
          <Input
            id="rl-date"
            type="date"
            max={today}
            {...invalidProps('rl-date', errors.release_date)}
            {...register('release_date')}
          />
        </Field>
        <Field id="rl-ref" label="Reference no. (optional)" error={errors.reference_no?.message}>
          <Input
            id="rl-ref"
            autoComplete="off"
            maxLength={REFERENCE_MAX}
            {...invalidProps('rl-ref', errors.reference_no)}
            {...register('reference_no')}
          />
        </Field>
        <Field id="rl-remarks" label="Remarks (optional)" error={errors.remarks?.message}>
          <textarea
            id="rl-remarks"
            className={TEXTAREA_CLASS}
            {...invalidProps('rl-remarks', errors.remarks)}
            {...register('remarks')}
          />
        </Field>
      </FormModal>

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(next) => {
          if (!next) setConfirming(null)
        }}
        title={`Release loan ${loan.code}?`}
        description="The principal is paid out of the fund location and the loan becomes Active. A release cannot be undone."
        confirmLabel="Release loan"
        onConfirm={async () => {
          if (!confirming) return
          await release.mutateAsync(confirming)
        }}
      >
        {isSelf ? <SelfReleaseWarning blocked={false} /> : null}
        {confirming ? (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Principal</dt>
            <dd>{principal === null ? '—' : formatPHP(principal)}</dd>
            <dt className="text-muted-foreground">Fund location</dt>
            <dd>{chosen?.name ?? '—'}</dd>
            <dt className="text-muted-foreground">Release date</dt>
            <dd>{confirming.release_date}</dd>
            <dt className="text-muted-foreground">Reminders</dt>
            <dd>{loan.termMonths === null ? '—' : formatTerm(loan.termMonths)}</dd>
          </dl>
        ) : null}
      </ConfirmDialog>
    </Card>
  )
}

/** The loan's reminder dates after release (reminders / monitoring only — no amounts). */
export function ReminderSchedule({ loanId, getClient }: { loanId: string; getClient: GetClient }) {
  const reminders = useQuery({
    queryKey: reminderScheduleQueryKey(loanId),
    queryFn: async () => fetchReminderSchedule(await getClient(), loanId),
  })
  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-6">
      <h2 className="font-semibold">Reminder schedule</h2>
      <p className="text-xs text-muted-foreground">{REMINDER_NOTE}</p>
      {reminders.isError ? (
        <p role="alert" className="text-sm text-danger">
          {REMINDERS_LOAD_FAILED}
        </p>
      ) : reminders.isPending ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <table className="text-sm" aria-label="Reminder schedule">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="pr-6 font-medium">No.</th>
              <th className="font-medium">Reminder date</th>
            </tr>
          </thead>
          <tbody>
            {reminders.data.map((r) => (
              <tr key={r.installment_no}>
                <td className="pr-6">{r.installment_no}</td>
                <td>{r.due_date}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  )
}
