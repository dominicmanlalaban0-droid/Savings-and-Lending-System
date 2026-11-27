# Goal Budget (per slice)

> Bounds a single slice's GOAL.md so one hard slice cannot eat the day.

## Limits

- **Maximum total tokens per slice:** 1,000,000 (money/security slices) · 600,000 (ui/tooling)
- **Maximum attempts:** 3 (enforced by `loop-ledger.json` + `$loop-guard`)
- **Maximum wall-clock:** 1 day from first attempt

## Exceedance Policy

If the budget is exceeded, the build loop MUST:
1. Halt the slice.
2. Set `GOAL.md` status to BLOCKED and move the slice to STATE.md → Escalated.
3. Append a failure note to `goal-run-log.md`.
4. Await human intervention.
