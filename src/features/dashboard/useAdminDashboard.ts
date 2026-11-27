import { useQuery } from '@tanstack/react-query'
import { fromPesos, sum, type Centavos } from '@/lib/money'

/**
 * Admin dashboard data (spec §4 M1). PLACEHOLDER values only — real, verified-only figures
 * are wired up in S30 by replacing `fetchAdminDashboard`. Money is always `Centavos`.
 */

export type AdminKpis = {
  totalMembers: number
  activeMembers: number
  totalContributions: Centavos
  totalSavings: Centavos
  totalLoansReleased: Centavos
  outstandingLoanPrincipal: Centavos
  outstandingInterest: Centavos
  totalCollections: Centavos
  availableFunds: Centavos
  cashBalance: Centavos
  bankBalance: Centavos
  eWalletBalance: Centavos
  pendingPaymentConfirmations: number
  pendingLoanApplications: number
}

export type KpiKey = keyof AdminKpis

/** Display order, labels (spec M1 wording) and value kind for every KPI. */
export const ADMIN_KPI_DEFS: readonly { key: KpiKey; label: string; kind: 'money' | 'count' }[] = [
  { key: 'totalMembers', label: 'Total Members', kind: 'count' },
  { key: 'activeMembers', label: 'Active Members', kind: 'count' },
  { key: 'totalContributions', label: 'Total Contributions', kind: 'money' },
  { key: 'totalSavings', label: 'Total Savings', kind: 'money' },
  { key: 'totalLoansReleased', label: 'Total Loans Released', kind: 'money' },
  { key: 'outstandingLoanPrincipal', label: 'Outstanding Loan Principal', kind: 'money' },
  { key: 'outstandingInterest', label: 'Outstanding Interest', kind: 'money' },
  { key: 'totalCollections', label: 'Total Collections', kind: 'money' },
  { key: 'availableFunds', label: 'Available Funds', kind: 'money' },
  { key: 'cashBalance', label: 'Cash Balance', kind: 'money' },
  { key: 'bankBalance', label: 'Bank Balance', kind: 'money' },
  { key: 'eWalletBalance', label: 'E-Wallet Balance', kind: 'money' },
  { key: 'pendingPaymentConfirmations', label: 'Pending Payment Confirmations', kind: 'count' },
  { key: 'pendingLoanApplications', label: 'Pending Loan Applications', kind: 'count' },
]

export type MonthlyAmount = { month: string; amount: Centavos }
export type FundSlice = { account: string; amount: Centavos }

export type AdminDashboardData = {
  kpis: AdminKpis
  monthlyContributions: MonthlyAmount[]
  fundDistribution: FundSlice[]
  /** True while values are sample data (until S30). */
  isPlaceholder: boolean
}

const MONTHS = ['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'] as const
const MONTHLY_CONTRIBUTIONS = ['84500', '91200', '88750', '95300', '102400', '98650']

export function placeholderAdminDashboard(): AdminDashboardData {
  const cashBalance = fromPesos('45250.00')
  const bankBalance = fromPesos('312800.50')
  const eWalletBalance = fromPesos('28430.25')
  const monthlyContributions = MONTHS.map((month, i) => ({
    month,
    amount: fromPesos(MONTHLY_CONTRIBUTIONS[i] ?? '0'),
  }))
  return {
    kpis: {
      totalMembers: 128,
      activeMembers: 117,
      totalContributions: fromPesos('1250000.00'),
      totalSavings: fromPesos('1318420.75'),
      totalLoansReleased: fromPesos('860000.00'),
      outstandingLoanPrincipal: fromPesos('412350.00'),
      outstandingInterest: fromPesos('18560.40'),
      totalCollections: fromPesos('497210.60'),
      // Kept internally consistent: available funds = cash + bank + e-wallet.
      availableFunds: sum([cashBalance, bankBalance, eWalletBalance]),
      cashBalance,
      bankBalance,
      eWalletBalance,
      pendingPaymentConfirmations: 7,
      pendingLoanApplications: 3,
    },
    monthlyContributions,
    fundDistribution: [
      { account: 'Cash', amount: cashBalance },
      { account: 'Bank', amount: bankBalance },
      { account: 'E-Wallet', amount: eWalletBalance },
    ],
    isPlaceholder: true,
  }
}

/** Placeholder fetcher; S30 swaps this for verified-only Supabase queries. */
export async function fetchAdminDashboard(): Promise<AdminDashboardData> {
  return placeholderAdminDashboard()
}

export const adminDashboardQueryKey = ['admin-dashboard'] as const

export function useAdminDashboard() {
  return useQuery({ queryKey: adminDashboardQueryKey, queryFn: fetchAdminDashboard })
}
