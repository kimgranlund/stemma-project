#!/usr/bin/env node
// Whether a change can alter what a browser shows, so that the Check workflow's two browser jobs, timing and guide, run only
// then (docs/design/code-rubric.md, 24 December 2026). Documentation, evals, unit tests and the rules cannot. Anything this
// does not know, and any file that is removed or moved, counts as the app, so a doubt runs the jobs.
// Exports `changesApp` (pure). Usage in CI: node scripts/ci-scope.mjs <base-ref> >> "$GITHUB_OUTPUT" prints app=true or app=false.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** What no browser job loads. The chat's prompt and skills are Markdown too, and are the app. */
const NOT_APP = [/^docs\//, /^evals\//, /^\.claude\//, /^test\/[^/]+\.test\.js$/, /^[^/]+\.md$/, /^(?!gateway\/|design-system\/)(.*\/)?(INDEX|CONTEXT|INSTRUCTIONS)\.md$/];

/** @param {string} nameStatus the output of git diff --name-status -z --no-renames @returns {boolean} */
export function changesApp(nameStatus) {
  const parts = nameStatus.split('\0').filter(Boolean);
  if (!parts.length || parts.length % 2) return true;
  for (let i = 0; i < parts.length; i += 2) if (!['A', 'M'].includes(parts[i]) || !NOT_APP.some((r) => r.test(parts[i + 1]))) return true;
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let app = true;
  try { app = changesApp(execFileSync('git', ['diff', '--name-status', '-z', '--no-renames', process.argv[2], 'HEAD'], { encoding: 'utf8' })); } catch (err) { console.error(`ci-scope: ${/** @type {Error} */ (err).message}; the browser jobs run.`); }
  console.log(`app=${app}`);
}
