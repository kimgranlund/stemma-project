// Grade recorded live agent runs (evals/runs/*.json) independently of the session that
// recorded them (rule X10, docs/design/agent-evals.md, decision of 13 December 2026).
//
// A run file says which cases passed. That verdict came from the session that built the
// change, so CI does not trust it: it replays each record's script (the CLI lines of the
// agent's tool calls, failed ones included, with the same replay as --replay-runs) on a fresh case and scores the result itself,
// against the case as the base branch defines it, so a pull request cannot loosen the bar
// it is graded on. A record whose recorded pass differs from the replayed one fails.
//
//   node evals/grade-runs.mjs --base HEAD^1          CI: grade the runs this change adds or edits
//   node evals/grade-runs.mjs evals/runs/x.json      grade one file against the cases in the tree
//
// With --base it also warns (exit code 0) when the change edits or deletes an existing case,
// and when it changes what the model sees (system prompt, gateway config, tools, skills,
// cases) without adding a clean run recorded with today's prompt and config.
//
// What it cannot show: that a model wrote the script. A session can hand-write one; only a
// run recorded by a keyed job outside the session closes that.

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { replayRecord, scoreCase } from './agent-run.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const CASE_FILES = ['evals/agent.json', 'evals/agent-hard.json'];
// What the model sees: a change here needs a fresh recorded run.
const PROMPT_PATHS = [/^gateway\/system\.md$/, /^gateway\/config\.json$/, /^src\/tools\/modelTools\.js$/, /^src\/agent\/[A-Za-z]+Tools\.js$/, /^src\/skills\/builtin\//, /^evals\/agent(-hard)?\.json$/];

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
const gitShow = (ref, path) => { try { return git('show', `${ref}:${path}`); } catch { return null; } };
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

/** { id: case } from case files given as text (null for a file that does not exist there). */
export function casesById(texts) {
  const out = new Map();
  for (const t of texts) if (t) for (const c of JSON.parse(t).cases ?? []) out.set(c.id, c);
  return out;
}

/**
 * Replay one record on a fresh case and score it. Returns { pass, failures } or null when the
 * record cannot be graded (an infrastructure error, or no script).
 * @param {any} c the case
 * @param {any} rec the recorded result
 */
export async function regrade(c, rec) {
  if (rec.infra || !Array.isArray(rec.script)) return null;
  // The same replay as npm run check's --replay-runs (evals/agent-run.mjs), then the case's score.
  const { session, startFont, failures: replay } = await replayRecord(c, rec);
  const failures = [...replay, ...scoreCase(c, { session, startFont, reply: rec.replies?.at(-1) ?? '' })];
  return { pass: failures.length === 0, failures };
}

/**
 * Grade a run file against cases. Mismatches are records whose recorded pass differs from the
 * replayed one; newCases are ids the cases do not hold (graded against fallback, the change's own).
 * @param {any} run
 * @param {Map<string, any>} cases
 * @param {Map<string, any>} [fallback]
 */
export async function gradeRun(run, cases, fallback = new Map()) {
  const out = { graded: 0, passed: 0, skipped: 0, mismatches: /** @type {string[]} */ ([]), newCases: new Set() };
  for (const rep of run.repeats ?? []) for (const rec of rep.records ?? []) {
    let c = cases.get(rec.id);
    if (!c && fallback.has(rec.id)) { c = fallback.get(rec.id); out.newCases.add(rec.id); }
    const r = c ? await regrade(c, rec) : null;
    if (!r) { out.skipped++; continue; }
    out.graded++;
    if (r.pass) out.passed++;
    if (r.pass !== !!rec.pass) out.mismatches.push(`${rec.id} (repeat ${rep.repeat ?? 1}): recorded ${rec.pass ? 'pass' : 'fail'}, replayed ${r.pass ? 'pass' : `fail: ${r.failures[0]}`}`);
  }
  return out;
}

/** Cases the change edits or deletes: ids whose definition differs between base and head. */
export function changedCases(base, head) {
  const out = [];
  for (const [id, c] of base) {
    if (!head.has(id)) out.push(`${id}: deleted`);
    else if (JSON.stringify(c) !== JSON.stringify(head.get(id))) out.push(`${id}: changed`);
  }
  return out;
}

async function main() {
  const { values, positionals } = parseArgs({ options: { base: { type: 'string' } }, allowPositionals: true });
  let failed = false;
  const warn = (m) => console.log(`::warning::${m}`);
  if (!values.base) {
    const cases = casesById(CASE_FILES.map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')));
    for (const file of positionals) {
      const g = await gradeRun(JSON.parse(readFileSync(file, 'utf8')), cases);
      console.log(`${file}: ${g.passed}/${g.graded} pass when replayed, ${g.skipped} not gradable, ${g.mismatches.length} differ from the record`);
      for (const m of g.mismatches) console.log(`  ${m}`);
      if (g.mismatches.length) failed = true;
    }
    process.exitCode = failed ? 1 : 0;
    return;
  }
  const base = values.base;
  const baseCases = casesById(CASE_FILES.map((f) => gitShow(base, f)));
  const headCases = casesById(CASE_FILES.map((f) => gitShow('HEAD', f)));
  const changed = git('diff', '--name-status', '--no-renames', base, 'HEAD').trim().split('\n').filter(Boolean).map((l) => l.split('\t'));
  const runs = changed.filter(([st, p]) => st !== 'D' && /^evals\/runs\/[^/]+\.json$/.test(p)).map(([, p]) => p);
  for (const p of runs) {
    const run = JSON.parse(gitShow('HEAD', p) ?? '{}');
    const g = await gradeRun(run, baseCases, headCases);
    console.log(`${p}: ${g.passed}/${g.graded} pass when replayed against the base branch's cases, ${g.skipped} not gradable`);
    if (g.newCases.size) console.log(`  new in this change, graded against its own definition: ${[...g.newCases].join(', ')}`);
    for (const m of g.mismatches) console.log(`::error::${p}: ${m}`);
    if (g.mismatches.length) failed = true;
  }
  const edits = changedCases(baseCases, headCases);
  if (edits.length) warn(`this change edits or deletes existing agent cases, the bar its runs are graded on: ${edits.join('; ')}. Say why in the pull request.`);
  const promptChanged = changed.some(([, p]) => PROMPT_PATHS.some((r) => r.test(p)));
  if (promptChanged) {
    const sys = hash(gitShow('HEAD', 'gateway/system.md') ?? ''), cfg = hash(gitShow('HEAD', 'gateway/config.json') ?? '');
    const fresh = runs.some((p) => { const r = JSON.parse(gitShow('HEAD', p) ?? '{}'); return r.system === sys && r.config === cfg && r.dirty === false; });
    if (!fresh) warn('this change alters what the model sees (system prompt, gateway config, tools, skills or cases) and adds no clean run recorded with this prompt and config. Record one: node evals/agent-run.mjs --json evals/runs/<date>-<topic>-<effort>.json');
  }
  if (!runs.length) console.log('No recorded runs added or changed.');
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
