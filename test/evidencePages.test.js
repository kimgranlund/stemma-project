// Compact evidence from a synthetic ranked producer and an installed, validated release (#822).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEvidencePages } from '../src/agent/evidencePages.js';
import { evidenceGroup, evidenceIndex } from '../src/agent/evidenceProjection.js';
import { createNumeralRegistry } from '../src/agent/numeralRegistry.js';
import { createProjectStore } from '../src/store/store.js';
import { createMemoryFS } from '../src/store/fs.js';
import { buildCollection, OBSERVATION_SCHEMA, checkReferenceAnswer } from '../src/reference/index.js';
import { vocab } from '../src/vocab/index.js';
import { digestOf } from '../src/core/digest.js';

const ball = 'specimen:ball-terminal';
const present = { concept: ball, state: 'present' };
const find = { schema: 'numeral-request/1', digits: ['2'], intent: 'find', scope: 'sameOccurrence', predicates: [present] };
const scalar = value => ({ kind: 'scalar', value });
const bytes = x => new TextEncoder().encode(JSON.stringify(x)).length;
const rights = { store: true, process: true, display: true, redistribute: true };
const fileDigest = 'sha256:' + 'a'.repeat(64);
const pixels = Uint8Array.of(20, 40, 60, 255);
const sensitive = '/private/forbidden.png';
const rev = { project: 'p', projectRevision: 'r', vocabulary: 'v', grammar: 'g',
  permissions: 'p', review: 'r', method: 'm', index: 'i' };

function makeRow(i, { id = 'ø' + i, status = 'accepted', character = '2', measurement } = {}) {
  const reading = partId => ({ revision: 1, producer: 'test', basis: 'judged', method: 'check', methodVersion: '1',
    evidence: { occurrenceId: id, partId, digest: fileDigest },
    review: { status, disputed: false, by: 'test', at: '2026-12-22T00:00:00Z', reason: sensitive } });
  return { id, schema: OBSERVATION_SCHEMA, release: '1', sourceId: 's',
    locator: { kind: 'font', fileDigest, faceIndex: 0, glyphId: i + 1, box: [0, 0, 100, 100],
      render: { engine: 'test', version: '1', ppem: null, hinting: false } },
    instance: { familyId: 'f', styleId: 'r', script: 'Latn', form: 'lining', spacing: 'tabular', alternate: 'd', axes: {}, features: {} },
    parts: [{ id: 'a', box: [0, 50, 100, 100] }], identity: [{ ...reading(null), character }],
    claims: [{ concept: ball, partId: 'a', history: [{ ...reading('a'), state: 'present',
      ...(measurement ? { basis: 'measured', measurement } : {}) }] }] };
}

const rows = n => Array.from({ length: n }, (_, i) => makeRow(i));
function citation(row) {
  return { occurrenceId: row.id, sourceId: row.sourceId, subject: scalar(row.identity[0].character),
    identityRevision: 1, witnesses: [{ ...present, requested: ball, revision: 1, partId: 'a' }] };
}

async function setup(observations) {
  const registry = createNumeralRegistry({}, () => {});
  const versions = { ...rev };
  const id = observations[0].id;
  const grant = { ...rights };
  let approved = true;
  const context = {
    vocab, vocabularyVersion: rev.vocabulary, methods: new Map([['check', new Set(['1'])]]),
    pins: new Map(observations.map(({ id, locator, sourceId, release, instance }) =>
      [id, { locator, sourceId, release, instance, glyphCount: 200 }])),
    sources: new Map([['s', { release: '1', assets: new Map([[fileDigest, rights]]) }]]),
    previews: new Map([[id, { width: 1, height: 1, digest: await digestOf(pixels), evidenceDigest: fileDigest, permissions: grant }]]),
    assertCurrent() { if (!approved) throw new Error(sensitive); },
  };
  registry.connect(createProjectStore(createMemoryFS()), () => context);
  const pkg = await buildCollection({ id: 'test', version: '1', observations, previews: new Map([[id, pixels]]) }, context);
  const pin = await registry.install(pkg);
  const output = { confirmed: observations.map(r => [citation(r)]), proposals: [], missing: [], unresolved: [], diagnostics: [] };
  const host = { revisions: () => versions,
    produce: async () => ({ ...output, project: registry.project, revision: registry.revision, pin, ignored: sensitive }) };
  const service = () => createEvidencePages(registry, pin, host);
  return { service, registry, versions, output, host, pin, grant, revoke() { approved = false; } };
}

test('byte accounting for whole groups and a disposable index with no default source history', async t => {
  const { service, output, pin } = await setup(rows(64));
  const pages = service();
  const { projectionBytes, observationBytes } = pages.sizes();
  assert.ok(projectionBytes <= observationBytes / 4);
  const sizes = {};
  for (const n of [10, 3, 1, 0]) {
    output.confirmed.length = n;
    if (!n) Object.assign(output, { missing: [scalar('2')], diagnostics: ['no-confirmed-match'] });
    const answer = await pages.page(find, n === 10 ? { limit: 100 } : {});
    assert.equal(answer.limit, n === 10 ? 10 : 3);
    assert.equal(answer.confirmed.length, n);
    assert.equal(answer.cursor, null);
    assert.deepEqual(answer.missing, n ? [] : ['2']);
    assert.deepEqual(answer.unresolved, output.diagnostics);
    const binding = { request: find, snapshot: { ...rev, collection: pin }, limit: answer.limit, mode: 'confirmed' };
    assert.ok(checkReferenceAnswer(answer, binding, vocab));
    assert.doesNotMatch(JSON.stringify(answer), /forbidden|ignored|pixels|reviewer|history|definition|rgba/);
    sizes[n] = bytes(answer);
  }
  assert.ok(pages.define(ball));
  assert.throws(() => pages.define('unknown'));
  t.diagnostic(JSON.stringify({ observationBytes, projectionBytes, answerBytes: sizes }));
});

test('exact 4096 and 4097 bytes, including a multibyte id, and an oversized group after a valid one', async () => {
  const base = await (await setup(rows(1))).service().page(find);
  const fit = 4096 - bytes(base) + bytes('ø0') - 2;
  const id = 'ø'.repeat(Math.floor(fit / 2)) + 'x'.repeat(fit % 2);
  const exact = await (await setup([makeRow(0, { id })])).service().page(find);
  assert.equal(bytes(exact), 4096);
  assert.equal(exact.confirmed[0].hits[0].occurrenceId, id);
  const huge = id + 'x';
  const tooBig = await (await setup([makeRow(0, { id: huge })])).service().page(find);
  assert.equal(tooBig.diagnostic.code, 'response-too-large');
  const excess = structuredClone(exact);
  excess.confirmed[0].hits[0].occurrenceId = huge;
  assert.equal(bytes(excess), 4097);
  assert.ok(bytes(tooBig) < 200 && !tooBig.confirmed);
  const { service } = await setup([makeRow(0), makeRow(1, { id: huge })]);
  const pages = service(), first = await pages.page(find);
  assert.equal(first.confirmed.length, 1);
  assert.ok(first.cursor && bytes(first) < 4096);
  assert.equal((await pages.page(find, { cursor: first.cursor })).diagnostic.code, 'response-too-large');
});

test('page at byte and group boundaries across confirmed and pending comparisons, in producer order', async () => {
  const digits = ['2', '3', '5'];
  const source = Array.from({ length: 21 }, (_, i) => makeRow(i, {
    character: digits[i % 3], status: i >= 16 ? 'pending' : 'accepted',
  }));
  const { service, output } = await setup(source);
  const pages = service();
  const groups = Array.from({ length: 7 }, (_, i) => source.slice(i * 3, i * 3 + 3).map(citation));
  Object.assign(output, { confirmed: groups.slice(0, 5), proposals: groups.slice(5), missing: [scalar('3')] });
  for (const limit of [1, 3, 10]) {
    const seen = [];
    let cursor = null;
    do {
      const answer = await pages.page({ ...find, intent: 'compare', digits }, { mode: 'includeProposals', limit, cursor });
      assert.ok(bytes(answer) <= 4096);
      assert.deepEqual(answer.missing, ['3']);
      for (const group of [...answer.confirmed, ...answer.proposals]) {
        assert.deepEqual(group.hits.map(h => h.digit), digits);
        assert.equal(answer.proposals.includes(group), group.hits.some(h => h.status === 'pending'));
        seen.push(group.hits.map(h => h.occurrenceId));
      }
      assert.ok(seen.length <= 7);
      cursor = answer.cursor;
    } while (cursor);
    assert.deepEqual(seen, groups.map(g => g.map(h => h.occurrenceId)));
  }
});

test('inspection reconstructs locator, measured value and identity, with fresh permissions on each read', async () => {
  const measurement = { unit: 'fontUnit', axis: 'y-up', diameter: 40, stroke: 20, diameterAt: [30, 60], strokeAt: [45, 55] };
  const row = makeRow(0, { measurement });
  const { service, grant, revoke } = await setup([row]);
  const pages = service(), answer = await pages.page(find);
  const { snapshot } = answer;
  const group = answer.confirmed[0], hit = group.hits[0];
  const checked = pages.inspect(snapshot, hit.occurrenceId);
  assert.equal(checked.instance, group.instance);
  assert.equal(checked.locatorId, hit.locatorId);
  assert.deepEqual(checked.occurrence, row);
  assert.equal(checked.preview, undefined);
  assert.deepEqual(hit.witnesses[0].measurement, { kind: 'ballToStroke', value: 2, unit: 'ratio', method: 'check', version: '1' });
  assert.doesNotMatch(JSON.stringify(hit), /strokeAt|forbidden/);
  assert.throws(() => pages.inspect(snapshot, 'missing'));
  checked.occurrence.id = 'changed';
  assert.deepEqual(service().inspect(snapshot, row.id).occurrence, row);
  const preview = () => pages.inspect(snapshot, row.id, { preview: true });
  assert.deepEqual(preview().preview.rgba, pixels);
  assert.ok(pages.exportCollection(snapshot).size);
  grant.display = false;
  assert.equal(preview().preview, null);
  assert.deepEqual(preview().occurrence, row);
  assert.throws(() => pages.exportCollection(snapshot));
  revoke();
  assert.throws(preview);
  assert.throws(() => pages.inspect(snapshot, row.id));
  assert.throws(() => pages.exportCollection(snapshot));
  assert.doesNotMatch(JSON.stringify(await pages.page(find)), /forbidden/);
});

test('a cursor binds immutable inputs, session, limit, mode, all revisions and ordering', async () => {
  const { service, versions, output, registry, pin } = await setup(rows(5));
  const pages = service(), request = structuredClone(find);
  const first = await pages.page(request), { cursor } = first;
  assert.ok(cursor);
  request.digits[0] = '8';
  first.request.digits[0] = '9';
  const current = structuredClone(first.snapshot);
  first.snapshot.review = 'edited';
  assert.throws(() => pages.inspect(first.snapshot, 'ø0'));
  const stale = async page => assert.equal((await page).diagnostic.code, 'stale-reference');
  await stale(pages.page(request, { cursor }));
  await stale(pages.page(find, { mode: 'includeProposals', cursor }));
  await stale(pages.page(find, { limit: 2, cursor }));
  await stale(service().page(find, { cursor }));
  await stale(pages.page(find, { cursor: 'unknown' }));
  for (const k in versions) {
    versions[k] = 'later';
    await stale(pages.page(find, { cursor }));
    assert.throws(() => pages.inspect(current, 'ø0'));
    assert.throws(() => pages.exportCollection(current));
    versions[k] = rev[k];
  }
  output.confirmed.reverse();
  await stale(pages.page(find, { cursor }));
  output.confirmed.reverse();
  const next = await pages.page(find, { cursor });
  assert.deepEqual(next.confirmed.map(g => g.hits[0].occurrenceId), ['ø3', 'ø4']);
  await stale(pages.page(find, { cursor }));
  const race = await pages.page(find);
  const answers = await Promise.all([1, 2].map(() => pages.page(find, { cursor: race.cursor })));
  assert.equal(answers.filter(r => r.diagnostic?.code === 'stale-reference').length, 1);
  const renewed = await pages.page(find);
  await registry.restore([pin]);
  await stale(pages.page(find, { cursor: renewed.cursor }));
  assert.deepEqual((await service().page(find)).confirmed, first.confirmed);
});

test('a concurrent relabel, failed restore, approval loss or switch with colliding ids drops the answer', async () => {
  for (const change of ['label', 'restore', 'approval', 'switch']) {
    const { host, versions, registry, pin, service, revoke } = await setup(rows(4));
    const { snapshot, cursor } = await service().page(find);
    const before = registry.revision, produce = host.produce;
    host.produce = async () => {
      const result = await produce();
      if (change === 'label') versions.review = 'new';
      if (change === 'restore') {
        await assert.rejects(registry.restore([pin, pin]));
        assert.equal(registry.revision, before);
      }
      if (change === 'approval') revoke();
      if (change === 'switch') {
        registry.reset();
        await registry.restore([pin]);
      }
      return result;
    };
    const pages = service(), answer = await pages.page(find);
    assert.equal(answer.diagnostic.code, 'stale-reference');
    assert.equal(answer.confirmed, undefined);
    assert.throws(() => pages.inspect(snapshot, 'ø0'));
    assert.equal((await pages.page(find, { cursor })).diagnostic.code, 'stale-reference');
  }
});

test('character detail answers preserve exact subjects and never upgrade missing coverage', async () => {
  const { service, output } = await setup(rows(1));
  const request = { schema: 'character-request/2', intent: 'find', subjects: [scalar('2')],
    scope: 'sameOccurrence', predicates: [present] };
  const pages = service();
  const answer = await pages.page(request);
  assert.equal(answer.schema, 'character-answer/2');
  assert.deepEqual(answer.confirmed[0].hits[0].subject, scalar('2'));
  const glyph = { kind: 'glyph', fileDigest, faceIndex: 0, glyphId: 1, axes: {} };
  request.subjects = [glyph];
  output.confirmed[0][0].subject = glyph;
  assert.deepEqual((await pages.page(request)).confirmed[0].hits[0].subject, glyph);
  glyph.faceIndex++;
  assert.ok((await pages.page(request)).diagnostic);
  request.subjects = [scalar('𐐀')];
  output.confirmed[0][0].subject = request.subjects[0];
  assert.ok((await pages.page(request)).diagnostic);
  Object.assign(output, { confirmed: [], missing: request.subjects, unresolved: ['unsupported-subject'] });
  const empty = await pages.page(request);
  assert.deepEqual(empty.unresolved, ['unsupported-subject']);
  assert.deepEqual(empty.missing, ['subjects[0]']);
  assert.equal(empty.confirmed.length, 0);
  const coverage = { schema: request.schema, intent: 'coverage', subjects: request.subjects };
  assert.equal((await pages.page(coverage)).diagnostic.code, 'unsupported-intent');
});

test('reject stale witness pointers, invalid bindings, raw host errors and path-shaped identifiers', async () => {
  const { service, output, host } = await setup(rows(1));
  const hit = output.confirmed[0][0], pages = service();
  assert.equal((await pages.page(find, { limit: 0 })).diagnostic.code, 'invalid-limit');
  assert.equal((await pages.page({ ...find, invalid: sensitive })).diagnostic.code, 'invalid-request');
  for (const entry of [hit, hit.witnesses[0]]) {
    const key = entry === hit ? 'identityRevision' : 'revision';
    entry[key]++;
    assert.ok((await pages.page(find)).diagnostic);
    entry[key]--;
  }
  output.confirmed.push([hit]);
  assert.ok((await pages.page(find)).diagnostic);
  output.confirmed.pop();
  output.diagnostics = [sensitive];
  const denied = await pages.page(find);
  assert.ok(denied.diagnostic && !JSON.stringify(denied).includes(sensitive));
  host.produce = async () => { throw new Error(sensitive); };
  const failed = await service().page(find);
  assert.ok(failed.diagnostic && !JSON.stringify(failed).includes(sensitive));
  for (const id of [sensitive, 'private/fixture.png', 'source=/private/hidden.png', 'This is only a private note.']) {
    const { service: hidden } = await setup([makeRow(1, { id })]);
    const ans = await hidden().page(find);
    assert.ok(ans.diagnostic && !JSON.stringify(ans).includes(id));
  }
});

test('a structured specimen address must agree with its approved image locator', () => {
  const row = makeRow(0, { id: 'sheet-a/panel-1/g2' });
  row.locator = { kind: 'image', recordId: 'sheet-a', panelId: 'panel-1', glyphId: 'panel-1/g2' };
  const project = () => evidenceGroup([citation(row)], [row], evidenceIndex([row]), false);
  assert.equal(project().hits[0].occurrenceId, row.id);
  row.locator.glyphId = 'panel-1/g1';
  assert.throws(project);
  row.locator.glyphId = 'panel-1/g2';
  row.sourceId = 'source/path';
  assert.throws(project);
  row.sourceId = 's';
  row.claims[0].partId = 'private prose';
  const c = citation(row);
  c.witnesses[0].partId = row.claims[0].partId;
  assert.throws(() => evidenceGroup([c], [row], evidenceIndex([row]), false));
});
