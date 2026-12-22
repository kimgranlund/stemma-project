// Offline integrated evaluation of phrases-v1 (#823). Run explicitly on a frozen candidate.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { mapNumeralPhrase, NUMERAL_GRAMMAR } from '../../src/agent/numeralPhrase.js';
import { canonicalJSON } from '../../src/core/digest.js';
import { audit, loadSuite } from './phrase-benchmark.mjs';
import { controls } from './phrase-controls.mjs';
import { withWorker } from './phrase-host.mjs';
import { bytes, pages } from './phrase-proof.mjs';
import { digest } from './phrases-v1/fixture.mjs';

const read = file => readFile(new URL(file, import.meta.url));
const root = new URL('../../', import.meta.url);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
assert.equal(git('status', '--porcelain'), '', 'Commit the evaluation candidate before scoring.');
// The audit independently reconstructs each observation and allowed group.
// Reject changes to both the answer key and its expected digest.
const seal = digest(await read('phrases-v1/pins.json'));
assert.equal(seal, 'sha256:1c47202fad45345ece584690b8af7258cd3c29e0dc0e0bda89a7d9b9a1ab12e2');
const suite = await loadSuite();
const pins = await audit(suite);
const rows = suite.observations;
const rules = {};
for (const file of ['agent/numeralPhrase', 'agent/evidenceProjection', 'agent/evidencePages',
  'reference/bindPredicates', 'reference/search', 'reference/referenceRequest', 'reference/referenceAnswer']) {
  rules[file] = digest(await read('../../src/' + file + '.js'));
}
const report = { revision, node: process.version, grammar: NUMERAL_GRAMMAR, seal, pins, rules, runs: [], failures: [] };

function phraseBoundary() {
  const n = 'Find 2 with ' + 'é'.repeat(250);
  assert.equal(Buffer.byteLength(n), 512);
  assert.equal(mapNumeralPhrase(n).intent, 'clarify');
  assert.throws(() => mapNumeralPhrase(n + '?'), { code: 'phrase-too-large' });
}

async function probes({ view, reg, pin }) {
  const ids = async phrase => {
    const a = await view.page(mapNumeralPhrase(phrase), { limit: 10 });
    assert.equal(a.cursor, null);
    return a.confirmed.map(group => group.hits.map(h => h.occurrenceId).join(''));
  };
  assert.deepEqual(await ids('find 2 with curled ball'), ['A', 'C', 'D', 'E']);
  assert.deepEqual(await ids('compare 2 with 3 and 5 for curled ball in the same instance'), ['EFG']);
  const request = mapNumeralPhrase('find 4 with ball terminal');
  const ten = await view.page(request, { limit: 10 });
  assert.equal(ten.confirmed.length, 10);
  assert.ok(ten.cursor && bytes(ten) <= 4096);
  const first = await view.page(request);
  assert.ok(first.cursor);
  await reg.restore([pin]);
  const stale = await view.page(request, { cursor: first.cursor });
  assert.equal(stale.diagnostic.code, 'stale-reference');
  assert.equal(stale.confirmed, undefined);
  return { tenGroups: bytes(ten), defaultPage: bytes(first), stale: bytes(stale) };
}

const baseline = new Map();
async function score(host, round, reopening) {
  const run = { round, reopening, dev: {}, holdout: {}, mapped: 0, passed: 0, pages: 0, wire: {} };
  report.runs.push(run);
  const sizes = host.view.sizes();
  assert.equal(host.pin.digest, pins.collection);
  assert.equal(sizes.observationBytes, bytes(rows));
  assert.ok(4 * sizes.projectionBytes <= sizes.observationBytes);
  run.sizes = sizes;
  function measure(size, n) {
    run.pages++;
    const range = run.wire[n] ??= { min: size, max: size };
    range.min = Math.min(size, range.min);
    range.max = Math.max(size, range.max);
  }
  for (const { id, split, group } of suite.split) {
    const slice = run[split][group] ??= { total: 0, mapped: 0, passed: 0 };
    slice.total++;
    let phase = 'mapping';
    try {
      const key = suite.keys.find(k => k.id === id);
      const request = mapNumeralPhrase(suite.phrases.find(p => p.id === id).phrase);
      assert.deepEqual(request, key.request);
      slice.mapped++;
      run.mapped++;
      if (['find', 'compare'].includes(request.intent)) {
        for (const mode of ['confirmed', 'includeProposals']) {
          let order;
          for (const limit of [1, 3, 10]) {
            phase = mode + '/' + limit;
            const result = await pages(host, rows, key, request, mode, limit, measure);
            const groups = result.flatMap(a => [...a.confirmed, ...a.proposals]);
            order ??= groups;
            assert.deepEqual(groups, order);
            const address = id + '/' + phase;
            const hash = digest(canonicalJSON(result));
            if (round === 1 && reopening === 'installed') baseline.set(address, hash);
            else assert.equal(hash, baseline.get(address), 'replay changed');
          }
        }
      } else assert.deepEqual(key.allowed, []);
      run.passed++;
      slice.passed++;
    } catch (error) {
      report.failures.push({ round, reopening, id, split, group, phase, error: error.message });
    }
  }
}

async function evaluate() {
  phraseBoundary();
  for (const round of [1, 2]) {
    await withWorker(pins, async open => {
      const installed = await open(rows);
      await score(installed, round, 'installed');
      await score(await open(rows, undefined, undefined, installed), round, 'restored');
      await score(await open(rows.slice().reverse()), round, 'rebuilt in reverse order');
      report.probeBytes = await probes(installed);
      report.controls = await controls(rows, open);
    });
  }
  report.replay = digest(canonicalJSON([...baseline]));
}

try {
  await evaluate();
} catch (error) {
  report.failures.push({ error: error.stack });
}
console.log(JSON.stringify(report, null, 2));
if (report.failures.length) process.exitCode = 1;
