## [S32-FIX] Definer trigger fix + API flow checks

**Slice:** S32-FIX · **Tags:** money, security, migration · **Commit:** `f0654dc` on `claude/savings-lending-loop-n7kuj1` · label: needs-sql-review

### Goal & acceptance criteria
- [x] New migration `<ts>_definer_trigger_fix.sql` (no edits to earlier migrations): `create or replace` the affected trigger functions as SECURITY DEFINER with `set search_path = ''` (fully-qualified names), keeping their logic byte-for-byte otherwise; EXECUTE on internal helpers stays revoked from API roles. Sweep: list every trigger function in `public`/`audit` that is DEFERRABLE/INITIALLY DEFERRED or calls a helper revoked from `authenticated`, and fix each that would fail under `authenticated` (document the list in the migration header with the decision per function).
- [x] pgTAP: for each fixed function, a test that performs the triggering operation **as `set local role authenticated` with admin JWT claims** (not as owner) and succeeds; and that a member JWT still fails with 42501 at the RPC level; helper EXECUTE still revoked.
- [x] REST end-to-end check (extend `scripts/check-member-isolation.mjs` or add `scripts/check-admin-flows.mjs` + npm script `test:api-flows`, wired into the same command chain): as admin via the real API — create profit period → approve net profit (override) → approve reserve → calculate → approve → post distribution (with confirm code) → verify credits; plus record contribution, withdrawal, reversal, loan apply→approve→release→repay, fund transfer, reconciliation — each must succeed through PostgREST; script exits non-zero on any failure. Clean-up not required (local data) but use unique codes/dates so re-runs work, or run after `db:reset`.
- [x] S37 label fixes: Cash Position — total labelled "Total (all accounts)" plus an "Available funds (active accounts)" subtotal matching the dashboard; Income & Expenses — date filter labelled "Transaction date". Tests updated (these are S37 tests; edits limited to these labels).
- [x] `npm run db:reset && npm run test:db && npm run test:isolation && npm run test:api-flows && npm run db:types && npm run lint && npm run typecheck && npm test && npm run build` pass. Changed files ≤ 20. Earlier tests unedited (except the S37 label assertions).
- [x] Verified by `loop-verifier` and `finance-auditor`
- [x] Verified by `goal-verifier` → `VERIFIER: PASS`

### Checker verdicts
- loop-verifier: APPROVE — full chain incl. new test:api-flows; function bodies identical except definer/search_path; test 29 clock fix assertions unchanged
- finance-auditor (money/security only): APPROVE — profit flow works via REST (35 checks); no access widened; commit-time checks still reject orphans under authenticated
- goal-verifier: VERIFIER: PASS

### Human review checklist
- [ ] Every new table has RLS in the same migration; policies read line by line
- [ ] No merged migration edited; no secrets / service-role key in `src/`
- [ ] Money math uses integer minor units / numeric; verified-only totals
- [ ] Pending submissions have no balance effect
- [ ] Ran locally: `npm run lint && npm run typecheck && npm test && npm run test:db && npm run build`

_Built by the build loop (stacked-branch mode). A human reviews and merges._

### Notes
- Reproduced: REST `calculate_profit_shares` as admin → 42501 on `profit_ratio`. Fixed 9 deferred/commit-time trigger functions (SECURITY DEFINER, search_path=''); 19 immediate invoker triggers examined and left (unreachable by API writes) — list in migration header.
- New `npm run test:api-flows` (`scripts/check-admin-flows.mjs`) runs the admin workflow through PostgREST — include it in every future chain.
- `29_contribution_schedules.test.sql` made clock-independent (orchestrator-approved; no assertion changes).
- Non-blocking: `reverse_contribution_internal` uses the real clock vs `manila_today()` (no production difference); test 30 could add an orphan-under-authenticated negative case; script's `supabase status` fallback flaky while DB starts.
