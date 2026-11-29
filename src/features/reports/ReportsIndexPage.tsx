import { Link } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Card } from '@/components/ui/cards'
import { REPORT_GROUPS, reportPath } from './registry'

/** /admin/reports — every available report, grouped as in spec M8. */
export function ReportsIndexPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Reports" description="Filter, print and export reports as PDF or Excel." />
      {REPORT_GROUPS.map((group) => (
        <Card key={group.label} className="flex flex-col gap-3 p-4">
          <h2 className="text-lg font-semibold">{group.label}</h2>
          <ul className="flex flex-col gap-2" aria-label={`${group.label} reports`}>
            {group.reports.map((report) => (
              <li key={report.id} className="flex flex-col">
                <Link
                  to={reportPath(report)}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {report.title}
                </Link>
                <span className="text-sm text-muted-foreground">{report.description}</span>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  )
}
