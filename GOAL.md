# Goal: S19 · Interest engine (daily accrual on outstanding principal)

**Status:** IN_PROGRESS
**Slice:** S19
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Implement the pure, exact loan-calculation engine for the owner's revised method (D2/D3/D14–D17): simple interest accrues daily on the current outstanding principal using a configurable day-count convention; accrued interest is rounded half-up to the centavo only at posting with the residual carried forward; every payment goes to accrued interest first, then principal; future interest is computed on the new principal. Also align `system_settings` with the revised decisions.

## Acceptance Criteria
- [ ] `src/lib/loans/` (pure TS, no I/O, BigInt rational arithmetic only — no `number` math on money or rates): types `Rate` (exact decimal string → {num, den}), `DayCountConvention = 'actual_days_in_month' | 'actual_365' | 'thirty_day'`, `LoanState {principal, unpaidInterest, carry (rational), accruedFrom (ISO date)}`.
- [ ] `accrueExact(principal, monthlyRate, from, to, convention)` → exact rational interest for days in [from, to): `actual_days_in_month` = monthlyRate ÷ daysInMonth(day) per day (default, D14); `actual_365` = monthlyRate × 12 ÷ 365 per day; `thirty_day` = monthlyRate ÷ 30 per day. Each convention documented in a module header comment with a worked example. from > to throws; from == to → 0.
- [ ] `postPayment(state, date, amount, rate, convention)` → `{interestPosted, interestPaid, principalPaid, newState}`: interestPosted = roundHalfUp(accrueExact(...) + carry); carry := exact − posted; owed interest = unpaidInterest + interestPosted; interestPaid = min(amount, owed); principalPaid = amount − interestPaid; reject amount ≤ 0 and amount > owed interest + principal (D3 overpayment). Supports multiple payments on the same date (second posting accrues 0 days). Payment date before `accruedFrom` throws.
- [ ] `quote(state, date, rate, convention)` → `{interestDue, principal, payoff}` without mutating; `replay(release, principal, events[])` → final state + per-event rows (used for audit/recalculation); invariants: Σ interestPaid + Σ principalPaid = Σ payments; principal never negative; Fully Paid exactly when principal = 0 and unpaid interest = 0.
- [ ] `reminderDueDates(releaseDate, termMonths)` → monthly due dates starting one month after release (clamped to month end) — documented as reminders/monitoring only, not used for interest.
- [ ] **Golden fixtures**: `docs/fixtures/loan-golden.json` (computed by the independent exact-fraction reference `docs/fixtures/loan-golden-reference.py`, default convention) — a Vitest test replays F1, F2, F3 and asserts every field of every event exactly (interest_posted, interest_paid, principal_paid, unpaid_interest, principal_after, carry, payoff_quote). Do not edit the fixture files.
- [ ] fast-check properties: allocation identity (paid parts sum to payment); principal monotonic non-increasing; splitting one period into two postings with zero payments in between changes total posted interest by at most… (assert exact equality of total exact accrual, and posted totals equal round of total exact ± carry semantics — define and test the exact invariant: Σ posted + final carry = Σ exact accrual); conventions agree on a full calendar month for `actual_days_in_month` (= monthly rate exactly); no float use (source-scan test like S03).
- [ ] New migration `<ts>_loan_settings.sql` (do not edit S08's): add `member_interest_rate_monthly numeric(7,4) not null default 5`, `nonmember_interest_rate_monthly numeric(7,4) not null default 10`, `day_count_convention text not null default 'actual_days_in_month'` (check in the three values), `interest_compounding boolean not null default false check (not interest_compounding)` (D17); replace the S08 `default_interest_method` check to allow only `'daily_outstanding'` and set it; keep `default_interest_rate_monthly` in sync or deprecate it with a comment. Audited (existing trigger). pgTAP for new columns/checks; settings UI (S08 page) updated to edit the new fields (rates as decimal strings) with tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Loan tables, applications, release, repayment posting in DB (S20–S24). Non-member borrowers (D16). Penalties (D4: none).

## Allowed Paths
- `src/lib/loans/**`, `docs/fixtures/**` (read-only — do not modify), `supabase/migrations/*_loan_settings.sql`, `supabase/tests/**`, `src/lib/database.types.ts`, `src/features/settings/**`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M4/M5, §11
- Decisions: D1, D2 (revised), D3, D4, D7, D14, D15, D16, D17 in STATE.md
- Money primitives: `src/lib/money.ts` (`roundHalfUp`, `parseRate`), `src/lib/dates.ts`

---
*Previous goals are archived in goals/<slice-id>.md*
