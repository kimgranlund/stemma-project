// reference strokes (src/reference/strokes.js, src/agent/referenceTools.js, issue #339): the reader
// rebuilds lettering as the strokes a letterer drew, one addStroke per stroke, with nodes at ends,
// corners and extremes and one width per rule, not as a trace of the ink's edge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { checkGlyph } from '../src/core/checks.js';
import { ring, renderPNG, MONO_H as H, MONO_HO } from './fixtures/referenceShapes.js';

/** @param {number[][][]} shapes @param {string} glyph */
async function placed(shapes, glyph) {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const bytes = await renderPNG(shapes, { width: 560, height: 560, k: 0.7, ox: 30, oy: 520 });
  const att = await makeAttachment({ bytes, width: 560, height: 560, name: `${glyph}.png` });
  shelf.keep(att);
  await runCommand(session, `reference {"action":"calibrate","image":"${att.ref}","glyph":"${glyph}","height":700,"left":0}`);
  return session;
}

const light = (/** @type {any} */ session, /** @type {string} */ glyph) => session.font.glyphs[glyph].layers['m-light'];
const findings = (/** @type {any} */ session, /** @type {string} */ glyph) => checkGlyph(session.font.glyphs[glyph]).filter((w) => w.master === 'm-light').map((w) => w.code);

test('strokes reads an H as two plumb stems and a level bar of one width, out to the ink\'s ends', async () => {
  const session = await placed(H, 'H.r');
  const r = /** @type {any} */ (await runCommand(session, 'reference {"action":"strokes","glyph":"H.r","apply":false}'));
  assert.equal(r.count, 3);
  assert.equal(r.rules.length, 1);
  assert.ok(Math.abs(r.rules[0].width - 80) <= 2, `rule ${r.rules[0].width}`);
  const [a, b, bar] = r.strokes;
  for (const s of [a, b]) {
    assert.equal(s.points.length, 2, 'a stem is one line');
    assert.equal(s.points[0][0], s.points[1][0], 'plumb');
    const ys = s.points.map((/** @type {number[]} */ p) => p[1]).sort((x, y) => x - y);
    assert.ok(ys[0] <= 4 && ys[1] >= 696, `a butt cap reaches the ink's ends: ${ys}`);
    assert.equal(s.cap, 'butt');
  }
  assert.deepEqual([a.points[0][0], b.points[0][0]].map((x) => Math.round(x / 10)), [4, 36], 'stem centres at 40 and 360');
  assert.equal(bar.points[0][1], bar.points[1][1], 'the bar is level');
  assert.equal(light(session, 'H.r').paths.length, 0, 'apply: false draws nothing');
});

test('strokes draws an O as one closed stroke with smooth nodes at its four extremes, and the check is clean', async () => {
  const session = await placed(ring(350, 350, 340, 260), 'O.r');
  const r = /** @type {any} */ (await runCommand(session, 'reference {"action":"strokes","glyph":"O.r","apply":false}'));
  assert.equal(r.count, 1);
  const [o] = r.strokes;
  assert.equal(o.closed, true);
  assert.equal(o.cap, undefined, 'a closed stroke has no cap');
  const nodes = o.points.filter((/** @type {any[]} */ p) => p[2] !== 'o');
  assert.equal(nodes.length, 4);
  assert.ok(nodes.every((/** @type {any[]} */ p) => p[2] === 'smooth'));
  // The ink spans 0–700, so the centre line runs 700 × 40 / 680 in from each side (within 3 pixels).
  const xs = nodes.map((/** @type {number[]} */ p) => p[0]), want = (700 * 40) / 680;
  assert.ok(Math.abs(Math.min(...xs) - want) <= 4 && Math.abs(Math.max(...xs) - (700 - want)) <= 4, `${xs}`);

  await runCommand(session, 'reference {"action":"strokes","glyph":"O.r"}');
  assert.equal(light(session, 'O.r').paths.length, 2, 'an outer and an inner path');
  assert.deepEqual(findings(session, 'O.r'), []);
});

test('the H drawn from its strokes passes the check, and one undo takes the whole drawing back', async () => {
  const session = await placed(H, 'H.r');
  const r = /** @type {any} */ (await runCommand(session, 'reference {"action":"strokes","glyph":"H.r"}'));
  assert.equal(r.applied.applied, true);
  assert.equal(light(session, 'H.r').paths.length, 3, 'each stroke is its own path');
  assert.deepEqual(findings(session, 'H.r'), []);
  await runCommand(session, 'undo');
  assert.equal(light(session, 'H.r').paths.length, 0);
  assert.ok(light(session, 'H.r').backgroundImage, 'the calibration stays');
});

test('strokes refuses before calibrate and over existing paths, and says what to do instead', async () => {
  const session = await placed(H, 'H.r');
  await assert.rejects(runCommand(session, 'reference {"action":"strokes","glyph":"n"}'), /calibrate first/);
  await runCommand(session, 'reference {"action":"strokes","glyph":"H.r"}');
  await assert.rejects(runCommand(session, 'reference {"action":"strokes","glyph":"H.r"}'), /pass replace: true/);
  const again = /** @type {any} */ (await runCommand(session, 'reference {"action":"strokes","glyph":"H.r","replace":true}'));
  assert.equal(again.count, 3);
  assert.equal(light(session, 'H.r').paths.length, 3, 'replaced, not added to');
  await assert.rejects(runCommand(session, 'reference {"action":"strokes","glyph":"H.r","region":[120,450,280,650],"replace":true}'), /no strokes in the region/);
});

test('the strokes eval image is rendered from MONO_HO', async () => {
  const { readFileSync } = await import('node:fs');
  const file = new Uint8Array(readFileSync(new URL('../evals/images/monoline-ho.png', import.meta.url)));
  assert.deepEqual(file, await renderPNG(MONO_HO, { width: 900, height: 560, k: 0.7, ox: 30, oy: 520 }), 'evals/images/monoline-ho.png is rendered from MONO_HO');
});
