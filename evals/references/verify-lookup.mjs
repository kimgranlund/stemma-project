// Explicit offline lookupReference parity run (#796). Requires Playwright Chromium.
// The runtime receives the approved collection and structured arguments only.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCollectionApproval } from '../../src/agent/collectionApprovals.js';
import { createSession } from '../../src/agent/session.js';
import { createSampleFont } from '../../src/data/sampleFont.js';
import { createMemoryFS } from '../../src/store/fs.js';
import { createProjectStore } from '../../src/store/store.js';
import { createModelTools } from '../../src/tools/modelTools.js';
import { browserLookups } from './lookup-browser.mjs';
import { processes } from './lookup-process.mjs';
import { benchmark, keys } from './numeral-benchmark.mjs';
import { buildPilot } from './numeral-pilot.mjs';

const { keyDigest, pin } = await benchmark();
assert.equal(keyDigest, 'a5c0d16cc2a5d3744974c5c53348da6ca1d020ae36ea45a7813bea34c64fb6d3');
assert.equal(pin.digest, 'sha256:6eeb8c132cdcd54e989d427b9e85d5bb3c0b7cf7657b6717efdac8db74706b92');
const pilot = await buildPilot();
assert.deepEqual(pilot.pin, pin);
const approval = writeCollectionApproval(pin, pilot.context);
const concept = name => 'specimen:' + name;
const inputs = keys.queries.map(q => ({
  action: 'search', characters: [q.digit], partId: q.part, all: q.present.map(concept), limit: 5,
  ...(q.source ? { sourceId: q.source } : {}), ...(q.absent.length ? { exclude: q.absent.map(concept) } : {}),
}));

// Recheck every hard filter against the full approved ledger, independent of rank.
function score(answers, rows) {
  let topFive = 0, negatives = 0, hits = 0;
  for (const [i, answer] of answers.entries()) {
    const q = keys.queries[i];
    assert.deepEqual(answer.pin, pin);
    assert.ok(answer.matches.length <= 5);
    const seen = new Set();
    for (const { hits: citations, variant, release } of answer.matches) {
      assert.equal(citations.length, 1);
      const [hit] = citations;
      const row = rows.get(hit.occurrenceId), identity = row.identity.at(-1);
      assert.ok(!seen.has(row.sourceId));
      seen.add(row.sourceId);
      assert.equal(hit.sourceId, row.sourceId);
      if (q.source) assert.equal(hit.sourceId, q.source);
      assert.deepEqual(hit.subject, { kind: 'scalar', value: q.digit });
      assert.equal(identity.character, q.digit);
      assert.equal(hit.basis, identity.basis);
      assert.equal(hit.identityRevision, identity.revision);
      assert.equal(hit.locatorId, 'l' + [...rows.keys()].indexOf(row.id));
      assert.deepEqual(variant, row.instance);
      assert.equal(release, row.release);
      assert.equal(identity.review.status, 'accepted');
      assert.equal(identity.review.disputed, false);
      assert.equal(hit.status, 'accepted');
      const predicates = [...q.present, ...q.absent].map(concept);
      assert.equal(hit.witnesses.length, predicates.length);
      for (const [j, name] of predicates.entries()) {
        const witness = hit.witnesses[j];
        const claim = row.claims.find(c => c.concept === name && c.partId === q.part).history.at(-1);
        assert.equal(claim.review.status, 'accepted');
        assert.equal(claim.review.disputed, false);
        assert.equal(witness.partId, q.part);
        assert.equal(witness.requested, name);
        assert.equal(witness.actual, name);
        assert.equal(witness.status, 'accepted');
        assert.equal(witness.basis, claim.basis);
        assert.equal(witness.state, claim.state);
        assert.equal(witness.revision, claim.revision);
        assert.equal(witness.state, j < q.present.length ? 'present' : 'absent');
      }
      hits++;
    }
    if (q.relevant.length) topFive += Number(q.relevant.some(id => seen.has(id)));
    else {
      assert.equal(seen.size, 0);
      negatives++;
    }
  }
  assert.ok(topFive >= 18);
  assert.equal(negatives, 10);
  return { topFive, negatives, hits };
}

const session = createSession({ font: createSampleFont(), glyph: 'n' });
session.numerals.connect(createProjectStore(createMemoryFS()), () => pilot.context);
await session.numerals.install(pilot);
const rows = new Map(session.numerals.observations(pin).map(row => [row.id, row]));
const geometry = () => JSON.stringify([session.font, [...session.state.selection], session.state.undoStack, session.state.redoStack]);
const before = geometry(), tools = createModelTools(session.registry);
const expected = [];
for (const input of inputs) expected.push(await session.tools.lookupReference(input));
const retrieval = score(expected, rows);
// Two extra cross-door controls, kept out of retrieval scoring.
const occurrenceId = expected[0].matches[0].hits[0].occurrenceId;
const inspect = { action: 'inspect', pin, occurrenceId };
const compare = { action: 'compare', characters: ['2', '3', '5'], all: [concept('ball-terminal')] };
const detail = await session.tools.lookupReference(inspect);
assert.deepEqual(detail.locator, rows.get(occurrenceId).locator);
assert.deepEqual(detail.instance, rows.get(occurrenceId).instance);
const joint = await session.tools.lookupReference(compare);
// Each digit has separate hits, but the pilot lacks complete form and spacing.
// Unknown instance fields cannot establish a shared variant.
assert.deepEqual(joint.missing, compare.characters.map(value => ({ kind: 'scalar', value })));
assert.deepEqual(joint.matches, []);
assert.deepEqual(joint.diagnostics, ['no-shared-instance']);
inputs.push(inspect, compare);
expected.push(detail, joint);
const doors = {};
function verify(door, answers) {
  assert.equal(answers.length, inputs.length);
  const sizes = answers.map(answer => Buffer.byteLength(JSON.stringify(answer)));
  assert.ok(sizes.every(n => n <= 4096));
  // Compare the JSON values. Only cursor presence crosses session boundaries.
  const durable = list => JSON.parse(JSON.stringify(list)).map(({ cursor, ...answer }) => ({ ...answer, hasNext: !!cursor }));
  assert.deepEqual(durable(answers), durable(expected), door);
  doors[door] = { cases: answers.length, largestAnswer: Math.max(...sizes) };
}
function unwrap({ content, isError }) {
  assert.equal(isError, false, String(content));
  return JSON.parse(content);
}
verify('session', expected);
const chat = [];
for (const input of inputs) chat.push(unwrap(await tools.dispatch(session, 'lookupReference', input)));
verify('chat', chat);
assert.equal(geometry(), before);
verify('WebMCP', (await browserLookups(pilot, approval, inputs)).map(unwrap));

const base = await mkdtemp(join(tmpdir(), 'stemma-lookup-'));
try {
  await processes(base, pilot, approval, inputs, verify);
} finally {
  await rm(base, { recursive: true, force: true });
}
console.log(JSON.stringify({ keyDigest, pin, retrieval, doors }, null, 2));
