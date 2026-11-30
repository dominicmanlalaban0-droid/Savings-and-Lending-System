import {
  ArrowLeftRight,
  BadgeCheck,
  BarChart3,
  ClipboardCheck,
  HandCoins,
  LayoutDashboard,
  PiggyBank,
  Receipt,
  ScrollText,
  Settings,
  UserRound,
  Users,
  Wallet,
  WalletCards,
  type LucideIcon,
} from 'lucide-react'
import type { AppRole } from '@/app/auth/auth-context'

/** Placeholder until organisation settings provide the real name. */
export const ORG_NAME = 'Savings & Lending'

export type NavItem = {
  label: string
  /** Absolute path. The area root ('/admin', '/portal') is the dashboard. */
  to: string
  icon: LucideIcon
  /** True once a real page exists; otherwise the route renders the "Coming soon" placeholder. */
  implemented?: boolean
}

export const ADMIN_NAV: readonly NavItem[] = [
  { label: 'Dashboard', to: '/admin', icon: LayoutDashboard, implemented: true },
  { label: 'Members', to: '/admin/members', icon: Users, implemented: true },
  { label: 'Applications', to: '/admin/applications', icon: ClipboardCheck, implemented: true },
  { label: 'Contributions', to: '/admin/contributions', icon: PiggyBank, implemented: true },
  { label: 'Payments', to: '/admin/payments', icon: Receipt, implemented: true },
  {
    label: 'Withdrawal Requests',
    to: '/admin/withdrawal-requests',
    icon: WalletCards,
    implemented: true,
  },
  { label: 'Loans', to: '/admin/loans', icon: HandCoins, implemented: true },
  { label: 'Loan Payments', to: '/admin/loan-payments', icon: BadgeCheck, implemented: true },
  { label: 'Finance', to: '/admin/finance', icon: ArrowLeftRight, implemented: true },
  { label: 'Profit Sharing', to: '/admin/profit-sharing', icon: Wallet, implemented: true },
  { label: 'Reports', to: '/admin/reports', icon: BarChart3, implemented: true },
  { label: 'Audit Log', to: '/admin/audit-log', icon: ScrollText },
  { label: 'Settings', to: '/admin/settings', icon: Settings, implemented: true },
]

export const MEMBER_NAV: readonly NavItem[] = [
  { label: 'Dashboard', to: '/portal', icon: LayoutDashboard, implemented: true },
  { label: 'Contributions', to: '/portal/contributions', icon: PiggyBank, implemented: true },
  { label: 'Payments', to: '/portal/payments', icon: Receipt, implemented: true },
  { label: 'Withdrawals', to: '/portal/withdrawals', icon: WalletCards, implemented: true },
  { label: 'Loans', to: '/portal/loans', icon: HandCoins, implemented: true },
  { label: 'Profit Share', to: '/portal/profit-share', icon: Wallet, implemented: true },
  { label: 'Profile', to: '/portal/profile', icon: UserRound, implemented: true },
]

export function navFor(role: AppRole): readonly NavItem[] {
  return role === 'admin' ? ADMIN_NAV : MEMBER_NAV
}

/** Path relative to the area root, for nested <Route path>. '/admin/loans' → 'loans'. */
export function relativePath(item: NavItem): string {
  return item.to.split('/').slice(2).join('/')
}
