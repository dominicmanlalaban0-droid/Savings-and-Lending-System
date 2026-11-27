# Goal: S08 · System settings

**Status:** IN_PROGRESS
**Slice:** S08
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Store the organisation's configurable rules in one admin-only, audited `system_settings` row (currency/locale, Member ID format, default interest, allocation order, grace/penalty, reserve %) seeded with the answered decisions, and give admins a settings page to view and change them.

## Acceptance Criteria
- [ ] New migration `<ts>_system_settings.sql`: single-row table `system_settings` (enforced: `id boolean primary key default true check (id)`), columns: `org_name text not null`, `currency text not null default 'PHP'`, `locale text not null default 'en-PH'`, `member_code_prefix text not null default 'M-'`, `member_code_digits int not null default 6 check 4..10`, `default_interest_rate_monthly numeric(7,4) not null default 0 check >= 0 and < 100` (percent per month, D2), `default_interest_method text check in ('flat','diminishing')` (D2), `allocation_order text[] not null default '{penalty,interest,principal}'` with a check that it is a permutation of those three (D3), `grace_period_days int not null default 5 check >= 0` (D4), `penalty_enabled boolean not null default false`, `penalty_rate_monthly numeric(7,4) not null default 0 check >= 0` (D4: no penalty), `reserve_percent numeric(5,2) not null default 0 check 0..100`, `updated_at`, `updated_by uuid`. Row inserted by the migration with the D1–D7 defaults.
- [ ] `revoke all` from anon/authenticated/service_role, then grant SELECT to authenticated and column UPDATE to authenticated; RLS: any authenticated user may SELECT (members need currency/locale), only `is_admin()` may UPDATE; no INSERT/DELETE for anyone; `audit.attach('public.system_settings')`; `updated_at`/`updated_by` set by trigger.
- [ ] Member code generation (S04) reads prefix/digits from settings for new members (new migration may `create or replace` the generator function — do not edit the S04 migration file); existing codes unchanged; pgTAP proves a prefix change affects only new members and the format check still holds.
- [ ] pgTAP: single row enforced (second insert fails); member can read, cannot update; anon cannot read; admin update works and is audited; invalid allocation order / negative rate / reserve > 100 rejected; DELETE impossible.
- [ ] Admin settings page `/admin/settings` (`src/features/settings/`): loads via TanStack Query, RHF + Zod form mirroring DB checks, rates entered as decimal strings (no float math), save → update, success/error toasts or inline messages; `useSettings()` hook exported for later slices. Component tests for validation and save call (mocked supabase).
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db` pass. Changed files ≤ 20; earlier migrations unedited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Using the settings in loan/interest code (S19+), penalty logic (D4: none), profit settings beyond reserve % (S31).

## Allowed Paths
- `supabase/migrations/*_system_settings.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/settings/**`, `src/app/router.tsx`, `src/app/pages.tsx`, `src/app/layout/nav.ts`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §3 A, §4 M4/M7, §8 (System Settings)
- Decisions: D1, D2, D3, D4, D7 in STATE.md; S04/S05 notes in pr/S04.md, pr/S05.md (revoke all + audit.attach on every new table)

---
*Previous goals are archived in goals/<slice-id>.md*
