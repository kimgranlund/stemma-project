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
  assert.equal(text.images[0].panel, 'panel-2', 'character sets are shown first');
  const cs = text.images.find((/** @type {any} */ i) => i.panel === 'panel-2');
  assert.equal(cs.lines.length, 3);
  assert.deepEqual(cs.lines[0].slice(0, 2), ['panel-2/g1', 'panel-2/g2'], 'left to right');
  assert.ok(text.toJudge.includes('classification:genre'));
  const rec = session.state.references.get('synthetic-page');
  assert.equal(rec.source.title, 'Synthetic');
  assert.match(rec.source.note, /ask the person/, 'a missing address is flagged, never invented');
  assert.match(r.cli, /^reference \{"action":"specimen"/);

  const again = await call({ action: 'specimen', image: att.ref, id: 'synthetic-page' });
  assert.match(String(again.content), /already a record/, 'a second read never drops the first silently');
  const replaced = await call({ action: 'specimen', image: att.ref, id: 'synthetic-page', replace: true });
  assert.equal(replaced.isError, false, String(replaced.content));
  const withUrl = await call({ action: 'specimen', image: att.ref, id: 'with-url', source: { url: 'https://example.com/page' } });
  assert.equal(withUrl.isError, false, String(withUrl.content));
  assert.equal(session.state.references.get('with-url').source.note, undefined, 'a given address needs no note asking for one');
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
  assert.equal(weight.confidence, 1, 'and keeps its confidence');
  assert.deepEqual(weight.judged, ['note']);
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

  const before = JSON.stringify(session.state.references.get('synthetic-page'));
  const refused = async (/** @type {any} */ input, /** @type {RegExp} */ why) => {
    const res = await call({ action: 'label', id: 'synthetic-page', ...input });
    assert.equal(res.isError, true, JSON.stringify(input));
    assert.match(String(res.content), why);
    assert.equal(JSON.stringify(session.state.references.get('synthetic-page')), before, 'a refused call changes nothing');
  };
  await refused({ labels: { 'panel-2/g2': 'i' }, judged: [{ category: 'design-quality:weight', set: 'panel-2', grade: 0 }] }, /measured with grade/);
  await refused({ judged: [{ category: 'design-quality:weight', set: 'panel-77', position: 'Black' }] }, /not a set or panel/);
  await refused({ kinds: { 'panel-5': 'banana' } }, /not a panel kind/);
  await refused({ labels: { 'panel-2/g2': null } }, /give the character/);
  await refused({ labels: { 'panel-2/g2': '' } }, /give the character/);
  await refused({ traits: [{ concept: 'nonsense:thing', statement: 'x' }] }, /not in the vocabulary/);
  await refused({ traits: [{ concept: 'specimen:i-dot' }] }, /needs a statement/);

  const withheld = session.state.references.get('synthetic-page').scores.find((/** @type {any} */ c) => c.basis === 'measured' && c.grade == null && c.set === 'panel-2');
  assert.ok(withheld, 'the page has a measured score with its grade withheld'); {
    r = await call({ action: 'label', id: 'synthetic-page', judged: [{ category: withheld.category, set: 'panel-2', grade: 3 }] });
    assert.equal(r.isError, false, String(r.content));
    r = await call({ action: 'label', id: 'synthetic-page', judged: [{ category: withheld.category, set: 'panel-2', grade: 2 }] });
    assert.equal(r.isError, false, 'the model may change a grade it gave itself');
    assert.equal(session.state.references.get('synthetic-page').scores.find((/** @type {any} */ c) => c.category === withheld.category && c.set === 'panel-2').grade, 2);
  }
  r = await call({ action: 'label', id: 'synthetic-page', kinds: { 'panel-5': 'textPanel' } });
  r = await call({ action: 'label', id: 'synthetic-page', kinds: { 'panel-5': 'settingPanel' } });
  const back = session.state.references.get('synthetic-page').panels.find((/** @type {any} */ p) => p.id === 'panel-5');
  assert.deepEqual([back.kind, back.measuredKind, back.basis], ['settingPanel', undefined, 'measured'], 'the measured kind survives a second correction and comes back');
  r = await call({ action: 'label', id: 'synthetic-page', traits: [{ concept: 'lineFill', statement: 'drawn in bars' }] });
  assert.equal(session.state.references.get('synthetic-page').traits.at(-1).concept, 'specimen:line-fill', 'a code name is stored as its concept id');
});

test('a record is saved with the project as references/<id>.json and comes back on open', async () => {
  const rootFS = createMemoryFS();
  const store = createProjectStore(rootFS);
  const { session, att, shelf, call } = await setup();
  const files = createFileService({ store, session, attachments: shelf, now: () => 1765465200000, newSessionId: () => 'test0001' });
  await call({ action: 'specimen', image: att.ref, id: 'synthetic-page' });
  await call({ action: 'label', id: 'synthetic-page', labels: { 'panel-2/g1': '0' } });
  assert.equal(files.dirty(), true, 'an unsaved record makes the project unsaved');
  const realSave = store.save;
  store.save = async () => { throw new Error('disk full'); };
  await assert.rejects(files.save(), /disk full/);
  store.save = realSave;
  assert.equal(files.dirty(), true, 'a failed save leaves the record unsaved');
  const saved = await files.save();
  const path = (await rootFS.list('')).find((p) => p.endsWith(`/${saved.saved}/references/synthetic-page.json`));
  assert.ok(path, 'references/synthetic-page.json is in the project folder');
  assert.equal(files.dirty(), false);

  const other = createSession({ font: createSampleFont(), glyph: 'n' });
  const files2 = createFileService({ store, session: other, now: () => 1765465200000, newSessionId: () => 'test0002' });
  const out = await files2.open({ project: saved.projectId });
  assert.ok(out.notes.some((/** @type {string} */ n) => /1 reference record: synthetic-page/.test(n)));
  assert.equal(other.state.references.get('synthetic-page').glyphs.find((/** @type {any} */ g) => g.id === 'panel-2/g1').character, '0');

  assert.equal(files2.dirty(), false, 'records read on open count as saved');
  let emitted = 0;
  other.subscribe(() => { emitted++; });
  const empty = await tools.dispatch(other, 'reference', { action: 'label', id: 'synthetic-page' });
  assert.match(String(empty.content), /had none/);
  assert.equal(files2.dirty(), false, 'an empty label changes nothing');
  await tools.dispatch(other, 'reference', { action: 'label', id: 'synthetic-page', labels: { 'panel-2/g2': 'i' } });
  assert.equal(files2.dirty(), true);
  assert.ok(emitted > 0, 'the session tells listeners, so the save indicator updates');
});

test('open refuses a reference file that is not a sound record or whose id is not its name', async () => {
  const rootFS = createMemoryFS();
  const store = createProjectStore(rootFS);
  const { session, att, shelf, call } = await setup();
  const files = createFileService({ store, session, attachments: shelf, now: () => 1765465200000, newSessionId: () => 'test0001' });
  await call({ action: 'specimen', image: att.ref, id: 'synthetic-page' });
  const saved = await files.save();
  const good = (await rootFS.list('')).find((p) => p.endsWith('/references/synthetic-page.json'));
  const dir = good.slice(0, -'synthetic-page.json'.length);
  const rec = JSON.parse(new TextDecoder().decode(await rootFS.read(good)));
  await rootFS.write(`${dir}evil.json`, JSON.stringify({ ...rec, id: '../../../evil' }));
  await rootFS.write(`${dir}other.json`, JSON.stringify(rec));
  await rootFS.write(`${dir}junk.json`, '[1,2]');
  await rootFS.write(`${dir}crash.json`, JSON.stringify({ ...rec, id: 'crash', glyphs: 5 }));
  await rootFS.write(`${dir}empty.json`, JSON.stringify({ schema: rec.schema, id: 'empty', source: rec.source }));
  await rootFS.write(`${dir}nullglyph.json`, JSON.stringify({ ...rec, id: 'nullglyph', glyphs: [null] }));

  const other = createSession({ font: createSampleFont(), glyph: 'n' });
  const files2 = createFileService({ store, session: other, now: () => 1765465200000, newSessionId: () => 'test0002' });
  const out = await files2.open({ project: saved.projectId });
  assert.deepEqual([...other.state.references.keys()], ['synthetic-page']);
  assert.deepEqual(out.problems.map((/** @type {any} */ p) => p.file.split('/').pop()).sort(), ['crash.json', 'empty.json', 'evil.json', 'junk.json', 'nullglyph.json', 'other.json']);
  assert.ok((await rootFS.list('')).every((p) => !p.endsWith('/evil.json') || p.startsWith(dir)), 'nothing is written outside references/');
});

test('a fused glyph is named in the specimen output and takes a label of every letter it holds (#313)', async () => {
  const { encodePalettePNG } = await import('../src/reference/index.js');
  // A swash round two rows of four letters, black on white.
  const W = 300, H = 300, idx = new Uint8Array(W * H).fill(1);
  const ink = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) idx[y * W + x] = 0; };
  // An open ring, like a C, with no straight edge a panel could be read from.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.hypot(x - 150, y - 150), a = Math.abs(Math.atan2(y - 150, x - 150));
    if (r >= 120 && r <= 132 && a > 0.5) idx[y * W + x] = 0;
  }
  for (const top of [90, 170]) for (let i = 0; i < 4; i++) ink(70 + i * 45, top, 88 + i * 45, top + 40);
  const bytes = await encodePalettePNG(W, H, idx, [[0, 0, 0], [255, 255, 255]]);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes, width: W, height: H, name: 'lockup.png' });
  shelf.keep(att);
  const call = async (/** @type {any} */ input) => tools.dispatch(session, 'reference', input);
  const r = await call({ action: 'specimen', image: att.ref, id: 'lockup', source: { title: 'Lockup', licence: 'test' } });
  assert.equal(r.isError, false, String(r.content));
  const text = JSON.parse(/** @type {any[]} */ (r.content).find((b) => b.type === 'text').text);
  assert.equal(text.fused.length, 1);
  const rec = session.state.references.get('lockup');
  const other = rec.glyphs.find((/** @type {any} */ g) => !g.fused);
  assert.ok(other, 'the letters inside the swash are in the record, not dropped as captions');
  const ok = await call({ action: 'label', id: 'lockup', labels: { [text.fused[0]]: 'Lubalin' } });
  assert.equal(ok.isError, false, String(ok.content));
  const no = await call({ action: 'label', id: 'lockup', labels: { [other.id]: 'Lubalin' } });
  assert.equal(no.isError, true, 'a single glyph still takes one to four characters');
});

test('a lettering composition is shown to the model, with each shape\'s box in the crop', async () => {
  const { encodePalettePNG } = await import('../src/reference/index.js');
  // Seven diagonal words of three monoline strokes, side by side, black on white: each one's box
  // holds most of the others, and none touches another.
  const W = 400, H = 400, R = Math.SQRT1_2, idx = new Uint8Array(W * H).fill(1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const px = x + 0.5 - W / 2, py = y + 0.5 - H / 2, t = (px + py) * R;
    for (let k = 0; k < 7; k++) {
      const s = (px - py) * R - (k - 3) * 50;
      if (Math.abs(s) >= 17 || t < -100 || t >= 100) continue;
      if (t < -94 || Math.abs(s) < 3 || Math.abs(s - 14) < 3 || Math.abs(s + 14) < 3) idx[y * W + x] = 0;
    }
  }
  const bytes = await encodePalettePNG(W, H, idx, [[0, 0, 0], [255, 255, 255]]);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes, width: W, height: H, name: 'lettering.png' });
  shelf.keep(att);
  const r = await tools.dispatch(session, 'reference', { action: 'specimen', image: att.ref, id: 'lettering', source: { title: 'Lettering', licence: 'test' } });
  assert.equal(r.isError, false, String(r.content));
  const blocks = /** @type {any[]} */ (r.content);
  const text = JSON.parse(blocks.find((b) => b.type === 'text').text);
  assert.equal(text.panels[0].kind, 'settingPanel');
  assert.ok(text.panels[0].tags.includes('lettering'));
  assert.equal(blocks.filter((b) => b.type === 'image').length, 1, 'shown, though a setting');
  assert.equal(text.fused.length, 7);
  const boxes = text.images[0].boxes;
  assert.equal(Object.keys(boxes).length, 7);
  for (const b of Object.values(boxes)) assert.ok(b[0] >= 0 && b[2] <= W && b[0] < b[2] && b[1] < b[3]);
});

test('a lettering crop keeps its colour; a type specimen crop stays grey', async () => {
  const { encodePalettePNG, decodeImage } = await import('../src/reference/index.js');
  // The seven diagonal words again, red and blue in turn: the crop the model sees shows both.
  const W = 400, H = 400, R = Math.SQRT1_2, idx = new Uint8Array(W * H).fill(2);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const px = x + 0.5 - W / 2, py = y + 0.5 - H / 2, t = (px + py) * R;
    for (let k = 0; k < 7; k++) {
      const s = (px - py) * R - (k - 3) * 50;
      if (Math.abs(s) >= 17 || t < -100 || t >= 100) continue;
      if (t < -94 || Math.abs(s) < 3 || Math.abs(s - 14) < 3 || Math.abs(s + 14) < 3) idx[y * W + x] = k % 2;
    }
  }
  const bytes = await encodePalettePNG(W, H, idx, [[200, 20, 30], [20, 40, 190], [255, 255, 255]]);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes, width: W, height: H, name: 'lettering.png' });
  shelf.keep(att);
  const r = await tools.dispatch(session, 'reference', { action: 'specimen', image: att.ref, id: 'lettering', source: { title: 'Lettering', licence: 'test' } });
  assert.equal(r.isError, false, String(r.content));
  const hues = async (/** @type {any} */ block) => {
    const img = await decodeImage(Uint8Array.from(atob(block.source.data), (c) => c.charCodeAt(0)));
    let red = 0, blue = 0;
    for (let i = 0; i < img.rgba.length; i += 4) {
      if (img.rgba[i] > img.rgba[i + 2] + 80) red++;
      if (img.rgba[i + 2] > img.rgba[i] + 80) blue++;
    }
    return { red, blue };
  };
  const block = /** @type {any[]} */ (r.content).find((b) => b.type === 'image');
  const shown = await hues(block);
  assert.ok(shown.red > 500 && shown.blue > 500, JSON.stringify(shown));
  // In full colour, not a palette: the red is the red that was drawn.
  const crop = await decodeImage(Uint8Array.from(atob(block.source.data), (c) => c.charCodeAt(0)));
  const reds = new Set();
  for (let i = 0; i < crop.rgba.length; i += 4) if (crop.rgba[i] > crop.rgba[i + 2] + 80) reds.add(crop.rgba.slice(i, i + 3).join());
  assert.deepEqual([...reds], ['200,20,30']);
  // A type specimen page is read in grey, as before.
  const { call, att: page } = await setup();
  const s = await call({ action: 'specimen', image: page.ref, id: 'page', source: { title: 'Page', licence: 'test' } });
  for (const b of /** @type {any[]} */ (s.content).filter((b) => b.type === 'image')) assert.deepEqual(await hues(b), { red: 0, blue: 0 });
});

test('a transparent image is cropped onto white, not black', async () => {
  const { encodeRGBPNG, decodeImage } = await import('../src/reference/index.js');
  // A grey letter block on clear pixels stored as black (0,0,0,0): the crop's paper must read white.
  const W = 200, H = 120, rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ink = (x >= 40 && x < 60 && y >= 20 && y < 100) || (x >= 120 && x < 140 && y >= 20 && y < 100) || (y >= 20 && y < 36 && x >= 40 && x < 140);
    if (ink) rgba.set([20, 20, 20, 255], (y * W + x) * 4);
  }
  const bytes = await encodeRGBPNG(W, H, rgba);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes, width: W, height: H, name: 'clear.png' });
  shelf.keep(att);
  const r = await tools.dispatch(session, 'reference', { action: 'specimen', image: att.ref, id: 'clear', source: { title: 'Clear', licence: 'test' } });
  assert.equal(r.isError, false, String(r.content));
  const images = /** @type {any[]} */ (r.content).filter((b) => b.type === 'image');
  assert.ok(images.length, 'a crop is shown');
  for (const b of images) {
    const crop = await decodeImage(Uint8Array.from(atob(b.source.data), (c) => c.charCodeAt(0)));
    assert.equal(crop.rgba[0], 255, 'the corner is paper, white');
  }
});

test('a transparent lettering image is cropped in colour onto white; a tall panel is capped at 1,568 px', async () => {
  const { encodeRGBPNG, decodeImage } = await import('../src/reference/index.js');
  // The seven diagonal words, red and blue in turn, on clear pixels stored as black, in a panel
  // taller than the chat's long edge.
  const W = 400, H = 1800, R = Math.SQRT1_2, rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const px = x + 0.5 - W / 2, py = (y % 400) + 0.5 - 200, t = (px + py) * R;
    for (let k = 0; k < 7; k++) {
      const s = (px - py) * R - (k - 3) * 50;
      if (Math.abs(s) >= 17 || t < -100 || t >= 100) continue;
      if (t < -94 || Math.abs(s) < 3 || Math.abs(s - 14) < 3 || Math.abs(s + 14) < 3) rgba.set(k % 2 ? [20, 40, 190, 255] : [200, 20, 30, 255], (y * W + x) * 4);
    }
  }
  const bytes = await encodeRGBPNG(W, H, rgba);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes, width: W, height: H, name: 'clear-lettering.png' });
  shelf.keep(att);
  const r = await tools.dispatch(session, 'reference', { action: 'specimen', image: att.ref, id: 'clear-lettering', source: { title: 'Clear', licence: 'test' } });
  assert.equal(r.isError, false, String(r.content));
  const text = JSON.parse(/** @type {any[]} */ (r.content).find((b) => b.type === 'text').text);
  const lettering = text.images.findIndex((/** @type {any} */ i) => text.panels.find((/** @type {any} */ p) => p.id === i.panel)?.tags.includes('lettering'));
  assert.ok(lettering >= 0, JSON.stringify(text.panels));
  const block = /** @type {any[]} */ (r.content).filter((b) => b.type === 'image')[lettering];
  const crop = await decodeImage(Uint8Array.from(atob(block.source.data), (c) => c.charCodeAt(0)));
  assert.ok(crop.height <= 1568 && crop.width <= 768, `${crop.width}×${crop.height}`);
  assert.deepEqual([...crop.rgba.slice(0, 3)], [255, 255, 255], 'the corner is paper, white');
  let red = 0, blue = 0;
  for (let i = 0; i < crop.rgba.length; i += 4) { if (crop.rgba[i] > crop.rgba[i + 2] + 80) red++; if (crop.rgba[i + 2] > crop.rgba[i] + 80) blue++; }
  assert.ok(red > 500 && blue > 500, JSON.stringify({ red, blue }));
});
