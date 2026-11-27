import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { useAuth } from './auth/auth-context'

export function SignOutButton() {
  const { signOut } = useAuth()
  return (
    <Button type="button" variant="outline" onClick={() => void signOut()}>
      Sign out
    </Button>
  )
}

function PlaceholderShell({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background p-6 text-foreground">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      {children}
      <SignOutButton />
    </main>
  )
}

/** Placeholder — the real admin shell arrives in S07. */
export function AdminHome() {
  return (
    <PlaceholderShell title="Admin">
      <p className="text-muted-foreground">Administrator area</p>
    </PlaceholderShell>
  )
}

/** Placeholder — the real member portal arrives in S12. */
export function PortalHome() {
  return (
    <PlaceholderShell title="Member portal">
      <p className="text-muted-foreground">Your savings and loans will appear here.</p>
    </PlaceholderShell>
  )
}

export function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-6 text-foreground">
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <Link className="text-primary underline-offset-4 hover:underline" to="/">
        Go home
      </Link>
    </main>
  )
}
