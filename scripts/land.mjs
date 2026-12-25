#!/usr/bin/env node
// From a finished branch to a merged pull request, one push each (docs/design/delivery.md).
//
//   node scripts/land.mjs check [WORKTREE]   `npm run check` on a clean head, its independent parts side by side, and a record of what passed
//   node scripts/land.mjs open --title TITLE --body FILE [--by fable|opus|sonnet --verdict FILE] [WORKTREE]
//                                            push that head, open its pull request, switch auto-merge on and note the reviewer's approval
//   node scripts/land.mjs watch NUMBER       wait until it is merged, closed, failing or in conflict
//
// open refuses a head that is not clean, was not checked, does not merge with main or was not approved: --verdict is the
// reviewer's own answer, whose last block says "Verdict: approve" and the full head. Run again, it goes on where it stopped, or
// gives the open pull request the new title and body. A line `- CHECKS` in the body becomes
// what the check found. The guard (scripts/pr-guard.mjs) still decides on GitHub; this only stops a push that would be wasted.
// The records are in the repository's .git folder (stemma-checks/), shared by its worktrees and never committed.
//
// Exports: PARTS, plan, passed, EXPECTED, checksLine, verdictOf, changedFiles and refusals, which decide and run nothing.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { JUDGES, loosened } from './loosened.mjs';
import { REVIEWERS, SETTLED_PATH, VERSIONED, WAITING_LABEL, decide, reviewLines, settledUnchanged, versionOnly } from './pr-guard.mjs';

/** The statuses main asks for. */
export const REQUIRED = ['check', 'pr-guard', 'timing'];
/** Test files that time something, so nothing may run beside them. */
const ALONE = ['test/budget.test.js', 'test/fontImport.test.js'];
/** The parts of `npm run check`: say reads how many passed from what a part printed. @type {{ name: string, node?: string[], npm?: string, say: RegExp }[]} */
export const PARTS = [
  { name: 'validate', npm: 'validate', say: /()/ },
  { name: 'geometric evals', node: ['evals/run.mjs'], say: /Evals: (\d+)\/\1 pass/ },
  { name: 'reference cases', node: ['evals/agent-run.mjs', '--reference'], say: /: (\d+)\/\1 cases/ },
  { name: 'hard reference cases', node: ['evals/agent-run.mjs', '--reference', '--cases', 'evals/agent-hard.json'], say: /: (\d+)\/\1 cases/ },
  { name: 'recorded runs replayed', node: ['evals/agent-run.mjs', '--replay-runs', 'evals/runs'], say: /: (\d+)\/\1 recorded/ },
];

/** The runs of the test files, in place of `npm test`: the first beside PARTS, each other by itself after them. @param {string[]} files @returns {{ name: string, files: string[] }[]} */
export const plan = (files) => [{ name: 'unit tests', files: files.filter((f) => !ALONE.includes(f)) }, ...ALONE.map((f) => ({ name: `${/(\w+)\.test/.exec(f)?.[1]} tests alone`, files: [f] }))];
/** Every part a record must have. */
export const EXPECTED = [...PARTS, ...plan([])].map((p) => p.name);
/** Whether a part passed: it ended well and said so. @param {number | null} code @param {string} text @param {RegExp} say */
export function passed(code, text, say) {
  const n = say.exec(text);
  return { ok: code === 0 && !!n, passed: n?.[1] ? Number(n[1]) : null };
}

/** @typedef {{ head: string, node: string, parts: Record<string, { ok: boolean, passed: number | null }> }} Record_ what a check found on one head */
/** @typedef {{ by: string | null, approve: boolean, head: string | null }} ReviewVerdict */

/** What a record says, as the line of a pull request's body. @param {Record_} record */
export function checksLine({ head, node, parts }) {
  const said = Object.entries(parts).map(([name, { passed }]) => (passed == null ? name : `${passed.toLocaleString('en-US')} ${name}`));
  return `- The parts of \`npm run check\` pass on the head \`${head.slice(0, 8)}\` with Node ${node}: ${said.join(', ')}.`;
}

/**
 * What a reviewer's answer decides. Its last line that holds the word "verdict" or asks for changes, in any case and wherever in the line, is the one
 * that counts, with the first "Head" line after it. Only the exact form the reviewers' instructions ask for approves, so a slip never does.
 * @param {string} text @param {string | null} by @returns {ReviewVerdict}
 */
export function verdictOf(text, by) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()), at = lines.findLastIndex((l) => /(?<![a-z])verdict(?![a-z])|changes[-\s]+requested|request(?:s|ed|ing)?\s+changes/i.test(l));
  const head = at < 0 ? undefined : lines.slice(at + 1).find((l) => /^[\W_]*head\b/i.test(l));
  return { by, approve: lines[at] === 'Verdict: approve', head: /^Head: `?([0-9a-f]{40})`?$/.exec(head ?? '')?.[1] ?? null };
}

/** The review lines that speak of a head, or of every one. @param {import('./pr-guard.mjs').Comment[]} comments @param {string} head */
const onHead = (comments, head) => reviewLines(comments).filter((r) => head.startsWith(r.sha));

/**
 * Why a head may not be opened as a pull request; none when it may. The guard's own function says who has to review it.
 * @param {{ branch: string, head: string, clean: boolean, conflicts: string[], body: string, files: import('./pr-guard.mjs').ChangedFile[], record: Record_ | null, verdict: ReviewVerdict | null, comments?: import('./pr-guard.mjs').Comment[] }} at comments: what the open pull request says already
 * @returns {string[]}
 */
export function refusals({ branch, head, clean, conflicts, body, files, record, verdict, comments = [] }) {
  const no = [];
  if (!/^claude\/[\w.-]+$/.test(branch)) no.push(`the branch is ${branch || 'none'}: only a claude/ branch is pushed`);
  if (!clean) no.push('the worktree has changes that are not committed');
  if (conflicts.length) no.push(`it does not merge with main: ${conflicts.join(', ')}`);
  const failed = EXPECTED.filter((name) => !record?.parts?.[name]?.ok);
  if (record?.head !== head) no.push('this head was not checked: run `node scripts/land.mjs check`');
  else if (failed.length) no.push(`the check failed or left out: ${failed.join(', ')}`);
  if (!/^Lane: *(quick|standard|deep)\b/im.test(body)) no.push('the body declares no lane');
  const known = verdict && REVIEWERS.some((r) => r === verdict.by);
  if (verdict && !known) no.push(`--by is one of ${REVIEWERS.join(', ')}`);
  if (verdict && !verdict.approve) no.push('the reviewer did not approve: the last line of the answer that holds the word "verdict" or asks for changes is not exactly "Verdict: approve"');
  if (verdict && verdict.head !== head) no.push(`the reviewer read ${verdict.head ?? 'no commit named by its full id'}, and the head is ${head}`);
  const { reviewer, reviewed } = decide({ body, files, labels: [], headSha: head, comments: [...comments, ...(known ? [{ association: 'OWNER', body: `${verdict.by} review: approve ${head}` }] : [])] });
  // As the guard holds it. This answer may be older than a no on the pull request, so it takes none back.
  const said = onHead(comments, head);
  if (said.some((r, i) => r.verdict === 'changes-requested' && !said.slice(i + 1).some((s) => s.verdict === 'approve' && REVIEWERS.indexOf(s.by) >= REVIEWERS.indexOf(r.by)))) no.push('a review on the pull request asks for changes. Where the approval came after it, comment it by hand');
  else if (reviewer && !reviewed && (!verdict || known)) no.push(verdict ? `${verdict.by} reviewed it, and it needs ${reviewer}` : `no review: it needs ${reviewer}'s, given with --by and --verdict`);
  return no;
}

/**
 * The files between main and the head as the guard gets them from GitHub.
 * @param {string} status `git diff --name-status -z` @param {string} counts `git diff --numstat -z` @returns {import('./pr-guard.mjs').ChangedFile[]}
 */
export function changedFiles(status, counts) {
  const s = status.split('\0'), n = counts.split('\0'), files = [], lines = new Map();
  for (let i = 0; i < n.length && n[i]; i++) { const [added, deleted, path] = n[i].split('\t'); lines.set(path || n[i += 2], added === '-' ? null : Number(added) + Number(deleted)); }
  for (let i = 0; i < s.length && s[i]; i += 2) {
    const kind = s[i][0], previous = kind === 'R' || kind === 'C' ? s[++i] : undefined, path = s[i + 1], changes = lines.get(path);
    files.push({ path, ...(kind === 'R' ? { previous } : {}), status: { A: 'added', C: 'added', D: 'removed', R: 'renamed' }[kind] ?? 'modified', changes: changes ?? 0, binary: changes == null && kind !== 'D' && kind !== 'R' }); // as the guard has it
  }
  return files;
}

/** @param {string} cwd @param {string} cmd @param {string[]} args @param {{ ok?: number[], raw?: boolean }} [opts] ok: the exit codes that are no failure; raw: with the space at its ends */
function out(cwd, cmd, args, { ok = [0], raw = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 28 });
  if (r.error || !ok.includes(r.status ?? -1)) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')}: ${r.error?.message ?? r.stderr.trim()}`);
  return raw ? r.stdout : r.stdout.trim();
}
/** @param {string} cwd @param {...string} args */
const git = (cwd, ...args) => out(cwd, 'git', args);
/** @param {string} cwd @param {string} head */
const recordAt = (cwd, head) => join(resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir')), 'stemma-checks', `${head}.json`);

/** Run one part, its output kept in a file. @param {string} cwd @param {string} log @param {string} cmd @param {string[]} args @returns {Promise<{ code: number | null, text: string }>} */
function part(cwd, log, cmd, args) {
  return new Promise((done) => {
    let text = '';
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (d) => { text += d; });
    p.on('error', (err) => { text += err.message; });
    p.on('close', (code) => { writeFileSync(log, text); done({ code, text }); });
  });
}

/** @param {string} cwd */
async function check(cwd) {
  const head = git(cwd, 'rev-parse', 'HEAD'), dirty = () => git(cwd, 'status', '--porcelain') !== '';
  if (dirty()) throw new Error('check: commit the changes first, since what is checked is the head');
  const logs = mkdtempSync(join(tmpdir(), 'stemma-check-'));
  console.log(`checking ${head}; the output is kept in ${logs}`);
  /** @type {Record_['parts']} */
  const parts = {};
  const run = async (/** @type {string} */ name, /** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {RegExp} */ say) => {
    const { code, text } = await part(cwd, join(logs, `${name.replace(/\W+/g, '-')}.log`), cmd, args), found = parts[name] = passed(code, text, say);
    console.log(`${found.ok ? 'passed' : 'FAILED'}  ${name}${found.passed == null ? '' : ` ${found.passed}`}`);
  };
  const tests = (/** @type {string} */ name, /** @type {string[]} */ files) => run(name, process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=2', ...files], /^# pass (\d+)$/m);
  const [unit, ...alone] = plan(/** @type {string[]} */ (readdirSync(join(cwd, 'test'), { recursive: true })).map((f) => `test/${f}`).filter((f) => f.endsWith('.test.js')));
  await Promise.all([tests(unit.name, unit.files), (async () => { for (const p of PARTS) await run(p.name, p.npm ? 'npm' : process.execPath, p.npm ? ['run', p.npm] : p.node ?? [], p.say); })()]);
  for (const run of alone) await tests(run.name, run.files);
  if (dirty() || git(cwd, 'rev-parse', 'HEAD') !== head) throw new Error('check: the worktree changed meanwhile, so nothing is recorded');
  const at = recordAt(cwd, head);
  mkdirSync(join(at, '..'), { recursive: true });
  writeFileSync(at, `${JSON.stringify({ head, node: process.versions.node, parts }, null, 1)}\n`);
  return EXPECTED.every((name) => parts[name]?.ok) ? 0 : 1;
}

/** @param {string} cwd @param {{ title?: string, body?: string, by?: string, verdict?: string }} opts */
function open(cwd, { title, body: bodyFile, by, verdict: verdictFile }) {
  if (!title || !bodyFile) throw new Error('open: give --title and --body');
  git(cwd, 'fetch', '-q', 'origin', 'main');
  const head = git(cwd, 'rev-parse', 'HEAD'), branch = git(cwd, 'branch', '--show-current'), at = recordAt(cwd, head);
  let body = readFileSync(bodyFile, 'utf8');
  /** @type {Record_ | null} */
  const record = existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) : null;
  const [, ...merged] = out(cwd, 'git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', head, 'origin/main'], { ok: [0, 1] }).split('\n');
  const diff = (/** @type {string} */ how) => git(cwd, 'diff', '-M', how, '-z', `origin/main...${head}`), files = changedFiles(diff('--name-status'), diff('--numstat'));
  const index = files.find((f) => f.path === SETTLED_PATH && f.status === 'modified');
  const base = git(cwd, 'merge-base', head, 'origin/main'), text = (/** @type {string} */ ref, /** @type {string} */ path) => { try { return out(cwd, 'git', ['show', `${ref}:${path}`], { raw: true }); } catch { return null; } };
  if (index) index.settledUnchanged = settledUnchanged(text(base, SETTLED_PATH), text(head, SETTLED_PATH));
  for (const f of files.filter((f) => VERSIONED.includes(f.path) && f.status === 'modified')) f.versionOnly = versionOnly(text(base, f.path), text(head, f.path));
  for (const f of files) {
    const path = f.previous ?? f.path;
    if (f.status !== 'added' && Object.hasOwn(JUDGES, path)) f.loosened = loosened(path, text(base, path), f.status === 'removed' || f.previous ? null : text(head, path));
  }
  // A fork may have a branch of the same name: its pull request is never touched.
  const there = JSON.parse(out(cwd, 'gh', ['pr', 'list', '--head', branch, '--base', 'main', '--state', 'open', '--limit', '100', '--json', 'url,isCrossRepository'])).find((/** @type {any} */ p) => p.isCrossRepository === false)?.url;
  /** @type {import('./pr-guard.mjs').Comment[]} */
  const comments = there ? JSON.parse(out(cwd, 'gh', ['pr', 'view', there, '--json', 'comments'])).comments.map((/** @type {any} */ c) => ({ body: c.body, association: c.authorAssociation })) : [];
  const no = refusals({ branch, head, comments, clean: git(cwd, 'status', '--porcelain') === '', conflicts: merged.filter(Boolean), body, files, record, verdict: verdictFile ? verdictOf(readFileSync(verdictFile, 'utf8'), by?.toLowerCase() ?? null) : null });
  if (no.length) { console.error(`not opened:\n${no.map((l) => `- ${l}`).join('\n')}`); return 1; }
  const behind = Number(git(cwd, 'rev-list', '--count', `${head}..origin/main`));
  if (behind) console.log(`main has ${behind} commit${behind === 1 ? '' : 's'} this head was not checked with`);
  body = body.replace(/^- CHECKS$/m, () => checksLine(/** @type {Record_} */ (record)));
  const { kim } = decide({ body, files, labels: [], headSha: head, comments: [] });
  if (kim.length) console.log(`it needs Kim's label: ${kim.join(', ')}`);
  const authors = git(cwd, 'log', '-1', '--format=%(trailers:key=Co-Authored-By)', head), dir = mkdtempSync(join(tmpdir(), 'stemma-open-'));
  try {
    const bodyText = join(dir, 'body.md'), squash = join(dir, 'squash.md');
    writeFileSync(bodyText, body);
    writeFileSync(squash, `${title}\n${authors ? `\n${authors}\n` : ''}`);
    git(cwd, 'push', '-q', 'origin', `${head}:refs/heads/${branch}`); // the commit that was checked, wherever the branch is by now
    if (there) out(cwd, 'gh', ['pr', 'edit', there, '--title', title, '--body-file', bodyText]);
    const url = there || (out(cwd, 'gh', ['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body-file', bodyText, '--assignee', '@me']).split('\n').at(-1) ?? '');
    console.log(url);
    out(cwd, 'gh', ['pr', 'merge', url, '--auto', '--squash', '--body-file', squash]);
    if (verdictFile && by && !onHead(comments, head).some((r) => r.verdict === 'approve' && r.by === by.toLowerCase())) out(cwd, 'gh', ['pr', 'comment', url, '--body', `${by[0].toUpperCase()}${by.slice(1).toLowerCase()} review: approve ${head}`]);
  } finally { rmSync(dir, { recursive: true }); }
  return 0;
}

/** @param {string} number */
async function watch(number) {
  if (!/^\d+$/.test(number ?? '')) throw new Error('watch: give the pull request\'s number');
  let silent = 0, told = false;
  for (;;) {
    /** @type {any} */
    let pr = null;
    try { pr = JSON.parse(out('.', 'gh', ['pr', 'view', number, '--json', 'state,labels,mergeStateStatus,mergeCommit,statusCheckRollup'])); silent = 0; } catch (err) { if (++silent === 5) throw err; } // GitHub can fail to answer once
    const failed = (pr?.statusCheckRollup ?? []).filter((/** @type {any} */ c) => REQUIRED.includes(c.name ?? c.context) && /^(FAILURE|ERROR|TIMED_OUT|CANCELLED)$/.test(c.conclusion || c.state)).map((/** @type {any} */ c) => c.name ?? c.context);
    if (pr && (pr.state !== 'OPEN' || pr.mergeStateStatus === 'DIRTY' || failed.length)) {
      console.log(`#${number} ${pr.state === 'OPEN' ? (failed.length ? `failed: ${failed.join(', ')}` : 'is in conflict with main') : `${pr.state.toLowerCase()} ${pr.mergeCommit?.oid ?? ''}`}`);
      return pr.state === 'MERGED' ? 0 : 1;
    }
    if (!told && pr?.labels.some((/** @type {any} */ l) => l.name === WAITING_LABEL)) { told = true; console.log(`#${number} waits for Kim's label; still watching`); }
    await new Promise((r) => setTimeout(r, 30000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { values, positionals: [verb, arg] } = parseArgs({ allowPositionals: true, options: { title: { type: 'string' }, body: { type: 'string' }, by: { type: 'string' }, verdict: { type: 'string' } } });
    if (verb === 'check') process.exitCode = await check(resolve(arg ?? '.'));
    else if (verb === 'open') process.exitCode = open(resolve(arg ?? '.'), values);
    else if (verb === 'watch') process.exitCode = await watch(arg);
    else throw new Error('Usage: node scripts/land.mjs check [WORKTREE] | open --title TITLE --body FILE [--by NAME --verdict FILE] [WORKTREE] | watch NUMBER');
  } catch (err) { console.error(/** @type {Error} */ (err).message); process.exitCode = 2; }
}
