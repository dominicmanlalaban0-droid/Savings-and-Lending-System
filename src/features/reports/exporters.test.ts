import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  COUNT_FORMAT,
  DATE_FORMAT,
  MONEY_FORMAT,
  PERCENT_FORMAT,
  XLSX_MIME,
  buildPdfModel,
  buildWorkbookModel,
  buildWorkbookSheets,
  exactNumberCell,
  pageLabel,
  sheetName,
} from './export-model'
import {
  buildReportDocument,
  centavosToDecimal,
  EMPTY_FILTERS,
  type ReportDefinition,
} from './framework'
import { ROWS, sampleReport, type FakeRow } from './test-fixtures'

const withDate: ReportDefinition<FakeRow> = {
  ...sampleReport,
  columns: [
    ...sampleReport.columns,
    { id: 'on', header: 'On', type: 'date', value: () => '2026-02-28' },
  ],
}

const doc = (def: ReportDefinition<FakeRow> = withDate) =>
  buildReportDocument(def, ROWS, {
    orgName: 'Fake Org',
    filters: { ...EMPTY_FILTERS, statuses: ['verified'] },
    generatedAt: new Date('2026-11-29T02:30:00Z'),
  })

describe('PDF document model', () => {
  it('has the org/filters/generated header, headers, exact right-aligned money and totals', () => {
    const model = buildPdfModel(doc())
    expect(model.title).toBe('Fake Sample')
    expect(model.headerLines[0]).toBe('Fake Org')
    expect(model.headerLines).toContain('Status: Verified')
    expect(model.headerLines.at(-1)).toMatch(/^Generated: .*Manila/)
    expect(model.runningHeader).toBe('Fake Org · Fake Sample')
    expect(model.head).toEqual(['Member', 'Amount (PHP)', 'Count', 'Share', 'On'])
    expect(model.groups).toHaveLength(1)
    expect(model.groups[0]?.body[2]).toEqual([
      'Fake Carlo',
      '1,234,567.89',
      '3',
      '33.34%',
      expect.stringMatching(/Feb 28, 2026/),
    ])
    expect(model.foot).toEqual(['Total', '1,234,568.19', '6', '', ''])
    expect(model.rightAligned).toEqual([1, 2, 3])
    expect(pageLabel(2, 5)).toBe('Page 2 of 5')
  })

  it('one table per group (each group starts a new page)', () => {
    const model = buildPdfModel(doc({ ...withDate, groupBy: (r) => r.branch }))
    expect(model.groups.map((g) => [g.title, g.body.length])).toEqual([
      ['A', 2],
      ['B', 1],
    ])
  })
})

describe('Excel workbook model', () => {
  it('writes money as 2-dp numbers parsed from the exact strings, dates as dates, totals bold', () => {
    const model = buildWorkbookModel(doc())
    expect(model.sheetName).toBe('Fake Sample')
    expect(model.headerRows[0]).toBe('Fake Org')
    expect(model.headerRows[1]).toBe('Fake Sample')
    expect(model.columnHeaders).toEqual(['Member', 'Amount (PHP)', 'Count', 'Share', 'On'])
    const carlo = model.rows[2]!
    expect(carlo[0]).toEqual({ kind: 'text', value: 'Fake Carlo' })
    expect(carlo[1]).toEqual({ kind: 'number', value: 1234567.89, numFmt: MONEY_FORMAT })
    expect(carlo[2]).toEqual({ kind: 'number', value: 3, numFmt: COUNT_FORMAT })
    expect(carlo[3]).toEqual({ kind: 'number', value: 33.34, numFmt: PERCENT_FORMAT })
    expect(carlo[4]).toEqual({
      kind: 'date',
      value: new Date(Date.UTC(2026, 1, 28)),
      numFmt: DATE_FORMAT,
    })
    expect(model.totals?.[0]).toEqual({ kind: 'text', value: 'Total', bold: true })
    expect(model.totals?.[1]).toEqual({
      kind: 'number',
      value: 1234568.19,
      numFmt: MONEY_FORMAT,
      bold: true,
    })
    expect(model.totals?.[3]).toEqual({ kind: 'empty' })
  })

  it('adds a bold label row per group', () => {
    const model = buildWorkbookModel(doc({ ...withDate, groupBy: (r) => `Branch ${r.branch}` }))
    expect(model.rows.map((r) => r.length)).toEqual([1, 5, 5, 1, 5])
    expect(model.rows[0]?.[0]).toEqual({ kind: 'text', value: 'Branch A', bold: true })
  })

  it('falls back to text beyond 15 significant digits (never silently rounded)', () => {
    expect(exactNumberCell('1234567890123.45', MONEY_FORMAT)).toMatchObject({ kind: 'number' })
    expect(exactNumberCell('12345678901234.56', MONEY_FORMAT)).toEqual({
      kind: 'text',
      value: '12345678901234.56',
    })
    expect(sheetName('A/B: [x]?*')).toBe('A B   x')
  })

  it('property: every amount < 1e14 centavos (numeric(14,2)) round-trips exactly at 2 dp', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 14n) + 1n, max: 10n ** 14n - 1n }), (c) => {
        const exact = centavosToDecimal(c)
        const cell = exactNumberCell(exact, MONEY_FORMAT)
        expect(cell.kind).toBe('number')
        if (cell.kind === 'number') expect(cell.value.toFixed(2)).toBe(exact)
      }),
    )
  })
})

describe('generators (lazy libraries)', () => {
  it('PDF generation returns a non-empty PDF blob', async () => {
    const { exportPdf } = await import('./pdf')
    const blob = await exportPdf(doc({ ...withDate, groupBy: (r) => r.branch }))
    expect(blob.size).toBeGreaterThan(1000)
    const head = new TextDecoder().decode(await blob.slice(0, 5).arrayBuffer())
    expect(head).toBe('%PDF-')
  }, 20000)

  it('Excel generation returns an .xlsx blob whose money cells hold the exact values', async () => {
    const { exportExcel } = await import('./excel')
    const blob = await exportExcel(doc())
    expect(blob.type).toBe(XLSX_MIME)
    expect(blob.size).toBeGreaterThan(1000)
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(await blob.arrayBuffer())
    const sheet = wb.worksheets[0]!
    const values: unknown[] = []
    sheet.eachRow((row) => values.push(row.getCell(2).value))
    expect(values).toContain(1234567.89)
    expect(values).toContain(1234568.19)
    const moneyCell = (() => {
      let found: { numFmt: string } | null = null
      sheet.eachRow((row) => {
        if (row.getCell(2).value === 1234567.89) found = row.getCell(2) as { numFmt: string }
      })
      return found as { numFmt: string } | null
    })()
    expect(moneyCell?.numFmt).toBe(MONEY_FORMAT)
  }, 20000)

  it('a multi-section report (sheetPerGroup) gets one sheet per section (S37)', async () => {
    const sections = doc({ ...withDate, groupBy: (r) => `Branch ${r.branch}`, sheetPerGroup: true })
    const models = buildWorkbookSheets(sections)
    expect(models.map((m) => m.sheetName)).toEqual(['Branch A', 'Branch B'])
    expect(models[0]?.totals).toBeNull()
    expect(models[1]?.totals?.[1]).toMatchObject({ kind: 'number', value: 1234568.19 })
    const { exportExcel } = await import('./excel')
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(await (await exportExcel(sections)).arrayBuffer())
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Branch A', 'Branch B'])
    // Without the flag a grouped report stays on one sheet.
    expect(buildWorkbookSheets(doc({ ...withDate, groupBy: (r) => r.branch }))).toHaveLength(1)
  }, 20000)

  it('section sheet names are unique and at most 31 characters', () => {
    const long = 'A very long section name that exceeds the limit'
    const models = buildWorkbookSheets({
      ...doc(),
      sheetPerGroup: true,
      groups: [
        { label: long, rows: [] },
        { label: long, rows: [] },
      ],
    })
    expect(models.map((m) => m.sheetName)).toEqual([
      'A very long section name that e',
      'A very long section name th (2)',
    ])
    expect(models.every((m) => m.sheetName.length <= 31)).toBe(true)
  })
})

describe('code splitting', () => {
  const sources = import.meta.glob(['./*.ts', './*.tsx', '!./*.test.*'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
  const STATIC_IMPORT = /^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gm

  it('no module statically imports jspdf, jspdf-autotable, exceljs or the exporter modules', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(5)
    for (const [file, src] of Object.entries(sources)) {
      const imports = [...src.matchAll(STATIC_IMPORT)].map((m) => m[1])
      for (const lib of ['jspdf', 'jspdf-autotable', 'exceljs', './pdf', './excel']) {
        expect({ file, imports }).not.toEqual({ file, imports: expect.arrayContaining([lib]) })
      }
    }
  })

  it('the libraries are loaded through dynamic import()', () => {
    expect(sources['./pdf.ts']).toMatch(/import\('jspdf'\)/)
    expect(sources['./pdf.ts']).toMatch(/import\('jspdf-autotable'\)/)
    expect(sources['./excel.ts']).toMatch(/import\('exceljs'\)/)
    expect(sources['./ReportPage.tsx']).toMatch(/import\('\.\/pdf'\)/)
    expect(sources['./ReportPage.tsx']).toMatch(/import\('\.\/excel'\)/)
  })
})
