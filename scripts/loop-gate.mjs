#!/usr/bin/env node
// Local stand-in for `loop gate check`: enforces gate.yaml denylist + maxFiles.
// Usage: node scripts/loop-gate.mjs --action commit --paths a,b,c
// Exit 0 = allowed, 2 = escalate to human.
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] ?? '' : ''; };
const action = get('--action') || 'commit';
const paths = get('--paths').split(',').map((p) => p.trim()).filter(Boolean);

const yaml = readFileSync(new URL('../gate.yaml', import.meta.url), 'utf8');
const section = (name) => {
  const m = yaml.match(new RegExp(`^${name}:\\n((?:\\s+- .*\\n?)*)`, 'm'));
  return m ? [...m[1].matchAll(/-\s+"?([^"\n]+)"?/g)].map((x) => x[1]) : [];
};
const denylist = section('denylist');
const autoMerge = section('autoMergeAllowlist');
const maxFiles = Number((yaml.match(/^maxFiles:\s*(\d+)/m) || [])[1] ?? Infinity);

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
const matches = (p, globs) => globs.filter((g) => globToRegExp(g).test(p));

const problems = [];
for (const p of paths) {
  const hit = matches(p, denylist);
  if (hit.length) problems.push(`denylisted: ${p} (${hit.join(', ')})`);
}
if (paths.length > maxFiles) problems.push(`too many files: ${paths.length} > maxFiles ${maxFiles}`);
if (action === 'auto-merge') {
  for (const p of paths) if (!matches(p, autoMerge).length) problems.push(`not auto-mergeable: ${p}`);
}

if (problems.length) {
  console.log(`GATE: ESCALATE (${action})\n- ` + problems.join('\n- '));
  process.exit(2);
}
console.log(`GATE: ALLOW (${action}) — ${paths.length} file(s), maxFiles ${maxFiles}`);
