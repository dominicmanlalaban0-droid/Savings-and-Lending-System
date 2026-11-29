# Goal: S33a · Transaction date policy enforcement (D26)

**Status:** IN_PROGRESS
**Slice:** S33a
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-29

## Objective
Enforce the owner's final transaction date policy (D26) in both the database and the UI: actual money transactions are dated with the actual date money moves and are never in the future (Asia/Manila); future plans/requests stay pending and never touch official balances. Closes the S33 audit escalation.

## Acceptance Criteria
- [ ] New migration `<ts>_transaction_date_policy.sql` (no edits to earlier migrations; replace functions/triggers via create or replace):
  - Central BEFORE INSERT trigger on `financial_transactions`: when a row is inserted approved, or moves pending→approved, its `txn_date` must be ≤ Manila today ("future-dated actual transactions are not allowed"). Pending ledger rows may carry a future date but never count until approved with a valid date (verify all balance views only use approved rows — they do; assert).
  - Contributions: `contributions.txn_date` ≤ Manila today for verified rows (receipt date); withdrawals: actual release date ≤ today; loan repayments `paid_on` ≤ today (S23 already — assert); loan releases `loan_date` ≤ today (S22 already — assert); transfers, general receipts/disbursements/deposits/withdrawals ≤ today; reversals are dated today (already) — assert none can be future.
  - Payment confirmation submissions (member-submitted, pending) keep the existing `paid_on ≤ current_date + 1` allowance; on verification the posted date must be ≤ today (verify fails with a clear message otherwise).
  - Existing future-dated rows (if any in seed/fixtures): migration checks and fails loudly if any approved/verified future-dated rows exist (none expected); document.
- [ ] pgTAP: future-dated (today+1 Manila) attempts refused for: record_contribution (contribution and withdrawal), verify_payment_submission with a future paid_on, record_loan_repayment, verify_loan_repayment_submission, release_loan, record_general_transaction (each type), record_fund_transfer, approve_transaction of a pending future-dated row; today and past accepted; Manila boundary (UTC 15:59 vs 16:00); the S33 auditor's probe (future-dated withdrawal then reversal) now impossible; no earlier test edited — if an earlier test used a future date for an actual transaction, STOP and report.
- [ ] UI (orchestrator amendment: forms with existing future-date validation — loan release, record repayment, verify repayment — keep their existing "cannot be in the future" wording so earlier UI tests stay unedited; backend enforces D26 on all paths): every admin form that records an actual transaction (contributions, withdrawals, repayments, release, general finance, transfers, verify dialogs) sets `max` = Manila today on the date input and Zod refuses future dates with the message "Actual transactions cannot be dated in the future"; shared helper in `src/lib/dates.ts` (`isFutureManila`). Component/unit tests.
- [ ] `database.types.ts` regenerated if signatures change. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Contribution schedules / "Paid in Advance" (S33b).

## Allowed Paths
- `supabase/migrations/*_transaction_date_policy.sql`, `supabase/tests/**` (new file), `src/lib/database.types.ts`, `src/lib/dates.ts`, `src/lib/dates.test.ts`
- `src/features/{contributions,payments,loans,finance,portal}/**` (date validation only), `src/app/**/*.test.tsx`

## Tags
money, migration

## Context
- Decisions: **D26** (full text in STATE.md), D12, D22
- Prior: pr/S14, S16, S18, S22, S23, S27, S28, S33

---
*Previous goals are archived in goals/<slice-id>.md*
