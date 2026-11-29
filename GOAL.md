# Goal: S31 · Financial periods & profit determination (D20/D21)

**Status:** IN_PROGRESS
**Slice:** S31
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-29

## Objective
Let the admin configure a financial/profit-sharing period, see the computed net profit for it (by booking date, D6/D21: loan interest from allocations + penalty + fee + other income − expenses; transfers excluded), optionally override it with a documented reason, then approve the net profit and the reserve allocation, yielding an approved distributable profit — all audited, with approved stages immutable and corrections only via an explicit authorized adjustment. (Member calculation/approval/posting is S32.)

## Acceptance Criteria
- [ ] New migration `<ts>_profit_periods.sql` (no edits to earlier migrations):
  - `profit_sharing_periods(id uuid pk, period_code 'PP-2026', name, period_start date, period_end date (> start), cutoff_date date (start ≤ cutoff ≤ end), calculation_date date, status ('draft','profit_approved','reserve_approved','calculated','approved','posted','closed'), computed_net_profit_centavos numeric (snapshot at approval), override_net_profit_centavos numeric null, override_reason text null, approved_net_profit_centavos numeric null, reserve_mode ('fixed','percent'), reserve_value text (centavos or percent string), approved_reserve_centavos numeric null, distributable_profit_centavos numeric null (= approved net − reserve, ≥ 0), basis ('savings_balance_at_cutoff' default, 'contributions_in_period', 'average_daily_balance'), eligibility_rules jsonb (require_active default true, min_eligible_centavos default 1, joined_before date null), approved_by/at per stage, created_by, created_at)`. Periods must not overlap. Defaults: Jan 1–Dec 31 of a given year.
  - `public.compute_net_profit(p_start date, p_end date) → table(category, amount)` + total: loan interest (Σ `repayment_allocations.interest_paid` with paid_on in period, net of any interest reversals if they exist), receipts by income category (fee, penalty, other_income), disbursements by expense category — approved only, reversals by their own booking date (D21), transfers/deposits/withdrawals/contributions/loan release excluded. Exact numeric.
  - Admin-only SECURITY DEFINER (`search_path=''`) RPCs: `create_profit_period(...)`, `update_profit_period_draft(...)` (draft only), `approve_net_profit(p_period, p_override_centavos default null, p_reason default null)` (snapshots computed profit; override requires non-whitespace reason; status → profit_approved), `approve_reserve(p_period, p_mode, p_value)` (fixed ≤ net profit; percent 0–100 with half-up rounding per D7; distributable = net − reserve ≥ 0; status → reserve_approved). Stage fields immutable once their stage is approved (trigger, all roles incl. owner); no DELETE/TRUNCATE ever.
  - `profit_period_adjustments(id, period_id, kind ('reopen','restatement'), reason not null, original_values jsonb, restated_values jsonb, adjustment_centavos numeric, requested_by/at, approved_by/at)` + `request_period_adjustment` / `approve_period_adjustment` (admin; D18 single-admin: approval may be the same admin but is flagged `self_approved`) — the only path to change a non-draft period; preserves original values. (Minimal: restatement of net profit/reserve for periods not yet `approved`; post-approval corrections deferred to S32 adjustment transactions — document.)
  - RLS admin-only (members will see their own share in S33); audited.
- [ ] pgTAP: compute_net_profit over a fixture (interest allocations in/out of period, fee/penalty/other receipts, expenses, a reversal booked in a later period affects that later period only, transfers/deposits/contributions excluded, pending/rejected excluded); stage workflow order enforced; override reason required; reserve fixed/percent math and bounds; distributable non-negative; stage immutability incl. owner; overlap rejected; adjustment path preserves originals and is audited; member/anon denied.
- [ ] UI `/admin/profit-sharing`: periods list + "New period" (defaults to calendar year), period page with stepper: (1) configure dates/basis/eligibility, (2) review computed income/expense/interest breakdown and approve net profit (optional override + reason), (3) reserve (fixed/percent) → distributable. Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Eligibility evaluation, weights, shares, report, final approval and posting (S32); member views (S33).

## Allowed Paths
- `supabase/migrations/*_profit_periods.sql`, `supabase/tests/**` (new file), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/profit-sharing/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M7
- Decisions: D6, D7, D9, D18, **D20, D21**
- Prior: pr/S23 (interest income in allocations), S27 (income_expense_summary; reversal-period note), S30

---
*Previous goals are archived in goals/<slice-id>.md*
