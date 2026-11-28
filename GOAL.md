# Goal: S28 · Fund transfers

**Status:** IN_PROGRESS
**Slice:** S28
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Move money between the organisation's fund locations (Cash ↔ Bank ↔ E-Wallet) as one atomic transfer: a paired out-row and in-row linked by a transfer id, never counted as income or expense (spec M6), protected by D12, reversible only as a pair.

## Acceptance Criteria
- [ ] New migration `<ts>_fund_transfers.sql` (no edits to earlier migrations): table `fund_transfers(id uuid pk, transfer_code 'TF-000001', from_account_id, to_account_id (≠ from), amount_centavos (>0, ≤1e14), transfer_date, reference_no, description, out_transaction_id unique, in_transaction_id unique, status approval_status, recorded_by, approved_by/at, reverses_transfer_id unique null, created_at)`; RLS admin-only; no API writes; immutable once approved; audited.
- [ ] `public.record_fund_transfer(p_from, p_to, p_amount_centavos, p_date, p_reference_no, p_description, p_approve boolean default true)` admin-only SECURITY DEFINER (`search_path=''`): one transaction creates both ledger rows (txn_type `transfer`, category `none`, out from source / in to destination, same amount/date) + the transfer row, linked both ways; both accounts active; D12: approving the out-row must not overdraw the source (lock both accounts in a deterministic order to avoid deadlocks). Pending transfers: `approve_fund_transfer` / `reject_fund_transfer(reason)` act on both rows atomically.
- [ ] `transfer` ledger type reserved for this path (guard + deferred pair check: every transfer ledger row belongs to exactly one fund_transfers row, pairs have equal amount/date/status and opposite directions); `record_transaction(...'transfer'...)` and owner orphan inserts rejected; single-leg `reverse_transaction` on a transfer row rejected; `reverse_fund_transfer(p_id, p_reason)` reverses both legs atomically (D12 applies to the destination outflow).
- [ ] Transfers excluded from income and expense (explicit pgTAP: `income_expense_summary` unchanged before/after transfers; also ensure any category on transfer rows is `none`); Σ of all account balances unchanged by an approved transfer.
- [ ] pgTAP: atomic pair; balances move by ±amount; same account rejected; inactive account rejected; overdraft rejected (exact balance OK); pending → approve/reject once, both legs together; reverse pair; double reverse rejected; member/anon cannot read/call; audit rows; S13–S27 tests unchanged.
- [ ] UI `/admin/finance` "Transfer funds" FormModal (from/to with balances, amount pesos → fromPesos, date, reference, description, approve now) and transfers list with reverse action; component tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Reconciliation (S29), dashboards (S30).

## Allowed Paths
- `supabase/migrations/*_fund_transfers.sql`, `supabase/tests/**` (new file), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/finance/**`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money

## Context
- Spec: docs/SPEC.md §4 M6 ("Fund transfers between accounts must not be counted as income or expenses")
- Decisions: D1, D6, D12
- Prior: pr/S13, S14, S22/S23 (reserved-type + deferred link patterns), S27

---
*Previous goals are archived in goals/<slice-id>.md*
