# Goal: S36 · Loan reports

**Status:** IN_PROGRESS
**Slice:** S36
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor cross-check)
**Target Date:** 2026-11-29

## Objective
Deliver every spec M8 Loan report through the S34 framework with exact figures that match the database's loan views/RPCs, including D18 Self-Approved identification and D19 overdue reasons.

## Acceptance Criteria
- [ ] Reports: **Loan Applications** (status/date/member filters; requested amount, term, purpose, submitted by admin flag, review status/remarks); **Loans Released** (release date range; principal, rate, convention, fund location, released by, Self-Approved/Self-Released flags); **Active Loans** (active/partially_paid/overdue as of today: principal, principal paid, interest paid, outstanding principal, unpaid interest incl. accrued-to-date via `loan_quote`, total outstanding, next reminder); **Fully Paid Loans** (date range of payoff; totals of principal and interest paid); **Overdue Loans** (D19: reason — missed reminder #k / maturity — obligation, interest paid by grace, shortfall, days overdue); **Outstanding Principal** (per loan + total, as-of today); **Outstanding Interest** (posted unpaid + accrued to as-of date per loan, consistent with `loan_quote`/dashboard; never includes paid interest); **Repayment History** (date range/member/loan filters; each repayment with interest/principal split from allocations, unpaid interest after, principal after); **Self-Approved Loans** (D18: all loans with self_approved / self_released, status-aware label "Self-reviewed" for rejected, approver/releaser, dates) — easily identifiable for review.
- [ ] Figures from existing views/RPCs (`loan_details`, `loan_balances`, `loan_statement`, `loan_quote`, `loan_overdue_evaluations`, etc.); if a new read-only view/RPC is needed, ONE migration `<ts>_loan_report_views.sql` (admin-only, no writes, pgTAP) — otherwise no DB changes. Bigint/exact only.
- [ ] Unit tests with hand-computed fixtures (incl. a partial interest payment, a payoff, an overdue loan with shortfall, a self-approved and a self-reviewed loan); component + export-model tests per report; registered in `/admin/reports`.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass (+ db tasks if a migration is added). Changed files ≤ 20.
- [ ] Verified by `loop-verifier` (+ finance-auditor numerical cross-check against live DB)
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Financial & profit-sharing reports (S37).

## Allowed Paths
- `src/features/reports/**`, `src/app/**/*.test.tsx`, `supabase/migrations/*_loan_report_views.sql`, `supabase/tests/**` (new file), `src/lib/database.types.ts`

## Tags
ui, money

## Context
- Spec: docs/SPEC.md §4 M8 (Loan Reports), M5 (paid interest never unpaid)
- Decisions: D2 revised, D3, D14, D15, D18, D19
- Prior: pr/S20–S26, S34, S35

---
*Previous goals are archived in goals/<slice-id>.md*
