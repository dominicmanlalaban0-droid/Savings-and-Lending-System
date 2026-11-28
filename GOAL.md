# Goal: S27 · Receipts, disbursements, deposits, withdrawals

**Status:** IN_PROGRESS
**Slice:** S27
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Give the treasurer forms to record the organisation's general money movements — cash receipts (income), cash disbursements (expenses), deposits and withdrawals (non-income/non-expense inflows/outflows such as capital in or owner drawings) — each with approval status, categorised per D6 where applicable, audited, and reversible only via reversal. Also close two carried hardening items.

## Acceptance Criteria
- [ ] New migration `<ts>_general_transactions.sql` (no edits to earlier migrations; override via create or replace):
  - Category ↔ type rules (D6; closes S13 advisory): `receipt` requires an income category (`loan_interest` not allowed here — interest comes only from loan allocations per S23 note; allowed: `fee`, `penalty`, `other_income`) and direction in; `disbursement` requires an expense category (`operating`, `bank_charge`, `other_expense`) and direction out; `deposit` (in) and `withdrawal` (out) require category `none`; `contribution`, `loan_release`, `loan_repayment`, `transfer`, `reversal`, `adjustment` keep their existing rules. Enforced by trigger for every role incl. owner, for new rows only (existing rows grandfathered — verify seed passes).
  - Admin RPCs (or reuse `record_transaction` with these checks): create pending or approved-at-entry; approve/reject pending (reason required); reverse approved (S13 semantics, D12 guard applies to reversals of inflows). D12 overdraft applies on approval of outflows.
  - Hardening from S25 audit: `run_overdue_evaluation` must also require `session_user`/`current_user` to be the scheduler role (postgres) when acting as scheduler with empty JWT claims — authenticated with empty claims must be rejected; pgTAP proves it.
- [ ] Views: `general_transactions` (security_invoker, admin-only) listing these four types with account name, category, status, recorded/approved by; `income_expense_summary(p_from, p_to)` admin RPC returning Σ approved receipts by category and Σ approved disbursements by category for a date range — **transfers excluded** (S28 will add transfer rows; assert now by filtering on types) — exact numeric/bigint.
- [ ] pgTAP: each type with valid category accepted, invalid combos rejected (incl. owner insert); pending → approve/reject once; reject reason required; reverse approved (and D12 refuses reversing a receipt into overdraft); approval of an outflow beyond balance refused; summary sums only approved rows by category and excludes pending/rejected/reversed-netted (define: reversal rows subtract); member/anon cannot read/call; audit rows; S13–S26 tests unchanged.
- [ ] UI `/admin/finance`: DataTable of general transactions (type/status/category/date filters), "New transaction" FormModal (type → allowed categories, amount pesos → fromPesos, date, fund location with balance, reference no., description, approve now?), approve/reject/reverse actions with ConfirmDialog; account balances panel (from `account_balances`). Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Fund transfers (S28), reconciliation (S29), dashboard KPIs (S30), profit computation (S31).

## Allowed Paths
- `supabase/migrations/*_general_transactions.sql`, `supabase/tests/**` (new file; existing only if a category-rule change requires fixture data change — report), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/finance/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M6 (every transaction field list; transfers not income/expense)
- Decisions: D1, D6, D12
- Prior: pr/S13 (ledger, advisory on category vs type), S14 (D12), S23 (interest income in allocations), S25 (hardening item)

---
*Previous goals are archived in goals/<slice-id>.md*
