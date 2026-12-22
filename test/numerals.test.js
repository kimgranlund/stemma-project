// Labelled numeral extraction (#791), from measured pages to revision-bound
// observations. The synthetic shapes give known boxes and widths independent of the reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestOf } from '../src/core/digest.js';
import { vocab } from '../src/vocab/index.js';
import { encodeRGBPNG, decodeImage, ingestSpecimen, extractNumerals, specimenLocators,
  confirmedDetail, checkObservations } from '../src/reference/index.js';
import { ballSampler } from '../src/reference/ballSamples.js';
import { specimenPage } from './fixtures/specimenPage.js';

const source = { url: null, title: 'Numerals', how: 'drawn', licence: 'fixture', captured: '2026-12-22', note: 'synthetic' };
const at = '2026-12-22T00:00:00Z';
async function fixture({ width, height, rgba }) {
  const bytes = await encodeRGBPNG(width, height, rgba);
  const record = ingestSpecimen(await decodeImage(bytes), { id: 'test', source, hash: await digestOf(bytes) });
  const options = { sourceId: 'test', release: null, images: [bytes], vocab, decode: decodeImage, at };
  return { record, options };
}

// Four isolated shapes in two rows, each a 32 px bulb on a 10 px stroke leading
// into a wider stem. The second column leaves the bulb at an angle.
function page(scale, reverse) {
  const width = 360 * scale, height = 320 * scale, rgba = new Uint8ClampedArray(width * height * 4);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const x = (i + 0.5) / scale, y = (j + 0.5) / scale;
    const a = x < 180 ? x - 65 : x - 215, b = y < 160 ? y - 65 : y - 205;
    const along = x < 180 ? a : 0.8 * a + 0.6 * b, across = x < 180 ? b : 0.8 * b - 0.6 * a;
    const on = Math.hypot(a, b) <= 16 || (along >= 0 && along < 61 && Math.abs(across) < 5) || (a >= 44 && a < 63 && b > 0 && b < 68);
    const v = x < 20 || y < 22 || x >= 340 || y >= 298 ? 128 : on !== reverse ? 0 : 255;
    rgba.set([v, v, v, 255], 4 * (i + j * width));
  }
  return { width, height, rgba };
}

async function reviewed(record) {
  const locators = await specimenLocators(record);
  return new Map(record.glyphs.map(g => [g.id, { glyphId: g.id, recordDigest: locators.get(g.id).recordDigest,
    character: g.character, role: 'digit', by: 'tester', at, reason: 'isolated in fixture', status: 'accepted', disputed: false }]));
}

for (const scale of [1, 2]) for (const reverse of [false, true]) {
  test(`repeated figures, offset panel, two rows and local widths at ${scale}x, reversed ${reverse}`, async () => {
    const { record, options } = await fixture(page(scale, reverse));
    const boxes = [[49, 49, 128, 133], [199, 49, 278, 133], [49, 189, 128, 273], [199, 189, 278, 273]];
    assert.deepEqual(record.glyphs.map(g => g.box), boxes.map(b => b.map(v => v * scale)));
    for (const g of record.glyphs) {
      g.character = '2';
      g.style = g.line === 1 ? 'light' : 'bold';
    }
    const reviews = await reviewed(record);
    Object.assign(reviews.get('panel-1/g2'), { alternate: 'ss01', form: 'lining', spacing: 'tabular', features: { ss01: 1 } });
    const before = JSON.stringify(record);
    const { observations, pins } = await extractNumerals(record, { ...options, reviews });
    assert.equal(JSON.stringify(record), before);
    assert.deepEqual(checkObservations(observations, { pins, vocab }), []);
    assert.equal(new Set(observations.map(o => o.id)).size, 4);
    assert.deepEqual(observations.map(o => o.instance.styleId), ['light', 'light', 'bold', 'bold']);
    assert.equal(observations[1].instance.alternate, 'ss01');
    assert.deepEqual(observations[1].instance.features, { ss01: 1 });
    assert.ok(observations.every(o => confirmedDetail(o, '2')));
    for (const [i, o] of observations.entries()) {
      assert.equal(o.locator.glyphId, record.glyphs[i].id);
      assert.equal(o.locator.panelId, 'panel-1');
      assert.deepEqual(o.locator.box, boxes[i].map(v => v * scale));
      const claim = o.claims.find(c => c.concept === 'specimen:ball-terminal');
      assert.equal(claim.partId, o.parts[0].id);
      assert.ok(!confirmedDetail(o, '2', claim.partId, [claim.concept]));
      const { measurement: m, method } = claim.history[0];
      if (i % 2 && scale === 1) { assert.equal(m, undefined, 'unstable neck at low resolution'); continue; }
      assert.equal(method, 'local normal sections');
      assert.equal(m.unit, 'px');
      assert.equal(m.axis, 'y-down');
      assert.ok(Math.abs(m.diameter - 32 * scale) <= 1 && Math.abs(m.stroke - 10 * scale) <= 1);
      const cx = (i % 2 ? 215 : 65) * scale, cy = (i < 2 ? 65 : 205) * scale;
      assert.ok(Math.hypot(m.diameterAt[0] - cx, m.diameterAt[1] - cy) < 4 * scale);
      const dx = i % 2 ? 0.8 : 1, dy = i % 2 ? 0.6 : 0;
      assert.ok(Math.hypot(m.strokeAt[0] - cx - 25.6 * scale * dx, m.strokeAt[1] - cy - 25.6 * scale * dy) < 3);
      assert.ok(Math.abs(m.diameter / m.stroke - 3.2) < 0.1);
    }
  });
}

test('correcting a label keeps measurements but invalidates old reviews, citations and image bytes', async () => {
  const { record, options } = await fixture(page(1, false));
  const first = record.glyphs[0];
  first.character = '3';
  first.measures.balls[0].toStroke = 1000;
  const reviews = await reviewed(record);
  const previous = await extractNumerals(record, { ...options, reviews });
  const reopened = JSON.parse(JSON.stringify(record));
  reopened.glyphs[0].character = '2';
  const corrected = await extractNumerals(reopened, options);
  assert.deepEqual(reopened.glyphs[0].measures, first.measures);
  assert.deepEqual(corrected.observations[0].claims[0].history[0].measurement, previous.observations[0].claims[0].history[0].measurement);
  assert.equal(corrected.observations[0].identity[0].character, '2');
  assert.ok(!confirmedDetail(corrected.observations[0], '2'));
  assert.match(checkObservations(previous.observations, { pins: corrected.pins, vocab }).join(), /recordDigest/);
  await assert.rejects(extractNumerals(reopened, { ...options, reviews }), /recordDigest/);
  const replacement = await fixture(page(1, true));
  await assert.rejects(extractNumerals(record, { ...replacement.options, decode: () => assert.fail('decoded before hash') }), /hash/);
  await assert.rejects(extractNumerals(record, { ...options, decode: async () => page(2, false) }), /dimensions/);
  replacement.record.glyphs[0].character = '3';
  const next = await extractNumerals(JSON.parse(JSON.stringify(replacement.record)), replacement.options);
  assert.match(checkObservations(previous.observations, { pins: next.pins, vocab }).join(), /imageHash/);
});

test('a review belongs to one occurrence and does not revive a disputed or rejected label', async () => {
  const { record, options } = await fixture(page(1, false));
  for (const g of record.glyphs) g.character = '5';
  const reviews = await reviewed(record);
  const [a, b, c, d] = [...reviews.values()];
  b.disputed = true;
  c.status = 'rejected';
  d.status = 'pending';
  const work = extractNumerals(record, { ...options, reviews });
  a.status = 'rejected';
  record.glyphs[0].character = '3';
  const { observations } = await work;
  assert.deepEqual(observations.map(o => confirmedDetail(o, '5')), [true, false, false, false]);
  record.glyphs[0].character = '5';
  reviews.set(b.glyphId, a);
  await assert.rejects(extractNumerals(record, { ...options, reviews }), /reviews/);
});

test('captions, prices, page numbers, fused strings and degraded shapes cannot confirm a digit', async () => {
  const { record, options } = await fixture(specimenPage());
  const gs = record.glyphs;
  const one = id => gs.find(g => g.id === id);
  const caption = record.panels[1].captions[0];
  gs.forEach(g => { g.character = '2'; });
  gs[0].character = '$9';
  one('panel-2/g1').character = '23';
  one('panel-2/g2').fused = true;
  const reviews = await reviewed(record);
  for (const [id, role] of [['g3', 'caption'], ['g4', 'page-number'], ['g5', 'degraded'], ['g17', 'clipped']]) {
    reviews.get('panel-2/' + id).role = role;
  }
  const { observations, flags } = await extractNumerals(record, { ...options, reviews });
  assert.ok(flags.some(f => f.glyphId === caption && f.reason === 'caption'));
  for (const reason of ['price', 'page-number', 'caption', 'fused', 'clipped', 'degraded']) assert.ok(flags.some(f => f.reason === reason));
  for (const { glyphId } of flags) {
    const row = observations.find(o => o.locator.glyphId === glyphId);
    if (row) {
      assert.ok(!confirmedDetail(row, '2'));
      assert.ok(row.claims.every(c => !c.history[0].measurement));
    }
  }
  for (const id of ['panel-2/g5', 'panel-2/g17']) {
    const row = observations.find(o => o.locator.glyphId === id);
    assert.equal(row.claims[0].concept, 'specimen:ball-terminal');
    assert.equal(row.claims[0].history[0].measurement, undefined);
  }
  assert.ok(observations.some(o => o.claims.some(c => c.concept === 'specimen:round-part')));
  assert.ok(observations.some(o => o.claims.some(c => c.concept === 'specimen:line-fill')));
});

test('a disconnected dot, two incoming strokes or a tiny bulb cannot supply a local ratio', () => {
  for (const kind of ['dot', 'through', 'tiny']) {
    const mask = new Uint8Array(100 * 80);
    const r = kind === 'tiny' ? 4 : 14;
    for (let y = 0; y < 80; y++) for (let x = 0; x < 100; x++) {
      if (Math.hypot(x - 35, y - 40) <= r || ((kind === 'through' || x > 35 + r + 2) && Math.abs(y - 40) <= 4)) mask[y * 100 + x] = 1;
    }
    assert.equal(ballSampler({ mask, width: 100, height: 80 }, [0, 0, 100, 80])(35, 40, r), null);
  }
});

test('a panel cutting through a bulb cannot supply a reviewed digit or a ratio', async () => {
  const img = page(1, false);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < 52; x++) {
    img.rgba.set([128, 128, 128, 255], 4 * (y * img.width + x));
  }
  const { record, options } = await fixture(img);
  const g = record.glyphs[0];
  assert.equal(g.box[0], 52);
  g.character = '5';
  const { observations, flags } = await extractNumerals(record, { ...options, reviews: await reviewed(record) });
  assert.ok(flags.some(f => f.glyphId === g.id && f.reason === 'clipped'));
  assert.ok(!confirmedDetail(observations[0], '5'));
  assert.ok(observations[0].claims.every(c => !c.history[0].measurement));
});

test('a second page keeps its own hash and page index through a JSON round trip', async () => {
  const { record, options } = await fixture(page(1, false));
  const second = await fixture(page(1, true));
  const g = second.record.glyphs[0], panel = second.record.panels[0];
  g.character = '3';
  g.id = 'second/g1';
  g.panel = 'second';
  record.glyphs.push(g);
  record.panels.push({ ...panel, image: 1, id: g.panel, glyphs: [g.id] });
  record.images.push(...second.record.images);
  options.images.push(...second.options.images);
  const { observations } = await extractNumerals(JSON.parse(JSON.stringify(record)), options);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].locator.page, 1);
  assert.equal(observations[0].locator.imageHash, record.images[1].hash);
  assert.equal(observations[0].claims[0].history[0].measurement.stroke, 10);
});

test('a gradual flare is not a local stroke, even when adjacent cuts look alike', async () => {
  for (const scale of [1, 2]) for (const slope of [0, 4, 6]) {
    const width = 200 * scale, height = 160 * scale, rgba = new Uint8ClampedArray(width * height * 4);
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const x = (i + 0.5) / scale - 50, y = (j + 0.5) / scale - 50;
      const half = slope ? Math.max(3, 11 - (x - 20) / slope) : 3;
      const on = Math.hypot(x, y) <= 20 || (x >= 0 && x < 95 && Math.abs(y) < half) || (x >= 82 && x < 97 && y > -3 && y < 80);
      const v = on ? 0 : 255;
      rgba.set([v, v, v, 255], 4 * (i + j * width));
    }
    const { record, options } = await fixture({ width, height, rgba });
    record.glyphs[0].character = '2';
    const { observations } = await extractNumerals(record, options);
    const claim = observations[0].claims.find(c => c.concept === 'specimen:ball-terminal');
    assert.equal(claim.history[0].measurement?.stroke, slope ? undefined : 6 * scale, `scale ${scale}, taper 1/${slope}`);
  }
});
