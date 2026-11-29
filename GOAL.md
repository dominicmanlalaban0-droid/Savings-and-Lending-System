# Goal: S37a · In-app notifications core & event alerts (D29)

**Status:** IN_PROGRESS
**Slice:** S37a
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-29

## Objective
Build the single in-app notification system (D28/D29) — data model, delivery from database events, the bell with unread badge, inbox/history with category filters and severity ordering, mark read / mark all read, de-duplication — and wire every admin and member event for features that already exist. Notifications are informational only and never change financial data. (Reminders = S37b, withdrawal requests = S37c, financial/system alerts = S37d.)

## Acceptance Criteria
- [ ] New migration `<ts>_notifications.sql` (no edits to earlier migrations):
  - `notifications(id, recipient_profile_id, audience ('admin','member'), category ('membership','contributions','loans','withdrawals','profit_sharing','schedules','financial','system','account'), severity ('critical','action','info'), event_key text not null, title, body, entity_type, entity_id, entity_ref text (human code), link_path text, status_label text, created_at, read_at null, unique (recipient_profile_id, event_key))` — `event_key` dedupes (e.g. `payment_submitted:<id>`). RLS: recipients read only their own; only `read_at` updatable by the recipient via `mark_notification_read(id)` / `mark_all_notifications_read(p_category default null)` RPCs; no other API writes; immutable otherwise; audited? (decide: audit read flags = noisy → document choice; inserts audited).
  - Admin audience fan-out: every active admin profile receives admin notifications.
  - Internal SECURITY DEFINER `notify(...)` helper (EXECUTE revoked from API roles) + AFTER triggers on existing tables to raise D29 events available today:
    - Admin: membership application submitted; contribution payment submitted (awaiting verification); payment verified / rejected (+reason); loan application submitted; loan approved (awaiting disbursement); loan repayment submission awaiting verification; profit-share run calculated (awaiting review), approved (awaiting posting — "Approved – Ready to Post"), posted.
    - Member: membership application approved/rejected (to the new member account when created; rejected applicants have no account — skip & document); payment submission received; payment verified & posted / rejected (+reason); D27 allocation outcome when a late payment went to the next eligible schedule and when an advance payment covered future items; loan application submitted; loan approved/rejected; loan released (disbursement confirmation); repayment submission received; repayment verified & posted with updated outstanding principal/interest; profit-share credit posted (amount, year, credit code); password changed; account status changed (active/inactive/suspended).
  - Notification text never presents pending as completed; D27-consistent wording.
  - Notification insert failures must never roll back the financial transaction? → **No**: notifications are written in the same transaction (atomic); document; triggers must be robust (no exceptions on missing optional data).
- [ ] pgTAP: each wired event creates exactly one notification per intended recipient with correct category/severity/link/ref; re-running the same event does not duplicate (event_key); members see only their own; admins see admin ones; mark read / mark all (incl. by category); no API insert/update/delete except read RPCs; notifications cause zero financial effect (snapshot); existing tests unchanged.
- [ ] UI: `NotificationBell` in the AppLayout header for both admin and member (unread badge, dropdown of latest 10, severity icons/colours, critical & action first), `/admin/notifications` and `/portal/notifications` inbox pages (category filter, read/unread filter, mark read, mark all read, pagination, click → link). Polling via TanStack Query (e.g. 30 s) — realtime optional. Component tests.
- [ ] API flow check: extend `scripts/check-admin-flows.mjs` so the flows assert the expected notifications appear for admin and member.
- [ ] `npm run db:reset && npm run test:db && npm run test:isolation && npm run test:api-flows && npm run db:types && npm run lint && npm run typecheck && npm test && npm run build` pass. Changed files ≤ 20 — if impossible, STOP and propose a split.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Scheduled reminders + dashboard reminders (S37b), withdrawal requests (S37c), financial/system alerts (S37d), email/SMS.

## Allowed Paths
- `supabase/migrations/*_notifications.sql`, `supabase/tests/**` (new file), `src/lib/database.types.ts`, `src/features/notifications/**`, `src/app/layout/**`, `src/app/router.tsx`, `src/app/**/*.test.tsx`, `scripts/**`

## Tags
security, migration, ui

## Context
- Decisions: **D28, D29** (full text in STATE.md), D18, D22, D24, D26, D27
- Prior: pr/S32-FIX (definer pattern for triggers; API flow checks)

---
*Previous goals are archived in goals/<slice-id>.md*
