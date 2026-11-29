# Goal: S37b · Automatic reminders & member "Reminders / Upcoming Payments" (D29, D30)

**Status:** IN_PROGRESS
**Slice:** S37b
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-30

## Objective
Add the daily reminder engine on top of the S37a notification store (D29 "Reminders", D30): a single SQL source of reminder state for contribution schedule items (D27) and loan reminder dates (D19), a daily idempotent pg_cron job (Asia/Manila) that turns that state into de-duplicated in-app notifications, admin-configurable timing and per-type switches, and the member dashboard "Reminders / Upcoming Payments" section reading the SAME source. Reminders are informational only: they never post, approve, allocate or change any balance, schedule item or loan.

## Acceptance Criteria
- [ ] New migration `<ts>_reminders.sql` (timestamp after 20261129190000; no edits to earlier migrations):
  - Settings (on `system_settings` or a single-row `reminder_settings`, admin-editable via the existing settings RPC pattern, audited): `reminders_enabled` (default true), `contribution_reminders_enabled` (true), `loan_reminders_enabled` (true), `admin_schedule_digest_enabled` (true), `contribution_lead_days` (default 3, 0–14), `loan_lead_days` (default 3, 0–14), `reminder_timezone` (default 'Asia/Manila'; all reminder dates use `manila_today()` semantics — document that per-member time zones are not stored, every member is in Asia/Manila).
  - ONE read source, e.g. `public.reminder_items(p_today date)` (internal) returning per obligation: member_id, kind ('contribution'|'loan'), entity id + ref (schedule item / loan code), due_date, grace_until, amount_due_centavos (unpaid remainder of the item; for loans the D19 obligation shortfall if any), loan details (outstanding principal, accrued interest to p_today rounded half-up, total outstanding), official status (contribution items: `contribution_schedule_item_details.status` — never re-derived), reminder_status ('upcoming','due_today','grace_period','overdue'), days_to_due, days_left_in_grace, and the reminder stage due today ('lead','due_today','grace','grace_last_day','overdue', or null). Contribution rows only for items not fully allocated and only for members whose status is ACTIVE (D30); loan rows for released, not fully paid loans (any member status).
  - `run_daily_reminders(p_today date default public.manila_today())` (SECURITY DEFINER, search_path '', EXECUTE revoked from API roles) creates notifications from that source via `notify_member` / `notify_admins` with event keys per item and stage (e.g. `contrib_reminder:<item_id>:<stage>`, `loan_reminder:<loan_id>:<reminder_date>:<stage>`) so re-runs (same day or later) never duplicate. Contribution stages per D29: `lead` (lead days before due), `due_today`, `grace` (first day of grace while unpaid), `grace_last_day` (grace day 5, "last day"), `overdue` (after grace: states the item can no longer be paid and the next payment goes to the next eligible schedule item — never encourages paying the expired item). Loan stages: lead days before the reminder date, on the date, and after the date while the D19 obligation is not covered (loan ref, due date, outstanding principal, accrued interest, total outstanding, amount due). Admin: one daily digest (`admin_schedule_digest:<date>`) with counts of items due soon / in grace / newly overdue and loans with uncovered obligations, only when non-zero (D29 admin "contribution schedules" events; D30 leaves the admin side unchanged).
  - Fully paid items / covered loan obligations / fully paid loans produce no further reminders. Inactive/suspended members get no contribution reminders; on reactivation, reminders resume only for items still eligible under D27 (stages already passed are not back-filled — document). Missed days (job did not run) do not produce a burst of stale stage notices: only the stage due on p_today, plus `overdue` if not yet sent (document).
  - pg_cron job `reminders-daily` scheduled after `overdue-daily` (e.g. `15 16 * * *` UTC = 00:15 Manila), same guarded pattern as S25 (notice if pg_cron unavailable).
  - Read RPCs `my_reminders()` (member: own active obligations, nearest first) and `member_reminders(p_member_id)` (admin) returning rows from the same source; no API writes.
- [ ] pgTAP (explicit dates via the `app.manila_today_override` test override): each contribution stage fires on the correct day (incl. a Feb last-day item); payment before the due date stops later stages; partial payment keeps reminding with the remaining amount; overdue notice says the item can no longer be paid; inactive and suspended members get none, a reactivated member resumes; loan lead/on-date/after-date stages with principal/interest/total/amount due matching `loan_balances` / `loan_quote`; covered obligation → no after-date notice; re-run same day and next day → no duplicates; settings switches and lead days honoured; admin digest counts; `run_daily_reminders` has zero financial effect (snapshot of balances, ledger, schedule allocations, loans, loan_state); API roles cannot execute the runner; `my_reminders` isolation (member sees only own; anon nothing); earlier tests unchanged.
- [ ] UI: member dashboard "Reminders / Upcoming Payments" section from `my_reminders()` — nearest first, colour-coded status badge (Upcoming, Due Today, Grace Period, Overdue/Unpaid), days remaining to due and in grace, grace-expiry warning, expired notice wording per D27, loan details, click-through to the item/loan, empty state; admin settings card for reminder switches and lead days. Component tests.
- [ ] `scripts/check-admin-flows.mjs` or `scripts/check-member-isolation.mjs`: `my_reminders` via real member JWTs returns only own rows; runner not callable via REST.
- [ ] `npm run db:reset && npm run test:db && npm run test:isolation && npm run test:api-flows && npm run db:types && npm run lint && npm run typecheck && npm test && npm run build` pass. Changed files ≤ 20 — if impossible, STOP and propose a split.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Withdrawal requests (S37c), financial/system alerts (S37d), email/SMS, per-member time zones.

## Allowed Paths
- `supabase/migrations/*_reminders.sql`, `supabase/tests/**` (new file), `src/lib/database.types.ts`, `src/features/{notifications,portal,settings,dashboard}/**`, `src/app/router.tsx`, `src/app/**/*.test.tsx`, `scripts/**`

## Tags
security, migration, ui

## Context
- Decisions: **D29 (Reminders), D30**, D19, D26, D27, D28 (full text in STATE.md)
- Prior: pr/S25 (overdue job), pr/S33b (schedules), pr/S37a (notification store in `20261129190000_notifications.sql`; internal helpers notify / notify_admins / notify_member; categories include 'schedules' and 'loans'; contribution notices word item status from `contribution_schedule_item_details.status` — reminders must do the same and never call an overdue item payable).
- D30: inactive/suspended members get no contribution reminders; records untouched; reminders resume on reactivation; the dashboard reminder area follows the same rule.

---
*Previous goals are archived in goals/<slice-id>.md*
