#!/usr/bin/env bash
# Mark a scoped slice (GOAL.md already written) as In Flight, reset ledger, commit + push. Prints HEAD.
set -e
sid="$1"; title="$2"
python3 - "$sid" <<'PY'
import re,sys
p='STATE.md'; s=open(p).read()
s=re.sub(r'(## In Flight[^\n]*\n\n)_none_', r'\1- %s · attempt 1/3 · checkers: pending' % sys.argv[1], s)
open(p,'w').write(s)
PY
printf '{ "goal": "%s: %s", "pattern": "pr-babysitter", "level": "L2", "attempts": [] }\n' "$sid" "$title" > loop-ledger.json
npx prettier --write loop-ledger.json >/dev/null
git add -A && git commit -qm "loop: scope $sid

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01BitpGHF4RA2hxQwnkq1pbD" && git push -q 2>&1 | tail -1
git rev-parse --short HEAD
