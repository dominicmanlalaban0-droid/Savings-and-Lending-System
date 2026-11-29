/**
 * S18 · Reverse / Adjust a verified contribution or savings withdrawal (spec §6: corrections via
 * reversal or adjustment, never edits or deletes). Both call admin-only RPCs that do every money
 * check (D9 savings, D12 fund balance, D13 active member) atomically in the database; these
 * dialogs only collect input and show the database's error if it refuses.
 */
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ConfirmDialog, FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { todayInManila } from '@/lib/dates'
import { formatPHP, toPesosString } from '@/lib/money'
import { useContributionFormOptions } from './hooks'
import {
  formatTxnDate,
  KIND_LABELS,
  REASON_MAX,
  reverseContributionSchema,
  adjustContributionSchema,
  toAdjustArgs,
  toReverseArgs,
  type AdjustContributionArgs,
  type AdjustContributionValues,
  type Contribution,
  type GetClient,
  type ReverseContributionArgs,
} from './contributions'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'
const TEXTAREA_CLASS =
  'flex min-h-20 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

const describe = (c: Contribution) =>
  `${c.code} · ${KIND_LABELS[c.kind]} of ${formatPHP(c.amount)} for ${c.memberCode} ${c.memberName} on ${formatTxnDate(c.txnDate)}`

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

/* ---------------------------------------------------------------------------------------------- */

export function ReverseContributionDialog({
  contribution,
  onOpenChange,
  onReverse,
}: {
  /** The row to reverse; the dialog is open while it is non-null. */
  contribution: Contribution | null
  onOpenChange: (open: boolean) => void
  onReverse: (args: ReverseContributionArgs) => Promise<void>
}) {
  const [reason, setReason] = useState('')

  return (
    <ConfirmDialog
      open={contribution !== null}
      onOpenChange={(open) => {
        if (!open) setReason('')
        onOpenChange(open)
      }}
      title="Reverse contribution"
      description={
        contribution
          ? `${describe(contribution)}. A linked reversing entry is recorded; the original stays unchanged.`
          : undefined
      }
      confirmLabel="Reverse"
      destructive
      onConfirm={async () => {
        if (!contribution) return
        const parsed = reverseContributionSchema.safeParse({ reason })
        if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Enter a reason.')
        await onReverse(toReverseArgs(contribution.id, parsed.data))
      }}
    >
      <Field id="rv-reason" label="Reason">
        <textarea
          id="rv-reason"
          className={TEXTAREA_CLASS}
          maxLength={REASON_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
    </ConfirmDialog>
  )
}

/* ---------------------------------------------------------------------------------------------- */

const adjustDefaults = (c: Contribution | null): AdjustContributionValues => ({
  amount: c ? toPesosString(c.amount) : '',
  account_id: c?.accountId ?? '',
  txn_date: c?.txnDate ?? '',
  reason: '',
})

export function AdjustContributionModal({
  contribution,
  onOpenChange,
  onAdjust,
  getClient,
}: {
  /** The row to adjust; the modal is open while it is non-null. */
  contribution: Contribution | null
  onOpenChange: (open: boolean) => void
  onAdjust: (args: AdjustContributionArgs) => Promise<void>
  getClient: GetClient
}) {
  const open = contribution !== null
  const options = useContributionFormOptions(open, getClient)
  const {
    register,
    handleSubmit,
    reset,
    getValues,
    setValue,
    formState: { errors },
  } = useForm<AdjustContributionValues>({
    resolver: zodResolver(adjustContributionSchema),
    defaultValues: adjustDefaults(contribution),
  })

  useEffect(() => {
    reset(adjustDefaults(contribution))
  }, [contribution, reset])

  // The fund location options arrive after the defaults were applied: re-apply the chosen
  // value so the original fund location is preselected once its option exists.
  const accounts = options.data?.accounts
  useEffect(() => {
    if (accounts) setValue('account_id', getValues('account_id'))
  }, [accounts, getValues, setValue])

  return (
    <FormModal
      open={open}
      onOpenChange={onOpenChange}
      title="Adjust contribution"
      description={
        contribution
          ? `${describe(contribution)}. The original is reversed and a corrected ${KIND_LABELS[contribution.kind].toLowerCase()} is recorded in one step.`
          : undefined
      }
      submitLabel="Adjust"
      submitDisabled={!options.data}
      onSubmit={handleSubmit(async (values) => {
        if (!contribution) return
        await onAdjust(toAdjustArgs(contribution.id, values))
        onOpenChange(false)
      })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="adj-amount" label="New amount (PHP)" error={errors.amount?.message}>
          <Input
            id="adj-amount"
            inputMode="decimal"
            autoComplete="off"
            {...invalidProps('adj-amount', errors.amount)}
            {...register('amount')}
          />
        </Field>
        <Field id="adj-date" label="Transaction date" error={errors.txn_date?.message}>
          <Input
            id="adj-date"
            type="date"
            max={todayInManila()}
            {...invalidProps('adj-date', errors.txn_date)}
            {...register('txn_date')}
          />
        </Field>
      </div>
      <Field id="adj-account" label="Fund location" error={errors.account_id?.message}>
        <select
          id="adj-account"
          className={SELECT_CLASS}
          {...invalidProps('adj-account', errors.account_id)}
          {...register('account_id')}
        >
          <option value="">Choose a fund location…</option>
          {(options.data?.accounts ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </Field>
      <Field id="adj-reason" label="Reason" error={errors.reason?.message}>
        <textarea
          id="adj-reason"
          className={TEXTAREA_CLASS}
          {...invalidProps('adj-reason', errors.reason)}
          {...register('reason')}
        />
      </Field>
    </FormModal>
  )
}
