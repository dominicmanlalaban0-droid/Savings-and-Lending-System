# Goal: S25 · Overdue detection (D19)

**Status:** IN_PROGRESS
**Slice:** S25
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Mark loans Overdue exactly per owner decision D19 (missed accrued-interest obligation after a reminder date + 5-day grace; no penalties; accrual continues), re-evaluate automatically after every verified payment and daily via a scheduled job, and record every evaluation and status change in the audit trail.

## Acceptance Criteria
- [ ] New migration `<ts>_loan_overdue.sql` (no edits to earlier migrations):
  - Settings: `overdue_grace_days` reuse existing `grace_period_days` (D4 = 5); new `overdue_on_maturity_balance boolean not null default true` (D19 maturity rule, owner to confirm) — admin-editable, audited.
  - `public.loan_interest_obligation(p_loan_id, p_as_of date) → bigint` (internal): interest accrued from loan_date up to `p_as_of` (exclusive per D14 [from, to)) along the **actual principal path** (replaying postings with paid_on < as_of via the S23 accrual function), rounded half-up per D15 (carry-consistent). Must equal the TS engine (`src/lib/loans`) on golden fixture paths.
  - `public.evaluate_loan_overdue(p_loan_id, p_today date default Manila today)` (internal, SECURITY DEFINER, `search_path=''`): for loans in active/partially_paid/overdue: k = latest reminder with due_date + grace < p_today; if none → not overdue; obligation = `loan_interest_obligation(loan, due_k)`; paid = Σ allocation interest_paid where paid_on ≤ due_k + grace; overdue if paid < obligation; additionally if `overdue_on_maturity_balance` and p_today > final due_date + grace and (principal_outstanding + unpaid interest) > 0 → overdue. Transitions: not overdue→overdue; overdue→partially_paid (if any principal paid) or active when cured; never touches fully_paid. Writes an immutable `loan_overdue_evaluations` row (loan, evaluated_on, reminder_no, due_date, obligation, interest_paid_by_grace, maturity_flag, result, previous_status, new_status) only when the result or status changes (plus every run if cheap — document). Idempotent: running twice the same day changes nothing the second time.
  - `public.run_overdue_evaluation(p_today date default null)` — evaluates all open loans; callable by admin (RPC) and by the scheduler; returns counts.
  - Hook: after S23's posting succeeds, re-evaluate that loan in the same transaction (replace S23's status-setting via `create or replace` of the relevant internal function, keeping S23 tests green).
  - pg_cron job (`select cron.schedule('overdue-daily', '5 16 * * *', ...)` = 00:05 Asia/Manila) created if the `pg_cron` extension is available; document the local/prod setup; if unavailable locally, the migration must not fail (guard with a DO block) and the README/doc notes the manual RPC.
  - RLS: evaluations readable by admin and by the owning member; no writes by API roles; audited.
- [ ] pgTAP (use explicit `p_today` to avoid clock dependence): F1 path evaluated at dates around each reminder + grace (current/overdue/cured); payment within grace prevents overdue; partial interest payment leaves overdue; payment after overdue cures it (status → partially_paid); principal outstanding but interest covered → NOT overdue (owner: "outstanding balance while still current"); maturity rule on/off; fully_paid untouched; idempotency; no penalty rows/ledger effect ever; evaluations audited; member/anon can't run; member sees only own evaluations.
- [ ] Vitest cross-check: TS helper `interestObligation()` in `src/lib/loans` equals SQL obligation on fixture paths (hard-coded expectations from the pgTAP test).
- [ ] UI: StatusBadge "Overdue" with reason tooltip (missed reminder #k / maturity); admin loans list filter for overdue; admin "Run overdue check now" button; member portal shows overdue notice with interest amount needed to become current. Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Penalties (D4: none). Notifications/emails. Reports (S36).

## Allowed Paths
- `supabase/migrations/*_loan_overdue.sql`, `supabase/tests/**` (new file; existing only if a status/column list needs updating — report), `supabase/seed.sql`, `src/lib/database.types.ts`, `docs/**` (new doc only), `docs/fixtures/**` (read-only)
- `src/lib/loans/**`, `src/features/loans/**`, `src/features/portal/**`, `src/features/settings/**`, `src/components/ui/status-badge.tsx`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M4/M5 (late payment monitoring, overdue tracking)
- Decisions: D2 (revised), D3, D4, D14, D15, D17, **D19**
- Prior: pr/S19, S22 (reminder schedule), S23 (posting; status), S24 (quote)

---
*Previous goals are archived in goals/<slice-id>.md*
