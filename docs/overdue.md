# Overdue detection (S25, decision D19)

Migration: `supabase/migrations/*_loan_overdue.sql`. Tests: `supabase/tests/19_loan_overdue.test.sql`,
`src/lib/loans/overdue.test.ts` (SQL ↔ TS cross-check), `src/features/loans/overdue.test.tsx` (UI).

## The rule

Interest accrues daily on the outstanding principal (D2 revised, D14, D15, D17). Reminder dates
(S22 `loan_reminder_schedule`) carry no amounts. There is no penalty and no fee (D4), and being
Overdue never changes any amount: interest keeps accruing exactly as before.

For a loan in `active`, `partially_paid` or `overdue`, evaluated as of date `d`, with
`g = system_settings.grace_period_days` (D4: 5):

| term | definition |
| --- | --- |
| reminder `k` | the latest reminder with `due_date + g < d` (none → result `not_due`) |
| obligation | `loan_interest_obligation(loan, due_date_k)`: interest accrued on `[loan_date, due_date_k)` along the actual principal path (verified repayments before that date replayed), exact, rounded half-up once (D15) |
| interest paid by grace | Σ `interest_paid` of repayments dated ≤ `due_date_k + g` (did the borrower miss reminder `k`?) |
| interest paid to date | Σ `interest_paid` of repayments dated ≤ `d` |
| reminder overdue | interest paid to date < obligation |
| maturity overdue | `overdue_on_maturity_balance` is on, `d > loans.due_date + g` (final reminder + grace) and the balance on `d` (principal + interest accrued − paid) > 0 |

A loan is **Overdue** when it is reminder-overdue or maturity-overdue (reason `maturity` is shown
when both apply). A loan with principal outstanding whose interest obligation is covered is
**current** (before maturity).

Interpretation to confirm with the owner: D19 says "covered if Σ interest_paid with paid_on ≤
reminder + 5 days ≥ obligation". Read literally, a late payment could not cure the loan until
the next reminder's grace ended. So a loan becomes Overdue only when reminder `k` was missed,
and a later payment cures it as soon as the interest paid to date covers obligation(k). Both
sums are stored on every evaluation row.

Amount needed to become current: for a missed reminder, `obligation − interest paid to date`
(`interest_shortfall_centavos`). Payments go to interest first (D3), so paying that amount on any
later date cures the loan. For maturity, the full balance (see the loan's payoff quote).

Worked example (fixture F1 path, ₱10,000 at 5% / month released 2026-01-15): reminder #3
(04-15) obligation = ₱1,230.33. Interest paid by 04-20 = ₱1,181.32 (the 04-10 payment covered
interest only up to 04-10), so on 04-21 the loan is Overdue with ₱49.01 short.

### Status changes

* `active` / `partially_paid` → `overdue` when overdue.
* `overdue` → `partially_paid` when cured and some principal has been paid, otherwise → `active`.
* `fully_paid` (and any other status) is never touched. A payoff moves `overdue` → `fully_paid`.
* Only the evaluation (`loan_overdue_apply`, transaction-local marker) may move a released loan
  into or out of `overdue`. Even the table owner cannot do it directly.

## When it runs

1. **After every verified repayment**, in the same transaction (`loan_post_repayment`, replaced
   in this migration). The loan is evaluated as of today if it is currently Overdue (so a cure is
   judged on today's obligation), otherwise as of the payment date. A payment never makes a loan
   overdue that the daily job would not.
2. **Daily** at 00:05 Asia/Manila, by the pg_cron job `overdue-daily` (`5 16 * * *` UTC) running
   `select public.run_overdue_evaluation()`.
3. **On demand**: Admin → Loans → "Run overdue check now" (RPC `run_overdue_evaluation()`;
   admins may only run it for today).

`run_overdue_evaluation` returns `as_of, evaluated, overdue, newly_overdue, cured, rows_written`.
Running it twice on the same day changes nothing the second time.

## Evaluation log

`public.loan_overdue_evaluations` is immutable (no UPDATE / DELETE / TRUNCATE, even for the
owner) and audited. A row is written when there is no earlier row for the loan, when the status
changes, or when any of result, reason, reminder number, obligation, interest paid by grace,
interest paid to date, maturity flag or new status differs from the loan's latest row. That
means about one row per loan per month from the daily job plus one per repayment. Writing every
run would add one row per open loan per day with no new information, so it is not done.
`balance_centavos` is informational only and is not compared, because it changes daily.

RLS: admins read all rows, a member reads only rows of their own loans, anon reads nothing. No
API role can write. `loan_details` exposes the latest evaluation of an Overdue loan
(`overdue_reason`, `overdue_reminder_no`, `overdue_reminder_due_date`, `overdue_grace_ends_on`,
`overdue_interest_shortfall_centavos`, `overdue_balance_centavos`, `overdue_evaluated_on`).

## Settings

* `grace_period_days` (existing, D4 = 5) is the overdue grace.
* `overdue_on_maturity_balance` (new, default **on**, owner to confirm) turns the maturity rule on
  or off. Admins edit both in Settings. Changes are audited by the `system_settings` audit
  trigger. Both are read live at each evaluation.

## Scheduler setup

* **Local (Supabase CLI):** the Postgres image ships `pg_cron` in `shared_preload_libraries`, and
  the migration runs `create extension if not exists pg_cron` plus `cron.schedule(...)`. Check it
  with `select * from cron.job;`. `supabase db reset` recreates the job.
* **Hosted Supabase:** enable the `pg_cron` extension (Database → Extensions) **before**
  applying the migration, or run the same `select cron.schedule('overdue-daily', '5 16 * * *',
  'select public.run_overdue_evaluation()');` afterwards. pg_cron schedules are in UTC.
* **Without pg_cron:** the migration does not fail. Its guarded `DO` block only raises a notice.
  Run the check manually every day: as an admin with the "Run overdue check now" button, or from
  SQL as the database owner with `select * from public.run_overdue_evaluation();`. The posting
  hook still re-evaluates on every repayment.
