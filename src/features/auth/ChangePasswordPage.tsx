import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useAuth } from '@/app/auth/auth-context'
import { SignOutButton } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { changePasswordSchema, PASSWORD_MIN, type ChangePasswordValues } from './schemas'

/**
 * First-login password change. On success the profile reloads with
 * must_change_password = false and RequireAuth sends the user to their home.
 */
export function ChangePasswordPage() {
  const { changePassword } = useAuth()
  const [serverError, setServerError] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { password: '', confirm: '' },
  })

  const onSubmit = handleSubmit(async ({ password }) => {
    setServerError(null)
    const { error } = await changePassword(password)
    if (error) setServerError(error)
  })

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-6 text-foreground">
      <form
        noValidate
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-5 rounded-lg border border-border p-6 shadow-xs"
        aria-labelledby="change-password-heading"
      >
        <div className="space-y-1">
          <h1 id="change-password-heading" className="text-2xl font-semibold tracking-tight">
            Change your password
          </h1>
          <p className="text-sm text-muted-foreground">
            Choose a new password (at least {PASSWORD_MIN} characters) before continuing.
          </p>
        </div>

        {serverError && (
          <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            {serverError}
          </p>
        )}

        <div className="space-y-2">
          <label htmlFor="new-password" className="text-sm font-medium">
            New password
          </label>
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? 'new-password-error' : undefined}
            {...register('password')}
          />
          {errors.password && (
            <p id="new-password-error" className="text-sm text-destructive">
              {errors.password.message}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <label htmlFor="confirm-password" className="text-sm font-medium">
            Confirm new password
          </label>
          <Input
            id="confirm-password"
            type="password"
            autoComplete="new-password"
            aria-invalid={errors.confirm ? true : undefined}
            aria-describedby={errors.confirm ? 'confirm-password-error' : undefined}
            {...register('confirm')}
          />
          {errors.confirm && (
            <p id="confirm-password-error" className="text-sm text-destructive">
              {errors.confirm.message}
            </p>
          )}
        </div>

        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Change password'}
        </Button>
      </form>
      <SignOutButton />
    </main>
  )
}
