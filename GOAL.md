# Goal: S12 · Member portal shell

**Status:** IN_PROGRESS
**Slice:** S12
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Give each member a portal dashboard showing the spec §5 cards for their own account only (placeholder figures until the contributions and loans modules exist), plus a read-only "My profile" page — with data isolation enforced by RLS in the database, proven by tests that use real member sessions, not just UI filtering.

## Acceptance Criteria
- [ ] `/portal` dashboard (`src/features/portal/`): StatCards for Total Contributions, Total Savings, Active Loans, Outstanding Principal, Outstanding Interest, Next Payment Due, and a Recent Transactions list (empty state) — placeholder values typed `Centavos`/dates, labelled as available after the respective modules; header greets the member by name with Member ID.
- [ ] `/portal/profile`: read-only view of the member's own `members` row (Member ID, full name, contact number, email, date joined, status); no address; no edit controls.
- [ ] Data hook `useMyMember()` reads the caller's member via `profiles.member_id` → `members` (no client-side filtering by an ID taken from the URL or local state; queries rely on RLS).
- [ ] pgTAP test `supabase/tests/*_member_isolation.test.sql`: with simulated member JWTs, member A selecting `members`/`profiles`/`membership_applications`/`audit_logs`/`system_settings` gets only own rows (or none where applicable); querying member B's id explicitly returns 0 rows; members cannot call admin-only RPCs (`reject_application`, `next_member_code`).
- [ ] Live REST isolation test as a script `scripts/check-member-isolation.mjs` (Node, uses local anon key from `npx supabase status -o env`, signs in member.one and member.two from seed, asserts each sees only own member/profile and 0 rows for the other's id, exits non-zero on failure); run it and include output in the report. Add npm script `test:isolation`.
- [ ] Component tests (mocked client): dashboard renders all §5 cards and greeting; profile shows own data, no edit/delete controls, no address.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db` pass. Changed files ≤ 20. No new migrations unless a missing RLS gap is found (then add one, and report it).
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Real financial figures (S17, S26, S33). Payment submission (S15). Loan application (S20).

## Allowed Paths
- `src/features/portal/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`
- `supabase/tests/**`, `supabase/migrations/*_member_isolation*.sql` (only if a gap is found)
- `scripts/check-member-isolation.mjs`, `package.json`

## Tags
security, ui

## Context
- Spec: docs/SPEC.md §5, §6
- Seed users: member.one@example.test / member.two@example.test / admin@example.test, password123

---
*Previous goals are archived in goals/<slice-id>.md*
