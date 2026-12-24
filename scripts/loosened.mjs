#!/usr/bin/env node
// Which limits a pull request loosens: a time limit of a test or a browser smoke, an eval case, the list of recorded runs that
// may drift, or the lint baseline. The guard asks for Kim's label on such a pull request (scripts/pr-guard.mjs; Kim, 24
// December 2026, docs/design/delivery.md), since the one who builds a change must not be the one who lowers what judges it.
// It compares whole files at the base and the head. Whether a changed line is looser cannot be told for certain from its
// text, so one that is gone or reads otherwise counts, a tighter one too; a new line, case or test does not, so an early
// return or a comment around old code is left to the review. Caps on length, such as the glossary's, are not covered.
// Exports `loosened` (pure) and `JUDGES`, the files it reads.
// Usage: node scripts/loosened.mjs [<base-ref>] prints what the checked-out commit loosens against its merge base with origin/main or that ref.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** A line that holds something to a limit, or sets one. */
const LIMIT = /\b[A-Z]*_MS\b|\b\w+Ms\b|\bslow\(|\btolerance \?\?|\bassert(?:\.ok)?\([^;]*? [<>]=? |\b(?:ms|\w+\.(?:ms|frame|render|move)) *[<>]=? *\d/;
/** What leaves a test out of a run. */
const SKIPS = /\bskip: *(?!false)|\btodo: *(?!false)|\b(?:test|it|describe)\.(?:skip|todo|only)\(|\bt\.(?:skip|todo)\(/;
/** The lines of code, without comments, blank lines and imports. @param {string} text */
const codeLines = (text) => text.split('\n').map((l) => l.trim().replace(/\s+/g, ' ')).filter((l) => l && !/^(\/\/|\*|\/\*|import |const \{ [^}]* \} = (await import|require)\()/.test(l));

/** The entries of one list that are not in another, each counted as often as it is there. @param {string[]} list @param {string[]} other */
function missingFrom(list, other) {
  const left = [...other];
  return list.filter((x) => { const i = left.indexOf(x); if (i >= 0) left.splice(i, 1); return i < 0; });
}

/** Compare the lines that `counts` takes; a test that is skipped now counts in every file. @param {(line: string) => boolean} counts @param {string} one @param {string} many */
const lines = (counts, one, many) => (/** @type {string} */ base, /** @type {string} */ head) => {
  const [was, now] = [base, head].map(codeLines), gone = missingFrom(was.filter(counts), now.filter(counts)).length;
  if (gone) return `changes ${gone === 1 ? one : `${gone} ${many}`}`;
  return missingFrom(now.filter((l) => SKIPS.test(l)), was.filter((l) => SKIPS.test(l))).length ? 'skips a test' : null;
};
/** A file that does nothing but judge: any line of its code. */
const judge = lines(() => true, 'a line that judges a time', 'lines that judge a time');
/** A file that does more: the lines that hold something to a limit. */
const limits = lines((l) => LIMIT.test(l), 'a limit', 'limits');

/** @param {string} base @param {string} head @returns {string | null} */
function cases(base, head) {
  const [was, now] = [base, head].map((t) => JSON.parse(t)), key = (/** @type {any} */ c) => JSON.stringify(c);
  // description and fields say in words what a case may hold.
  const { cases: a, description: d1, fields: f1, ...rest } = was, { cases: b, description: d2, fields: f2, ...restNow } = now;
  const gone = missingFrom(a.map(key), b.map(key)).length;
  if (gone) return `changes ${gone} eval case${gone === 1 ? '' : 's'}`;
  return key(rest) === key(restNow) ? null : 'changes what every eval case starts from';
}

/** @param {string} base @param {string} head @returns {string | null} */
function drift(base, head) {
  const [was, now] = [base, head].map((t) => JSON.parse(t).drift.map((/** @type {any} */ e) => `${e.run} ${e.id}`));
  const more = missingFrom(now, was).length;
  return more ? `lets ${more} more recorded run${more === 1 ? '' : 's'} drift` : null;
}

/** @param {string} base @param {string} head @returns {string | null} */
function baseline(base, head) {
  const [was, now] = [base, head].map((t) => JSON.parse(t));
  const more = Object.entries(now).flatMap(([check, known]) => Object.entries(known).filter(([k, n]) => n > (Object.hasOwn(was[check] ?? {}, k) ? was[check][k] : 0)).map(() => check));
  return more.length ? `lets ${more.length} more violation${more.length === 1 ? '' : 's'} through lint (${[...new Set(more)].join(', ')})` : null;
}

/** The files that judge a change by a limit, each with what compares two versions of it. @type {Record<string, (base: string, head: string) => string | null>} */
export const JUDGES = {
  'test/budget.test.js': judge, 'scripts/test.mjs': judge, 'scripts/timing-smokes.mjs': judge,
  'scripts/browser-smoke.cjs': judge, 'scripts/perf-smoke.cjs': judge, 'scripts/smoke-frames.cjs': judge,
  'test/splitCanvas.test.js': limits, 'test/fontImport.test.js': limits, 'test/move-speed.test.js': limits, 'test/openFont.test.js': limits, 'test/presence.test.js': limits,
  'evals/run.mjs': limits, // the tolerance of a case that names none
  'evals/geometric.json': cases, 'evals/agent.json': cases, 'evals/agent-hard.json': cases, 'evals/replay-drift.json': drift,
  'scripts/lint/baseline.json': baseline,
};

/**
 * What a change to one file loosens, in words, or null. A judging file that is gone, moved or cannot be read counts, so it fails closed.
 * @param {string} path as at the base @param {string | null} base its text at the merge base @param {string | null} head its text at the head
 * @returns {string | null}
 */
export function loosened(path, base, head) {
  if (!Object.hasOwn(JUDGES, path)) return null;
  if (base === null || head === null) return 'is gone or could not be read';
  try { return JUDGES[path](base, head); } catch { return 'could not be read'; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  const ref = process.argv[2] ?? 'origin/main';
  let base = '';
  try { base = git('merge-base', ref, 'HEAD').trim(); } catch { console.error(`loosened: git finds no commit that ${ref} and HEAD share. Name a branch or commit that is here, such as origin/main after git fetch.`); process.exit(2); }
  const at = (/** @type {string} */ ref, /** @type {string} */ path) => { try { return git('show', `${ref}:${path}`); } catch { return null; } };
  const found = Object.keys(JUDGES).filter((p) => at(base, p) !== null).flatMap((p) => { const what = loosened(p, at(base, p), at('HEAD', p)); return what ? [`${p} ${what}`] : []; });
  console.log(found.length ? `Kim merges this one:\n${found.map((f) => `  ${f}`).join('\n')}` : 'No limit is loosened.');
}
