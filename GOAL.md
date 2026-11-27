# Goal: S03 · Money & date primitives

**Status:** IN_PROGRESS
**Slice:** S03
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-27

## Objective
Provide the single, tested money and date toolkit every financial slice uses: amounts as integer centavos (never JS float arithmetic), half-up rounding to the centavo, rate multiplication, largest-remainder allocation whose parts always sum exactly to the total, PHP/en-PH formatting and parsing, and Asia/Manila-safe calendar-date helpers for due dates.

## Acceptance Criteria
- [ ] `src/lib/money.ts` exports a branded `Centavos` type (integer, safe-integer range) and: `centavos(n)` (validates integer), `fromPesos(string)` (parses "1,234.56"/"1234.5"/"-0.01" exactly via string, rejects >2 decimals and garbage), `toPesosString(c)` ("1234.56"), `add`, `sub`, `sum(list)`, `negate`, `isZero`, `compare`, `min`, `max`.
- [ ] `multiplyByRate(amount, rate)` where `rate` is a decimal string (e.g. "0.025" = 2.5%) or a `{num, den}` bigint ratio; computed with BigInt rational arithmetic and rounded **half-up (away from zero for .5 on negatives — document the choice)** to the centavo. No `number` multiplication/division on money anywhere in the file (grep-able: no `* ` / `/ ` on money values outside BigInt).
- [ ] `roundHalfUp(num: bigint, den: bigint): bigint` exported and unit-tested on .5 boundaries, negatives, exact values.
- [ ] `allocate(total, weights)` — largest-remainder method on BigInt: parts sum exactly to `total`; part ∝ weight; ties broken deterministically by lowest index; zero weights get 0; throws on empty / all-zero / negative weights. Supports negative totals (symmetric). Example: 100.00 over [1,1,1] → 33.34, 33.33, 33.33.
- [ ] `splitEvenly(total, n)` built on `allocate`.
- [ ] `formatPHP(c)` → en-PH currency string (e.g. "₱1,234.56", negatives "-₱1,234.56"), using `Intl.NumberFormat('en-PH', {style:'currency', currency:'PHP'})` on a value derived without float error (format from integer parts or pass exact string). Locale and currency come from exported constants `DEFAULT_LOCALE`/`DEFAULT_CURRENCY`.
- [ ] `src/lib/dates.ts`: ISO calendar-date (`YYYY-MM-DD`) helpers with no timezone drift: `parseISODate`, `formatISODate`, `addDays`, `addMonths` (clamps to month end: Jan 31 + 1 month = Feb 28/29), `daysBetween`, `todayInManila()` (Asia/Manila), `isAfterGrace(dueDate, today, graceDays)` (D4: overdue when today > due + grace).
- [ ] Property-based tests with fast-check: allocate sum-preservation & each part within 1 centavo of exact share; add/sub inverse; fromPesos∘toPesosString round-trip; multiplyByRate matches exact rational half-up reference; addMonths never overflows month.
- [ ] Example-based tests for rounding edges: 0.005→0.01 behaviour via rate, 100.00/3, 0 total, single weight, huge values near MAX_SAFE_INTEGER rejected or handled.
- [ ] `npm run lint && npm run typecheck && npm test && npm run build` pass. Changed files ≤ 20, no denylisted paths.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Interest/schedule engine (S19). Any DB schema. UI components.

## Allowed Paths
- `src/lib/money.ts`, `src/lib/money.test.ts`, `src/lib/money.property.test.ts`, `src/lib/dates.ts`, `src/lib/dates.test.ts`
- `package.json`, `package-lock.json` (add `fast-check`)

## Tags
money

## Context
- Spec: docs/SPEC.md §4 M3–M7, §11
- Decisions: D1 (PHP, en-PH, integer centavos), D7 (half-up to centavo; largest-remainder splits), D4 (5-day grace)

---
*Previous goals are archived in goals/<slice-id>.md*
