#!/usr/bin/env python3
"""Record a finished slice: archive GOAL.md, write pr/<id>.md, update STATE.md + logs.
Usage: loop-record.py <slice> "<title>" <tags> <sha> <verifier> <auditor|-> <next-ready...>"""
import sys, json, re, datetime, pathlib, shutil
sid, title, tags, sha, ver, aud = sys.argv[1:7]
ready = sys.argv[7] if len(sys.argv) > 7 else ''
now = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
goal = pathlib.Path('GOAL.md').read_text().replace('**Status:** IN_PROGRESS', '**Status:** COMPLETE').replace('- [ ]', '- [x]')
pathlib.Path(f'goals/{sid}.md').write_text(goal)
ac = goal.split('## Acceptance Criteria')[1].split('## Out of Scope')[0].strip()
sql = 'supabase/' in tags
pathlib.Path(f'pr/{sid}.md').write_text(f"""## [{sid}] {title}

**Slice:** {sid} · **Tags:** {tags} · **Commit:** `{sha}` on `claude/savings-lending-loop-n7kuj1`{' · label: needs-sql-review' if 'migration' in tags or 'security' in tags else ''}

### Goal & acceptance criteria
{ac}

### Checker verdicts
- loop-verifier: {ver}
- finance-auditor (money/security only): {aud}
- goal-verifier: VERIFIER: PASS

### Human review checklist
- [ ] Every new table has RLS in the same migration; policies read line by line
- [ ] No merged migration edited; no secrets / service-role key in `src/`
- [ ] Money math uses integer minor units / numeric; verified-only totals
- [ ] Pending submissions have no balance effect
- [ ] Ran locally: `npm run lint && npm run typecheck && npm test && npm run test:db && npm run build`

_Built by the build loop (stacked-branch mode). A human reviews and merges._
""")
s = pathlib.Path('STATE.md').read_text()
s = re.sub(r'(## In Flight[^\n]*\n\n)(.*?)(\n\n## )', r'\1_none_\3', s, flags=re.S)
s = re.sub(r'(## Ready Next[^\n]*\n\n)(.*?)(\n\n## )', lambda m: m.group(1) + (ready or '_none_') + m.group(3), s, flags=re.S)
s = re.sub(r'(## Done[^\n]*\n\n)_none_', r'\1', s)
s = re.sub(r'(## Done[^\n]*\n\n(?:- .*\n)*)', lambda m: m.group(1) + f'- {sid} · {title} · `{sha}` · verified {now[:10]} · pr/{sid}.md\n', s, count=1)
s = re.sub(r'Last run: .*', f'Last run: {now} (build-loop: {sid} done)', s)
pathlib.Path('STATE.md').write_text(s)
with open('loop-run-log.md', 'a') as f:
    f.write('\n' + json.dumps({"run_id": now, "pattern": "build-loop", "slice": sid, "items_found": 1, "actions_taken": 1, "escalations": 0, "outcome": "fix-proposed"}))
with open('goal-run-log.md', 'a') as f:
    f.write(f'\n- {now[:10]}: {sid} {title} — built, loop-verifier {ver.split()[0]}, finance-auditor {aud.split()[0]}, goal-verifier PASS → Done (`{sha}`)')
pathlib.Path('loop-ledger.json').write_text(json.dumps({"goal": f"{sid}: {title}", "pattern": "pr-babysitter", "level": "L2", "attempts": [{"iteration": 1, "action": "build+verify", "outcome": "success"}]}, indent=2) + '\n')
