/**
 * Excel (.xlsx) exporter. `exceljs` is imported dynamically (own chunk, loaded on export only).
 * Money cells come from exact decimal strings via `buildWorkbookModel` — see `exactNumberCell`
 * for the precision argument. Multi-section reports get one sheet per section (S37).
 */
import { buildWorkbookSheets, XLSX_MIME, type WorkbookModel, type XlsxCell } from './export-model'
import type { ReportDocument } from './framework'

type ExcelCell = { value: unknown; numFmt: string; font: { bold?: boolean } }

function writeCell(target: ExcelCell, cell: XlsxCell) {
  if (cell.kind === 'empty') return
  target.value = cell.value
  if (cell.kind !== 'text') target.numFmt = cell.numFmt
  if (cell.bold) target.font = { bold: true }
}

export async function renderWorkbook(
  models: WorkbookModel | readonly WorkbookModel[],
): Promise<Blob> {
  const mod = await import('exceljs')
  const ExcelJS = (mod as unknown as { default?: typeof mod }).default ?? mod
  const workbook = new ExcelJS.Workbook()

  const list: readonly WorkbookModel[] = 'sheetName' in models ? [models] : models
  for (const model of list) {
    const sheet = workbook.addWorksheet(model.sheetName)
    model.headerRows.forEach((text, i) => {
      const row = sheet.addRow([text])
      if (i < 2) row.font = { bold: true, size: i === 1 ? 14 : 11 }
    })
    sheet.addRow([])
    const headerRow = sheet.addRow(model.columnHeaders)
    headerRow.font = { bold: true }
    const headerRowNumber = headerRow.number

    for (const cells of [...model.rows, ...(model.totals ? [model.totals] : [])]) {
      const row = sheet.addRow([])
      cells.forEach((cell, i) => writeCell(row.getCell(i + 1) as unknown as ExcelCell, cell))
    }
    model.columnWidths.forEach((width, i) => {
      sheet.getColumn(i + 1).width = width
    })
    sheet.views = [{ state: 'frozen', ySplit: headerRowNumber }]
  }

  const buffer = await workbook.xlsx.writeBuffer()
  return new Blob([buffer as ArrayBuffer], { type: XLSX_MIME })
}

export function exportExcel(report: ReportDocument): Promise<Blob> {
  return renderWorkbook(buildWorkbookSheets(report))
}
