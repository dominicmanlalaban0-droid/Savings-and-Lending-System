## [Sxx] Slice title

**Slice:** Sxx · **Tags:** money / security / migration / ui / tooling · **Spec:** docs/SPEC.md §…

### Goal & acceptance criteria
<!-- pasted from GOAL.md, each with the test that proves it -->

### Checker verdicts
- loop-verifier: APPROVE / REJECT — evidence
- finance-auditor (money/security only): APPROVE / REJECT — invariant table
- goal-verifier: VERIFIER: PASS

### Human review checklist
- [ ] Every new table has RLS in the same migration; policies read line by line
- [ ] No merged migration edited; no secrets / service-role key in `src/`
- [ ] Money math uses integer minor units / numeric; verified-only totals
- [ ] Pending submissions have no balance effect
- [ ] Ran locally: `npm run lint && npm run typecheck && npm test && npm run test:db && npm run build`

_Opened as draft by the build loop. A human marks ready and merges._
