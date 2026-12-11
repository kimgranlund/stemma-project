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

import { readFileSync } from 'node:fs';
import { schemes } from '../src/vocab/index.js';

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
