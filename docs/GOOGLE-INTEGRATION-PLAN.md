# Google Ecosystem Integration — Recommended Architecture & Phased Plan

**Prepared:** 2026-11-30 · **Status:** proposal for owner review. **Nothing here is authorised for implementation yet.** The remaining slices (S37d–S40) continue on the current architecture.
**Companion document:** `docs/HOSTING-ASSESSMENT.md` (why Google Sheets / Apps Script should not become the primary database).

---

## 1. Summary for the owner

**Guiding rule:** Google services *surround* the system; they do not *hold* the money records.

- The live financial records stay in the current PostgreSQL database (Supabase). That is where the transactions, the database-enforced rules and the tamper-resistant audit trail live.
- Google services are added around it for **backups, reports, sign-in convenience, calendars and admin automation**. In each of these, Google is useful and cannot weaken financial integrity.

| Google service | Recommended use | Verdict |
|---|---|---|
| **Google Drive** | Encrypted nightly database backups (separate backup account); report archive | **Use**, high value |
| **Google Sheets** | Exported reports, management dashboards, ad-hoc analysis (read-only copies) | **Use**, reporting only |
| **Google Sign-In** | Optional "Sign in with Google" for *existing, approved* accounts; roles unchanged | **Use, with safeguards** |
| **Google Calendar** | "Add to Google Calendar" links for members; optional admin calendar of due dates | **Use, optional**; never records money |
| **Apps Script** | Admin-side helpers: report formatting, Drive housekeeping, monitoring | **Use selectively**, not as the backend |
| **Gmail / email** | Admin-only alerts (e.g. backup failed) | **Only with your approval**; no member emails |
| Sheets + Apps Script as the *entire* system | — | **Not recommended** (see the hosting assessment) |

**Cost:**
- All recommended pieces fit within Google's free tiers. The Drive and Calendar APIs' standard tier is "enabled by default at no cost" and "never produces charges on a Google Cloud bill" (Google's wording).
- Recurring cost stays **₱0** unless you later choose Google Workspace (a per-user subscription) or the paid database tier discussed in the hosting assessment.

---

## 2. What stays in the current architecture (non-negotiable for integrity)

| Stays | Why |
|---|---|
| PostgreSQL database (Supabase) as the **single source of truth** for members, contributions, loans, withdrawals, profit sharing, ledger, audit log | All-or-nothing transactions; database-enforced rules (no overdraft, released ≤ approved, immutable verified records); 3,231 automated database checks |
| Supabase Auth (email + password) as the account system | Existing role model (Admin / Member, D18 separate admin member account), forced password change, account status |
| Approval workflows (verification, loan approval/release, withdrawal approval/release, profit-sharing "Post Distribution") | Only performed inside the app by an authorised admin; no Google service can approve or post |
| In-app notifications & reminders (D28–D30, D35) | Already built; Google channels are optional extras, never replacements |

**Rule for every Google integration:** Google receives *copies* or *links*. It never receives write access to the financial database.

---

## 3. Service-by-service design

### 3.1 Google Drive — backups and document archive  (Phase 1)

**Design:**
1. A nightly job (GitHub Actions, free) runs `supabase db dump` (schema + data).
2. The dump is **encrypted** with a key only you hold, then uploaded to Google Drive.
3. The Drive belongs to a **separate "backup" Google account** used for nothing else, with 2-step verification turned on.
4. **Access scope:** uploads use the Drive permission `drive.file`, which can only see files the app itself created. Google lists it as **"non-sensitive"** and **"recommended"**, and non-sensitive-only apps do **not** need Google's app verification. The broad `drive` scope is "restricted" (it requires a security assessment), so it is not used.
5. **Folder layout:** `/SLMS-Backups/daily/` (keep 30), `/monthly/` (keep 12), `/yearly/` (keep all), `/reports/` (exported reports), `/restore-tests/` (logs).
6. **Integrity:** each night the job restores the dump into a throw-away database and runs the existing database tests and balance checks. The result is recorded with the S37d hook `record_system_event('backup_succeeded' | 'backup_failed' | 'restore_test_failed', …)`, and failures appear as critical admin alerts in the app.
7. **Second copy:** the same encrypted file is also kept as a private GitHub artifact or repository, so no single account holds every copy.
8. **Recovery procedure:** a written runbook (S41) covers how to download, decrypt, restore to a new project, and reconcile balances against the last known report. A human restore drill is done monthly.

**Limits:**
- 15 GB free storage per account, shared with that account's Gmail and Photos. That is ample for years of compressed dumps of a small organisation's database.
- Drive API quotas are measured in quota units (1,000,000 per minute per project). A nightly upload uses a tiny fraction.

**Security:**
- Backups are encrypted *before* they reach Google.
- The backup account cannot touch the live database, and the live system cannot delete backups.
- The decryption key is stored offline (printed or in a password manager), never in Drive.

### 3.2 Google Sheets — reporting and analysis only  (Phase 2)

**Already available today:** every report from S34–S37 exports to **Excel (.xlsx)**, which opens directly in Google Sheets (File → Import, or upload to Drive). Zero work, zero cost.

**Proposed additions:**
- **"Save to Google Drive / open in Sheets"** button on reports. It uses the same non-sensitive `drive.file` permission, granted by the admin when first used, and creates a new spreadsheet copy in the admin's Drive.
- **Management dashboard workbook:** a scheduled, **read-only** export of agreed summary figures to a Sheets workbook in the admin's Drive. Examples: monthly totals, loan portfolio, savings by member, overdue counts.
  - It runs from the same nightly job, using a **dedicated read-only database role** that can only run approved reporting queries.
  - Sheets charts and pivot tables can then be built freely.
- **Labelling:** every exported sheet is stamped "Copy generated <date/time> — not the official record". Edits in Sheets never flow back into the system.

**Limits:**
- 20 million cells (or 100 MB) per spreadsheet.
- Sheets API: 300 read/write requests per minute per project, 60 per user.
- Both are irrelevant at report scale.

**Security:**
- Exports contain member financial data, so they go only to the admin's or backup account's Drive, never to "anyone with the link".
- Member-level exports are admin-only, matching the existing in-app rules.

### 3.3 Google Account sign-in  (Phase 3)

**Feasibility:**
- Supabase Auth supports "Sign in with Google". This needs a Google Cloud OAuth client (Web application) whose callback URL is added in Supabase.
- It requests only the basic scopes `openid`, `email` and `profile`. Google states that apps using only non-sensitive scopes are not required to complete app verification. Showing your logo and organisation name needs a lighter "brand verification", which Google says "may take a few business days".

**Design (roles and approvals untouched):**
1. **Linking only, no new sign-ups.**
   - Google sign-in is offered only to accounts that already exist: approved members, plus the admin if you choose.
   - Supabase links a Google identity to an existing user with the same email automatically. (Supabase notes the pre-account-takeover risk with unverified emails, and removes unconfirmed identities when linking.)
   - Any Google sign-in that does **not** match an approved, active account is refused, its stray auth record is removed, and an admin alert is raised.
   - Membership still requires the existing application → admin approval flow.
2. **Roles come only from the system**, not from Google. Admin vs Member is still read from `profiles`. A Google login for the admin's *personal member* account (D18) gives member access only.
3. **Approvals are unaffected.** Signing in proves identity only. Every financial action still runs through the same database functions and permission checks.
4. **Admin account:**
   - The admin keeps email + password as the primary method.
   - Add a second factor (Supabase MFA; confirm availability on the chosen plan at implementation time).
   - Optionally, Google sign-in for the admin only if the admin's Google account has 2-step verification.
5. **Recovery:** members can still use email + password (the existing reset flow). Google is an *additional* door, not the only one.
6. **Audit:** sign-in method and linking events are recorded. S37a's "account & security" notifications can tell a member "Google sign-in was linked to your account".

**Limits and risks:**
- If a member loses their Google account, they fall back to email + password.
- If a member's Google account is compromised, that account's member data is exposed (read-only views and requests). Mitigation: members cannot move money themselves (all postings need admin action), and alerts are raised.
- The redirect setup must use the final hosting URL (decided in S41).

### 3.4 Google Calendar  (Phase 4, optional)

**Members (recommended, no API, no data sharing):**
- Each reminder in the member dashboard (S37b) gets an **"Add to Google Calendar"** link.
- It opens Google Calendar with the due date, title and a link back to the portal pre-filled. The member chooses whether to save it.
- No member data is sent to any Google API by the system, and nothing is created without the member's own click.

**Admin (optional):**
- An admin-only calendar of key dates: profit-period cutoff, loan reminder dates, schedule due dates summary, backup drill reminders.
- Created by a small Apps Script, or by the nightly job, in the admin's own calendar.
- The Calendar API standard tier is free (10,000 requests per minute per project).
- Calendar scopes may require Google verification for a public app. For a single-admin, internal use they can run as a personal or development project. This should be confirmed when implemented.

**Not recommended:** a public calendar feed (URL subscription). Google's help page says a calendar can be added by link only "if the other person's calendar is public", which would expose member due dates.

**Rule:** calendar events are reminders only. They never create, change or confirm a transaction. Event text avoids amounts for member privacy, unless you decide otherwise.

### 3.5 Apps Script and Google automation  (Phase 5, selective)

| Task | Suitable for Apps Script? | Notes |
|---|---|---|
| Format/arrange exported report workbooks, build charts | Yes | Runs in the admin's Drive on copies |
| Drive housekeeping (apply retention: keep 30 daily / 12 monthly / yearly) | Yes | In the backup account, as a daily trigger |
| Weekly "backup health" summary (latest backup date, restore-test result) | Yes | Reads the job's log file in Drive |
| Admin calendar entries | Yes (optional) | See 3.4 |
| Running the database backup itself (`pg_dump`) | **No** | Apps Script cannot run database tools; GitHub Actions does this |
| Posting, approving, interest, allocation, profit sharing | **No** | These stay inside the database (integrity) |
| Full migration of the system to Apps Script + Sheets | **Not recommended** | Detailed in `HOSTING-ASSESSMENT.md`: no transactions, editable ledger, quota limits, near-total rewrite |

**Apps Script limits (free account):**
- 6 minutes per run.
- 90 minutes per day of trigger runtime.
- 20 triggers per user per script.
- Email: 100 recipients per day.

All the selective tasks above fit easily.

**Email:**
- No automatic emails to members (per your instruction).
- Optional, with your approval: admin-only emails for critical events, such as a failed backup or failed restore test.
- GitHub already emails the repository owner when a scheduled job fails, which gives a basic alert at no extra setup.

---

## 4. Security considerations (all phases)

1. **One purpose per Google account:**
   - the admin's working account;
   - a separate backup account;
   - optionally a separate "system automation" account.
   2-step verification on all of them. No shared passwords.
2. **Least privilege:** `drive.file` instead of full Drive access, basic sign-in scopes only, and a read-only database role for report exports.
3. **No secrets in code or in Sheets.** Keys live in GitHub secrets and Supabase settings; the backup encryption key is stored offline.
4. **Exports are copies.** They are clearly labelled, never edited back, and never shared publicly.
5. **Google sign-in never creates members and never grants admin.** Roles and approvals remain database-enforced.
6. **Audit:**
   - Backup and restore results are written to the system's `system_events` table (S37d).
   - Sign-in linking and export actions are recorded.
   - The in-app audit log stays the authoritative trail.
7. **Privacy:** member financial data shared with Google services is limited to the admin's and backup accounts. Calendar events for members are created only by the member.

---

## 5. Costs

| Item | Cost |
|---|---|
| Google Drive (backup account, 15 GB free) | ₱0 (an optional Google One storage plan only if ever needed) |
| Google Sheets / Calendar / Apps Script on free accounts | ₱0 within the quotas above |
| Google Cloud project (OAuth client, Drive/Calendar APIs, standard tier) | ₱0 ("no cost", "never produces charges"). Google lists a separate *Scaled Tier* with charges from April 1, 2027. The recommended low-volume use stays on the free Standard Tier; this needs re-checking at implementation time. |
| GitHub Actions (nightly backup job, private repository) | ₱0 within the free monthly allowance (expressed by GitHub as US$12 of compute); a nightly job of a few minutes should fit; to be measured in S41 |
| Google Workspace | **Not required.** Optional paid subscription per user if you later want an organisation domain, higher quotas or shared drives |
| Database hosting | See the hosting assessment: Supabase Free (₱0), with a planned upgrade (about US$25/month) when needed |

---

## 6. Phased implementation plan (each phase needs your approval first)

| Phase | Content | Proposed slice(s) | Depends on | Effort (loop) |
|---|---|---|---|---|
| **0** | Finish S37d–S40 on the current architecture (in progress) | — | — | ongoing |
| **1** | S41 deployment and operations: hosting, encrypted nightly backup to Drive (backup account) + GitHub copy, nightly restore test, `record_system_event` wiring, retention, recovery runbook, restore drill checklist | S41 (you do the account and secret steps; the loop writes the scripts and runbook) | Hosting decision (hosting assessment) | 1–2 slices |
| **2** | Reporting: "Save to Google Drive / Sheets" on reports (`drive.file`); nightly read-only management workbook; "not the official record" stamping | S42 | Phase 1 | 1 slice |
| **3** | Google Sign-In for existing approved accounts: linking-only guard, refusal and alert for unknown accounts, admin MFA, audit and notifications | S43 (security) | Final hosting URL | 1 slice + finance/security audit |
| **4** | Calendar: member "Add to Google Calendar" links on reminders; optional admin calendar | S44 | S37b | 1 small slice |
| **5** | Apps Script helpers: Drive retention, weekly backup-health summary, report formatting; optional admin-only email alerts (only with approval) | S45 | Phase 1 | 1 small slice |

**Testing for every phase:**
- Existing database and app test suites must stay green.
- New tests prove the integration cannot write to financial tables.
- Backups are tested by real restores.
- Sign-in is tested for role separation (member cannot gain admin; unknown Google account refused).

**Rollback:** each phase is additive and can be switched off. Turn off the Google sign-in provider, stop the export job, or remove the calendar links; no financial data depends on it.

---

## 7. Decisions needed from you (when you are ready)

1. Approve the guiding rule: Google services for backups, reports, sign-in convenience and reminders; the PostgreSQL database stays the official record.
2. Phase 1 (with S41): create a **separate Google account for backups**? (Recommended.)
3. Phase 3: should Google sign-in be offered to **members only**, or to the **admin as well** (with 2-step verification required)?
4. Phase 4: should member calendar events include **amounts** or only "Contribution due" / "Loan payment due"? (Recommended: no amounts.)
5. Phase 5: do you approve **admin-only** email alerts for critical failures? (Member emails stay off.)
6. Should Phases 2–5 be added to `BACKLOG.md` as S42–S45 after S41?

---
*Sources (read 2026-11-30):*
- Supabase Google sign-in — supabase.com/docs/guides/auth/social-login/auth-google
- Supabase identity linking — …/auth/auth-identity-linking
- Google OAuth verification — support.google.com/cloud/answer/13463073 and /7454865
- Drive API limits and scopes — developers.google.com/workspace/drive/api/guides/limits and …/api-specific-auth
- Calendar API quota — developers.google.com/workspace/calendar/api/guides/quota
- Calendar add-by-URL — support.google.com/calendar/answer/37100
- Plus the sources listed in `HOSTING-ASSESSMENT.md`

*Not verified from official pages, to be checked at implementation:*
- Google "Testing"-status limits (test-user cap, token lifetime).
- Calendar scope sensitivity classification.
- Supabase MFA availability per plan.
- The "Add to Google Calendar" link format (a long-standing public Google Calendar URL pattern, not on the pages read).
