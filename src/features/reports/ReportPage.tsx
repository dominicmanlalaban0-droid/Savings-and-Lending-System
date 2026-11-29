import { useMemo, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileDown, FileSpreadsheet, Play, Printer } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { PageHeader } from '@/app/pages'
import { ORG_NAME } from '@/app/layout/nav'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn, type SortValue } from '@/components/ui/data-table'
import { Input } from '@/components/ui/input'
import { useMembers } from '@/features/members/hooks'
import { loadClient } from '@/features/members/members'
import { useSettings } from '@/features/settings/useSettings'
import {
  DATE_PRESETS,
  buildReportDocument,
  exportFileStem,
  filterSummary,
  formatGeneratedAt,
  initialFilters,
  isNumericType,
  memberRequired,
  toCentavosBig,
  toExportCell,
  totalsCells,
  validateFilters,
  withPreset,
  ReportUserError,
  type AnyReportDefinition,
  type ChoiceFilter,
  type DatePreset,
  type GetClient,
  type ReportColumn,
  type ReportDocument,
  type ReportFilters,
  type StatusOption,
} from './framework'
import { findReport } from './registry'

export type ReportExporters = {
  pdf: (doc: ReportDocument) => Promise<Blob>
  excel: (doc: ReportDocument) => Promise<Blob>
  download: (blob: Blob, filename: string) => void
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** Exporter modules (and their heavy libraries) are dynamic imports → separate chunks. */
const DEFAULT_EXPORTERS: ReportExporters = {
  pdf: (doc) => import('./pdf').then((m) => m.exportPdf(doc)),
  excel: (doc) => import('./excel').then((m) => m.exportExcel(doc)),
  download: downloadBlob,
}

export const REPORT_LOAD_FAILED = 'Could not run the report.'
export const EXPORT_FAILED = 'Export failed. Please try again.'

const SELECT_CLASS =
  'flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm'

function sortValue(col: ReportColumn<unknown>, row: unknown): SortValue {
  const raw = col.value(row)
  if (raw === null || raw === undefined || raw === '') return null
  if (col.type === 'money') return toCentavosBig(raw)
  if (col.type === 'count') return BigInt(raw)
  return String(raw)
}

/** Year input value → integer year or null (no float parsing of money is involved). */
function toYear(value: string): number | null {
  return /^\d{4}$/.test(value.trim()) ? Number(value.trim()) : null
}

function YearInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: number | null | undefined
  onChange: (year: number | null) => void
}) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      <Input
        type="number"
        inputMode="numeric"
        min={2000}
        max={9999}
        step={1}
        className="w-28"
        value={value ?? ''}
        onChange={(e) => onChange(toYear(e.target.value))}
      />
    </label>
  )
}

function MemberPicker({
  getClient,
  value,
  onChange,
  required,
}: {
  getClient: GetClient
  value: string | null
  onChange: (id: string | null, label: string | null) => void
  required: boolean
}) {
  const members = useMembers(getClient)
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      Member
      <select
        className={SELECT_CLASS}
        value={value ?? ''}
        onChange={(e) => {
          const m = members.data?.find((x) => x.id === e.target.value)
          onChange(m ? m.id : null, m ? `${m.member_code} · ${m.full_name}` : null)
        }}
      >
        <option value="">{required ? 'Choose a member' : 'All members'}</option>
        {(members.data ?? []).map((m) => (
          <option key={m.id} value={m.id}>
            {m.member_code} · {m.full_name}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Single-choice drop-down; options are static or loaded once with the report's client. */
function ChoicePicker({
  reportId,
  choice,
  getClient,
  value,
  onChange,
}: {
  reportId: string
  choice: ChoiceFilter
  getClient: GetClient
  value: StatusOption | null
  onChange: (option: StatusOption | null) => void
}) {
  const loaded = useQuery({
    queryKey: ['reports', 'choices', reportId, choice.id],
    queryFn: () => (choice.loadOptions as NonNullable<ChoiceFilter['loadOptions']>)(getClient),
    enabled: choice.loadOptions !== undefined,
  })
  const options = choice.options ?? loaded.data ?? []
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {choice.label}
      <select
        className={SELECT_CLASS}
        value={value?.value ?? ''}
        onChange={(e) => onChange(options.find((o) => o.value === e.target.value) ?? null)}
      >
        <option value="">
          {choice.required ? `Choose a ${choice.label.toLowerCase()}` : (choice.allLabel ?? 'All')}
        </option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {loaded.isError ? (
        <span role="alert" className="text-xs text-destructive">
          Could not load the options.
        </span>
      ) : null}
    </label>
  )
}

function FiltersBar({
  definition,
  filters,
  onChange,
  onRun,
  error,
  running,
  getClient,
  now,
}: {
  definition: AnyReportDefinition
  filters: ReportFilters
  onChange: (f: ReportFilters) => void
  onRun: () => void
  error: string | null
  running: boolean
  getClient: GetClient
  now: () => Date
}) {
  const schema = definition.filters
  const submit = (e: FormEvent) => {
    e.preventDefault()
    onRun()
  }
  return (
    <Card className="p-4" data-print="hide">
      <form aria-label="Report filters" className="flex flex-col gap-4" onSubmit={submit}>
        <div className="flex flex-wrap items-end gap-4">
          {schema.dateRange ? (
            <>
              <label className="flex flex-col gap-1 text-sm font-medium">
                {schema.dateRange.label}
                <select
                  className={SELECT_CLASS}
                  value={filters.preset}
                  onChange={(e) =>
                    onChange(withPreset(filters, e.target.value as DatePreset, now()))
                  }
                >
                  {DATE_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                From
                <Input
                  type="date"
                  value={filters.from ?? ''}
                  onChange={(e) =>
                    onChange({ ...filters, preset: 'custom', from: e.target.value || null })
                  }
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                To
                <Input
                  type="date"
                  value={filters.to ?? ''}
                  onChange={(e) =>
                    onChange({ ...filters, preset: 'custom', to: e.target.value || null })
                  }
                />
              </label>
            </>
          ) : null}
          {schema.asOf ? (
            <label className="flex flex-col gap-1 text-sm font-medium">
              {schema.asOf.label}
              <Input
                type="date"
                value={filters.asOf ?? ''}
                onChange={(e) => onChange({ ...filters, asOf: e.target.value || null })}
              />
            </label>
          ) : null}
          {schema.year ? (
            <YearInput
              label={schema.year.label ?? 'Year'}
              value={filters.year}
              onChange={(year) => onChange({ ...filters, year })}
            />
          ) : null}
          {schema.yearRange ? (
            <>
              <YearInput
                label="From year"
                value={filters.yearFrom}
                onChange={(yearFrom) => onChange({ ...filters, yearFrom })}
              />
              <YearInput
                label="To year"
                value={filters.yearTo}
                onChange={(yearTo) => onChange({ ...filters, yearTo })}
              />
            </>
          ) : null}
          {schema.member ? (
            <MemberPicker
              required={memberRequired(schema)}
              getClient={getClient}
              value={filters.memberId}
              onChange={(memberId, memberLabel) => onChange({ ...filters, memberId, memberLabel })}
            />
          ) : null}
          {schema.status ? (
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-sm font-medium">
                {schema.status.label ?? 'Status'}
              </legend>
              <div className="flex flex-wrap gap-3">
                {schema.status.options.map((o) => (
                  <label key={o.value} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={filters.statuses.includes(o.value)}
                      onChange={(e) =>
                        onChange({
                          ...filters,
                          statuses: e.target.checked
                            ? [...filters.statuses, o.value]
                            : filters.statuses.filter((s) => s !== o.value),
                        })
                      }
                    />
                    {o.label}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {schema.toggle ? (
            <label className="flex items-center gap-1.5 self-center text-sm">
              <input
                type="checkbox"
                checked={filters.toggle ?? false}
                onChange={(e) => onChange({ ...filters, toggle: e.target.checked })}
              />
              {schema.toggle.label}
            </label>
          ) : null}
          {schema.loan ? (
            <label className="flex flex-col gap-1 text-sm font-medium">
              {schema.loan.label ?? 'Loan ID'}
              <Input
                className="w-36"
                placeholder="LN-000001"
                value={filters.loanCode ?? ''}
                onChange={(e) => onChange({ ...filters, loanCode: e.target.value || null })}
              />
            </label>
          ) : null}
          {(schema.choices ?? []).map((choice) => (
            <ChoicePicker
              key={choice.id}
              reportId={definition.id}
              choice={choice}
              getClient={getClient}
              value={filters.choices?.[choice.id] ?? null}
              onChange={(option) =>
                onChange({ ...filters, choices: { ...filters.choices, [choice.id]: option } })
              }
            />
          ))}
          <Button type="submit" disabled={running}>
            <Play aria-hidden="true" />
            Run
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </form>
    </Card>
  )
}

function ReportHeader({
  doc,
}: {
  doc: Pick<ReportDocument, 'orgName' | 'title' | 'generatedAt' | 'filterLines'>
}) {
  return (
    <div className="report-header flex flex-col gap-0.5 text-sm" data-testid="report-header">
      <p className="font-semibold">{doc.orgName}</p>
      <p className="text-base font-semibold">{doc.title}</p>
      <p className="text-muted-foreground">Generated {doc.generatedAt}</p>
      <ul className="text-muted-foreground" aria-label="Filters applied">
        {doc.filterLines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  )
}

/** Print-only full table (all rows, header repeated per page, page break between groups). */
function PrintTable({ doc }: { doc: ReportDocument }) {
  const align = (i: number) => (isNumericType(doc.columns[i]?.type ?? 'text') ? 'right' : 'left')
  return (
    <div className="report-print-only" aria-hidden="true" data-testid="print-table">
      {doc.groups.map((group, g) => (
        <section key={group.label ?? g} className="report-print-group">
          {group.label !== null ? <h2 className="font-semibold">{group.label}</h2> : null}
          <table className="report-print-table">
            <thead>
              <tr>
                {doc.columns.map((c, i) => (
                  <th key={c.id} style={{ textAlign: align(i) }}>
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {group.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, i) => (
                    <td key={i} style={{ textAlign: align(i) }}>
                      {cell.text}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {doc.totals && g === doc.groups.length - 1 ? (
              <tfoot>
                <tr>
                  {doc.totals.map((cell, i) => (
                    <td key={i} style={{ textAlign: align(i) }}>
                      {cell.text}
                    </td>
                  ))}
                </tr>
              </tfoot>
            ) : null}
          </table>
        </section>
      ))}
    </div>
  )
}

type Submitted = { filters: ReportFilters; run: number }

export function ReportPage({
  definition,
  getClient = loadClient,
  exporters = DEFAULT_EXPORTERS,
  now = () => new Date(),
  orgName,
}: {
  definition: AnyReportDefinition
  getClient?: GetClient
  exporters?: ReportExporters
  now?: () => Date
  orgName?: string
}) {
  const [filters, setFilters] = useState<ReportFilters>(() =>
    initialFilters(definition.filters, now()),
  )
  const [submitted, setSubmitted] = useState<Submitted | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState<'pdf' | 'excel' | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const settings = useSettings(getClient)
  const org = orgName ?? settings.data?.org_name ?? ORG_NAME

  const result = useQuery({
    queryKey: ['reports', definition.id, submitted],
    queryFn: async () => {
      const rows: unknown[] = await definition.fetch((submitted as Submitted).filters, getClient)
      return { rows, generatedAt: now() }
    },
    enabled: submitted !== null,
  })

  const run = () => {
    const invalid = validateFilters(filters, definition.filters)
    setError(invalid)
    if (invalid) return
    setSubmitted((prev) => ({ filters, run: (prev?.run ?? 0) + 1 }))
  }

  const columns = useMemo<DataTableColumn<unknown>[]>(
    () =>
      (definition.columns as ReportColumn<unknown>[]).map((col) => ({
        id: col.id,
        header: col.header,
        accessor: (row) => sortValue(col, row),
        cell: (row) => toExportCell(col.type, col.value(row)).text,
        sortable: true,
        align: isNumericType(col.type) ? 'right' : 'left',
      })),
    [definition],
  )

  const data = result.data
  const doc = useMemo(
    () =>
      data && submitted
        ? buildReportDocument(definition, data.rows, {
            orgName: org,
            filters: submitted.filters,
            generatedAt: data.generatedAt,
          })
        : null,
    [data, submitted, definition, org],
  )
  const totals = useMemo(
    () => (data ? totalsCells(definition, data.rows) : null),
    [data, definition],
  )

  const doExport = async (kind: 'pdf' | 'excel') => {
    if (!doc || !data) return
    setExporting(kind)
    setExportError(null)
    try {
      const blob = await exporters[kind](doc)
      const ext = kind === 'pdf' ? 'pdf' : 'xlsx'
      exporters.download(blob, `${exportFileStem(definition, data.generatedAt)}.${ext}`)
    } catch {
      setExportError(EXPORT_FAILED)
    } finally {
      setExporting(null)
    }
  }

  return (
    <div className="flex flex-col gap-6" data-report-page={definition.id}>
      <div data-print="hide" className="flex flex-col gap-2">
        <Link to="/admin/reports" className="text-sm text-muted-foreground hover:underline">
          ← All reports
        </Link>
        <PageHeader title={definition.title} description={definition.description} />
        {definition.notice ? (
          <p role="note" className="rounded-md border border-dashed px-3 py-2 text-sm font-medium">
            {definition.notice}
          </p>
        ) : null}
      </div>
      <FiltersBar
        definition={definition}
        filters={filters}
        onChange={setFilters}
        onRun={run}
        error={error}
        running={result.isFetching}
        getClient={getClient}
        now={now}
      />

      {submitted === null ? (
        <p className="text-sm text-muted-foreground" data-print="hide">
          Choose filters and select Run to generate the report.
        </p>
      ) : result.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {result.error instanceof ReportUserError ? result.error.message : REPORT_LOAD_FAILED}
        </p>
      ) : (
        <section aria-label="Report results" className="flex flex-col gap-4">
          {doc ? (
            <ReportHeader doc={doc} />
          ) : (
            <ReportHeader
              doc={{
                orgName: org,
                title: definition.title,
                generatedAt: formatGeneratedAt(now()),
                filterLines: filterSummary(definition, submitted.filters),
              }}
            />
          )}
          <div className="flex flex-wrap gap-2" data-print="hide">
            <Button type="button" variant="outline" disabled={!doc} onClick={() => window.print()}>
              <Printer aria-hidden="true" />
              Print
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!doc || exporting !== null}
              onClick={() => void doExport('pdf')}
            >
              <FileDown aria-hidden="true" />
              {exporting === 'pdf' ? 'Exporting PDF…' : 'Export PDF'}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!doc || exporting !== null}
              onClick={() => void doExport('excel')}
            >
              <FileSpreadsheet aria-hidden="true" />
              {exporting === 'excel' ? 'Exporting Excel…' : 'Export Excel'}
            </Button>
          </div>
          {exportError ? (
            <p role="alert" className="text-sm text-destructive" data-print="hide">
              {exportError}
            </p>
          ) : null}
          <div data-print="hide" className="flex flex-col gap-3">
            <DataTable
              data={data?.rows ?? []}
              columns={columns}
              getRowId={(row) => definition.getRowId(row)}
              caption={definition.title}
              loading={result.isPending}
              initialPageSize={25}
              pageSizeOptions={[25, 50, 100]}
            />
            {totals ? (
              <dl
                aria-label="Totals"
                className="flex flex-wrap gap-x-6 gap-y-1 rounded-xl border bg-card px-3 py-2.5 text-sm font-semibold"
              >
                {totals.map((cell, i) =>
                  cell.text === '' ? null : i === 0 && cell.type === 'text' ? (
                    <div key={i}>
                      <dt className="sr-only">Totals</dt>
                      <dd>{cell.text}</dd>
                    </div>
                  ) : (
                    <div key={i} className="flex gap-2">
                      <dt className="text-muted-foreground">{definition.columns[i]?.header}</dt>
                      <dd>{cell.text}</dd>
                    </div>
                  ),
                )}
              </dl>
            ) : null}
          </div>
          {doc ? <PrintTable doc={doc} /> : null}
        </section>
      )}
    </div>
  )
}

/** /admin/reports/:reportId */
export function ReportRoutePage() {
  const { reportId } = useParams()
  const definition = findReport(reportId)
  if (!definition) {
    return (
      <div className="flex flex-col gap-3">
        <PageHeader title="Report not found" />
        <Link to="/admin/reports" className="text-sm underline">
          Back to reports
        </Link>
      </div>
    )
  }
  return <ReportPage key={definition.id} definition={definition} />
}
