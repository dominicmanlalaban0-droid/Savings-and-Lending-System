# Long-Term Zero-Cost Hosting — Feasibility Assessment

**Prepared:** 2026-11-30 · **Status:** assessment only. Nothing in the application, database or deployment was changed for this report, and S41 has not started.
**Question:** Can the Savings & Lending Management System run for many years on free Google services (Apps Script backend, Sheets database, Drive storage, Apps Script web-app URL) instead of the current Supabase design, and which option gives the most realistic long-term ₱0 (or near-₱0) operation?

---

## 0. Short answer (for the owner)

1. **Not recommended.** The system *could* be rebuilt on Apps Script + Sheets, but only by rewriting almost the whole backend. Even then, Sheets cannot give the money-safety guarantees the current system already has: all-or-nothing transactions, database-enforced rules, records nobody can silently edit.
2. **Google Sheets is not a safe primary ledger for member money.** Anyone who can open the spreadsheet (including the owner's account if it is compromised) can change any balance cell without the application knowing. A crash halfway through a posting can leave a half-written transaction.
3. **Moving would throw away most of what has been built and proven.** That is about 19,000 lines of database logic (242 functions, 150 triggers, 59 security policies) and about 16,000 lines of database tests, which currently pass more than 3,200 checks.
4. **The current design can also start at ₱0** (Supabase Free + a free static host), but with caveats that must be managed: the free project pauses after a week of inactivity, has no automatic backups, and has a 500 MB size cap.
5. **Recommended:** keep the current architecture and start on free tiers. Add **mandatory automated off-site backups** and a keep-alive. Move to the paid database tier (about US$25/month) only when real money and members make losing a day's data unacceptable, or when the free limits get close. Because the system is standard PostgreSQL, it can move to another host later without a rewrite.

---

## 1. What the current system is (measured from the repository)

| Item | Size today |
|---|---|
| Database migrations | 31 files, **19,242 lines of SQL** |
| Tables / views | 32 tables, 14 views |
| Database functions | **242** (money posting, interest, allocation, profit sharing, reminders, withdrawals) |
| Triggers | **150** (audit, immutability guards, notifications, allocation) |
| Row-level security policies | **59** (members see only their own rows) |
| Functions running with elevated, tightly controlled rights | 153 |
| Database test suite (pgTAP) | 33 files, ~16,000 lines, **3,231 checks** (all passing) |
| Front-end (React + TypeScript) | 197 files, ~53,000 lines, 71 test files, 1,162 tests |
| Front-end ↔ database calls | ~56 files, ~600 distinct calls to database functions/tables |

**Where the money rules live:** almost entirely in the database. Examples:
- Posting a contribution writes the contribution, its ledger row, its schedule allocations, its audit rows and its notifications in **one indivisible transaction**. Either all of it happens or none of it does.
- Rules such as "no overdraft" (D12), "released ≤ approved" (D32) and "verified records can never be edited" are enforced by the database itself, so even a bug in the web page cannot break them.

**Where the system stands:** 43 slices are done (S01–S37b; S37c is in final checking). S37d, S38, S39 and S40 remain, and S41 is yours (deployment).

---

## 2. Documented Google Apps Script / Sheets / Drive limits (official sources, read 2026-11-30)

All numbers below are copied from Google's own pages. Google states: **"All quotas are subject to elimination, reduction, or change at any time, without notice."** Quotas are per user and reset 24 hours after the first request.

### 2.1 Apps Script daily quotas — Free (gmail.com) vs Google Workspace
Source: developers.google.com/apps-script/guides/services/quotas

| Quota | Free account | Workspace |
|---|---|---|
| **Triggers total runtime** (scheduled jobs such as daily reminders/interest) | **90 min / day** | 6 hr / day |
| Email recipients (MailApp) | 100 / day | 1,500 / day |
| URL Fetch calls | 20,000 / day | 100,000 / day |
| Properties read/write | 50,000 / day | 500,000 / day |
| Spreadsheets created | 250 / day | 3,200 / day |

### 2.2 Apps Script hard limits (same for Free and Workspace)
| Limit | Value |
|---|---|
| **Script runtime** | **6 minutes per execution** |
| **Simultaneous executions per user** | **30** |
| Simultaneous executions per script | 1,000 |
| Triggers | 20 per user per script |
| Properties storage | 9 KB per value, 500 KB total |

### 2.3 Google Sheets, Drive, Sheets API
| Limit | Value | Source |
|---|---|---|
| **Cells per spreadsheet** | **20 million cells or 100 MB** | support.google.com/drive/answer/37603 |
| Free Google account storage | **15 GB, shared** by Gmail, Drive and Photos | support.google.com/googleone/answer/9312312 |
| When storage is full | You **cannot create new files in Sheets/Docs**, and most Drive actions are blocked | same |
| Sheets API (if used from outside) | 300 read + 300 write requests / minute / project; 60 / minute / user | developers.google.com/sheets/api/limits |

### 2.4 Web-app hosting facts
Sources: developers.google.com/apps-script/guides/web and …/guides/html/restrictions
- A web app runs either **"as me"** (always the owner's account and quotas) or **"as user accessing"**, which requires each user to sign in with a Google account.
- Pages are served inside a **sandboxed iframe** on a `script.google.com/.../exec` address. Top-level redirects are restricted.
- Google also limits *"the rate at which new users can authorize a web app that executes as the user"*. No number is published.
- **Locks:** `LockService` gives script-wide, per-user or per-document locks with a timeout. It prevents two runs of the same code at the same time. It is **not** a database transaction: there is no rollback.

### 2.5 What these limits mean for this system
- **Sign-in:**
  - *"As user accessing"*: every member needs a Google account, and you can't control password rules, forced first-login password change (S06) or account suspension in the app.
  - *"As me"*: the app has to build its own login, including password hashing and session tokens, **by hand**. That is a well-known source of security bugs. Supabase Auth already handles this today.
- **Concurrency:** with *"as me"*, every visitor's request runs as the owner's account, so the **30 simultaneous executions per user** limit applies to the whole organisation. Each Sheets write also takes noticeably longer than a database write. Lock queues will form at busy times, such as many members submitting payments on the 15th or the last day of the month.
- **Daily jobs:**
  - The current daily overdue check and reminder job would have to fit inside **6 minutes per run** and **90 minutes per day in total** (free account).
  - At a few hundred members this is achievable with careful batching. Beyond that it needs splitting across several triggers, and the work must be designed to restart safely halfway.
- **Quotas can change without notice.** No guarantee exists that today's free numbers will hold for "many years."

---

## 3. Module-by-module compatibility

Legend: **FC** fully compatible · **CL** compatible with limitations · **RM** requires modification (substantial rewrite) · **NR** not recommended

| Module | Rating | Why / what it would take |
|---|---|---|
| Member registration & approval | RM | The public form, duplicate checks and approval to account creation must be rewritten. Account creation depends on the sign-in choice (§2.5). |
| Member management | CL | Simple record edits work. "Inactive/suspended" rules and the D18 admin↔member link must be enforced in script code, not the database. |
| Admin & member sign-in | **RM / risk** | No built-in user/password system. Either members need Google accounts, or a custom login must be hand-built (password hashing, sessions, lockout, password change). |
| Role-based access control | **NR as-is** | Today members are physically unable to read other members' rows (59 database policies). In Sheets, every check is ordinary script code, and the spreadsheet owner can see and edit everything. One coding mistake exposes all members' data. |
| Member dashboard | CL | Possible, but every page load re-reads sheets, so it is slower as data grows. |
| Contributions & schedules (D27) | RM | Schedule generation, statuses, "Paid in Advance" and partial payments must be re-implemented in JavaScript. |
| 5-day grace rules | RM | Same: date logic moves from SQL to script and must reproduce `manila_today()` behaviour. |
| Automatic allocation, advance & late rules | RM / risk | Allocation must happen in the *same* step as posting. Without transactions, a crash can post money but skip its allocation (or the reverse). Needs a repair/reconcile routine. |
| Loan applications & approvals | RM | Status machine, D18 self-approval flag and audit become script code. |
| **Daily interest on outstanding principal** (D2, D14, D15, D17) | RM | Exact rational accrual with carried residuals must be ported carefully. The golden fixtures (`docs/fixtures/loan-golden.json`) can be reused as tests. The TypeScript engine in `src/lib/loans` can be reused. |
| Repayment allocation (interest first) | RM / risk | Same multi-row atomicity issue as contributions. |
| Loan payment history / statements | CL | Read-only views are rebuilt as script functions. Performance falls as history grows. |
| Withdrawal requests, partial approval, **reservations**, release (D32, D36, D37) | RM / risk | "Released ≤ approved" and "available = savings − reservations" are database rules today. In Sheets they are only as strong as the script, and anyone with edit access can type over a cell. |
| Profit-sharing calculation, approval, posting (D20–D25) | RM / risk | The calculation can be ported. "Atomic + idempotent posting" (D24) of credits for every member in one step has no true equivalent. A failure halfway leaves some members credited and others not. |
| Financial ledger | **NR** | The ledger must be append-only and tamper-evident. A spreadsheet is editable by design (by the owner, any editor, or a compromised account). Version history helps detect changes but does not prevent them. |
| Transaction management | RM | — |
| Duplicate detection (D31) | CL | Simple to code. It needs a full scan or an index sheet, so it slows with volume. |
| Notifications & reminders (D28–D30, D35) | CL | Possible with triggers within the 6-min/90-min limits. Needs batching for larger memberships. |
| Member dashboard reminders | CL | — |
| **Audit logs** | **NR** | Today every change is written by the database itself, and audit rows are append-only even for administrators. In Sheets, audit rows are written by the same script (so they can be skipped by a bug) and stored in an editable sheet. |
| Reports & analytics | CL | Many reports could even be Sheets-native. Large date-range reports risk the 6-minute limit. |
| Dashboard charts | CL | The current React charts could be reused if the UI is reused. |
| File uploads (receipts, D8) | CL | Drive can store receipts. Access must be enforced per file by script. Counts toward the 15 GB shared quota. |
| Export to Excel / CSV / PDF | CL | Existing front-end export code can be reused, or Sheets/Drive export used. |
| Automated backup | CL | Copying the spreadsheet to Drive on a schedule is easy. Note that backups in the **same** Google account are not protection against that account being compromised or deleted. |
| Data recovery | CL | Drive version history plus copies. Restoring a *consistent* point in time across many sheets is harder than restoring one database dump. |
| Security controls | **NR** | Loses database-enforced isolation and immutability (see RBAC, ledger, audit). |
| Concurrent users | CL | 30 simultaneous executions per user, plus lock queueing. Fine for a small group, risky at month-end peaks. |
| **Transaction integrity** | **NR** | There are no multi-row transactions and no rollback. This is the decisive gap for a money system. |
| Remaining slices S37d–S40 | RM | All would be built twice (once now, once again for Apps Script), or postponed. |

**Summary:**
- About **4 areas are NOT RECOMMENDED** (ledger, audit, security/RLS, transaction integrity). These are exactly the areas that protect member money.
- **Most other modules need a full rewrite.**
- Very little is "fully compatible" without work.

---

## 4. Financial data integrity — Sheets vs the current database

| Risk | Current system (PostgreSQL / Supabase) | Apps Script + Sheets |
|---|---|---|
| Two admins post at the same time | Row locks; both succeed safely or one waits | `LockService` script lock makes everyone wait in line. Works, but serialises all writes. |
| Duplicate payment / double verify | Database refuses ("already verified") | Script must check. A missed check means a double posting. |
| Crash halfway through posting | **Automatic rollback: nothing is half-written** | **Partial writes remain**, e.g. a ledger row without its allocation. Needs a manual repair process. |
| Profit-sharing posting to all members | One atomic, idempotent step (D24) | Many writes. A failure midway leaves a partly posted batch. Needs a resumable, idempotent design plus reconciliation. |
| Withdrawal reservation & release (D32/D36) | Table CHECK makes it impossible for released to exceed approved, for any role | Only the script prevents it. A direct cell edit bypasses it. |
| Tampering with history | Verified rows and audit rows cannot be updated or deleted, even by the admin | The owner/editor can change any cell. Version history records it, but nothing blocks it. |
| Account compromise | Attacker still faces the app's database rules; data lives outside the admin's personal Google account | The attacker owns the spreadsheet, the script **and** the same-account backups. |

**Safeguards that would be mandatory if Sheets were used anyway:**
- A single script-wide lock around every write.
- A "journal first, then apply" pattern with an idempotency key on every operation.
- A nightly reconciliation job that recomputes all balances from the journal and alerts on any mismatch.
- Sheets protected so that only the script's account can edit them.
- A dedicated Google account used only for the system, with 2-step verification.
- Backups copied to a **different** account or provider.
- Monthly restore tests.

Even with all of these, the guarantees are weaker than today's.

**Conclusion:** using Sheets as the primary ledger would trade away the integrity guarantees your priority #1 depends on. As you asked, we do not recommend compromising financial integrity to reach zero cost.

---

## 5. Backup and recovery strategy (for the recommended option)

Supabase **Free has no automatic backups**. Its documentation recommends that free projects "regularly export their data using the Supabase CLI db dump command and maintain off-site backups". Pro includes daily backups kept for 7 days. Point-in-time recovery is an add-on costing about US$100/month for 7 days.

**Proposed ₱0 backup design (to be built as a docs/ops task in S41, only with your approval):**
1. **Daily automated dump:** a scheduled GitHub Actions job runs `supabase db dump` (schema + data) every night. It runs at an off-peak minute, because GitHub notes that scheduled runs can be delayed or dropped at busy times.
2. **Encrypt** the dump with a key only you hold.
3. **Store two copies in two different places:**
   - a private GitHub repository or artifact;
   - a Google Drive folder in a **separate** Google account used only for backups (15 GB free).
4. **Retention:** daily for 30 days, monthly for 12 months, yearly forever. A small database compresses well, so this fits the free storage for years.
5. **Integrity check:** each night the job restores the dump into a throw-away local database and runs the existing `test:db` suite plus balance checks. A failure sends an alert.
6. **Restore drill:** once a month a human restores the latest backup into a local copy and compares member balances with the live dashboard (a checklist will be provided).
7. **Accidental-deletion protection:**
   - the backup account has no delete rights on the live system, and vice versa;
   - backups are never stored only in the same place as the live data;
   - 2-step verification is on for every account involved.
8. **Full export:** existing reports already export to Excel/PDF. A full SQL dump is the complete, portable copy of every financial record.

GitHub notes that included Actions usage for private repositories on the free plan is a **monthly dollar allowance (US$12)**, and that standard runners are free in public repositories. A backup repository must stay **private**, so check the job's minutes against that allowance. A nightly dump of a small database takes a few minutes, which should fit comfortably; this needs confirming in S41.

**Is the free setup adequate?** It is adequate *if* the backup job and monthly restore drill are actually maintained. Its weak points are human ones: nobody notices a failing alert, or keys get lost. Supabase Pro's managed daily backups remove some of that burden.

---

## 6. Estimated capacity

**Assumptions (estimates, not guarantees):**
- Each member has 24 schedule items, makes 24 contribution payments and submits 24 payment confirmations a year.
- About 30 % of members borrow, with about 12 repayments a year.
- Each payment produces its ledger, allocation, notification and audit rows. Notifications are about 120 per member per year, including reminders.
- Average row sizes were measured from the local database: audit 605 B, notification 427 B, ledger 246 B, contribution 208 B, schedule item 88 B.
- Index overhead roughly doubles raw size.
- Result: about **0.5 MB per member per year** in PostgreSQL, and about **600 rows ≈ 7,000 cells per member per year** in Sheets.

| Members | Data growth / year | Typical concurrent users at peak | Supabase Free (500 MB cap) | Apps Script + Sheets |
|---|---|---|---|---|
| 10 | ~5 MB · ~70k cells | 1–3 | Decades of room | Works; quotas no issue |
| 50 | ~25 MB · ~350k cells | 3–8 | ~19 years | Works; month-end lock queues short |
| 100 | ~50 MB · ~0.7M cells | 5–15 | ~9 years | Works; daily jobs need batching; sheets get slower |
| 250 | ~125 MB · ~1.8M cells | 10–30 | ~3–4 years, then Pro (or archive) | Near the **30 simultaneous executions** limit at peaks; ~2 years of data in one spreadsheet before splitting |
| 500 | ~250 MB · ~3.5M cells | 20–50 | ~2 years, then Pro | Exceeds 30 concurrent at peaks; 20M-cell cap in ~5 years; daily jobs near the 90-min free trigger budget |
| 1,000 | ~500 MB · ~7M cells | 40–100 | ~1 year, then Pro | **Not realistic:** concurrency, the 6-min/90-min limits and the 20M-cell cap (~3 years) all bind |

**Backup size:** the compressed dump is roughly a third to a tenth of the database size, so even 1,000 members over 10 years stays within free cloud storage if retention is pruned as described in §5.

**Volume caveat:** most growth is audit and notification rows. With the owner's approval, old *notifications* (not financial or audit records) could later be archived to backups and removed to extend the free tier.

---

## 7. Long-term cost comparison

Supabase prices are in US$. The pesos below are approximate (about ₱58–60 per US$); please check the current rate.

| | **A. Apps Script + Sheets + Drive** | **B. Current: Supabase + static host** | **C. Alternatives** |
|---|---|---|---|
| Monthly cost to start | ₱0 | ₱0 (Supabase Free + Cloudflare Pages Free) | ₱0–₱300+ |
| Yearly cost | ₱0 (free Google account) | ₱0 while within free limits | varies |
| When cost appears | Workspace (paid) for higher quotas; storage beyond 15 GB | Supabase **Pro from US$25/month (~₱1,500/month, ~₱18,000/year)** for daily backups, no pausing and 8 GB | — |
| Unavoidable costs | **Rebuild effort (very large, one-time)** | None to start. Optional custom domain (yearly fee) | — |
| Free-tier risks | Quotas "may change without notice"; one account holds everything | Free project **paused after 1 week of inactivity**; **no automatic backups**; 500 MB; 2 active projects; terms may change | — |

**Option C, other viable paths** (named for completeness; not researched in depth for this report, so check current terms before choosing):
- **C1:** Supabase Free now, then Pro when needed. This is option B with a planned upgrade point. **Recommended.**
- **C2:** Another hosted PostgreSQL provider's free tier, or self-hosted PostgreSQL + PostgREST on a small paid server (typically a few US$ per month). Because the system is plain PostgreSQL, the database, rules and tests move with it. Sign-in (Supabase Auth) would need replacing or self-hosting.
- **C3:** Workspace + Apps Script. This gives higher quotas but still has the integrity gaps of option A, and Workspace itself is a paid subscription.

**Most realistic long-term ₱0:** **Option B/C1.** It costs ₱0 from day one for a small organisation and keeps all the existing work and safeguards. It also has a clear, modest upgrade path that changes no code. Option A is ₱0 in hosting fees but costs far more in rebuild effort and financial risk.

**Pausing caveat for Option B:** Supabase states that free projects are paused after 1 week of inactivity, and that paid projects are never paused. Supabase's pages that we read do not define what counts as "activity" or describe the restore procedure. If you choose B, we will confirm this with Supabase's current documentation at S41. A nightly backup job that connects to the database may or may not count as activity, so it must not be relied on until confirmed.

---

## 8. Migration and portability (if Apps Script were chosen)

| Component | Reusable? |
|---|---|
| Business rules (D1–D38) and the specification | Yes, as requirements |
| Golden loan fixtures, test scenarios | Yes, as test cases |
| TypeScript money/interest engine (`src/lib/money.ts`, `src/lib/loans`) | Largely yes (Apps Script runs modern JavaScript) |
| React UI components & pages | Partly. They would have to be bundled into one HTML file and every database call (~600 calls in ~56 files) rewired to `google.script.run`. Routing changes because of the iframe sandbox. |
| 242 SQL functions, 150 triggers, 59 security policies | **No. All rewritten** as Apps Script code. |
| 3,231 database tests | **No. Rewritten** for a new test harness. |
| Supabase Auth, forced password change, roles | **No. Replaced** (Google accounts or a custom login). |
| Storage of receipts | Rewritten for Drive. |

**Estimated complexity:** comparable to building the backend again (most of S04–S37 redone). Realistically **several months** of loop work, plus a new round of owner checks and financial reconciliation. **Gradual migration is impractical**, because the two systems cannot safely share one ledger at the same time.

**Main risk:** subtle differences in interest, allocation and profit-sharing results between the old and new implementations. Each would need line-by-line reconciliation against the current system.

**Portability of the recommended option:** the current system is standard PostgreSQL, so it can be moved to any PostgreSQL host with a database dump. Its tests come along. This is the best protection against a provider changing its free tier (your priority #6).

---

## 9. Final recommendation — answers to your questions

1. **Can the complete system realistically run for many years on free Google Apps Script?** It is technically possible after a near-total rewrite. It is **not realistic as a safe long-term home for this system**: quotas can change without notice, there are no transactions, sheets are editable and one account holds everything.
2. **Is it suitable for real savings and lending transactions?** **No**, not as the primary ledger. Sheets is fine for reports or exports *alongside* a real database.
3. **Biggest risks:**
   - half-written postings with no rollback;
   - balances and history that can be edited outside the app;
   - weaker member data isolation;
   - a single Google account controlling data, code and backups;
   - free quotas changing;
   - the cost and risk of the rewrite itself.
4. **Supported volume (estimates):**
   - **Apps Script:** comfortable up to about 100 members; strained around 250; not advisable at 500–1,000.
   - **Current system on Supabase Free:** about 100–250 members for several years, then the US$25/month tier, which comfortably serves 1,000+.
5. **Mandatory safeguards (recommended option):**
   - automated, encrypted, off-site daily backups in two separate places;
   - nightly restore-and-test of the backup;
   - a monthly human restore drill;
   - 2-step verification on every admin, hosting and backup account;
   - separate accounts for live data and backups;
   - keep-alive monitoring for the free-tier pause (once confirmed how "activity" is counted);
   - an alert when the database reaches 70 % of the 500 MB limit;
   - secrets kept only in the hosting provider's settings, never in the code.
6. **Features needing modification:** under Apps Script, nearly all (§3). Under the recommended option, none. Only S41 operations work is added: backup job, keep-alive, monitoring, deployment runbook.
7. **Is Apps Script better for your goal?** **No.** It wins only on "hosting fee = ₱0 with no future upgrade". It loses on money safety, security, longevity and rebuild cost, which are your priorities 1, 2, 3 and 5.
8. **Recommended architecture:**
   - **Keep the current system** (React front-end + Supabase/PostgreSQL).
   - Host the front-end on a free static host (e.g. Cloudflare Pages).
   - Start the database on **Supabase Free** with the mandatory backups above.
   - **Upgrade to Supabase Pro (about US$25/month) when** any of these happens: real member money is being managed and a day's data loss would be unacceptable, the database passes about 350 MB, or the pause/backup limitations become a burden.
   - The PostgreSQL design keeps a door open to cheaper or self-hosted PostgreSQL later.

**Implementation plan (section 9 of your request):** because migration to Apps Script is **not** recommended, no migration plan is proposed. If you approve the recommendation, S41 would deliver the following:
- a deployment and operations runbook;
- the free-tier setup steps you perform yourself: accounts, 2-step verification, secrets;
- the nightly backup and restore-test workflow;
- the keep-alive and size monitoring;
- an upgrade checklist for moving to Pro.

Nothing is deployed until you approve it.

### Decisions needed from you
1. Approve or reject the recommendation (keep the current architecture; start on free tiers with mandatory backups; upgrade on the stated triggers).
2. Where the second backup copy should live: a separate Google account's Drive, or another provider.
3. Your threshold for moving to the paid tier: a member count, a total savings amount, or "from day one with real money".

---
*Sources (read 2026-11-30):*
- Apps Script quotas — developers.google.com/apps-script/guides/services/quotas
- Web apps — developers.google.com/apps-script/guides/web
- HtmlService restrictions — developers.google.com/apps-script/guides/html/restrictions
- LockService — developers.google.com/apps-script/reference/lock/lock-service
- Drive/Sheets limits — support.google.com/drive/answer/37603
- Google storage — support.google.com/googleone/answer/9312312
- Sheets API limits — developers.google.com/sheets/api/limits
- Supabase pricing — supabase.com/pricing
- Supabase backups — supabase.com/docs/guides/platform/backups
- Cloudflare Pages limits — developers.cloudflare.com/pages/platform/limits
- GitHub Actions billing and schedule events — docs.github.com

*Codebase figures were measured from branch `claude/savings-lending-loop-n7kuj1`. Capacity numbers are estimates based on the stated assumptions.*
