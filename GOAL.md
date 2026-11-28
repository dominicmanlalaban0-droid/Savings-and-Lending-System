# Goal: S21 · Loan review: approve / reject (+ D18 self-approval controls)

**Status:** IN_PROGRESS
**Slice:** S21
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Let the admin review a pending loan: set the final principal, monthly rate (default from settings, D2 revised), and reminder term, preview the interest projection from the S19 engine, then approve or reject with remarks. Implement owner decision D18: the single admin may approve their own loan (via their separate member account's loan), but such loans are flagged Self-Approved, fully audited, and an optional setting can require a different admin.

## Acceptance Criteria
- [ ] New migration `<ts>_loan_review.sql` (do not edit earlier migrations):
  - D18 identity link: `profiles.linked_member_id uuid null references members` for **admin** profiles only (check: role='admin' or null) — the admin's personal member record, which is separately linked to the admin's own member-role profile via `profiles.member_id` (unique, unchanged). Admin-only RPC `set_admin_member_link(p_admin_profile_id, p_member_id)` (audited). Helper `public.is_self_loan(p_loan_id)` = reviewer/acting admin's `linked_member_id` = loan.member_id OR acting user's own `member_id` = loan.member_id.
  - Setting `require_second_admin_for_admin_loans boolean not null default false` on `system_settings` (D18 optional rule).
  - `loans.self_approved boolean not null default false` set by the approve function when `is_self_loan`; immutable afterwards; exposed in `loan_details`.
  - `public.approve_loan(p_loan_id, p_principal_centavos, p_monthly_rate_percent text default null, p_term_months int default null, p_remarks text default null)` — admin-only SECURITY DEFINER (`search_path=''`): lock loan, require pending; principal > 0 and ≤ 1e14 (and ≤ requested amount? — no: D5 no limits; allow admin to set any amount within cap); rate string parsed to numeric(7,4), 0 ≤ rate < 100, default = settings member rate; term 1..120 default requested term; snapshot `day_count_convention` from settings; set approved + reviewed_by/at/remarks + self_approved. If self loan and `require_second_admin_for_admin_loans` → reject with clear error.
  - `public.reject_loan(p_loan_id, p_remarks)` — admin-only; remarks required (`[[:space:]]` check); pending→rejected; same D18 rule for flag/second-admin.
  - Seed: link seed admin to a new fake member "Admin Person (Test)" with its own separate member auth account (e.g. admin.member@example.test) to exercise D18.
- [ ] pgTAP: approve sets all fields + status; reject requires remarks; non-pending approve/reject fails; member/anon cannot call; bounds on principal/rate/term; rate default from settings; convention snapshotted; self-loan approve → `self_approved = true` and audit row with actor = admin; non-self → false; with setting ON, self approve/reject fails and a different admin succeeds; `self_approved` immutable (owner UPDATE fails); `linked_member_id` only on admin profiles; audit rows for every change; approval has zero ledger effect.
- [ ] Admin UI `/admin/loans/:id/review` (or modal from S20 list): shows application, editable principal (pesos → fromPesos), rate (decimal string), term; **interest preview** using `src/lib/loans` — e.g. interest accrued for the first 30 days and a 1-month payoff quote at the default convention (labelled as an estimate on outstanding principal; no amortization schedule per D2); Approve (ConfirmDialog) / Reject (remarks). If self loan, a prominent "Self-Approved Loan" warning in the dialog; badge in lists. Component tests (mocked client).
- [ ] Settings page: toggle for `require_second_admin_for_admin_loans` (with explanation); member-link management for admin profile (select member). Tests.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Release (S22, must also carry the D18 flag/rule), repayments (S23/S24), reports (S36 will surface the flag).

## Allowed Paths
- `supabase/migrations/*_loan_review.sql`, `supabase/tests/**` (new file; existing only if a settings column list assertion needs the new column — report), `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/loans/**`, `src/features/settings/**`, `src/app/router.tsx`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, security

## Context
- Spec: docs/SPEC.md §4 M4 workflow 3, §6
- Decisions: D2 (revised), D5, D14, D17, **D18** in STATE.md
- Prior: pr/S20.md, pr/S19.md, pr/S04.md (profiles policies — no permissive policies; use RPCs)

---
*Previous goals are archived in goals/<slice-id>.md*
