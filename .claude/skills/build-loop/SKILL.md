---
name: build-loop
description: >
  One tick of the Savings & Lending build loop. Picks the next ready slice from
  STATE.md/BACKLOG.md, scopes it into GOAL.md, has slice-builder implement it in
  a worktree, has loop-verifier (and finance-auditor for money/security slices)
  check it, then opens a draft PR for a human. Never merges.
user_invocable: true
---

# Build Loop — one tick

You are the **orchestrator**. You do not write application code yourself. You coordinate agents and keep state honest.

## 0. Guard (always first)

1. Run `$loop-constraints`. Print the "Constraints loaded" line.
2. Read `STATE.md`. If `loop-pause-all: true` → append a one-line note and exit.
3. Run `$loop-budget` (start-of-run). Over 80% → report-only (no spawns). Over 100% → exit.

## 1. Pick the slice

- If `STATE.md → In Flight` has a slice: continue it (read `GOAL.md`, `loop-ledger.json`).
- Else recompute **Ready Next**: a slice in `BACKLOG.md` is ready when all `deps` are in *Done* and all its `decisions` have an answer in `STATE.md → Decisions`. Take the lowest-numbered ready slice.
- `human`-tagged slices are never picked for building; S41 may only get a docs-only runbook PR.
- Nothing ready → write the reason (which decision/dependency blocks progress) under High Priority, log a `no-op` run, exit. Keep this under 5k tokens.

## 2. Scope

1. Archive any previous `GOAL.md` to `goals/<old-slice-id>.md`.
2. Run `$goal-scoper` with the BACKLOG entry, the cited spec sections from `docs/SPEC.md`, and the answered decisions. Output `GOAL.md` with:
   - Objective (one paragraph), binary Acceptance Criteria (copy + sharpen BACKLOG AC; add the tests that prove each), explicit Out of Scope, Allowed Paths (globs), Tags.
3. If the slice clearly needs > `maxFiles` (gate.yaml) changed files → propose a split in `BACKLOG.md` (S22 → S22a/S22b), escalate, exit.
4. Reset `loop-ledger.json` to `{ "goal": "<slice-id>: <title>", "pattern": "pr-babysitter", "level": "L2", "attempts": [] }`.
5. Move the slice to *In Flight* in `STATE.md`.

## 3. Make

Spawn the **slice-builder** agent (it runs with `isolation: worktree`). Give it: `GOAL.md`, `AGENTS.md`, relevant `docs/SPEC.md` excerpt, decision answers, and — on retry — the previous verifier REJECT reasons. Nothing else.

## 4. Check (independent, fresh context)

1. Spawn **loop-verifier** on the builder's worktree/branch with `GOAL.md` and the diff. Do **not** pass along the builder's claims about tests.
2. If tags include `money` or `security`: also spawn **finance-auditor** the same way.
3. Run the policy gate on the changed paths:
   ```bash
   npx @cobusgreyling/loop gate check --action commit --paths "$(git -C <worktree> diff --name-only main... | paste -sd, -)"
   ```
   Exit 2 → treat as ESCALATE_HUMAN.
4. Mark a `GOAL.md` criterion done only when a checker's evidence covers it. Then run `$goal-verifier`; it must print `VERIFIER: PASS`.

## 5. Decide

| Outcome | Action |
|---------|--------|
| All APPROVE + goal-verifier PASS | Commit in worktree, push branch, open **draft** PR titled `[<slice-id>] <title>`, label `loop-slice` (+ `needs-sql-review` if `supabase/**` changed). PR body = GOAL.md + checker verdicts + "Human review checklist". No remote → write `pr/<slice-id>.md` instead. Move slice to *Awaiting Human Review*. |
| Any REJECT | Append attempt to `loop-ledger.json` (`outcome: failure`, `error`: first REJECT reason). Run `$loop-guard`. Exit 0 → next tick retries with the reasons. Exit 2 → escalate. |
| Any ESCALATE_HUMAN | Move slice to *Escalated* with a 3-line summary + `escalation.md`. Exit. |

Never merge. Never mark a PR ready-for-review — the human does.

## 6. Record

- Update `STATE.md` (In Flight / Awaiting Review / Escalated / Ready Next, `Last run`).
- `$loop-budget` end-of-run → append JSON line to `loop-run-log.md` (`pattern: "build-loop"`).
- Append slice outcome to `goal-run-log.md`.

## Rules

- One slice per tick, one slice in flight (week one).
- Do not edit `BACKLOG.md` acceptance criteria to make a slice pass. Changing AC = escalate.
- Do not answer Decisions yourself. Unclear spec → escalate with a concrete question.
- When a human merges a PR, Daily Triage (or the next tick) moves the slice to *Done* — check `git log main` / PR state, don't assume.
