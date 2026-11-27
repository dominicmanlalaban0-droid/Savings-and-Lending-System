# Goal: S14 · Admin records a contribution

**Status:** IN_PROGRESS
**Slice:** S14
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Let the treasurer record a member's contribution. An admin-recorded contribution is created `Verified` and, in the same DB transaction, posts exactly one approved ledger receipt into the chosen fund location. Official contribution totals (and D9 savings totals) count verified rows only.

## Acceptance Criteria
- [ ] New migration `<ts>_contributions.sql`: enums `contribution_status ('pending','verified','rejected')`, `contribution_kind ('contribution','withdrawal')` (D9 savings withdrawals), `payment_method ('cash','bank_transfer','e_wallet','other')`; table `contributions(id uuid pk, contribution_code text unique not null generated 'CT-000001', member_id uuid not null references members, txn_date date not null, amount_centavos bigint not null check (> 0 and <= 1e14), kind contribution_kind not null default 'contribution', payment_method not null, account_id uuid not null references financial_accounts (Fund Location), reference_no text, status contribution_status not null, verified_by uuid, verified_at timestamptz, remarks text, ledger_transaction_id uuid unique references financial_transactions, reverses_contribution_id uuid null unique references contributions, recorded_by uuid not null, created_at)`. Member name is derived via join (not duplicated). All M3 fields covered: Transaction ID, Member ID, Member Name (view), Transaction Date, Amount, Payment Method, Fund Location, Reference Number, Status, Verified By, Verification Date, Remarks.
- [ ] `public.record_contribution(p_member_id, p_txn_date, p_amount_centavos, p_payment_method, p_account_id, p_reference_no, p_remarks, p_kind default 'contribution')` — admin-only SECURITY DEFINER (`search_path=''`): in one transaction inserts the contribution as `verified` (verified_by/at = caller/now) and posts one approved ledger row via the S13 ledger (txn_type `contribution`, direction `in` for contribution / `out` for withdrawal, category `none`, member_id, source_table='contributions', source_id) and links `ledger_transaction_id`. Member must exist and be active. A withdrawal cannot exceed the member's current verified savings balance (D9).
- [ ] Verified contributions are immutable (trigger, every role incl. owner): no UPDATE of amount/member/account/date/kind/status once verified; no DELETE/TRUNCATE ever. `revoke all` direct writes from authenticated/service_role (writes only via functions). RLS: admin reads all; a member reads only own contributions; anon none. `audit.attach`.
- [ ] Views (security_invoker): `contribution_details` (adds member_code, member full_name, account name); `member_contribution_totals` per member: `total_contributions_centavos` = Σ verified contributions, `total_withdrawals_centavos` = Σ verified withdrawals, `total_savings_centavos` = contributions − withdrawals (D9) — sums as exact `numeric`; pending/rejected rows contribute zero. Members see only their own totals row.
- [ ] pgTAP: record posts exactly one approved ledger row with matching amount/account/direction and the account balance moves by that amount; contribution + ledger row are atomic (forced failure in ledger posting rolls back the contribution); totals count verified only (insert a pending/rejected row as owner to prove zero effect); withdrawal over balance rejected; inactive member rejected; verified row immutable for admin/service_role/owner; member A cannot see member B's contributions or totals; member/anon cannot call record_contribution; audit rows written.
- [ ] Admin UI `/admin/contributions`: DataTable of `contribution_details` (search, status filter, date sort) and "Record contribution" FormModal (member picker, date, amount entered as pesos string → `fromPesos`, method, fund location, reference no., remarks, kind). Money via `formatPHP`; no float math. Component tests with mocked client (payload uses centavos string/integer, validation).
- [ ] Seed: a few fake verified contributions for the 2 seed members.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20; earlier migrations unedited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Member payment submissions (S15), verification queue (S16), member-facing history UI (S17), reversal/adjustment of contributions (S18) — but the `reverses_contribution_id` column is created now.

## Allowed Paths
- `supabase/migrations/*_contributions.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/contributions/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M3 (IMPORTANT rules), §6
- Decisions: D1 (bigint centavos), D9 (savings = contributions − withdrawals)
- Ledger API from S13 (`record_transaction` etc.) and pr/S13.md notes: select money columns as `::text`, parse with `parseExactCentavos`.

---
*Previous goals are archived in goals/<slice-id>.md*
