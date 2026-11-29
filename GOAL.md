# Goal: S33b · Contribution schedules & advance payments (D27)

**Status:** IN_PROGRESS
**Slice:** S33b
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-29

## Objective
Implement members' contribution schedules and the owner's allocation policy (D26 §1, D27): semi-monthly default (₱500 on the 15th and last day), admin-configurable with per-member approved overrides; every verified contribution is automatically allocated to schedule items by its actual receipt date — only items still within their 5-day grace, earliest first, then future items as Paid in Advance, with partials; expired unpaid items stay Overdue forever; previews before submission/confirmation. Schedules are tracking only — they never change savings, balances or profit-sharing.

## Acceptance Criteria
- [ ] New migration `<ts>_contribution_schedules.sql` (no edits to earlier migrations):
  - Settings: `contribution_schedule_default (amount_centavos default 50000, due_days int[] default '{15,31}' where 31 = last day of month, grace_days default 5)` (single row or columns on `system_settings`), admin-editable, audited.
  - `member_contribution_plans(id, member_id, amount_centavos, due_days int[], effective_from date, effective_to date null, reason text not null, approved_by, approved_at)` — per-member approved arrangements; no overlapping effective ranges per member; immutable once effective (end-date + new plan to change); audited.
  - `contribution_schedule_items(id, member_id, due_date, amount_due_centavos, grace_until date (= due + grace_days), amount_allocated_centavos (derived/stored), status ('unpaid','partially_paid','paid','paid_in_advance','overdue'), unique (member_id, due_date))` generated for each member from max(join date, plan/default effective date) up to a horizon (e.g. 12 months ahead) by an idempotent `ensure_contribution_schedule(p_member, p_through date)`; status derived from allocations and Manila today (overdue = grace_until < today and allocated < due).
  - `contribution_schedule_allocations(contribution_id, schedule_item_id, amount_centavos, allocated_at)` immutable; Σ per contribution = contribution amount except any remainder beyond the horizon (extend horizon instead — never drop money); created automatically in the same transaction as the verified contribution posting (create or replace the shared posting path from S16/S33, keeping all earlier behaviour); allocation rule exactly per D27 using the contribution's actual receipt date (txn_date): eligible items = grace_until ≥ receipt date and not fully allocated, ordered by due_date; items with due_date > receipt date that get money are `paid_in_advance` (until their due date passes, then `paid`); leftover smaller than an installment → partial on next item. Never allocate to an item whose grace expired before the receipt date.
  - Withdrawals, reversals: a reversal of a contribution reverses its allocations (items recompute; may become overdue if past grace — document); withdrawals do not touch allocations.
  - Read RPCs: `preview_contribution_allocation(p_member, p_amount_centavos, p_receipt_date)` (admin + the member for themselves) returning the items and amounts it would cover; `member_contribution_schedule(p_member, p_from, p_to)`.
  - RLS: members see own plans/items/allocations; admin all; no API writes except via admin RPCs; audited.
- [ ] pgTAP (explicit dates; use the S33a test override where today matters): default schedule generation incl. Feb last day and 30/31-day months; owner's example (due Nov 15, pay Nov 22 → applied to Nov 30, Nov 15 stays overdue); payment within grace (Nov 19) → Nov 15; ₱1,000 on Nov 29 → Nov 30 + Dec 15 (paid in advance); ₱1,700 → partial; per-member override amount; overlapping plans rejected; reversal undoes allocations; overdue never cleared by later payments; schedules have zero effect on savings, totals, eligible base, dashboard (snapshot compare); member isolation; audit rows; all earlier tests unchanged.
- [ ] UI: admin settings for default schedule; member profile "Contribution plan" (approved override with reason); member portal schedule view (status badges: Paid, Partially Paid, Paid in Advance, Unpaid, Overdue) and, on the payment confirmation form, a live preview "This payment will be applied to: …" (from the preview RPC) before submission; admin record/verify dialogs show the same preview before confirming; admin dashboard/members list show overdue contribution counts. Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20 — if impossible, STOP and propose a split (e.g. S33b-1 DB + preview RPC, S33b-2 UI).
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Reports/export of schedules (S35). Notifications.

## Allowed Paths
- `supabase/migrations/*_contribution_schedules.sql`, `supabase/tests/**` (new file), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/{contributions,payments,portal,members,settings,dashboard}/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Decisions: D9, D13, D25, **D26, D27** (full text in STATE.md)
- Prior: pr/S14–S18, S33, S33a

---
*Previous goals are archived in goals/<slice-id>.md*
