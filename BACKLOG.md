# BACKLOG — Savings & Lending Management System

> Source of truth for *what* to build. `STATE.md` tracks *where we are*.
> Spec: [docs/SPEC.md](docs/SPEC.md). Every slice cites the spec section it implements.
>
> **Rules for slices**
> - One slice = one goal = one worktree = one draft PR. Target ≤ 15 changed files (hard cap in `gate.yaml`).
> - A slice is READY only when every `deps` slice is DONE (merged) and every `decisions` item is answered in `STATE.md → Decisions`.
> - Tags drive which checkers run: `money` and `security` slices require **finance-auditor** in addition to **loop-verifier**. `migration` slices require human review of SQL. `human` slices are not built by the loop.
> - If a slice turns out bigger than ~15 files, the loop splits it (S22 → S22a, S22b) in this file and escalates the split for approval — it does not build an oversized PR.

---

## Phase 1 — Foundation

### S01 · Project scaffold & CI
- spec: §7, §9 · deps: — · tags: tooling · decisions: D10 (CI only)
- AC:
  - Vite + React + TypeScript (strict) app with Tailwind and shadcn/ui; ESLint + Prettier; Vitest + Testing Library; Playwright installed (no tests yet).
  - `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` all exist and pass.
  - GitHub Actions workflow runs lint, typecheck, test, build on PRs.
  - `.env.example` only; `.env*` git-ignored.

### S02 · Supabase local environment
- spec: §7 · deps: S01 · tags: tooling, migration
- AC:
  - `supabase/` initialised; `npm run db:start`, `db:reset`, `db:types` scripts; generated `src/lib/database.types.ts`.
  - Typed Supabase client in `src/lib/supabase.ts` reading anon URL/key from env. No service-role key in frontend code.
  - Database test harness (pgTAP via `supabase test db`) wired as `npm run test:db`, with one passing smoke test.

### S03 · Money & date primitives
- spec: §4 M3–M7, §11 · deps: S01 · tags: money · decisions: D1, D7
- AC:
  - `src/lib/money.ts`: amounts stored/handled as integer minor units (centavos) or Postgres `numeric(14,2)` — never JS floats for arithmetic. Add/subtract/multiply-by-rate/allocate-by-ratio with documented rounding rule.
  - `allocate()` splits an amount by weights so parts always sum exactly to the total (largest-remainder).
  - Currency formatting per configured locale. Property-based tests (fast-check) for sum-preservation and rounding.

### S04 · Core schema: profiles, roles, members
- spec: §3, §4 M2, §8 (Users, Members) · deps: S02 · tags: security, migration
- AC:
  - Tables `profiles` (1:1 auth.users, role `admin|member`), `members` (fields per M2; **no residential address column**), member status enum.
  - Unique human-readable Member ID generated in DB (sequence + format from settings, e.g. `M-000123`).
  - RLS enabled on every table; helper `is_admin()`; members read only their own row; admin full access.
  - pgTAP tests prove: member cannot read another member; anon reads nothing.

### S05 · Audit log
- spec: §6, §8 (Audit Logs) · deps: S04 · tags: security, migration
- AC:
  - `audit_logs` (actor, action, table, record id, before/after JSON, timestamp). Generic trigger attached to every business table created so far; documented how later slices attach it.
  - No UPDATE/DELETE privileges on `audit_logs` for any app role; pgTAP test proves it.

### S06 · Authentication & role routing
- spec: §5, §6 · deps: S04 · tags: security
- AC:
  - Login/logout via Supabase Auth; session persistence; role-based route guards (admin area vs member portal).
  - Forced password change on first login with temporary credentials (`must_change_password` flag).
  - Component/e2e-style tests for guard redirects.

### S07 · App shell & dashboard framework
- spec: §4 M1, §9 · deps: S06 · tags: ui
- AC:
  - Responsive layout (sidebar on desktop, drawer on mobile), separate admin and member navigation.
  - Reusable `StatCard`, `ChartCard` (Recharts), `DataTable` (search, sort, paginate), `StatusBadge`, `ConfirmDialog`, `FormModal` components with tests.
  - Admin dashboard page renders placeholder KPI cards from a typed data hook (real data wired in S30).

### S08 · System settings
- spec: §3 A, §4 M4/M7, §8 (System Settings) · deps: S04, S05 · tags: money, migration · decisions: D1, D2, D4
- AC:
  - `system_settings` (single row or key/value) with: org name, currency/locale, Member ID format, default interest rate & method, repayment allocation order, late-payment grace/penalty, reserve %.
  - Admin-only settings page; changes audited.

## Phase 2 — Membership

### S09 · Membership application (public)
- spec: §4 M2 registration workflow · deps: S04, S07 · tags: security, migration
- AC:
  - Public form → `membership_applications` with status `Pending`. Collects name, contact number, email, notes only — **no residential address**.
  - Insert-only for anon via RLS; basic abuse protection (rate limit or captcha decision documented).

### S10 · Application review & account creation
- spec: §4 M2 workflow steps 3–6 · deps: S09, S06, S05 · tags: security
- AC:
  - Admin queue: approve / reject with remarks. Approve creates `members` row (Member ID) and auth user via a Supabase **Edge Function** using the service-role key server-side only.
  - Admin receives temporary credentials on screen once (not stored in plaintext, not emailed automatically). User flagged `must_change_password`.
  - All actions audited.

### S11 · Member management
- spec: §4 M2 features · deps: S10 · tags: ui
- AC:
  - Searchable/filterable member directory; profile view/edit; activate/deactivate; notes; status monitoring.
  - Member financial summary panel (placeholder values until S17/S26 wire them).

### S12 · Member portal shell
- spec: §5 · deps: S06, S07 · tags: security, ui
- AC:
  - Member dashboard skeleton with the §5 cards; reads only the logged-in member's data (RLS enforced, not just UI filtered).
  - Test proving a member session cannot fetch another member's records.

## Phase 3 — Savings (and ledger core)

### S13 · Financial accounts & transaction ledger core
- spec: §4 M6, §6, §8 (Financial Accounts, Financial Transactions) · deps: S05, S08 · tags: money, security, migration
- AC:
  - `financial_accounts` (Cash, Bank, E-Wallet, Other) and append-only `financial_transactions` with all M6 fields + `approval_status`, `reverses_transaction_id`.
  - Verified/approved transactions cannot be UPDATEd (amount/account) or DELETEd — enforced by trigger/privileges; corrections only via reversal rows.
  - Account balance = SQL view over approved transactions. pgTAP tests for immutability and balance math.

### S14 · Admin records a contribution
- spec: §4 M3 · deps: S13, S11 · tags: money, migration · decisions: D9
- AC:
  - `contributions` table with every M3 field. Admin-recorded contribution is created `Verified` and posts one ledger receipt to the chosen fund location atomically (single DB function/transaction).
  - Totals views count **Verified only**.

### S15 · Member payment confirmation submission
- spec: §4 M3, §5 · deps: S14, S12 · tags: money, security, migration · decisions: D8
- AC:
  - `contribution_payment_submissions` (amount, date, method, reference no., optional proof per D8) created `Pending` by the member.
  - Pending submissions have **zero effect** on any balance/total — test proves totals unchanged after submit.

### S16 · Verification queue
- spec: §4 M3 IMPORTANT rules · deps: S15 · tags: money
- AC:
  - Admin pending-payments queue; Verify → creates verified contribution + ledger entry atomically, sets Verified By / Verification Date; Reject → remarks, no financial effect.
  - Double-verify is impossible (idempotent / state check). Dashboard "Pending Payment Confirmations" count works.

### S17 · Contribution history & summaries
- spec: §4 M3, §5 · deps: S16 · tags: ui
- AC:
  - Admin: per-member and monthly contribution views. Member: own history and totals. Verified-only totals; pending shown separately and labelled.

### S18 · Contribution reversal / adjustment
- spec: §6 · deps: S16 · tags: money
- AC:
  - Admin can reverse or adjust a verified contribution with a reason → creates reversing contribution + ledger rows; originals untouched. Audited.

## Phase 4 — Lending

### S19 · Interest & schedule engine (pure library)
- spec: §4 M4, §11 · deps: S03 · tags: money · decisions: D2, D3
- AC:
  - `src/lib/loans/` pure functions: compute interest and amortization schedule for each method chosen in D2; round per S03.
  - Schedule rows sum exactly to principal and total interest. Golden-file tests with hand-checked examples supplied/approved by the treasurer (escalate if none provided).

### S20 · Loan application
- spec: §4 M4 workflow 1–2, §5 · deps: S12, S13 · tags: money, migration · decisions: D5
- AC:
  - `loan_applications` + `loans` tables (M4 fields). Member submits; admin can also create on behalf. Status `Pending`.
  - Loan status state machine enforced in DB (valid transitions only).

### S21 · Loan review: approve / reject
- spec: §4 M4 workflow 3 · deps: S20, S19, S08 · tags: money
- AC:
  - Admin sets final amount, rate, method, term; preview schedule from S19 before approving. Reject with remarks. Audited.

### S22 · Loan release
- spec: §4 M4 workflow 4–5 · deps: S21 · tags: money, migration
- AC:
  - Release posts a disbursement from the chosen fund location (ledger) and persists the repayment schedule in one transaction. Status → Released/Active. Cannot release twice.

### S23 · Repayment recording & submissions
- spec: §4 M5 · deps: S22, S15 · tags: money, security, migration
- AC:
  - Admin records repayments (verified) and members submit repayment confirmations (Pending, no balance effect). Verification posts ledger receipt.

### S24 · Payment allocation engine
- spec: §4 M5, §11 · deps: S23, S19 · tags: money, migration · decisions: D3
- AC:
  - On verification, payment is split into principal/interest (and penalty if D4) per configured order; rows in `repayment_allocations`.
  - Loan principal balance, interest balance, total outstanding always derived from allocations — **paid interest is never shown as unpaid** (explicit test).
  - Overpayment handling defined (reject or credit). Loan → Partially Paid / Fully Paid automatically at zero balance.

### S25 · Overdue detection
- spec: §4 M4/M5 · deps: S24 · tags: money · decisions: D4
- AC:
  - Scheduled job (pg_cron or Edge Function cron) marks installments/loans Overdue after grace; applies penalties only if D4 says so. Idempotent re-runs.

### S26 · Loan views (admin & member)
- spec: §4 M4, §5 · deps: S24 · tags: ui
- AC:
  - Admin loan list/detail with schedule, allocations, history. Member: loans, schedule, outstanding, next payment due.

## Phase 5 — Financial management

### S27 · Receipts, disbursements, deposits, withdrawals
- spec: §4 M6 · deps: S13 · tags: money · decisions: D6
- AC:
  - Admin forms for each transaction type with approval status; categorised as income/expense where applicable; audited.

### S28 · Fund transfers
- spec: §4 M6 · deps: S27 · tags: money
- AC:
  - Transfer = paired out/in rows linked by transfer id, atomic; **excluded from income and expense totals** (explicit test).

### S29 · Reconciliation
- spec: §4 M6, §11 · deps: S28 · tags: money, migration
- AC:
  - Admin records actual counted/statement balance per account and date; system shows variance vs ledger; history kept.

### S30 · Dashboard KPIs & charts on real data
- spec: §4 M1 · deps: S17, S26, S29 · tags: money
- AC:
  - Every M1 indicator and chart backed by SQL views using verified/approved data only; numbers cross-checked by tests against seeded fixtures.

## Phase 6 — Profit sharing

### S31 · Profit-sharing period setup
- spec: §4 M7 · deps: S30 · tags: money, migration · decisions: D6, D7
- AC:
  - Admin creates a period: annual profit (computed per D6 with manual override + reason), reserve allocation, distributable profit, cutoff date, eligible members.

### S32 · Profit-sharing calculation & approval
- spec: §4 M7 · deps: S31, S03 · tags: money
- AC:
  - Member share = eligible contribution ÷ total eligible × distributable, using S03 `allocate()` so shares sum **exactly** to distributable.
  - Workflow Draft → Reviewed → Approved → Distributed; figures immutable after Approved; audited.

### S33 · Profit-share views
- spec: §4 M7, §5 · deps: S32 · tags: ui
- AC:
  - Admin summary; member sees own annual profit share.

### S33a · Transaction date policy enforcement (D26)
- deps: S33 · tags: money, migration
- AC: backend + UI refuse future-dated actual withdrawals, contributions (receipt date), loan repayments, loan releases and all other actual ledger postings (Manila today); pending/scheduled items never affect balances; pgTAP + component tests; closes S33 audit escalation (future-dated withdrawal reversed today overstates eligible balance).

### S33b · Contribution schedules & advance payments (D26 §1) — added by owner decision 2026-11-29
- deps: S33a · tags: money, migration, ui
- AC: per-member contribution schedule (due dates/amounts); a payment received today can be applied to future schedule dates (status "Paid in Advance"), actual payment date = receipt date; schedule dates unchanged; balances update only on verification/posting; member and admin views.

## Reports (spec §4 M8)

### S34 · Report framework
- deps: S07 · tags: ui
- AC: reusable report page with date/member/status filters, print stylesheet, PDF export, Excel (.xlsx) export; tested with one sample report.

### S35 · Membership & savings reports · deps: S34, S17 · tags: ui
### S36 · Loan reports · deps: S34, S26 · tags: ui, money
### S37 · Financial & profit-sharing reports (incl. annual financial report) · deps: S34, S30, S33 · tags: money

### S32-FIX · Profit-share RPCs via API + deferred-trigger privilege sweep — added 2026-11-29 (S37 audit)
- deps: S37 · tags: money, security, migration
- AC: calculate/approve/supersede/post profit-share runs work through PostgREST as admin; all deferred/commit-time trigger functions that call revoked helpers run with correct rights (SECURITY DEFINER, search_path=''); REST end-to-end script covers profit flow and other commit-time-checked RPCs; S37 label fixes.

### S37a · In-app notifications & admin alerts (D28) — added by owner 2026-11-29
- deps: S37 · tags: security, migration, ui
- AC: notifications table (recipient, type, title, body, link, read_at, created_at; RLS own-only; immutable except read flag; audited); notification bell + inbox (unread count, mark read/all read) for admin and members; admin alerts raised by DB events (new membership application, payment confirmation submitted, loan application submitted, repayment confirmation submitted, late-posted transaction flagged, overdue loan/contribution); member notifications (payment verified/rejected, loan approved/rejected/released, repayment verified, profit share posted). Event list confirmed with owner at scoping.

### S37b · Automatic reminders (D28) — added by owner 2026-11-29
- deps: S37a, S33b · tags: migration, ui
- AC: daily pg_cron job (Manila) creates idempotent reminder notifications: upcoming contribution due dates and loan reminder dates (lead days configurable in settings), entering/leaving grace, overdue contributions and loans; admin digest of overdue items; settings to enable/disable each reminder type; no duplicates on re-run; pgTAP + component tests.

### S37c · Member withdrawal requests (D26 §2, D29) — added 2026-11-29
- deps: S37a · tags: money, migration, ui
- AC: members submit withdrawal requests (pending, zero balance effect, optional requested release date); admin approves/rejects (reason); approved requests await actual release; release posts the real withdrawal (actual release date ≤ today, D12/D9/D25 rules) linked to the request; all D29 member/admin notifications for the workflow.

### S37d · Financial & system alerts (D29 §6) — added 2026-11-29
- deps: S37a · tags: money, security, migration
- AC: configurable low-balance threshold per fund location → admin alert; possible-duplicate detection (same member/amount/date/reference within a window) → admin alert (never blocks); failed posting capture (client-reported RPC failures logged + alert); system-critical/backup alerts hook (backups configured in S41 — document integration point).

## Phase 7 — Hardening & release

### S38 · Security test sweep
- deps: S37 · tags: security
- AC: pgTAP/RLS matrix over every table × role × operation; verified financial rows cannot be deleted by any role.

### S39 · Audit log viewer · deps: S05, S07 · tags: ui, security

### S40 · Mobile & e2e pass
- deps: S37 · tags: ui
- AC: Playwright e2e for: apply→approve→login, submit→verify contribution, loan apply→release→repay→fully paid, profit share run. Run at mobile and desktop viewports.

### S41 · Backups & deployment — **human**
- spec: §6, §7 · tags: human, infra
- Loop prepares a runbook PR (docs only); a human configures Supabase plan/backups (daily backups need a paid plan), hosting, secrets, and production deploy.

---

## Future phases — Google ecosystem (owner direction 2026-11-30; NOT scheduled, not authorised)

> Start only after S37d, S38, S39 and S40 are Done, and only with explicit owner approval. Until then the loop must not build any of these. References: `docs/HOSTING-ASSESSMENT.md`, `docs/GOOGLE-INTEGRATION-PLAN.md`.

### G0 · Pure-Google feasibility assessment & migration blueprint — owner request
- deps: S40 · tags: docs
- AC: compare A (current Supabase), B (Apps Script + Sheets + Drive + Google auth + Calendar + Docs/Slides + triggers), C (hybrid with a proper database) on financial integrity (atomicity, duplicates, ledger, audit), interest/allocation/withdrawal/profit-sharing rules, auth & roles, quotas, performance at 10/50/100/250/500/1,000 members, mobile/desktop, security, cost, maintainability by the owner, code reuse vs rewrite; phased migration plan only if B is technically viable. Docs only.

### S42 · Reports to Google Drive / Sheets (proposal, plan Phase 2)
- deps: S41, owner approval · tags: ui, security

### S43 · Google Sign-In for existing approved accounts (proposal, plan Phase 3)
- deps: S41, owner approval · tags: security

### S44 · "Add to Google Calendar" reminder links; optional admin calendar (proposal, plan Phase 4)
- deps: S37b, owner approval · tags: ui

### S45 · Apps Script admin helpers: Drive retention, backup-health summary; optional admin-only email alerts (proposal, plan Phase 5)
- deps: S41, owner approval · tags: infra

## Decisions (IDs referenced above; answers live in STATE.md)

| ID | Question |
|----|----------|
| D1 | Currency & locale (assume PHP / en-PH?) and storage: integer centavos vs `numeric(14,2)` |
| D2 | Which interest methods: flat/add-on, diminishing balance, other? Monthly or per-term rate? |
| D3 | Repayment allocation order (interest-first is typical) and overpayment handling |
| D4 | Late-payment grace period and penalties (if any) |
| D5 | Loan eligibility rules (max vs savings, max active loans, co-makers?) |
| D6 | What counts as profit (interest + penalties + fees − expenses?) and income/expense categories |
| D7 | Rounding rule for money and profit shares |
| D8 | Should payment confirmations include a receipt image upload? |
| D9 | "Total Savings" vs "Total Contributions" — are they different (e.g. savings withdrawals allowed)? |
| D10 | Git hosting (GitHub repo URL) and hosting target for the frontend |
