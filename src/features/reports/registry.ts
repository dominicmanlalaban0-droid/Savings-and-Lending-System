import { defineReport, type AnyReportDefinition } from './framework'
import { memberDirectoryReport } from './member-directory'

/** Report groups shown on /admin/reports (spec M8). S35–S37 append their reports here. */
export const REPORT_GROUPS: readonly { label: string; reports: readonly AnyReportDefinition[] }[] =
  [{ label: 'Membership', reports: [defineReport(memberDirectoryReport)] }]

export const ALL_REPORTS: readonly AnyReportDefinition[] = REPORT_GROUPS.flatMap((g) => g.reports)

export function findReport(id: string | undefined): AnyReportDefinition | undefined {
  return ALL_REPORTS.find((r) => r.id === id)
}

export const reportPath = (report: { id: string }) => `/admin/reports/${report.id}`
