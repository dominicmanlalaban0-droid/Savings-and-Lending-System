# Loop State — Savings & Lending Management System

Last run: 2026-11-29T23:54:16Z (build-loop: S37a done)
Loop status: **RUNNING** (build loop, stacked-branch mode)
loop-pause-all: false

> Read by every loop at the start of every run; written at the end. Slice definitions live in `BACKLOG.md`.
> Loop config: `LOOP.md`. Budget: `loop-budget.md`. Constraints: `loop-constraints.md`.

## High Priority (loop is acting or waiting on human)

- **New session? Read `docs/HANDOFF.md` first** (context continuity: stack, env quirks, status, schema, open items, procedure).

- **S32-FIX done** — profit-share RPCs fixed via API; `npm run test:api-flows` added to the standard chain.

- **Profit-sharing split:** BACKLOG S32 = calculation + preliminary report + final approval; S33 = posting Profit-Sharing Credits (D23) (manual posting only, D24) + savings integration + optional payout + admin/member profit-share views (absorbs BACKLOG S33).

- **D2 revised (daily accrual, interest-first):** BACKLOG S19/S21/S22/S24/S25 acceptance criteria that mention flat/diminishing schedules or "schedule rows sum to total interest" are superseded by D2/D3/D14–D17; goals are scoped from the decisions. Golden fixtures: `docs/fixtures/loan-golden.json` (reference: `docs/fixtures/loan-golden-reference.py`) — **owner to confirm the numbers**.

- **Merge-gate adaptation (owner decision 2026-11-27):** slices are stacked as one commit each on branch `claude/savings-lending-loop-n7kuj1`, with `pr/<slice-id>.md` as the PR description. A slice that passes all checkers (loop-verifier, finance-auditor for money/security, goal-verifier) counts as *Done* for dependency purposes. The human reviews and merges the branch. No auto-merge.
- **Gate tool:** `@cobusgreyling/loop` CLI is not available in this environment; `node scripts/loop-gate.mjs` implements the same denylist + maxFiles check from `gate.yaml`.

## In Flight (max 1 slice at a time in week one)

- S37b · attempt 1/3 · checkers: pending

## Ready Next (deps DONE + decisions answered — recomputed every run)

S37b → S37c, S37d, S38, S39, S40; S41 human-only

## Blocked

| Slice | Blocked on |
|-------|-----------|
| all remaining | dependencies only (D1–D10 answered) — see BACKLOG.md deps |

## Awaiting Human Review (draft PR open, loop does not merge)

_none_

## Done (merged)

- S01 · Project scaffold & CI · `3039cd0` · verified 2026-11-27 · pr/S01.md
- S02 · Supabase local environment · `69edc31` · verified 2026-11-27 · pr/S02.md
- S03 · Money & date primitives · `fbeb9d6` · verified 2026-11-27 · pr/S03.md
- S04 · Core schema: profiles, roles, members · `5f32f23` · verified 2026-11-27 · pr/S04.md
- S05 · Audit log · `0fcb291` · verified 2026-11-27 · pr/S05.md
- S06 · Authentication & role routing · `1560646` · verified 2026-11-27 · pr/S06.md
- S07 · App shell & dashboard framework · `137eb0e` · verified 2026-11-27 · pr/S07.md
- S08 · System settings · `a493ed8` · verified 2026-11-27 · pr/S08.md
- S09 · Membership application (public) · `fc02e20` · verified 2026-11-27 · pr/S09.md
- S10 · Application review & account creation · `211bf10` · verified 2026-11-27 · pr/S10.md
- S11 · Member management · `b9d9a59` · verified 2026-11-27 · pr/S11.md
- S12 · Member portal shell · `4b48da3` · verified 2026-11-27 · pr/S12.md
- S13 · Financial accounts & transaction ledger core · `1f35a4a` · verified 2026-11-27 · pr/S13.md
- S14 · Admin records a contribution · `229346b` · verified 2026-11-28 · pr/S14.md
- S15 · Member payment confirmation submission · `206e8a6` · verified 2026-11-28 · pr/S15.md
- S16 · Verification queue · `c7efff5` · verified 2026-11-28 · pr/S16.md
- S17 · Contribution history & summaries · `c7eb4ea` · verified 2026-11-28 · pr/S17.md
- S18 · Contribution reversal / adjustment · `7d0df73` · verified 2026-11-28 · pr/S18.md
- S19 · Interest engine (daily accrual) · `82f8a64` · verified 2026-11-28 · pr/S19.md
- S20 · Loan application · `c6c6695` · verified 2026-11-28 · pr/S20.md
- S21 · Loan review: approve / reject · `b9aade6` · verified 2026-11-28 · pr/S21.md
- S22 · Loan release · `da33d43` · verified 2026-11-28 · pr/S22.md
- S23 · Repayments & interest-first allocation · `dee0733` · verified 2026-11-28 · pr/S23.md
- S24 · Loan balances, quotes & statements · `0d12e3f` · verified 2026-11-28 · pr/S24.md
- S25 · Overdue detection · `db72cdb` · verified 2026-11-28 · pr/S25.md
- S26 · Loan views (admin & member) · `cab542b` · verified 2026-11-28 · pr/S26.md
- S27 · Receipts, disbursements, deposits, withdrawals · `1a2569b` · verified 2026-11-28 · pr/S27.md
- S28 · Fund transfers · `15556d5` · verified 2026-11-28 · pr/S28.md
- S29 · Reconciliation · `82e25c0` · verified 2026-11-28 · pr/S29.md
- S30 · Dashboard KPIs & charts · `82ca4a5` · verified 2026-11-29 · pr/S30.md
- S31 · Financial periods & profit determination · `099df5d` · verified 2026-11-29 · pr/S31.md
- S32 · Profit-sharing calculation & approval · `248c51a` · verified 2026-11-29 · pr/S32.md
- S33 · Profit-share posting & views · `6bbfe4d` · verified 2026-11-29 · pr/S33.md
- S33a · Transaction date policy (D26) · `1f7affe` · verified 2026-11-29 · pr/S33a.md
- S33b · Contribution schedules & advance payments · `4913ec5` · verified 2026-11-29 · pr/S33b.md
- S34 · Report framework · `f3dcfcf` · verified 2026-11-29 · pr/S34.md
- S35 · Membership & savings reports · `5bc4a75` · verified 2026-11-29 · pr/S35.md
- S36 · Loan reports · `2f15d8d` · verified 2026-11-29 · pr/S36.md
- S37 · Financial & profit-sharing reports · `8ecfb4f` · verified 2026-11-29 · pr/S37.md
- S32-FIX · Definer trigger fix + API flow checks · `f0654dc` · verified 2026-11-29 · pr/S32-FIX.md
- S37a · In-app notifications core & event alerts · `cc75832` · verified 2026-11-29 · pr/S37a.md


## Escalated (human required)

- **S21 (non-blocking, owner to accept)** · D18 residual: the admin's first link to their personal member record is trusted by the DB. Recommend: set it once at setup and review it in the audit log.
- **S06 (non-blocking question)** · The first-login forced password change is enforced client-side + by an RPC that cannot prove the password changed. Should the server enforce it (e.g. compare `auth.users` password-change time, or block data access while `must_change_password` is true)? Loop continues; a follow-up slice can be added on your answer.

## Decisions

| ID | Question (see BACKLOG.md) | Answer | Decided by / date |
|----|---------------------------|--------|-------------------|
| D1 | Currency, locale, money storage | PHP, locale en-PH. Money = integer centavos in TS (`bigint` centavos in SQL). | owner (session Q&A) / 2026-11-27 |
| D2 | Interest methods & rate basis | **Revised 2026-11-28 by owner:** DAILY INTEREST ON OUTSTANDING PRINCIPAL only (no flat/add-on, no fixed-installment amortization as default). Rates configurable: members 5% monthly, non-members 10% monthly. Daily rate convention configurable; default = monthly rate ÷ number of days in that calendar month (D14). Installments/scheduled dates are for reminders/monitoring only. | owner (session Q&A) / 2026-11-28 |
| D3 | Repayment allocation order, overpayments | Interest first (accrued unpaid interest, then principal; penalty first if ever enabled — D4 says none). Overpayment beyond total owed rejected. Interest recalculated on new principal after every posted payment. | owner (session Q&A) / 2026-11-27, refined 2026-11-28 |
| D4 | Grace period & penalties | Grace period 5 days, then installment/loan Overdue. No penalty. | owner (session Q&A) / 2026-11-27 |
| D5 | Loan eligibility rules | No loan limits (no max amount vs savings, no max active loans, no co-makers). Admin decides on review. | owner (session Q&A) / 2026-11-27 |
| D6 | Profit definition & income/expense categories | Profit = interest + penalty + fee + other income − expenses for the period; transfers excluded; admin override with reason. Income cats: loan_interest, penalty, fee, other_income. Expense cats: operating, bank_charge, other_expense. | owner (session Q&A) / 2026-11-27 |
| D7 | Rounding rule | Round half-up to the centavo; splits (profit shares, schedules) use largest-remainder allocate() so parts sum exactly. | owner (session Q&A) / 2026-11-27 |
| D8 | Receipt image upload on confirmations | Optional receipt image (Supabase Storage private bucket; owner + admin read). | owner (session Q&A) / 2026-11-27 |
| D9 | Savings vs Contributions distinction | Total Contributions = all verified contributions; Total Savings = verified contributions − verified savings withdrawals. | owner (session Q&A) / 2026-11-27 |
| D11 | Are `members.notes` visible to the member? | Admin-only (internal treasurer notes); enforced in DB from S12 | owner (session Q&A) / 2026-11-27 |
| D12 | Can an outgoing transaction overdraw a fund location? | No — reject any approved outflow larger than the account's current approved balance | owner (session Q&A) / 2026-11-27 |
| D13 | Can inactive/suspended members withdraw savings? | Yes — withdrawals allowed for inactive/suspended members; new contributions only for active members | owner (session Q&A) / 2026-11-27 |
| D14 | Day-count convention default | Monthly rate ÷ days in that calendar month (28/29/30/31), applied per actual day; days counted [from, to) — release day accrues, payment day accrues from then on. Alternatives `actual_365` (monthly×12÷365) and `thirty_day` (monthly÷30) available as settings. | owner (session Q&A) / 2026-11-28 |
| D15 | Interest rounding | Accrue exactly (rational, no daily rounding); round half-up to the centavo only when posting (payment or statement); carry the sub-centavo residual forward so totals reconcile exactly. | owner / 2026-11-28 |
| D16 | Non-member borrowers | Members only for now; non-member 10% rate stored in settings for later. | owner / 2026-11-28 |
| D17 | Compounding | None — simple interest; unpaid accrued interest is carried as owed but never earns interest. | owner / 2026-11-28 |
| D18 | Admin borrowing / self-approval | One Admin/Treasurer. The admin has a SEPARATE member account (separate login + email) for personal membership; both accounts link to the same member record. The admin may approve and release their own loan; such loans are flagged **Self-Approved Loan**, permanently audited (date/time, account used, action, affected record), included and easily identifiable in reports; audit/transaction history unalterable by admin. Optional org setting (default OFF) to require a different admin to approve/release loans belonging to an admin, for when more admins exist. A second admin must never be required by default. | owner (session Q&A) / 2026-11-28 |
| D19 | Overdue rule | Monthly reminder schedule, 5-calendar-day grace, no fixed installment, no penalty. A loan is Overdue when a reminder date + 5 days has passed and verified payments have not covered the accrued-interest obligation for that period. Precise rule (orchestrator definition, owner to confirm): obligation(k) = interest accrued from release to reminder date k (exact, rounded half-up), given the actual principal path; covered if Σ interest_paid on postings with paid_on ≤ reminder_k + 5 days ≥ obligation(k); evaluated for the latest passed reminder. Re-evaluated after every verified payment and daily. Interest accrual continues regardless. Status changes, evaluations, payments audited. **Maturity (owner to confirm):** after the final reminder date + 5 days, any remaining balance is the obligation (setting `overdue_on_maturity_balance`, default on). | owner (session Q&A) / 2026-11-28 |
| D20 | Profit-sharing policy | Contribution-weighted (never equal) is the official default: share = eligible contribution ÷ total eligible × distributable profit; Distributable = approved net profit − approved reserve (reserve fixed amount or %). Eligible contributions: verified/posted only, no pending, net of reversals, withdrawals and approved adjustments applied, no double counting, up to the cutoff date. Basis configurable per financial year — options: `savings_balance_at_cutoff` (**default, owner to confirm**), `contributions_in_period`, `average_daily_balance`. Eligibility configurable per year: active at cutoff (default), eligible amount > 0 (default), optional minimum contribution, optional joined-before date, admin include/exclude with reason; ineligible members listed with reason and excluded from the pool. Rounding: exact decimals, largest-remainder (D7) with a per-member rounding-adjustment column; Σ final shares = distributable exactly. Workflow: configure → approve net profit → approve reserve → calculate → preliminary report → review → approve final → post to members' records → audit. No automatic posting. Approved/posted years are permanent; corrections only via authorized adjustment with reason/approval/audit. Report columns per owner list (Member ID, name, eligible amount, total eligible, weight %, net profit, reserve, distributable, calculated share, rounding adjustment, final share, eligibility status). | owner (session Q&A) / 2026-11-29 |
| D21 | Financial periods & reversals | Admin-configurable period (default Jan 1–Dec 31), cutoff date and calculation date set before calculating. Everything counts by booking date; reversals/corrections hit the period they are booked in, referencing the original; closed periods never silently restated. Restatement only via explicit authorized reopen/adjustment with reason, preserving original results, restated results, adjustment amount, timestamps, actor, approval and audit history. Net profit computed from posted transactions (D6; loan interest from allocations); admin override only with documented reason + audit. | owner (session Q&A) / 2026-11-29 |
| D22 | Late-posted / backdated transactions (**revised 2026-11-29**, replaces the earlier hard lock) | Approved/closed periods' net profit, reserve, distributable and member shares are locked and never silently change. A transaction entered now but dated inside a locked period is ACCEPTED and flagged **Late-Posted Transaction** (keeps its actual txn date, entry timestamp, entering user, link to the affected period, flagged for review). Resolution (authorized, audited): **Option A (default) current-period adjustment** — its profit impact counts in the current open period, original date + prior-period reference preserved; **Option B reopen & restate** — documented reason + confirmation, recalculates the prior period as a revised version while the original approved version is preserved permanently. Audit records: original date, entry date, amount, type, affected period, resolution method, reason, entering user, approving user, approval time, original/revised results. Approved/distributed profit shares never change automatically; any change needs a formal adjustment with approval + audit. No transaction may be left unallocated to a period. | owner (session Q&A) / 2026-11-29 |
| D23 | Posting profit shares | Each approved share is posted (only after final approval) as a separate **Profit-Sharing Credit** to the member's savings: not a contribution, not a loan transaction; linked to financial year + batch/reference; records date, amount, member, year, batch, approval details; appears in savings ledger, statement, history, reports; increases savings and overall balances. Excluded from future eligible-contribution bases by default. Separate totals: regular contributions, profit-sharing credits, withdrawals, adjustments, current savings. Posting atomic + idempotent (no duplicate per member/batch); never silently edited/deleted — corrections via authorized reversal/adjustment with audit. Admin can configure per batch whether credits are retained in savings (default) or subsequently withdrawn (payout), without changing the calculation/history. | owner (session Q&A) / 2026-11-29 |
| D24 | Profit-share posting workflow (**final, 2026-11-29**) | Manual, explicitly confirmed posting; approval and posting are separate actions. Flow: calculate → admin reviews calculation + member allocations → admin approves batch → status **"Approved – Ready to Post"** → admin clicks **"Post Distribution"** and confirms → only then create Profit-Sharing Credit transactions in each eligible member's savings ledger → status **"Posted"**. Confirmation summary before posting: financial year/period, total distributable profit, number of eligible members, total distribution amount, reserve allocation, total amount to be credited, and a notice that posting cannot be casually undone. Posting atomic + idempotent (no duplicate credits; partial failure rolls back safely). Posted batch and transactions immutable; corrections only via authorized reversal/adjustment with reasons + full audit. Never auto-post on approval; no scheduled/automatic posting. | owner (session Q&A) / 2026-11-29 |
| D25 | Savings components & withdrawal allocation | Track separately: eligible regular contributions (count toward profit-sharing), profit-sharing credits (savings only, never eligible), other credits/adjustments (own classification, configurable eligibility). Default withdrawal order: non-eligible components (profit-sharing credits, other non-eligible) first, then eligible contributions. Each withdrawal records the amount taken from each component and the remaining balance of each plus total savings; automatic, transparent, immutable, audited. Future eligibility uses the remaining eligible contribution balance. Never: eligible balance > available eligible funds, negative total savings, credits counted as eligible, withdrawals silently altering historical profit-sharing calculations. Example: 10,000 contributions + 500 credit; withdraw 500 → credit 0, eligible 10,000, total 10,000; withdraw 500 more → eligible 9,500. | owner (session Q&A) / 2026-11-29 |
| D26 | Transaction date policy | Actual money transactions use the actual date money moves and are never future-dated (Manila): withdrawals = actual release date; loan repayments = actual receipt date (interest accrued to that date, interest-first, principal updated immediately — D2/D3); loan disbursements = actual release date; contributions = actual receipt date (≤ today). **Advance contributions allowed**: a payment received today may cover future contribution schedule dates (schedule dates unchanged; status "Paid in Advance"; balances update on verification/posting). Future requests/plans are Pending/Scheduled and never affect official balances, loan balances, eligible contributions, reports or profit-sharing until actually posted. Enforced in UI and backend. Audit: actual date, posting timestamp, reference, amount, member, recorder, verification/approval, full history. | owner (session Q&A) / 2026-11-29 |
| D27 | Contribution schedules & allocation | Default semi-monthly schedule: ₱500 on the 15th and ₱500 on the 30th or last day of the month (Feb → last day), from the member's join date, unless the member has an individually approved amount/arrangement; schedules flexible and admin-configurable (org default amount + due days; per-member approved overrides with reason, effective dates, audited). Each schedule item has its own due date and 5-day grace (due+1 … due+5). Allocation of a verified contribution (by actual receipt date, D26): only to schedule items whose grace has NOT expired on the receipt date — earliest such item first, then later items (future ones marked **Paid in Advance**); a leftover below one installment is a partial payment on the next item. An item whose grace expired unpaid is **Unpaid/Overdue** permanently: never back-allocated, never cleared/marked paid by later payments, kept for history/reports. Status per item: paid, partially paid, paid in advance, unpaid (not yet due/within grace), overdue. Member and admin are shown which items a payment will be applied to before submission/confirmation. No penalty, fee, interest, deduction or eligibility effect for missed items; only verified posted contributions count toward savings and profit-sharing. Withdrawals do not un-allocate schedule items. | owner (session Q&A) / 2026-11-29 |
| D28 | Notifications | In-app only (no email/SMS). Detailed rules in D29. | owner (session Q&A) / 2026-11-29 |
| D29 | Notification & reminder specification | **Admin bell:** member applications (new, awaiting decision); contribution payments (new awaiting verification, verified, rejected+reason); loans (new applications, awaiting approval, approved awaiting disbursement, repayments awaiting verification); withdrawals (new requests awaiting approval, approved awaiting release); profit sharing (calculation awaiting review, awaiting approval, approved not posted, posted); financial/system (low fund balance if configured, unusual/possible duplicate transactions, failed postings, backup/system-critical errors); contribution schedules (upcoming deadlines, entering/expiring grace, newly overdue). Severity-ordered (critical & pending-action first); each with date/time, member/transaction, description, current status, direct link; unread/read, mark read, mark all read, history, category filter, no duplicates per event, unread badge. Informational only — never approve/post/disburse. **Member bell:** membership (application submitted/approved/rejected, activation & account updates); contributions (upcoming due, submission received, verified & posted, rejected+reason, entered grace, grace expired → overdue, late payment allocated to next eligible schedule, advance payment confirmation); loans (application submitted, approved/rejected, disbursed, repayment received, repayment verified & posted, balance/interest update after posting, upcoming payment reminders); withdrawals (request submitted, approved/rejected, released); profit sharing (distribution announcement, credited with amount + transaction details); account & security (password changed, important updates, new login/suspicious activity if supported). Each: date/time, category, message, transaction reference, details; mark read/all; history. Pending submissions never presented as completed; respects D27 (missed items never shown as paid). **Reminders (S37b):** contributions — 3 days before, on due date, during grace while unpaid, final grace day (day 5) "last day"; after grace: overdue notice stating it can no longer be paid and the next payment goes to the next eligible schedule (never encourage paying expired items). Loans — 3 days before reminder date, on the date, after the date if unpaid (D19 obligation) with loan ref, due date, outstanding principal, accrued interest, total outstanding, amount due if any. Member Dashboard "Reminders / Upcoming Payments" section from the SAME data source as the bell: nearest first, colour-coded status (Upcoming, Due Today, Grace Period, Overdue/Unpaid), days remaining (to due and in grace), grace-expiry warning, expired notice, loan details, click-through, visible until paid/expired/not applicable, auto-updating by date/status. In-app only; no duplicates; only members with relevant obligations; stop once verified & posted; reminder history; admin-configurable timing; member's local timezone (default Asia/Manila). Reminders never post/approve/change balances. | owner (session Q&A) / 2026-11-29 |
| D30 | Contribution reminders for inactive/suspended members (resolves S33b question) | Automatic contribution-schedule reminders (upcoming, grace-period, overdue notices) are sent/displayed ONLY to ACTIVE members. Inactive and suspended members receive no automatic contribution reminders or contribution-schedule notifications while in that status. Their existing schedules, unpaid/overdue records, payment history and financial records stay preserved and visible to Admin for audit and reporting; a status change never deletes, erases or silently modifies financial or schedule records. When a member becomes ACTIVE again, reminders resume for eligible schedules under the current status and existing contribution rules (D27). Reminders are also shown in the member dashboard reminder area, not only the bell. Applies to S37b; no additional financial rules. (Admin-side D29 alerts unchanged.) | owner (session Q&A) / 2026-11-29 |
| D31 | Possible-duplicate alert (S37d) | Flag (never block) when the same member, same transaction type and same amount occur within 3 days, or the same reference/receipt number is used twice. The window (default 3 days) is an admin-configurable setting. | owner (session Q&A) / 2026-11-29 |
| D32 | Withdrawal requests (S37c) — **revised 2026-11-29** | Members may request ANY amount; requests are never auto-rejected for exceeding available savings. Admin/Treasurer reviews each request and may: approve the full amount; approve a lower/different amount (partial approval); reject/refuse (with reason); or request clarification/additional information before deciding. Three distinct amounts are kept: **Requested** (member), **Approved** (admin-authorized), **Released** (actually paid). Savings balance is validated against the Approved Amount before approval and again before actual release (D9, D12, D25); if requested > available, admin may approve a lower amount within the available balance or reject. Only the Released Amount is deducted from savings — no deduction at submission or approval. Every change to requested/approved/released amounts, decisions, rejections, modifications, reasons, timestamps and the responsible admin is audited. Member dashboard shows request status, requested amount, approved amount (if any), rejection reason (if rejected) and actual released amount. **Released ≤ Approved, always (owner-confirmed 2026-11-29):** the Approved Amount is the maximum authorized for that request; to release a different amount the admin must first modify the Approved Amount (subject to available savings and proper approval, audited). Enforced at the backend/database level (constraint/RPC), not only in the UI; no exceptions or overrides. | owner (session Q&A) / 2026-11-29 |
| D33 | Contribution correction notice (S37a) | When an admin reverses or adjusts a member's contribution, the member receives an informational in-app notice "Contribution corrected / reversed" with the original amount, the reversal, the corrected amount (if any), the reason and the reference codes. Never changes balances. | owner (session Q&A) / 2026-11-29 |
| D34 | Late-payment notice trigger (S37a) | Confirmed as built: a member gets a one-time notice when the schedule item immediately before the first item a payment was applied to had its grace period end unpaid before the receipt date; at most once per missed item (sent with the first payment after that grace ended). | owner (session Q&A) / 2026-11-30 |
| D10 | GitHub repo URL & hosting target | Repo: github.com/dominicmanlalaban0-droid/Savings-and-Lending-System. CI on GitHub Actions. Hosting decided later (S41, human). | owner (session Q&A) / 2026-11-27 |

## Watch List

- From S23: profit (S30/S31, D6) must take interest income from `repayment_allocations`, not ledger categories. BACKLOG S24 allocation core was merged into S23; S24 re-scoped to balances/quotes/statements.
- From S13 audit (advisory, deferred): category not constrained by txn_type (decide in S27/S30 for D6 profit); recorder may self-approve (`p_approve=true`) — confirm no maker-checker separation needed; txn_date unbounded.
- From S10 audit (proposed hardening slice, needs human OK to add to BACKLOG): re-check application status before compensating in approve-application; whitespace-only reject remarks.
- From S05 audit: every new table migration must `revoke all` from API roles and call `audit.attach()`; checkers must verify this per slice.
- From S04 audit: future self-service profile edits must use SECURITY DEFINER RPCs (not policies); member deletes must be blocked once financial tables exist; last-admin demotion guard is a product decision.

## Recent Noise (ignored this run)

---
Run log: see `loop-run-log.md`
