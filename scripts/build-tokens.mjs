#!/usr/bin/env node
// Writes src/tokens.css, the UI's length tokens, from the table in src/ui/uiGeometry.js (their one home,
// docs/design/ui-geometry.md). The file is committed, so the page links it as it is: not a build step.
//
//   node scripts/build-tokens.mjs          write it
//   node scripts/build-tokens.mjs --check  fail if it is stale or an identity of the system breaks (npm run validate)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokensCss, lengthsAt, identityProblems } from '../src/ui/uiGeometry.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const path = join(root, 'src', 'tokens.css');
const check = process.argv.includes('--check');

const problems = identityProblems(lengthsAt()).map((p) => `identity: ${p}`);
const text = tokensCss();
const now = existsSync(path) ? readFileSync(path, 'utf8') : null;
if (now !== text) {
  if (check) problems.push(`${now === null ? 'missing' : 'stale'} src/tokens.css: run node scripts/build-tokens.mjs`);
  else writeFileSync(path, text);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
