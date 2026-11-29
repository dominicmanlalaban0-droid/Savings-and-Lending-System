import { useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Landmark, LogOut, Menu, X } from 'lucide-react'
import { NavLink, Outlet } from 'react-router'

import { useAuth, type AppRole } from '@/app/auth/auth-context'
import { Button } from '@/components/ui/button'
import { HeaderNotificationBell } from '@/features/notifications/NotificationBell'
import { cn } from '@/lib/utils'
import { ORG_NAME, navFor, type NavItem } from './nav'

function Brand({ area }: { area: AppRole }) {
  return (
    <div className="flex items-center gap-2.5 px-2">
      <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <Landmark className="size-4" aria-hidden="true" />
      </span>
      <div className="flex flex-col leading-tight">
        <span className="text-sm font-semibold">{ORG_NAME}</span>
        <span className="text-xs text-muted-foreground">
          {area === 'admin' ? 'Administrator' : 'Member portal'}
        </span>
      </div>
    </div>
  )
}

function NavList({
  items,
  label,
  onNavigate,
}: {
  items: readonly NavItem[]
  label: string
  onNavigate?: () => void
}) {
  return (
    <nav aria-label={label} className="flex flex-col gap-0.5">
      {items.map((item) => {
        const Icon = item.icon
        return (
          <NavLink
            key={item.to}
            to={item.to}
            // The dashboard is the area root: only exact matches count as active.
            end={item.to.split('/').length === 2}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
                isActive
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
              )
            }
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            {item.label}
          </NavLink>
        )
      })}
    </nav>
  )
}

/**
 * Authenticated application frame: fixed sidebar at ≥ md, slide-in drawer below md.
 * Rendered as a layout route (children via <Outlet />) for both /admin/* and /portal/*.
 */
export function AppLayout({ area }: { area: AppRole }) {
  const { session, signOut } = useAuth()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const items = navFor(area)
  const email = session?.user.email ?? ''

  return (
    <div className="min-h-screen bg-muted/30 text-foreground">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col gap-6 border-r bg-sidebar px-3 py-5 md:flex">
        <Brand area={area} />
        <NavList items={items} label="Main navigation" />
      </aside>

      {/* Mobile drawer (Radix Dialog: focus trap, Escape closes) */}
      <DialogPrimitive.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40 md:hidden" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col gap-6 border-r bg-background px-3 py-5 shadow-xl outline-none md:hidden"
          >
            <div className="flex items-center justify-between">
              <Brand area={area} />
              <DialogPrimitive.Close asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="Close menu">
                  <X />
                </Button>
              </DialogPrimitive.Close>
            </div>
            <DialogPrimitive.Title className="sr-only">Navigation menu</DialogPrimitive.Title>
            <NavList
              items={items}
              label="Mobile navigation"
              onNavigate={() => setDrawerOpen(false)}
            />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <div className="flex min-h-screen flex-col md:pl-64">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur md:px-6">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label="Open menu"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
          >
            <Menu />
          </Button>
          <span className="truncate text-sm font-semibold md:hidden">{ORG_NAME}</span>
          <div className="ml-auto flex min-w-0 items-center gap-3">
            {/* S37a · D29 notification bell (unread badge + latest 10). */}
            <HeaderNotificationBell area={area} />
            <span
              className="hidden truncate text-sm text-muted-foreground sm:inline"
              data-testid="user-email"
            >
              {email}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={() => void signOut()}>
              <LogOut aria-hidden="true" />
              Sign out
            </Button>
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 p-4 md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
