# Goal: S22 · Loan release

**Status:** IN_PROGRESS
**Slice:** S22
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Release an approved loan: in one transaction, post the disbursement from the chosen fund location into the ledger (D12: cannot overdraw), set the loan date, start interest accrual (D2 revised: daily on outstanding principal from the release date), persist the reminder schedule (monthly dates, reminders only), and move the loan to Active. A loan can be released only once. D18 self-approval controls apply to release too.

## Acceptance Criteria
- [ ] New migration `<ts>_loan_release.sql`: `public.release_loan(p_loan_id uuid, p_account_id uuid, p_release_date date default null (Manila today), p_reference_no text default null, p_remarks text default null)` — admin-only SECURITY DEFINER (`search_path=''`). One transaction: lock loan `FOR UPDATE`; require `approved`; apply D18 (`loan_review_require_allowed`-equivalent: admin must be linked; if self loan and `require_second_admin_for_admin_loans` → refuse; record `self_released boolean` on the loan, immutable); post one approved ledger row (txn_type `loan_release`, direction `out`, amount = principal, account, member_id, category `none`, `source_table='public.loans'`, source_id) — reserve `loan_release` type for this path only (guard like S14's contribution guard + deferred link check); D12 overdraft guard must reject insufficient funds; set `loan_date`, `released_by/at`, `due_date` = last reminder date, transition approved→released→active (both transitions audited); create reminder rows.
- [ ] Table `loan_reminder_schedule(loan_id, installment_no, due_date, primary key (loan_id, installment_no))` — monthly from one month after release, clamped to month end (same rule as `src/lib/loans` `reminderDueDates`), `term_months` rows; documented as reminders/monitoring only (no amounts — D2 revised); immutable; RLS member own / admin all; audited.
- [ ] Table `loan_state` (or columns on loans) initialised at release: `principal_outstanding_centavos = principal`, `unpaid_interest_centavos = 0`, `interest_carry_num/den = 0/1`, `accrued_from = loan_date` — the state S23/S24 will advance; only modifiable by internal functions (no API writes); invariants checked (non-negative).
- [ ] Cannot release twice; cannot release pending/rejected; cannot release without sufficient fund balance; `reverse_transaction` on a loan_release ledger row rejected (reversal of a release is out of scope — document).
- [ ] pgTAP: release → exactly one approved ledger out-row with principal amount, fund balance decreases by principal, loan active with loan_date, reminder rows count/dates (incl. Jan 31 → Feb 28/29 clamp), state initialised; double release fails; insufficient funds fails and leaves loan approved; non-approved fails; member/anon cannot call; D18 flag + second-admin rule; orphan `loan_release` ledger rows impossible; audit rows; S13–S21 tests unchanged.
- [ ] Admin UI: on the loan review/detail page, "Release loan" FormModal (fund location with balance shown, release date default today, reference no.) → ConfirmDialog (warn if self loan). Shows reminder schedule after release. Member portal `/portal/loans` shows active loan with loan date and next reminder date. Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Repayment recording/allocation (S23/S24), overdue job (S25), detailed loan views (S26).

## Allowed Paths
- `supabase/migrations/*_loan_release.sql`, `supabase/tests/**` (new file; existing only for column lists — report), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/loans/**`, `src/features/portal/**`, `src/app/router.tsx`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M4 workflow 4–5
- Decisions: D1, D2 (revised), D12, D14, D15, D17, D18
- Prior: pr/S13, S14 (orphan guard pattern, D12), S19 (engine, reminderDueDates), S20, S21

---
*Previous goals are archived in goals/<slice-id>.md*
