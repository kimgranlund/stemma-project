// Offline font capture (#792). This Stemma fixture maps "1" to a plain stem (gid 1).
// Its ss01 alternate (gid 2) swells into a terminal 200 units across on an 80-unit stem.
import { captureFontDigit } from '../scripts/capture-font-digit.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLayer } from '../src/core/model.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { compileVariable } from '../src/export/variable.js';
import { digestOf } from '../src/core/digest.js';
import { checkObservations, confirmedDetail } from '../src/reference/index.js';
import { vocab } from '../src/vocab/index.js';

function fixture() {
  const font = createSampleFont();
  font.masters[0].ufo = { dir: 'Light.ufo' };
  font.glyphs = {};
  for (const name of ['one', 'one.ss01']) {
    const layers = {};
    for (const master of font.masters) {
      const half = master.name === 'Light' ? 40 : 60;
      const points = [[300 - half, 700], [180, 580], [180, 500], [300 - half, 580],
        [300 - half, 0], [300 + half, 0], [300 + half, 700]];
      if (name === 'one.ss01') points.splice(4, 2, [300 - half, 200],
        [200, 180, 'o'], [200, 140, 'o'], [200, 100],
        [200, 45, 'o'], [245, 0, 'o'], [300, 0],
        [355, 0, 'o'], [400, 45, 'o'], [400, 100],
        [400, 140, 'o'], [400, 180, 'o'], [300 + half, 200]);
      layers[master.id] = makeLayer(name, master.id, 600, [{ closed: true, points }]);
    }
    font.glyphs[name] = { name, unicodes: name === 'one' ? [49] : [], category: 'Number', layers };
  }
  return font;
}
const project = fixture();
const tree = new Map([['Light.ufo/features.fea', 'feature ss01 { sub one by one.ss01; } ss01;']]);
const { font: { bytes } } = await compileVariable(project, { tree, now: 1700000000000 });
const request = { sourceId: 'synthetic', release: '1.0', permissions: { process: true },
  fileDigest: await digestOf(bytes), digit: '1', expectedGlyphId: 1, faceIndex: 0,
  familyId: 'sample', styleId: 'light', form: 'lining', spacing: 'proportional',
  at: '2026-12-22T00:00:00Z', ppem: 250 };
const ball = { id: 'foot', box: [200, 0, 400, 350], x: 300, bulbY: 100, stemY: 300 };
const alternate = { features: { ss01: 1 }, expectedGlyphId: 2, ball };
const capture = options => captureFontDigit({ ...request, ...options }, () => bytes);
const value = r => r.observation.claims[0].history[0].measurement;

test('the verified default and ss01 result have different pins, outlines and identities', async () => {
  const before = structuredClone(project);
  const plain = await capture(), alt = await capture(alternate);
  assert.deepEqual(await capture(alternate), alt);
  assert.deepEqual(project, before);
  assert.equal(plain.observation.locator.glyphId, 1);
  assert.deepEqual(plain.observation.locator.box, [180, 0, 340, 700]);
  assert.equal(alt.observation.locator.glyphId, 2);
  assert.deepEqual(alt.observation.locator.box, [180, 0, 400, 700]);
  assert.notEqual(plain.rasterDigest, alt.rasterDigest);
  assert.notEqual(plain.observation.id, alt.observation.id);
  assert.deepEqual(plain.observation.instance.features, {});
  assert.equal(plain.observation.instance.alternate, 'default');
  assert.deepEqual(alt.observation.instance.features, { ss01: 1 });
  assert.equal(alt.observation.instance.alternate, 'ss01');
  assert.equal(alt.observation.instance.form, 'lining');
  assert.equal(alt.observation.locator.fileDigest, request.fileDigest);
  assert.equal(alt.observation.identity[0].character, '1');
  assert.equal(confirmedDetail(alt.observation, '1'), false);
  const rows = [plain.observation, alt.observation];
  const pins = new Map([[rows[0].id, plain.pin], [rows[1].id, alt.pin]]);
  assert.deepEqual(checkObservations(JSON.parse(JSON.stringify(rows)), { pins, vocab }), []);
  rows[0].locator.glyphId = 2;
  assert.match(checkObservations(rows, { pins, vocab }).join(), /locator.glyphId/);
});

test('axis defaults and supplied coordinates describe the rendered instance', async () => {
  const light = await capture(alternate);
  const bold = await capture({ ...alternate, axes: { wght: 700 } });
  assert.deepEqual(light.observation.instance.axes, { wght: 300 });
  assert.deepEqual(bold.observation.instance.axes, { wght: 700 });
  assert.notEqual(light.observation.id, bold.observation.id);
  assert.notEqual(light.rasterDigest, bold.rasterDigest);
  assert.equal(value(light).stroke, 80);
  assert.equal(value(bold).stroke, 120);
  await assert.rejects(capture({ axes: { wght: 800 } }), /axis wght/);
  await assert.rejects(capture({ axes: { wdth: 20 } }), /axis wdth/);
});

test('two independently rasterized sizes preserve the fixture’s 200:80 ball ratio within five percent', async () => {
  const small = await capture({ ...alternate, ppem: 125 }), large = await capture({ ...alternate, ppem: 500 });
  const ratios = [small, large].map(r => {
    const m = value(r);
    assert.equal(m.unit, 'fontUnit');
    assert.equal(m.axis, 'y-up');
    assert.ok(Math.abs(m.diameter - 200) <= 8 && Math.abs(m.stroke - 80) <= 8);
    assert.ok(Math.abs(m.diameter / m.stroke / 2.5 - 1) < 0.05);
    return m.diameter / m.stroke;
  });
  assert.ok(Math.abs(ratios[0] / ratios[1] - 1) < 0.05);
  assert.notEqual(small.rasterDigest, large.rasterDigest);
  assert.notEqual(small.observation.id, large.observation.id);
  for (const options of [{ ppem: 24 }, { ball: { ...ball, box: [230, 0, 400, 350] } },
    { ball: { ...ball, box: [200, 20, 400, 350] } }, { ball: { ...ball, bulbY: 25 } }, { ball: { ...ball, x: 220 } }, { ball: { ...ball, stemY: 100 } }]) {
    const result = await capture({ ...alternate, ...options });
    assert.deepEqual(result.observation.claims, []);
    assert.ok(result.withheld);
  }
});

test('neither a locally flat row in the flare nor an off-centre probe can supply a stroke width', async () => {
  for (const patch of [{ stemY: 140 }, { stemY: 150 }, { x: 332 }]) {
    const result = await capture({ ...alternate, ball: { ...ball, ...patch } });
    assert.deepEqual(result.observation.claims, [], JSON.stringify(patch));
    assert.ok(result.withheld);
  }
});

test('no substitution, absent digits, wrong face or fallback cannot stand in for the requested selection', async () => {
  await assert.rejects(capture({ digit: '3' }), /missing/);
  await assert.rejects(capture({ features: { ss02: 1 } }), /did not substitute/);
  await assert.rejects(capture({ features: { ss01: 1, ss02: 1 } }), /features/);
  await assert.rejects(capture({ ...alternate, expectedGlyphId: 1 }), /expectedGlyphId/);
  await assert.rejects(capture({ expectedGlyphId: 2 }), /expectedGlyphId/);
  await assert.rejects(capture({ faceIndex: 1 }), /faceIndex/);
  await assert.rejects(captureFontDigit(request, () => bytes.slice(1)), /fileDigest/);
});

test('no read before processing permission', async () => {
  let reads = 0;
  for (const permissions of [undefined, {}, { process: false }, { process: 'yes' }]) {
    await assert.rejects(captureFontDigit({ ...request, permissions }, () => { reads++; return bytes; }), /permissions.process/);
  }
  assert.equal(reads, 0);
});
