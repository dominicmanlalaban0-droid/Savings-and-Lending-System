# Goal: S37 · Financial & profit-sharing reports (incl. annual financial report)

**Status:** IN_PROGRESS
**Slice:** S37
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor cross-check)
**Target Date:** 2026-11-29

## Objective
Deliver the spec M8 Financial and Profit-Sharing reports and the Annual Financial Report through the S34 framework, with figures that exactly match the official SQL functions (ledger, income/expense, profit periods, profit-share runs/credits), including late-posted items (D22) and reserve allocation.

## Acceptance Criteria
- [ ] Financial reports: **Cash Position** (as-of date: balance per account and type — cash/bank/e-wallet/other — and total available funds, via `account_balance_as_of`); **Fund Location Summary** (date range: opening balance, inflows, outflows by txn_type, closing balance per account; opening + in − out = closing exactly); **Financial Transactions** (date range/type/status/account/category filters; all M6 fields; reversal links; late-posted flag); **Income and Expenses** (date range: by category via `income_expense_summary` + loan interest from allocations, transfers excluded, reversals by booking date; net); **Collection Summary** (date range: verified contributions, verified loan repayments split interest/principal, profit-share credits excluded, total collections consistent with dashboard definition).
- [ ] Profit-sharing reports: **Annual Profit Summary** (per period: computed vs approved net profit, override + reason, reserve mode/value/amount, distributable, status, late-posted adjustments, approvals with D18 self flags); **Member Profit Distribution** (per approved/posted run: all D20 columns — Member ID, name, eligible amount, total eligible, weight %, net profit, reserve, distributable, calculated share, rounding adjustment, final share, eligibility status/reason; posted credit codes); **Reserve Allocation** (per period: mode, value, amount, cumulative reserve).
- [ ] **Annual Financial Report** (financial year = a profit period): sections — fund position at period start/end, income & expenses statement with net profit, loan portfolio summary (released, repaid principal/interest, outstanding at period end), savings summary (contributions, withdrawals, credits, total savings at period end), profit-sharing summary; printable multi-section layout and PDF/Excel export (Excel: one sheet per section).
- [ ] Fix carried from S36: Self-Approved Loans report total must not mix approved principal with requested amounts (separate columns/totals).
- [ ] Figures from existing SQL functions/views; if needed, ONE read-only migration `<ts>_financial_report_views.sql` (admin-only, no writes, pgTAP for its numbers) — otherwise no DB changes. Bigint/exact; reconciliation identities asserted in tests (opening + in − out = closing; Σ shares = distributable; net = income − expenses).
- [ ] Component + export-model tests per report with hand-computed fixtures; registered in `/admin/reports` (Financial, Profit Sharing groups).
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass (+ db tasks if a migration is added). Changed files ≤ 20 — if impossible, split S37a financial / S37b profit-sharing + annual and report.
- [ ] Verified by `loop-verifier` (+ finance-auditor numerical cross-check against live DB)
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Notifications (S37a/S37b in BACKLOG — note: those backlog IDs are distinct from any S37 split; if splitting, name them S37-1/S37-2).

## Allowed Paths
- `src/features/reports/**`, `src/app/**/*.test.tsx`, `supabase/migrations/*_financial_report_views.sql`, `supabase/tests/**` (new file), `src/lib/database.types.ts`

## Tags
money

## Context
- Spec: docs/SPEC.md §4 M8 (Financial Reports, Profit-Sharing Reports), M7 (Annual Financial Report)
- Decisions: D6, D12, D20–D25
- Prior: pr/S13, S27–S33, S34–S36

---
*Previous goals are archived in goals/<slice-id>.md*
