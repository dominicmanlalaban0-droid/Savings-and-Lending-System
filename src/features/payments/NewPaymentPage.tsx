import { useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link, useNavigate } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { Input } from '@/components/ui/input'
import { AllocationPreview } from '@/features/contributions/SchedulePanels'
import type { PreviewAllocation } from '@/features/contributions/schedules'
import { todayInManila } from '@/lib/dates'
import { useFundLocations, useSubmitPayment } from './hooks'
import {
  loadClient,
  makeSubmitPaymentSchema,
  NOTE_MAX,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  RECEIPT_ACCEPT,
  receiptFileError,
  type GetClient,
  type SubmitPaymentValues,
} from './payments'

export const SUBMIT_FAILED = 'Your payment confirmation could not be submitted.'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'
const TEXTAREA_CLASS =
  'flex min-h-20 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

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

/** Member form: "I paid my contribution". Always submitted as Pending. */
export function NewPaymentPage({
  getClient = loadClient,
  today = todayInManila(),
  previewAllocation,
}: {
  getClient?: GetClient
  /** The member's calendar date (Asia/Manila); injectable for deterministic tests. */
  today?: string
  /** S33b (D27): live "This payment will be applied to: …" preview (the router passes it). */
  previewAllocation?: PreviewAllocation
}) {
  const navigate = useNavigate()
  const schema = useMemo(() => makeSubmitPaymentSchema(today), [today])
  const locations = useFundLocations(getClient)
  const submit = useSubmitPayment(getClient)
  const [receipt, setReceipt] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm<SubmitPaymentValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      amount: '',
      paid_on: today,
      payment_method: 'bank_transfer',
      reference_no: '',
      account_hint: '',
      member_note: '',
    },
  })

  const watchedAmount = useWatch({ control, name: 'amount' })
  const watchedPaidOn = useWatch({ control, name: 'paid_on' })

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null
    if (!file) {
      setReceipt(null)
      setReceiptError(null)
      return
    }
    const problem = receiptFileError(file)
    setReceiptError(problem)
    setReceipt(problem ? null : file)
  }

  const onSubmit = handleSubmit(async (values) => {
    if (receiptError) return
    setSubmitError(null)
    try {
      await submit.mutateAsync({ values, receipt })
      await navigate('/portal/payments')
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : SUBMIT_FAILED)
    }
  })

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Submit payment confirmation"
        description="Tell the treasurer about a contribution you paid. It stays Pending — and is not counted in your totals — until the treasurer verifies it."
      />
      <Card className="max-w-2xl p-4 sm:p-6">
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="pay-amount" label="Amount paid (PHP)" error={errors.amount?.message}>
              <Input
                id="pay-amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                {...invalidProps('pay-amount', errors.amount)}
                {...register('amount')}
              />
            </Field>
            <Field id="pay-date" label="Date paid" error={errors.paid_on?.message}>
              <Input
                id="pay-date"
                type="date"
                max={today}
                {...invalidProps('pay-date', errors.paid_on)}
                {...register('paid_on')}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="pay-method" label="Payment method" error={errors.payment_method?.message}>
              <select id="pay-method" className={SELECT_CLASS} {...register('payment_method')}>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              id="pay-location"
              label="Paid to (optional)"
              error={errors.account_hint?.message}
            >
              <select id="pay-location" className={SELECT_CLASS} {...register('account_hint')}>
                <option value="">Not sure / not listed</option>
                {(locations.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field id="pay-reference" label="Reference number" error={errors.reference_no?.message}>
            <Input
              id="pay-reference"
              autoComplete="off"
              {...invalidProps('pay-reference', errors.reference_no)}
              {...register('reference_no')}
            />
          </Field>
          <Field id="pay-note" label="Note (optional)" error={errors.member_note?.message}>
            <textarea
              id="pay-note"
              className={TEXTAREA_CLASS}
              {...invalidProps('pay-note', errors.member_note)}
              {...register('member_note')}
            />
            <p className="text-xs text-muted-foreground">Up to {NOTE_MAX} characters.</p>
          </Field>
          <Field id="pay-receipt" label="Receipt (optional)" error={receiptError ?? undefined}>
            <Input
              id="pay-receipt"
              type="file"
              accept={RECEIPT_ACCEPT}
              onChange={onFile}
              {...invalidProps('pay-receipt', receiptError)}
            />
            <p className="text-xs text-muted-foreground">
              JPEG, PNG, WebP or PDF, up to 5 MB. Only you and the treasurer can see it.
            </p>
          </Field>
          <AllocationPreview
            preview={previewAllocation}
            memberId={null}
            amount={watchedAmount}
            receiptDate={watchedPaidOn && watchedPaidOn <= today ? watchedPaidOn : undefined}
          />
          {submitError ? (
            <p role="alert" className="text-sm text-danger">
              {submitError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" asChild>
              <Link to="/portal/payments">Cancel</Link>
            </Button>
            <Button type="submit" disabled={isSubmitting || receiptError !== null}>
              {isSubmitting ? 'Submitting…' : 'Submit confirmation'}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  )
}
