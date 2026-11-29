# Goal: S33 · Profit-share posting (D23/D24) & profit-share views

**Status:** IN_PROGRESS
**Slice:** S33
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-29

## Objective
Post an approved profit-sharing batch only after the admin explicitly clicks "Post Distribution" and confirms (D24), creating one Profit-Sharing Credit per eligible member in their savings (D23), atomically and idempotently; integrate credits into savings balances/statements/reports with separate totals; allow later payout via normal withdrawals; and provide the admin summary and member "my profit share" views.

## Acceptance Criteria
- [ ] New migration `<ts>_profit_share_posting.sql` (no edits to earlier migrations; override views/functions via create or replace):
  - Table `profit_share_credits(id uuid pk, credit_code 'PSC-000001', run_id, period_id, member_id, amount_centavos bigint > 0, posted_on date, posted_by, posted_at, unique (run_id, member_id), reverses_credit_id null unique, reason null)`; immutable; RLS member-own / admin-all; audited. Not a ledger cash movement (no `financial_transactions` row — the profit was already earned in the funds; document) **unless** the builder finds the ledger model requires a liability/equity entry — then explain; default: no cash ledger row.
  - `public.post_profit_share_distribution(p_run_id, p_confirm_code text)` admin-only SECURITY DEFINER (`search_path=''`): requires run `approved` (period status approved), requires `p_confirm_code` = the run's period_code (explicit confirmation), re-checks `profit_share_run_is_current` (books unchanged) and that Σ lines = distributable; in ONE transaction inserts one credit per eligible line with final share > 0, sets run/period status `posted`, posted_by/at; idempotent: a second call returns the existing result without duplicating (unique constraint + status check); any failure rolls back everything. D18 self flag carried to the posting record if the posting admin's linked member receives a credit.
  - `public.profit_share_posting_summary(p_run_id)` (admin, read-only): financial year/period, total distributable profit, number of eligible members, total distribution amount, reserve allocation, total amount to be credited, already_posted flag — for the confirmation dialog.
  - Savings integration (D23): `member_contribution_totals` (create or replace, same existing columns plus `total_profit_share_credits_centavos`, `total_adjustments_centavos` if applicable) and `member_savings_centavos()`: current savings = contributions − withdrawals + profit-share credits (net of credit reversals); **eligible contribution bases (S32 functions) keep excluding credits** — add a pgTAP proof; withdrawals (S14/D9 limit) may draw on credits. Monthly/portal history shows credits as their own type.
  - Corrections: `reverse_profit_share_credit(p_credit_id, p_reason)` admin-only (reason required, D18 flag, audited; D9: cannot push savings below zero) — no edits/deletes ever; posted batch immutable.
  - Dashboard (S30) Total Savings includes credits (update RPC via create or replace + its test expectation in a NEW test file if S30's file asserts old value — do not edit old tests; if an old test breaks, report).
- [ ] pgTAP: post requires approved run + correct confirm code; approval alone never posts; posting creates exactly one credit per eligible member with exact final shares, Σ = distributable; second post is a no-op (no duplicates); forced failure mid-post rolls back all; stale books refuse posting; posted batch/credits immutable incl. owner; credit increases savings and appears in totals; eligible bases exclude credits (next-period calculation unaffected); withdrawal can use credit; reversal path; member sees own credits only; anon none; audit rows.
- [ ] UI: period page step (5) "Post Distribution" button (enabled only when "Approved – Ready to Post") → confirmation dialog showing the D24 summary fields + warning "Posting cannot be casually undone" + type-the-period-code confirm → status "Posted". Admin profit-share summary page (per period: totals, members, credits). Member portal "Profit Share" page: own credits per year with amount, period, weight %, and the breakdown line (D20 transparency); portal savings history shows credits. Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Reports/export (S37). Scheduled/automatic posting (D24: never).

## Allowed Paths
- `supabase/migrations/*_profit_share_posting.sql`, `supabase/tests/**` (new file), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/profit-sharing/**`, `src/features/portal/**`, `src/features/contributions/**` (savings totals display), `src/features/dashboard/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M7, §5 (View annual profit share)
- Decisions: D9, D13, D18, D20, **D23, D24**
- Prior: pr/S14–S18, S30, S31, S32

---
*Previous goals are archived in goals/<slice-id>.md*
