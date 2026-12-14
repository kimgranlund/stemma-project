#!/usr/bin/env node
// Runs the lint checks (scripts/lint/checks.mjs) and the type check, and
// compares what they find with scripts/lint/baseline.json: the violations main
// had when each check was added. Only new violations fail. A baseline entry
// that no longer occurs is reported, so the baseline only ever shrinks.
//
//   node scripts/lint/index.mjs                  check (part of npm run validate)
//   node scripts/lint/index.mjs --selftest       each check must flag its negative control
//   node scripts/lint/index.mjs --update-baseline   rewrite the baseline to what is found now
//   node scripts/lint/index.mjs --only layers,types  run some checks
//
// Baseline entries count: { "<check>": { "<key>": n } }. A key found more
// often than its count fails too, so a second copy of a known duplicate is new.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CHECKS } from './checks.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const baselinePath = join(root, 'scripts', 'lint', 'baseline.json');
const args = process.argv.slice(2);
// tsc runs in a child process, so the two type checks start first and run while the other checks do.
const run = promisify(execFile);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;

// T1: TypeScript over src/ with checkJs (tsconfig.json). Keys are files; the count is the number of errors.
const types = {
  name: 'types',
  criteria: 'T1',
  early: true,
  input: async () => {
    const tsc = join(root, 'node_modules', '.bin', 'tsc');
    if (!existsSync(tsc)) return { missing: true, text: '' };
    try { return { text: (await run(tsc, ['-p', root], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })).stdout }; }
    catch (e) { return { text: String(e.stdout ?? '') }; }
  },
  scan: ({ text }) => [...text.matchAll(/^(\S+?)\(\d+,\d+\): error (TS\d+): ([^\n]*)/gm)]
    .map((m) => ({ key: m[1], message: `${m[1]}: ${m[2]} ${m[3]}` })),
  bad: { text: 'src/a.js(1,2): error TS2339: Property \'x\' does not exist on type \'{}\'.\n' },
};

// T1, strict: the folders tsconfig.strict.json includes (everything below the session) under strict
// TypeScript. Errors that other files get from being imported are left to the types check. Keys are a
// file and an error code, so fixing one kind of error cannot pay for adding another.
const STRICT_FOLDERS = JSON.parse(readFileSync(join(root, 'tsconfig.strict.json'), 'utf8')).include.map((g) => g.split('/')[1]);
const typesStrict = {
  name: 'types-strict',
  criteria: 'T1',
  early: true,
  input: async () => {
    const tsc = join(root, 'node_modules', '.bin', 'tsc');
    if (!existsSync(tsc)) return { missing: true, text: '' };
    // cwd is the root so tsc prints root-relative paths the scan can anchor on; run from anywhere else
    // and the anchor would match nothing and pass.
    try { return { text: (await run(tsc, ['-p', join(root, 'tsconfig.strict.json')], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })).stdout }; }
    catch (e) {
      const text = String(e.stdout ?? '');
      // tsc failed but printed no error we can read (a bad config, a crash): fail rather than pass.
      if (!/: error TS\d+:/.test(text)) return { text: `src/core/(tsc)(1,1): error TS0: tsc exited ${e.code ?? '?'} with no readable errors: ${String(e.stderr || text).split('\n')[0]}\n` };
      return { text };
    }
  },
  scan: ({ text, folders = STRICT_FOLDERS }) => [...text.matchAll(/^(src\/([^/\s(]+)\/\S+?)\(\d+,\d+\): error (TS\d+): ([^\n]*)/gm)]
    .filter((m) => folders.includes(m[2]))
    .map((m) => ({ key: `${m[1]} ${m[3]}`, message: `${m[1]}: ${m[3]} ${m[4]} (strict; tsconfig.strict.json)` })),
  bad: { text: "src/core/a.js(1,2): error TS7006: Parameter 'a' implicitly has an 'any' type.\nsrc/ui/b.js(1,2): error TS7006: Parameter 'b' implicitly has an 'any' type.\n", folders: ['core'] },
  expect: ['src/core/a.js TS7006'],
};

const checks = [...CHECKS, types, typesStrict].filter((c) => !only || only.includes(c.name));

function count(violations) {
  const m = {};
  for (const v of violations) m[v.key] = (m[v.key] ?? 0) + 1;
  return m;
}

if (args.includes('--selftest')) {
  let failed = 0;
  for (const c of checks) {
    const found = c.scan(c.bad);
    // A check with several rules lists the key each rule must produce, so every rule is proven, not just one.
    const missed = (c.expect ?? []).filter((k) => !found.some((v) => v.key === k));
    // exact: the fixture's good parts must stay unflagged too, so a check that flags too much fails.
    const extra = c.exact ? [...new Set(found.map((v) => v.key))].filter((k) => !c.expect.includes(k)) : [];
    if (!found.length) { failed++; console.error(`selftest: ${c.name} did not flag its negative control`); }
    else if (missed.length) { failed++; console.error(`selftest: ${c.name} missed ${missed.join(', ')} in its negative control`); }
    else if (extra.length) { failed++; console.error(`selftest: ${c.name} also flagged ${extra.join(', ')}, which its negative control covers`); }
    else console.log(`selftest: ${c.name} flags its negative control (${found.length})`);
  }
  process.exit(failed ? 1 : 0);
}

const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
const found = {};
let failures = 0, fixed = 0;
const started = new Map(checks.filter((c) => c.early).map((c) => [c, c.input(root)]));
for (const c of [...checks.filter((c) => !c.early), ...started.keys()]) {
  const input = await (started.get(c) ?? c.input(root));
  if (input?.missing) { console.error(`lint: ${c.name}: TypeScript is not installed; run npm install`); failures++; continue; }
  const violations = c.scan(input);
  found[c.name] = count(violations);
  const allowed = baseline[c.name] ?? {};
  const over = Object.entries(found[c.name]).filter(([k, n]) => n > (allowed[k] ?? 0));
  for (const [k] of over) {
    failures++;
    for (const v of violations.filter((x) => x.key === k)) console.error(`lint ${c.name} (${c.criteria}): ${v.message}`);
  }
  const gone = Object.entries(allowed).filter(([k, n]) => (found[c.name][k] ?? 0) < n).map(([k]) => k);
  if (gone.length) { fixed += gone.length; console.log(`lint ${c.name}: fixed since the baseline: ${gone.join(', ')}`); }
}

if (args.includes('--update-baseline')) {
  const next = only ? { ...baseline, ...found } : found;
  writeFileSync(baselinePath, JSON.stringify({ ...Object.fromEntries(Object.entries(next).sort()) }, null, 2) + '\n');
  console.log(`lint: baseline written (${Object.values(next).reduce((s, m) => s + Object.values(m).reduce((a, b) => a + b, 0), 0)} known violations)`);
  process.exit(0);
}

const known = Object.values(baseline).reduce((s, m) => s + Object.values(m).reduce((a, b) => a + b, 0), 0);
if (failures) {
  console.error(`lint: ${failures} new violation${failures === 1 ? '' : 's'}. Fix them, or if one is deliberate, say why in the PR.`);
  process.exit(1);
}
console.log(`lint: ${checks.length} checks pass; ${known} known violations in the baseline${fixed ? `, ${fixed} fixed (run --update-baseline to shrink it)` : ''}`);
