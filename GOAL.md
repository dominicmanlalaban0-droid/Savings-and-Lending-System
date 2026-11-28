# Goal: S16 · Verification queue

**Status:** IN_PROGRESS
**Slice:** S16
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Give the treasurer a queue of pending member payment confirmations. Verifying one creates the verified contribution and its approved ledger receipt atomically (reusing S14's posting rules) and stamps Verified By / Verification Date; rejecting records remarks and has no financial effect. A submission can be decided exactly once, and the dashboard shows the real count of pending confirmations.

## Acceptance Criteria
- [ ] New migration `<ts>_verification_queue.sql`: `public.verify_payment_submission(p_submission_id uuid, p_account_id uuid, p_txn_date date default null, p_remarks text default null)` — admin-only SECURITY DEFINER (`search_path=''`). In one transaction: lock the submission `FOR UPDATE`, require `pending`, require the member to be active (D13: contributions need active; if not, error telling admin to reject), create the verified contribution + approved ledger row using the same internal posting path as `record_contribution` (refactor into a shared internal function in this migration via `create or replace` if needed — do not edit the S14 migration file), link `contribution_id`, set status verified, `reviewed_by`/`reviewed_at`. Amount/member come from the submission (not parameters); fund location = `p_account_id` (default to the member's `account_hint` if null), txn date defaults to `paid_on`.
- [ ] `public.reject_payment_submission(p_submission_id uuid, p_remarks text)` — admin-only; remarks required (non-whitespace via `[[:space:]]` regex); status rejected; no contribution/ledger row; audited.
- [ ] Double-verify impossible: second verify/reject on the same submission fails; concurrent verify attempts serialise on the row lock (pgTAP sequential proof + documented reasoning).
- [ ] Contribution and ledger row from verification carry `source_table/source_id` per S14 rules; S14 orphan guard and D12 rules remain satisfied (contribution is an inflow).
- [ ] View or RPC `pending_payment_confirmations_count()` (admin-only) used by the admin dashboard KPI "Pending Payment Confirmations" (replace the placeholder value in `useAdminDashboard` with a real query; other KPIs stay placeholders).
- [ ] pgTAP: verify → exactly one verified contribution + one approved ledger row with the submission's amount/member, account balance and member totals increase by exactly the amount; reject → zero effect (snapshot compare); double verify / verify-after-reject / reject-after-verify fail; member/anon cannot call either function; remarks required for reject; inactive member verify fails; reviewed_by/at stamped; audit rows written.
- [ ] Admin UI `/admin/payments` (`src/features/payments/`): pending queue DataTable (member, amount via formatPHP, paid on, method, reference, receipt link via a signed URL from storage for admins), Verify (FormModal: fund location default = hint, txn date, remarks → ConfirmDialog) and Reject (remarks required). Status filter for history. Component tests with mocked client.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20; earlier migrations unedited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Member-facing history/summary pages (S17). Reversal of verified contributions (S18). Loan repayment verification (S23).

## Allowed Paths
- `supabase/migrations/*_verification_queue.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/payments/**`, `src/features/dashboard/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money

## Context
- Spec: docs/SPEC.md §4 M3 IMPORTANT rules, M1 (Pending Payment Confirmations)
- Decisions: D1, D9, D12, D13
- Prior: pr/S13.md, pr/S14.md, pr/S15.md (review trigger, storage)

---
*Previous goals are archived in goals/<slice-id>.md*
