// The read-only session tool over approved, synthetic observations (#796).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { buildCollection, decodeImage, fromBase64 } from '../src/reference/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { useSurface } from '../src/surfaces/index.js';
import { handleTask } from '../src/workers/tasks.js';
import { digest, fixtureContext } from '../evals/references/phrases-v1/fixture.mjs';
import { observations } from '../evals/references/phrases-v1/readings.mjs';

const marker = 'PRIVATE796';
const ball = 'specimen:ball-terminal';
const search = { action: 'search', characters: ['2'], all: [ball] };
const pixels = Uint8Array.of(5, 40, 88, 255);
const ids = answer => answer.matches.flatMap(group => group.hits.map(hit => hit.occurrenceId));

async function setup(pool = null) {
  const session = createSession({ font: createSampleFont(), glyph: 'n', pool });
  const rows = observations().filter(row => row.id.length === 1 || ['p08', 'p09'].includes(row.id));
  // Both readings carry an accepted review, but p08 is stated only and p09 has no character.
  const stated = rows.find(row => row.id === 'p08').identity[0];
  stated.review.status = 'accepted';
  stated.basis = 'stated';
  const source = rows[0];
  source.identity[0].review.reason = marker + ' edit removeOverlap';
  source.claims[0].history[0].review.by = marker;
  const context = fixtureContext();
  const permissions = { store: true, process: true, display: true, redistribute: true };
  context.previews = new Map([['A', { width: 1, height: 1, digest: digest(pixels),
    evidenceDigest: source.locator.fileDigest, permissions }]]);
  let approved = true;
  context.assertCurrent = () => { if (!approved) throw Error(marker); };
  session.numerals.connect(createProjectStore(createMemoryFS()), () => context);
  const pkg = await buildCollection({ id: 'synthetic', version: '1', observations: rows, previews: new Map([['A', pixels]]) }, context);
  const pin = await session.numerals.install(pkg);
  return { session, pin, source, permissions, inspect: { action: 'inspect', pin, occurrenceId: 'A' },
    lookup: session.tools.lookupReference, revoke() { approved = false; } };
}

function drawing({ font, state }) {
  const { selection, undoStack, redoStack, glyph, master, sets, proposals } = state;
  return { font, selection, undoStack, redoStack, glyph, master, sets: [...sets.keys()], proposals };
}

test('search and inspect carry the same pin, omit source prose and leave the drawing and history intact', async () => {
  const { session, pin, source, lookup, inspect } = await setup();
  session.tools.edit([{ op: 'addRectangle', args: { x: 100, y: 80, width: 50, height: 300 } }], { why: 'Seed an undo step' });
  session.state.selection.add(session.font.glyphs.n.layers[session.state.master].paths[0].points[0].id);
  const before = structuredClone(drawing(session));
  assert.equal(before.undoStack.length, 1);
  const first = await lookup(search);
  assert.equal(first.matches.length, 3);
  assert.deepEqual(first.pin, pin);
  assert.ok(first.cursor);
  const rest = await lookup({ ...search, cursor: first.cursor });
  assert.deepEqual([...ids(first), ...ids(rest)], ['A', 'B', 'C', 'D', 'E']);
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE796|toolImages|rgba/);
  const both = await lookup({ ...search, all: [ball, 'specimen:inward-curl'], samePart: true, limit: 5 });
  assert.deepEqual(ids(both), ['A', 'C', 'D', 'E']);
  const hit = both.matches[0].hits[0];
  assert.equal(hit.sourceId, source.sourceId);
  assert.deepEqual(hit.witnesses.map(w => [w.actual, w.partId, w.basis]), [[ball, 'a', 'judged'], ['specimen:inward-curl', 'a', 'judged']]);
  const record = await lookup(inspect);
  assert.deepEqual(record.pin, pin);
  assert.equal(record.occurrenceId, hit.occurrenceId);
  assert.deepEqual(record.locator, source.locator);
  assert.doesNotMatch(JSON.stringify(record), /PRIVATE796|toolImages|rgba/);
  const comparison = await lookup({ ...search, action: 'compare', characters: ['2', '3', '5'] });
  assert.deepEqual(ids(comparison), ['E', 'F', 'G']);
  assert.deepEqual(drawing(session), before);
});

test('glyph references retain the pinned face and distinguish missing sequences from scalars', async () => {
  const { source, lookup } = await setup();
  const { fileDigest, faceIndex, glyphId } = source.locator;
  const glyph = { kind: 'glyph', fileDigest, faceIndex, glyphId, axes: {} };
  const missing = [{ ...glyph, faceIndex: 1 }, { kind: 'scalar', value: '２' }, { kind: 'sequence', value: '2\ufe0f' }];
  const reply = await lookup({ action: 'search', subjects: [glyph, ...missing], all: [ball] });
  assert.deepEqual(ids(reply), ['A']);
  assert.deepEqual(reply.matches[0].hits[0].subject, glyph);
  assert.deepEqual(reply.missing, missing);
});

test('an exact pin cannot turn a stated or unidentified occurrence into inspectable evidence', async () => {
  const { lookup, inspect } = await setup();
  for (const occurrenceId of ['p08', 'p09']) {
    await assert.rejects(lookup({ ...inspect, occurrenceId }), /unconfirmed|approved|confirmed|unavailable/i);
  }
});

test('invalid inputs, stale citations and missing approvals fail without echoing private fields', async () => {
  const { lookup, pin, inspect, revoke } = await setup();
  for (const request of [
    ...[0, 11, 1.5, '3'].map(limit => ({ ...search, limit })),
    { ...search, [marker]: 'discard' }, { ...search, all: [marker] }, { ...search, preview: true },
    { ...search, subjects: [{ kind: 'scalar', value: '2' }] }, { ...search, characters: ['22'] },
    { ...search, collection: marker }, { ...inspect, occurrenceId: marker }, { ...inspect, all: [ball] },
    { ...inspect, pin: { ...pin, digest: digest('a different collection') } },
    { ...inspect, pin: { ...pin, [marker]: 1 } },
  ]) await assert.rejects(lookup(request), /^(?!.*PRIVATE796).+/s);
  revoke();
  for (const request of [search, inspect]) await assert.rejects(lookup(request), /^(?!.*PRIVATE796).+/s);
});

test('inspection checks both the current display grant and the surface before returning a preview', async t => {
  const { lookup, inspect, permissions } = await setup();
  const preview = { ...inspect, preview: true };
  const previous = useSurface('node');
  t.after(() => useSurface(previous));
  await assert.rejects(lookup(preview));
  useSurface('mcp');
  const result = await lookup(preview);
  assert.equal(result.toolImages.length, 1);
  assert.equal(result.toolImages[0].media_type, 'image/png');
  const image = await decodeImage(fromBase64(result.toolImages[0].data));
  assert.deepEqual([...image.rgba], [...pixels]);
  const inFlight = lookup(preview);
  permissions.display = false;
  await assert.rejects(inFlight, /preview/i);
  await assert.rejects(lookup(preview));
  assert.equal((await lookup(inspect)).occurrenceId, 'A');
});

test('a project switch while the worker searches discards the old reply', async () => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const pool = { run: async task => { started.resolve(task.type); await resume.promise; return handleTask(task); } };
  const { lookup, session } = await setup(pool);
  const pending = lookup(search);
  assert.equal(await started.promise, 'searchReferences');
  session.numerals.reset();
  resume.resolve();
  await assert.rejects(pending, /stale|changed|unavailable/i);
});

test('pages fit 4096 bytes, keep whole witnesses, and cannot be resumed for another query or after reopen', async () => {
  const { session, lookup, pin, inspect } = await setup();
  const request = { ...search, characters: ['4'], limit: 10 };
  const seen = [];
  let page = await lookup(request);
  assert.ok(page.cursor, 'the ten matches do not fit on a single page');
  while (true) {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    assert.ok(page.matches.length > 0);
    seen.push(...ids(page));
    assert.equal(page.omitted, 12 - seen.length);
    for (const group of page.matches) {
      assert.equal(group.hits.length, 1);
      assert.equal(group.hits[0].witnesses[0].actual, ball);
      assert.equal(group.hits[0].witnesses[0].revision, 1);
    }
    if (!page.cursor) break;
    const next = { ...request, cursor: page.cursor };
    page = await lookup(next);
    await assert.rejects(lookup(next), /cursor/i);
  }
  assert.deepEqual(seen, [...'OPQRSTUVWX']);
  const changed = await lookup(request);
  await assert.rejects(lookup({ ...request, cursor: changed.cursor, characters: ['2'] }), /cursor/i);
  const old = await lookup(request);
  await session.numerals.restore([pin]);
  await assert.rejects(lookup({ ...request, cursor: old.cursor }), /cursor/i);
  assert.equal((await lookup(inspect)).occurrenceId, 'A');
});

test('the transfer grader rejects a diamond, crossed extrema and a twice-traced ball', async () => {
  const { checkBallStudy } = await import('../evals/lookupFixture.mjs');
  const glyph = 'two', id = 'light', stem = { id: 'p1', points: [{ x: 0 }, { x: 60 }] };
  const font = paths => ({ masters: [{ id, name: 'Light' }], glyphs: { two: { layers: { light: { width: 600, paths } } } } });
  const check = points => checkBallStudy({ glyph, cx: 0, cy: 0, ratio: 1.6 }, {
    startFont: font([stem]), font: font([stem, { id: 'p2', closed: true, points }]),
  });
  const circle = Array.from({ length: 64 }, (_, i) => ({ x: 48 * Math.cos(i * Math.PI / 32), y: 48 * Math.sin(i * Math.PI / 32) }));
  assert.equal(check(circle), null);
  for (const order of [[0, 16, 32, 48], [0, 32, 16, 48]]) assert.ok(check(order.map(i => circle[i])));
  assert.ok(check([...circle, ...circle]));
});

const phrase2 = { action: 'interpret', phrase: 'Find a 2 with a ball terminal.' };

test('interpret binds the spelling, cursor and inspection to the current session and project', async () => {
  const { lookup, pin, inspect, session, revoke } = await setup();
  const { snapshot, cursor, confirmed, request } = await lookup(phrase2);
  assert.deepEqual(snapshot.collection, pin);
  assert.deepEqual(request.predicates, [{ concept: ball, state: 'present' }]);
  assert.equal(confirmed[0].hits[0].occurrenceId, inspect.occurrenceId);
  assert.ok(cursor);
  const citation = { ...inspect, snapshot };
  assert.deepEqual(await lookup(citation), await lookup(inspect));
  const next = { ...phrase2, cursor };
  await assert.rejects(lookup({ ...next, phrase: phrase2.phrase.toLowerCase() }), /stale/i);
  assert.deepEqual((await lookup(next)).confirmed.map(g => g.hits[0].occurrenceId), ['D', 'E']);
  await assert.rejects(lookup(next), /stale/i);
  const more = { ...phrase2, cursor: (await lookup(phrase2)).cursor };
  const other = await setup();
  assert.deepEqual(other.pin, pin);
  assert.equal(other.session.numerals.revision, session.numerals.revision);
  for (const input of [citation, more]) await assert.rejects(other.lookup(input), /stale/i);
  await session.numerals.restore([pin]);
  for (const input of [citation, more]) await assert.rejects(lookup(input), /stale/i);
  assert.equal((await lookup(inspect)).occurrenceId, inspect.occurrenceId);
  const fresh = await lookup(phrase2);
  revoke();
  for (const input of [phrase2, { ...inspect, snapshot: fresh.snapshot }]) {
    await assert.rejects(lookup(input), e => /stale/i.test(e.message) && !e.message.includes(marker));
  }
});

test('a change while interpreting or preparing a preview invalidates the answer', async t => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const pool = { run: async task => { started.resolve(); await resume.promise; return handleTask(task); } };
  const { lookup, session, inspect } = await setup(pool);
  const edit = () => session.tools.edit([{ op: 'addRectangle', args: { x: 100, y: 80, width: 50, height: 300 } }], { why: 'Advance the font revision' });
  const pending = lookup(phrase2);
  await started.promise;
  edit();
  resume.resolve();
  await assert.rejects(pending, /stale/i);
  const previous = useSurface('mcp');
  t.after(() => useSurface(previous));
  const { snapshot } = await lookup(phrase2);
  const preview = lookup({ ...inspect, snapshot, preview: true });
  edit();
  await assert.rejects(preview, /stale/i);
  await assert.rejects(lookup({ ...inspect, snapshot }), /stale/i);
});

test('interpret stops before collection access for questions, definitions, unsupported constraints and edits', async t => {
  const { session, lookup } = await setup();
  const pins = t.mock.getter(session.numerals, 'pins');
  const before = structuredClone(drawing(session));
  for (const [phrase, intent] of [
    ['Define ball terminal.', 'define'], ['Find a 2 with a ball terminal and an inward curl.', 'clarify'],
    ['Find a Q with a ball terminal.', 'unsupported'], ['Apply inline to 2.', 'edit'],
  ]) {
    const answer = await lookup({ action: 'interpret', phrase });
    assert.equal(answer.request.intent, intent);
    if (intent === 'edit') assert.equal(answer.request.executed, false);
    if (intent === 'define') assert.equal(answer.definition.uid, ball);
    if (intent === 'clarify') assert.match(answer.question, /same part/);
    await assert.rejects(lookup({ action: 'interpret', phrase, cursor: 'extra' }), /invalid/i);
    assert.deepEqual(drawing(session), before);
  }
  assert.equal(pins.mock.callCount(), 0);
  assert.equal(session.words.size, 0);
});
