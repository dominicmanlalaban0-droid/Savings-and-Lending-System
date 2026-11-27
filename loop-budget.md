# Loop Budget — Savings & Lending Management System

> Caps sized from loop-engineering `patterns/registry.yaml` cost profiles. Tune after week one using `loop-run-log.md`.

## Daily limits

| Loop | Max runs/day | Max tokens/day | Max sub-agent spawns/run |
|------|--------------|----------------|--------------------------|
| Build | 12 | 3M | 3 (slice-builder, loop-verifier, finance-auditor) |
| PR Babysitter | 48 | 500k | 0 (L1 report-only) |
| Daily Triage | 1 | 100k | 0 (L1) |

Per-slice cap: see `goal-budget.md`.

## On budget exceed

1. Stop scheduling (`/loop` cancel) for the affected loop
2. Append event to `loop-run-log.md`
3. Add a line to STATE.md → High Priority

## Kill switch

- Set `loop-pause-all: true` in `STATE.md` (all loops exit on read)
- Resume only after a human sets it back to `false`

## Alerts This Period

_none_
