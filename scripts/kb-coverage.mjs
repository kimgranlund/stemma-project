#!/usr/bin/env node
// Which of our operations link to an operation concept in the prototype's sourced
// ontology (kimgranlund/stemma-prototype), and which prototype operations nothing here
// implements yet. Reads the `kb` field of src/vocab/schemes/operation.json and the
// snapshot in test/fixtures/prototype/operations.json.
//
//   npm run kb-coverage            a table, both directions
//   npm run kb-coverage -- --json  the same as JSON
//
// A kb link on an operation means our operation does that concept's job, the same or
// narrower, so the concept's contract applies to it (test/contracts.test.js checks it).
//
// It warns, never fails, when a sibling checkout ../stemma-prototype has moved past the
// snapshot's commit, so a stale snapshot is seen (issue #420); refresh it with
// scripts/export-prototype-fixtures.py.

import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { schemes } from '../src/vocab/index.js';

/**
 * How a prototype checkout stands against the snapshot's commit: 'absent' (no git checkout there),
 * 'current' (its HEAD is the commit), 'newer' (the commit is an ancestor of HEAD), 'diverged' (it is not),
 * or 'unknown' (the checkout does not have the commit, as in a shallow clone).
 * @param {string} dir @param {string} commit @returns {{ state: 'absent' | 'current' | 'newer' | 'diverged' | 'unknown', head?: string }}
 */
export function snapshotState(dir, commit) {
  if (!existsSync(join(dir, '.git'))) return { state: 'absent' };
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  const head = git('rev-parse', 'HEAD').stdout.trim();
  if (!head) return { state: 'absent' };
  if (head === commit) return { state: 'current', head };
  if (git('cat-file', '-e', `${commit}^{commit}`).status !== 0) return { state: 'unknown', head };
  return { state: git('merge-base', '--is-ancestor', commit, head).status === 0 ? 'newer' : 'diverged', head };
}

/** The warning for a state, or null. @param {ReturnType<typeof snapshotState>} r @param {string} commit */
export function snapshotWarning(r, commit) {
  const at = (c) => c.slice(0, 7);
  if (r.state === 'newer') return `warning: ../stemma-prototype is at ${at(r.head ?? '')}, newer than the snapshot's ${at(commit)}; kb ids are checked against the snapshot only. Refresh it with scripts/export-prototype-fixtures.py.`;
  if (r.state === 'diverged') return `warning: ../stemma-prototype is at ${at(r.head ?? '')}, which does not contain the snapshot's ${at(commit)}; the snapshot may not match it.`;
  if (r.state === 'unknown') return `note: cannot tell whether ../stemma-prototype (${at(r.head ?? '')}) is newer than the snapshot's ${at(commit)}: the checkout does not have that commit (a shallow clone?).`;
  return null;
}

// Run as a script, through any path or symlink; imported (by a test), it only exports.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();

function main() {
  const snap = JSON.parse(readFileSync(new URL('../test/fixtures/prototype/operations.json', import.meta.url), 'utf8'));
  const ours = schemes.find((s) => s.id === 'operation').concepts;
  const linked = new Map(); // prototype id -> our ids
  for (const c of ours) for (const k of c.kb ?? []) {
    if (!linked.has(k)) linked.set(k, []);
    linked.get(k).push(c.id);
  }
  const result = {
    source: snap.source.commit.slice(0, 7),
    ours: ours.map((c) => ({ id: c.id, kb: c.kb ?? [], planned: c.status === 'planned' })),
    prototype: snap.operations.map((o) => ({ id: o.id, implementedBy: linked.get(o.id) ?? [], hasContract: !!o.contract })),
  };

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const withKb = result.ours.filter((o) => o.kb.length);
    console.log(`Prototype snapshot ${result.source}: ${withKb.length} of ${result.ours.length} operations link to the knowledge base.\n`);
    for (const o of result.ours) console.log(`  ${o.id.padEnd(22)} ${o.kb.join(', ') || '-'}${o.planned ? '  (planned)' : ''}`);
    const done = result.prototype.filter((p) => p.implementedBy.length);
    console.log(`\n${done.length} of ${result.prototype.length} prototype operations are implemented here. Not yet:`);
    for (const p of result.prototype) if (!p.implementedBy.length) console.log(`  ${p.id}`);
  }
  const warning = snapshotWarning(snapshotState(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'stemma-prototype'), snap.source.commit), snap.source.commit);
  if (warning) console.error(`\n${warning}`);
}
