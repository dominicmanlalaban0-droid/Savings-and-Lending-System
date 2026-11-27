# Goal: S04 · Core schema: profiles, roles, members

**Status:** IN_PROGRESS
**Slice:** S04
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Create the identity and membership core: `profiles` (1:1 with `auth.users`, role `admin|member`), `members` (spec M2 fields, no residential address), a member-status enum, DB-generated human-readable Member IDs, and RLS so members see only their own rows and admins see everything. This is the security foundation every later table copies.

## Acceptance Criteria
- [ ] One new migration `supabase/migrations/<ts>_core_schema.sql` creating: enum `app_role ('admin','member')`, enum `member_status ('active','inactive','suspended')`; table `profiles(id uuid pk references auth.users on delete cascade, role app_role not null default 'member', must_change_password boolean not null default false, member_id uuid null unique references members, created_at, updated_at)`; table `members(id uuid pk default gen_random_uuid(), member_code text unique not null default generated, full_name text not null, contact_number text, email text, date_joined date not null default current_date, status member_status not null default 'active', notes text, created_at, updated_at)`. **No address column of any kind.**
- [ ] Member code generated in DB from a sequence, format `M-000123` (6-digit zero-padded), via a default or BEFORE INSERT trigger; not client-settable on insert (client value is overwritten or rejected) and immutable on update.
- [ ] `updated_at` maintained by trigger on both tables.
- [ ] Helper `public.is_admin()` (SECURITY DEFINER, `set search_path = ''`, stable) returns true iff the caller's profile role is admin; `public.current_member_id()` returns the caller's linked member id.
- [ ] RLS enabled on both tables in the same migration. Policies: admin full access; authenticated member may SELECT only own `profiles` row and only own `members` row; members cannot INSERT/UPDATE/DELETE either table (in particular cannot change own role); anon has no access. Revoke default table privileges from `anon` where appropriate.
- [ ] A new auth user automatically gets a `profiles` row (role member) via trigger on `auth.users` insert (SECURITY DEFINER).
- [ ] pgTAP tests in `supabase/tests/` prove: tables/columns exist and no column name matches `%address%`; member code format and uniqueness and immutability; is_admin true/false; member A cannot read member B (members and profiles); member cannot update own role; anon reads nothing; admin reads all. Use `set local role authenticated` + `set local request.jwt.claims` to simulate users.
- [ ] `supabase/seed.sql` adds fake-only data: 1 admin (admin@example.test) and 2 members, all with obviously fake names; auth users created via SQL insert into `auth.users` (local only).
- [ ] `src/lib/database.types.ts` regenerated with `npm run db:types`.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Audit triggers (S05), auth UI (S06), applications (S09), settings-driven code format (S08 may later read format from settings).

## Allowed Paths
- `supabase/migrations/*_core_schema.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`, `supabase/migrations/.gitkeep` (may delete)

## Tags
security, migration

## Context
- Spec: docs/SPEC.md §3, §4 M2, §6, §8 (Users, Members)
- Env: `export SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io` before supabase commands; local stack `savings-lending` may already be running (`docker ps`); start with `npx supabase start -x studio,imgproxy,vector,logflare,supavisor,edge-runtime,mailpit` if not.

---
*Previous goals are archived in goals/<slice-id>.md*
