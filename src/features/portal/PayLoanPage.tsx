import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link, useParams } from 'react-router'
import { PageHeader } from '@/app/pages'
import { useAuth } from '@/app/auth/auth-context'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { Field, TEXTAREA_CLASS } from '@/features/loans/ApplyLoanPage'
import { LoanBalancesSection } from '@/features/loans/LoanBalancesSection'
import { fetchLoan, loadClient, type GetClient } from '@/features/loans/loans'
import { isReleasedStatus } from '@/features/loans/release'
import {
  fetchRepaymentSubmissions,
  isPayableStatus,
  myRepaymentSubmissionsQueryKey,
  NOTE_MAX,
  PENDING_NOT_APPLIED,
  REFERENCE_MAX,
  submitLoanRepayment,
  submitRepaymentSchema,
  toSubmitRepaymentArgs,
  type SubmitRepaymentValues,
} from '@/features/loans/repayments'
import { useFundLocations } from '@/features/payments/hooks'
import {
  formatPaidOn,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  RECEIPT_ACCEPT,
  receiptFileError,
  uploadReceipt,
} from '@/features/payments/payments'
import { todayInManila, type ISODate } from '@/lib/dates'
import { formatPHP } from '@/lib/money'

export const PAY_LOAN_LOAD_FAILED = 'Your loan could not be loaded.'
export const PAY_LOAN_NOT_FOUND = 'Loan not found.'
export const PAY_SUBMIT_FAILED = 'Your repayment confirmation could not be submitted.'
export const PAY_SUBMITTED =
  'Thank you. Your repayment confirmation was sent to the treasurer and stays Pending — not yet ' +
  'applied to your loan — until it is verified.'
export const NOT_PAYABLE = 'This loan is not open for repayments.'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

function emptyValues(today: ISODate): SubmitRepaymentValues {
  return {
    amount: '',
    paid_on: today,
    payment_method: 'bank_transfer',
    reference_no: '',
    account_hint: '',
    member_note: '',
  }
}

function SubmitForm({
  loanId,
  loanDate,
  today,
  getClient,
  userId,
}: {
  loanId: string
  loanDate: string | null
  today: ISODate
  getClient: GetClient
  userId: string
}) {
  const queryClient = useQueryClient()
  const schema = useMemo(() => submitRepaymentSchema(today, loanDate), [today, loanDate])
  const locations = useFundLocations(getClient)
  const [receipt, setReceipt] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const submit = useMutation({
    mutationFn: async (values: SubmitRepaymentValues) => {
      if (userId === '') throw new Error('You are not signed in.')
      const client = await getClient()
      const path = receipt ? await uploadReceipt(client, userId, receipt) : null
      return submitLoanRepayment(client, toSubmitRepaymentArgs(loanId, values, path))
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({
        queryKey: myRepaymentSubmissionsQueryKey(userId, loanId),
      })
    },
  })
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<SubmitRepaymentValues>({
    resolver: zodResolver(schema),
    defaultValues: emptyValues(today),
  })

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
    setDone(false)
    try {
      await submit.mutateAsync(values)
      reset(emptyValues(today))
      setReceipt(null)
      setDone(true)
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : PAY_SUBMIT_FAILED)
    }
  })

  return (
    <form noValidate onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="lp-amount" label="Amount paid (PHP)" error={errors.amount?.message}>
          <Input
            id="lp-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            {...invalidProps('lp-amount', errors.amount)}
            {...register('amount')}
          />
        </Field>
        <Field id="lp-date" label="Date paid" error={errors.paid_on?.message}>
          <Input
            id="lp-date"
            type="date"
            max={today}
            {...(loanDate ? { min: loanDate } : {})}
            {...invalidProps('lp-date', errors.paid_on)}
            {...register('paid_on')}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="lp-method" label="Payment method" error={errors.payment_method?.message}>
          <select id="lp-method" className={SELECT_CLASS} {...register('payment_method')}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="lp-location" label="Paid to (optional)">
          <select id="lp-location" className={SELECT_CLASS} {...register('account_hint')}>
            <option value="">Not sure / other</option>
            {(locations.data ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field id="lp-ref" label="Reference no. (optional)" error={errors.reference_no?.message}>
        <Input
          id="lp-ref"
          autoComplete="off"
          maxLength={REFERENCE_MAX}
          {...invalidProps('lp-ref', errors.reference_no)}
          {...register('reference_no')}
        />
      </Field>
      <Field id="lp-note" label="Note (optional)" error={errors.member_note?.message}>
        <textarea
          id="lp-note"
          className={TEXTAREA_CLASS}
          maxLength={NOTE_MAX}
          {...invalidProps('lp-note', errors.member_note)}
          {...register('member_note')}
        />
      </Field>
      <Field id="lp-receipt" label="Receipt (optional)" error={receiptError ?? undefined}>
        <Input id="lp-receipt" type="file" accept={RECEIPT_ACCEPT} onChange={onFile} />
      </Field>
      {submitError ? (
        <p role="alert" className="text-sm text-danger">
          {submitError}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="text-sm text-success">
          {PAY_SUBMITTED}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Submitting…' : 'Submit repayment confirmation'}
        </Button>
      </div>
    </form>
  )
}

/** `/portal/loans/:id/pay` — the member tells the treasurer they paid (pending, zero effect). */
export function PayLoanPage({
  getClient = loadClient,
  today,
}: {
  getClient?: GetClient
  /** Asia/Manila calendar date; injectable for deterministic tests. */
  today?: ISODate
}) {
  const day = today ?? todayInManila()
  const { id = '' } = useParams<{ id: string }>()
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  const loan = useQuery({
    queryKey: ['portal', 'loans', userId, id],
    queryFn: async () => fetchLoan(await getClient(), id),
    enabled: id !== '' && userId !== '',
  })
  const submissions = useQuery({
    queryKey: myRepaymentSubmissionsQueryKey(userId, id),
    queryFn: async () => fetchRepaymentSubmissions(await getClient(), id),
    enabled: id !== '' && userId !== '',
  })

  let body: React.ReactNode
  if (loan.isError) {
    body = (
      <p role="alert" className="text-sm text-danger">
        {PAY_LOAN_LOAD_FAILED}
      </p>
    )
  } else if (loan.isPending) {
    body = <p className="text-sm text-muted-foreground">Loading…</p>
  } else if (!loan.data) {
    body = <p className="text-sm text-muted-foreground">{PAY_LOAN_NOT_FOUND}</p>
  } else {
    const l = loan.data
    body = (
      <div className="flex flex-col gap-6">
        <Card className="flex max-w-2xl flex-col gap-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">{l.code}</h2>
            <StatusBadge status={l.status} />
            {l.loanDate ? (
              <span className="text-sm text-muted-foreground">{`Loan date ${l.loanDate}`}</span>
            ) : null}
          </div>
          {isPayableStatus(l.status) ? (
            <SubmitForm
              loanId={l.id}
              loanDate={l.loanDate}
              today={day}
              getClient={getClient}
              userId={userId}
            />
          ) : (
            <p className="text-sm text-muted-foreground">{NOT_PAYABLE}</p>
          )}
        </Card>
        {isReleasedStatus(l.status) ? (
          <LoanBalancesSection loanId={l.id} getClient={getClient} />
        ) : null}
        <Card className="flex flex-col gap-3 p-4 sm:p-6">
          <h2 className="font-semibold">My repayment confirmations</h2>
          {submissions.isError ? (
            <p role="alert" className="text-sm text-danger">
              Your repayment confirmations could not be loaded.
            </p>
          ) : submissions.isPending ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : submissions.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">No repayment confirmations yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label="My repayment confirmations">
                <thead>
                  <tr className="text-left text-muted-foreground">
                    <th className="pr-4 font-medium">Submission ID</th>
                    <th className="pr-4 font-medium">Date paid</th>
                    <th className="pr-4 text-right font-medium">Amount</th>
                    <th className="pr-4 font-medium">Method</th>
                    <th className="pr-4 font-medium">Status</th>
                    <th className="font-medium">Treasurer remarks</th>
                  </tr>
                </thead>
                <tbody>
                  {submissions.data.map((s) => (
                    <tr key={s.id}>
                      <td className="pr-4">{s.code}</td>
                      <td className="pr-4">{formatPaidOn(s.paidOn)}</td>
                      <td className="pr-4 text-right">{formatPHP(s.amount)}</td>
                      <td className="pr-4">{PAYMENT_METHOD_LABELS[s.paymentMethod]}</td>
                      <td className="pr-4">
                        <div className="flex flex-col items-start gap-1">
                          <StatusBadge status={s.status} />
                          {s.status === 'pending' ? (
                            <span className="text-xs text-muted-foreground">
                              {PENDING_NOT_APPLIED}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td>{s.reviewRemarks ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Pay my loan"
        description="Tell the treasurer about a loan repayment you made. It stays Pending — not yet applied to your loan — until the treasurer verifies it. Verified payments go to interest first, then principal."
        actions={
          <Button asChild variant="outline">
            <Link to="/portal/loans">Back to my loans</Link>
          </Button>
        }
      />
      {body}
    </div>
  )
}
