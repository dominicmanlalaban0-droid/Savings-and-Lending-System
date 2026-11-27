# Goal: S10 · Application review & account creation

**Status:** IN_PROGRESS
**Slice:** S10
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Give admins a queue of pending membership applications to approve or reject with remarks. Approval atomically creates the `members` row (DB-generated Member ID), an auth user with a one-time temporary password, links the profile, flags `must_change_password`, and marks the application approved — all server-side in a Supabase Edge Function using the service-role key, which never reaches the browser.

## Acceptance Criteria
- [ ] Edge Function `supabase/functions/approve-application/index.ts` (Deno): verifies the caller's JWT and that the caller `is_admin()` (via a DB check with the caller's token, not trusting a body field); validates body `{application_id, remarks?}`; creates the auth user with `auth.admin.createUser({email, password: <crypto-random ≥ 16 chars>, email_confirm: true})`; calls a DB function to finish; returns `{member_code, email, temporary_password}` exactly once. On any failure after user creation, deletes the created auth user (compensation) so no orphan accounts remain. Service-role key read from `Deno.env` only.
- [ ] New migration `<ts>_application_review.sql`: `public.finalize_application_approval(p_application_id uuid, p_user_id uuid, p_remarks text)` — SECURITY DEFINER, `search_path=''`, EXECUTE granted to `service_role` only; in one transaction: locks the application row, requires status pending, inserts `members` (full_name, contact_number, email from the application; status active), sets `profiles.member_id` + `must_change_password=true` for `p_user_id`, updates the application to approved with member_id. Also `public.reject_application(p_application_id uuid, p_remarks text)` callable by admins only (remarks required). After a decision, `member_id` and `status` are immutable (closes S09 note 3). Temporary password is never stored in any table.
- [ ] Audit: member insert, profile update and application update are audited (existing triggers); the approving admin is recorded as `reviewed_by` (passed through from the verified JWT — use `request.jwt.claims` or an explicit `p_admin_id` validated as admin).
- [ ] pgTAP: finalize as service_role creates member + links profile + approves; double approval fails; approving a rejected application fails; authenticated/anon cannot execute finalize; member cannot reject; reject requires remarks; member_id immutable after decision.
- [ ] Admin UI `/admin/applications` (`src/features/membership/`): DataTable of applications (filter by status), Approve (ConfirmDialog → calls the function via `supabase.functions.invoke`) and Reject (FormModal with required remarks). After approval, show the temporary password once in a dialog with copy button and a warning that it won't be shown again; it is not kept in query cache/state after closing. Component tests with mocked client.
- [ ] Edge Function test: a Deno or Vitest unit test of the function's request handling (auth rejected for non-admin, validation, compensation on finalize failure) with injected dependencies; plus, if the local edge runtime is available, a manual live check (`supabase functions serve`) recorded in the report.
- [ ] `grep -r service_role src/` finds nothing except generated types. `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db` pass. Changed files ≤ 20; earlier migrations unedited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Emailing credentials (spec: admin provides them manually). Member directory/editing (S11).

## Allowed Paths
- `supabase/functions/approve-application/**`, `supabase/functions/_shared/**`, `supabase/config.toml` (function config only)
- `supabase/migrations/*_application_review.sql`, `supabase/tests/**`, `src/lib/database.types.ts`
- `src/features/membership/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`
- `eslint.config.js`, `tsconfig.json` (only to exclude `supabase/functions` from the Vite/TS app build if needed), `package.json`, `package-lock.json`

## Tags
security

## Context
- Spec: docs/SPEC.md §4 M2 workflow steps 3–6, §6
- Notes: pr/S04.md (no permissive profile policies), pr/S06.md, pr/S09.md
- Env: `export SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`. The stack was started with `-x ... edge-runtime ...`; for live function testing restart without excluding edge-runtime.

---
*Previous goals are archived in goals/<slice-id>.md*
