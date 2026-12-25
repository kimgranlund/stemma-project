// Grade recorded live agent runs (evals/runs/*.json) independently of the session that
// recorded them (rule X10, docs/design/agent-evals.md, decision of 13 December 2026).
//
// A run file says which cases passed. That verdict came from the session that built the
// change, so CI does not trust it: it replays each record's script (the CLI lines of the
// agent's tool calls, failed ones included, with the same replay as --replay-runs) on a fresh case and scores the result itself,
// against the case as the base branch defines it, so a pull request cannot loosen the bar
// it is graded on. A record whose recorded pass differs from the replayed one fails.
//
//   node evals/grade-runs.mjs --base HEAD^1          CI: grade the run records this change adds or edits
//                                                    (--head defaults to HEAD^2 on a merge commit, else HEAD)
//   node evals/grade-runs.mjs evals/runs/x.json      grade one file against the cases in the tree
//
// With --base it also warns (exit code 0) when the change edits or deletes an existing case, and
// fails when it changes what the model sees (system prompt, gateway config but for the other models
// the page may pick, tool list or built-in skills, hashed by evals/modelView.mjs) without adding a clean run recorded with the new ones
// (Kim, 13 December 2026).
//
// What it cannot show: that a model wrote the script. A session can hand-write one;
// evals/live-ci.mjs, run by hand with a key, runs the same cases again with the model to close that.

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { replayRecord, scoreCase } from './agent-run.mjs';
import { needsFreshRun } from './modelView.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const CASE_FILES = ['evals/agent.json', 'evals/agent-hard.json'];
// Used only when the base branch's view cannot be computed: then any change to the app or the
// gateway counts as a change to what the model sees.
const PROMPT_PATHS = [/^src\//, /^gateway\//];
const VIEW_SCRIPT = fileURLToPath(new URL('./modelView.mjs', import.meta.url));

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
const gitShow = (ref, path) => { try { return git('show', `${ref}:${path}`); } catch { return null; } };

/** The model view of the tree at ref (HEAD: the working tree), from a temporary worktree; throws with the reason. */
export function viewAt(ref) {
  const view = (dir) => {
    try { return JSON.parse(execFileSync(process.execPath, [VIEW_SCRIPT, dir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); } catch (err) { const lines = String(err.stderr || err.message).split('\n').map((l) => l.trim()).filter(Boolean); throw new Error(lines.find((l) => /\b\w*Error\b/.test(l)) ?? lines[0] ?? 'no output'); }
  };
  if (ref === 'HEAD') return view(root);
  const dir = mkdtempSync(join(tmpdir(), 'stemma-view-'));
  try {
    git('worktree', 'add', '--detach', '--quiet', dir, ref);
    return view(dir);
  } finally {
    try { git('worktree', 'remove', '--force', dir); } catch { rmSync(dir, { recursive: true, force: true }); try { git('worktree', 'prune'); } catch { /* nothing to prune */ } }
  }
}

/** { id: case } from one case file given as text (an empty map for a file that does not exist there). */
export function casesById(text) {
  const out = new Map();
  if (text) for (const c of JSON.parse(text).cases ?? []) out.set(c.id, c);
  return out;
}

/** { casesFile: { id: case } } for the case files at a ref, read with read(path). */
export function casesByFile(read) {
  return new Map(CASE_FILES.map((f) => [f, casesById(read(f))]));
}

/** The case file a run was recorded against; older runs that name none used evals/agent.json. */
const caseFileOf = (run) => run.casesFile ?? 'evals/agent.json';

/** { "run|id": reason } from evals/replay-drift.json given as text: records that stopped replaying on purpose. */
export function driftOf(text) {
  return new Map((text ? JSON.parse(text).drift ?? [] : []).map((d) => [`${d.run}|${d.id}`, d.reason]));
}

/**
 * Replay one record on a fresh case and score it. Returns { pass, failures } or null when the
 * record cannot be graded (an infrastructure error, or no script).
 * @param {any} c the case
 * @param {any} rec the recorded result
 */
export async function regrade(c, rec) {
  if (rec.infra || !Array.isArray(rec.script)) return null;
  // The same replay as npm run check's --replay-runs (evals/agent-run.mjs), then the case's score,
  // on every reply joined, as the live run scored it.
  const { session, startFont, interpretation, failures: replay } = await replayRecord(c, rec);
  const failures = [...replay, ...scoreCase(c, { session, startFont, interpretation, reply: (rec.replies ?? []).join('\n'), tools: rec.tools ?? [] })];
  // A chat that stopped fails live whatever the font shows, so it fails here too. The record can
  // only lower its own grade this way, never raise it.
  const stopped = (rec.failures ?? []).find((f) => typeof f === 'string' && f.startsWith('the chat stopped'));
  if (stopped) failures.unshift(stopped);
  return { pass: failures.length === 0, failures };
}

/**
 * Grade a run file against cases. Mismatches are records whose recorded pass differs from the
 * replayed one, or that claim a pass nothing can grade (no script, an infrastructure error, or a
 * case id neither the base nor the change holds); newCases are ids the cases do not hold (graded
 * against fallback, the change's own); unknown are failed records whose case no one holds.
 * opts.only grades just the records it accepts; opts.drift skips records listed as drift.
 * @param {any} run
 * @param {Map<string, any>} cases
 * @param {Map<string, any>} [fallback]
 * @param {{ only?: (rec: any, repeat: number) => boolean, drift?: Map<string, string>, file?: string }} [opts]
 */
export async function gradeRun(run, cases, fallback = new Map(), opts = {}) {
  const out = { graded: 0, passed: 0, skipped: 0, drift: 0, mismatches: /** @type {string[]} */ ([]), newCases: new Set(), unknown: /** @type {string[]} */ ([]) };
  for (const rep of run.repeats ?? []) for (const rec of rep.records ?? []) {
    const repeat = rep.repeat ?? 1;
    if (opts.only && !opts.only(rec, repeat)) continue;
    if (opts.drift?.has(`${opts.file}|${rec.id}`)) { out.drift++; continue; }
    let c = cases.get(rec.id);
    if (!c && fallback.has(rec.id)) { c = fallback.get(rec.id); out.newCases.add(rec.id); }
    const r = c ? await regrade(c, rec) : null;
    if (!r) {
      out.skipped++;
      const why = !c ? 'its case id is in no case file' : rec.infra ? 'it records an infrastructure error' : 'it has no script';
      if (rec.pass) out.mismatches.push(`${rec.id} (repeat ${repeat}): recorded pass, but it cannot be graded: ${why}`);
      else if (!c) out.unknown.push(rec.id);
      continue;
    }
    out.graded++;
    if (r.pass) out.passed++;
    if (r.pass !== !!rec.pass) out.mismatches.push(`${rec.id} (repeat ${repeat}): recorded ${rec.pass ? 'pass' : 'fail'}, replayed ${r.pass ? 'pass' : `fail: ${r.failures[0]}`}`);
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
  const { values, positionals } = parseArgs({ options: { base: { type: 'string' }, head: { type: 'string' } }, allowPositionals: true });
  let failed = false;
  const warn = (m) => console.log(`::warning::${m}`);
  if (!values.base) {
    const byFile = casesByFile((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
    for (const file of positionals) {
      const run = JSON.parse(readFileSync(file, 'utf8'));
      const g = await gradeRun(run, byFile.get(caseFileOf(run)) ?? new Map());
      console.log(`${file}: ${g.passed}/${g.graded} pass when replayed, ${g.skipped} not gradable, ${g.mismatches.length} differ from the record`);
      for (const m of g.mismatches) console.log(`  ${m}`);
      if (g.mismatches.length) failed = true;
    }
    process.exitCode = failed ? 1 : 0;
    return;
  }
  const base = values.base;
  // On a pull request CI checks out a merge commit: its second parent is the branch as recorded.
  const head = values.head ?? (gitShow('HEAD^2', 'package.json') !== null ? 'HEAD^2' : 'HEAD');
  const baseByFile = casesByFile((f) => gitShow(base, f));
  const headByFile = casesByFile((f) => gitShow(head, f));
  const drift = driftOf(gitShow(head, 'evals/replay-drift.json'));
  const changed = git('diff', '--name-status', '--no-renames', base, head).trim().split('\n').filter(Boolean).map((l) => l.split('\t'));
  const runs = changed.filter(([st, p]) => st !== 'D' && /^evals\/runs\/[^/]+\.json$/.test(p));
  for (const [st, p] of runs) {
    const run = JSON.parse(gitShow(head, p) ?? '{}');
    const file = caseFileOf(run);
    // In a run file the change edits, only the records it adds or alters are graded: the rest
    // were graded when they landed, and some no longer replay on purpose (replay-drift.json).
    const before = st === 'M' ? JSON.parse(gitShow(base, p) ?? '{}') : null;
    const old = new Map((before?.repeats ?? []).flatMap((rep) => (rep.records ?? []).map((r) => [`${rep.repeat ?? 1}|${r.id}`, JSON.stringify(r)])));
    const only = before ? (rec, repeat) => old.get(`${repeat}|${rec.id}`) !== JSON.stringify(rec) : undefined;
    const g = await gradeRun(run, baseByFile.get(file) ?? new Map(), headByFile.get(file) ?? new Map(), { only, drift, file: p.slice('evals/runs/'.length) });
    console.log(`${p}: ${g.passed}/${g.graded} pass when replayed against the base branch's cases, ${g.skipped} not gradable${g.drift ? `, ${g.drift} listed as drift` : ''}${before ? ' (records this change adds or edits)' : ''}`);
    if (g.newCases.size) console.log(`  new in this change, graded against its own definition: ${[...g.newCases].join(', ')}`);
    if (g.unknown.length) warn(`${p}: records for cases in no case file (${file}): ${g.unknown.join(', ')}`);
    for (const m of g.mismatches) console.log(`::error::${p}: ${m}`);
    if (g.mismatches.length) failed = true;
  }
  const baseCases = new Map([...baseByFile.values()].flatMap((m) => [...m]));
  const headCases = new Map([...headByFile.values()].flatMap((m) => [...m]));
  const edits = changedCases(baseCases, headCases);
  if (edits.length) warn(`this change edits or deletes existing agent cases, the bar its runs are graded on: ${edits.join('; ')}. Say why in the pull request.`);
  // What the model sees, before and after. CI's checkout is the merge commit, so the change is
  // base to HEAD; a run recorded on the branch matches the branch head (HEAD^2) instead.
  let baseView = null, mergedView = null, branchView = null;
  try { baseView = viewAt(base); } catch (err) { warn(`could not compute what the model sees at ${base}, so any change under src/ or gateway/ counts as a change to it: ${err.message}`); }
  try { mergedView = viewAt('HEAD'); } catch (err) { console.log(`::error::could not compute what the model sees in this change: ${err.message}`); failed = true; }
  try { branchView = head === 'HEAD' ? mergedView : viewAt(head); } catch (err) { warn(`could not compute what the model sees at ${head}: ${err.message}`); }
  const added = runs.map(([, p]) => JSON.parse(gitShow(head, p) ?? '{}'));
  const pathChanged = changed.some(([, p]) => PROMPT_PATHS.some((r) => r.test(p)));
  const fresh = [mergedView, branchView].filter(Boolean).map((v) => needsFreshRun(baseView ?? (pathChanged ? null : v), v, added));
  const view = fresh[0];
  if (view?.changed && fresh.every((f) => f.missing)) {
    const what = baseView ? view.keys.join(', ') : 'files the model reads (the base view could not be computed)';
    console.log(`::error::this change alters what the model sees (${what}) and adds no clean run recorded with it. Commit the change, then record one on a clean tree: node evals/agent-run.mjs --json evals/runs/<date>-<topic>-<effort>.json`);
    failed = true;
  } else if (view?.changed) console.log(`What the model sees changed (${view.keys.join(', ')}); a fresh clean run is recorded.`);
  if (!runs.length) console.log('No recorded runs added or changed.');
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
