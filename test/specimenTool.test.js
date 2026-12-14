// The reference tool's specimen and label actions (src/agent/referenceTools.js,
// docs/design/specimen-ingestion.md): a specimen page read into a record with panel crops for the
// model, the model's labels and judged scores marked judged, measured values kept, and the record
// saved with the project as references/<id>.json and read back on open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { checkRecord } from '../src/reference/index.js';

const PAGE = new Uint8Array(readFileSync(new URL('../evals/images/specimen-page.png', import.meta.url)));
const tools = createModelTools(registry);

async function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes: PAGE, width: 640, height: 1410, name: 'specimen.png' });
  shelf.keep(att);
  const call = async (/** @type {any} */ input) => tools.dispatch(session, 'reference', input);
  return { session, att, shelf, call };
}

test('specimen reads the page into a record and shows the model each panel to label, with its glyphs by line', async () => {
  const { session, att, call } = await setup();
  const r = await call({ action: 'specimen', image: att.ref, id: 'synthetic-page', source: { title: 'Synthetic', licence: 'test' } });
  assert.equal(r.isError, false, String(r.content));
  const blocks = /** @type {any[]} */ (r.content);
  const text = JSON.parse(blocks.find((b) => b.type === 'text').text);
  assert.deepEqual(text.panels.map((/** @type {any} */ p) => p.kind), ['detailPanel', 'characterSetPanel', 'styleComparisonPanel', 'detailPanel', 'settingPanel']);
  assert.equal(blocks.filter((b) => b.type === 'image').length, 4, 'the detail, character-set and style panels; not the setting');
  const cs = text.images.find((/** @type {any} */ i) => i.panel === 'panel-2');
  assert.equal(cs.lines.length, 3);
  assert.deepEqual(cs.lines[0].slice(0, 2), ['panel-2/g1', 'panel-2/g2'], 'left to right');
  assert.ok(text.toJudge.includes('classification:genre'));
  const rec = session.state.references.get('synthetic-page');
  assert.equal(rec.source.title, 'Synthetic');
  assert.match(rec.source.note, /ask the person/, 'a missing address is flagged, never invented');
  assert.match(r.cli, /^reference \{"action":"specimen"/);
});

test('label records the judgement as judged, and refuses to overwrite a measured position', async () => {
  const { session, att, call } = await setup();
  await call({ action: 'specimen', image: att.ref, id: 'synthetic-page' });
  let r = await call({ action: 'label', id: 'synthetic-page', labels: { 'panel-2/g1': '0' }, kinds: { 'panel-5': 'characterSetPanel' }, judged: [{ category: 'classification:genre', set: 'panel-2', position: 'display', grade: 3, evidence: ['panel-2/g1'] }, { category: 'design-quality:weight', set: 'panel-2', note: 'even' }], traits: [{ concept: 'specimen:i-dot', statement: 'three dot shapes', evidence: ['panel-2/g2'] }] });
  assert.equal(r.isError, false, String(r.content));
  const rec = session.state.references.get('synthetic-page');
  assert.deepEqual(checkRecord(rec), []);
  assert.equal(rec.glyphs.find((/** @type {any} */ g) => g.id === 'panel-2/g1').character, '0');
  const p5 = rec.panels.find((/** @type {any} */ p) => p.id === 'panel-5');
  assert.deepEqual([p5.kind, p5.measuredKind, p5.basis], ['characterSetPanel', 'settingPanel', 'judged']);
  const genre = rec.scores.find((/** @type {any} */ c) => c.category === 'classification:genre' && c.set === 'panel-2');
  assert.deepEqual([genre.basis, genre.position.value, genre.grade], ['judged', 'display', 3]);
  const weight = rec.scores.find((/** @type {any} */ c) => c.category === 'design-quality:weight' && c.set === 'panel-2');
  assert.equal(weight.basis, 'measured', 'a note on a measured score keeps it measured');
  assert.match(weight.note, /even$/);
  assert.equal(rec.traits.at(-1).basis, 'judged');

  r = await call({ action: 'label', id: 'synthetic-page', judged: [{ category: 'design-quality:weight', set: 'panel-2', position: 'Black' }] });
  assert.equal(r.isError, true);
  assert.match(String(r.content), /is measured/);
  r = await call({ action: 'label', id: 'synthetic-page', labels: { 'panel-9/g1': 'x' } });
  assert.match(String(r.content), /no glyph panel-9\/g1/);
  r = await call({ action: 'label', id: 'nope' });
  assert.match(String(r.content), /records: synthetic-page/);
  r = await call({ action: 'label', id: 'synthetic-page', judged: [{ category: 'design-quality:colour', grade: 2 }] });
  assert.match(String(r.content), /not a rubric category/);
});

test('a record is saved with the project as references/<id>.json and comes back on open', async () => {
  const rootFS = createMemoryFS();
  const store = createProjectStore(rootFS);
  const { session, att, shelf, call } = await setup();
  const files = createFileService({ store, session, attachments: shelf, now: () => 1765465200000, newSessionId: () => 'test0001' });
  await call({ action: 'specimen', image: att.ref, id: 'synthetic-page' });
  await call({ action: 'label', id: 'synthetic-page', labels: { 'panel-2/g1': '0' } });
  const saved = await files.save();
  const path = (await rootFS.list('')).find((p) => p.endsWith(`/${saved.saved}/references/synthetic-page.json`));
  assert.ok(path, 'references/synthetic-page.json is in the project folder');
  assert.equal(session.state.referencesDirty, false);

  const other = createSession({ font: createSampleFont(), glyph: 'n' });
  const files2 = createFileService({ store, session: other, now: () => 1765465200000, newSessionId: () => 'test0002' });
  const out = await files2.open({ project: saved.projectId });
  assert.ok(out.notes.some((/** @type {string} */ n) => /1 reference record: synthetic-page/.test(n)));
  assert.equal(other.state.references.get('synthetic-page').glyphs.find((/** @type {any} */ g) => g.id === 'panel-2/g1').character, '0');
});
