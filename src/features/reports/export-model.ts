/**
 * Pure model builders for the PDF and Excel exporters (no heavy libraries imported here, so
 * these are unit-testable and stay in the main bundle at negligible cost).
 */
import { groupDecimal, isNumericType, type ExportCell, type ReportDocument } from './framework'

/* ------------------------------------------------------------------------------------------ */
/* PDF                                                                                         */
/* ------------------------------------------------------------------------------------------ */

export type PdfModel = {
  title: string
  /** Header lines under the title: org name, filters, generated-at. */
  headerLines: string[]
  /** Running header on every page. */
  runningHeader: string
  head: string[]
  groups: { title: string | null; body: string[][] }[]
  foot: string[] | null
  /** Column indexes rendered right-aligned (money/count/percent). */
  rightAligned: number[]
}

/**
 * The PDF standard fonts have no peso glyph, so money is written as the exact grouped decimal
 * ("1,234.56") under a "(PHP)" header — never re-derived from a float.
 */
function pdfText(cell: ExportCell): string {
  if (cell.exact === null) return cell.text
  if (cell.type === 'money') return groupDecimal(cell.exact)
  return cell.text
}

export function buildPdfModel(doc: ReportDocument): PdfModel {
  return {
    title: doc.title,
    headerLines: [doc.orgName, ...doc.filterLines, `Generated: ${doc.generatedAt}`],
    runningHeader: `${doc.orgName} · ${doc.title}`,
    head: doc.columns.map((c) => (c.type === 'money' ? `${c.header} (PHP)` : c.header)),
    groups: doc.groups.map((g) => ({ title: g.label, body: g.rows.map((r) => r.map(pdfText)) })),
    foot: doc.totals ? doc.totals.map(pdfText) : null,
    rightAligned: doc.columns.flatMap((c, i) => (isNumericType(c.type) ? [i] : [])),
  }
}

export const pageLabel = (page: number, total: number) => `Page ${page} of ${total}`

/* ------------------------------------------------------------------------------------------ */
/* Excel                                                                                       */
/* ------------------------------------------------------------------------------------------ */

export const MONEY_FORMAT = '#,##0.00'
export const COUNT_FORMAT = '#,##0'
export const PERCENT_FORMAT = '0.00"%"'
export const DATE_FORMAT = 'yyyy-mm-dd'

export type XlsxCell =
  | { kind: 'text'; value: string; bold?: boolean }
  | { kind: 'number'; value: number; numFmt: string; bold?: boolean }
  | { kind: 'date'; value: Date; numFmt: string; bold?: boolean }
  | { kind: 'empty' }

/**
 * Excel stores numbers as IEEE-754 doubles and displays 15 significant digits. A decimal string
 * with at most 15 significant digits converts to the nearest double and back to the SAME decimal
 * (doubles carry 15.95 decimal digits), so writing `Number("1234.56")` is exact at 2 dp — this is
 * a parse of the exact string, not arithmetic. numeric(14,2) (≤ 14 digits, i.e. < 1e14 centavos)
 * always qualifies. Anything longer is written as TEXT so no digit is ever silently changed.
 */
export const EXCEL_MAX_SIGNIFICANT_DIGITS = 15

export function exactNumberCell(exact: string, numFmt: string, bold?: boolean): XlsxCell {
  const digits = exact
    .replace(/^-/, '')
    .replace('.', '')
    .replace(/^0+(?=\d)/, '')
  if (digits.length <= EXCEL_MAX_SIGNIFICANT_DIGITS) {
    const value = Number(exact)
    const decimals = exact.includes('.') ? (exact.split('.')[1] ?? '').length : 0
    // Belt and braces: the double must print back as the identical decimal string.
    if (Number.isFinite(value) && value.toFixed(decimals) === exact) {
      return { kind: 'number', value, numFmt, bold }
    }
  }
  return { kind: 'text', value: exact, bold }
}

function xlsxCell(cell: ExportCell, bold?: boolean): XlsxCell {
  if (cell.exact === null)
    return cell.text ? { kind: 'text', value: cell.text, bold } : { kind: 'empty' }
  switch (cell.type) {
    case 'money':
      return exactNumberCell(cell.exact, MONEY_FORMAT, bold)
    case 'count':
      return exactNumberCell(cell.exact, COUNT_FORMAT, bold)
    case 'percent':
      return exactNumberCell(cell.exact, PERCENT_FORMAT, bold)
    case 'date': {
      const [y, m, d] = cell.exact.split('-').map((p) => Number.parseInt(p, 10))
      return {
        kind: 'date',
        value: new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)),
        numFmt: DATE_FORMAT,
        bold,
      }
    }
    case 'text':
      return { kind: 'text', value: cell.exact, bold }
  }
}

export type WorkbookModel = {
  sheetName: string
  /** Title block rows (column A). */
  headerRows: string[]
  columnHeaders: string[]
  columnWidths: number[]
  /** Data rows; a group label is a single bold text row. */
  rows: XlsxCell[][]
  totals: XlsxCell[] | null
}

/** Excel sheet names: ≤ 31 chars, none of : \ / ? * [ ]. */
export function sheetName(title: string): string {
  return (
    title
      .replace(/[:\\/?*[\]]/g, ' ')
      .slice(0, 31)
      .trim() || 'Report'
  )
}

export function buildWorkbookModel(doc: ReportDocument): WorkbookModel {
  const rows: XlsxCell[][] = []
  for (const group of doc.groups) {
    if (group.label !== null) rows.push([{ kind: 'text', value: group.label, bold: true }])
    for (const row of group.rows) rows.push(row.map((c) => xlsxCell(c)))
  }
  return {
    sheetName: sheetName(doc.title),
    headerRows: [doc.orgName, doc.title, ...doc.filterLines, `Generated: ${doc.generatedAt}`],
    columnHeaders: doc.columns.map((c) => (c.type === 'money' ? `${c.header} (PHP)` : c.header)),
    columnWidths: doc.columns.map((c) =>
      Math.min(40, Math.max(12, c.header.length + 4, c.type === 'text' ? 18 : 0)),
    ),
    rows,
    totals: doc.totals ? doc.totals.map((c) => xlsxCell(c, true)) : null,
  }
}

/**
 * The workbook's sheets: one sheet normally; with `sheetPerGroup` (multi-section reports) one
 * sheet per group, each with the full title block and named after its section (unique, ≤ 31
 * chars). The totals row (if any) goes on the last sheet only.
 */
export function buildWorkbookSheets(doc: ReportDocument): WorkbookModel[] {
  if (!doc.sheetPerGroup || doc.groups.length === 0) return [buildWorkbookModel(doc)]
  const used = new Set<string>()
  return doc.groups.map((group, i) => {
    const last = i === doc.groups.length - 1
    const model = buildWorkbookModel({
      ...doc,
      groups: [{ label: null, rows: group.rows }],
      totals: last ? doc.totals : null,
    })
    const base = sheetName(group.label ?? `Section ${i + 1}`)
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`
      name = `${base.slice(0, 31 - suffix.length)}${suffix}`
    }
    used.add(name.toLowerCase())
    return {
      ...model,
      sheetName: name,
      headerRows: [
        ...model.headerRows.slice(0, 2),
        group.label ?? '',
        ...model.headerRows.slice(2),
      ],
    }
  })
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
