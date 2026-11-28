# Goal: S26 · Loan views (admin & member)

**Status:** IN_PROGRESS
**Slice:** S26
**Owner:** build-loop (slice-builder → loop-verifier)
**Target Date:** 2026-11-28

## Objective
Give admins a complete loan list and loan detail page (application, review/approval incl. Self-Approved flag, release, reminder schedule, balances, allocation statement, overdue evaluations, history) and give members a clear view of their loans, reminder schedule, outstanding balance and next payment due — using only existing views/RPCs (no DB changes).

## Acceptance Criteria
- [ ] Admin `/admin/loans`: DataTable with loan code, member, principal, rate, status badge (incl. Overdue with reason, Self-Approved / Self-reviewed badge), loan date, outstanding principal, unpaid interest (posted), next reminder date; search, status filter, sort, pagination. Money via `formatPHP` from bigint.
- [ ] Admin `/admin/loans/:id` detail (consolidate existing review/release/repayment/balances sections into tabs or sections): Overview (all M4 fields: Loan ID, Member ID, Borrower, Loan Amount, Loan Date, Interest Rate + method "Daily on outstanding principal" + day-count convention label, Loan Term, Due Date, Status), Balances (S24), Reminder schedule with per-reminder overdue status from `loan_overdue_evaluations`, Statement (S24), Activity history (status changes from audit log or evaluations; admin-only).
- [ ] Member `/portal/loans` + `/portal/loans/:id`: own loans with status, balances, reminder schedule, statement, and **Next Payment Due** = next reminder date ≥ today with the interest needed to be current (from `loan_quote`/obligation where available) — and portal dashboard card "Next Payment Due" now real.
- [ ] No float math; all from `::text` → bigint. No DB/migration changes.
- [ ] Component tests (mocked client): admin list filters/sorts/badges; detail sections render all M4 fields; member next-payment-due logic (unit test incl. no future reminders, fully paid, overdue); dashboard card.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass (npm test 3×). Changed files ≤ 20.
- [ ] Verified by `loop-verifier`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Reports/export (S36). Any DB changes.

## Allowed Paths
- `src/features/loans/**`, `src/features/portal/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `src/components/ui/**` (small additions)

## Tags
ui

## Context
- Spec: docs/SPEC.md §4 M4, §5
- Decisions: D2 (revised), D14, D18, D19
- Prior: pr/S20–S25

---
*Previous goals are archived in goals/<slice-id>.md*
