# Goal: S35 · Membership & savings reports

**Status:** IN_PROGRESS
**Slice:** S35
**Owner:** build-loop (slice-builder → loop-verifier)
**Target Date:** 2026-11-29

## Objective
Deliver every spec M8 Membership and Savings report through the S34 framework, with date/member/status filters, print, PDF and Excel, using verified-only official figures and exact money.

## Acceptance Criteria
- [ ] Membership reports: Member Directory (exists — keep), Active Members, Inactive Members (inactive + suspended, with status filter), Membership Applications (status filter pending/approved/rejected, submitted date range, reviewer, remarks).
- [ ] Savings reports: **Total Contributions** (per member: regular contributions, withdrawals, profit-sharing credits, current savings, eligible balance — D9/D23/D25 separate totals; date filter = as-of date; grand totals), **Individual Contribution History** (member filter required; date range; each contribution/withdrawal/reversal/credit with code, date, amount, method, fund location, status, withdrawal component split per D25; running balance), **Monthly Contributions** (year filter; per month verified contributions, withdrawals, net, credits), **Annual Contributions** (year range; per year totals; optional per-member breakdown), **Pending Contributions** (pending payment confirmations: member, amount, paid on, method, reference, submitted at — clearly labelled not counted), **Contribution Schedule Status** (D27: per member/due date status paid/partially paid/paid in advance/unpaid/overdue, date range + status filter; overdue totals).
- [ ] Data via existing views/RPCs (S14–S18, S33, S33b) where possible; if a report needs a new read-only SQL view/RPC (e.g. as-of totals), add ONE migration `<ts>_savings_report_views.sql` (security_invoker / admin-only, no writes, pgTAP for its numbers against fixture) — otherwise no DB changes.
- [ ] All totals bigint/exact; verified/approved-only; pending only in the Pending report; reversals net correctly; numbers cross-checked in unit tests against fixtures with hand-computed expectations (incl. a reversal, a withdrawal split, a credit).
- [ ] Each report registered in `/admin/reports` index with description; each has a component test (filters → fetch args, columns, totals) and an export-model test.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass (+ `test:db`, `test:isolation`, `db:types` if a migration is added). Changed files ≤ 20 — if impossible, split S35a membership / S35b savings and report.
- [ ] Verified by `loop-verifier`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Loan reports (S36), financial & profit-sharing reports (S37).

## Allowed Paths
- `src/features/reports/**`, `src/app/**/*.test.tsx`, `supabase/migrations/*_savings_report_views.sql`, `supabase/tests/**` (new file), `src/lib/database.types.ts`

## Tags
ui

## Context
- Spec: docs/SPEC.md §4 M8 (Membership Reports, Savings Reports)
- Decisions: D9, D23, D25, D26, D27
- Prior: pr/S34 (framework), S14–S18, S33, S33b

---
*Previous goals are archived in goals/<slice-id>.md*
