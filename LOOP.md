# LOOP.md — Savings & Lending Management System

Built with [loop-engineering](https://github.com/cobusgreyling/loop-engineering) patterns, following its
**refactor / change path**: decompose the spec into slices, run each slice through maker → checker → human,
never one big unattended build.

State: STATE.md · Queue: `BACKLOG.md` · Spec: `docs/SPEC.md` · Tool: **Claude Code**

## Active Loops

| # | Loop | Pattern | Cadence | Level | State file | Command |
|---|------|---------|---------|-------|-----------|---------|
| 1 | **Build** | refactor path (goal + maker/checker) | 30m while a human is around, or on demand | L2 assisted | `STATE.md`, `GOAL.md`, `loop-ledger.json` | `/loop 30m Run $build-loop` |
| 2 | **PR Babysitter** | pr-babysitter | 15m | L1 watch (report-only) | `pr-babysitter-state.md` | `/loop 15m Run $pr-review-triage on PRs labelled loop-slice. Update pr-babysitter-state.md. No auto-merge, no fixes.` |
| 3 | **Daily Triage** | daily-triage | 1d (08:00 Asia/Manila) | L1 report | `STATE.md` | `/loop 1d Run $loop-triage. Read STATE.md and BACKLOG.md. Reconcile merged PRs into Done, recompute Ready Next and Blocked, list CI failures and spec drift. Do not edit code.` |

None of these are running. Start them in the order 3 → 1 → 2 once the human gates below are cleared.

## Loop 1 — Build (one tick)

Full procedure: `.claude/skills/build-loop/SKILL.md`. Summary:

1. **Guard** — `$loop-constraints`, then `$loop-budget`. Exit if `loop-pause-all: true` or over budget.
2. **Pick** — if a slice is In Flight, continue it; else take the first **Ready Next** slice from `STATE.md`. Nothing ready → write why in STATE.md and exit (<5k tokens).
3. **Scope** — `$goal-scoper` turns the BACKLOG entry into `GOAL.md` (objective, binary acceptance criteria, out-of-scope). Reset `loop-ledger.json` for the slice.
4. **Make** — spawn **slice-builder** agent (`isolation: worktree`, branch `loop/<slice-id>-<slug>`). It implements and writes tests; it cannot mark itself done.
5. **Check** — spawn **loop-verifier** (tests, lint, typecheck, scope, denylist). For `money` / `security` slices also spawn **finance-auditor**. Both are fresh agents that never saw the builder's reasoning.
6. **Gate** — `loop-gate check --action commit --paths …` (denylist + maxFiles) and `loop-context --check --ledger loop-ledger.json` (circuit breaker).
7. **Hand off** — all checkers APPROVE → open a **draft PR** labelled `loop-slice` (or write `pr/<slice-id>.md` if no remote). Move slice to *Awaiting Human Review*. Any REJECT → log attempt, retry (max 3) → escalate.
8. **Record** — Update STATE.md, append to `loop-run-log.md` and `goal-run-log.md`.

## Human Gates

- **Every merge is human.** No auto-merge, ever, in this project (financial system).
- **Decisions D1–D10** in `STATE.md` must be answered before the slices that need them.
- **SQL migrations, RLS policies, Edge Functions** (`supabase/**`) — always flagged in the PR for line-by-line human review.
- **Money/security slices** require APPROVE from both loop-verifier and finance-auditor before a PR is even opened.
- **Slice too big** (> `maxFiles`) → the loop proposes a split in BACKLOG.md and escalates; it does not build it.
- **3 failed attempts** on a slice, or circuit breaker exit 2 → escalate with `escalation.md` summary.
- **S41 (backups, hosting, production deploy, secrets)** is human-only.

## Worktrees

- Builder always runs with `isolation: worktree`; one worktree per attempt.
- Verifier and finance-auditor run in the builder's worktree read-only (they may run commands, not edit).
- Discard the worktree after a REJECT; keep it until the PR is merged after APPROVE.

## Multi-loop coordination

Priority: Build → PR Babysitter → Daily Triage. Only the **Build** loop writes code. PR Babysitter is report-only in this setup; Daily Triage only edits `STATE.md`. Max **1** slice in flight during week one (raise to 2 independent slices only after 5 clean merges).

## Connectors (MCP)

- GitHub (via `gh` CLI or GitHub MCP): read PRs/checks, open draft PRs, comment. No merge permission for the loop's token.
- Supabase: local CLI only (`supabase start`). **No connection to a hosted/production project from any loop.**

## Budget & Observability

- Caps: `loop-budget.md` · Goal caps: `goal-budget.md`
- Run history: `loop-run-log.md` (loops) and `goal-run-log.md` (per-slice goals)
- Circuit breaker: `loop-ledger.json` + `$loop-guard`
- Kill switch: set `loop-pause-all: true` in `STATE.md`

## Promotion criteria

- Week 1: Build loop runs only while a human is watching; PR Babysitter + Triage report-only.
- After 5 merged slices with zero post-merge fixes: allow Build loop unattended for `ui` / `tooling` slices only.
- `money`, `security`, `migration` slices stay L2 (human merge) permanently.
