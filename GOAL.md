# Goal: S15 · Member payment confirmation submission

**Status:** IN_PROGRESS
**Slice:** S15
**Owner:** build-loop (slice-builder → loop-verifier + finance-auditor)
**Target Date:** 2026-11-28

## Objective
Let a member tell the treasurer "I paid my contribution" by submitting a payment confirmation (amount, date, method, reference number, optional receipt image per D8). Submissions are `Pending` and have zero effect on any balance or official total until an admin verifies them (S16).

## Acceptance Criteria
- [ ] New migration `<ts>_payment_submissions.sql`: table `contribution_payment_submissions(id uuid pk, submission_code text unique 'PS-000001', member_id uuid not null references members, amount_centavos bigint not null check (> 0 and <= 1e14), paid_on date not null check (paid_on <= current_date + 1), payment_method payment_method not null, reference_no text, account_hint uuid null references financial_accounts (where the member says they paid), member_note text ≤ 500, receipt_path text null, status contribution_status not null default 'pending', reviewed_by uuid, reviewed_at timestamptz, review_remarks text, contribution_id uuid null unique references contributions, submitted_by uuid not null default auth.uid(), submitted_at timestamptz default now())`.
- [ ] Member submits via `public.submit_contribution_payment(...)` (SECURITY DEFINER, `search_path=''`, EXECUTE to authenticated only): member_id is derived from the caller's profile (never from input); caller must be an active member (D13: contributions need active); status forced `pending`. Direct INSERT/UPDATE/DELETE revoked from authenticated/service_role. RLS: member SELECTs only own submissions; admin SELECTs all; anon none. `audit.attach`. Submissions are never deleted; members cannot edit after submit.
- [ ] Zero balance effect: no ledger row and no contributions row is created on submit. pgTAP proves `account_balances`, `member_contribution_totals` and ledger row counts are byte-identical before and after several submissions.
- [ ] D8 optional receipt image: private Storage bucket `payment-receipts` (migration creates bucket with `public=false`, size limit ≤ 5 MB, mime jpeg/png/webp/pdf). Storage RLS on `storage.objects`: a member may INSERT/SELECT only objects under `<auth.uid()>/...`; admins may SELECT all; no one may UPDATE/DELETE via API. `receipt_path` must start with the caller's uid prefix (checked in the function).
- [ ] pgTAP: member A submits → pending row with A's member_id even if another id is attempted; inactive/suspended member cannot submit; anon cannot submit; member B cannot read A's submission; admin reads all; member cannot update/delete; amount bounds; receipt_path with another user's prefix rejected; storage policies exist and restrict by prefix; audit row written; zero-effect proof above.
- [ ] Member UI `/portal/payments/new` + list `/portal/payments` (`src/features/payments/`): RHF + Zod form (amount pesos string → `fromPesos`, paid on, method, reference no., optional fund location, note, optional file ≤ 5 MB of allowed types uploaded to `payment-receipts/<uid>/<uuid>.<ext>` before calling the RPC), shows own submissions with StatusBadge (Pending/Verified/Rejected) and a clear "Pending — not yet counted in your totals" label. Component tests with mocked client (payload, file validation, pending label).
- [ ] Isolation script extended: member cannot read the other member's submissions or receipt objects.
- [ ] `database.types.ts` regenerated. `npm run lint && npm run typecheck && npm test && npm run build && npm run test:db && npm run test:isolation` pass. Changed files ≤ 20; earlier migrations unedited.
- [ ] Verified by `loop-verifier` and `finance-auditor`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Admin verification queue (S16). Loan repayment submissions (S23).

## Allowed Paths
- `supabase/migrations/*_payment_submissions.sql`, `supabase/tests/**`, `supabase/seed.sql`, `src/lib/database.types.ts`
- `src/features/payments/**`, `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/**/*.test.tsx`, `scripts/check-member-isolation.mjs`

## Tags
money, security, migration

## Context
- Spec: docs/SPEC.md §4 M3 (IMPORTANT), §5
- Decisions: D1, D8 (optional receipt image, private bucket), D9, D13
- Prior notes: pr/S13.md, pr/S14.md

---
*Previous goals are archived in goals/<slice-id>.md*
