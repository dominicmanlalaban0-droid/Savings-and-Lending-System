import { Navigate, Outlet, useLocation } from 'react-router'
import { Button } from '@/components/ui/button'
import { homeFor, useAuth, type AppRole } from './auth-context'

export function AuthLoading() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <p role="status" className="text-muted-foreground">
        Loading…
      </p>
    </main>
  )
}

/**
 * Signed-in users only. Signed out → /login (remembering the intended path).
 * A pending first-login password change pins the user to /change-password.
 */
export function RequireAuth() {
  const { session, profile, loading, signOut } = useAuth()
  const location = useLocation()

  if (loading) return <AuthLoading />

  if (!session) {
    const from = `${location.pathname}${location.search}${location.hash}`
    return <Navigate to="/login" replace state={{ from }} />
  }

  if (!profile) {
    // Signed in but no readable profile: grant nothing.
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-6">
        <p role="alert">Your account is not set up yet. Please contact the administrator.</p>
        <Button type="button" variant="outline" onClick={() => void signOut()}>
          Sign out
        </Button>
      </main>
    )
  }

  const onChangePassword = location.pathname === '/change-password'
  if (profile.must_change_password && !onChangePassword) {
    return <Navigate to="/change-password" replace />
  }
  if (!profile.must_change_password && onChangePassword) {
    return <Navigate to={homeFor(profile.role)} replace />
  }

  return <Outlet />
}

/** Must be nested inside RequireAuth. The wrong role is sent to its own home. */
export function RequireRole({ role }: { role: AppRole }) {
  const { role: current } = useAuth()
  if (!current) return <Navigate to="/login" replace />
  if (current !== role) return <Navigate to={homeFor(current)} replace />
  return <Outlet />
}

/** `/` → the signed-in user's home. */
export function RoleHomeRedirect() {
  const { role } = useAuth()
  return <Navigate to={role ? homeFor(role) : '/login'} replace />
}
