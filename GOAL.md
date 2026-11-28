# Goal: S18 · Contribution reversal / adjustment

**Status:** IN_PROGRESS
**Slice:** S18
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Let the treasurer correct a verified contribution or withdrawal without ever editing or deleting history: a reversal creates a linked reversing contribution and a linked reversing ledger row atomically; an adjustment is a reversal plus a correctly-recorded replacement. Originals stay untouched and everything is audited.

## Acceptance Criteria
- [ ] New migration `<ts>_contribution_reversal.sql` (do not edit earlier migrations; use `create or replace`/`drop trigger … create trigger` in this file): replace the S14 guard that blocked `reverse_transaction()` on a contribution's ledger row so that contribution ledger rows can only be reversed through the new contribution reversal path (direct `reverse_transaction` on them still rejected), and allow `contributions.reverses_contribution_id` (S14 blocked non-null) only via that path.
- [ ] `public.reverse_contribution(p_contribution_id uuid, p_reason text)` — admin-only SECURITY DEFINER (`search_path=''`), reason required (non-whitespace via `[[:space:]]`). One transaction: lock original `FOR UPDATE`; require verified and not already reversed and not itself a reversal; insert reversing contribution (same member, same amount, opposite effect — model as same kind with `reverses_contribution_id` set and excluded/negated in totals, or opposite kind; document choice) as verified; create the reversing ledger row via the S13 reversal semantics (linked by `reverses_transaction_id`, opposite direction, same account/amount, approved); link; audited. D12 applies: reversing a contribution (an outflow from the fund) must fail if the fund balance is insufficient (record a correcting inflow first). Reversing a withdrawal (inflow) always allowed. D9: reversing a contribution must not push the member's savings below zero (reject with clear error) — reversing a withdrawal restores savings.
- [ ] `public.adjust_contribution(p_contribution_id uuid, p_new_amount_centavos bigint, p_new_account_id uuid, p_new_txn_date date, p_reason text)` — admin-only: in one transaction reverse the original (as above) then record the replacement via the shared posting path with remarks referencing the original; returns the new contribution id. Active-member rule per D13 for the replacement kind.
- [ ] `member_contribution_totals` and `contribution_details` (replace views in this migration, same columns plus `is_reversal`/`reversed_by_contribution_id` if needed) count a reversed original and its reversal as net zero; totals never double-count. Monthly summaries in TS (S17 `summaries.ts`) must also net reversals — update and test.
- [ ] pgTAP: reverse → original untouched (byte-identical), reversing contribution + reversing ledger row exist and are linked, account balance and member totals return to pre-original values; reverse twice fails; reverse a reversal fails; reverse pending/rejected fails; reason required; D12 insufficient-fund case fails then succeeds after a correcting inflow; D9 savings-below-zero case fails; withdrawal reversal restores savings; adjust = reverse + new record with correct net effect; direct `reverse_transaction` on a contribution ledger row still rejected; member/anon cannot call; audit rows written; S14 and S16 tests still pass unchanged.
- [ ] Admin UI: on `/admin/contributions` rows, "Reverse" (ConfirmDialog with required reason) and "Adjust" (FormModal: new amount pesos → fromPesos, account, date, reason). Reversed rows show a "Reversed" badge and link to the reversal. Component tests with mocked client.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Reversal of general (non-contribution) ledger transactions via UI (S27).

## Allowed Paths
- `supabase/migrations/*_contribution_reversal.sql`, `supabase/tests/**` (new file; earlier test files only if a view column addition requires it — report), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/contributions/**`, `src/features/portal/**` (if totals display needs reversal awareness), `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §6 (corrections via reversal/adjustment)
- Decisions: D1, D9, D12, D13
- Prior: pr/S13.md (reversal semantics), pr/S14.md (contribution_reversal_guard to replace), pr/S16.md (shared posting fn)

---
*Previous goals are archived in goals/<slice-id>.md*
