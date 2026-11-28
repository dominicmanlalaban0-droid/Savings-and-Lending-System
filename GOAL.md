# Goal: S17 · Contribution history & summaries

**Status:** IN_PROGRESS
**Slice:** S17
**Owner:** build-loop (slice-builder → loop-verifier)
**Target Date:** 2026-11-28

## Objective
Show contribution history and totals: admins get per-member and monthly views; members get their own history and totals on the portal. Official totals are verified-only; pending submissions appear separately and are clearly labelled as not yet counted. The member financial-summary placeholders from S11/S12 for Total Contributions and Total Savings are replaced with real figures.

## Acceptance Criteria
- [ ] Admin `/admin/contributions`: tabs or sections for (a) all contributions (existing table), (b) per-member summary table from `member_contribution_totals` (member code, name, total contributions, withdrawals, savings — formatPHP), (c) monthly summary for a selectable year: verified contributions and withdrawals per month (from a query over `contribution_details` grouped client-side using exact bigint sums, or a new read-only SQL view if the builder adds one in a migration — security_invoker, admin-only) with a ChartCard bar chart.
- [ ] Admin member profile (`/admin/members/:id`) financial summary: Total Contributions and Total Savings now real (from `member_contribution_totals`); Active Loans / Outstanding Principal / Outstanding Interest remain placeholders.
- [ ] Member portal: `/portal/contributions` page with own verified history (date, code, amount, method, fund location name if visible else omitted, kind) and own totals; a separate "Pending confirmations" section listing own pending payment submissions labelled "Pending — not yet counted"; portal dashboard cards Total Contributions and Total Savings show real verified totals.
- [ ] All money parsed from `::text` via `parseExactCentavos`/`parseCentavos` and summed with bigint; no float math. Pending amounts never added to verified totals (explicit unit test with mixed data).
- [ ] Component/unit tests (mocked client): admin per-member table, monthly aggregation (incl. withdrawals subtract for savings, month boundaries, empty months), member history + pending separation, dashboard cards real values.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass (and `npm run test:db && npm run test:isolation` if a migration is added). Changed files ≤ 20.
- [ ] Verified by `loop-verifier`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Reports/export (S35). Reversals (S18). Loans figures (S26).

## Allowed Paths
- `src/features/contributions/**`, `src/features/members/**`, `src/features/portal/**`, `src/features/payments/**` (read hooks only), `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`
- `supabase/migrations/*_contribution_summaries.sql`, `supabase/tests/**`, `src/lib/database.types.ts` (only if a view is added)

## Tags
ui

## Context
- Spec: docs/SPEC.md §4 M3, §5
- Decisions: D1, D9 (savings = contributions − withdrawals)

---
*Previous goals are archived in goals/<slice-id>.md*
