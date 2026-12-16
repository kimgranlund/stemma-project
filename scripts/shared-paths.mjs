#!/usr/bin/env node
// Rule X9 (.claude/rules/entry-files.md): a change to a shared contract goes in
// its own small PR, so other threads can rebase on it. Prints, as a GitHub
// warning, a pull request that changes a shared contract and other code in the
// same diff. Tests, docs, evals and entry files may change alongside.
// Report only: it exits 0. Usage: node scripts/shared-paths.mjs <base-ref> [head-ref]

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The shared contracts: the core model, the vocabulary, the op registry and folder manifests. */
export const SHARED = [/^src\/core\//, /^src\/vocab\/schemes\//, /^src\/ops\/index\.js$/, /^src\/kernel\/index\.js$/, /^src\/[^/]+\/module\.json$/, /^src\/skills\/registry\.json$/, /^src\/surfaces\/(capabilities\.json|manifests\/)/];
/** What may change alongside a contract. */
const ALONGSIDE = [/^test\//, /^docs\//, /^evals\//, /(^|\/)(INDEX|CONTEXT|INSTRUCTIONS|README)\.md$/, /^(CLAUDE|AGENTS)\.md$/, /^\.claude\//, /^scripts\/lint\/baseline\.json$/];

/** { shared, other } for a list of changed paths. */
export function sharedReport(paths) {
  const alongside = (p) => ALONGSIDE.some((r) => r.test(p));
  const shared = paths.filter((p) => !alongside(p) && SHARED.some((r) => r.test(p)));
  const other = paths.filter((p) => !shared.includes(p) && !alongside(p));
  return { shared, other };
}

// Workflow-command text: %, CR and LF are escaped so a file name can't end the message early.
const escape = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [base, head = 'HEAD'] = process.argv.slice(2);
  if (!base) { console.error('usage: node scripts/shared-paths.mjs <base-ref> [head-ref]'); process.exit(2); }
  const paths = execFileSync('git', ['diff', '--name-only', '--no-renames', `${base}...${head}`], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const { shared, other } = sharedReport(paths);
  if (shared.length && other.length) {
    console.log(`::warning title=Shared contract changed with other code (X9)::${escape(`${shared.join(', ')} changed alongside ${other.slice(0, 8).join(', ')}${other.length > 8 ? ` and ${other.length - 8} more` : ''}. Consider landing the contract change first, in its own PR.`)}`);
  } else {
    console.log(shared.length ? `X9: only shared contracts changed (${shared.length} files).` : 'X9: no shared contract changed.');
  }
}
