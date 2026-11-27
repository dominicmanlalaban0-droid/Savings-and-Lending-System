# Goal: S11 · Member management

**Status:** IN_PROGRESS
**Slice:** S11
**Owner:** build-loop (slice-builder → loop-verifier)
**Target Date:** 2026-11-27

## Objective
Give admins a searchable, filterable member directory and a member profile page where they can view and edit member details, activate/deactivate members, keep notes, and see a (placeholder) financial summary — using only the access rules already in the database.

## Acceptance Criteria
- [ ] `/admin/members`: DataTable of members (Member ID, full name, contact number, email, date joined, status badge) with text search (name/ID/email), status filter (active/inactive/suspended), sort and pagination; row click → profile.
- [ ] `/admin/members/:id`: profile view showing all M2 fields; Edit (FormModal, RHF + Zod: full_name required 2–120, contact number pattern, email format, notes ≤ 1000) updates `members` via supabase; Member ID and date joined are read-only; no address field anywhere.
- [ ] Activate / Deactivate / Suspend via ConfirmDialog (status update); no delete action exists in the UI.
- [ ] "Financial summary" panel with placeholder values (Total Contributions, Total Savings, Active Loans, Outstanding Principal, Outstanding Interest) labelled "available after contributions/loans modules" — values typed as `Centavos`, formatted with `formatPHP`.
- [ ] Data hooks in `src/features/members/` using TanStack Query (`useMembers`, `useMember`, `useUpdateMember`) with cache invalidation after update.
- [ ] Component tests (mocked client): search/filter, edit validation and update payload (only editable fields sent), status change confirm, read-only Member ID, no delete button, no address field.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass. Changed files ≤ 20. No DB changes.
- [ ] Verified by `loop-verifier`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Real financial figures (S17/S26). Creating members directly (only via S10 approval). DB/RLS changes.

## Allowed Paths
- `src/features/members/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `src/components/ui/**` (only small additions)

## Tags
ui

## Context
- Spec: docs/SPEC.md §4 M2 features + member information
- Existing access: admins have SELECT/INSERT/UPDATE on members, no DELETE (S05).

---
*Previous goals are archived in goals/<slice-id>.md*
