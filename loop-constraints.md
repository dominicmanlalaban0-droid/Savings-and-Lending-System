# Loop Constraints — Savings & Lending Management System

> The `loop-constraints` skill reads this file at the start of every run.
> Constraints here are **binding** — the agent MUST follow them.

## Push & Merge
- Never merge anything. Never enable auto-merge. Humans merge every PR.
- Always open PRs as **draft**, labelled `loop-slice`; never mark ready-for-review.
- Never push to `main`. Only push `loop/<slice-id>-*` branches.
- Never force-push a branch a human has commented on.

## Paths
- Never edit `.env`, `.env.*`, `secrets/`, `credentials/`, or any file holding keys.
- Never edit an already-merged file in `supabase/migrations/` — add a new migration.
- Never put the Supabase service-role key (or any privileged key) under `src/`.
- Never edit `BACKLOG.md` acceptance criteria, `docs/SPEC.md`, `loop-budget.md` caps, `gate.yaml`, or this file. Propose changes in STATE.md → Escalated.
- Stay inside the Allowed Paths in `GOAL.md`.

## Data & environments
- Only the **local** Supabase stack (`supabase start`). Never connect to a hosted or production project.
- Use fake seed data only. No real member names, contact numbers, or financial records in code, tests, or fixtures.

## Code
- Always run lint, typecheck, tests (and `test:db` when `supabase/**` changed) before proposing a slice.
- Never disable, skip, or weaken tests to get green.
- One slice per run; no refactors outside the slice.
- Max 3 attempts per slice; log each to `loop-ledger.json` and run `$loop-guard` before retrying.
- `money` / `security` slices need APPROVE from both `loop-verifier` and `finance-auditor`.

## Decisions
- Never answer a Decision (D1–D10) yourself or pick a default for an unanswered one. Skip the slice and report it.

## Communication
- Write every escalation to STATE.md → Escalated with the slice id and one concrete question.
- Never close issues or PRs.

## Budget
- If token spend hits 80% of daily cap, switch to report-only.
- If `loop-pause-all: true` in STATE.md, exit immediately.
