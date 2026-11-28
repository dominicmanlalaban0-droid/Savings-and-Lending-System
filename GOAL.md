# Goal: S20 · Loan application

**Status:** IN_PROGRESS
**Slice:** S20
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Let a member apply for a loan from the portal (and let an admin create one on a member's behalf). Applications create a `loans` row in status `Pending`; the loan status machine (spec M4 statuses) is enforced in the database so only valid transitions can ever happen. Under revised D2 a loan is a principal + monthly rate on outstanding principal (no flat/amortization schedule); the term is for reminders only.

## Acceptance Criteria
- [ ] New migration `<ts>_loans.sql`: enum `loan_status ('pending','approved','released','active','partially_paid','fully_paid','overdue','rejected')`; table `loan_applications(id uuid pk, application_code 'LA-000001', member_id uuid not null references members, requested_amount_centavos bigint not null check (> 0 and <= 1e14), requested_term_months int not null check 1..120, purpose text not null (≤ 500), submitted_by uuid not null, submitted_by_admin boolean not null default false, submitted_at timestamptz default now())` and `loans(id uuid pk, loan_code 'LN-000001', application_id uuid unique not null references loan_applications, member_id uuid not null references members, status loan_status not null default 'pending', principal_centavos bigint null (set at approval), monthly_rate_percent numeric(7,4) null (set at approval; default member rate from settings, D2), day_count_convention text null (snapshot from settings at approval, D14), term_months int null, loan_date date null (release), due_date date null (last reminder date), reviewed_by uuid, reviewed_at, review_remarks text, released_by uuid, released_at, created_at, updated_at)`. M4 fields: Loan ID, Member ID, Borrower (via member join view), Loan Amount, Loan Date, Interest Rate, Interest Calculation Method (constant `daily_outstanding` exposed in view), Loan Term, Due Date, Repayment Schedule (reminder dates, later), Principal/Interest Balance & Total Outstanding (derived in S24), Status.
- [ ] Status machine trigger (all roles incl. owner): pending→approved|rejected; approved→released; released→active; active→partially_paid|fully_paid|overdue; partially_paid→partially_paid|fully_paid|overdue; overdue→partially_paid|fully_paid|active; rejected and fully_paid are terminal; any other transition raises. Approval-time fields immutable once approved; no DELETE/TRUNCATE ever.
- [ ] `public.submit_loan_application(p_amount_centavos, p_term_months, p_purpose)` — member-only (caller's member_id derived from profile; must be active member, D16 members only; D5 no amount/count limits) creates application + pending loan atomically. `public.admin_create_loan_application(p_member_id, ...)` — admin-only equivalent with `submitted_by_admin = true`. SECURITY DEFINER, `search_path=''`. Direct writes revoked from authenticated/service_role. RLS: member reads own applications/loans; admin reads all; anon none. `audit.attach` both tables.
- [ ] View `loan_details` (security_invoker): loan + application + member code/name + `interest_method = 'daily_outstanding'`.
- [ ] pgTAP: member submits → pending loan with own member_id (cannot specify another); inactive member rejected; admin can create on behalf; every valid transition allowed and every invalid one rejected (table-driven); terminal states; no delete; member A cannot read B's loans; anon none; audit rows; pending loan has no ledger effect (balances snapshot unchanged).
- [ ] UI: member `/portal/loans/apply` (RHF + Zod: amount pesos → fromPesos, term months, purpose) and `/portal/loans` list of own applications/loans with StatusBadge; admin `/admin/loans` list (DataTable, status filter) + "New application for member" FormModal. Component tests (mocked client).
- [ ] Isolation script: member cannot read the other's loans/applications.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Approve/reject (S21), release (S22), repayments (S23/S24), overdue job (S25), loan detail views (S26). Non-member borrowers (D16).

## Allowed Paths
- `supabase/migrations/*_loans.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/loans/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, migration

## Context
- Spec: docs/SPEC.md §4 M4 workflow 1–2, §5
- Decisions: D1, D2 (revised), D5 (no limits), D14, D16 (members only), D17

---
*Previous goals are archived in goals/<slice-id>.md*
