#!/usr/bin/env node
// The pull request guard: decides whether a pull request may auto-merge, from
// its lane, its changed files and Fable's review, and acts on that in CI
// (.github/workflows/pr-guard.yml; the lanes are in docs/design/code-rubric.md,
// Decisions of 16 December 2026). Threads switch auto-merge on; this guard
// switches it off again when a rule says Kim or Fable must look first, and it
// runs again on every push and every time auto-merge is switched on, so it
// always reads the pull request's live state.
// Exports `decide` (pure) and `parseLane`. Usage in CI: node scripts/pr-guard.mjs
// (reads GITHUB_EVENT_PATH, GITHUB_REPOSITORY and GITHUB_TOKEN); `--stale` labels
// pull requests open for more than 48 hours.

import { readFileSync, appendFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SHARED } from './shared-paths.mjs';

/** Paths only Kim merges: new dependencies, the gate itself, the settled decisions and the session hooks. */
export const KIM_PATHS = [/^package(-lock)?\.json$/, /^\.github\//, /^docs\/INDEX\.md$/, /^\.claude\/settings\.json$/, /^src\/vendor\//];
/** A Quick pull request changes at most this many lines, added and deleted together. */
export const QUICK_MAX_LINES = 100;
/** Whether a Quick pull request may merge without Fable's review (Kim's choice, 16 December 2026). */
export const QUICK_SKIPS_FABLE = true;
/** The label the guard puts on a pull request only Kim merges. */
export const KIM_LABEL = 'needs-kim';
/** The label for a pull request open for more than 48 hours. */
export const STALE_LABEL = 'stale';
export const STALE_HOURS = 48;
/** Comment authors whose `Fable review:` line counts. */
const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];

/** @typedef {'quick' | 'standard' | 'deep'} Lane */
/** @typedef {{ path: string, changes: number }} ChangedFile */
/** @typedef {{ lane: Lane, kim: string[], fableRequired: boolean, fableApproved: boolean, autoMerge: boolean, notes: string[] }} Verdict */

/**
 * The lane a pull request's body declares, on a line `Lane: quick|standard|deep`.
 * A missing or unknown lane is Standard.
 * @param {string | null | undefined} body
 * @returns {Lane}
 */
export function parseLane(body) {
  const m = /^\s*\**lane\**\s*:\s*\**\s*(quick|standard|deep)\b/im.exec(body ?? '');
  return m ? /** @type {Lane} */ (m[1].toLowerCase()) : 'standard';
}

/**
 * The head commits Fable approved, from comments with a line
 * `Fable review: approve <sha>` (7 to 40 hex digits of the commit reviewed).
 * @param {string[]} comments
 * @returns {string[]}
 */
export function fableApprovals(comments) {
  const shas = [];
  for (const c of comments) {
    for (const m of c.matchAll(/^\s*\**fable review\**\s*:\s*\**\s*approved?\s+`?([0-9a-f]{7,40})`?/gim)) shas.push(m[1].toLowerCase());
  }
  return shas;
}

/**
 * Whether a pull request may auto-merge.
 * @param {{ body: string | null, files: ChangedFile[], comments: string[], headSha: string, quickSkipsFable?: boolean }} pr
 * @returns {Verdict}
 */
export function decide({ body, files, comments, headSha, quickSkipsFable = QUICK_SKIPS_FABLE }) {
  const notes = [];
  let lane = parseLane(body);
  const kim = files.filter((f) => KIM_PATHS.some((r) => r.test(f.path))).map((f) => f.path);
  if (lane === 'quick') {
    const lines = files.reduce((n, f) => n + f.changes, 0);
    const shared = files.filter((f) => SHARED.some((r) => r.test(f.path))).map((f) => f.path);
    if (lines > QUICK_MAX_LINES) { lane = 'standard'; notes.push(`Quick allows ${QUICK_MAX_LINES} changed lines; this changes ${lines}, so it is Standard.`); }
    else if (shared.length) { lane = 'standard'; notes.push(`Quick may not change a shared contract (${shared.join(', ')}), so it is Standard.`); }
  }
  const fableRequired = !(lane === 'quick' && quickSkipsFable);
  const head = headSha.toLowerCase();
  const fableApproved = fableApprovals(comments).some((sha) => head.startsWith(sha));
  if (kim.length) notes.push(`Kim merges this one: it changes ${kim.join(', ')}.`);
  if (fableRequired && !fableApproved) notes.push(`Fable has not approved the head commit ${head.slice(0, 7)}; comment \`Fable review: approve ${head.slice(0, 7)}\` after the review.`);
  return { lane, kim, fableRequired, fableApproved, autoMerge: kim.length === 0 && (!fableRequired || fableApproved), notes };
}

/** @param {string} path @param {RequestInit} [init] */
async function api(path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', ...init.headers },
  });
  if (!res.ok && res.status !== 404) throw new Error(`GitHub API ${init.method ?? 'GET'} ${path} answered ${res.status}: ${await res.text()}`);
  return res.status === 204 || res.status === 404 ? null : res.json();
}

/** Every page of a list endpoint, 100 at a time (`--paginate` can stop after one page). */
async function pages(path) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/** @param {string} repo @param {number} number */
async function guard(repo, number) {
  const pr = await api(`/repos/${repo}/pulls/${number}`);
  if (pr.state !== 'open') return;
  const files = (await pages(`/repos/${repo}/pulls/${number}/files`)).map((f) => ({ path: f.filename, changes: f.changes }));
  // The repository is public: only an owner's or collaborator's comment can approve.
  const comments = (await pages(`/repos/${repo}/issues/${number}/comments`))
    .filter((c) => TRUSTED.includes(c.author_association)).map((c) => c.body ?? '');
  const v = decide({ body: pr.body, files, comments, headSha: pr.head.sha });
  const labels = pr.labels.map((l) => l.name);
  if (v.kim.length && !labels.includes(KIM_LABEL)) await api(`/repos/${repo}/issues/${number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [KIM_LABEL] }) });
  if (!v.kim.length && labels.includes(KIM_LABEL)) await api(`/repos/${repo}/issues/${number}/labels/${KIM_LABEL}`, { method: 'DELETE' });
  if (pr.auto_merge && !v.autoMerge) {
    await api('/graphql', { method: 'POST', body: JSON.stringify({ query: 'mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }', variables: { id: pr.node_id } }) });
    await api(`/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: JSON.stringify({ body: `Auto-merge switched off by the PR guard (\`scripts/pr-guard.mjs\`):\n\n${v.notes.map((n) => `- ${n}`).join('\n')}` }) });
  }
  const summary = `### PR guard\n\nLane: **${v.lane}**. Fable: ${v.fableRequired ? (v.fableApproved ? 'approved the head' : 'not yet approved the head') : 'not needed'}. Auto-merge: **${v.autoMerge ? 'allowed' : 'not allowed'}**.\n\n${v.notes.map((n) => `- ${n}`).join('\n')}\n`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

/** @param {string} repo */
async function stale(repo) {
  const cutoff = Date.now() - STALE_HOURS * 3600e3;
  for (const pr of await pages(`/repos/${repo}/pulls?state=open`)) {
    if (Date.parse(pr.created_at) < cutoff && !pr.labels.some((l) => l.name === STALE_LABEL)) {
      await api(`/repos/${repo}/issues/${pr.number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [STALE_LABEL] }) });
      console.log(`#${pr.number} is open for more than ${STALE_HOURS} hours: labelled ${STALE_LABEL}.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !process.env.GITHUB_TOKEN) { console.error('pr-guard runs in GitHub Actions: set GITHUB_REPOSITORY and GITHUB_TOKEN (and GITHUB_EVENT_PATH unless --stale).'); process.exit(2); }
  if (process.argv.includes('--stale')) await stale(repo);
  else {
    const event = JSON.parse(readFileSync(/** @type {string} */ (process.env.GITHUB_EVENT_PATH), 'utf8'));
    await guard(repo, event.pull_request.number);
  }
}
