# Goal: S06 · Authentication & role routing

**Status:** IN_PROGRESS
**Slice:** S06
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Let users sign in and out with Supabase Auth, keep the session across reloads, route admins to the admin area and members to the member portal, block the wrong role from each area, and force a password change on first login when `profiles.must_change_password` is set.

## Acceptance Criteria
- [ ] React Router set up (`src/app/router.tsx`) with routes: `/login`, `/change-password`, `/admin/*` (admin only), `/portal/*` (member only), `/` redirecting by role, and a 404.
- [ ] `AuthProvider` (`src/app/auth/`) exposes `{session, profile, role, loading, signIn, signOut}`; subscribes to `onAuthStateChange`; loads the caller's own `profiles` row (role, must_change_password, member_id). Session persistence uses supabase-js defaults.
- [ ] Guards: `RequireAuth` → `/login` when signed out (remembers intended path); `RequireRole('admin'|'member')` → redirects the wrong role to their own home; `must_change_password = true` → every protected route redirects to `/change-password` until cleared.
- [ ] Login page (React Hook Form + Zod: valid email, non-empty password), shows auth errors without leaking which field was wrong; sign-out button.
- [ ] Change-password page: new password ≥ 8 chars + confirm match; calls `supabase.auth.updateUser({password})` then RPC `public.complete_password_change()`.
- [ ] New migration `<ts>_password_change_rpc.sql`: `public.complete_password_change()` SECURITY DEFINER, `search_path=''`, sets `must_change_password=false` only for `auth.uid()`'s own profile; EXECUTE granted to authenticated only (revoked from anon/public). No new UPDATE policy on profiles (per S04 audit note). pgTAP: member clears own flag; cannot affect others; anon cannot execute; role unchanged; change is audited.
- [ ] Component tests (Vitest + Testing Library, mocked auth context/supabase): signed-out → /login; member hitting /admin → /portal; admin hitting /portal → /admin; must_change_password → /change-password; login form validation; change-password validation.
- [ ] Placeholder pages `AdminHome` and `PortalHome` (real shells come in S07/S12). Supabase client imported lazily or mocked in tests so tests don't need env vars.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db` pass. Changed files ≤ 20; earlier migrations unedited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Layout/navigation shell, dashboards (S07, S12). Account creation (S10). Password reset by email.

## Allowed Paths
- `src/app/**`, `src/main.tsx`, `src/App.tsx`, `src/App.test.tsx`, `src/features/auth/**`, `src/components/ui/{input,label,card,form}.tsx`
- `supabase/migrations/*_password_change_rpc.sql`, `supabase/tests/**`, `src/lib/database.types.ts`
- `package.json`, `package-lock.json`

## Tags
security

## Context
- Spec: docs/SPEC.md §3, §5, §6; S04/S05 notes in pr/S04.md, pr/S05.md
- Seed users: admin@example.test, member.one@example.test, member.two@example.test / password123

---
*Previous goals are archived in goals/<slice-id>.md*
