import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link, Navigate, useLocation } from 'react-router'
import { AuthLoading } from '@/app/auth/guards'
import { safeRedirectPath, useAuth } from '@/app/auth/auth-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { loginSchema, type LoginValues } from './schemas'

export function LoginPage() {
  const { session, loading, signIn } = useAuth()
  const location = useLocation()
  const [authError, setAuthError] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  })

  if (loading) return <AuthLoading />
  if (session) {
    // Guards on the destination handle role and pending password change.
    const from = safeRedirectPath((location.state as { from?: unknown } | null)?.from) ?? '/'
    return <Navigate to={from} replace />
  }

  const onSubmit = handleSubmit(async ({ email, password }) => {
    setAuthError(null)
    const { error } = await signIn(email, password)
    if (error) setAuthError(error)
  })

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <form
        noValidate
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-5 rounded-lg border border-border p-6 shadow-xs"
        aria-labelledby="login-heading"
      >
        <h1 id="login-heading" className="text-2xl font-semibold tracking-tight">
          Sign in
        </h1>

        {authError && (
          <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            {authError}
          </p>
        )}

        <div className="space-y-2">
          <label htmlFor="login-email" className="text-sm font-medium">
            Email
          </label>
          <Input
            id="login-email"
            type="email"
            autoComplete="username"
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? 'login-email-error' : undefined}
            {...register('email')}
          />
          {errors.email && (
            <p id="login-email-error" className="text-sm text-destructive">
              {errors.email.message}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <label htmlFor="login-password" className="text-sm font-medium">
            Password
          </label>
          <Input
            id="login-password"
            type="password"
            autoComplete="current-password"
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? 'login-password-error' : undefined}
            {...register('password')}
          />
          {errors.password && (
            <p id="login-password-error" className="text-sm text-destructive">
              {errors.password.message}
            </p>
          )}
        </div>

        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? 'Signing in…' : 'Sign in'}
        </Button>

        <p className="text-center text-sm text-muted-foreground">
          Not a member yet?{' '}
          <Link to="/apply" className="font-medium underline underline-offset-4">
            Apply for membership
          </Link>
        </p>
      </form>
    </main>
  )
}
