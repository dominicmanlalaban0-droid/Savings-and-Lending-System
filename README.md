# Savings & Lending Management System — loop setup

Loop-engineering scaffold for building the system in `docs/SPEC.md` with Claude Code.
**Nothing has run yet.** No application code exists; the loops will build it slice by slice.

## What's here

| File | Role |
|------|------|
| `docs/SPEC.md` | Project proposal (source of truth) |
| `BACKLOG.md` | Spec decomposed into 41 PR-sized slices (S01–S41) with deps, tags, acceptance criteria, and 10 open decisions |
| `STATE.md` | Live loop state: in flight, ready, blocked, awaiting review, done, escalations, **Decisions table** |
| `LOOP.md` | The three loops, their commands, human gates, promotion criteria |
| `AGENTS.md` / `CLAUDE.md` | Stack, commands, money & security rules every agent follows |
| `.claude/agents/` | `slice-builder` (maker, worktree) · `loop-verifier` (checker) · `finance-auditor` (money/security checker) |
| `.claude/skills/` | `build-loop` (orchestrator) + loop-engineering skills: triage, PR triage, goal-scoper/verifier, minimal-fix, loop-guard, loop-budget, loop-constraints |
| `gate.yaml`, `docs/safety.md`, `loop-constraints.md` | Denylist, file cap, no auto-merge, tool scopes |
| `loop-budget.md`, `goal-budget.md`, `loop-ledger.json`, `*-run-log.md` | Budgets, circuit breaker, run history |

## Before starting the loops

1. Put this folder in a Git repo, commit, and push to GitHub. Protect `main` (PR + 1 approval + required checks).
2. Answer **D1–D10** in `STATE.md → Decisions` (currency, interest methods, allocation order, penalties, profit definition, rounding, …). Money slices stay blocked until they're answered.
3. Install the Supabase CLI and Docker locally (the loops use a local Supabase stack only).
4. Check health: `npx @cobusgreyling/loop doctor .`

## Starting (in Claude Code, from the repo root)

```bash
/loop 1d Run $loop-triage. Read STATE.md and BACKLOG.md. Reconcile merged PRs into Done, recompute Ready Next and Blocked, list CI failures and spec drift. Do not edit code.
/loop 30m Run $build-loop
/loop 15m Run $pr-review-triage on PRs labelled loop-slice. Update pr-babysitter-state.md. No auto-merge, no fixes.
```

To try a single slice by hand first: `Run $build-loop` once, then review the draft PR.

Kill switch: set `loop-pause-all: true` in `STATE.md`.
