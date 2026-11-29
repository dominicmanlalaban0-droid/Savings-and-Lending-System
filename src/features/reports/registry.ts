import { annualFinancialReport } from './annual-report'
import {
  cashPositionReport,
  collectionSummaryReport,
  financialTransactionsReport,
  fundLocationSummaryReport,
  incomeExpensesReport,
} from './finance-reports'
import { defineReport, type AnyReportDefinition } from './framework'
import {
  activeLoansReport,
  fullyPaidLoansReport,
  loanApplicationsReport,
  loansReleasedReport,
  outstandingInterestReport,
  outstandingPrincipalReport,
  overdueLoansReport,
  repaymentHistoryReport,
  selfApprovedLoansReport,
} from './loan-reports'
import { memberDirectoryReport } from './member-directory'
import {
  annualProfitSummaryReport,
  memberProfitDistributionReport,
  reserveAllocationReport,
} from './profit-reports'
import {
  activeMembersReport,
  inactiveMembersReport,
  membershipApplicationsReport,
} from './membership-reports'
import {
  annualContributionsReport,
  contributionHistoryReport,
  contributionScheduleStatusReport,
  monthlyContributionsReport,
  pendingContributionsReport,
  totalContributionsReport,
} from './savings-reports'

/** Report groups shown on /admin/reports (spec M8). */
export const REPORT_GROUPS: readonly { label: string; reports: readonly AnyReportDefinition[] }[] =
  [
    {
      label: 'Membership',
      reports: [
        defineReport(memberDirectoryReport),
        defineReport(activeMembersReport),
        defineReport(inactiveMembersReport),
        defineReport(membershipApplicationsReport),
      ],
    },
    {
      label: 'Savings',
      reports: [
        defineReport(totalContributionsReport),
        defineReport(contributionHistoryReport),
        defineReport(monthlyContributionsReport),
        defineReport(annualContributionsReport),
        defineReport(pendingContributionsReport),
        defineReport(contributionScheduleStatusReport),
      ],
    },
    {
      label: 'Loans',
      reports: [
        defineReport(loanApplicationsReport),
        defineReport(loansReleasedReport),
        defineReport(activeLoansReport),
        defineReport(fullyPaidLoansReport),
        defineReport(overdueLoansReport),
        defineReport(outstandingPrincipalReport),
        defineReport(outstandingInterestReport),
        defineReport(repaymentHistoryReport),
        defineReport(selfApprovedLoansReport),
      ],
    },
    {
      label: 'Financial',
      reports: [
        defineReport(cashPositionReport),
        defineReport(fundLocationSummaryReport),
        defineReport(financialTransactionsReport),
        defineReport(incomeExpensesReport),
        defineReport(collectionSummaryReport),
      ],
    },
    {
      label: 'Profit Sharing',
      reports: [
        defineReport(annualProfitSummaryReport),
        defineReport(memberProfitDistributionReport),
        defineReport(reserveAllocationReport),
        defineReport(annualFinancialReport),
      ],
    },
  ]

export const ALL_REPORTS: readonly AnyReportDefinition[] = REPORT_GROUPS.flatMap((g) => g.reports)

export function findReport(id: string | undefined): AnyReportDefinition | undefined {
  return ALL_REPORTS.find((r) => r.id === id)
}

export const reportPath = (report: { id: string }) => `/admin/reports/${report.id}`
