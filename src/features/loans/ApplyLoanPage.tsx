import { useState } from 'react'
import { useForm, type FieldErrors, type UseFormRegister } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link, useNavigate } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { Input } from '@/components/ui/input'
import { useSubmitLoanApplication } from './hooks'
import {
  EMPTY_LOAN_REQUEST,
  loadClient,
  loanRequestSchema,
  PURPOSE_MAX,
  TERM_MAX,
  TERM_MIN,
  type GetClient,
  type LoanRequestValues,
} from './loans'

export const APPLY_FAILED = 'Your loan application could not be submitted.'

export const TEXTAREA_CLASS =
  'flex min-h-20 w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

export function Field({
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

/** Amount (pesos), term (months) and purpose — shared by the member and admin forms. */
export function LoanRequestFields<T extends LoanRequestValues>({
  idPrefix,
  register,
  errors,
}: {
  idPrefix: string
  register: UseFormRegister<T>
  errors: FieldErrors<LoanRequestValues>
}) {
  // The admin form extends the member fields, so these names exist on every T.
  const reg = register as unknown as UseFormRegister<LoanRequestValues>
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${idPrefix}-amount`} label="Loan amount (PHP)" error={errors.amount?.message}>
          <Input
            id={`${idPrefix}-amount`}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            {...invalidProps(`${idPrefix}-amount`, errors.amount)}
            {...reg('amount')}
          />
        </Field>
        <Field id={`${idPrefix}-term`} label="Term (months)" error={errors.term_months?.message}>
          <Input
            id={`${idPrefix}-term`}
            inputMode="numeric"
            autoComplete="off"
            placeholder={`${TERM_MIN}–${TERM_MAX}`}
            {...invalidProps(`${idPrefix}-term`, errors.term_months)}
            {...reg('term_months')}
          />
        </Field>
      </div>
      <Field id={`${idPrefix}-purpose`} label="Purpose" error={errors.purpose?.message}>
        <textarea
          id={`${idPrefix}-purpose`}
          className={TEXTAREA_CLASS}
          {...invalidProps(`${idPrefix}-purpose`, errors.purpose)}
          {...reg('purpose')}
        />
        <p className="text-xs text-muted-foreground">Up to {PURPOSE_MAX} characters.</p>
      </Field>
    </>
  )
}

/** Member form: apply for a loan. Always submitted as Pending (no balance effect). */
export function ApplyLoanPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const navigate = useNavigate()
  const submit = useSubmitLoanApplication(getClient)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoanRequestValues>({
    resolver: zodResolver(loanRequestSchema),
    defaultValues: EMPTY_LOAN_REQUEST,
  })

  const onSubmit = handleSubmit(async (values) => {
    setSubmitError(null)
    try {
      await submit.mutateAsync(values)
      await navigate('/portal/loans')
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : APPLY_FAILED)
    }
  })

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Apply for a loan"
        description="Your application stays Pending until the treasurer reviews it. Interest is charged daily on the outstanding principal only after the loan is released; the term sets your reminder dates."
      />
      <Card className="max-w-2xl p-4 sm:p-6">
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <LoanRequestFields idPrefix="loan" register={register} errors={errors} />
          {submitError ? (
            <p role="alert" className="text-sm text-danger">
              {submitError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" asChild>
              <Link to="/portal/loans">Cancel</Link>
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Submitting…' : 'Submit application'}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  )
}
