import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { ConfirmDialog, FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS } from '@/features/payments/payments'
import type { ISODate } from '@/lib/dates'
import type { LoanState } from '@/lib/loans'
import { formatPHP } from '@/lib/money'
import { Field, TEXTAREA_CLASS } from './ApplyLoanPage'
import { adminLoanQueryKey, adminLoansQueryKey, type GetClient, type Loan } from './loans'
import { fetchFundLocations, formatBalance, fundLocationsQueryKey } from './release'
import {
  allocationPreview,
  fetchLoanRepayments,
  fetchLoanState,
  isPayableStatus,
  loanRepaymentsQueryKey,
  loanStateQueryKey,
  parseAmount,
  QUOTE_NOTE,
  recordLoanRepayment,
  recordRepaymentSchema,
  REFERENCE_MAX,
  repaymentQuote,
  toRecordRepaymentArgs,
  type AllocationPreview,
  type RecordRepaymentValues,
} from './repayments'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

export const STATE_LOAD_FAILED = 'Could not load the loan balance.'
export const REPAYMENTS_LOAD_FAILED = 'Could not load the repayments.'

function emptyValues(today: ISODate): RecordRepaymentValues {
  return {
    amount: '',
    paid_on: today,
    payment_method: 'cash',
    account_id: '',
    reference_no: '',
    remarks: '',
  }
}

function AllocationLines({ preview }: { preview: AllocationPreview }) {
  if (preview.kind === 'overpayment') {
    return (
      <p data-testid="rp-overpayment" role="alert" className="text-sm text-danger">
        {`This is more than the total owed on that date (${formatPHP(preview.payoff)}). Overpayments are refused.`}
      </p>
    )
  }
  return (
    <dl
      data-testid="rp-allocation"
      className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm"
    >
      <dt className="text-muted-foreground">Interest paid</dt>
      <dd>{formatPHP(preview.interestPaid)}</dd>
      <dt className="text-muted-foreground">Principal paid</dt>
      <dd>{formatPHP(preview.principalPaid)}</dd>
      <dt className="text-muted-foreground">Unpaid interest after</dt>
      <dd>{formatPHP(preview.unpaidInterestAfter)}</dd>
      <dt className="text-muted-foreground">Principal after</dt>
      <dd>{formatPHP(preview.principalAfter)}</dd>
      {preview.fullyPaid ? (
        <>
          <dt className="text-muted-foreground">Result</dt>
          <dd>Fully paid</dd>
        </>
      ) : null}
    </dl>
  )
}

/** Live quote for the chosen date: interest due now, principal and payoff (engine preview). */
function QuoteLines({ state, date, loan }: { state: LoanState; date: string; loan: Loan }) {
  const q = repaymentQuote(state, date, loan)
  if (!q) {
    return (
      <p className="text-sm text-muted-foreground">
        Pick a payment date on or after the last posting date to see the quote.
      </p>
    )
  }
  return (
    <dl data-testid="rp-quote" className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted-foreground">Interest due</dt>
      <dd>{`${formatPHP(q.interestDue)} (${q.days} day${q.days === 1 ? '' : 's'} since ${state.accruedFrom})`}</dd>
      <dt className="text-muted-foreground">Outstanding principal</dt>
      <dd>{formatPHP(q.principal)}</dd>
      <dt className="text-muted-foreground">Payoff on that date</dt>
      <dd>{formatPHP(q.payoff)}</dd>
    </dl>
  )
}

/** "Record repayment" for an active / partially paid / overdue loan, plus the repayment history. */
export function RecordRepaymentSection({
  loan,
  today,
  getClient,
}: {
  loan: Loan
  today: ISODate
  getClient: GetClient
}) {
  const [open, setOpen] = useState(false)
  // A fresh form (and confirm state) each time "Record repayment" is clicked.
  const [formKey, setFormKey] = useState(0)
  const state = useQuery({
    queryKey: loanStateQueryKey(loan.id),
    queryFn: async () => fetchLoanState(await getClient(), loan.id),
  })
  const s = state.data ?? null
  const payable = isPayableStatus(loan.status)

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">Repayments</h2>
        <p className="text-sm text-muted-foreground">
          A repayment is applied to interest accrued up to the payment date first, then to
          principal. It is recorded as verified and received into the chosen fund location.
        </p>
      </div>
      {state.isError ? (
        <p role="alert" className="text-sm text-danger">
          {STATE_LOAD_FAILED}
        </p>
      ) : s ? (
        <div className="flex flex-col gap-2">
          <QuoteLines state={s} date={today} loan={loan} />
          <p className="text-xs text-muted-foreground">{`Quote as of today (${today}).`}</p>
        </div>
      ) : state.isPending ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : null}
      {payable ? (
        <div className="flex justify-end">
          <Button
            type="button"
            disabled={!s}
            onClick={() => {
              setFormKey((k) => k + 1)
              setOpen(true)
            }}
          >
            Record repayment
          </Button>
        </div>
      ) : null}
      <RepaymentHistory loanId={loan.id} getClient={getClient} />
      {s && payable ? (
        <RecordRepaymentDialogs
          key={formKey}
          loan={loan}
          state={s}
          today={today}
          open={open}
          setOpen={setOpen}
          getClient={getClient}
        />
      ) : null}
    </Card>
  )
}

function RecordRepaymentDialogs({
  loan,
  state: s,
  today,
  open,
  setOpen,
  getClient,
}: {
  loan: Loan
  state: LoanState
  today: ISODate
  open: boolean
  setOpen: (open: boolean) => void
  getClient: GetClient
}) {
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState<RecordRepaymentValues | null>(null)
  const funds = useQuery({
    queryKey: fundLocationsQueryKey,
    queryFn: async () => fetchFundLocations(await getClient()),
    enabled: open || confirming !== null,
  })
  const record = useMutation({
    mutationFn: async (values: RecordRepaymentValues) =>
      recordLoanRepayment(await getClient(), toRecordRepaymentArgs(loan.id, values)),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: adminLoansQueryKey })
      await queryClient.invalidateQueries({ queryKey: adminLoanQueryKey(loan.id) })
      await queryClient.invalidateQueries({ queryKey: loanStateQueryKey(loan.id) })
      await queryClient.invalidateQueries({ queryKey: loanRepaymentsQueryKey(loan.id) })
      await queryClient.invalidateQueries({ queryKey: fundLocationsQueryKey })
    },
  })
  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<RecordRepaymentValues>({
    resolver: zodResolver(recordRepaymentSchema(today, s.accruedFrom)),
    defaultValues: emptyValues(today),
  })
  const paidOn = useWatch({ control, name: 'paid_on' })
  const amountText = useWatch({ control, name: 'amount' })
  const accountId = useWatch({ control, name: 'account_id' })
  const chosen = funds.data?.find((f) => f.accountId === accountId)
  const preview = allocationPreview(s, paidOn, parseAmount(amountText), loan)
  const confirmAmount = confirming ? parseAmount(confirming.amount) : null
  const confirmPreview = confirming
    ? allocationPreview(s, confirming.paid_on, confirmAmount, loan)
    : null

  return (
    <>
      <FormModal
        open={open}
        onOpenChange={setOpen}
        title={`Record repayment for ${loan.code}`}
        description={`From ${loan.borrowerName}. ${QUOTE_NOTE}`}
        submitLabel="Continue"
        onSubmit={handleSubmit((values) => {
          setConfirming(values)
          setOpen(false)
        })}
      >
        <Field id="rp-amount" label="Amount (PHP)" error={errors.amount?.message}>
          <Input
            id="rp-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            {...invalidProps('rp-amount', errors.amount)}
            {...register('amount')}
          />
        </Field>
        <Field id="rp-date" label="Payment date" error={errors.paid_on?.message}>
          <Input
            id="rp-date"
            type="date"
            max={today}
            min={s.accruedFrom}
            {...invalidProps('rp-date', errors.paid_on)}
            {...register('paid_on')}
          />
        </Field>
        <QuoteLines state={s} date={paidOn} loan={loan} />
        {preview ? <AllocationLines preview={preview} /> : null}
        <Field id="rp-method" label="Payment method" error={errors.payment_method?.message}>
          <select id="rp-method" className={SELECT_CLASS} {...register('payment_method')}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="rp-account" label="Fund location" error={errors.account_id?.message}>
          <select
            id="rp-account"
            className={SELECT_CLASS}
            {...invalidProps('rp-account', errors.account_id)}
            {...register('account_id')}
          >
            <option value="">{funds.isLoading ? 'Loading…' : 'Choose a fund location'}</option>
            {(funds.data ?? []).map((f) => (
              <option key={f.accountId} value={f.accountId}>
                {`${f.name} — balance ${formatBalance(f.balance)}`}
              </option>
            ))}
          </select>
        </Field>
        <Field id="rp-ref" label="Reference no. (optional)" error={errors.reference_no?.message}>
          <Input
            id="rp-ref"
            autoComplete="off"
            maxLength={REFERENCE_MAX}
            {...invalidProps('rp-ref', errors.reference_no)}
            {...register('reference_no')}
          />
        </Field>
        <Field id="rp-remarks" label="Remarks (optional)" error={errors.remarks?.message}>
          <textarea
            id="rp-remarks"
            className={TEXTAREA_CLASS}
            {...invalidProps('rp-remarks', errors.remarks)}
            {...register('remarks')}
          />
        </Field>
      </FormModal>

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(next) => {
          if (!next) setConfirming(null)
        }}
        title={`Record repayment for ${loan.code}?`}
        description="The payment is received into the fund location and applied to interest first, then principal. Repayments cannot be edited afterwards."
        confirmLabel="Record repayment"
        onConfirm={async () => {
          if (!confirming) return
          await record.mutateAsync(confirming)
        }}
      >
        {confirming ? (
          <div className="flex flex-col gap-3">
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Amount</dt>
              <dd>{confirmAmount === null ? '—' : formatPHP(confirmAmount)}</dd>
              <dt className="text-muted-foreground">Payment date</dt>
              <dd>{confirming.paid_on}</dd>
              <dt className="text-muted-foreground">Fund location</dt>
              <dd>{chosen?.name ?? '—'}</dd>
            </dl>
            <QuoteLines state={s} date={confirming.paid_on} loan={loan} />
            {confirmPreview ? <AllocationLines preview={confirmPreview} /> : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  )
}

/** Verified repayments with their interest / principal split (allocation rows). */
export function RepaymentHistory({ loanId, getClient }: { loanId: string; getClient: GetClient }) {
  const repayments = useQuery({
    queryKey: loanRepaymentsQueryKey(loanId),
    queryFn: async () => fetchLoanRepayments(await getClient(), loanId),
  })
  if (repayments.isError) {
    return (
      <p role="alert" className="text-sm text-danger">
        {REPAYMENTS_LOAD_FAILED}
      </p>
    )
  }
  if (repayments.isPending) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (repayments.data.length === 0) {
    return <p className="text-sm text-muted-foreground">No repayments recorded yet.</p>
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" aria-label="Repayments">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="pr-4 font-medium">Repayment ID</th>
            <th className="pr-4 font-medium">Date</th>
            <th className="pr-4 text-right font-medium">Amount</th>
            <th className="pr-4 text-right font-medium">Interest paid</th>
            <th className="pr-4 text-right font-medium">Principal paid</th>
            <th className="text-right font-medium">Principal after</th>
          </tr>
        </thead>
        <tbody>
          {repayments.data.map((r) => (
            <tr key={r.id}>
              <td className="pr-4">{r.code}</td>
              <td className="pr-4">{r.paidOn}</td>
              <td className="pr-4 text-right">{formatPHP(r.amount)}</td>
              <td className="pr-4 text-right">{formatPHP(r.interestPaid)}</td>
              <td className="pr-4 text-right">{formatPHP(r.principalPaid)}</td>
              <td className="text-right">{formatPHP(r.principalAfter)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
