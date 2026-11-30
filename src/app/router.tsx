import { Route, Routes } from 'react-router'
import { ChangePasswordPage } from '@/features/auth/ChangePasswordPage'
import { LoginPage } from '@/features/auth/LoginPage'
import { ContributionsPage } from '@/features/contributions/ContributionsPage'
import {
  MemberContributionPlanPanel,
  MyContributionSchedulePanel,
  OverdueContributionsPanel,
} from '@/features/contributions/SchedulePanels'
import { previewContributionAllocation } from '@/features/contributions/schedules'
import { FinancePage } from '@/features/finance/FinancePage'
import { ReconciliationPage } from '@/features/finance/ReconciliationPage'
import { ApplyLoanPage } from '@/features/loans/ApplyLoanPage'
import { LoanPaymentsQueuePage } from '@/features/loans/LoanPaymentsQueuePage'
import { LoanDetailPage } from '@/features/loans/LoanReviewPage'
import { LoansPage } from '@/features/loans/LoansPage'
import { MyLoanDetailPage } from '@/features/loans/MyLoanDetailPage'
import { MyLoansPage } from '@/features/loans/MyLoansPage'
import { ApplicationsPage } from '@/features/membership/ApplicationsPage'
import { ApplyPage } from '@/features/membership/ApplyPage'
import { MemberProfilePage } from '@/features/members/MemberProfilePage'
import { MembersPage } from '@/features/members/MembersPage'
import { NotificationsPage } from '@/features/notifications/NotificationsPage'
import { RemindersSection } from '@/features/notifications/RemindersSection'
import { NewPaymentPage } from '@/features/payments/NewPaymentPage'
import { PaymentsPage } from '@/features/payments/PaymentsPage'
import { VerificationQueuePage } from '@/features/payments/VerificationQueuePage'
import { AdminDashboardPage } from '@/features/dashboard/AdminDashboardPage'
import { MyContributionsPage } from '@/features/portal/MyContributionsPage'
import { MyProfilePage } from '@/features/portal/MyProfilePage'
import { MyProfitSharePage } from '@/features/portal/MyProfitSharePage'
import { PayLoanPage } from '@/features/portal/PayLoanPage'
import { PortalDashboardPage } from '@/features/portal/PortalDashboardPage'
import { ProfitPeriodPage } from '@/features/profit-sharing/ProfitPeriodPage'
import { ProfitPeriodsPage } from '@/features/profit-sharing/ProfitPeriodsPage'
import { ProfitShareSummaryPage } from '@/features/profit-sharing/PostingViews'
import { LatePostingsPanel } from '@/features/profit-sharing/LatePostingsPanel'
import { ReportRoutePage } from '@/features/reports/ReportPage'
import { ReportsIndexPage } from '@/features/reports/ReportsIndexPage'
import { MyWithdrawalsPage, OpenWithdrawalsSummary } from '@/features/withdrawals/MyWithdrawalsPage'
import {
  WithdrawalRequestsEntry,
  WithdrawalRequestsPage,
} from '@/features/withdrawals/WithdrawalRequestsPage'
import { ContributionScheduleSettings } from '@/features/settings/ContributionScheduleSettings'
import { ReminderSettings } from '@/features/settings/ReminderSettings'
import { SettingsPage } from '@/features/settings/SettingsPage'
import { RequireAuth, RequireRole, RoleHomeRedirect } from './auth/guards'
import { AppLayout } from './layout/AppLayout'
import { ADMIN_NAV, MEMBER_NAV, relativePath, type NavItem } from './layout/nav'
import { AreaNotFound, ComingSoon, NotFound } from './pages'

/** Routes for nav items that have no page yet → "Coming soon". */
function comingSoonRoutes(items: readonly NavItem[]) {
  return items
    .filter((item) => !item.implemented)
    .map((item) => (
      <Route key={item.to} path={relativePath(item)} element={<ComingSoon title={item.label} />} />
    ))
}

/**
 * Application routes. Rendered inside a router (BrowserRouter in the app, MemoryRouter in tests)
 * and inside <AuthProvider> (and the app's QueryClientProvider).
 */
export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      {/* Public: prospective members apply without an account (S09). */}
      <Route path="/apply" element={<ApplyPage />} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<RoleHomeRedirect />} />
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route element={<RequireRole role="admin" />}>
          <Route path="/admin" element={<AppLayout area="admin" />}>
            <Route
              index
              element={
                <div className="flex flex-col gap-6">
                  <AdminDashboardPage />
                  {/* S33b · D27 overdue contribution schedule items. */}
                  <OverdueContributionsPanel />
                </div>
              }
            />
            <Route path="members" element={<MembersPage />} />
            <Route
              path="members/:id"
              element={
                <div className="flex flex-col gap-6">
                  <MemberProfilePage />
                  {/* S33b · D27 approved per-member plan + schedule. */}
                  <MemberContributionPlanPanel />
                </div>
              }
            />
            <Route path="applications" element={<ApplicationsPage />} />
            <Route
              path="contributions"
              element={
                <div className="flex flex-col gap-6">
                  <ContributionsPage previewAllocation={previewContributionAllocation} />
                  {/* S37c · entry to the member withdrawal request queue. */}
                  <WithdrawalRequestsEntry />
                </div>
              }
            />
            <Route
              path="payments"
              element={<VerificationQueuePage previewAllocation={previewContributionAllocation} />}
            />
            <Route path="loans" element={<LoansPage />} />
            <Route path="loans/:id" element={<LoanDetailPage />} />
            <Route path="loans/:id/review" element={<LoanDetailPage />} />
            <Route path="loan-payments" element={<LoanPaymentsQueuePage />} />
            {/* S37c · D32 member withdrawal requests (review, approve, release). */}
            <Route path="withdrawal-requests" element={<WithdrawalRequestsPage />} />
            <Route
              path="finance"
              element={
                <div className="flex flex-col gap-6">
                  <FinancePage />
                  {/* S31 · D22 late postings into approved profit periods. */}
                  <LatePostingsPanel />
                </div>
              }
            />
            <Route path="finance/reconciliation" element={<ReconciliationPage />} />
            <Route path="profit-sharing" element={<ProfitPeriodsPage />} />
            <Route path="profit-sharing/:id" element={<ProfitPeriodPage />} />
            <Route path="profit-sharing/:id/distribution" element={<ProfitShareSummaryPage />} />
            <Route path="reports" element={<ReportsIndexPage />} />
            <Route path="reports/:reportId" element={<ReportRoutePage />} />
            <Route
              path="settings"
              element={
                <div className="flex flex-col gap-6">
                  <SettingsPage />
                  {/* S33b · D27 default contribution schedule. */}
                  <ContributionScheduleSettings />
                  {/* S37b · D29 reminder switches and lead days. */}
                  <ReminderSettings />
                </div>
              }
            />
            <Route path="notifications" element={<NotificationsPage area="admin" />} />
            {comingSoonRoutes(ADMIN_NAV)}
            <Route path="*" element={<AreaNotFound home="/admin" />} />
          </Route>
        </Route>
        <Route element={<RequireRole role="member" />}>
          <Route path="/portal" element={<AppLayout area="member" />}>
            {/* S37b · D29/D30 Reminders / Upcoming Payments on the member dashboard. */}
            <Route
              index
              element={
                <PortalDashboardPage
                  reminders={
                    <>
                      <RemindersSection />
                      {/* S37c · open withdrawal requests summary. */}
                      <OpenWithdrawalsSummary />
                    </>
                  }
                />
              }
            />
            <Route path="profile" element={<MyProfilePage />} />
            <Route
              path="contributions"
              element={
                <div className="flex flex-col gap-6">
                  <MyContributionsPage />
                  {/* S33b · D27 own schedule with status badges. */}
                  <MyContributionSchedulePanel />
                  {/* S37c · open withdrawal requests + link to the Withdrawals page. */}
                  <OpenWithdrawalsSummary />
                </div>
              }
            />
            <Route path="payments" element={<PaymentsPage />} />
            <Route
              path="payments/new"
              element={<NewPaymentPage previewAllocation={previewContributionAllocation} />}
            />
            <Route path="loans" element={<MyLoansPage />} />
            <Route path="loans/apply" element={<ApplyLoanPage />} />
            <Route path="loans/:id" element={<MyLoanDetailPage />} />
            <Route path="loans/:id/pay" element={<PayLoanPage />} />
            <Route path="profit-share" element={<MyProfitSharePage />} />
            <Route path="withdrawals" element={<MyWithdrawalsPage />} />
            <Route path="notifications" element={<NotificationsPage area="member" />} />
            {comingSoonRoutes(MEMBER_NAV)}
            <Route path="*" element={<AreaNotFound home="/portal" />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}
