# Goal: S32 · Profit-sharing calculation, preliminary report & approval

**Status:** IN_PROGRESS
**Slice:** S32
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-29

## Objective
For a period whose distributable profit is approved (S31), evaluate member eligibility per the period's rules, compute each member's eligible contribution per the configured basis, weights, and exact shares (largest-remainder, D7/D20) so Σ shares = distributable profit to the centavo, produce the preliminary profit-sharing report with every owner-required column, let the admin review/adjust eligibility with reasons, and approve the final distribution — immutable afterwards. Posting is S33.

## Acceptance Criteria
- [ ] New migration `<ts>_profit_calculation.sql` (no edits to earlier migrations):
  - `eligible_contribution(p_member, p_period) → numeric` per basis (D20): `savings_balance_at_cutoff` (default) = verified regular contributions − withdrawals (net of reversals/adjustments) with txn_date ≤ cutoff, **excluding Profit-Sharing Credits** (D23; none exist yet, but code the exclusion against the S33 kind/table name to be introduced — define the kind/enum value now if needed); `contributions_in_period` = verified regular contributions (net of reversals) with period_start ≤ date ≤ cutoff; `average_daily_balance` = Σ over each day d in [period_start, cutoff] of savings balance at end of d ÷ number of days (exact rational, kept as numeric with enough scale; weights use exact values). Late-posted handling: contributions count by their txn_date (balances, not profit) — document; pending never.
  - `profit_share_runs(id, period_id unique per non-superseded run, run_no, status ('preliminary','approved','superseded'), basis, rules snapshot jsonb, distributable_centavos, total_eligible numeric, calculated_by/at, approved_by/at, self_approved, notes)` and `profit_share_lines(run_id, member_id, eligibility_status ('eligible','ineligible'), ineligibility_reason, eligible_amount numeric, weight numeric (exact ratio stored with high scale) , raw_share numeric (exact), floor_share_centavos bigint, rounding_adjustment_centavos bigint (0/1 per largest remainder), final_share_centavos bigint, admin_override ('include','exclude') null, override_reason)`; immutable once approved; superseded runs kept.
  - `calculate_profit_shares(p_period)` admin-only: requires period status reserve_approved (or calculated with no approved run); evaluates eligibility (require_active at cutoff using status history from audit or current status — document choice; min_eligible; joined_before), applies admin overrides from the previous preliminary run if re-run, computes shares with largest remainder (ties → lowest member code, deterministic), writes a new preliminary run (previous preliminary → superseded), sets period status `calculated`. Total eligible = 0 → error "no eligible members".
  - `set_profit_share_override(p_run, p_member, p_action, p_reason)` (preliminary only; reason required) then re-calculate; `approve_profit_share_run(p_run)` → run approved, period status `approved`, D18 self-approval flag if the approving admin's linked member has a line > 0.
  - Equal distribution must never be used as default (test).
  - RLS admin-only for runs/lines (member view of own line comes in S33); audited.
- [ ] pgTAP: for each basis, hand-computed fixture (3–4 members incl. one inactive, one below minimum, one with a reversal and a withdrawal, one late-joined) → exact eligible amounts, weights, shares; Σ final = distributable exactly; rounding adjustments are 0/1 and Σ adjustments = distributable − Σ floors; deterministic tie-break; overrides with reason; re-run supersedes; approve once; immutability incl. owner; period status transitions; member/anon denied; audit rows. Property-style pgTAP or Vitest: random weights → Σ exact.
- [ ] TS: `src/features/profit-sharing/calc.ts` mirroring the allocation for preview/cross-check (uses `allocate()` from money.ts) + Vitest cross-check against the pgTAP fixture numbers.
- [ ] UI on the period page: step (4) Calculate → preliminary report DataTable with all owner columns (Member ID, name, eligible amount, total eligible, weight %, net profit, reserve, distributable, calculated share, rounding adjustment, final share, eligibility status/reason), per-member breakdown drawer, include/exclude override with reason, re-calculate, Approve final (ConfirmDialog; self-approval warning). Totals row reconciles. Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Posting credits, savings integration, payouts, member view (S33). Reports/export (S37).

## Allowed Paths
- `supabase/migrations/*_profit_calculation.sql`, `supabase/tests/**` (new file), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/profit-sharing/**`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M7
- Decisions: D7, D9, D13, D18, **D20, D21, D22, D23**
- Prior: pr/S14–S18 (contributions/reversals), S31 (periods)

---
*Previous goals are archived in goals/<slice-id>.md*
