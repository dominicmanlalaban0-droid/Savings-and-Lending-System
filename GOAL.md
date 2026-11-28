# Goal: S24 · Loan balances, quotes & statements (re-scoped)

**Status:** IN_PROGRESS
**Slice:** S24
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Expose each loan's balances exactly as the spec requires — principal paid, interest paid, remaining principal, accrued-but-unpaid interest (as of today), total outstanding — all derived from allocations and `loan_state`, never hand-maintained, and with paid interest never shown as unpaid. Provide a read-only payoff/interest quote as of a date and a per-loan statement (allocation history). (Allocation itself was delivered in S23.)

## Acceptance Criteria
- [ ] New migration `<ts>_loan_balances.sql`: view `loan_balances` (security_invoker): per loan — `principal_centavos`, `principal_paid_centavos` (Σ allocations), `interest_paid_centavos` (Σ allocations), `principal_outstanding_centavos` (from state; assert = principal − Σ principal_paid), `unpaid_interest_posted_centavos` (from state), `last_posted_on`, `total_paid_centavos`; consistency enforced by a pgTAP test over all seeded/fixture loans.
- [ ] `public.loan_quote(p_loan_id uuid, p_as_of date default Manila today)` — STABLE SECURITY DEFINER read-only (`search_path=''`): returns `interest_accrued_since_last_posting_centavos` (rounded per D15 using the stored carry, not mutating state), `unpaid_interest_total_centavos` (posted unpaid + newly accrued), `principal_outstanding_centavos`, `payoff_centavos`; admin can quote any loan; member only own loans (check via ownership, else 42501/empty); `p_as_of` must be ≥ last posting date. Results must equal `src/lib/loans` `quote()` (cross-check pgTAP + Vitest on F1/F2 midpoints).
- [ ] View `loan_statement` (security_invoker): one row per allocation in posting order with repayment code, paid_on, amount, interest posted/paid, principal paid, unpaid interest after, principal after — member sees own, admin all.
- [ ] **Paid interest never shown as unpaid** (spec M5 / §11): explicit pgTAP + UI tests: after a payment that clears interest, `unpaid_interest_total` excludes it; after a partial interest payment, unpaid = posted − paid exactly; Σ interest_paid + unpaid_interest_total = Σ interest_posted + newly accrued.
- [ ] UI: admin loan detail and member portal loan page show a balances panel (principal, principal paid, interest paid, remaining principal, interest due as of today, total outstanding/payoff — formatPHP), and a statement table; portal dashboard cards "Active Loans", "Outstanding Principal", "Outstanding Interest" now real (sum over own active/partially_paid/overdue loans, bigint). Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Overdue detection (S25), admin loan list/report enhancements (S26, S36), "Next Payment Due" uses reminder schedule (S26).

## Allowed Paths
- `supabase/migrations/*_loan_balances.sql`, `supabase/tests/**` (new file), `src/lib/database.types.ts`, `docs/fixtures/**` (read-only)
- `src/features/loans/**`, `src/features/portal/**`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money

## Context
- Spec: docs/SPEC.md §4 M4 (balances), M5 (must distinguish principal/interest paid/remaining; never show paid interest as unpaid), §5, §11
- Decisions: D2 (revised), D3, D14, D15, D17
- Prior: pr/S19, S22, S23

---
*Previous goals are archived in goals/<slice-id>.md*
