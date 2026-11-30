# HANDOFF — Savings & Lending Management System (context continuity)

> Read this first in any new session, then `STATE.md` (live state + all owner Decisions D1–D29),
> `BACKLOG.md` (slice definitions), `LOOP.md` / `AGENTS.md` (process + rules).
> Written 2026-11-29 at the end of a long build session. Facts below were taken from the repo, not memory.


> **Update 2026-11-30:** S37a, S37b, S37c are Done (see STATE.md). S37d in flight. Owner decisions D30–D38 added.
> Owner priority: finish S37d → S38 → S39 → S40 on the current architecture; Google ecosystem work (G0, S41, S42–S45)
> is documented in BACKLOG.md "Future phases" and `docs/HOSTING-ASSESSMENT.md` / `docs/GOOGLE-INTEGRATION-PLAN.md`,
> and must not start without owner approval. Builder agents: commit WIP early — container restarts and usage limits
> have interrupted runs; Docker must be restarted after each container restart (§2).

## 0. CURRENT STATUS — development STOPPED by owner (2026-11-30 ~04:40 UTC)

**Do not resume until the owner explicitly says so.**

### Completed this session (all verified by loop-verifier + finance-auditor, committed, pushed)

| Slice | Squashed commit | What it adds |
|---|---|---|
| S37a | `cc75832` | In-app notifications: bell, inbox, D29 events; D33 correction notice |
| S37b | `bf52543` | Daily reminders job and member dashboard reminders (D30, D35) |
| S37c | `025e61d` | Member withdrawal requests, reservations, safeguards, sidebar (D32, D36–D38) |

- Docs (assessment only, no app changes): `docs/HOSTING-ASSESSMENT.md`, `docs/GOOGLE-INTEGRATION-PLAN.md`.
- Owner decisions D30–D38 are recorded in STATE.md.
- BACKLOG.md has a "Future phases — Google ecosystem" section: G0 and S42–S45, not authorised.

### In progress when stopped: S37d · Financial & system alerts
- `GOAL.md` is scoped and committed (`ae51e5a`).
- The builder had committed its work in WIP form and was running the final lint/typecheck/unit/build when stopped. **No checker has reviewed it.**
- The WIP is saved on the branch as **`docs/wip/S37d-wip.patch`** (git format-patch, 4 commits, 16 files, +3,957 lines, based on `ae51e5a`):
  - new migration `supabase/migrations/20261130150000_financial_alerts.sql`
  - new test `supabase/tests/34_financial_alerts.test.sql`
  - `scripts/check-admin-flows.mjs`, `scripts/check-member-isolation.mjs`
  - `src/features/alerts/*` (AlertsPage, alerts.ts, client-errors.ts, tests)
  - `src/features/finance/LowBalanceThresholds.tsx`, `src/features/settings/DuplicateWindowSettings.tsx`
  - `src/lib/supabase.ts` (error-report hook), `src/lib/database.types.ts`
  - `src/app/router.tsx`, `src/app/layout/nav.ts`, `src/app/alerts-routes.test.tsx`
  - `src/app/layout/AppLayout.test.tsx`: one added nav label, allowed by the GOAL under the owner's D38-style approval; still to be confirmed by the verifier.
- Known state: last check results unknown, and the full chain has not been confirmed green.

### Outstanding bugs/errors
- None known in committed code. Pre-existing items are in §7.

### Exact next steps to resume (only when the owner says so)
1. Start Docker and the stack (§2).
2. `git worktree add .claude/worktrees/s37d ae51e5a && cd .claude/worktrees/s37d && git am ../../../docs/wip/S37d-wip.patch` (or spawn a slice-builder told to do this).
3. The builder squashes the WIP (`git reset --soft ae51e5a`), runs the full chain (§2) and gate, fixes failures, and commits `[S37d] Financial & system alerts`.
4. Run loop-verifier + finance-auditor (§8), cherry-pick, `scripts/loop-record.py`, delete `docs/wip/S37d-wip.patch`, and push.
5. Then S38 → S39 → S40 (owner priority). Then stop for the owner: G0 assessment / S41 / S42–S45 need approval.

### Open owner questions (non-blocking)
- D36 follow-up: should deposit reversals/reductions be blocked by withdrawal reservations? (STATE → Escalated)
- Hosting and Google decisions: HOSTING-ASSESSMENT §9, GOOGLE-INTEGRATION-PLAN §7 (after S40).

## 1. What this is
Web system for a Philippine savings & lending organisation (spec: `docs/SPEC.md`): admin/treasurer dashboard + member portal.
Built by a **maker/checker build loop** (see `LOOP.md`, `.claude/skills/build-loop/SKILL.md`): orchestrator scopes a slice into
`GOAL.md` → `slice-builder` agent (isolated worktree) implements → independent `loop-verifier` (+ `finance-auditor` for
money/security slices) check → orchestrator cherry-picks the approved commit onto the session branch and records it.

- **Branch:** `claude/savings-lending-loop-n7kuj1` (all work stacked here, one commit per slice; owner decision — humans merge).
- **Repo:** github.com/dominicmanlalaban0-droid/Savings-and-Lending-System. Never push to `main`; no PRs unless the owner asks.

## 2. Stack & commands
React 19 + TypeScript strict + Vite 7, Tailwind 4 + shadcn/ui (Radix), React Router 7, TanStack Query, RHF + Zod, Recharts,
jspdf/jspdf-autotable + exceljs (lazy-loaded). Supabase (Postgres, Auth, RLS, Edge Function `approve-application`, Storage
bucket `payment-receipts`, pg_cron `overdue-daily`). Tests: Vitest (+fast-check), pgTAP, REST scripts.

Standard full check chain (all must pass before a slice is approved):
```bash
npm run db:reset && npm run test:db && npm run test:isolation && npm run test:api-flows && npm run db:types \
  && npm run lint && npm run typecheck && npm test && npm run build
```

### Environment quirks (this cloud container)
- Docker daemon is not auto-started after container restarts: `docker info || (rm -f /var/run/docker.pid; nohup dockerd >/tmp/dockerd.log 2>&1 &)`.
- Always `export SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io` before supabase commands (ECR is rate-limited).
- Start stack: `npx supabase start -x studio,imgproxy,vector,logflare,supavisor,edge-runtime,mailpit` (add back edge-runtime only for Edge Function checks; its `npm:` imports fail through the proxy).
- `test:db` may print "No plan found" right after `db:reset` while containers restart → wait ~20 s and rerun.
- The `@cobusgreyling/loop` CLI is NOT allowed here; use `node scripts/loop-gate.mjs --action commit --paths a,b,...` (gate.yaml denylist + maxFiles 20).
- Helper scripts: `scripts/loop-start.sh <ID> "<title>"` (mark in flight, reset ledger, commit+push), `scripts/loop-record.py` (archive GOAL → goals/, write pr/<ID>.md, update STATE/logs).
- Seed users (fake, local only): admin@example.test, admin.member@example.test (admin's separate member account, D18), member.one@example.test, member.two@example.test — password `password123`.
- Usage-limit interruptions happen; subagents can be resumed with SendMessage only within the same session. Worktrees under `.claude/worktrees/` are local and do not survive a new container.

## 3. Status (as of commit `c6ad6f0`)
**Done (verified, committed, pushed): 40 slices** — S01–S37, plus S33a, S33b, S32-FIX (S24's allocation core merged into S23;
BACKLOG S33 views absorbed into S33). Per-slice evidence + human review notes: `pr/<ID>.md`; archived goals: `goals/<ID>.md`.

**In flight: S37a · In-app notifications core & event alerts.** `GOAL.md` is committed (c6ad6f0). A builder agent was
started in a local worktree in the previous session; **that work is NOT committed and will not exist in a new session.**
→ Restart S37a from `GOAL.md` (git reset the new worktree to the session-branch head).

**Remaining (in order):**
| Slice | Scope | Status |
|---|---|---|
| S37a | Notification data model, bell + inbox, event alerts for existing features (D29) | in flight — restart |
| S37b | Daily reminder job + member dashboard "Reminders / Upcoming Payments" (same data source as bell) (D29) | backlog |
| S37c | Member withdrawal requests: request → approve → actual release (D26 §2, D29) | backlog |
| S37d | Financial & system alerts: low balance threshold, possible duplicates, failed postings; backup hook (D29 §6) | backlog |
| S38 | Security test sweep (every table × role × operation) | backlog |
| S39 | Audit-log viewer | backlog |
| S40 | Mobile & Playwright e2e (apply→approve→login; submit→verify; loan→fully paid; profit share) | backlog |
| S41 | Backups, hosting, secrets, production deploy — **human-only** (loop may only write a runbook) | backlog |

## 4. Database (29 migrations in `supabase/migrations/`, never edit merged ones; override with create or replace in a new migration)
Core: `profiles` (role admin|member, member_id, linked_member_id for admin D18, must_change_password), `members`, `member_notes`
(admin-only, D11), `audit_logs` (append-only, `audit.attach(table)` on every business table), `system_settings` (single row).
Membership: `membership_applications`. Ledger: `financial_accounts`, `financial_transactions` (append-only, bigint centavos ≤ 1e14,
reversals linked, reserved types per source with deferred link checks), views `account_balances`, `general_transactions`.
Savings: `contributions` (kind contribution|withdrawal, verified, reversals), `contribution_payment_submissions`,
`withdrawal_allocations` (D25 split), `profit_share_credits`, `member_contribution_plans`, `contribution_schedule_items`,
`contribution_schedule_allocations`; views `contribution_details`, `member_contribution_totals`, `contribution_schedule_item_details`.
Loans: `loan_applications`, `loans` (status machine), `loan_state`, `loan_reminder_schedule`, `loan_repayments`,
`loan_repayment_submissions`, `repayment_allocations`, `loan_overdue_evaluations`; views `loan_details`, `loan_balances`,
`loan_statement`; RPC `loan_quote`. Finance: `fund_transfers`, `account_reconciliations`. Profit: `profit_sharing_periods`,
`profit_period_adjustments`, `late_posted_transactions`, `profit_share_runs`, `profit_share_lines`. Dashboard RPCs
`admin_dashboard_metrics`, `admin_dashboard_series`. Date policy: `manila_today()` (test override `app.manila_today_override`
honoured only when session_user='postgres').
Patterns every new table/function must follow: RLS in the same migration; `revoke all` from anon/authenticated/service_role;
writes only via admin SECURITY DEFINER RPCs with `set search_path=''`; deferred/commit-time trigger functions must be
SECURITY DEFINER (S32-FIX lesson); `audit.attach`; pgTAP + `scripts/check-member-isolation.mjs` + `scripts/check-admin-flows.mjs`
(REST, real JWTs) coverage. pgTAP alone missed an API-only permission bug once — always run `test:api-flows`.

## 5. Business rules
All owner decisions are in **`STATE.md → Decisions` (D1–D29)** — authoritative; do not change them. Highlights:
PHP/centavos, half-up rounding, largest-remainder splits (D1, D7); **daily simple interest on outstanding principal,
monthly ÷ days-in-month, exact accrual rounded at posting with carry, interest-first, overpayment rejected** (D2, D3, D14,
D15, D17; golden fixtures `docs/fixtures/loan-golden.json` must be reproduced exactly); members 5%/non-members 10% (non-members
not yet borrowers, D16); 5-day grace, no penalty (D4); D18 single-admin self-approval flagged + mandatory set-once member link;
D19 overdue on missed interest obligation; D12 no overdraft (incl. reversals); D13 inactive may withdraw; D20–D25 profit
sharing (contribution-weighted, periods, late-posted handling, explicit "Post Distribution" confirmation, credits first on
withdrawal); D26 no future-dated actual transactions; D27 contribution schedules (₱500 15th + last day, 5-day grace,
never back-allocate to expired items); D28/D29 in-app notifications & reminders specification.

## 6. Open items for the owner (non-blocking; listed in STATE.md / pr files)
- Confirm golden loan fixtures (`docs/fixtures/loan-golden.json`), ₱1T per-transaction cap (S13), D19 precise rule + maturity, D20 default basis (`savings_balance_at_cutoff`), dashboard "Total Collections" definition (S30).
- Escalated questions: S06 server-side enforcement of forced password change; S21 D18 first-link trust; S33b schedules for inactive/suspended members.
- Watch list: S10 hardening (approve-application compensation re-check, whitespace remarks), S13 self-approval/maker-checker, S04 last-admin guard.
- Orchestrator-approved deviations needing human sign-off are recorded in `pr/S12.md`, `pr/S33.md`, `pr/S33a.md`, `pr/S32-FIX.md` (earlier-test edits; no assertions weakened).

## 7. Known issues / tech debt
- `reverse_contribution_internal` uses the real clock while other code uses `manila_today()` (no production difference; tests pin around it).
- Member payment submission `paid_on ≤ current_date + 1` uses UTC date (stricter in 16:00–24:00 UTC).
- Vite main bundle > 500 kB warning (Recharts); export libs already code-split.
- `src/features/finance/ledger.test.ts` fails `prettier --check` (pre-existing; lint passes).
- Old pre-existing flake in `AuthProvider.test.tsx` fixed in S23; watch for intermittent unit failures.
- Local dev DB contains extra rows added by auditors (documented in `pr/S35.md`, `pr/S36.md`, `pr/S37.md`); `db:reset` restores the seed.
- Notifications currently absent until S37a; no email/SMS by design.

## 8. How to continue (orchestrator procedure per slice)
1. Read `loop-constraints.md`, `STATE.md`. Ensure Docker + stack are up (§2).
2. For the current/next slice: if `GOAL.md` is already scoped (S37a), use it; otherwise write `GOAL.md` from BACKLOG + decisions, then `scripts/loop-start.sh <ID> "<title>"` (commits/pushes, prints HEAD).
3. Spawn `slice-builder` (isolation: worktree) telling it to `git reset --hard <HEAD>` first, follow GOAL, run the full chain, gate (≤ 20 files), commit `[ID] title`, not push, not edit loop files; STOP and report if an earlier test must change.
4. Spawn `loop-verifier` and (money/security) `finance-auditor` in parallel; auditor waits ~2 min for the verifier's `db:reset` and never resets. For report slices also run a finance-auditor live-DB numerical cross-check.
5. REJECT → log to `loop-ledger.json`, send fixes to the same builder (max 3 attempts, then escalate). Owner-level business questions → ask the owner (AskUserQuestion), record as a new D-entry in STATE.md.
6. APPROVE → `git cherry-pick <sha>`, `python3 scripts/loop-record.py <ID> "<title>" "<tags>" <sha> "<verifier>" "<auditor>" "<ready next>"`, append review notes to `pr/<ID>.md`, remove the worktree, commit, `git push -u origin claude/savings-lending-loop-n7kuj1`.
