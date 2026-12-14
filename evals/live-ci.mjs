// Record the agent runs a change claims, again, live, in CI with the repository's own key (rule X10,
// docs/design/agent-evals.md, decision of 14 December 2026).
//
// grade-runs.mjs replays a recorded run's scripts, so it can show the script passes the base
// branch's cases, but not that a model wrote it. This job closes that gap: when a pull request
// changes what the model sees (evals/modelView.mjs), it sends the cases the change's run records
// claim as passes through the real chat loop and the model, with the key held by GitHub, and scores
// them against the base branch's case definitions (the change's own for cases new in it), at the
// effort the run recorded. A case that fails live is run once more; a case that fails twice fails
// the job. The runner and assertion code are still the change's own, so this shows a model passes
// the cases with this code, not that the code is honest: review the diff before approving the run.
//
//   node evals/live-ci.mjs --base HEAD^1            CI (the Agent live workflow)
//   node evals/live-ci.mjs --base origin/main --dry-run    print the cases it would run, no key needed;
//                                                    in CI it writes needed=true|false to GITHUB_OUTPUT
//
// Flags: --head REF (the workflow passes HEAD^2 on a pull request and HEAD on a dispatch; default
// HEAD^2 on a merge commit, else HEAD), --out DIR (run files, default
// a temporary folder), --max-cases N (default 30), --max-calls N (default 300, across both tries).
// With no key (ANTHROPIC_API_KEY or STEMMA_ANTHROPIC_API_KEY) it says so and exits 0.

import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { viewAt, casesByFile } from './grade-runs.mjs';
import { VIEW_KEYS } from './modelView.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const AGENT_RUN = fileURLToPath(new URL('./agent-run.mjs', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
const gitShow = (ref, path) => { try { return git('show', `${ref}:${path}`); } catch { return null; } };

/** Text from a model or a failure, made safe to print in a workflow log: one line, no workflow commands. */
export const plain = (text) => String(text).replace(/\s+/g, ' ').replace(/::/g, ': :').slice(0, 300);

/**
 * The case ids to run live, by case file, from the run files a change adds or edits: every record
 * that claims a pass in an added file, and in an edited one only such records that differ from the
 * base. A recorded fail or an infrastructure error claims nothing, so it is not run.
 * @param {{ status: string, run: any, before: any }[]} runs
 * @returns {Map<string, string[]>}
 */
export function casesToRun(runs) {
  const out = new Map();
  for (const { run, before } of runs) {
    // The run file is the change's own text, so its case file name is made safe to print.
    const file = plain(run?.casesFile ?? 'evals/agent.json');
    const old = new Set((before?.repeats ?? []).flatMap((rep) => (rep.records ?? []).map((r) => `${rep.repeat ?? 1}|${JSON.stringify(r)}`)));
    const ids = out.get(file) ?? [];
    for (const rep of run?.repeats ?? []) for (const rec of rep.records ?? []) {
      if (rec.infra || !rec.pass || old.has(`${rep.repeat ?? 1}|${JSON.stringify(rec)}`)) continue;
      if (!ids.includes(rec.id)) ids.push(rec.id);
    }
    if (ids.length) out.set(file, ids);
  }
  return out;
}

/**
 * A case file for the live run: each id's definition at the base branch, or the change's own for a
 * case new in it, so the change cannot loosen the bar it is scored on. Ids neither holds are listed
 * in missing.
 * @param {string[]} ids
 * @param {Map<string, any>} base
 * @param {Map<string, any>} head
 */
export function liveCases(ids, base, head) {
  const cases = [], missing = [], fresh = [];
  for (const id of ids) {
    const c = base.get(id) ?? head.get(id);
    if (!c) { missing.push(id); continue; }
    if (!base.has(id)) fresh.push(id);
    cases.push(c);
  }
  return { cases, missing, fresh };
}

/** The effort the change's runs for a case file were recorded at, when they agree; else the config's. */
export function effortOf(runs, file) {
  const efforts = new Set(runs.filter(({ run }) => (run?.casesFile ?? 'evals/agent.json') === file).map(({ run }) => run?.effort).filter(Boolean));
  const effort = efforts.size === 1 ? String([...efforts][0]) : null;
  return effort && /^[a-z]+$/.test(effort) ? effort : null;
}


/** Run agent-run.mjs live on a case file and return its run file, parsed. */
function runLive(casesPath, jsonPath, maxCalls, effort) {
  const args = [AGENT_RUN, '--cases', casesPath, '--json', jsonPath, '--max-calls', String(Math.max(0, maxCalls))];
  if (effort) args.push('--effort', effort);
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  return JSON.parse(readFileSync(jsonPath, 'utf8'));
}

const records = (run) => (run.repeats ?? []).flatMap((rep) => rep.records ?? []);
const calls = (run) => records(run).reduce((k, r) => k + (r.modelCalls ?? 0), 0);
const cost = (run) => (run.repeats ?? []).reduce((k, rep) => k + (rep.summary?.totalCost ?? 0), 0);

async function main() {
  const { values } = parseArgs({ options: { base: { type: 'string' }, head: { type: 'string' }, out: { type: 'string' }, 'max-cases': { type: 'string', default: '30' }, 'max-calls': { type: 'string', default: '300' }, 'dry-run': { type: 'boolean' } } });
  if (!values.base) { console.error('usage: node evals/live-ci.mjs --base REF [--head REF] [--out DIR] [--dry-run]'); process.exitCode = 2; return; }
  const summary = [];
  const say = (line) => { console.log(line); summary.push(line.replace(/^::(error|warning|notice)::/, (_, k) => `**${k}:** `)); };
  let needed = false;
  const finish = (code) => {
    // The workflow's first job runs --dry-run without the key and starts the keyed job only when needed.
    if (values['dry-run'] && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `needed=${needed}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Agent runs, recorded live in CI\n\n${summary.join('\n\n')}\n`);
    process.exitCode = code;
  };
  const base = values.base;
  const head = values.head ?? (gitShow('HEAD^2', 'package.json') !== null ? 'HEAD^2' : 'HEAD');

  // Only a change to what the model sees needs a live run; grade-runs.mjs asks the same question.
  let baseView = null, view;
  try { baseView = viewAt(base); } catch (err) { console.log(`::warning::could not compute what the model sees at ${base}, so this counts as a change to it: ${err.message}`); }
  try { view = viewAt('HEAD'); } catch (err) { say(`::error::could not compute what the model sees in this change: ${err.message}`); finish(1); return; }
  const keys = baseView ? VIEW_KEYS.filter((k) => baseView[k] !== view[k]) : VIEW_KEYS;
  if (!keys.length) { say('What the model sees did not change, so there is nothing to record live.'); finish(0); return; }

  const mergeBase = git('merge-base', base, head).trim();
  const changed = git('diff', '--name-status', '--no-renames', `${base}...${head}`).trim().split('\n').filter(Boolean).map((l) => l.split('\t'));
  const runs = changed.filter(([st, p]) => st !== 'D' && /^evals\/runs\/[^/]+\.json$/.test(p))
    .map(([st, p]) => ({ status: st, run: JSON.parse(gitShow(head, p) ?? '{}'), before: st === 'M' ? JSON.parse(gitShow(mergeBase, p) ?? '{}') : null }));
  const byFile = casesToRun(runs);
  if (!byFile.size) { say(`::error::What the model sees changed (${keys.join(', ')}), but no run record in this change claims a pass, so there is nothing to run again live. Record a clean run with at least one passing case.`); finish(1); return; }

  const baseCases = casesByFile((f) => gitShow(base, f));
  const headCases = casesByFile((f) => gitShow(head, f));
  const maxCases = Number(values['max-cases']);
  let budget = Number(values['max-calls']);
  const plan = [];
  let total = 0;
  for (const [file, ids] of byFile) {
    const { cases, missing, fresh } = liveCases(ids, baseCases.get(file) ?? new Map(), headCases.get(file) ?? new Map());
    if (missing.length) say(`::warning::${file}: no case for ${missing.map(plain).join(', ')}; grade-runs.mjs reports these.`);
    const take = cases.slice(0, Math.max(0, maxCases - total));
    if (take.length < cases.length) say(`::warning::${file}: ${cases.length - take.length} claimed cases NOT run live, to stay within --max-cases ${maxCases}: ${cases.slice(take.length).map((c) => plain(c.id)).join(', ')}.`);
    total += take.length;
    if (take.length) plan.push({ file, cases: take, fresh, effort: effortOf(runs, file) });
  }
  if (!plan.length) { say('::error::What the model sees changed, but none of the claimed cases exists in a case file, so nothing can run live.'); finish(1); return; }
  say(`What the model sees changed (${keys.join(', ')}). Running ${total} case${total === 1 ? '' : 's'} the change's runs cover, live, against the base branch's definitions: ${plan.map((p) => `${p.file}${p.effort ? ` at effort ${p.effort}` : ''} (${p.cases.map((c) => plain(c.id)).join(', ')})`).join('; ')}.`);
  for (const p of plan) if (p.fresh.length) say(`New in this change, scored against its own definition: ${p.fresh.map(plain).join(', ')}.`);
  if (values['dry-run']) { needed = true; finish(0); return; }
  if (!process.env.ANTHROPIC_API_KEY && !process.env.STEMMA_ANTHROPIC_API_KEY) {
    say('::notice::No ANTHROPIC_API_KEY secret reached this job, so nothing ran. Add it as a secret of the agent-live environment (Settings > Environments > agent-live), not as a repository secret, which any workflow can read.');
    finish(0); return;
  }

  const out = values.out ?? mkdtempSync(join(tmpdir(), 'stemma-live-'));
  mkdirSync(out, { recursive: true });
  let failed = false, spent = 0;
  for (const p of plan) {
    const name = p.file.replace(/^evals\//, '').replace(/\.json$/, '');
    const write = (cases, tag) => { const path = join(out, `${name}-${tag}.cases.json`); writeFileSync(path, JSON.stringify({ cases }, null, 1)); return path; };
    let first, second = null;
    try {
      first = runLive(write(p.cases, 'try1'), join(out, `${name}-try1.json`), budget, p.effort);
    } catch (err) { say(`::error::${p.file}: the live run stopped: ${plain(err.message)}`); failed = true; continue; }
    budget -= calls(first); spent += cost(first);
    const again = records(first).filter((r) => !r.pass).map((r) => r.id);
    if (again.length && budget > 0) {
      try {
        second = runLive(write(p.cases.filter((c) => again.includes(c.id)), 'try2'), join(out, `${name}-try2.json`), budget, p.effort);
        budget -= calls(second); spent += cost(second);
      } catch (err) { say(`::warning::${p.file}: the second try stopped: ${plain(err.message)}`); }
    }
    const passedLater = new Set(second ? records(second).filter((r) => r.pass).map((r) => r.id) : []);
    const failing = records(first).filter((r) => !r.pass && !passedLater.has(r.id));
    const passed = records(first).length - failing.length;
    say(`${p.file}: ${passed}/${records(first).length} pass live${again.length ? ` (${again.length} run twice)` : ''}.`);
    for (const r of failing) {
      const why = (second ? records(second).find((x) => x.id === r.id) : r) ?? r;
      say(`::error::${p.file}: ${plain(r.id)} fails live${second ? ' twice' : ''}: ${plain((why.failures ?? why.errors ?? ['no reason recorded'])[0])}${why.skipped ? ' (skipped: the call budget ran out)' : ''}`);
    }
    if (failing.length) failed = true;
  }
  say(`Model cost about $${spent.toFixed(2)}. The run files are kept as this job's artifact.`);
  finish(failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
