#!/usr/bin/env node
// Validates the vocabulary files. One check per rule:
//   - every concept id is `scheme:kebab-id`, made from its scheme and its camelCase `code`
//   - every scheme and concept record has the right shape: known keys, right types
//     (so a typo such as "altLabels" fails instead of being ignored)
//   - no duplicate concept ids; within a scheme, no label that names two concepts
//     (across schemes a word may have one sense per scheme, chosen by context)
//   - every id resolves to its own concept, and no label repeats a plural the
//     resolver already finds from the singular
//   - no dangling broader / related / appliesTo / of / unit / param-unit links; no cycles
//   - every `test` parses as a selector predicate over registered measures
//   - every `default` has one typed shape { property?, op?, value, unit?, setting? },
//     agrees with its `test`, and a named setting exists with the same value
//   - treatments say what they apply to, and their params are typed
//   - match strings use a known format prefix
//   - the operation scheme and the registry list the same operations, with the same
//     effects and master scope; only `status: "planned"` operations may be unregistered
//   - every operation named in alwaysPropose is an operation concept
//   - tool enums are notations of a scheme
//   - every kb link names a concept in the prototype snapshot (test/fixtures/prototype/kb-ids.json)
//   - every model property, selector element and measure is a concept
// Exits 1 on any failure.

import { readFileSync } from 'node:fs';
import { files, buildVocabulary, normalizeLabel, idProblems } from '../src/vocab/index.js';
import { registry } from '../src/kernel/index.js';
import { measures } from '../src/measure/index.js';
import { ELEMENTS, parsePredicate, parseSelector } from '../src/select/selector.js';
import { DEFAULT_SETTINGS } from '../src/core/model.js';

const errors = [];
const fail = (msg) => errors.push(msg);
const vocab = buildVocabulary(files);
// Below, concepts are read with their code name as `id` and their stored id as `uid`;
// graph links are already code names.
const schemes = vocab.schemes;
for (const p of idProblems(files)) fail(p);

// ------------------------------------------------------------------ record shape

const str = (v) => typeof v === 'string' && v.length > 0;
const strList = (v) => Array.isArray(v) && v.every(str);
const bool = (v) => typeof v === 'boolean';
const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const SCHEME_KEYS = { id: str, prefLabel: str, definition: str, kind: (v) => ['controlledVocabulary', 'taxonomy', 'thesaurus', 'ontology'].includes(v), concepts: Array.isArray };
const CONCEPT_KEYS = {
  id: (v) => str(v) && /^[A-Za-z][A-Za-z0-9]*$/.test(v), uid: (v) => str(v) && /^[a-z][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/.test(v), prefLabel: str, altLabel: strList, hiddenLabel: strList,
  definition: str, scopeNote: str, notation: str, excludes: str,
  broader: strList, related: strList, appliesTo: strList, of: strList,
  exactMatch: strList, closeMatch: strList, kb: (v) => strList(v) && v.every((k) => /^[a-z][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/.test(k)),
  status: (v) => v === 'planned',
  // property
  unit: str, values: strList, stored: bool,
  // vague
  test: str, default: obj, override: str,
  // treatment
  params: obj,
  // model
  properties: strList, relations: (v) => Array.isArray(v) && v.every((r) => obj(r) && str(r.id) && str(r.to)),
  // operation
  namespace: str, masters: (v) => ['all', 'local'].includes(v),
  effects: (v) => obj(v) && ['structural', 'readOnly', 'destructive', 'idempotent'].every((k) => bool(v[k])) && Object.keys(v).length === 4,
};
const MATCH_PREFIXES = ['glyphs', 'ufo', 'svg', 'designspace', 'opentype'];
const DEFAULT_OPS = ['>=', '<=', '>', '<', '=', '+=', '-='];

for (const s of schemes) {
  for (const [k, check] of Object.entries(SCHEME_KEYS)) if (!check(s[k])) fail(`scheme ${s.id ?? '?'}: ${k} is missing or malformed`);
  for (const k of Object.keys(s)) if (!SCHEME_KEYS[k]) fail(`scheme ${s.id}: unknown key ${k}`);
  const notations = new Set();
  for (const c of s.concepts) {
    const at = `${s.id}/${c.id ?? '?'}`;
    for (const k of ['id', 'prefLabel', 'definition']) if (c[k] == null) fail(`${at} needs ${k}`);
    for (const [k, v] of Object.entries(c)) {
      if (!CONCEPT_KEYS[k]) fail(`${at}: unknown key ${k}`);
      else if (!CONCEPT_KEYS[k](v)) fail(`${at}: ${k} is malformed`);
    }
    const n = c.notation ?? c.id;
    if (notations.has(n)) fail(`${s.id}: notation ${n} is used twice`);
    notations.add(n);
    for (const key of ['broader', 'related', 'appliesTo', 'of']) {
      for (const ref of c[key] ?? []) if (!vocab.get(ref)) fail(`${at}.${key} points at unknown concept ${ref}`);
    }
    if (c.unit && !isUnit(c.unit)) fail(`${at}.unit ${c.unit} is not a unit concept`);
    for (const rel of c.relations ?? []) if (!vocab.get(rel.to)) fail(`${at} relation ${rel.id} points at unknown class ${rel.to}`);
    for (const m of [...(c.exactMatch ?? []), ...(c.closeMatch ?? [])]) {
      if (!MATCH_PREFIXES.includes(m.split(':')[0])) fail(`${at}: match "${m}" needs a known prefix (${MATCH_PREFIXES.join(', ')})`);
    }
    if (c.test) checkTest(at, c.test);
    if (c.default) checkDefault(at, c);
    if (c.params) checkParams(at, c.params);
  }
}

function isUnit(u) {
  return ['enum', 'boolean', 'count'].includes(u) || vocab.get(u)?.scheme === 'unit';
}

function checkTest(at, test) {
  for (const part of test.split(',')) {
    try {
      const p = parsePredicate(part);
      if (p.prop && !measures[p.prop]) fail(`${at}.test ${part} compares ${p.prop}, which has no measure`);
    } catch (e) { fail(`${at}.test "${part}" does not parse: ${e.message}`); }
  }
}

function checkDefault(at, c) {
  const d = c.default;
  for (const k of Object.keys(d)) if (!['property', 'op', 'value', 'unit', 'setting'].includes(k)) fail(`${at}.default: unknown key ${k}`);
  if (d.value === undefined) fail(`${at}.default needs a value`);
  if (d.property && vocab.get(d.property)?.scheme !== 'property') fail(`${at}.default.property ${d.property} is not a property concept`);
  if (d.property && !DEFAULT_OPS.includes(d.op)) fail(`${at}.default.op must be one of ${DEFAULT_OPS.join(' ')}`);
  if (d.unit && !isUnit(d.unit)) fail(`${at}.default.unit ${d.unit} is not a unit concept`);
  if (d.setting) {
    const v = DEFAULT_SETTINGS.font[d.setting];
    if (v === undefined) fail(`${at}.default.setting ${d.setting} is not a font setting`);
    else if (v !== d.value) fail(`${at}.default.value ${d.value} disagrees with the ${d.setting} setting (${v})`);
  }
  if (c.test && d.property && c.test !== `${d.property}${d.op}${d.value}`) fail(`${at}: test "${c.test}" disagrees with default ${d.property}${d.op}${d.value}`);
  if (typeof d.value === 'string' && d.value.includes('glyphs(')) {
    try { parseSelector(`${d.value} >> node`); } catch (e) { fail(`${at}.default "${d.value}" is not a scope: ${e.message}`); }
  }
}

function checkParams(at, params) {
  for (const [name, p] of Object.entries(params)) {
    if (!obj(p)) { fail(`${at}.params.${name} must be an object`); continue; }
    for (const k of Object.keys(p)) if (!['unit', 'enum', 'default'].includes(k)) fail(`${at}.params.${name}: unknown key ${k}`);
    if (!p.unit === !p.enum) fail(`${at}.params.${name} needs exactly one of unit or enum`);
    if (p.unit && !isUnit(p.unit)) fail(`${at}.params.${name}.unit ${p.unit} is not a unit concept`);
    if (p.enum && !p.enum.includes(p.default)) fail(`${at}.params.${name}.default ${p.default} is not one of ${p.enum.join(', ')}`);
    // A length may leave its default out when the treatment derives it (an inline's end wall matches its side walls).
    if (p.unit && 'default' in p && typeof p.default !== 'number' && !/^\d*\.?\d+(stem|%em)$/.test(String(p.default))) fail(`${at}.params.${name}.default ${p.default} is neither a number nor a stem- or em-relative length`);
  }
}

// ------------------------------------------------------------------ labels and senses

for (const c of vocab.collisions) {
  if (c.kind === 'duplicateId') fail(`duplicate concept id ${c.id} in schemes ${c.schemes.join(' and ')}`);
  else fail(`label "${c.label}" names both ${c.ids.join(' and ')} in the ${c.scheme} scheme`);
}
for (const c of vocab.concepts.values()) {
  if (vocab.resolve(c.id, { log: false }) !== c.id) fail(`id ${c.id} does not resolve to itself`);
  const own = new Set([c.prefLabel, ...c.altLabel].map(normalizeLabel));
  for (const l of c.altLabel) {
    const key = normalizeLabel(l);
    const stem = key.split(' ').map((w) => w.replace(/(ch|sh|x|s)es$/, '$1').replace(/ies$/, 'y').replace(/([^s])s$/, '$1')).join(' ');
    if (stem !== key && own.has(stem)) fail(`${c.scheme}/${c.id}: altLabel "${l}" is a plural the resolver already finds from "${stem}"`);
  }
}

// ------------------------------------------------------------------ taxonomy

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

// Treatments say what they apply to.
for (const c of vocab.concepts.values()) {
  if (c.scheme === 'treatment' && !c.appliesTo?.length) fail(`treatment/${c.id} needs appliesTo`);
}

// ------------------------------------------------------------------ code agrees with data

const opConcepts = vocab.schemes.find((s) => s.id === 'operation').concepts;
for (const name of registry.names()) if (!opConcepts.some((c) => c.id === name)) fail(`operation ${name} is registered but has no concept in operation.json`);
for (const c of opConcepts) {
  if (!registry.has(c.id)) {
    if (c.status !== 'planned') fail(`operation.json lists ${c.id}, which is not registered (mark it "status": "planned" until it is)`);
    continue;
  }
  if (c.status === 'planned') fail(`operation ${c.id} is registered but still marked planned`);
  const d = registry.describe(c.id);
  if (c.namespace !== d.namespace) fail(`operation ${c.id}: namespace ${c.namespace} in operation.json, ${d.namespace} in the registry`);
  if (c.masters !== d.masters) fail(`operation ${c.id}: masters ${c.masters} in operation.json, ${d.masters} in the registry`);
  for (const k of Object.keys(d.effects ?? {})) if (c.effects?.[k] !== d.effects[k]) fail(`operation ${c.id}: effects.${k} is ${c.effects?.[k]} in operation.json, ${d.effects[k]} in the registry`);
}
for (const name of DEFAULT_SETTINGS.agent.alwaysPropose) if (vocab.get(name)?.scheme !== 'operation') fail(`alwaysPropose names ${name}, which is not an operation concept`);

// Enums in tool schemas are concept notations. Each enum argument maps to its scheme.
const ENUM_ARGS = { 'setNodeType.type': { scheme: 'nodeType', extra: ['toggle'] } };
for (const name of registry.names()) {
  const props = registry.describe(name).args?.properties ?? {};
  for (const [arg, schema] of Object.entries(props)) {
    const rule = ENUM_ARGS[`${name}.${arg}`];
    if (!rule) continue;
    const allowed = new Set([...vocab.enumOf(rule.scheme), ...rule.extra]);
    for (const v of schema.enum ?? []) if (!allowed.has(v)) fail(`${name}.${arg} value ${v} is not a ${rule.scheme} notation`);
  }
}

// Model properties, selector elements and measures are concepts. A model property
// may be a concept id or a label of a property concept ("width" is advanceWidth);
// the few structural fields below are not vocabulary.
const STRUCTURAL = ['familyName', 'tag', 'minimum', 'default', 'maximum', 'name', 'location', 'metrics', 'unicodes', 'category', 'case', 'masterId', 'paths', 'closed', 'points', 'kind', 'nodeType', 'segmentType'];
for (const c of vocab.concepts.values()) {
  if (c.scheme !== 'model') continue;
  for (const p of c.properties ?? []) {
    if (vocab.get(p) || vocab.resolve(p, { log: false, expect: 'property' }) || STRUCTURAL.includes(p)) continue;
    fail(`model/${c.id} property ${p} is undefined`);
  }
}
for (const el of Object.keys(ELEMENTS)) if (!vocab.get(el)) fail(`selector element ${el} is not a concept`);
for (const m of Object.keys(measures)) if (vocab.get(m)?.scheme !== 'property') fail(`measure ${m} is not a property concept`);
for (const c of vocab.concepts.values()) {
  if (c.scheme === 'property' && measures[c.id] && c.status === 'planned') fail(`property ${c.id} has a measure but is still marked planned`);
}

// kb links point into the sourced ontology of kimgranlund/stemma-prototype. The snapshot
// is regenerated by scripts/export-prototype-fixtures.py; a link it does not hold is a typo
// or a concept the prototype has since renamed.
const kbSnapshot = JSON.parse(readFileSync(new URL('../test/fixtures/prototype/kb-ids.json', import.meta.url), 'utf8'));
const kbIds = new Set(Object.values(kbSnapshot.schemes).flat());
for (const s of schemes) for (const c of s.concepts) {
  for (const k of c.kb ?? []) if (!kbIds.has(k)) fail(`${s.id}/${c.id} kb ${k} is not in the prototype snapshot (${kbSnapshot.source.commit.slice(0, 7)})`);
}

if (errors.length) {
  console.error(`Vocabulary check failed with ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
const count = [...vocab.concepts.values()].length;
const words = new Set();
for (const c of vocab.concepts.values()) for (const l of [c.prefLabel, ...c.altLabel]) words.add(normalizeLabel(l));
const multi = [...words].filter((w) => vocab.senses(w).length > 1);
console.log(`Vocabulary OK: ${schemes.length} schemes, ${count} concepts, ${registry.names().length} operations; ${multi.length} words with more than one sense (${multi.join(', ')}).`);
