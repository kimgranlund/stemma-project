// Audit the sealed phrases-v1/ benchmark (#819) before any mapper runs. Evaluation only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { canonicalJSON } from '../../src/core/digest.js';
import { buildCollection, checkObservations, checkReferencePhrase, checkReferenceRequest } from '../../src/reference/index.js';
import { normalizeLabel, vocab } from '../../src/vocab/index.js';
import { digest, fixtureContext, vocabularyVersion } from './phrases-v1/fixture.mjs';
import { observations } from './phrases-v1/readings.mjs';
import { scan } from './phrases-v1/scan.mjs';

const categories = ['intent', 'composition', 'position', 'scope', 'absence', 'comparison'];
const read = path => readFile(new URL('./phrases-v1/' + path, import.meta.url), 'utf8');
const lines = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

export async function loadSuite() {
  const suite = {};
  for (const file of ['observations', 'phrases', 'keys', 'split']) {
    const text = await read(file + '.jsonl');
    suite[file] = text.trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(text, lines(suite[file]), file + ' formatting changed');
  }
  return suite;
}

function index(rows, name, ids) {
  assert.equal(rows.length, 48, name + ' size');
  const map = new Map(rows.map(row => [row.id, row]));
  assert.equal(map.size, 48, 'duplicate ' + name + ' id');
  if (ids) assert.deepEqual(new Set(map.keys()), new Set(ids), name + ' id mismatch');
  return map;
}

function splitCheck(phrases, keys, split) {
  const byCluster = new Map(), byMeaning = new Map(), byText = new Map();
  for (const { id, split: side, cluster, group } of split) {
    assert.ok(['dev', 'holdout'].includes(side) && categories.includes(group) && cluster, 'invalid split');
    const { request } = keys.get(id);
    // Match equivalent outcomes even if a cluster was renamed. Ignore clarification offsets.
    const { span, ...meaning } = request;
    const semantic = canonicalJSON(meaning);
    for (const [map, key] of [[byCluster, cluster], [byMeaning, semantic], [byText, normalizeLabel(phrases.get(id).phrase)]]) {
      if (map.has(key)) assert.equal(map.get(key), side, 'paraphrase crosses split at ' + id);
      map.set(key, side);
    }
  }
  for (const category of categories) {
    const group = split.filter(row => row.group === category);
    assert.equal(group.length, 8, category);
    for (const side of ['dev', 'holdout']) assert.ok(group.some(row => row.split === side), category + ' missing from ' + side);
  }
  assert.equal(split.filter(row => row.split === 'holdout').length, 16);
  return byCluster.size;
}

const unresolved = { scope: 'and', sense: 'Inline', attachment: 'Curl' };

export function checkSuite(suite) {
  const rows = suite.observations;
  assert.equal(rows.length, 64);
  assert.deepEqual(checkObservations(rows, fixtureContext()), []);
  const phrases = index(suite.phrases, 'phrase');
  const keys = index(suite.keys, 'key', phrases.keys());
  index(suite.split, 'split', phrases.keys());
  const clusters = splitCheck(phrases, keys, suite.split);
  const originals = new Set();
  for (const { id, phrase } of phrases.values()) {
    checkReferencePhrase(phrase);
    assert.ok(!originals.has(phrase), 'duplicate phrase');
    originals.add(phrase);
    const { request, allowed } = keys.get(id);
    checkReferenceRequest(request, vocab);
    if (request.intent === 'clarify') {
      assert.ok(request.span[1] <= phrase.length && unresolved[request.reason]);
      assert.equal(phrase.slice(...request.span), unresolved[request.reason], 'clarification span');
    }
    for (const group of allowed) for (const { occurrence, witnesses } of group) {
      const row = rows.find(r => r.id === occurrence);
      assert.ok(row, 'unknown occurrence');
      for (const [part] of witnesses) assert.ok(part === null || row.parts.some(p => p.id === part), 'dangling part');
    }
    assert.deepEqual(allowed, scan(rows, request), 'evidence or witness order changed at ' + id);
  }
  return { clusters, observations: rows.length, phrases: phrases.size };
}

export async function fingerprints(suite) {
  const spec = await read('../../../docs/design/numeral-grammar.md');
  const grammar = spec.slice(spec.indexOf('## What a phrase can mean'), spec.indexOf('## Validated wire formats'));
  const { pins } = fixtureContext();
  return {
    version: 1, grammar: digest(grammar), vocabulary: vocabularyVersion, sources: digest(canonicalJSON([...pins])),
    ...Object.fromEntries(Object.entries(suite).map(([name, rows]) => [name, digest(lines(rows))])),
  };
}

export async function audit(suite = null) {
  suite ??= await loadSuite();
  const counts = checkSuite(suite);
  const hashes = await fingerprints(suite);
  const pins = JSON.parse(await read('pins.json'));
  for (const [field, value] of Object.entries(hashes)) assert.equal(value, pins[field], field + ' digest changed');
  assert.equal(lines(suite.observations), lines(observations()), 'ledger and committed rows disagree');
  const { pin } = await buildCollection({ id: 'phrase-suite', version: '1', observations: suite.observations }, fixtureContext());
  assert.equal(pin.digest, pins.collection, 'collection digest changed');
  return { counts, ...hashes, collection: pin.digest };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) console.log(await audit());
