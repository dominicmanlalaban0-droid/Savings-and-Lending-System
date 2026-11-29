import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  EMPTY_FILTERS,
  buildReportDocument,
  centavosToDecimal,
  computeTotals,
  exportFileStem,
  filterSummary,
  formatGeneratedAt,
  groupDecimal,
  presetRange,
  toCentavosBig,
  toExportCell,
  totalsCells,
  validateFilters,
  withPreset,
} from './framework'
import { ROWS, sampleReport } from './test-fixtures'

describe('date presets (Manila calendar dates)', () => {
  it.each([
    ['this_month', '2026-02-14', '2026-02-01', '2026-02-28'],
    ['this_month', '2028-02-14', '2028-02-01', '2028-02-29'],
    ['last_month', '2026-01-10', '2025-12-01', '2025-12-31'],
    ['last_month', '2026-03-31', '2026-02-01', '2026-02-28'],
    ['this_quarter', '2026-05-20', '2026-04-01', '2026-06-30'],
    ['this_quarter', '2026-12-31', '2026-10-01', '2026-12-31'],
    ['last_quarter', '2026-02-01', '2025-10-01', '2025-12-31'],
    ['last_quarter', '2026-08-01', '2026-04-01', '2026-06-30'],
    ['this_year', '2026-11-29', '2026-01-01', '2026-12-31'],
    ['last_year', '2026-11-29', '2025-01-01', '2025-12-31'],
  ] as const)('%s on %s → %s..%s', (preset, today, from, to) => {
    expect(presetRange(preset, today)).toEqual({ from, to })
  })

  it('"all" is open-ended and custom keeps typed dates', () => {
    expect(presetRange('all', '2026-11-29')).toEqual({ from: null, to: null })
    const custom = { ...EMPTY_FILTERS, from: '2026-01-05', to: '2026-01-09' }
    expect(withPreset(custom, 'custom')).toMatchObject({ from: '2026-01-05', to: '2026-01-09' })
  })

  it('uses the Manila date, not UTC (2026-03-31T16:00Z is 1 April in Manila)', () => {
    const f = withPreset(EMPTY_FILTERS, 'this_month', new Date('2026-03-31T16:00:00Z'))
    expect(f).toMatchObject({ preset: 'this_month', from: '2026-04-01', to: '2026-04-30' })
  })

  it('rejects a start date after the end date', () => {
    expect(validateFilters({ ...EMPTY_FILTERS, from: '2026-02-02', to: '2026-02-01' })).toMatch(
      /start date/,
    )
    expect(validateFilters({ ...EMPTY_FILTERS, from: '2026-02-01', to: '2026-02-01' })).toBeNull()
  })
})

describe('exact money cells', () => {
  it('parses decimal strings and bigint exactly, never via float', () => {
    expect(toCentavosBig('0.1')).toBe(10n)
    expect(toCentavosBig('-1234.56')).toBe(-123456n)
    expect(toCentavosBig(5n)).toBe(5n)
    expect(toCentavosBig('999999999999.99')).toBe(99999999999999n)
    expect(() => toCentavosBig('1.234')).toThrow(RangeError)
    expect(() => toCentavosBig('1e3')).toThrow(RangeError)
  })

  it('renders with formatPHP and exports exact decimal strings', () => {
    expect(toExportCell('money', '1234567.8')).toEqual({
      type: 'money',
      text: '₱1,234,567.80',
      exact: '1234567.80',
    })
    expect(toExportCell('money', -5n)).toMatchObject({ text: '-₱0.05', exact: '-0.05' })
    expect(toExportCell('money', null)).toEqual({ type: 'money', text: '—', exact: null })
    expect(toExportCell('count', 1234)).toMatchObject({ text: '1,234', exact: '1234' })
    expect(toExportCell('percent', '12.50')).toMatchObject({ text: '12.50%', exact: '12.50' })
    expect(toExportCell('date', '2026-01-15')).toMatchObject({ exact: '2026-01-15' })
    expect(toExportCell('date', '2026-01-15').text).toMatch(/Jan 15, 2026/)
  })

  it('formats beyond the safe-integer range without losing digits', () => {
    const huge = 123456789012345678901n
    expect(centavosToDecimal(huge)).toBe('1234567890123456789.01')
    expect(groupDecimal('-1234567.01')).toBe('-1,234,567.01')
  })

  it('totals are bigint sums (0.10 + 0.20 = 0.30 exactly)', () => {
    expect(computeTotals(sampleReport, ROWS)).toEqual({ amount: 123456819n, n: 6n })
    const totals = totalsCells(sampleReport, ROWS)
    expect(totals?.map((c) => c.text)).toEqual(['Total', '₱1,234,568.19', '6', ''])
    expect(totals?.[1]?.exact).toBe('1234568.19')
    expect(totalsCells({ ...sampleReport, totals: undefined }, ROWS)).toBeNull()
  })

  it('property: the totals cell equals the exact bigint sum of the decimal strings', () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: -(10n ** 13n), max: 10n ** 13n }), { maxLength: 40 }),
        (amounts) => {
          const rows = amounts.map((a, i) => ({
            ...ROWS[0]!,
            id: String(i),
            amount: centavosToDecimal(a),
          }))
          const expected = amounts.reduce((s, a) => s + a, 0n)
          expect(computeTotals(sampleReport, rows).amount).toBe(expected)
          expect(totalsCells(sampleReport, rows)?.[1]?.exact).toBe(centavosToDecimal(expected))
        },
      ),
    )
  })
})

describe('filter summary and document', () => {
  it('summarises date, member and status filters', () => {
    expect(filterSummary(sampleReport, EMPTY_FILTERS)).toEqual([
      'Date: All dates',
      'Member: All members',
      'Status: All',
    ])
    const lines = filterSummary(sampleReport, {
      preset: 'this_quarter',
      from: '2026-10-01',
      to: '2026-12-31',
      memberId: 'm-1',
      memberLabel: 'M-000001 · Fake Ana',
      statuses: ['pending'],
    })
    expect(lines[0]).toMatch(/^Date: Oct 1, 2026 – Dec 31, 2026 \(This quarter\)$/)
    expect(lines.slice(1)).toEqual(['Member: M-000001 · Fake Ana', 'Status: Pending'])
  })

  it('builds the export document with org, generated-at, groups and totals', () => {
    const at = new Date('2026-11-29T02:30:00Z')
    const doc = buildReportDocument(
      { ...sampleReport, groupBy: (r) => `Branch ${r.branch}` },
      ROWS,
      {
        orgName: 'Fake Org',
        filters: EMPTY_FILTERS,
        generatedAt: at,
      },
    )
    expect(doc.orgName).toBe('Fake Org')
    expect(doc.generatedAt).toBe(formatGeneratedAt(at))
    expect(doc.generatedAt).toMatch(/10:30.*Manila/)
    expect(doc.groups.map((g) => [g.label, g.rows.length])).toEqual([
      ['Branch A', 2],
      ['Branch B', 1],
    ])
    expect(doc.groups[0]?.rows[1]?.[1]).toMatchObject({ exact: '1234567.89' })
    expect(doc.totals?.[1]?.exact).toBe('1234568.19')
    expect(exportFileStem(sampleReport, at)).toBe('fake-sample-2026-11-29')
  })
})
