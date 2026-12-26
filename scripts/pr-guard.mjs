#!/usr/bin/env node
// The pull request guard: decides whether a pull request may merge, from its
// lane, its changed files, its review and Kim's label, and posts that as the
// commit status `pr-guard` on the head commit (.github/workflows/pr-guard.yml;
// the lanes are in docs/design/code-rubric.md, Decisions of 16 December 2026, and who
// reviews what in those of 23 December 2026).
// `pr-guard` is a required status in the main ruleset, beside `check` and
// `timing`, so a thread switches auto-merge on when it opens a pull request and
// GitHub merges it once all three are green. While it waits for a reviewer or Kim the status is pending.
// A new push has no `pr-guard` status until the guard runs on it, and both
// approvals are tied to a head commit, so neither carries over to a commit it
// did not see. Threads act as Kim's GitHub account, so the approvals are
// conventions the guard checks, not a defence against an author with write
// access (docs/design/code-rubric.md).
// Exports `decide` (pure), `parseLane`, `reviewLines`, `reviewerFor`, `smallFix`, `kimSeenAt`,
// `settledUnchanged`, `settledUnchangedOnGitHub`, `versionOnly`, `versionOnlyOnGitHub`, `loosenedOnGitHub`, and the paths, labels and marks they read.
// Usage in CI: node scripts/pr-guard.mjs <number> | --all (reads GITHUB_REPOSITORY
// and GITHUB_TOKEN); --all also labels pull requests open for more than 48 hours.

import { appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SHARED } from './shared-paths.mjs';
import { JUDGES, loosened } from './loosened.mjs';

/** Paths only Kim merges: new dependencies, CI, the guard and what it imports, the settled decisions, the principles (docs/INTENT.md), the session's agents and hooks, vendored code.
 * `docs/INDEX.md` counts only when its settled-decisions section changes (`SETTLED_PATH`; Kim's choice, 18 December 2026), and
 * `package.json` and its lock only when more than Stemma's own version does (`VERSIONED`; Kim, 24 December 2026). */
export const KIM_PATHS = [/^package(-lock)?\.json$/, /^\.npmrc$/, /^\.github\//, /^scripts\/pr-guard\.mjs$/, /^scripts\/(shared-paths|loosened|ci-scope|ci-verdict|same-tree)\.mjs$/, /^test\/prGuard\.test\.js$/, /^docs\/(INDEX|INTENT)\.md$/, /^\.claude\/(settings[^/]*\.json|agents\/)/, /^src\/vendor\//];
/** Paths a Quick pull request may not touch: the rules, the stop hook, lint, the root entry files (AGENTS.md, the CLAUDE.md that imports it, and CONTEXT.md
 * with the Facts every session reads), the principles and the docs index steer every later change. CONTEXT.md may change in one whose files are all DOCS. */
export const NOT_QUICK = [/^\.claude\//, /^scripts\/stop-hook\.mjs$/, /^scripts\/lint\//, /^(CLAUDE|AGENTS|CONTEXT)\.md$/, /^docs\/(INDEX|INTENT)\.md$/];
/** Documentation: Markdown outside the chat's prompt and skills, which change what the model does (Kim's choice, 22 December 2026). */
export const DOCS = /^(?!gateway\/|src\/skills\/).*\.md$/;
/** A Quick pull request changes at most this many lines, added and deleted together. */
export const QUICK_MAX_LINES = 100;
/** Whether a Quick pull request may merge without a review (Kim's choice, 16 December 2026). */
export const QUICK_SKIPS_REVIEW = true;
/** Who may review, from the least to the most; one who stands higher counts wherever a lower one does (Kim's choice, 23 December 2026). */
export const REVIEWERS = /** @type {const} */ (['sonnet', 'opus', 'fable']);
/** Paths where a mistake can lose a person's work, spend money or give the agent more power, so Fable reviews them in any lane but
 * Quick: the store and the file formats; the binary; the gateway, what reads the key and the eval scripts; the agent with its
 * tools, doors and skills, and the page's collections and wiring of the doors. The shared contracts and Kim's paths count too.
 * Documentation there does not, unless it is the chat's prompt or a skill. */
export const FABLE_PATHS = [/^src\/(store|formats|agent|tools|doors|kernel|skills)\//, /^src\/app\.js$/, /^src\/ui\/browserCollections\.js$/, /^(bin|gateway)\//, /^evals\/[^/]+\.mjs$/, /^scripts\/(serve|chat-run)\.mjs$/];
/** Documentation that steers later work, so Opus reviews it and not Sonnet: what a Quick pull request may not touch, and the recipes. */
const STEERS = [...NOT_QUICK, /(^|\/)INSTRUCTIONS\.md$/];
/** A fix after a review is small up to this many lines, counted from the commit that was reviewed. */
export const FIX_MAX_LINES = 100;
/** The status context the ruleset requires. */
export const CONTEXT = 'pr-guard';
/** The label the guard puts on a pull request only Kim merges, and the label only Kim adds to let it merge. */
export const KIM_LABEL = 'needs-kim';
export const KIM_APPROVED = 'kim-approved';
/** The label on a pull request whose only missing approval is Kim's (needs Kim, not yet approved, reviewed or no review needed, not a draft),
 * so one saved search lists what waits on Kim; the guard takes it off when that stops being true. */
export const WAITING_LABEL = 'waiting-on-kim';
/** The file whose settled-decisions section only Kim changes; the rest of it is an ordinary docs index. */
export const SETTLED_PATH = 'docs/INDEX.md';
/** The files a release writes its version in. */
export const VERSIONED = ['package.json', 'package-lock.json'];
/** The label for a pull request open for more than 48 hours. */
export const STALE_LABEL = 'stale';
export const STALE_HOURS = 48;
/** Comment authors whose review line counts: the repository is public. */
export const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];
/** The guard's own comment recording the head commit Kim's label was first seen on. */
export const KIM_RECORD = 'pr-guard: kim-approved seen at';
/** The files endpoint lists at most 3,000 files; past that a path could go unseen. */
const MAX_FILES = 3000;

/** @typedef {'quick' | 'standard' | 'deep'} Lane */
/** @typedef {{ path: string, previous?: string, status: string, changes: number, binary: boolean, settledUnchanged?: boolean, versionOnly?: boolean, loosened?: string | null }} ChangedFile loosened: what it loosens of the limits a change is judged by, in words */
/** @typedef {{ body: string, association: string }} Comment */
/** @typedef {typeof REVIEWERS[number]} Reviewer */
/** @typedef {{ by: Reviewer, verdict: 'approve' | 'changes-requested' | 'raise', sha: string }} Review */
/** @typedef {{ lane: Lane, kim: string[], reviewer: Reviewer | null, reviewed: boolean, kimAction: 'record' | 'revoke' | null, waitingOnKim: boolean, ok: boolean, notes: string[] }} Verdict */

/** Markdown without HTML comments or fenced code blocks: text there is not shown, so it does not count. */
const visible = (/** @type {string} */ s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/^```[\s\S]*?^```/gm, '');

/**
 * The lane a pull request's body declares, on a line of its own: `Lane: quick`, `standard` or `deep`. The highest counts
 * where there are several. A missing lane, or one with anything else on its line, is Deep, so that a slip never lowers the review.
 * @param {string | null | undefined} body
 * @returns {Lane}
 */
export function parseLane(body) {
  const said = visible(body ?? '').split('\n').filter((l) => /^\W*lane\W*:/i.test(l)).map((l) => /^\W*lane\W*:\W*(quick|standard|deep)\W*$/i.exec(l)?.[1].toLowerCase() ?? 'deep');
  return said.length === 0 || said.includes('deep') ? 'deep' : said.includes('standard') ? 'standard' : 'quick';
}

/**
 * The verdicts in trusted comments, in order. An approval is a line `Fable review: approve <the full 40-digit sha>`, or
 * `Opus` or `Sonnet`, that ends with the sha. `changes-requested` and `raise` are read behind list marks, quotes and emphasis and
 * whatever follows, since missing one would let a pull request through. Their commit is the first sha on the line, full or short;
 * with none they count for every head. A wrong one is taken back by editing or deleting its comment.
 * @param {Comment[]} comments
 * @returns {Review[]}
 */
export function reviewLines(comments) {
  const yes = /^\s*\**(fable|opus|sonnet) review\**\s*:\s*\**\s*(approve)\s+`?([0-9a-f]{40})`?\.?\s*$/i;
  const no = /^[\W\d_]*(fable|opus|sonnet) review[\W_]*:[\W_]*(changes[- ]requested|raise)(?![a-z])(?:.*?\b([0-9a-f]{7,40})\b)?/i;
  return comments.filter((c) => TRUSTED.includes(c.association)).flatMap((c) => visible(c.body).split('\n').flatMap((l) => {
    const m = yes.exec(l) ?? no.exec(l);
    return m ? [/** @type {Review} */ ({ by: m[1].toLowerCase(), verdict: m[2].toLowerCase().replace(' ', '-'), sha: (m[3] ?? '').toLowerCase() })] : [];
  }));
}

/**
 * Who must review a pull request that is not a Quick one, before a small fix is allowed for: Fable a Deep one and
 * any that touches FABLE_PATHS, a shared contract or one of Kim's paths, or adds a design doc, which is a plan; Sonnet one of
 * documentation alone that does not steer later work (STEERS); Opus the rest.
 * @param {Lane} lane @param {string[]} paths @param {boolean} kims whether Kim merges it @param {boolean} [plan] whether it adds a design doc
 * @returns {Reviewer}
 */
export function reviewerFor(lane, paths, kims, plan = false) {
  const code = paths.filter((p) => !DOCS.test(p));
  if (lane === 'deep' || kims || plan || code.some((p) => [...FABLE_PATHS, ...SHARED].some((r) => r.test(p)))) return 'fable';
  return code.length || paths.some((p) => STEERS.some((r) => r.test(p))) ? 'opus' : 'sonnet';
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
 * Whether `package.json` or its lock changes in Stemma's own version alone, as a release does: every line that differs is a
 * version, and with the package's own version set aside the two hold the same. Another package's version is a change, and so is any doubt.
 * @param {string | null} base @param {string | null} head
 */
export function versionOnly(base, head) {
  if (base == null || head == null) return false;
  const [was, now] = [base, head].map((t) => t.split('\n'));
  if (was.length !== now.length || was.some((l, i) => l !== now[i] && ![l, now[i]].every((x) => /^ +"version": "\d+\.\d+\.\d+",$/.test(x)))) return false;
  const rest = (/** @type {string} */ text) => {
    const { version, packages, ...more } = JSON.parse(text);
    if (!packages) return JSON.stringify(more);
    const { '': own, ...others } = packages, { version: same, ...mine } = own;
    return same === version ? JSON.stringify([more, mine, others]) : null;
  };
  try { const a = rest(base); return a !== null && a === rest(head); } catch { return false; }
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
 * fixOf holds the commits a reviewer has read that the head is a small fix of (smallFix): Sonnet may confirm such a fix,
 * where the one who read that commit stands as high as this pull request asks for.
 * @param {{ body: string | null, files: ChangedFile[], comments: Comment[], labels: string[], headSha: string, kimSeenAt?: string | null, quickSkipsReview?: boolean, draft?: boolean, fixOf?: string[] }} pr
 * @returns {Verdict}
 */
export function decide({ body, files, comments, labels, headSha, kimSeenAt: seenAt = null, quickSkipsReview = QUICK_SKIPS_REVIEW, draft = false, fixOf = [] }) {
  const notes = [];
  const paths = files.flatMap((f) => (f.previous ? [f.path, f.previous] : [f.path]));
  const match = (/** @type {RegExp[]} */ rules) => [...new Set(paths.filter((p) => rules.some((r) => r.test(p))))];
  let lane = parseLane(body);
  // docs/INDEX.md is Kim's only when its settled decisions change; a file without the
  // comparison (added, removed, moved, or not read) counts, so the rule fails closed.
  const settledUntouched = files.some((f) => f.path === SETTLED_PATH && !f.previous && f.settledUnchanged === true);
  // A release raises the version in package.json and its lock and nothing else there (Kim, 24 December 2026); without the comparison they count.
  const released = files.filter((f) => VERSIONED.includes(f.path) && !f.previous && f.versionOnly === true).map((f) => f.path);
  const kim = match(KIM_PATHS).filter((p) => !(p === SETTLED_PATH && settledUntouched) && !released.includes(p));
  // One who builds a change does not lower what judges it (Kim, 24 December 2026).
  for (const f of files) if (f.loosened) kim.push(`${f.previous ?? f.path} ${f.loosened}`);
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
      files.some((f) => f.loosened) && 'it loosens a limit',
    ].filter(Boolean);
    if (why.length) { lane = 'standard'; notes.push(`Not Quick: ${why.join('; ')}. It is Standard.`); }
  }
  const head = headSha.toLowerCase(), reviews = reviewLines(comments);
  const plan = files.some((f) => f.status === 'added' && /^docs\/design\/.*\.md$/.test(f.path));
  // A reviewer who raised it wants one that stands higher, for this head and every later one.
  const rank = Math.max(lane === 'quick' && quickSkipsReview ? -1 : REVIEWERS.indexOf(reviewerFor(lane, paths, kim.length > 0, plan)),
    ...reviews.filter((r) => r.verdict === 'raise').map((r) => Math.min(REVIEWERS.indexOf(r.by) + 1, REVIEWERS.length - 1)));
  const reviewer = rank < 0 ? null : REVIEWERS[rank];
  const highEnough = (/** @type {Review} */ r) => reviewer !== null && REVIEWERS.indexOf(r.by) >= REVIEWERS.indexOf(reviewer);
  // Any reviewer's changes-requested on this head holds it, until one as high approves it further down.
  const onHead = reviews.filter((r) => head.startsWith(r.sha));
  const held = onHead.some((r, i) => r.verdict === 'changes-requested' && !onHead.slice(i + 1).some((s) => s.verdict === 'approve' && REVIEWERS.indexOf(s.by) >= REVIEWERS.indexOf(r.by)));
  const raisedAt = reviews.findLastIndex((r) => r.verdict === 'raise');
  const fix = reviews.some((r, i) => i > raisedAt && fixOf.includes(r.sha) && highEnough(r));
  const reviewed = !held && onHead.some((r) => r.verdict === 'approve' && (fix || highEnough(r)));
  const labelled = labels.includes(KIM_APPROVED);
  /** @type {Verdict['kimAction']} */
  const kimAction = !labelled ? null : seenAt === null ? 'record' : seenAt === head ? null : 'revoke';
  const kimApproved = labelled && kimAction !== 'revoke';
  if (kimAction === 'revoke') notes.push(`Kim approved ${seenAt?.slice(0, 7)}, not this head: the ${KIM_APPROVED} label comes off until Kim adds it again.`);
  if (kim.length && !kimApproved) notes.push(`Kim merges this one (${kim.join(', ')}): Kim adds the ${KIM_APPROVED} label.`);
  const name = reviewer && (fix ? 'Sonnet' : reviewer[0].toUpperCase() + reviewer.slice(1));
  const done = (reviewer === null || reviewed) && !held;
  if (held) notes.push(onHead.some((r) => r.verdict === 'changes-requested' && !r.sha) ? 'A review asks for changes and names no commit, so it holds every head: put the sha on its line.' : 'A reviewer asks for changes on this head.');
  else if (!done) notes.push(`Waiting for ${name}: comment "${name} review: approve ${head}" after the review.`);
  const waitingOnKim = !draft && kim.length > 0 && !kimApproved && done;
  return { lane, kim, reviewer, reviewed, kimAction, waitingOnKim, ok: (kim.length === 0 || kimApproved) && done, notes };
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

/** Every page of a list endpoint, 100 at a time (`--paginate` can stop after one page). @param {string} path @param {typeof api} [call] */
async function pages(path, call = api) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await call(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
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

/**
 * Which of `files` (VERSIONED ones) are plain files at the head that change in Stemma's own version alone since the merge base; none on any doubt.
 * @param {string} repo @param {string} baseRef @param {string} head @param {string[]} files @param {typeof api} [call] the GitHub call, for tests
 */
export async function versionOnlyOnGitHub(repo, baseRef, head, files, call = api) {
  try {
    const base = (await call(`/repos/${repo}/compare/${encodeURIComponent(baseRef)}...${head}`)).merge_base_commit.sha;
    const root = await call(`/repos/${repo}/contents?ref=${head}`), out = [];
    for (const path of files) {
      // As for docs/INDEX.md: the contents API follows a symlink.
      if (root.find((/** @type {{ name: string }} */ e) => e.name === path)?.type !== 'file') continue;
      if (versionOnly(await fileAt(repo, path, base, call), await fileAt(repo, path, head, call))) out.push(path);
    }
    return out;
  } catch { return []; }
}

/**
 * Whether the head is a small fix of an earlier commit of the pull request that was reviewed (guard() sees to it that it is one
 * of the pull request's own): only commits on top separate the two, and at most FIX_MAX_LINES lines differ, with no binary, move or removed file. False on any doubt, so the full review stands.
 * @param {string} repo @param {string} reviewed @param {string} head @param {typeof api} [call] the GitHub call, for tests
 */
export async function smallFix(repo, reviewed, head, call = api) {
  try {
    const c = await call(`/repos/${repo}/compare/${reviewed}...${head}`);
    // 'ahead' alone means that nothing but commits on top separates the two. The list stops at 300 files.
    if (c.status !== 'ahead' || !c.files?.length || c.files.length >= 300 || c.commits.some((/** @type {{ parents: unknown[] }} */ k) => k.parents.length > 1)) return false;
    return c.files.every((/** @type {any} */ f) => ['modified', 'added'].includes(f.status) && f.patch !== undefined)
      && c.files.reduce((/** @type {number} */ n, /** @type {any} */ f) => n + f.changes, 0) <= FIX_MAX_LINES;
  } catch { return false; }
}

/**
 * What each changed file loosens of the limits a change is judged by (scripts/loosened.mjs), by its path at the base. A file that cannot be read counts.
 * @param {string} repo @param {string} baseRef @param {string} head @param {ChangedFile[]} files @param {typeof api} [call] the GitHub call, for tests
 * @returns {Promise<Map<string, string>>}
 */
export async function loosenedOnGitHub(repo, baseRef, head, files, call = api) {
  const out = new Map(), judges = files.filter((f) => f.status !== 'added' && Object.hasOwn(JUDGES, f.previous ?? f.path));
  if (!judges.length) return out;
  const base = await call(`/repos/${repo}/compare/${encodeURIComponent(baseRef)}...${head}`).then((c) => c.merge_base_commit.sha, () => null);
  for (const f of judges) {
    const path = f.previous ?? f.path, at = (/** @type {string} */ ref) => fileAt(repo, path, ref, call).catch(() => null);
    const what = loosened(path, base && await at(base), f.status === 'removed' || f.previous ? null : await at(head));
    if (what) out.set(path, what);
  }
  return out;
}

/** Decide one pull request, label it and post its status. @param {string} repo @param {number} number @param {typeof api} [call] the GitHub call, for tests */
export async function guard(repo, number, call = api) {
  const pr = await call(`/repos/${repo}/pulls/${number}`);
  // A status belongs to a commit, not a pull request: only pull requests into the default branch are guarded.
  if (pr.state !== 'open' || pr.base.ref !== pr.base.repo.default_branch) return;
  const files = (await pages(`/repos/${repo}/pulls/${number}/files`, call)).map((f) => ({
    path: f.filename, previous: f.previous_filename, status: f.status, changes: f.changes,
    // GitHub sends no patch for a binary file (and for a diff too large to show): either way, not Quick.
    binary: f.patch === undefined && f.status !== 'removed' && f.status !== 'renamed',
  }));
  const index = files.find((f) => f.path === SETTLED_PATH && f.status === 'modified');
  // GitHub lists the files against the merge base, so the settled decisions are compared there too.
  if (index) index.settledUnchanged = await settledUnchangedOnGitHub(repo, pr.base.ref, pr.head.sha, call);
  const versioned = files.filter((f) => VERSIONED.includes(f.path) && f.status === 'modified');
  const raised = versioned.length ? await versionOnlyOnGitHub(repo, pr.base.ref, pr.head.sha, versioned.map((f) => f.path), call) : [];
  for (const f of versioned) f.versionOnly = raised.includes(f.path);
  const looser = await loosenedOnGitHub(repo, pr.base.ref, pr.head.sha, files, call);
  for (const f of files) f.loosened = looser.get(f.previous ?? f.path) ?? null;
  const raw = await pages(`/repos/${repo}/issues/${number}/comments`, call);
  const comments = raw.map((c) => ({ body: c.body ?? '', association: c.author_association }));
  const seen = kimSeenAt(raw.map((c) => ({ body: c.body ?? '', login: c.user?.login ?? '' })));
  const labels = pr.labels.map((l) => l.name);
  const fixOf = [];
  // Only the pull request's own commits: counted from the base, all of a short pull request would look like a small fix.
  // GitHub lists at most 250; the fix of one past those gets the full review.
  const own = new Set((await pages(`/repos/${repo}/pulls/${number}/commits`, call)).map((c) => c.sha));
  for (const sha of new Set(reviewLines(comments).map((r) => r.sha))) if (own.has(sha) && sha !== pr.head.sha && await smallFix(repo, sha, pr.head.sha, call)) fixOf.push(sha);
  const v = decide({ body: pr.body, files, comments, labels, headSha: pr.head.sha, kimSeenAt: seen, draft: pr.draft, fixOf });
  // A push while this ran would put this verdict on a commit it did not read: the next run decides that one.
  const now = await call(`/repos/${repo}/pulls/${number}`);
  if (now.head.sha !== pr.head.sha) return console.log(`#${number} moved on while it was read; the next run guards ${now.head.sha}.`);
  if (v.kimAction === 'record') await call(`/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: JSON.stringify({ body: `${KIM_RECORD} ${pr.head.sha}` }) });
  // The label comes off before "none" is written: a run that dies between the two leaves no label and
  // an old record, which the next run clears, so it fails closed. "none" is also written when Kim took
  // the label off by hand, so a later label is never revoked by an old record.
  if (v.kimAction === 'revoke') await call(`/repos/${repo}/issues/${number}/labels/${KIM_APPROVED}`, { method: 'DELETE', missingOk: true });
  const clear = v.kimAction === 'revoke' || (seen !== null && !labels.includes(KIM_APPROVED));
  if (clear) await call(`/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: JSON.stringify({ body: `${KIM_RECORD} none (add ${KIM_APPROVED} again to approve the current head)` }) });
  if (v.kim.length && !labels.includes(KIM_LABEL)) await call(`/repos/${repo}/issues/${number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [KIM_LABEL] }) });
  if (!v.kim.length && labels.includes(KIM_LABEL)) await call(`/repos/${repo}/issues/${number}/labels/${KIM_LABEL}`, { method: 'DELETE', missingOk: true });
  const waiting = v.waitingOnKim;
  if (waiting && !labels.includes(WAITING_LABEL)) await call(`/repos/${repo}/issues/${number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [WAITING_LABEL] }) });
  if (!waiting && labels.includes(WAITING_LABEL)) await call(`/repos/${repo}/issues/${number}/labels/${WAITING_LABEL}`, { method: 'DELETE', missingOk: true });
  const description = (v.ok ? `${v.lane}: may merge` : `${v.lane}: ${v.notes.at(-1) ?? 'waiting'}`).slice(0, 140);
  const state = v.ok ? 'success' : 'pending';
  // GitHub keeps at most 1,000 statuses per commit and context: post only a change.
  const last = (await call(`/repos/${repo}/commits/${pr.head.sha}/status?per_page=100`)).statuses.find((st) => st.context === CONTEXT);
  if (last?.state !== state || last?.description !== description) await call(`/repos/${repo}/statuses/${pr.head.sha}`, { method: 'POST', body: JSON.stringify({ state, context: CONTEXT, description }) });
  const summary = `### #${number}\n\nLane: **${v.lane}**. Review: ${v.reviewer ? `${v.reviewer}, ${v.reviewed ? 'approved the head' : 'not yet approved the head'}` : 'not needed'}. ${CONTEXT}: **${v.ok ? 'success' : 'pending'}**.\n\n${v.notes.map((n) => `- ${n}`).join('\n')}\n`;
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
