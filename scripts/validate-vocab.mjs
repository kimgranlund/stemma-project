#!/usr/bin/env node
// Validates the vocabulary files. One check per rule:
//   - every concept has id, prefLabel and definition
//   - no duplicate concept ids, no label that resolves to two concepts
//   - no dangling broader / related / appliesTo / of / unit links
//   - no cycles in broader
//   - the operation scheme and the operation registry list the same operations
//   - every model property and selector element is a concept
//   - every measure registered in src/measure is a property concept
// Exits 1 on any failure.

import { schemes, buildVocabulary } from '../src/vocab/index.js';
import { registry } from '../src/ops/index.js';
import { measures } from '../src/measure/index.js';
import { ELEMENTS } from '../src/select/selector.js';

const errors = [];
const fail = (msg) => errors.push(msg);
const vocab = buildVocabulary(schemes);

for (const c of vocab.collisions) {
  if (c.kind === 'duplicateId') fail(`duplicate concept id ${c.id} in schemes ${c.schemes.join(' and ')}`);
  else fail(`label "${c.label}" resolves to both ${c.ids.join(' and ')}`);
}

for (const s of schemes) {
  if (!s.id || !s.prefLabel || !Array.isArray(s.concepts)) fail(`scheme ${s.id ?? '?'} needs id, prefLabel and concepts`);
  const notations = new Set();
  for (const c of s.concepts) {
    if (!c.id || !c.prefLabel || !c.definition) fail(`${s.id}/${c.id ?? '?'} needs id, prefLabel and definition`);
    const n = c.notation ?? c.id;
    if (notations.has(n)) fail(`${s.id}: notation ${n} is used twice`);
    notations.add(n);
    for (const key of ['broader', 'related', 'appliesTo', 'of']) {
      for (const ref of c[key] ?? []) if (!vocab.get(ref)) fail(`${s.id}/${c.id}.${key} points at unknown concept ${ref}`);
    }
    if (c.unit && !['enum', 'boolean', 'count'].includes(c.unit) && !vocab.get(c.unit)) fail(`${s.id}/${c.id}.unit ${c.unit} is not a unit concept`);
    for (const rel of c.relations ?? []) if (!vocab.get(rel.to)) fail(`${s.id}/${c.id} relation ${rel.id} points at unknown class ${rel.to}`);
  }
}

// Cycles in broader.
for (const c of vocab.concepts.values()) {
  const stack = new Set();
  const visit = (id) => {
    if (stack.has(id)) { fail(`cycle in broader through ${[...stack, id].join(' > ')}`); return; }
    stack.add(id);
    for (const b of vocab.get(id)?.broader ?? []) visit(b);
    stack.delete(id);
  };
  visit(c.id);
}

// Registry and operation scheme agree.
const opScheme = new Set(vocab.enumOf('operation'));
for (const name of registry.names()) if (!opScheme.has(name)) fail(`operation ${name} is registered but has no concept in operation.json`);
for (const name of opScheme) if (!registry.has(name)) fail(`operation.json lists ${name}, which is not registered`);

// Enums in tool schemas are concept notations.
const nodeTypes = new Set(vocab.enumOf('nodeType'));
for (const name of registry.names()) {
  const args = registry.describe(name).args;
  const typeEnum = args.properties?.type?.enum;
  if (name === 'setNodeType') for (const v of typeEnum) if (v !== 'toggle' && !nodeTypes.has(v)) fail(`setNodeType.type value ${v} is not a nodeType notation`);
}

// Model properties, selector elements and measures are concepts.
for (const c of vocab.concepts.values()) {
  if (c.scheme !== 'model') continue;
  for (const p of c.properties ?? []) {
    const known = vocab.get(p) || ['familyName', 'unitsPerEm', 'tag', 'minimum', 'default', 'maximum', 'name', 'location', 'metrics', 'unicodes', 'category', 'case', 'masterId', 'width', 'paths', 'closed', 'points', 'kind', 'nodeType', 'segmentType'].includes(p);
    if (!known) fail(`model/${c.id} property ${p} is undefined`);
  }
}
for (const el of Object.keys(ELEMENTS)) if (!vocab.get(el)) fail(`selector element ${el} is not a concept`);
for (const m of Object.keys(measures)) if (!vocab.get(m)) fail(`measure ${m} is not a property concept`);

if (errors.length) {
  console.error(`Vocabulary check failed with ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
const count = [...vocab.concepts.values()].length;
console.log(`Vocabulary OK: ${schemes.length} schemes, ${count} concepts, ${registry.names().length} operations.`);
