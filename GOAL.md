# Goal: S05 · Audit log

**Status:** IN_PROGRESS
**Slice:** S05
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Add an append-only `audit_logs` table and a generic audit trigger that records who changed what (before/after JSON) on every business table, attach it to `members` and `profiles`, and document how later slices attach it. Also close the S04 audit follow-up: admins must not hard-delete `members` (use status `inactive` instead).

## Acceptance Criteria
- [ ] New migration `<ts>_audit_log.sql`: table `audit_logs(id bigint generated always as identity pk, occurred_at timestamptz not null default now(), actor_id uuid null (auth.uid()), actor_role text, action text check in ('INSERT','UPDATE','DELETE'), table_name text not null, record_id text, old_data jsonb, new_data jsonb, changed_fields text[])`, indexed on (table_name, record_id) and occurred_at.
- [ ] RLS enabled in the same migration; admins can SELECT; members/anon cannot read; **no role (anon, authenticated, service_role) has INSERT/UPDATE/DELETE/TRUNCATE privilege** on `audit_logs`; a BEFORE UPDATE/DELETE/TRUNCATE trigger raises an exception even for the table owner (belt and braces). pgTAP proves each.
- [ ] Generic trigger function `audit.log_change()` (SECURITY DEFINER, `search_path = ''`) writes one row per INSERT/UPDATE/DELETE with actor from `auth.uid()`, `changed_fields` for updates, and skips no-op updates (old = new). Helper `audit.attach(regclass)` (or documented SQL snippet) attaches it.
- [ ] Trigger attached to `members` and `profiles`; pgTAP proves insert/update/delete on each produce correct audit rows with actor id when run under a simulated admin JWT.
- [ ] Hard DELETE on `members` blocked for app roles (revoke DELETE from authenticated on members and drop/replace any admin delete path); pgTAP proves admin DELETE fails and setting status 'inactive' works and is audited.
- [ ] `supabase/README.md` (or `docs/audit.md`) documents: every new business table must call `audit.attach('<table>')` in its creating migration.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db` pass. Changed files ≤ 20. Earlier migrations not edited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Audit log viewer UI (S39). Auditing of tables that don't exist yet.

## Allowed Paths
- `supabase/migrations/*_audit_log.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`, `docs/audit.md`

## Tags
security, migration

## Context
- Spec: docs/SPEC.md §6, §8 (Audit Logs); S04 audit notes in pr/S04.md
- Env: `export SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`; stack `savings-lending` running.

---
*Previous goals are archived in goals/<slice-id>.md*
