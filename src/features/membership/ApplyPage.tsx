import { useState, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  applicationSchema,
  loadClient,
  NOTES_MAX,
  SUBMIT_FAILED,
  submitApplication,
  type ApplicationValues,
  type GetClient,
} from './application'

export const NO_ADDRESS_NOTE = 'We do not collect your home address.'

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string
  label: string
  error?: string
  children: ReactNode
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

const invalid = (id: string, error?: string) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

/** Public membership application (spec §4 M2). No account needed; no address collected. */
export function ApplyPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState(false)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ApplicationValues>({
    resolver: zodResolver(applicationSchema),
    defaultValues: { full_name: '', contact_number: '', email: '', notes: '' },
  })

  const onSubmit = handleSubmit(async (values) => {
    setSubmitError(null)
    try {
      const { error } = await submitApplication(await getClient(), values)
      if (error) setSubmitError(error)
      else setSubmitted(true)
    } catch {
      setSubmitError(SUBMIT_FAILED)
    }
  })

  const e = {
    full_name: errors.full_name?.message,
    contact_number: errors.contact_number?.message,
    email: errors.email?.message,
    notes: errors.notes?.message,
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-md space-y-5 rounded-lg border border-border p-6 shadow-xs">
        <h1 className="text-2xl font-semibold tracking-tight">Apply for membership</h1>

        {submitted ? (
          <div role="status" className="space-y-3">
            <p className="font-medium">Thank you — your application was submitted.</p>
            <p className="text-sm text-muted-foreground">
              It is now pending review. An administrator will contact you by email or phone, and
              approved members receive their login details from the administrator.
            </p>
            <Link to="/login" className="text-sm font-medium underline underline-offset-4">
              Back to sign in
            </Link>
          </div>
        ) : (
          <form
            noValidate
            onSubmit={onSubmit}
            className="space-y-5"
            aria-label="Membership application"
          >
            <p className="text-sm text-muted-foreground">
              {NO_ADDRESS_NOTE} We only ask for your name and how to reach you.
            </p>

            {submitError ? (
              <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
                {submitError}
              </p>
            ) : null}

            <Field id="apply-full-name" label="Full name" error={e.full_name}>
              <Input
                id="apply-full-name"
                autoComplete="name"
                {...invalid('apply-full-name', e.full_name)}
                {...register('full_name')}
              />
            </Field>
            <Field id="apply-contact-number" label="Contact number" error={e.contact_number}>
              <Input
                id="apply-contact-number"
                type="tel"
                autoComplete="tel"
                placeholder="0917 123 4567"
                {...invalid('apply-contact-number', e.contact_number)}
                {...register('contact_number')}
              />
            </Field>
            <Field id="apply-email" label="Email" error={e.email}>
              <Input
                id="apply-email"
                type="email"
                autoComplete="email"
                {...invalid('apply-email', e.email)}
                {...register('email')}
              />
            </Field>
            <Field id="apply-notes" label="Notes (optional)" error={e.notes}>
              <textarea
                id="apply-notes"
                rows={3}
                maxLength={NOTES_MAX}
                className="flex w-full rounded-md border border-border bg-transparent px-3 py-2 text-base shadow-xs md:text-sm"
                {...invalid('apply-notes', e.notes)}
                {...register('notes')}
              />
            </Field>

            <Button type="submit" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? 'Submitting…' : 'Submit application'}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              Already a member?{' '}
              <Link to="/login" className="font-medium underline underline-offset-4">
                Sign in
              </Link>
            </p>
          </form>
        )}
      </div>
    </main>
  )
}
