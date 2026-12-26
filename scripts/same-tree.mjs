#!/usr/bin/env node
// Whether the files a merge put on main are the very ones its pull request's `check` tested, so that main need not test them
// again (docs/design/code-rubric.md, 26 December 2026). It reads GitHub's own data and trusts no record a pull request wrote.
//
// Why it holds: the merge is one commit C on its parent P, and H is the last head of its pull request. When P is an ancestor of
// H, then so was main whenever `check` ran, since main only moves forward. GitHub tests a pull request merged with main, and
// merging H with its own ancestor gives H's files. So H's files were tested, and when C has the same ones, C was.
//
// Exports `doubts` (pure). Usage in CI, on a push: node scripts/same-tree.mjs >> "$GITHUB_OUTPUT" prints tested=true or tested=false.
// Any doubt, any error and any missing answer is tested=false, and everything runs.

import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The job whose success counts, and the app that runs it: GitHub Actions. */
const CHECK = 'check', APP = 'github-actions';

/**
 * @typedef {object} Facts what GitHub and git say about a push
 * @property {string} event the event's name
 * @property {string} ref
 * @property {string} repo owner/name
 * @property {any} push the push event
 * @property {any} commit the commit C: sha, tree.sha, parents
 * @property {any[]} pulls the pull requests of C
 * @property {any[]} events the events of its pull request
 * @property {any} head the commit H: sha, tree.sha
 * @property {any} compare P compared with H
 * @property {{ total_count: number, check_runs: any[] }} checks every run of `check` on H
 * @property {string | null} version Stemma's version at C, and the one at P
 * @property {string | null} versionBefore
 */

/** Why the files of a push may not have been tested, one line each; none when they were. @param {Partial<Facts>} facts @returns {string[]} */
export function doubts(facts) {
  const { event, ref, repo, push, commit, pulls, events, head, compare, checks, version, versionBefore } = facts;
  /** @type {string[]} */
  const no = [];
  const want = (/** @type {unknown} */ ok, /** @type {string} */ why) => { if (ok !== true) no.push(why); };
  const sha = (/** @type {unknown} */ s) => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
  try {
    want(event === 'push' && ref === 'refs/heads/main', 'it is not a push to main');
    want(push.forced === false && push.created === false && push.deleted === false, 'the push did not only add to main');
    const [parent] = commit.parents;
    want(sha(commit.sha) && commit.sha === push.after && commit.parents.length === 1 && sha(parent.sha) && parent.sha === push.before, 'the push is not one commit on the main before it');
    const [pull] = /** @type {any[]} */ (pulls);
    want(pulls?.length === 1 && !!pull.merged_at && pull.merge_commit_sha === commit.sha, 'the commit is not the merge of one pull request');
    want(pull.base.ref === 'main' && pull.base.repo.full_name === repo && pull.head.repo.full_name === repo, 'its pull request is not from a branch of this repository into main');
    want(Array.isArray(events) && events.length < 100 && events.some((e) => e.event === 'merged') && !events.some((e) => /base_(ref_)?change/.test(e.event)), 'the base of its pull request was changed, or its events could not be read');
    want(sha(head.sha) && head.sha === pull.head.sha, 'the head of its pull request could not be read');
    want(compare.status === 'ahead' && compare.behind_by === 0 && compare.merge_base_commit.sha === parent.sha, 'the branch did not hold the main it was merged onto');
    want(sha(head.tree.sha) && head.tree.sha === commit.tree.sha, 'the merge has other files than the branch');
    const runs = /** @type {any[]} */ (checks?.check_runs).filter((r) => r.name === CHECK);
    want(checks?.check_runs.length === checks?.total_count, 'not every run of the check could be read');
    want(runs.some((r) => r.app.slug === APP) && runs.every((r) => r.status === 'completed' && r.conclusion === 'success' && r.head_sha === head.sha), `not every \`${CHECK}\` on the branch succeeded`);
    want(typeof version === 'string' && version === versionBefore, 'it changes the version, and a release is always checked');
  } catch { no.push('GitHub did not answer in full'); }
  return no;
}

/** Ask GitHub for what `doubts` needs. @returns {Promise<Partial<Facts>>} */
async function facts() {
  const env = process.env, repo = env.GITHUB_REPOSITORY ?? '', push = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8'));
  const get = async (/** @type {string} */ path) => {
    const r = await fetch(`${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${repo}/${path}`, { headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${env.GITHUB_TOKEN}` }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`${path}: GitHub answered ${r.status}`);
    return r.json();
  };
  const version = (/** @type {string} */ ref) => JSON.parse(execFileSync('git', ['show', `${ref}:package.json`], { encoding: 'utf8' })).version ?? null;
  const commit = await get(`git/commits/${push.after}`), pulls = await get(`commits/${push.after}/pulls?per_page=100`);
  const at = pulls[0]?.head.sha, [events, head, compare, checks] = await Promise.all([
    get(`issues/${pulls[0]?.number}/events?per_page=100`), get(`git/commits/${at}`), get(`compare/${commit.parents[0]?.sha}...${at}`),
    get(`commits/${at}/check-runs?check_name=${CHECK}&filter=all&per_page=100`),
  ]);
  return { event: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, repo, push, commit, pulls, events, head, compare, checks, version: version(push.after), versionBefore: version(push.before) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let no = ['it could not be asked'];
  try { no = doubts(await facts()); } catch (err) { no = [/** @type {Error} */ (err).message]; }
  console.error(no.length ? `same-tree: everything runs, because ${no.join('; ')}.` : 'same-tree: the pull request\'s check tested these very files, so they are not tested again.');
  console.log(`tested=${no.length === 0}`);
}
