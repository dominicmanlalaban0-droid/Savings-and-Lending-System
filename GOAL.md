# Goal: S13 · Financial accounts & transaction ledger core

**Status:** IN_PROGRESS
**Slice:** S13
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Create the organisation's fund locations and an append-only money ledger: every movement of money is one `financial_transactions` row in integer centavos with an approval status; approved rows can never be edited or deleted, corrections are reversal rows linked to the original, and each account's balance is a SQL view derived from approved rows only. This is the foundation every money slice (contributions, loans, transfers, profit) posts into.

## Acceptance Criteria
- [ ] New migration `<ts>_ledger_core.sql`: enum `account_type ('cash','bank','e_wallet','other')`; table `financial_accounts(id uuid pk, name text unique not null, type account_type not null, institution text, account_number_last4 text check 4 digits or null, is_active boolean default true, created_at, updated_at)` — no full account numbers stored.
- [ ] Enums `txn_direction ('in','out')`, `txn_type ('receipt','disbursement','deposit','withdrawal','transfer','contribution','loan_release','loan_repayment','adjustment','reversal')`, `approval_status ('pending','approved','rejected')`, `txn_category` (D6 income: `loan_interest`,`penalty`,`fee`,`other_income`; expense: `operating`,`bank_charge`,`other_expense`; plus `none`).
- [ ] Table `financial_transactions(id uuid pk, txn_code text unique not null default generated 'TX-000001' style, txn_date date not null, txn_type txn_type not null, direction txn_direction not null, amount_centavos bigint not null check (amount_centavos > 0), account_id uuid not null references financial_accounts, reference_no text, description text not null, category txn_category not null default 'none', recorded_by uuid not null, recorded_at timestamptz default now(), approval_status approval_status not null default 'pending', approved_by uuid, approved_at timestamptz, rejection_reason text, reverses_transaction_id uuid null references financial_transactions unique, member_id uuid null references members, source_table text null, source_id uuid null)` with checks tying approval fields to status. All M6 fields present (Transaction ID, Date, Type, Amount, Fund Location, Reference Number, Description, Recorded By, Approval Status).
- [ ] Immutability enforced by trigger for every role incl. owner: approved/rejected rows cannot be UPDATEd at all; pending rows may only transition to approved/rejected (no amount/account/date/direction change after insert); DELETE and TRUNCATE always rejected. A reversal row must be approved-at-insert, have the opposite direction, same amount and account as an approved original, and an original can be reversed at most once (unique) and a reversal cannot itself be reversed.
- [ ] Admin-only SECURITY DEFINER functions (`search_path=''`, `is_admin()` check, EXECUTE to authenticated, revoked from anon/public): `record_transaction(...)` returns id (status pending, or approved when `p_approve = true`, stamping approver), `approve_transaction(id)`, `reject_transaction(id, reason)` (reason required), `reverse_transaction(id, reason)` (creates the linked approved reversal atomically). Direct INSERT/UPDATE/DELETE revoked from authenticated/service_role on both ledger tables (writes only via functions); admins may INSERT/UPDATE `financial_accounts` (no DELETE; deactivate instead).
- [ ] View `account_balances` (security_invoker = true) = per account: Σ approved in − Σ approved out (bigint centavos), plus counts; pending/rejected rows contribute zero. Members cannot read accounts, transactions or balances (RLS admin-only SELECT); anon nothing. `audit.attach` on both tables.
- [ ] pgTAP: schema/columns; amount must be > 0; balance math over a fixture (approved in/out, pending ignored, rejected ignored, reversal nets to zero); approved row UPDATE/DELETE fails for admin, service_role and owner; pending → approved works once; double approve fails; reverse twice fails; reversal of reversal fails; reject requires reason; member/anon cannot read or call functions; audit rows written.
- [ ] Seed: 3 accounts (Cash on Hand, Bank – Demo Savings ****1234, GCash Demo) and a few fake approved/pending transactions.
- [ ] Minimal TS: `src/features/finance/ledger.ts` typed helpers mapping rows (bigint centavos via string → `Centavos`, never `Number()` beyond safe range check) + unit test. No UI in this slice.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db` pass. Changed files ≤ 20; earlier migrations unedited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Transaction entry UI (S27), transfers pairing (S28), reconciliation (S29), contributions posting (S14).

## Allowed Paths
- `supabase/migrations/*_ledger_core.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`, `src/features/finance/**`

## Tags
money, security, migration

## Context
- Spec: docs/SPEC.md §4 M6, §6, §8 (Financial Accounts, Financial Transactions), §11
- Decisions: D1 (bigint centavos), D6 (categories)
- Rules: AGENTS.md money rules 1–5; docs/audit.md; pr/S04–S12 auditor notes

---
*Previous goals are archived in goals/<slice-id>.md*
