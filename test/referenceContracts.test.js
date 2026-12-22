// Wire contracts (#818). The readings are synthetic. Coverage mappings come from
// #834. Nothing here invokes a parser, search, model or editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openInventory } from '../evals/references/character-sets.mjs';
import { vocab } from '../src/vocab/index.js';
import { canonicalJSON } from '../src/core/digest.js';
import { checkReferenceAnswer, checkReferenceCursor, checkReferencePhrase,
  checkReferenceRequest, checkReferenceSubject, checkRecord } from '../src/reference/index.js';

const schema = 'numeral-request/1';
const ball = 'specimen:ball-terminal', curl = 'specimen:terminal-curl', inward = 'specimen:inward-curl';
const visible = 'specimen:observed-inline', edit = 'treatment:inline';
const present = concept => ({ concept, state: 'present' });
const upper = { ...present(ball), position: 'upper' };
const find = { schema, intent: 'find', digits: ['2'], scope: 'samePart', predicates: [upper, present(inward)] };
const compare = { ...find, intent: 'compare', digits: ['2', '3', '5'], predicates: [upper, present(curl)] };
const preview = { schema, intent: 'edit', treatment: edit, digit: '2', executed: false };
const define = { schema, intent: 'define', concept: visible };
const clarify = { schema, intent: 'clarify', span: [0, 6], reason: 'sense', choices: [visible, edit] };
const unsupported = { schema, intent: 'unsupported', constraint: 'tolerance' };
const scalar = value => ({ kind: 'scalar', value });
const sequence = value => ({ kind: 'sequence', value });
const character = (...subjects) => ({ schema: 'character-request/2', subjects,
  intent: subjects.length > 1 ? 'compare' : 'find', scope: 'sameOccurrence', predicates: [present(visible)] });
const digest = 'sha256:' + '3'.repeat(64);
const glyph = { kind: 'glyph', fileDigest: digest, faceIndex: 0, glyphId: 17, axes: { wght: 400, wdth: 100 } };
const read = value => JSON.parse(JSON.stringify(value));
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const valid = value => assert.equal(checkReferenceRequest(value, vocab), true);
const invalid = (value, field) => assert.throws(() => checkReferenceRequest(value, vocab), { field: 'request.' + field });

function binding(request) {
  return { request, mode: 'confirmed', limit: 3, snapshot: { collection: { id: 'pilot', version: '1', digest },
    project: 'test', projectRevision: 'p2', vocabulary: 'v3', grammar: 'g4', permissions: 'p5',
    review: 'r6', method: 'm7', index: 'i8' } };
}
const accepted = { status: 'accepted', basis: 'judged' };
function group(request) {
  const hits = (request.digits ?? request.subjects).map((target, i) => ({
    ...(request.digits ? { digit: target } : { subject: target }),
    sourceId: 'sheet', locatorId: 'loc' + i, occurrenceId: 'occ' + i, ...accepted,
    witnesses: request.predicates.map(({ concept, state, position }) => ({
      requested: concept, actual: concept === curl ? inward : concept, state, partId: 'top', ...accepted,
      ...(position ? { position } : {}),
    })),
  }));
  return { instance: 'instance-1', hits };
}
function answer(context, confirmed = []) {
  return read({ schema: context.request.schema === schema ? 'numeral-answer/1' : 'character-answer/2',
    ...context, confirmed, proposals: [], unresolved: [], missing: [], cursor: null });
}
function roundTrip(value, context) {
  assert.equal(checkReferenceAnswer(value, context, vocab), true);
  const restored = read(value);
  assert.equal(checkReferenceAnswer(restored, context, vocab), true);
  assert.deepEqual(restored, value);
}

test('all six v1 outcomes survive transport, including non-search language outcomes', () => {
  for (const request of [find, compare, preview, define, clarify, unsupported]) {
    valid(request);
    valid(read(request));
    const context = binding(request);
    const groups = request.digits ? [group(request)] : [];
    const result = answer(context, groups);
    roundTrip(result, context);
    assert.deepEqual(result.request, request);
    assert.deepEqual(result.confirmed, groups);
  }
  const saved = JSON.parse(readFileSync('evals/references/fab-figures.json'));
  assert.equal(saved.schema, 'specimen-record/1');
  const before = JSON.stringify(saved);
  assert.deepEqual(checkRecord(saved), []);
  assert.equal(JSON.stringify(saved), before);
});

test('roles, ids, versions, cardinality and mutually exclusive fields fail at the offending path', () => {
  for (const [change, field] of [
    [{ schema: 'numeral-request/2' }, 'schema'], [{ intent: 'run' }, 'intent'], [{ digits: ['A'] }, 'digits[0]'],
    [{ digits: [2] }, 'digits[0]'], [{ digits: ['2', '3'] }, 'digits'], [{ digits: [] }, 'digits'],
    [{ intent: 'compare' }, 'digits'], [{ intent: 'compare', digits: ['2', '2'] }, 'digits[1]'],
    [{ intent: 'compare', digits: [...'1234'] }, 'digits'], [{ scope: 'any' }, 'scope'], [{ executed: false }, 'executed'],
    [{ predicates: [] }, 'predicates'], [{ predicates: [upper, present(curl), present(visible)] }, 'predicates'],
    [{ predicates: [upper, upper] }, 'predicates[1].concept'], [{ predicates: [upper, present(ball)] }, 'predicates[1].concept'],
    [{ predicates: [upper, { ...present(inward), position: 'lower' }] }, 'predicates[1].position'],
    [{ predicates: [{ ...upper, position: 'head' }] }, 'predicates[0].position'],
    [{ predicates: [{ ...upper, state: 'absent' }] }, 'predicates[0].state'],
    [{ predicates: [present(inward), { concept: curl, state: 'absent' }] }, 'predicates[1].concept'],
    [{ predicates: [present(curl)] }, 'scope'], [{ scope: 'sameOccurrence', predicates: [upper] }, 'scope'],
    [{ scope: 'differentParts', predicates: [upper, { concept: curl, state: 'absent' }] }, 'predicates[1].state'],
  ]) invalid({ ...find, ...change }, field);
  for (const id of [edit, 'ball', 'specimen:panel', 'specimen:unknown']) {
    invalid({ ...find, predicates: [upper, present(id)] }, 'predicates[1].concept');
  }
  invalid({ ...preview, executed: true }, 'executed');
  invalid({ ...preview, treatment: visible }, 'treatment');
  invalid({ ...preview, digit: '12' }, 'digit');
  invalid({ ...define, concept: 'inline' }, 'concept');
  invalid({ ...clarify, span: [1, 1] }, 'span');
  invalid({ ...clarify, choices: [edit, edit] }, 'choices');
  invalid({ ...unsupported, constraint: '' }, 'constraint');
  invalid({ ...unsupported, concept: visible }, 'concept');
});

test('ordered citations, part scope, reviewed identities and measurements must match', () => {
  const context = binding(compare), result = answer(context, [group(compare)]);
  const first = result.confirmed[0].hits[0].witnesses[0];
  Object.assign(first, { basis: 'measured', measurement: {
    kind: 'ballToStroke', unit: 'ratio', method: 'normal', version: '1', value: 1.5 } });
  roundTrip(result, context);
  for (const corrupt of [
    hits => hits.pop(), hits => hits.reverse(), hits => { hits[1].occurrenceId = hits[0].occurrenceId; },
    ([h]) => { delete h.locatorId; }, ([h]) => { h.sourceId = ''; }, ([h]) => { h.status = 'pending'; },
    ([h]) => { h.basis = 'stated'; }, ([h]) => { h.disputed = true; }, ([h]) => h.witnesses.reverse(),
    ([h]) => { h.witnesses[0].position = 'lower'; }, ([h]) => { h.witnesses[0].measurement.unit = 'px'; },
    ([h]) => { h.witnesses[1].partId = 'bottom'; }, ([h]) => { h.witnesses[1].actual = ball; },
    ([h]) => { h.witnesses[1].status = 'rejected'; }, ([h]) => { h.witnesses[1].partId = null; },
  ]) {
    const broken = read(result);
    corrupt(broken.confirmed[0].hits);
    assert.throws(() => checkReferenceAnswer(broken, context, vocab), { code: /field/ });
  }
  const split = binding({ ...find, scope: 'differentParts' });
  const pair = answer(split, [group(split.request)]);
  assert.throws(() => checkReferenceAnswer(pair, split, vocab), /part scope/);
  pair.confirmed[0].hits[0].witnesses[1].partId = 'foot';
  roundTrip(pair, split);
});

test('pending evidence requires opt-in and a separate group, absence requires exact accepted proof', () => {
  const context = { ...binding(find), mode: 'includeProposals' };
  const result = answer(context);
  result.proposals = [group(find)];
  assert.throws(() => checkReferenceAnswer(result, context, vocab), /pending/);
  result.proposals[0].hits[0].status = 'pending';
  const conflict = { ...result, confirmed: [group(find)] };
  assert.throws(() => checkReferenceAnswer(conflict, context, vocab), /consistent identity/);
  result.proposals[0].hits[0].status = 'accepted';
  result.proposals[0].hits[0].witnesses[0].status = 'pending';
  assert.throws(() => checkReferenceAnswer(conflict, context, vocab), /consistent claim/);
  for (const w of result.proposals[0].hits[0].witnesses) w.partId = 'other';
  roundTrip(conflict, context);
  roundTrip(result, context);
  assert.throws(() => checkReferenceAnswer({ ...result, mode: 'confirmed' }, binding(find), vocab), { field: 'proposals' });
  const without = { ...find, predicates: [upper, { concept: curl, state: 'absent' }] };
  const expected = { ...binding(without), mode: 'includeProposals' };
  const absent = answer(expected, [group(without)]);
  assert.throws(() => checkReferenceAnswer(absent, expected, vocab), /actual/);
  absent.confirmed[0].hits[0].witnesses[1].actual = curl;
  roundTrip(absent, expected);
  absent.proposals = absent.confirmed.splice(0);
  absent.proposals[0].hits[0].status = 'pending';
  assert.throws(() => checkReferenceAnswer(absent, expected, vocab), /absence/);
});

test('a cursor requires the same host record, session, subject, search settings and every revision', () => {
  const context = binding(find);
  const result = answer(context, [group(find)]);
  result.cursor = 'continue';
  const active = { ...context, session: 's1' }, stored = read({ ...active, cursor: result.cursor });
  roundTrip(result, context);
  const resume = (now, token = result.cursor) => checkReferenceCursor(token, stored, now, vocab);
  assert.equal(resume(active), true);
  assert.throws(() => resume(active, 'other'), { code: 'stale-reference' });
  assert.throws(() => resume({ ...active, session: 's2' }), { field: 'session' });
  const snapshot = context.snapshot;
  for (const change of [
    { request: compare }, { mode: 'includeProposals' }, { limit: 10 },
    { snapshot: { ...snapshot, collection: { ...snapshot.collection, version: '2' } } },
    ...Object.keys(snapshot).filter(k => k !== 'collection').map(k => ({ snapshot: { ...snapshot, [k]: 'new' } })),
  ]) {
    assert.throws(() => resume({ ...active, ...change }), { code: 'stale-reference' });
    assert.throws(() => checkReferenceAnswer(result, { ...context, ...change }, vocab), { code: 'stale-reference' });
  }
});

test('minified wire bytes include escaping and multibyte text, separately from the command wrapper', () => {
  const phrase = '“inline” "2"; compare|3 \\';
  assert.equal(checkReferencePhrase(phrase), true);
  const payload = read({ action: 'interpret', phrase });
  assert.equal(payload.phrase, phrase);
  assert.equal(checkReferencePhrase('é'.repeat(256)), true);
  assert.throws(() => checkReferencePhrase('é'.repeat(256) + 'a'), { code: 'phrase-too-large' });
  const context = binding(character(scalar('"'), scalar(';'), scalar('|')));
  const result = answer(context, [group(context.request)]);
  roundTrip(result, context);
  for (const wrapper of [{ result }, { content: [{ type: 'text', text: JSON.stringify(result) }] }]) {
    const restored = read(wrapper);
    const unpacked = restored.result ?? JSON.parse(restored.content[0].text);
    assert.equal(canonicalJSON(unpacked), canonicalJSON(result));
    assert.equal(bytes(unpacked), bytes(result));
    assert.ok(bytes(wrapper) > bytes(result));
  }
  result.confirmed[0].instance = 'é"\\';
  result.confirmed[0].instance += 'x'.repeat(4096 - bytes(result));
  assert.equal(bytes(result), 4096);
  roundTrip(result, context);
  result.confirmed[0].instance += 'x';
  assert.throws(() => checkReferenceAnswer(result, context, vocab), { code: 'response-too-large', field: 'answer' });
});

test('empty results, unknown diagnostic codes and unsupported reader versions stay distinct', () => {
  const context = binding(compare);
  const empty = { ...answer(context), unresolved: ['unknown-instance'], missing: ['5'] };
  roundTrip(empty, context);
  assert.throws(() => checkReferenceAnswer({ ...empty, cursor: 'more' }, context, vocab), { field: 'cursor' });
  assert.throws(() => checkReferenceAnswer({ ...empty, schema: 'character-answer/2' }, context, vocab), { field: 'answer.schema' });
  const failure = { schema: 'numeral-answer/1', diagnostic: { code: 'future-code', field: 'answer', next: 'Inspect "é".' } };
  roundTrip(failure, null);
  roundTrip(failure, context);
  assert.throws(() => checkReferenceAnswer(failure, binding(character(scalar('A'))), vocab), { field: 'answer.schema' });
  assert.throws(() => checkReferenceAnswer({ ...failure, schema: 'numeral-answer/9' }, null, vocab), { code: 'unknown-version' });
  assert.throws(() => checkReferenceAnswer({ ...failure, confirmed: [] }, null, vocab), { field: 'answer.confirmed' });
  failure.diagnostic.code = 'response-too-large';
  failure.diagnostic.next += 'a'.repeat(4096 - bytes(failure));
  roundTrip(failure, null);
  failure.diagnostic.next += 'b';
  assert.throws(() => checkReferenceAnswer(failure, null, vocab), { code: 'response-too-large' });
});

test('character subjects preserve case, scalar order, selectors and glyph coordinates', () => {
  valid(character(scalar('A'), scalar('a'), scalar('𐐀')));
  valid(character(scalar('Á'), sequence('A\u0301'), sequence('\u0301A')));
  valid(character(scalar('♥'), sequence('♥\uFE0F')));
  valid(character(scalar('あ'), scalar('ب'), scalar(' ')));
  valid(character(glyph, { ...glyph, faceIndex: 1 }, { ...glyph, axes: {} }));
  invalid(character(glyph, { ...glyph, axes: { wdth: 100, wght: 400 } }), 'subjects[1]');
  invalid({ ...character(scalar('2')), digits: ['2'] }, 'digits');
  for (const item of [
    scalar('AA'), scalar(''), scalar('\ud800'), sequence('𐐀'), sequence('a\udc00'),
    { ...glyph, faceIndex: -1 }, { ...glyph, glyphId: 0.5 }, { ...glyph, axes: null },
    { ...glyph, axes: { wdth: Infinity } }, { ...glyph, fileDigest: 'other' }, { kind: 'gid', value: 17 },
  ]) assert.throws(() => checkReferenceSubject(item), { code: 'invalid-field' });
  invalid(character({ ...glyph, glyphId: 0 }), 'subjects[0]');
  const req = character(scalar('A'));
  const mismatch = answer(binding(req), [group(character(scalar('a')))]);
  assert.throws(() => checkReferenceAnswer(mismatch, binding(req), vocab), /ordered request subject/);
});

test('sequence evidence names shaping decisions and output glyphs at a single face and instance', () => {
  const request = character(sequence('A\u0301')), context = binding(request);
  const result = answer(context, [group(request)]);
  const h = result.confirmed[0].hits[0];
  assert.throws(() => checkReferenceAnswer(result, context, vocab), /shaping/);
  h.shaping = { script: 'Latn', language: 'en', direction: 'ltr', features: { mark: 1 },
    glyphs: [glyph, { ...glyph, glyphId: 71 }] };
  roundTrip(result, context);
  h.shaping.glyphs[1].faceIndex = 1;
  assert.throws(() => checkReferenceAnswer(result, context, vocab), { field: 'faceIndex' });
  h.shaping.glyphs = [{ ...glyph, glyphId: 0 }];
  assert.throws(() => checkReferenceAnswer(result, context, vocab), /non-reserved/);
});

test('pinned #834 mappings include aliases, spaces, supplementary and glyph-only subjects without inferring detail', async () => {
  const index = await openInventory();
  const coverage = subject => ({ schema: 'character-request/2', intent: 'coverage', subjects: [subject] });
  invalid(coverage(sequence('fi')), 'subjects[0]');
  for (const [sourceId, gid, char] of [
    ['F041', 257, '🌿'], ['F004', 118, 'µ'], ['F004', 118, 'μ'], ['F001', 3, ' '], ['F001', 1], ['F001', 0],
  ]) {
    const face = index.get(sourceId), row = face.glyph(gid);
    if (char) assert.equal(face.byChar.get(char.codePointAt(0)), gid);
    else assert.deepEqual(row.characters, []);
    const mapping = { kind: 'glyph', fileDigest: row.fileDigest, faceIndex: 0, glyphId: gid, axes: row.axes };
    const subject = char ? scalar(char) : mapping;
    const context = binding(coverage(subject));
    const hit = { subject, mapping, empty: row.empty, sourceId, locatorId: 'gid-' + gid };
    const result = answer(context, [{ instance: sourceId, hits: [hit] }]);
    roundTrip(result, context);
    if (gid) {
      const details = binding(character(subject));
      assert.throws(() => checkReferenceAnswer({ ...result, ...details }, details, vocab), /occurrenceId/);
    }
    result.confirmed[0].hits[0].witnesses = [];
    assert.throws(() => checkReferenceAnswer(result, context, vocab), /unknown field/);
  }
});

test('a comparison cannot claim a shared instance across incompatible glyphs or shaping runs', () => {
  for (const change of [{ faceIndex: 1 }, { axes: { wght: 900 } }, { fileDigest: 'sha256:' + 'a'.repeat(64) }]) {
    const request = character(glyph, { ...glyph, ...change });
    const context = binding(request);
    roundTrip(answer(context), context);
    assert.throws(() => checkReferenceAnswer(answer(context, [group(request)]), context, vocab), { field: Object.keys(change)[0] });
  }
  const request = character(glyph, sequence('fi'), sequence('ff'));
  const context = binding(request), result = answer(context, [group(request)]);
  const [, fi, ff] = result.confirmed[0].hits;
  fi.shaping = { script: 'Latn', language: 'en', direction: 'ltr', features: { liga: 1 },
    glyphs: [{ ...glyph, glyphId: 30 }] };
  ff.shaping = { ...fi.shaping, glyphs: [{ ...glyph, glyphId: 31 }] };
  roundTrip(result, context);
  ff.shaping.features = { liga: 0 };
  assert.throws(() => checkReferenceAnswer(result, context, vocab), { field: 'features' });
  ff.shaping.features = fi.shaping.features;
  fi.shaping.glyphs[0].faceIndex = 1;
  assert.throws(() => checkReferenceAnswer(result, context, vocab), { field: 'faceIndex' });
});
