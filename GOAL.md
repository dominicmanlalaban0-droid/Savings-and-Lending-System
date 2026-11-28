# Goal: S23 · Repayment recording, submissions & interest-first allocation

**Status:** IN_PROGRESS
**Slice:** S23
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Record loan repayments and apply them exactly per the owner's method (D2 revised, D3, D14–D17): when a repayment is verified, the database accrues interest on the outstanding principal from the last posting date to the payment date (exact rational, convention snapshotted on the loan), rounds half-up to the centavo carrying the residual, applies the payment to accrued interest first then principal, records the allocation rows, advances `loan_state`, posts one approved ledger receipt, and updates the loan status — all in one transaction. Members can submit repayment confirmations (pending, zero effect) that the admin verifies or rejects. (Merges BACKLOG S23 + the allocation core of S24; S24 is re-scoped to derived balance views/quotes.)

## Acceptance Criteria
- [ ] New migration `<ts>_loan_repayments.sql` (no edits to earlier migrations):
  - `loan_repayments(id, repayment_code 'RP-000001', loan_id, member_id, paid_on date, amount_centavos bigint (>0, ≤1e14), payment_method, account_id, reference_no, status contribution_status, verified_by/at, remarks, ledger_transaction_id unique, submission_id unique null, posting_seq int (per-loan order), recorded_by, created_at)`; `loan_repayment_submissions` (member-submitted, pending, optional receipt path in the S15 bucket under the member's uid prefix; mirrors S15 rules: member_id derived from caller, active member + own active/partially_paid/overdue loan, zero effect).
  - `repayment_allocations(repayment_id pk, loan_id, interest_posted_centavos, interest_paid_centavos, principal_paid_centavos, unpaid_interest_after, principal_after, carry_num numeric, carry_den numeric, accrued_from date, accrued_to date, days int)` — immutable, audited.
  - Internal SQL accrual `loans_accrue_exact(principal, rate_percent numeric, from, to, convention) → (num numeric, den numeric)` implementing all three D14 conventions exactly (rational, gcd-reduced) — must equal `src/lib/loans` results; `round_half_up(num, den)`.
  - `public.record_loan_repayment(p_loan_id, p_amount_centavos, p_paid_on, p_payment_method, p_account_id, p_reference_no, p_remarks)` (admin, verified immediately) and `public.verify_loan_repayment_submission(p_submission_id, p_account_id default hint, p_paid_on default submitted)` / `public.reject_loan_repayment_submission(p_submission_id, p_remarks)` — SECURITY DEFINER, `search_path=''`, admin-only; lock loan + state `FOR UPDATE`; payment date ≥ `accrued_from` (no back-dating before the last posting — document) and ≤ today (Manila); reject overpayment (amount > unpaid interest + interest posted now + principal) per D3; one approved ledger row (txn_type `loan_repayment`, direction in, category `none` — interest income categorisation for profit (D6) is recorded on the allocation, not the ledger category; document), guarded like `loan_release` (reserved type + deferred link check); allocation row; `loan_state` advanced; status: principal = 0 and unpaid interest = 0 → `fully_paid`; otherwise active/overdue → `partially_paid` (keep `overdue` if currently overdue? → set `partially_paid`; S25 re-evaluates). Tighten S22's `loan_state_guard` (owner-level): state may change only via these functions (transaction-local marker), and only consistently with the inserted allocation row.
- [ ] **Golden replay in SQL**: pgTAP replays fixtures F1 and F2 from `docs/fixtures/loan-golden.json` (hard-code the event inputs in the test; assert every allocation field and final state equals the fixture exactly, incl. carry). F3 (10% rate) via a loan approved at rate 10.
- [ ] pgTAP also: interest-first allocation; payment below interest leaves principal unchanged and unpaid interest carried; same-day second payment accrues 0 days; overpayment by 1 centavo rejected; exact payoff → fully_paid and further payments rejected; ledger + fund balance increase by exactly the amount; submission pending → zero effect (snapshot); verify/reject once only; member A cannot see B's repayments/allocations; member/anon cannot call admin functions; state writes outside the functions rejected even as owner; audit rows.
- [ ] Cross-check unit test: a Vitest test computes the same F1/F2 sequences with `src/lib/loans` and asserts equality with the SQL-replay expectations (same fixture file).
- [ ] UI: admin loan detail page "Record repayment" (FormModal, pesos → fromPesos, date, method, account, ref) showing a live quote from `src/lib/loans` (interest due now, payoff) before confirming; admin `/admin/loan-payments` queue for member submissions (verify/reject); member `/portal/loans/:id/pay` submission form + list with "Pending — not yet applied". Component tests (mocked client).
- [ ] **Flake fix (pre-existing, from S22 verifier):** `src/app/auth/AuthProvider.test.tsx` "restores a persisted session and loads only the caller's own profile row" intermittently reads a stale probe ref after `waitFor` — fix the test to assert inside `waitFor` (no weakening); run the file 20× to prove stable.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Balance views/quote RPC/portal balances & "paid interest never shown as unpaid" display (S24 re-scoped), overdue job (S25), reversal of repayments (future slice; reverse_transaction on loan_repayment rows must be rejected for now).

## Allowed Paths
- `supabase/migrations/*_loan_repayments.sql`, `supabase/tests/**` (new file; existing only for column lists — report), `supabase/seed.sql`, `src/lib/database.types.ts`, `docs/fixtures/**` (read-only)
- `src/features/loans/**`, `src/features/portal/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `src/app/auth/AuthProvider.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, security, migration

## Context
- Spec: docs/SPEC.md §4 M5, §11
- Decisions: D1, D2 (revised), D3, D6, D12, D13, D14, D15, D16, D17, D18
- Prior: pr/S13, S14 (guards), S15 (submissions/storage), S16 (verification), S19 (engine + golden), S22 (`loan_state`, loose guard to tighten)

---
*Previous goals are archived in goals/<slice-id>.md*
