# Goal: S29 · Reconciliation

**Status:** IN_PROGRESS
**Slice:** S29
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Let the treasurer record the actual counted cash or bank/e-wallet statement balance for a fund location on a date, see the variance against the ledger balance as of that date, and keep an immutable reconciliation history (spec §11: "Financial balances reconcile with actual funds").

## Acceptance Criteria
- [ ] New migration `<ts>_reconciliation.sql` (no edits to earlier migrations): `account_balance_as_of(p_account_id, p_as_of date) → numeric` (Σ approved in − out with `txn_date ≤ p_as_of`, exact); table `account_reconciliations(id uuid pk, recon_code 'RC-000001', account_id, as_of_date date (≤ Manila today), counted_balance_centavos bigint (may be ≥ 0; check ≤ 1e14·1000 sane bound), ledger_balance_centavos numeric (snapshot at record time), variance_centavos numeric generated = counted − ledger, notes text, status ('reconciled' when variance = 0 else 'variance'), recorded_by, recorded_at, supersedes_id null unique (a later re-count for the same account/date links to the earlier one; history kept))`; immutable (no UPDATE/DELETE/TRUNCATE for any role incl. owner); RLS admin-only; audited.
- [ ] `public.record_reconciliation(p_account_id, p_as_of, p_counted_centavos, p_notes)` admin-only SECURITY DEFINER (`search_path=''`): snapshots the ledger balance as of the date, computes variance, links `supersedes_id` to the latest prior record for the same account+date. Notes required when variance ≠ 0. Does **not** post any ledger entry (corrections are made separately via S27 adjustments/receipts/disbursements — document).
- [ ] View `latest_reconciliations` (security_invoker, admin): latest record per account with current ledger balance and "changed since reconciliation" flag (ledger as-of date recomputed ≠ snapshot, e.g. back-dated entries).
- [ ] pgTAP: balance-as-of excludes pending/rejected and later-dated rows, includes reversals; variance sign; zero variance → reconciled; notes required on variance; re-count supersedes and both rows remain; immutability incl. owner; member/anon denied; no ledger rows created; audit rows; back-dated approved entry after reconciliation flips "changed since" flag.
- [ ] UI `/admin/finance/reconciliation`: per-account cards (current ledger balance, last reconciliation date/variance badge), "Reconcile" FormModal (date, counted amount pesos → fromPesos, notes), history DataTable. Component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Auto-posting variance adjustments; bank statement import.

## Allowed Paths
- `supabase/migrations/*_reconciliation.sql`, `supabase/tests/**` (new file), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/finance/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M6 (Account reconciliation), §11
- Decisions: D1, D12
- Prior: pr/S13, S27, S28

---
*Previous goals are archived in goals/<slice-id>.md*
