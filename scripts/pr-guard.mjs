#!/usr/bin/env node
// The pull request guard: decides whether a pull request may merge, from its
// lane, its changed files, Fable's review and Kim's label, and posts that as the
// commit status `pr-guard` on the head commit (.github/workflows/pr-guard.yml;
// the lanes are in docs/design/code-rubric.md, Decisions of 16 December 2026).
// `pr-guard` is a required status in the main ruleset, beside `check`, so a
// thread switches auto-merge on when it opens a pull request and GitHub merges
// it once both are green. While it waits for Fable or Kim the status is pending.
// A new push has no `pr-guard` status until the guard runs on it, and both
// approvals are tied to a head commit, so neither carries over to a commit it
// did not see. Threads act as Kim's GitHub account, so the approvals are
// conventions the guard checks, not a defence against an author with write
// access (docs/design/code-rubric.md).
// Exports `decide` (pure), `parseLane`, `fableApprovals`, `kimSeenAt`, `settledUnchanged`,
// `settledUnchangedOnGitHub`, and the paths, labels and marks they read.
// Usage in CI: node scripts/pr-guard.mjs <number> | --all (reads GITHUB_REPOSITORY
// and GITHUB_TOKEN); --all also labels pull requests open for more than 48 hours.

import { appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SHARED } from './shared-paths.mjs';

/** Paths only Kim merges: new dependencies, CI and the guard, the settled decisions, the principles (docs/INTENT.md), the session's agents and hooks, vendored code.
 * `docs/INDEX.md` counts only when its settled-decisions section changes (`SETTLED_PATH`; Kim's choice, 18 December 2026). */
export const KIM_PATHS = [/^package(-lock)?\.json$/, /^\.npmrc$/, /^\.github\//, /^scripts\/pr-guard\.mjs$/, /^scripts\/shared-paths\.mjs$/, /^test\/prGuard\.test\.js$/, /^docs\/(INDEX|INTENT)\.md$/, /^\.claude\/(settings[^/]*\.json|agents\/)/, /^src\/vendor\//];
/** Paths a Quick pull request may not touch: the rules, the stop hook, lint, the root entry files (AGENTS.md, the CLAUDE.md that imports it, and CONTEXT.md
 * with the Facts every session reads), the principles and the docs index steer every later change. CONTEXT.md may change in one whose files are all DOCS. */
export const NOT_QUICK = [/^\.claude\//, /^scripts\/stop-hook\.mjs$/, /^scripts\/lint\//, /^(CLAUDE|AGENTS|CONTEXT)\.md$/, /^docs\/(INDEX|INTENT)\.md$/];
/** Documentation: Markdown outside the chat's prompt and skills, which change what the model does (Kim's choice, 22 December 2026). */
export const DOCS = /^(?!gateway\/|src\/skills\/).*\.md$/;
/** A Quick pull request changes at most this many lines, added and deleted together. */
export const QUICK_MAX_LINES = 100;
/** Whether a Quick pull request may merge without Fable's review (Kim's choice, 16 December 2026). */
export const QUICK_SKIPS_FABLE = true;
/** The status context the ruleset requires. */
export const CONTEXT = 'pr-guard';
/** The label the guard puts on a pull request only Kim merges, and the label only Kim adds to let it merge. */
export const KIM_LABEL = 'needs-kim';
export const KIM_APPROVED = 'kim-approved';
/** The label on a pull request whose only missing approval is Kim's (needs Kim, not yet approved, Fable done or not needed, not a draft),
 * so one saved search lists what waits on Kim; the guard takes it off when that stops being true. */
export const WAITING_LABEL = 'waiting-on-kim';
/** The file whose settled-decisions section only Kim changes; the rest of it is an ordinary docs index. */
export const SETTLED_PATH = 'docs/INDEX.md';
/** The label for a pull request open for more than 48 hours. */
export const STALE_LABEL = 'stale';
export const STALE_HOURS = 48;
/** Comment authors whose `Fable review:` line counts: the repository is public. */
export const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];
/** While Fable is over its monthly limit, a `Sonnet review: approve <sha>` line from a Sonnet high-effort run of the
 * fable-reviewer agent counts as Fable's, until Fable's limit resets (Kim's choice, 19 December 2026; code-rubric.md). */
export const STAND_IN = { name: 'sonnet', until: Date.parse('2026-12-23T01:00:00Z') };
/** The guard's own comment recording the head commit Kim's label was first seen on. */
export const KIM_RECORD = 'pr-guard: kim-approved seen at';
/** The files endpoint lists at most 3,000 files; past that a path could go unseen. */
const MAX_FILES = 3000;

/** @typedef {'quick' | 'standard' | 'deep'} Lane */
/** @typedef {{ path: string, previous?: string, status: string, changes: number, binary: boolean, settledUnchanged?: boolean }} ChangedFile */
/** @typedef {{ body: string, association: string }} Comment */
/** @typedef {{ lane: Lane, kim: string[], fableRequired: boolean, fableApproved: boolean, kimAction: 'record' | 'revoke' | null, waitingOnKim: boolean, ok: boolean, notes: string[] }} Verdict */

/** Markdown without HTML comments or fenced code blocks: text there is not shown, so it does not count. */
const visible = (/** @type {string} */ s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/^```[\s\S]*?^```/gm, '');

/**
 * The lane a pull request's body declares, on a line of its own: `Lane: quick`,
 * `standard` or `deep`. A missing or unclear lane is Standard.
 * @param {string | null | undefined} body
 * @returns {Lane}
 */
export function parseLane(body) {
  const m = /^\s*\**lane\**\s*:\s*\**\s*(quick|standard|deep)\s*\**\s*$/im.exec(visible(body ?? ''));
  return m ? /** @type {Lane} */ (m[1].toLowerCase()) : 'standard';
}

/**
 * The head commits Fable approved: a trusted comment's line
 * `Fable review: approve <the full 40-digit sha>`, the sha ending the line; before
 * `STAND_IN.until`, a `Sonnet review: approve <sha>` line counts too.
 * @param {Comment[]} comments
 * @param {number} [now] the time, in milliseconds since 1970
 * @returns {string[]}
 */
export function fableApprovals(comments, now = Date.now()) {
  const names = now < STAND_IN.until ? `fable|${STAND_IN.name}` : 'fable';
  const line = new RegExp(`^\\s*\\**(?:${names}) review\\**\\s*:\\s*\\**\\s*approve\\s+\`?([0-9a-f]{40})\`?\\.?\\s*$`, 'gim');
  const shas = [];
  for (const c of comments) {
    if (!TRUSTED.includes(c.association)) continue;
    for (const m of visible(c.body).matchAll(line)) shas.push(m[1].toLowerCase());
  }
  return shas;
}

/** The line `scripts/build-indexes.mjs` writes above the generated part of an INDEX.md. */
export const GENERATED_MARK = '<!-- generated by scripts/build-indexes.mjs: do not edit below this line -->';

/**
 * Whether `docs/INDEX.md`'s settled decisions are the same at the base and the head.
 * Anything it cannot be sure of counts as a change, so the rule fails closed: each
 * text must have exactly one `## Settled decisions` heading and one generated mark
 * after it, the hand text from the heading to the mark must be the same, every
 * `| SDn |` row in the whole file must be the same (`scripts/build-indexes.mjs`
 * reads them anywhere), and the head's text above the heading may open no HTML
 * or code fence that could hide the section. A text with a line break only
 * JavaScript sees (U+2028, U+2029) counts as a change: Markdown and the `m` flag
 * would read its lines differently.
 * @param {string | null} base @param {string | null} head
 */
export function settledUnchanged(base, head) {
  const parts = (/** @type {string | null} */ text) => {
    if (text == null || /[\u2028\u2029]/.test(text)) return null;
    const t = text.replace(/\r\n?/g, '\n');
    const headings = [...t.matchAll(/^## Settled decisions[ \t]*$/gm)];
    if (headings.length !== 1) return null;
    const at = /** @type {number} */ (headings[0].index);
    const marks = t.split(GENERATED_MARK).length - 1;
    const end = t.indexOf(GENERATED_MARK, at);
    if (marks !== 1 || end < 0) return null;
    const rows = t.split('\n').filter((l) => /^\s*\|\s*SD\d+\s*\|/i.test(l));
    return { above: t.slice(0, at), section: t.slice(at, end), rows: rows.join('\n') };
  };
  const a = parts(base), b = parts(head);
  if (!a || !b) return false;
  if (/<[a-z!?/]|^\s*(```|~~~)/im.test(b.above)) return false;
  return a.section === b.section && a.rows === b.rows;
}

/**
 * The head commit Kim's label was recorded on: the latest of the guard's own
 * record comments, or null when there is none or it says "none".
 * @param {{ body: string, login: string }[]} comments
 * @returns {string | null}
 */
export function kimSeenAt(comments) {
  const records = comments.filter((c) => c.login === 'github-actions[bot]' && c.body.startsWith(KIM_RECORD));
  return /^[0-9a-f]{40}$/.exec(records.at(-1)?.body.slice(KIM_RECORD.length).trim() ?? '')?.[0] ?? null;
}

/**
 * Whether a pull request may merge.
 * Kim's label counts for the head it was first seen on, which the guard records
 * in a comment (`kimSeenAt`); on a later head the guard takes the label off.
 * @param {{ body: string | null, files: ChangedFile[], comments: Comment[], labels: string[], headSha: string, kimSeenAt?: string | null, quickSkipsFable?: boolean, draft?: boolean, now?: number }} pr
 * @returns {Verdict}
 */
export function decide({ body, files, comments, labels, headSha, kimSeenAt: seenAt = null, quickSkipsFable = QUICK_SKIPS_FABLE, draft = false, now = Date.now() }) {
  const notes = [];
  const paths = files.flatMap((f) => (f.previous ? [f.path, f.previous] : [f.path]));
  const match = (/** @type {RegExp[]} */ rules) => [...new Set(paths.filter((p) => rules.some((r) => r.test(p))))];
  let lane = parseLane(body);
  // docs/INDEX.md is Kim's only when its settled decisions change; a file without the
  // comparison (added, removed, moved, or not read) counts, so the rule fails closed.
  const settledUntouched = files.some((f) => f.path === SETTLED_PATH && !f.previous && f.settledUnchanged === true);
  const kim = match(KIM_PATHS).filter((p) => !(p === SETTLED_PATH && settledUntouched));
  if (files.length >= MAX_FILES) { kim.push(`${files.length} files`); notes.push(`GitHub lists only ${MAX_FILES} changed files, so Kim merges this one.`); }
  if (lane === 'quick') {
    const lines = files.reduce((n, f) => n + f.changes, 0);
    const steers = match(NOT_QUICK).filter((p) => !(p === 'CONTEXT.md' && paths.every((q) => DOCS.test(q))));
    const why = [
      lines > QUICK_MAX_LINES && `it changes ${lines} lines, over ${QUICK_MAX_LINES}`,
      match(SHARED).length > 0 && `it changes a shared contract (${match(SHARED).join(', ')})`,
      steers.length > 0 && `it changes ${steers.join(', ')}`,
      files.some((f) => f.previous || f.status === 'renamed') && 'it moves a file',
      files.some((f) => f.binary) && 'it changes a binary file',
    ].filter(Boolean);
    if (why.length) { lane = 'standard'; notes.push(`Not Quick: ${why.join('; ')}. It is Standard.`); }
  }
  const fableRequired = !(lane === 'quick' && quickSkipsFable);
  const head = headSha.toLowerCase();
  const fableApproved = fableApprovals(comments, now).includes(head);
  const labelled = labels.includes(KIM_APPROVED);
  /** @type {Verdict['kimAction']} */
  const kimAction = !labelled ? null : seenAt === null ? 'record' : seenAt === head ? null : 'revoke';
  const kimApproved = labelled && kimAction !== 'revoke';
  if (kimAction === 'revoke') notes.push(`Kim approved ${seenAt?.slice(0, 7)}, not this head: the ${KIM_APPROVED} label comes off until Kim adds it again.`);
  if (kim.length && !kimApproved) notes.push(`Kim merges this one (${kim.join(', ')}): Kim adds the ${KIM_APPROVED} label.`);
  if (fableRequired && !fableApproved) notes.push(`Waiting for Fable: comment "Fable review: approve ${head}" after the review${now < STAND_IN.until ? ` (until ${new Date(STAND_IN.until).toISOString().slice(0, 10)}, "Sonnet review: approve ${head}" after a Sonnet high-effort review counts too)` : ''}.`);
  const waitingOnKim = !draft && kim.length > 0 && !kimApproved && (!fableRequired || fableApproved);
  return { lane, kim, fableRequired, fableApproved, kimAction, waitingOnKim, ok: (kim.length === 0 || kimApproved) && (!fableRequired || fableApproved), notes };
}

/**
 * One GitHub REST call. A 404 is an error unless `missingOk`.
 * @param {string} path @param {RequestInit & { missingOk?: boolean }} [init]
 */
async function api(path, { missingOk = false, ...init } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', ...init.headers },
  });
  if (res.status === 404 && missingOk) return null;
  if (!res.ok) throw new Error(`GitHub API ${init.method ?? 'GET'} ${path} answered ${res.status}: ${await res.text()}. Check the workflow's permissions (statuses, pull-requests and issues: write).`);
  return res.status === 204 ? null : res.json();
}

/** Every page of a list endpoint, 100 at a time (`--paginate` can stop after one page). @param {string} path */
async function pages(path) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/** One file's text at a commit, or null when it is missing. @param {string} repo @param {string} path @param {string} ref @param {typeof api} call */
async function fileAt(repo, path, ref, call) {
  const res = await call(`/repos/${repo}/contents/${path}?ref=${ref}`, { missingOk: true });
  return res?.encoding === 'base64' ? Buffer.from(res.content, 'base64').toString('utf8') : null;
}

/**
 * Whether `docs/INDEX.md` is a plain file at the head and its settled decisions are unchanged since the merge base; false on any doubt.
 * @param {string} repo @param {string} baseRef @param {string} head @param {typeof api} [call] the GitHub call, for tests
 */
export async function settledUnchangedOnGitHub(repo, baseRef, head, call = api) {
  try {
    // The branch name, not base.sha: the merge base with main's tip is right by construction.
    const base = (await call(`/repos/${repo}/compare/${encodeURIComponent(baseRef)}...${head}`)).merge_base_commit.sha;
    // A symlink would be followed by the contents API, so the head's entry must be a plain file.
    const entry = (await call(`/repos/${repo}/contents/docs?ref=${head}`)).find((/** @type {{ name: string }} */ e) => e.name === 'INDEX.md');
    if (entry?.type !== 'file') return false;
    return settledUnchanged(await fileAt(repo, SETTLED_PATH, base, call), await fileAt(repo, SETTLED_PATH, head, call));
  } catch { return false; }
}

/** Decide one pull request, label it and post its status. @param {string} repo @param {number} number */
async function guard(repo, number) {
  const pr = await api(`/repos/${repo}/pulls/${number}`);
  // A status belongs to a commit, not a pull request: only pull requests into the default branch are guarded.
  if (pr.state !== 'open' || pr.base.ref !== pr.base.repo.default_branch) return;
  const files = (await pages(`/repos/${repo}/pulls/${number}/files`)).map((f) => ({
    path: f.filename, previous: f.previous_filename, status: f.status, changes: f.changes,
    // GitHub sends no patch for a binary file (and for a diff too large to show): either way, not Quick.
    binary: f.patch === undefined && f.status !== 'removed' && f.status !== 'renamed',
  }));
  const index = files.find((f) => f.path === SETTLED_PATH && f.status === 'modified');
  // GitHub lists the files against the merge base, so the settled decisions are compared there too.
  if (index) index.settledUnchanged = await settledUnchangedOnGitHub(repo, pr.base.ref, pr.head.sha);
  const raw = await pages(`/repos/${repo}/issues/${number}/comments`);
  const comments = raw.map((c) => ({ body: c.body ?? '', association: c.author_association }));
  const seen = kimSeenAt(raw.map((c) => ({ body: c.body ?? '', login: c.user?.login ?? '' })));
  const labels = pr.labels.map((l) => l.name);
  const v = decide({ body: pr.body, files, comments, labels, headSha: pr.head.sha, kimSeenAt: seen, draft: pr.draft });
  // A push while this ran would put this verdict on a commit it did not read: the next run decides that one.
  const now = await api(`/repos/${repo}/pulls/${number}`);
  if (now.head.sha !== pr.head.sha) return console.log(`#${number} moved on while it was read; the next run guards ${now.head.sha}.`);
  if (v.kimAction === 'record') await api(`/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: JSON.stringify({ body: `${KIM_RECORD} ${pr.head.sha}` }) });
  // The label comes off before "none" is written: a run that dies between the two leaves no label and
  // an old record, which the next run clears, so it fails closed. "none" is also written when Kim took
  // the label off by hand, so a later label is never revoked by an old record.
  if (v.kimAction === 'revoke') await api(`/repos/${repo}/issues/${number}/labels/${KIM_APPROVED}`, { method: 'DELETE', missingOk: true });
  const clear = v.kimAction === 'revoke' || (seen !== null && !labels.includes(KIM_APPROVED));
  if (clear) await api(`/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: JSON.stringify({ body: `${KIM_RECORD} none (add ${KIM_APPROVED} again to approve the current head)` }) });
  if (v.kim.length && !labels.includes(KIM_LABEL)) await api(`/repos/${repo}/issues/${number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [KIM_LABEL] }) });
  if (!v.kim.length && labels.includes(KIM_LABEL)) await api(`/repos/${repo}/issues/${number}/labels/${KIM_LABEL}`, { method: 'DELETE', missingOk: true });
  const waiting = v.waitingOnKim;
  if (waiting && !labels.includes(WAITING_LABEL)) await api(`/repos/${repo}/issues/${number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [WAITING_LABEL] }) });
  if (!waiting && labels.includes(WAITING_LABEL)) await api(`/repos/${repo}/issues/${number}/labels/${WAITING_LABEL}`, { method: 'DELETE', missingOk: true });
  const description = (v.ok ? `${v.lane}: may merge` : `${v.lane}: ${v.notes.at(-1) ?? 'waiting'}`).slice(0, 140);
  const state = v.ok ? 'success' : 'pending';
  // GitHub keeps at most 1,000 statuses per commit and context: post only a change.
  const last = (await api(`/repos/${repo}/commits/${pr.head.sha}/status?per_page=100`)).statuses.find((st) => st.context === CONTEXT);
  if (last?.state !== state || last?.description !== description) await api(`/repos/${repo}/statuses/${pr.head.sha}`, { method: 'POST', body: JSON.stringify({ state, context: CONTEXT, description }) });
  const summary = `### #${number}\n\nLane: **${v.lane}**. Fable: ${v.fableRequired ? (v.fableApproved ? 'approved the head' : 'not yet approved the head') : 'not needed'}. ${CONTEXT}: **${v.ok ? 'success' : 'pending'}**.\n\n${v.notes.map((n) => `- ${n}`).join('\n')}\n`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

/** Guard every open pull request and label the ones open for more than 48 hours. @param {string} repo */
async function guardAll(repo) {
  const cutoff = Date.now() - STALE_HOURS * 3600e3;
  let failed = 0;
  for (const pr of await pages(`/repos/${repo}/pulls?state=open`)) {
    // One pull request's error must not leave the ones after it unguarded; the run still fails at the end.
    try {
      await guard(repo, pr.number);
      if (!pr.draft && Date.parse(pr.created_at) < cutoff && !pr.labels.some((l) => l.name === STALE_LABEL)) {
        await api(`/repos/${repo}/issues/${pr.number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [STALE_LABEL] }) });
        console.log(`#${pr.number} is open for more than ${STALE_HOURS} hours: labelled ${STALE_LABEL}.`);
      }
    } catch (err) { failed++; console.error(`#${pr.number}: ${err.message}`); }
  }
  if (failed) throw new Error(`${failed} pull request(s) could not be guarded; their errors are above. They stay without a green pr-guard status until a run succeeds.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  const arg = process.argv[2];
  if (!repo || !process.env.GITHUB_TOKEN || !arg || (arg !== '--all' && !/^\d+$/.test(arg))) {
    console.error('usage: node scripts/pr-guard.mjs <pull request number> | --all, with GITHUB_REPOSITORY and GITHUB_TOKEN set (it runs in GitHub Actions).');
    process.exit(2);
  }
  if (arg === '--all') await guardAll(repo);
  else await guard(repo, Number(arg));
}
