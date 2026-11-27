# Goal: S07 · App shell & dashboard framework

**Status:** IN_PROGRESS
**Slice:** S07
**Owner:** build-loop (slice-builder → loop-verifier)
**Target Date:** 2026-11-27

## Objective
Give the app its professional, responsive frame: a desktop sidebar / mobile drawer layout with separate admin and member navigation, and the shared, tested UI building blocks later slices reuse (StatCard, ChartCard, DataTable, StatusBadge, ConfirmDialog, FormModal). The admin dashboard renders placeholder KPI cards from a typed data hook.

## Acceptance Criteria
- [ ] `AppLayout` (`src/app/layout/`) with a sidebar at ≥ md and a slide-in drawer (hamburger toggle, closes on navigate/Escape) below md; header shows org name placeholder, user email and sign-out. Used by `/admin/*` and `/portal/*` routes from S06.
- [ ] Nav config: admin items (Dashboard, Members, Applications, Contributions, Loans, Finance, Profit Sharing, Reports, Audit Log, Settings) and member items (Dashboard, Contributions, Loans, Profit Share, Profile); active link highlighted; items whose pages don't exist yet route to a "Coming soon" placeholder.
- [ ] `src/components/ui/`: `StatCard` (label, value, optional hint/trend, loading skeleton), `ChartCard` (title + Recharts `ResponsiveContainer` child, empty state), `DataTable<T>` (typed columns, client-side search, sortable columns, pagination with page size, empty state), `StatusBadge` (maps statuses like Pending/Verified/Rejected/Active/Overdue/Fully Paid to consistent colours), `ConfirmDialog` (title, body, confirm/cancel, destructive variant, async confirm with pending state), `FormModal` (title, children, submit/cancel, pending state). Dialogs accessible (role=dialog, focus trap via Radix Dialog, Escape closes).
- [ ] `useAdminDashboard()` typed hook returns placeholder KPI values for every spec M1 indicator (Total Members … Pending Loan Applications) as `Centavos`/counts; `AdminDashboardPage` renders them with StatCard (money formatted with `formatPHP`) plus at least one ChartCard with placeholder data. TanStack Query provider added at the app root (hook may use `useQuery` with a placeholder fetcher).
- [ ] Component tests: DataTable search/sort/paginate; StatusBadge mapping; ConfirmDialog confirm/cancel/Escape; FormModal submit; StatCard loading; layout drawer opens/closes and shows role-specific nav; dashboard renders all M1 labels.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Real data (S30), member dashboard content (S12), any DB changes.

## Allowed Paths
- `src/app/**`, `src/components/ui/**`, `src/features/dashboard/**`, `src/App.tsx`, `src/App.test.tsx`, `src/main.tsx`, `src/index.css`
- `package.json`, `package-lock.json`

## Tags
ui

## Context
- Spec: docs/SPEC.md §4 M1, §9
- Decisions: D1 (₱ formatting via `formatPHP`)

---
*Previous goals are archived in goals/<slice-id>.md*
