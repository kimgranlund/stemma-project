#!/usr/bin/env node
// What the required status `check` says: that every job it is divided into succeeded (docs/design/code-rubric.md, 26 December
// 2026). A job that was skipped or cancelled did not, though GitHub counts a skipped required job as passed (the
// decision has the source).
// Exports `refused` (pure). Usage in CI: NEEDS='${{ toJSON(needs) }}' node scripts/ci-verdict.mjs exits 1 unless all succeeded.

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The jobs of .github/workflows/check.yml that `npm run check` is divided into. */
export const JOBS = ['unit', 'rest'];

/** What is wrong with the results of the jobs, one line each; none when every one succeeded. @param {string | undefined} json the workflow's `needs` context @returns {string[]} */
export function refused(json) {
  /** @type {any} */
  let needs;
  try { needs = JSON.parse(json ?? ''); } catch { return ['the results of the jobs could not be read']; }
  if (!needs || typeof needs !== 'object' || Array.isArray(needs)) return ['the results of the jobs could not be read'];
  return [...new Set([...JOBS, ...Object.keys(needs)])].flatMap((job) => {
    if (!JOBS.includes(job)) return [`${job}: is not one of the jobs scripts/ci-verdict.mjs knows`];
    const result = Object.hasOwn(needs, job) ? needs[job]?.result : undefined;
    return result === 'success' ? [] : [`${job}: ${result || 'has no result'}`];
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const no = refused(process.env.NEEDS);
  console.log(no.length ? no.join('\n') : `${JOBS.join(' and ')} succeeded`);
  process.exitCode = no.length ? 1 : 0;
}
