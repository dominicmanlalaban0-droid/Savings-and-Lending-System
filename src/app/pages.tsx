import type { ReactNode } from 'react'
import { Construction } from 'lucide-react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { useAuth } from './auth/auth-context'

export function SignOutButton() {
  const { signOut } = useAuth()
  return (
    <Button type="button" variant="outline" onClick={() => void signOut()}>
      Sign out
    </Button>
  )
}

/** Standard page heading used inside the AppLayout. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions}
    </div>
  )
}

/** Placeholder for navigation items whose pages arrive in later slices. */
export function ComingSoon({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <Card className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
        <Construction className="size-8 text-muted-foreground" aria-hidden="true" />
        <p className="text-lg font-medium">Coming soon</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          This section is being built and will be available in an upcoming release.
        </p>
      </Card>
    </>
  )
}

/** Placeholder — the member dashboard content arrives in S12. */
export function PortalHome() {
  return (
    <>
      <PageHeader
        title="Member portal"
        description="Your savings, contributions and loans at a glance."
      />
      <Card className="px-6 py-12 text-center text-sm text-muted-foreground">
        Your savings and loans will appear here.
      </Card>
    </>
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

/** Unknown path inside an authenticated area (keeps the shell visible). */
export function AreaNotFound({ home }: { home: string }) {
  return (
    <>
      <PageHeader title="Page not found" />
      <Link className="text-sm text-primary underline-offset-4 hover:underline" to={home}>
        Back to dashboard
      </Link>
    </>
  )
}
