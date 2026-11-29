# Goal: S34 · Report framework

**Status:** IN_PROGRESS
**Slice:** S34
**Owner:** build-loop (slice-builder → loop-verifier)
**Target Date:** 2026-11-29

## Objective
Build the reusable reporting foundation every report in S35–S37 uses: a report page layout with date / member / status filters, an exact-money table, print stylesheet, PDF export and Excel (.xlsx) export — proven with one sample report.

## Acceptance Criteria
- [ ] `src/features/reports/` framework: `ReportDefinition<Row>` (id, title, description, columns with type `text | date | money | count | percent`, filter schema, `fetch(filters)` returning rows as exact strings/bigint for money, optional totals row), `ReportPage` (filters bar: date range presets incl. month/quarter/year and custom, member picker, status multi-select as applicable; Run; results via DataTable; totals row; generated-at timestamp + org name + filter summary header), `/admin/reports` index listing available reports.
- [ ] Money: rendered with `formatPHP` from bigint; totals summed with bigint; never float. Export helpers receive exact decimal strings.
- [ ] Print: `@media print` stylesheet (hide nav/filters, show report header and filter summary, page breaks between groups, repeat table headers), "Print" button → `window.print()`.
- [ ] PDF export: choose a maintained library (e.g. `jspdf` + `jspdf-autotable` or `pdfmake`) loaded lazily (dynamic import, not in the main bundle); header with org name, title, filters, generated-at, page numbers; money right-aligned exact strings. Unit test the document model builder (rows/headers/totals) without rendering binaries; one smoke test that generation returns a non-empty Blob (mock heavy parts if needed).
- [ ] Excel export: choose a maintained library (e.g. `exceljs`, lazy-loaded); money cells written as numbers with 2 decimals **from exact strings** (no float arithmetic before writing — document precision: values ≤ 1e14 centavos are exact in IEEE doubles at 2 dp? if not, write as text with a numeric format note); date cells as dates; header rows; totals. Unit test the workbook model builder.
- [ ] Sample report "Member Directory" (spec M8 Membership) wired through the framework: columns Member ID, name, contact, email, date joined, status; filters status + joined date range; works with PDF/Excel/print. (Remaining reports come in S35–S37.)
- [ ] Bundle: export libraries are code-split (assert via build output / dynamic import test). Component tests for filters, totals, header, print button, export buttons (mocked exporters).
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass (npm test 3×). Changed files ≤ 20. No DB changes.
- [ ] Verified by `loop-verifier`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Individual reports beyond the sample (S35–S37). DB views for reports (added in S35–S37 as needed).

## Allowed Paths
- `src/features/reports/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `src/index.css`, `package.json`, `package-lock.json`

## Tags
ui

## Context
- Spec: docs/SPEC.md §4 M8 (date/member/status filters; PDF, Excel, printing)
- Decisions: D1 (PHP formatting)

---
*Previous goals are archived in goals/<slice-id>.md*
