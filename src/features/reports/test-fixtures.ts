/** Fake report definition + rows shared by the report framework tests. */
import type { ReportDefinition } from './framework'

export type FakeRow = {
  id: string
  member: string
  branch: string
  amount: string
  n: number
  pct: string
}

export const sampleReport: ReportDefinition<FakeRow> = {
  id: 'fake-sample',
  title: 'Fake Sample',
  description: 'Fake rows for tests.',
  columns: [
    { id: 'member', header: 'Member', type: 'text', value: (r) => r.member },
    { id: 'amount', header: 'Amount', type: 'money', value: (r) => r.amount, total: true },
    { id: 'n', header: 'Count', type: 'count', value: (r) => r.n, total: true },
    { id: 'pct', header: 'Share', type: 'percent', value: (r) => r.pct },
  ],
  filters: {
    dateRange: { label: 'Date' },
    member: true,
    status: {
      options: [
        { value: 'verified', label: 'Verified' },
        { value: 'pending', label: 'Pending' },
      ],
    },
  },
  fetch: async () => [],
  getRowId: (r) => r.id,
  totals: { label: 'Total' },
}

export const ROWS: FakeRow[] = [
  { id: '1', member: 'Fake Ana', branch: 'A', amount: '0.10', n: 1, pct: '33.33' },
  { id: '2', member: 'Fake Ben', branch: 'B', amount: '0.20', n: 2, pct: '33.33' },
  { id: '3', member: 'Fake Carlo', branch: 'A', amount: '1234567.89', n: 3, pct: '33.34' },
]
