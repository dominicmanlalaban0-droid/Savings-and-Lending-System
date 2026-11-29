# Goal: S32-FIX · Profit-share RPCs via API + deferred-trigger privilege sweep

**Status:** IN_PROGRESS
**Slice:** S32-FIX
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-29

## Objective
Fix the production-blocking bug found by the S37 audit: `calculate_profit_shares` called through the API (PostgREST, admin JWT) fails at commit with `42501 permission denied for function profit_ratio`, because the deferred constraint trigger `profit_share_runs_verify` executes as the calling role (`authenticated`) while EXECUTE on internal helpers is revoked. pgTAP did not catch it because tests run as the owner. Sweep every commit-time / deferred trigger and guard for the same class of bug, and add API-level end-to-end checks so it cannot regress. Also apply two S37 report label fixes.

## Acceptance Criteria
- [ ] New migration `<ts>_definer_trigger_fix.sql` (no edits to earlier migrations): `create or replace` the affected trigger functions as SECURITY DEFINER with `set search_path = ''` (fully-qualified names), keeping their logic byte-for-byte otherwise; EXECUTE on internal helpers stays revoked from API roles. Sweep: list every trigger function in `public`/`audit` that is DEFERRABLE/INITIALLY DEFERRED or calls a helper revoked from `authenticated`, and fix each that would fail under `authenticated` (document the list in the migration header with the decision per function).
- [ ] pgTAP: for each fixed function, a test that performs the triggering operation **as `set local role authenticated` with admin JWT claims** (not as owner) and succeeds; and that a member JWT still fails with 42501 at the RPC level; helper EXECUTE still revoked.
- [ ] REST end-to-end check (extend `scripts/check-member-isolation.mjs` or add `scripts/check-admin-flows.mjs` + npm script `test:api-flows`, wired into the same command chain): as admin via the real API — create profit period → approve net profit (override) → approve reserve → calculate → approve → post distribution (with confirm code) → verify credits; plus record contribution, withdrawal, reversal, loan apply→approve→release→repay, fund transfer, reconciliation — each must succeed through PostgREST; script exits non-zero on any failure. Clean-up not required (local data) but use unique codes/dates so re-runs work, or run after `db:reset`.
- [ ] S37 label fixes: Cash Position — total labelled "Total (all accounts)" plus an "Available funds (active accounts)" subtotal matching the dashboard; Income & Expenses — date filter labelled "Transaction date". Tests updated (these are S37 tests; edits limited to these labels).
- [ ] `npm run db:reset && npm run test:db && npm run test:isolation && npm run test:api-flows && npm run db:types && npm run lint && npm run typecheck && npm test && npm run build` pass. Changed files ≤ 20. Earlier tests unedited (except the S37 label assertions).
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- New features.

## Allowed Paths
- `supabase/migrations/*_definer_trigger_fix.sql`, `supabase/tests/**` (new file), `scripts/**`, `package.json`, `src/lib/database.types.ts`, `src/features/reports/**`

## Tags
money, security, migration

## Context
- pr/S32.md, pr/S33.md, pr/S37.md; migrations S22, S23, S28, S31, S32, S33, S33b (deferred checks)

---
*Previous goals are archived in goals/<slice-id>.md*
