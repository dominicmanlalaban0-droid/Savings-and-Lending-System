# Goal: S30 · Dashboard KPIs & charts on real data

**Status:** IN_PROGRESS
**Slice:** S30
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Replace the remaining admin dashboard placeholders with real figures and charts for every spec M1 indicator, computed in SQL from verified/approved data only, and cross-checked by tests against seeded fixtures.

## Acceptance Criteria
- [ ] New migration `<ts>_dashboard_metrics.sql`: admin-only STABLE SECURITY DEFINER (`search_path=''`) RPC `admin_dashboard_metrics(p_as_of date default Manila today)` returning exact (text/numeric) values for:
  - Total Members; Active Members;
  - Total Contributions (Σ verified contributions net of reversals, D9); Total Savings (contributions − withdrawals, D9);
  - Total Loans Released (Σ principal of loans with status in released/active/partially_paid/overdue/fully_paid);
  - Outstanding Loan Principal (Σ `loan_state.principal_outstanding` over open loans); Outstanding Interest (Σ over open loans of posted-unpaid interest + interest accrued to `p_as_of`, consistent with `loan_quote`, rounding per loan per D15);
  - Total Collections (Σ verified contributions [kind=contribution, net of reversals] + Σ verified loan repayments; document definition);
  - Available Funds (Σ approved balances of active accounts); Cash Balance / Bank Balance / E-Wallet Balance (by `account_type`; `other` included only in Available Funds);
  - Pending Payment Confirmations (pending contribution submissions + pending loan repayment submissions); Pending Loan Applications (loans in `pending`).
- [ ] Admin-only RPC `admin_dashboard_series(p_year int)` returning monthly rows (1–12) for: contributions (verified, net), loan releases (Σ principal by loan_date), loan repayments (Σ verified repayments by paid_on, split interest/principal from allocations), member growth (new members by date_joined + cumulative); plus `loan_portfolio` (count + outstanding principal by status) and `fund_distribution` (balance by account). Transfers never counted as collections/income.
- [ ] pgTAP: each metric equals an independently computed expected value over a deterministic fixture built in the test (contributions incl. a reversal and a withdrawal; pending submissions; loans in several statuses with repayments; transfers; pending/rejected ledger rows that must be excluded); Outstanding Interest equals Σ `loan_quote` interest for the same date; member/anon denied.
- [ ] UI: `useAdminDashboard` uses the RPCs (no placeholders remain; remove the "sample data" subtitle); all 14 M1 StatCards + 6 charts (monthly contributions, monthly loan releases, monthly loan repayments, loan portfolio performance, fund distribution, member growth) with a year selector; money from text → bigint → `formatPHP`; chart values derived without float error (convert centavos → pesos for chart axis only via BigInt division with documented display rounding). Component tests with mocked RPC data assert each label/value.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Profit sharing (S31+), reports/export (S34+), member dashboard (done in S12/S17/S24/S26).

## Allowed Paths
- `supabase/migrations/*_dashboard_metrics.sql`, `supabase/tests/**` (new file), `src/lib/database.types.ts`
- `src/features/dashboard/**`, `src/app/**/*.test.tsx`, `src/App.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money

## Context
- Spec: docs/SPEC.md §4 M1
- Decisions: D1, D6, D9, D15
- Prior: pr/S14–S18 (contributions/reversals), S22–S25 (loans), S27–S29 (finance)

---
*Previous goals are archived in goals/<slice-id>.md*
