/**
 * S34 · Report framework (spec §4 M8): report definitions, filter model, exact cell formatting,
 * bigint totals and the export-neutral `ReportDocument` that the PDF / Excel builders consume.
 *
 * Money rules (AGENTS.md): money cells are bigint centavos (or exact decimal strings parsed
 * without floats). Totals are summed with bigint. Screen rendering uses `formatPHP`; exports
 * receive exact decimal strings ("1234.56") only.
 */
import {
  addDays,
  addMonths,
  daysInMonth,
  formatISODate,
  parseISODate,
  todayInManila,
  type ISODate,
} from '@/lib/dates'
import { centavos, formatPHP, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'

export type GetClient = () => Promise<TypedSupabaseClient>

/* ------------------------------------------------------------------------------------------ */
/* Definitions                                                                                 */
/* ------------------------------------------------------------------------------------------ */

export type ReportColumnType = 'text' | 'date' | 'money' | 'count' | 'percent'

/**
 * Raw cell values by column type:
 * - text: string · date: ISO 'YYYY-MM-DD' · money: bigint centavos or exact decimal peso string
 * - count: bigint or safe integer · percent: exact decimal string (e.g. "12.50" = 12.50%)
 */
export type ReportCellValue = string | bigint | number | null | undefined

export type ReportColumn<Row> = {
  id: string
  header: string
  type: ReportColumnType
  value: (row: Row) => ReportCellValue
  /** Sum this money/count column into the totals row (bigint). */
  total?: boolean
}

export type StatusOption = { value: string; label: string }

/**
 * A single-choice drop-down filter (e.g. transaction type, fund location, profit period).
 * Options are static or loaded with the report's client; no selection means "all" unless
 * `required`.
 */
export type ChoiceFilter = {
  id: string
  label: string
  options?: readonly StatusOption[]
  loadOptions?: (getClient: GetClient) => Promise<StatusOption[]>
  required?: boolean
  /** Label of the empty choice (default "All"). */
  allLabel?: string
}

/** Which filters a report offers. */
export type ReportFilterSchema = {
  /** Date range filter; `label` names the date being filtered (e.g. "Date joined"). */
  dateRange?: { label: string }
  /** Single "as of" date (inclusive); empty = everything posted to date. */
  asOf?: { label: string }
  /** Single calendar year (defaults to the current Manila year). */
  year?: { label?: string }
  /** Inclusive year range (defaults to the current Manila year for both ends). */
  yearRange?: { label?: string }
  /** Member picker (single member or all); `{ required: true }` demands one member. */
  member?: boolean | { required: true }
  /** Status multi-select. No selection means "all". */
  status?: { label?: string; options: readonly StatusOption[] }
  /** One boolean option (e.g. "Per-member breakdown"). */
  toggle?: { label: string }
  /** Optional single-loan filter by loan ID (e.g. "LN-000001"); empty = all loans. */
  loan?: { label?: string }
  /** Extra single-choice drop-downs (S37). */
  choices?: readonly ChoiceFilter[]
}

export const memberRequired = (schema: ReportFilterSchema) =>
  typeof schema.member === 'object' && schema.member.required

export type ReportTotals<Row> = {
  /** Shown in the first column of the totals row. */
  label: string | ((rows: readonly Row[]) => string)
}

export type ReportDefinition<Row> = {
  id: string
  title: string
  description: string
  columns: readonly ReportColumn<Row>[]
  filters: ReportFilterSchema
  fetch: (filters: ReportFilters, getClient: GetClient) => Promise<Row[]>
  getRowId: (row: Row) => string
  totals?: ReportTotals<Row>
  /** Optional grouping: each group starts on a new page in print and PDF. */
  groupBy?: (row: Row) => string
  /** Prominent note shown in the header and every export (e.g. "not counted in totals"). */
  notice?: string
  /** Multi-section report: Excel writes one sheet per group (S37 Annual Financial Report). */
  sheetPerGroup?: boolean
}

/** Type-erased definition for registries / pages (rows are opaque `unknown`). */
export type AnyReportDefinition = ReportDefinition<unknown>

/**
 * Erases a typed definition's row type. Sound because the erased definition only ever receives
 * rows produced by its own `fetch`, so every `(row: Row) => …` callback still gets a `Row`.
 */
export function defineReport<Row>(def: ReportDefinition<Row>): AnyReportDefinition {
  return def as unknown as AnyReportDefinition
}

/* ------------------------------------------------------------------------------------------ */
/* Filters                                                                                     */
/* ------------------------------------------------------------------------------------------ */

export type DatePreset =
  | 'all'
  | 'this_month'
  | 'last_month'
  | 'this_quarter'
  | 'last_quarter'
  | 'this_year'
  | 'last_year'
  | 'custom'

export const DATE_PRESETS: readonly { value: DatePreset; label: string }[] = [
  { value: 'all', label: 'All dates' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'this_quarter', label: 'This quarter' },
  { value: 'last_quarter', label: 'Last quarter' },
  { value: 'this_year', label: 'This year' },
  { value: 'last_year', label: 'Last year' },
  { value: 'custom', label: 'Custom range' },
]

export type ReportFilters = {
  preset: DatePreset
  /** Inclusive ISO dates; null = open-ended. */
  from: ISODate | null
  to: ISODate | null
  memberId: string | null
  /** Display label of the chosen member (for the filter summary). */
  memberLabel?: string | null
  statuses: readonly string[]
  /** Inclusive as-of date; null = everything posted to date. */
  asOf?: ISODate | null
  year?: number | null
  yearFrom?: number | null
  yearTo?: number | null
  toggle?: boolean
  /** Loan ID filter as typed (trimmed / upper-cased by `normalizeLoanCode`); null = all. */
  loanCode?: string | null
  /** Chosen option per `ChoiceFilter.id` (value + display label); null/absent = all. */
  choices?: Readonly<Record<string, StatusOption | null>>
}

/** The chosen value of a choice filter, or null for "all". */
export const choiceValue = (filters: ReportFilters, id: string): string | null =>
  filters.choices?.[id]?.value ?? null

export const EMPTY_FILTERS: ReportFilters = {
  preset: 'all',
  from: null,
  to: null,
  memberId: null,
  memberLabel: null,
  statuses: [],
}

/** Starting filters for a report: year filters default to the current Manila year. */
export function initialFilters(schema: ReportFilterSchema, now: Date = new Date()): ReportFilters {
  const year = parseISODate(todayInManila(now)).year
  return {
    ...EMPTY_FILTERS,
    ...(schema.asOf ? { asOf: null } : {}),
    ...(schema.year ? { year } : {}),
    ...(schema.yearRange ? { yearFrom: year, yearTo: year } : {}),
    ...(schema.toggle ? { toggle: false } : {}),
    ...(schema.loan ? { loanCode: null } : {}),
    ...(schema.choices
      ? { choices: Object.fromEntries(schema.choices.map((c) => [c.id, null] as const)) }
      : {}),
  }
}

const LOAN_CODE = /^LN-\d{6}$/

/** "ln-000001 " → "LN-000001"; empty → null. */
export function normalizeLoanCode(input: string | null | undefined): string | null {
  const code = (input ?? '').trim().toUpperCase()
  return code === '' ? null : code
}

export const LOAN_CODE_INVALID = 'Enter a loan ID like LN-000001 (or leave it empty for all loans).'

const isYear = (y: number | null | undefined): y is number =>
  typeof y === 'number' && Number.isInteger(y) && y >= 2000 && y <= 9999

function lastDayOfMonth(year: number, month: number): ISODate {
  return formatISODate({ year, month, day: daysInMonth(year, month) })
}

function monthRange(year: number, month: number, months: number) {
  const from = formatISODate({ year, month, day: 1 })
  const end = parseISODate(addMonths(from, months - 1))
  return { from, to: lastDayOfMonth(end.year, end.month) }
}

/** Inclusive range for a preset relative to `today` (Manila calendar date). */
export function presetRange(
  preset: Exclude<DatePreset, 'custom'>,
  today: ISODate,
): { from: ISODate | null; to: ISODate | null } {
  const { year, month } = parseISODate(today)
  const quarterStart = month - ((month - 1) % 3)
  switch (preset) {
    case 'all':
      return { from: null, to: null }
    case 'this_month':
      return monthRange(year, month, 1)
    case 'last_month':
      return month === 1 ? monthRange(year - 1, 12, 1) : monthRange(year, month - 1, 1)
    case 'this_quarter':
      return monthRange(year, quarterStart, 3)
    case 'last_quarter':
      return quarterStart === 1
        ? monthRange(year - 1, 10, 3)
        : monthRange(year, quarterStart - 3, 3)
    case 'this_year':
      return monthRange(year, 1, 12)
    case 'last_year':
      return monthRange(year - 1, 1, 12)
  }
}

/** Applies a preset (custom keeps the given dates). */
export function withPreset(
  filters: ReportFilters,
  preset: DatePreset,
  now: Date = new Date(),
): ReportFilters {
  if (preset === 'custom') return { ...filters, preset }
  return { ...filters, preset, ...presetRange(preset, todayInManila(now)) }
}

/** A fetch error whose message is safe and useful to show as-is (e.g. an invalid as-of date). */
export class ReportUserError extends Error {
  override name = 'ReportUserError'
}

export const MEMBER_REQUIRED = 'Choose a member for this report.'

export function validateFilters(
  filters: ReportFilters,
  schema: ReportFilterSchema = {},
): string | null {
  if (filters.from && filters.to && filters.from > filters.to) {
    return 'The start date must be on or before the end date.'
  }
  if (schema.year && !isYear(filters.year)) return 'Enter a year (2000–9999).'
  if (schema.yearRange) {
    if (!isYear(filters.yearFrom) || !isYear(filters.yearTo)) return 'Enter both years (2000–9999).'
    if (filters.yearFrom > filters.yearTo)
      return 'The start year must be on or before the end year.'
  }
  if (memberRequired(schema) && !filters.memberId) return MEMBER_REQUIRED
  if (schema.loan) {
    const code = normalizeLoanCode(filters.loanCode)
    if (code !== null && !LOAN_CODE.test(code)) return LOAN_CODE_INVALID
  }
  for (const choice of schema.choices ?? []) {
    if (choice.required && !choiceValue(filters, choice.id)) {
      return `Choose a ${choice.label.toLowerCase()} for this report.`
    }
  }
  return null
}

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' })
/** Calendar date 'YYYY-MM-DD' → "Jan 15, 2026" without shifting the day. */
export function formatReportDate(iso: string): string {
  return dateFormat.format(new Date(`${iso}T00:00:00Z`))
}

const timestampFormat = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Manila',
})
export function formatGeneratedAt(at: Date): string {
  return `${timestampFormat.format(at)} (Manila)`
}

/** Human-readable filter lines for report headers (screen, print, PDF, Excel). */
export function filterSummary<Row>(def: ReportDefinition<Row>, filters: ReportFilters): string[] {
  const lines: string[] = []
  const schema = def.filters
  if (schema.dateRange) {
    const preset = DATE_PRESETS.find((p) => p.value === filters.preset)?.label ?? 'Custom range'
    let range: string
    if (!filters.from && !filters.to) range = 'All dates'
    else if (filters.from && filters.to)
      range = `${formatReportDate(filters.from)} – ${formatReportDate(filters.to)}`
    else if (filters.from) range = `From ${formatReportDate(filters.from)}`
    else range = `Until ${formatReportDate(filters.to as string)}`
    const suffix = filters.preset !== 'all' && filters.preset !== 'custom' ? ` (${preset})` : ''
    lines.push(`${schema.dateRange.label}: ${range}${suffix}`)
  }
  if (schema.asOf) {
    lines.push(
      `${schema.asOf.label}: ${filters.asOf ? formatReportDate(filters.asOf) : 'Latest (everything posted to date)'}`,
    )
  }
  if (schema.year) lines.push(`${schema.year.label ?? 'Year'}: ${filters.year ?? '—'}`)
  if (schema.yearRange) {
    lines.push(
      `${schema.yearRange.label ?? 'Years'}: ${filters.yearFrom ?? '—'} – ${filters.yearTo ?? '—'}`,
    )
  }
  if (schema.member) {
    lines.push(
      `Member: ${filters.memberId ? (filters.memberLabel ?? filters.memberId) : 'All members'}`,
    )
  }
  if (schema.status) {
    const label = schema.status.label ?? 'Status'
    const chosen = schema.status.options.filter((o) => filters.statuses.includes(o.value))
    lines.push(`${label}: ${chosen.length === 0 ? 'All' : chosen.map((o) => o.label).join(', ')}`)
  }
  if (schema.toggle) lines.push(`${schema.toggle.label}: ${filters.toggle ? 'Yes' : 'No'}`)
  if (schema.loan) {
    lines.push(
      `${schema.loan.label ?? 'Loan ID'}: ${normalizeLoanCode(filters.loanCode) ?? 'All loans'}`,
    )
  }
  for (const choice of schema.choices ?? []) {
    lines.push(
      `${choice.label}: ${filters.choices?.[choice.id]?.label ?? choice.allLabel ?? 'All'}`,
    )
  }
  if (def.notice) lines.push(`Note: ${def.notice}`)
  return lines
}

/* ------------------------------------------------------------------------------------------ */
/* Exact values                                                                                */
/* ------------------------------------------------------------------------------------------ */

const DECIMAL_PESOS = /^(-)?(\d+)(?:\.(\d{1,2}))?$/

/** Money cell → exact bigint centavos (no float). Strings must be plain decimals ("-12.5"). */
export function toCentavosBig(value: bigint | number | string): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') return BigInt(centavos(value))
  const m = DECIMAL_PESOS.exec(value.trim())
  if (!m) throw new RangeError(`Invalid money value: "${value}"`)
  const [, sign, whole = '0', frac = ''] = m
  const mag = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'))
  return sign ? -mag : mag
}

/** Exact decimal string with two decimals, e.g. 123456n → "1234.56", -5n → "-0.05". */
export function centavosToDecimal(value: bigint): string {
  const neg = value < 0n
  const abs = neg ? -value : value
  return `${neg ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`
}

/** Exact grouped decimal for exports without a currency glyph, e.g. "-1,234.56". */
export function groupDecimal(decimal: string): string {
  const [int = '0', frac] = decimal.split('.')
  const neg = int.startsWith('-')
  const digits = neg ? int.slice(1) : int
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${neg ? '-' : ''}${grouped}${frac === undefined ? '' : `.${frac}`}`
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

/** bigint centavos → "₱1,234.56" through `formatPHP` (range-checked, exact). */
export function formatMoneyBig(value: bigint): string {
  if (value > MAX_SAFE || value < -MAX_SAFE) return `₱${groupDecimal(centavosToDecimal(value))}`
  return formatPHP(Number(value) as Centavos)
}

function toCountBig(value: bigint | number | string): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new RangeError(`Invalid count: ${value}`)
    return BigInt(value)
  }
  if (!/^-?\d+$/.test(value.trim())) throw new RangeError(`Invalid count: "${value}"`)
  return BigInt(value.trim())
}

/** One cell in export-neutral form: display text plus the exact machine value. */
export type ExportCell = {
  type: ReportColumnType
  /** Screen/PDF display text. */
  text: string
  /** Exact value: money "1234.56", count "12", percent "12.50", date "2026-01-15", text. */
  exact: string | null
}

export function toExportCell(type: ReportColumnType, raw: ReportCellValue): ExportCell {
  if (raw === null || raw === undefined || raw === '') return { type, text: '—', exact: null }
  switch (type) {
    case 'money': {
      const big = toCentavosBig(raw)
      return { type, text: formatMoneyBig(big), exact: centavosToDecimal(big) }
    }
    case 'count': {
      const big = toCountBig(raw)
      return { type, text: groupDecimal(big.toString()), exact: big.toString() }
    }
    case 'percent': {
      const s = String(raw).trim()
      if (!/^-?\d+(\.\d+)?$/.test(s)) throw new RangeError(`Invalid percent: "${s}"`)
      return { type, text: `${s}%`, exact: s }
    }
    case 'date': {
      const s = String(raw)
      return { type, text: formatReportDate(s.slice(0, 10)), exact: s.slice(0, 10) }
    }
    case 'text':
      return { type, text: String(raw), exact: String(raw) }
  }
}

/** Bigint sums of every `total: true` money/count column. */
export function computeTotals<Row>(
  def: ReportDefinition<Row>,
  rows: readonly Row[],
): Record<string, bigint> {
  const sums: Record<string, bigint> = {}
  for (const col of def.columns) {
    if (!col.total || (col.type !== 'money' && col.type !== 'count')) continue
    let acc = 0n
    for (const row of rows) {
      const v = col.value(row)
      if (v === null || v === undefined || v === '') continue
      acc += col.type === 'money' ? toCentavosBig(v) : toCountBig(v)
    }
    sums[col.id] = acc
  }
  return sums
}

/** Totals row as export cells (first column carries the label), or null without totals. */
export function totalsCells<Row>(
  def: ReportDefinition<Row>,
  rows: readonly Row[],
): ExportCell[] | null {
  if (!def.totals) return null
  const sums = computeTotals(def, rows)
  const label = typeof def.totals.label === 'function' ? def.totals.label(rows) : def.totals.label
  return def.columns.map((col, i) => {
    const sum = sums[col.id]
    if (sum !== undefined) return toExportCell(col.type, sum)
    if (i === 0) return { type: 'text', text: label, exact: label }
    return { type: col.type, text: '', exact: null }
  })
}

/* ------------------------------------------------------------------------------------------ */
/* Export-neutral document                                                                     */
/* ------------------------------------------------------------------------------------------ */

export type ReportDocument = {
  orgName: string
  title: string
  description: string
  generatedAt: string
  filterLines: string[]
  columns: { id: string; header: string; type: ReportColumnType }[]
  groups: { label: string | null; rows: ExportCell[][] }[]
  totals: ExportCell[] | null
  /** Excel: one sheet per group. */
  sheetPerGroup?: boolean
}

export function buildReportDocument<Row>(
  def: ReportDefinition<Row>,
  rows: readonly Row[],
  ctx: { orgName: string; filters: ReportFilters; generatedAt: Date },
): ReportDocument {
  const toCells = (row: Row) => def.columns.map((c) => toExportCell(c.type, c.value(row)))
  let groups: ReportDocument['groups']
  if (def.groupBy) {
    const map = new Map<string, ExportCell[][]>()
    for (const row of rows) {
      const key = def.groupBy(row)
      const list = map.get(key) ?? []
      list.push(toCells(row))
      map.set(key, list)
    }
    groups = [...map].map(([label, groupRows]) => ({ label, rows: groupRows }))
  } else {
    groups = [{ label: null, rows: rows.map(toCells) }]
  }
  return {
    orgName: ctx.orgName,
    title: def.title,
    description: def.description,
    generatedAt: formatGeneratedAt(ctx.generatedAt),
    filterLines: filterSummary(def, ctx.filters),
    columns: def.columns.map((c) => ({ id: c.id, header: c.header, type: c.type })),
    groups,
    totals: totalsCells(def, rows),
    ...(def.sheetPerGroup ? { sheetPerGroup: true } : {}),
  }
}

export const isNumericType = (t: ReportColumnType) =>
  t === 'money' || t === 'count' || t === 'percent'

/** File name stem, e.g. "member-directory-2026-11-29". */
export function exportFileStem(def: { id: string }, generatedAt: Date): string {
  return `${def.id}-${todayInManila(generatedAt)}`
}

/* ------------------------------------------------------------------------------------------ */
/* Data helpers                                                                                */
/* ------------------------------------------------------------------------------------------ */

/** PostgREST caps a response (`max_rows` = 1000); reports read every row page by page. */
export const REPORT_PAGE_SIZE = 1000

type PageResult = { data: unknown[] | null; error: { message: string } | null }

/**
 * Reads all rows of an ordered query: `page(from, to)` must apply `.range(from, to)` to a query
 * with a deterministic `.order(...)`. Stops at the first short page.
 */
export async function fetchAllPages<T>(
  page: (from: number, to: number) => PromiseLike<PageResult>,
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += REPORT_PAGE_SIZE) {
    const { data, error } = await page(from, from + REPORT_PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < REPORT_PAGE_SIZE) return out
  }
}

/** Timestamp → its Asia/Manila calendar date ('YYYY-MM-DD'). */
export const manilaDateOf = (timestamp: string): ISODate => todayInManila(new Date(timestamp))

/** Inclusive Manila date range → timestamptz bounds (`gte` from, `lt` the day after `to`). */
export function manilaTimestampBounds(from: ISODate | null, to: ISODate | null) {
  return {
    gte: from ? `${from}T00:00:00+08:00` : null,
    lt: to ? `${addDays(to, 1)}T00:00:00+08:00` : null,
  }
}
