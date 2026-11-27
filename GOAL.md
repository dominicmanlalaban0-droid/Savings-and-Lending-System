# Goal: S09 · Membership application (public)

**Status:** IN_PROGRESS
**Slice:** S09
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Let a prospective member submit a membership application from a public page without an account. Applications are stored as `Pending`, contain no residential address, can only be inserted (never read back or changed) by anonymous users, and have basic abuse protection.

## Acceptance Criteria
- [ ] New migration `<ts>_membership_applications.sql`: enum `application_status ('pending','approved','rejected')`; table `membership_applications(id uuid pk default gen_random_uuid(), full_name text not null (2–120 chars), contact_number text not null (PH-style digits/+/spaces/dashes, 7–20 chars), email text not null (basic format check, lowercased), notes text (≤ 1000 chars), status application_status not null default 'pending', submitted_at timestamptz not null default now(), reviewed_by uuid null, reviewed_at timestamptz null, review_remarks text null, member_id uuid null references members)`. **No address column.**
- [ ] `revoke all` from anon/authenticated/service_role; anon and authenticated get INSERT only on (full_name, contact_number, email, notes) — status/review fields cannot be set by them (always 'pending'); RLS: insert policy for anon+authenticated `with check (status = 'pending' and reviewed_by is null ...)`; admin SELECT/UPDATE via `is_admin()`; no SELECT for anon/members (insert returns no row: client must use `Prefer: return=minimal`); no DELETE for anyone. `audit.attach(...)`.
- [ ] Abuse protection (document the choice in the migration comment): DB-level rate limit — BEFORE INSERT trigger rejects a new pending application when the same lowercased email already has a pending application, and rejects when more than 20 applications were submitted in the last 10 minutes globally. pgTAP covers both.
- [ ] pgTAP: no `%address%` column; anon insert works and lands as pending even if status/reviewed_by supplied (rejected or ignored — test which); anon cannot SELECT/UPDATE/DELETE; member cannot read applications; admin can read and update; audit row written.
- [ ] Public page `/apply` (outside auth guards; link from `/login`): RHF + Zod form (name, contact number, email, notes), explicit note "We do not collect your home address", submit via supabase insert with `returning: 'minimal'` semantics, success screen, friendly errors (duplicate pending application, rate limited). Component tests for validation, success and error states (mocked client).
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db` pass. Changed files ≤ 20; earlier migrations unedited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Admin review queue and account creation (S10). Captcha service integration.

## Allowed Paths
- `supabase/migrations/*_membership_applications.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/membership/**`, `src/app/router.tsx`, `src/features/auth/LoginPage.tsx`, `src/app/**/*.test.tsx`

## Tags
security, migration

## Context
- Spec: docs/SPEC.md §4 M2 (registration workflow; "Do not collect a complete residential address")
- Rules: every new table → revoke all + RLS + audit.attach (docs/audit.md)

---
*Previous goals are archived in goals/<slice-id>.md*
