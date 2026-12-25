// Fill with lines, the hatch pattern (GitHub #499): straight parallel lines at one angle, a step
// apart, each master hatched on its own (Kim, 18 December 2026). The lines must lie inside the
// outline, be even, and be refused with a reason rather than drawn as nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { makeLayer, flattenPath } from '../src/core/model.js';
import { polygonArea, pointInPolygon } from '../src/core/geometry.js';
import { fillLines, partsOfShape } from '../src/treatments/fillLines.js';
import { hatchParts, hatchStem } from '../src/treatments/hatchLines.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { glyphAtPlaces, PER_MASTER, BAKED_PER_MASTER } from '../src/core/interpolate.js';
import { designAxesOf } from '../src/core/designspace.js';
import { encodeLayers, decodeLayer } from '../src/workers/snapshot.js';
import { handleTask } from '../src/workers/tasks.js';
import { glyphAtInPool } from '../src/workers/jobs.js';
import { flatPaths } from '../src/export/outlines.js';
import { inkOutline, pathOps } from '../src/pathops/index.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { createMemoryFS } from '../src/store/fs.js';
import { loadProject, saveProject } from '../src/store/project.js';

/** @import { Vec } from '../src/core/types.js' */

const poly = (/** @type {number[][]} */ pts) => pts.map(([x, y]) => ({ x, y }));
const rect = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);

/** Letters drawn as one outline each (counterclockwise) with their counters (clockwise). */
const LETTERS = {
  H: [poly([[0, 0], [80, 0], [80, 320], [320, 320], [320, 0], [400, 0], [400, 700], [320, 700], [320, 380], [80, 380], [80, 700], [0, 700]])],
  E: [poly([[0, 0], [400, 0], [400, 70], [80, 70], [80, 315], [340, 315], [340, 385], [80, 385], [80, 630], [400, 630], [400, 700], [0, 700]])],
  T: [poly([[160, 0], [240, 0], [240, 630], [400, 630], [400, 700], [0, 700], [0, 630], [160, 630]])],
  // A pointed A with a counter: the apex is a sharp tip.
  A: [poly([[0, 0], [90, 0], [140, 200], [260, 200], [310, 0], [400, 0], [230, 700], [170, 700]]), poly([[200, 560], [245, 280], [155, 280]])],
};

/** The parts of the sample font's glyph in one master, as fill with lines reads them. */
function sampleParts(/** @type {string} */ glyph, /** @type {string} */ master) {
  const layer = createSampleFont().glyphs[glyph].layers[master];
  return partsOfShape(layer.paths.filter((/** @type {any} */ p) => p.closed).map((/** @type {any} */ p) => flattenPath(p, 12)));
}

/** Whether p lies inside the even-odd shape or within 0.01 of its outline. */
function onOrInside(/** @type {Vec} */ p, /** @type {Vec[][]} */ contours) {
  if (contours.filter((k) => pointInPolygon(p, k)).length % 2 === 1) return true;
  for (const k of contours) {
    for (let i = 0; i < k.length; i++) {
      const a = k[i], b = k[(i + 1) % k.length], dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y) < 0.01) return true;
    }
  }
  return false;
}

/** The ink of the shape between two offsets across the lines, by its chords at fine steps. */
function stripArea(/** @type {Vec[][]} */ contours, /** @type {number} */ angle, /** @type {number} */ a, /** @type {number} */ b) {
  const t = (angle * Math.PI) / 180, d = { x: Math.cos(t), y: Math.sin(t) }, n = { x: -d.y, y: d.x };
  const steps = 64;
  let area = 0;
  for (let i = 0; i < steps; i++) {
    const c = a + ((i + 0.5) / steps) * (b - a);
    const hits = [];
    for (const k of contours) {
      for (let e = 0; e < k.length; e++) {
        const p = k[e], q = k[(e + 1) % k.length];
        const fp = p.x * n.x + p.y * n.y - c, fq = q.x * n.x + q.y * n.y - c;
        if ((fp < 0) !== (fq < 0)) { const u = fp / (fp - fq); hits.push((p.x + (q.x - p.x) * u) * d.x + (p.y + (q.y - p.y) * u) * d.y); }
      }
    }
    hits.sort((x, y) => x - y);
    for (let h = 0; h + 1 < hits.length; h += 2) area += (hits[h + 1] - hits[h]) * ((b - a) / steps);
  }
  return area;
}

/** Check one hatch: inside the outline, its area the strips' ink, each line's band exactly the weight. */
function checkHatch(/** @type {string} */ what, /** @type {Vec[][]} */ contours, /** @type {any[]} */ parts, /** @type {number} */ angle, /** @type {number} */ step, /** @type {number} */ weight) {
  const r = hatchParts(parts, { angle, step, weight, where: what });
  assert.ok(r.ok, `${what}: ${!r.ok && r.reason}`);
  if (!r.ok) return r;
  const t = (angle * Math.PI) / 180, n = { x: -Math.sin(t), y: Math.cos(t) };
  const across = (/** @type {Vec} */ p) => p.x * n.x + p.y * n.y;
  let lo = Infinity, hi = -Infinity;
  for (const part of parts) for (const p of part.outer) { lo = Math.min(lo, across(p)); hi = Math.max(hi, across(p)); }
  let drawn = 0, ink = 0;
  for (const piece of r.lines) {
    for (const k of piece) for (const p of k) assert.ok(onOrInside(p, contours), `${what}: a line point (${p.x.toFixed(1)}, ${p.y.toFixed(1)}) lies outside the outline`);
    drawn += piece.reduce((sum, k, i) => sum + Math.abs(polygonArea(k)) * (i ? -1 : 1), 0);
  }
  const mid = (lo + hi) / 2;
  for (let j = 0; j < r.lineCount; j++) {
    const c = mid + (j - (r.lineCount - 1) / 2) * step;
    ink += stripArea(contours, angle, c - weight / 2, c + weight / 2);
  }
  const slack = 0.005 * ink + (r.dropped * weight * weight) / 4;
  assert.ok(Math.abs(drawn - ink) <= slack, `${what}: the lines hold ${drawn.toFixed(1)} of ink where the strips cross ${ink.toFixed(1)}`);
  // Every line's band across is exactly its weight wide at its place, so the gaps are step − weight.
  const bands = new Map();
  for (const piece of r.lines) {
    const fs = piece[0].map(across);
    const j = Math.round((Math.min(...fs) + weight / 2 - mid) / step + (r.lineCount - 1) / 2);
    const band = bands.get(j) ?? [Infinity, -Infinity];
    bands.set(j, [Math.min(band[0], ...fs), Math.max(band[1], ...fs)]);
  }
  for (const [j, [a, b]] of bands) {
    const c = mid + (j - (r.lineCount - 1) / 2) * step;
    assert.ok(a >= c - weight / 2 - 1e-6 && b <= c + weight / 2 + 1e-6, `${what}: line ${j} stays in its strip`);
  }
  const full = [...bands.values()].filter(([a, b]) => Math.abs(b - a - weight) < 1e-6).length;
  assert.ok(full >= 0.8 * bands.size, `${what}: most lines span their whole weight (${full} of ${bands.size})`);
  return r;
}

test('hatch lines lie inside the outline, hold the strips\' ink and keep their gaps, on the sample o, n and v and on H, E, T and a pointed A (#499)', () => {
  for (const glyph of ['o', 'n', 'v']) {
    for (const master of ['m-light', 'm-bold']) {
      const parts = sampleParts(glyph, master);
      const contours = parts.flatMap((p) => [p.outer, ...p.counters]);
      const stem = hatchStem(parts);
      for (const angle of [0, 30, 45, 90]) checkHatch(`${glyph} ${master} at ${angle}°`, contours, parts, angle, 0.2 * stem, 0.08 * stem);
    }
  }
  for (const [name, contours] of Object.entries(LETTERS)) {
    const parts = partsOfShape(contours);
    const stem = hatchStem(parts);
    assert.ok(Math.abs(stem - 80) < 4 || name === 'A', `${name}: stem ${stem}`);
    for (const angle of [0, 30, 45, 90]) checkHatch(`${name} at ${angle}°`, contours, parts, angle, 0.2 * stem, 0.08 * stem);
  }
});

test('hatch edge cases: an outline edge on a strip edge, a counter inside one strip, contours run the part\'s way (#499)', () => {
  // A square whose bottom edge lies exactly on the lowest strip's lower edge: 100 high, step 25,
  // weight 5, horizontal lines at 12.5 + 25k, so the strips run 10..15, 35..40, ...; move the square
  // so its foot is at y = 10.
  const square = [rect(0, 10, 100, 100)];
  let r = hatchParts(partsOfShape(square), { angle: 0, step: 25, weight: 5, where: 'the square' });
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.lineCount, 4);
    assert.equal(r.lines.length, 4, 'one piece a line, the lowest included');
    for (const piece of r.lines) assert.equal(piece[0].length, 4, 'each piece a four-point bar');
  }
  // A ring with a counter so small it lies wholly inside one strip: the piece keeps it as a hole.
  const ring = [rect(0, 0, 100, 100), rect(48, 59, 4, 4).reverse()];
  r = hatchParts(partsOfShape(ring), { angle: 0, step: 25, weight: 12, where: 'the ring' });
  assert.ok(r.ok);
  if (r.ok) {
    const holed = r.lines.filter((piece) => piece.length === 2);
    assert.equal(holed.length, 1, 'the middle line keeps the counter as a hole');
    assert.ok(polygonArea(holed[0][0]) > 0 && polygonArea(holed[0][1]) < 0, 'the piece runs counterclockwise and its hole clockwise');
  }
  // A ringed part narrower than one strip (a degree sign under a heavy hatch) is one piece with its
  // counter once, not twice, or the counter would fill in.
  const degree = [rect(0, 5, 10, 10), rect(3, 8, 4, 4).reverse(), rect(50, 0, 10, 20)];
  r = hatchParts(partsOfShape(degree), { angle: 0, step: 15, weight: 12, where: 'the degree sign' });
  assert.ok(r.ok);
  if (r.ok) {
    const ringed = r.lines.filter((piece) => piece.length > 1);
    assert.equal(ringed.length, 1);
    assert.equal(ringed[0].length, 2, 'the outline and its counter, each once');
  }
  // Upright lines through a notch whose tip lies on a strip edge (x 110, the strip 107..110): both
  // halves of that line are drawn, at 90° and at 180° turned the other way, not lost as a sliver.
  const notched = [poly([[50, -3], [267, -3], [267, 605], [50, 605], [50, 417], [110, 301], [50, 185]])];
  r = hatchParts(partsOfShape(notched), { angle: 90, step: 10, weight: 3, where: 'the notched box' });
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.dropped, 0, 'no line lost');
    const at110 = r.lines.filter((piece) => piece[0].every((p) => p.x >= 107 - 1e-9 && p.x <= 110 + 1e-9));
    assert.equal(at110.length, 1, 'the line at x 107 to 110 is one piece, the notch\'s tip touching its edge');
    // 3 × 608 less the notch's corner in the strip (a triangle 3 wide and 11.6 high).
    assert.ok(Math.abs(polygonArea(at110[0][0]) - (3 * 608 - 17.4)) < 0.5, `area ${polygonArea(at110[0][0])}`);
  }
  const turned = [poly([[-3, 50], [-3, 267], [605, 267], [605, 50], [417, 50], [301, 110], [185, 50]])];
  r = hatchParts(partsOfShape(turned), { angle: 180, step: 10, weight: 3, where: 'the turned box' });
  assert.ok(r.ok && r.dropped === 0, JSON.stringify(r.ok ? { dropped: r.dropped } : r));
  // The same with typed decimals, where a strip edge lands a rounding error off the tip (223.99999999999997
  // against 224): still no line lost.
  const off = [poly([[50, -3], [267, -3], [267, 605], [50, 605], [50, 417], [224, 301], [50, 185]])];
  r = hatchParts(partsOfShape(off), { angle: 90, step: 9.2, weight: 2.2, where: 'the notched box' });
  assert.ok(r.ok && r.dropped === 0, JSON.stringify(r.ok ? { dropped: r.dropped } : r));
  if (r.ok) assert.ok(r.lines.some((piece) => piece[0].every((p) => p.x >= 221.8 - 1e-6 && p.x <= 224 + 1e-6)), 'the strip 221.8 to 224 is drawn');
  // A clockwise outline (sign −1) gives clockwise pieces.
  r = hatchParts(partsOfShape([rect(0, 0, 100, 100).reverse()]), { angle: 30, step: 20, weight: 6, where: 'the square' });
  assert.ok(r.ok);
  if (r.ok) for (const piece of r.lines) assert.ok(polygonArea(piece[0]) < 0);
});

test('hatch refuses, with a next step, what would draw nothing or too much (#499)', () => {
  const parts = partsOfShape(LETTERS.H);
  const refused = (/** @type {any} */ o, /** @type {RegExp} */ why) => {
    const r = hatchParts(parts, { angle: 0, step: 20, weight: 6, where: 'H', ...o });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.reason, why);
  };
  refused({ step: 6 }, /no wider than the weight of 6, so the lines would touch; use a wider step or a lighter weight/);
  refused({ step: 900 }, /wider than H across the lines \(700\), so nothing would be drawn; use a step under 700/);
  refused({ step: 1.5, weight: 1 }, /gives 466 lines over H, more than 120; use a step of at least 5.83/);
  // Lines so thin against a ragged shape that every piece is a sliver: a comb of 0.2-unit teeth.
  const comb = partsOfShape([poly([[0, 0], [1000, 0], [1000, 1], ...Array.from({ length: 50 }, (_, i) => [[1000 - 20 * i, 1], [1000 - 20 * i, 2], [990 - 20 * i, 2], [990 - 20 * i, 1]]).flat(), [0, 1]])]);
  const r = hatchParts(comb, { angle: 90, step: 20, weight: 15, where: 'the comb' });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /every line of the comb is a sliver at a weight of 15; use a lighter weight or a smaller step/);
  const layer = makeLayer('H', 'm', 500, []);
  layer.paths = [{ id: 'p1', closed: true, points: LETTERS.H[0].map((p, i) => ({ id: `n${i}`, ...p, kind: 'node', nodeType: 'corner' })) }];
  const bad = fillLines.plan(layer, 'shape:*', { pattern: 'hatch', angle: NaN }, {});
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /angle is the lines' direction in degrees from 0 to 180, such as 45/);
});

test('the sample o hatched draws in both masters, warns that it does not blend, and the existing checks refuse its instance (#499)', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const r = await runCommand(s, 'apply fillLines o --pattern hatch --angle 30');
  assert.equal(r.applied, true, JSON.stringify(r.skipped));
  assert.deepEqual(r.params, { pattern: 'hatch', weight: '0.08stem', angle: 30, step: '0.2stem' }, 'only the params hatch uses are echoed');
  assert.ok(r.warnings.some((/** @type {string} */ w) => w.startsWith('hatchDoesNotBlend: o carries a hatch')), JSON.stringify(r.warnings));
  const lives = s.font.masters.map((m) => liveLayer(s.font.glyphs.o.layers[m.id], treatmentEnv(s.font, m.id)));
  for (const l of lives) {
    assert.deepEqual(l.skipped, []);
    assert.ok(l.layer.paths.length > 20);
  }
  const facts = lives[0].applied[0];
  assert.equal(facts.pattern, 'hatch');
  // The Cuts pane offers only the params a hatch reads.
  const { treatmentsModel } = await import('../src/ui/panels/treatments.js');
  const hid = s.font.glyphs.o.layers['m-light'].treatments[0].id;
  const pane = treatmentsModel(s.tools.cuts('o', { master: 'Light' }), s.tools.tune([hid], { glyph: 'o' }), { fillLines: fillLines.params.properties });
  assert.deepEqual(pane.params.map((p) => p.name), ['pattern', 'weight', 'angle', 'step']);
  assert.equal(facts.angle, 30);
  assert.ok(Math.abs(facts.step - 0.2 * facts.stem) < 0.02 && facts.lineCount > 20);
  const mid = await s.tools.interpolate('o', { at: ['wght=500'] });
  assert.equal(mid.places[0].problem, PER_MASTER);
  // Through the worker pool too: the worker reads the same live outline and refuses the same way.
  const { handleTask } = await import('../src/workers/tasks.js');
  const { createWorkerPool } = await import('../src/workers/pool.js');
  const factory = () => {
    const w = { onmessage: (/** @type {any} */ _e) => {}, postMessage(/** @type {any} */ msg) { const data = structuredClone(msg); setTimeout(() => w.onmessage({ data: { id: data.id, ok: true, result: handleTask(data.task) } })); }, terminate() {} };
    return w;
  };
  const pool = createWorkerPool({ size: 2, factory });
  const pooled = createSession({ font: structuredClone(s.font), glyph: 'o', pool });
  const inPool = await pooled.tools.interpolate('o', { at: ['wght=500'] });
  assert.equal(inPool.ranIn, 'workers');
  assert.equal(inPool.places[0].problem, PER_MASTER);
  pool.terminate();
  const { compileVariable } = await import('../src/export/variable.js');
  await assert.rejects(compileVariable(s.font), /not compatible between the masters: o/);
  // tune takes an angle and a step, and labels the angle as a plain number, not in units.
  const id = s.font.glyphs.o.layers['m-light'].treatments[0].id;
  const tuned = await runCommand(s, `tune ${id} --angle 60 --step 14`);
  assert.equal(tuned.applied, true, JSON.stringify(tuned));
  assert.match(tuned.why, /angle 60, step 14 units/);
  assert.deepEqual(Object.keys(tuned.placements[0].effective).sort(), ['angle', 'pattern', 'step', 'weight']);
  assert.equal(tuned.placements[0].perMaster.Bold.angle, 60);
  assert.ok(tuned.warnings?.some((/** @type {string} */ w) => w.startsWith('hatchDoesNotBlend: o')), 'a tune warns too');
  // Bake keeps each master's own lines.
  const counts = s.font.masters.map((m) => liveLayer(s.font.glyphs.o.layers[m.id], treatmentEnv(s.font, m.id)).layer.paths.length);
  const baked = /** @type {any} */ (s.tools.edit([{ op: 'bakeTreatments', glyph: 'o', args: { ids: [id] }, allMasters: true }]));
  assert.equal(baked.applied, true, JSON.stringify(baked).slice(0, 300));
  assert.ok(baked.warnings.some((/** @type {string} */ w) => w.startsWith('hatchDoesNotBlend: o')), 'baking a hatch says so too');
  assert.deepEqual(s.font.masters.map((m) => s.font.glyphs.o.layers[m.id].paths.length), counts, 'each master keeps its own lines as outlines');
});

/** The T hatched so that both masters happen to draw 50 lines, with a composite U of it and a slant for the variable italic. */
async function hatchedTee() {
  const { teeFont } = await import('./helpers.js');
  const font = /** @type {any} */ (teeFont());
  font.defaultMaster = 'm-light';
  font.settings = { font: { derivedStyles: { 'm-light': { angle: 9 } } } };
  const s = createSession({ font, glyph: 'T' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'U', width: 520 } }, { op: 'addComponent', glyph: 'U', args: { base: 'T' } }], { why: 'Test' });
  s.canvas.setGlyph('T');
  const r = await runCommand(s, 'apply fillLines T --pattern hatch --angle 0 --step 14 --weight 5');
  assert.equal(r.applied, true, JSON.stringify(r.skipped));
  const counts = s.font.masters.map((m) => liveLayer(s.font.glyphs.T.layers[m.id], treatmentEnv(s.font, m.id)).layer.paths.length);
  assert.deepEqual(counts, [50, 50], 'the T\'s masters happen to give the same 50 lines');
  return s;
}
const inlinePool = () => /** @type {any} */ ({ size: 1, run: async (/** @type {any} */ task) => handleTask(structuredClone(task)) });

test('a live hatch does not blend even where the masters\' counts match: the page, the pool and every export (#540)', async () => {
  const s = await hatchedTee();
  const pooled = createSession({ font: s.font, glyph: 'T', pool: inlinePool() });
  for (const x of [s, pooled]) {
    const r = await x.tools.interpolate('T', { at: ['wght=500', 'Light'] });
    assert.equal(r.places[0].problem, PER_MASTER);
    assert.equal(r.places[1].problem, undefined, 'a place on a master still draws');
    assert.equal(r.places[1].paths.length, 50, 'with its hatch');
  }
  // A composite blends its base's stored outline here, as the canvas draws it.
  const u = (await s.tools.interpolate('U', { at: ['wght=500'] })).places[0];
  assert.equal(u.problem, undefined);
  assert.equal(u.paths.length, 2, 'the T\'s two outlines, no lines');
  const { compileVariable } = await import('../src/export/variable.js');
  await assert.rejects(compileVariable(s.font), /1 glyph is not compatible between the masters: T .*drawn per master/);
  await assert.rejects(compileVariable(s.font, { italic: true }), /2 glyphs are not compatible between the masters: T .*U .*drawn per master/);
  const { exportTargets, resolveExportTarget } = await import('../src/export/sources.js');
  const { axes, targets: [light] } = exportTargets(s.font);
  assert.equal(resolveExportTarget(s.font, light, { axes }).layers.T.paths.length, 50, 'a master exports with its own lines');
  const between = resolveExportTarget(s.font, /** @type {any} */ ({ ...light, kind: 'instance', location: { wght: 500 } }), { axes });
  assert.deepEqual(between.problems.map((/** @type {any} */ p) => [p.glyph, p.problem]), [['T', PER_MASTER]]);
});

const bake = (/** @type {any} */ s, glyph = 'T') => /** @type {any} */ (s.tools.edit([{ op: 'bakeTreatments', glyph, args: {}, allMasters: true }], { why: 'Bake' }));
const clear = (/** @type {any} */ s, glyph = 'T', args = {}) => /** @type {any} */ (s.tools.edit([{ op: 'deleteHatchMark', glyph, args, allMasters: true }], { why: 'Clear' }));
const midOf = async (/** @type {any} */ s, glyph = 'T') => (await s.tools.interpolate(glyph, { at: ['wght=500'] })).places[0].problem;

test('a bake that is run again at its accept does not show the signal between tools (#1040)', async () => {
  const s = await hatchedTee();
  const { proposal } = /** @type {any} */ (s.tools.edit([{ op: 'bakeTreatments', glyph: 'T', args: {}, allMasters: true }], { propose: true }));
  s.tools.edit([{ op: 'setWidth', args: { width: 701 } }], { glyph: 'T' });
  const r = s.tools.commit(proposal, { byPerson: true });
  assert.deepEqual(r.accepted, ['T']);
  assert.doesNotMatch(JSON.stringify(r), /hatchBaked/);
});

test('a hatch that waited while a master was added says at its accept that it does not blend, once (#1040)', async () => {
  const hatch = { op: 'attachTreatment', glyph: 'T', args: { type: 'fillLines', target: { shape: '*' }, params: { pattern: 'hatch', step: 14, weight: 5 } } };
  const said = (/** @type {any} */ r) => (r.warnings ?? []).filter((/** @type {string} */ w) => w.startsWith('hatchDoesNotBlend: T carries a hatch')).length;
  for (const font of [false, true, 'renamed']) {
    const s = await hatchedTee();
    s.tools.edit([{ op: 'detachTreatment', glyph: 'T', args: { ids: [s.font.glyphs.T.layers['m-light'].treatments[0].id] } }, { op: 'deleteMaster', args: { master: 'm-bold' } }]);
    const steps = [...(font === true ? [{ op: 'createGlyph', args: { glyph: 'q' } }] : []), hatch, ...(font === 'renamed' ? [{ op: 'renameGlyph', args: { glyph: 'T', to: 'Tee' } }] : [])];
    const p = /** @type {any} */ (s.tools.edit(steps, { propose: true }));
    assert.equal(said(p), 0);
    s.tools.edit([{ op: 'addMaster', args: { name: 'Bold', location: { wght: 700 }, copy: 'outlines' } }]);
    const r = s.tools.commit(p.proposal, { byPerson: true });
    if (font === 'renamed') { assert.match(r.warnings.join(), /^hatchDoesNotBlend: Tee carries a hatch/); continue; }
    assert.equal(said(r), 1, `${font}`);
    assert.doesNotMatch(r.warnings.join(), / \(T\)/, 'its text begins with its name');
    // Shown by the proposal, it is not said again.
    const again = /** @type {any} */ (s.tools.edit([{ ...hatch, args: { ...hatch.args, params: { ...hatch.args.params, step: 20 } } }], { propose: true }));
    assert.equal(said(again), 1);
    s.tools.edit([{ op: 'setWidth', args: { width: 701 } }], { glyph: 'T' });
    assert.equal(said(s.tools.commit(again.proposal, { byPerson: true })), 0);
  }
});

test('a baked hatch does not blend until its mark is cleared: the page, the pool and every export (#540)', async () => {
  const s = await hatchedTee();
  const t = s.font.glyphs.T.layers['m-light'].treatments[0].id;
  const tuned = await runCommand(s, `tune ${t} --step 14`);
  assert.match(tuned.warnings.join('\n'), /hatchDoesNotBlend: T carries a hatch.*refuses it\. /);
  assert.equal(await midOf(s), PER_MASTER, 'live: the hatch is what to remove');
  const baked = bake(s);
  assert.match(baked.warnings.join('\n'), /hatchDoesNotBlend: T had a hatch.*clear the mark with deleteHatchMark/);
  assert.ok(!baked.warnings.some((/** @type {string} */ w) => w.startsWith('hatchBaked')), 'the signal to edit is not shown');
  for (const l of Object.values(s.font.glyphs.T.layers)) assert.ok(l.paths.length === 50 && l.paths.every((/** @type {any} */ p) => p.perMaster === 'bakedHatch'), 'every line keeps the mark');

  const { compileVariable } = await import('../src/export/variable.js');
  const { exportTargets, resolveExportTarget } = await import('../src/export/sources.js');
  const between = () => {
    const { axes, targets: [light] } = exportTargets(s.font);
    const at = resolveExportTarget(s.font, /** @type {any} */ ({ ...light, kind: 'instance', location: { wght: 500 } }), { axes });
    return at.problems.map((/** @type {any} */ p) => [p.glyph, p.problem]);
  };
  const pooled = createSession({ font: s.font, glyph: 'T', pool: inlinePool() });
  for (const x of [s, pooled]) {
    assert.equal(await midOf(x), BAKED_PER_MASTER);
    assert.equal(await midOf(x, 'U'), BAKED_PER_MASTER, 'a composite of it too: the mark is on the outline it places');
    const light = (await x.tools.interpolate('T', { at: ['Light'] })).places[0];
    assert.ok(light.problem === undefined && light.paths.length === 50, 'a place on a master still draws');
  }
  await assert.rejects(compileVariable(s.font), /not compatible between the masters: .*T .*baked hatch/);
  await assert.rejects(compileVariable(s.font, { italic: true }), /not compatible between the masters: .*T .*baked hatch/);
  assert.deepEqual(between().filter(([g]) => g === 'T'), [['T', BAKED_PER_MASTER]]);

  // One line still marked is enough; the mark of every line gone, all of them blend, and undo brings it back.
  const [first, ...rest] = s.font.glyphs.T.layers['m-light'].paths.map((/** @type {any} */ p) => p.id);
  assert.equal(clear(s, 'T', { paths: rest }).applied, true);
  assert.equal(await midOf(s), BAKED_PER_MASTER, `${first} is still marked`);
  const done = clear(s);
  assert.deepEqual(done.warnings, [], 'clearing the mark is the answer to the warning');
  assert.equal(await midOf(s), undefined);
  assert.equal(await midOf(s, 'U'), undefined);
  assert.deepEqual(between(), []);
  await compileVariable(s.font);
  await runCommand(s, 'undo');
  assert.equal(await midOf(s), BAKED_PER_MASTER);
});

test('cuts and the Cuts pane name the masters with a baked hatch, until the mark is cleared (#540)', async () => {
  const { treatmentsModel } = await import('../src/ui/panels/treatments.js');
  const s = await hatchedTee();
  const shown = (/** @type {any} */ x = s) => treatmentsModel(x.tools.cuts('T'), null).bakedHatch;
  assert.deepEqual(shown(), [], 'a live hatch has its own row');
  bake(s);
  assert.deepEqual(shown(), ['Light', 'Bold']);
  const font = structuredClone(s.font);
  for (const p of font.glyphs.T.layers['m-light'].paths) delete p.perMaster;
  assert.deepEqual(shown(createSession({ font, glyph: 'T' })), ['Bold'], 'also where only another master has one');
  const alone = structuredClone(s.font);
  alone.masters = alone.masters.filter((/** @type {any} */ m) => m.id === 'm-light');
  assert.deepEqual(shown(createSession({ font: alone, glyph: 'T' })), [], 'one master has nothing to blend with');
  // The model is offered the operation; one kept from it (agent: 'line') is refused to the model and not to a person.
  const steps = [{ op: 'deleteHatchMark', glyph: 'T', args: {}, scope: 'all' }];
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const { registry } = await import('../src/kernel/index.js');
  const tools = createModelTools(registry);
  const hidden = { steps: [{ op: 'setSkeleton', glyph: 'T', args: { skeleton: null } }], why: 'Forget the skeleton' };
  const refused = await tools.dispatch(s, 'edit', hidden);
  assert.ok(refused.isError && /op must be one of/.test(refused.content));
  assert.equal(tools.checkInput('edit', hidden, { by: 'person' }), null);
  const model = createSession({ font: structuredClone(s.font), glyph: 'T' });
  const asModel = await tools.dispatch(model, 'edit', { steps, why: 'Let the hatch of T blend' });
  assert.equal(asModel.isError, false, asModel.content);
  assert.deepEqual(shown(model), []);
  assert.throws(() => s.act('edit', { steps: [{ op: 'noSuchOp', args: {} }], why: 'x' }), /op must be one of/, 'a person still needs a real one');
  s.act('edit', { steps, why: 'Let the hatch of T blend' });
  assert.deepEqual(shown(), []);
});

test('deleteHatchMark: nothing marked warns, and a path no master has fails and changes nothing (#540)', async () => {
  const s = await hatchedTee();
  assert.match(clear(s).warnings.join('\n'), /noHatchMark/, 'a live hatch has no stored mark');
  bake(s);
  const before = JSON.stringify(s.font.glyphs.T);
  assert.throws(() => clear(s, 'T', { paths: ['p999'] }), /no path p999/);
  assert.equal(JSON.stringify(s.font.glyphs.T), before);
});

test('a bake that draws no hatch says nothing of one, though older baked lines are there (#540)', async () => {
  const s = await hatchedTee();
  bake(s);
  const node = s.font.glyphs.T.layers['m-light'].paths[0].points.find((/** @type {any} */ q) => q.kind === 'node').id;
  const r = /** @type {any} */ (s.tools.edit([{ op: 'attachTreatment', glyph: 'T', args: { type: 'roundCorner', target: { node }, params: { radius: 2 } }, allMasters: true }], { why: 'Round' }));
  assert.equal(liveLayer(s.font.glyphs.T.layers['m-light'], treatmentEnv(s.font, 'm-light')).applied.length, 1, 'the corner is rounded');
  for (const x of [r, bake(s)]) {
    assert.equal(x.applied, true);
    assert.deepEqual(x.warnings.filter((/** @type {string} */ w) => /hatch/i.test(w)), []);
  }
  assert.equal(await midOf(s), BAKED_PER_MASTER, 'and the older lines keep their mark');
});

test('a hatch that draws nothing is not spoken of over older baked lines, and a Glyphs file says both kinds do not interpolate (#540)', async () => {
  const { writeGlyphs } = await import('../src/store/glyphsApp/writeGlyphs.js');
  const { writeSources } = await import('../src/store/ufo.js');
  const s = await hatchedTee();
  const notes = () => writeGlyphs(s.font, writeSources(s.font, 'sources').files, 'sources').notes.join('\n');
  assert.match(notes(), /T carries a hatch, written as each master's own lines/);
  bake(s);
  assert.match(notes(), /T carries a hatch, written as each master's own lines/);
  // Lines 4 units apart and 5 thick are refused, so the hatch attached here draws nothing.
  const r = /** @type {any} */ (s.tools.edit([{ op: 'attachTreatment', glyph: 'T', args: { type: 'fillLines', target: { shape: '*' }, params: { pattern: 'hatch', step: 4, weight: 5 } }, allMasters: true }], { why: 'Hatch' }));
  assert.equal(r.applied, true);
  assert.equal(liveLayer(s.font.glyphs.T.layers['m-light'], treatmentEnv(s.font, 'm-light')).applied.length, 0, 'it draws nothing');
  assert.deepEqual(r.warnings.filter((/** @type {string} */ w) => w.startsWith('hatchDoesNotBlend')), []);
});

test('operations that rebuild a baked hatch\'s paths keep its mark, and new paths have none (#540)', () => {
  // Two overlapping squares and two open lines in both masters, with the path at one position marked as a baked hatch's.
  const square = (/** @type {number} */ x) => ({ points: [[x, 0], [x + 100, 0], [x + 100, 100], [x, 100]] });
  const withMark = (/** @type {number} */ at) => {
    const font = /** @type {any} */ (createSampleFont());
    const layers = Object.fromEntries(font.masters.map((/** @type {any} */ m) => {
      const l = makeLayer('b', m.id, 400, [square(0), square(50), { closed: false, points: [[0, 300], [100, 300], [200, 300]] }, { closed: false, points: [[0, 500], [100, 500]] }]);
      l.paths.forEach((/** @type {any} */ p, /** @type {number} */ i) => { if (i === at) p.perMaster = 'bakedHatch'; });
      return [m.id, l];
    }));
    font.glyphs.b = { name: 'b', unicodes: [], layers };
    return createSession({ font, glyph: 'b' });
  };
  const ids = withMark(0).font.glyphs.b.layers['m-light'].paths.map((/** @type {any} */ p) => ({ id: p.id, nodes: p.points.map((/** @type {any} */ q) => q.id) }));
  const marks = (/** @type {any} */ s, glyph = 'b', mid = 'm-light') => s.font.glyphs[glyph].layers[mid].paths.map((/** @type {any} */ p) => p.perMaster ?? '-');
  const run = (/** @type {any} */ s, /** @type {any} */ ...steps) => { const r = s.tools.edit(steps.map((/** @type {any} */ st) => ({ allMasters: true, ...st })), { why: 'Test' }); assert.equal(r.applied, true, JSON.stringify(r)); return s; };
  const [a, b, c, d] = ids, M = 'bakedHatch';

  assert.deepEqual(marks(run(withMark(0), { op: 'removeOverlap', args: {} })).sort(), ['-', '-', M], 'two squares merged into one');
  assert.deepEqual(marks(run(withMark(2), { op: 'removeOverlap', args: { paths: [a.id, b.id] } })).sort(), ['-', '-', M].sort(), 'the squares have none to keep');
  const inline = withMark(1);
  assert.equal(inkOutline(inline.font.glyphs.b.layers['m-light']).layer.paths.filter((/** @type {any} */ p) => p.perMaster === M).length, 1, 'the ink outline a junction bake starts from');
  assert.deepEqual(marks(run(withMark(2), { op: 'openPathAtNode', args: { id: c.nodes[1] } })), ['-', '-', M, M, '-'], 'both halves of a split line');
  for (const i of [2, 3]) assert.deepEqual(marks(run(withMark(i), { op: 'connectEnds', args: { a: c.nodes.at(-1), b: d.nodes.at(-1) } })), ['-', '-', M], 'either line marked marks the joined one');
  // Two crossing bars share only a square whose four corners are all crossings: no node of either is left.
  const bar = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) => makeLayer('x', 'm', 0, [{ points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] }]).paths[0];
  const across = bar(0, 40, 100, 20), up = { ...bar(40, 0, 20, 100), id: 'p9', points: bar(40, 0, 20, 100).points.map((q, i) => ({ ...q, id: `n${i + 10}` })) };
  for (const [x, y] of [[{ ...across, perMaster: M }, up], [across, { ...up, perMaster: M }]]) assert.deepEqual(pathOps.boolean([x], [y], 'intersection').paths.map((/** @type {any} */ p) => p.perMaster), [M], 'crossings alone');
  assert.deepEqual(pathOps.boolean([{ ...across, perMaster: M }], [{ ...up, perMaster: 'hatch' }], 'union').paths.map((/** @type {any} */ p) => p.perMaster), ['hatch'], 'a live hatch is the one to name');
  const shadow = marks(run(withMark(0), { op: 'convertPathsToShadow', args: { offset: 20, paths: [a.id] } }));
  assert.deepEqual([shadow.filter((/** @type {string} */ m) => m === M).length, shadow.at(-3)], [1, '-'], 'its shadow is marked, the others are not');
  assert.ok(!marks(run(withMark(0), { op: 'convertPathsToShadow', args: { offset: 20, paths: [b.id] } })).slice(1).includes(M), 'the shadow of a plain path is not');
  const host = run(withMark(0), { op: 'createGlyph', args: { glyph: 'host', width: 400 } }, { op: 'addComponent', glyph: 'host', args: { base: 'b' } }, { op: 'decomposeComponents', glyph: 'host', args: {} });
  assert.deepEqual(marks(host, 'host'), [M, '-', '-', '-'], 'a placement drawn out');
  const part = run(withMark(0), { op: 'convertPathsToComponent', args: { glyph: 'b', paths: [a.id], name: 'part' } });
  assert.deepEqual([marks(part, 'part'), marks(part)], [[M], ['-', '-', '-']], 'a path made into a part');
  const twin = run(withMark(0), { op: 'addMaster', args: { name: 'Twin', location: { wght: 600 }, from: 'Light', copy: 'outlines' } });
  assert.deepEqual(marks(twin, 'b', twin.font.masters.find((/** @type {any} */ m) => m.name === 'Twin').id), [M, '-', '-', '-'], 'a copied master');
  assert.deepEqual(marks(run(withMark(0), { op: 'addPath', args: square(200) })).at(-1), '-', 'a new path has none');
});

test('a baked hatch\'s mark is saved and reopened, and a live one\'s never is (#540)', async () => {
  const KEY = 'com.stemma.bakedHatchPaths';
  const s = await hatchedTee();
  const saved = async (/** @type {any} */ font) => {
    const fs = createMemoryFS();
    await saveProject(fs, font);
    const files = new Map();
    for (const p of await fs.list()) if (p.endsWith('.glif')) files.set(p, new TextDecoder().decode(/** @type {any} */ (await fs.read(p))));
    return { files, font: (await loadProject(fs)).font };
  };
  const live = await saved(s.font);
  assert.ok(![...live.files.values()].some((x) => x.includes(KEY) || x.includes('perMaster')), 'live');
  assert.ok(!JSON.stringify(live.font.glyphs).includes('perMaster'));
  bake(s);
  const baked = await saved(s.font);
  assert.equal([...baked.files].filter(([p, x]) => x.includes(KEY)).length, 2, 'the T in both masters, and no other file');
  for (const l of Object.values(baked.font.glyphs.T.layers)) assert.ok(l.paths.length === 50 && l.paths.every((/** @type {any} */ p) => p.perMaster === 'bakedHatch'));
  assert.equal(await midOf(createSession({ font: baked.font, glyph: 'T' })), BAKED_PER_MASTER);
  assert.deepEqual([...(await saved(baked.font)).files], [...baked.files], 'a second save writes the same bytes');
  clear(s);
  const cleared = await saved(s.font);
  assert.ok(![...cleared.files.values()].some((x) => x.includes(KEY)), 'cleared');
  assert.ok(!JSON.stringify(cleared.font.glyphs).includes('perMaster'));
});

test('the stored list of baked hatch paths: sorted ids, unknown ones ignored, and anything else kept as it was (#540)', () => {
  const square = (/** @type {number} */ x) => ({ points: [[x, 0], [x + 10, 0], [x + 10, 10]] });
  const layer = /** @type {any} */ (makeLayer('b', 'm1', 400, [square(0), square(20), square(40)]));
  const glyph = { name: 'b', unicodes: [], layers: { m1: layer } };
  const ids = layer.paths.map((/** @type {any} */ p) => p.id);
  assert.deepEqual(ids, ['p1', 'p5', 'p9']);
  const write = (/** @type {any} */ l) => writeGlif(glyph, l, { isDefault: true });
  const listed = (/** @type {string} */ xml) => [.../com\.stemma\.bakedHatchPaths<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)?.[1].matchAll(/<string>(.*?)<\/string>/g) ?? []].map((m) => m[1]);
  const marked = (/** @type {string[]} */ order, mark = 'bakedHatch') => ({ ...layer, paths: order.map((id) => ({ ...layer.paths.find((/** @type {any} */ p) => p.id === id), perMaster: mark })) });
  assert.deepEqual(listed(write(marked(['p9', 'p1', 'p5']))), ['p1', 'p5', 'p9'], 'sorted, whatever the path order');
  assert.ok(!write(marked(ids, 'hatch')).includes('bakedHatchPaths'), 'a live mark is never written');
  const xml = write(marked(['p5']));
  const marksOf = (/** @type {string} */ x) => readGlif(x, 'm1').layer.paths.map((/** @type {any} */ p) => p.perMaster ?? '-');
  assert.deepEqual(marksOf(xml), ['bakedHatch']);
  assert.deepEqual(marksOf(xml.replace('<string>p5</string>', '<string>p77</string>')), ['-'], 'an id that is not there');
  const renamed = readGlif(xml.replaceAll('"p5"', '"px1"').replace('<string>p5</string>', '<string>px1</string>'), 'm1').layer.paths[0];
  assert.ok(/^p\d+$/.test(renamed.id) && renamed.perMaster === 'bakedHatch', 'an id from merging overlaps is replaced on reading, and keeps its mark');
  const odd = readGlif(xml.replace(/(bakedHatchPaths<\/key>\s*)<array>[\s\S]*?<\/array>/, '$1<string>p5</string>'), 'm1').layer;
  assert.deepEqual([odd.paths[0].perMaster, odd.lib['com.stemma.bakedHatchPaths']], [undefined, 'p5'], 'not a list: kept as unknown lib data');
});

test('flow and concentric lines carry no mark and still blend (#540)', async () => {
  for (const pattern of ['flow', 'concentric']) {
    const s = createSession({ font: createSampleFont(), glyph: 'o' });
    const r = await runCommand(s, `apply fillLines o --pattern ${pattern} --count 4`);
    assert.equal(r.applied, true, JSON.stringify(r.skipped));
    assert.ok(liveLayer(s.font.glyphs.o.layers['m-light'], treatmentEnv(s.font, 'm-light')).layer.paths.every((/** @type {any} */ p) => !('perMaster' in p)));
    assert.equal((await s.tools.interpolate('o', { at: ['wght=500'] })).places[0].problem, undefined, pattern);
  }
});

test('a new master or intermediate layer between hatched masters blends the plain outline (#540)', async () => {
  const s = await hatchedTee();
  for (const step of [{ op: 'addMaster', args: { name: 'Mid', location: { wght: 500 }, copy: 'interpolate' } }, { op: 'addIntermediate', args: { glyph: 'T', master: 'Light', location: { wght: 400 } } }]) {
    const r = /** @type {any} */ (s.tools.edit([step], { why: 'Test' }));
    assert.equal(r.applied, true, JSON.stringify(r).slice(0, 300));
  }
  const im = Object.values(s.font.glyphs.T.intermediates ?? {})[0];
  assert.equal(im.paths.length, 2, 'the T\'s two outlines, no lines');
});

test('attaching and baking a hatch in one step still warns that it does not blend (#499)', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const r = await runCommand(s, 'apply fillLines o --pattern hatch --angle 90 --step 20 --weight 5 --bake');
  assert.equal(r.applied, true, JSON.stringify(r.skipped));
  assert.ok(r.warnings.some((/** @type {string} */ w) => w.startsWith('hatchDoesNotBlend: o')), JSON.stringify(r.warnings));
  const flow = await runCommand(createSession({ font: createSampleFont(), glyph: 'o' }), 'apply fillLines o --pattern concentric --count 4 --bake');
  assert.ok(!flow.warnings?.some((/** @type {string} */ w) => w.startsWith('hatchDoesNotBlend')), 'concentric lines blend, so no warning');
});

test('the hatch warning speaks only of lines that were drawn (#608)', () => {
  const said = (/** @type {any[]} */ first, /** @type {any[]} */ then) => {
    const s = createSession({ font: createSampleFont(), glyph: 'o' });
    if (first.length) s.tools.edit(first, { why: 'Test', allMasters: true });
    const r = /** @type {any} */ (s.tools.edit(then, { why: 'Test', allMasters: true }));
    return (r.warnings ?? []).filter((/** @type {string} */ w) => /hatch/i.test(w)).map((/** @type {string} */ w) => w.slice(0, 40));
  };
  const attach = (/** @type {any} */ params, id = 't1') => ({ op: 'attachTreatment', args: { id, type: 'fillLines', target: { shape: '*' }, params } });
  const hatch = { pattern: 'hatch', angle: 90, step: 20, weight: 5 }, rings = { pattern: 'concentric', count: 4 };
  const bake = { op: 'bakeTreatments', args: {} }, detach = { op: 'detachTreatment', args: { ids: ['t1'] } };
  const tune = (/** @type {any} */ set) => ({ op: 'setTreatmentParams', args: { id: 't1', set } });
  assert.deepEqual(said([], [attach(hatch)]), ['hatchDoesNotBlend: o carries a hatch, wh']);
  assert.deepEqual(said([attach(hatch)], [bake]), ['hatchDoesNotBlend: o had a hatch, drawn ']);
  assert.deepEqual(said([], [attach(rings), tune(hatch), bake]), ['hatchDoesNotBlend: o had a hatch, drawn '], 'tuned into a hatch, then baked');
  assert.deepEqual(said([attach(hatch)], [detach, attach(rings, 't2'), bake]), [], 'the hatch was detached, and rings were baked');
  assert.deepEqual(said([attach(hatch)], [tune(rings), bake]), [], 'tuned into rings, then baked');
  assert.deepEqual(said([], [attach({ ...hatch, step: 900 })]), [], 'a step wider than the glyph draws no line');
  // Steps that name no glyph run on the glyph the edit has just made.
  const made = [{ op: 'createGlyph', args: { glyph: 'x.box', width: 500 } }, { op: 'addRectangle', args: { x: 50, y: 0, width: 400, height: 700 } }, attach(hatch)];
  assert.deepEqual(said([], made), ['hatchDoesNotBlend: x.box carries a hatch']);
  assert.deepEqual(said([], [...made, bake]), ['hatchDoesNotBlend: x.box had a hatch, dr']);
  // A glyph renamed in the same edit goes by its new name, before its treatment or after.
  const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
  assert.deepEqual(said([], [attach(hatch), rename('o', 'p')]), ['hatchDoesNotBlend: p carries a hatch, wh']);
  assert.deepEqual(said([], [attach(hatch), bake, rename('o', 'p'), rename('p', 'q')]), ['hatchDoesNotBlend: q had a hatch, drawn ']);
  assert.deepEqual(said([], [...made.slice(0, 2), rename('x.box', 'x.alt'), attach(hatch)]), ['hatchDoesNotBlend: x.alt carries a hatch']);
  // A name may come back, or be another glyph's later: the steps are followed in order.
  const box = [{ op: 'createGlyph', args: { glyph: 'o', width: 500 } }, { op: 'addRectangle', args: { x: 50, y: 0, width: 400, height: 700 } }];
  const swap = [rename('o', 'tmp'), rename('v', 'o'), rename('tmp', 'v')];
  const onO = { ...attach(hatch), glyph: 'o' };
  assert.deepEqual(said([], [attach(hatch), rename('o', 'p'), rename('p', 'o')]), ['hatchDoesNotBlend: o carries a hatch, wh']);
  assert.deepEqual(said([], [rename('o', 'p'), rename('p', 'o'), onO]), ['hatchDoesNotBlend: o carries a hatch, wh']);
  assert.deepEqual(said([], [rename('o', 'p'), ...box, attach(hatch)]), ['hatchDoesNotBlend: o carries a hatch, wh']);
  assert.deepEqual(said([], [...swap, onO]), ['hatchDoesNotBlend: o carries a hatch, wh']);
  assert.deepEqual(said([], [onO, { ...bake, glyph: 'o' }, ...swap]), ['hatchDoesNotBlend: v had a hatch, drawn ']);
});

test('a font with one master says nothing of a hatch, and no tool shows the bake\'s own signal (#608)', async () => {
  for (const masters of [1, 2]) {
    const font = createSampleFont();
    if (masters === 1) {
      font.masters = font.masters.slice(0, 1);
      for (const [name, g] of Object.entries(font.glyphs)) font.glyphs[name] = { ...g, layers: { 'm-light': g.layers['m-light'] } };
    }
    const hatched = () => {
      const s = createSession({ font, glyph: 'o' });
      const r = /** @type {any} */ (s.tools.edit([{ op: 'attachTreatment', args: { type: 'fillLines', target: { shape: '*' }, params: { pattern: 'hatch', angle: 90, step: 20, weight: 5 } } }], { why: 'Test', allMasters: true }));
      assert.equal(/hatch/i.test(JSON.stringify(r.warnings ?? [])), masters === 2);
      return s;
    };
    const bake = { op: 'bakeTreatments', args: {} };
    const edited = /** @type {any} */ (hatched().tools.edit([bake], { why: 'Test', allMasters: true }));
    assert.equal(/hatch/i.test(JSON.stringify(edited.warnings ?? [])), masters === 2);
    assert.doesNotMatch(JSON.stringify(edited), /hatchBaked/);
    const gesture = await runCommand(hatched(), `gesture ${JSON.stringify([bake])} -- Bake`);
    assert.ok(Array.isArray(gesture.warnings), JSON.stringify(gesture));
    assert.doesNotMatch(JSON.stringify(gesture), /hatchBaked/);
  }
});

test('a hatch of the sample v at a typed decimal step loses no line in either master (#499)', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'v' });
  const r = await runCommand(s, 'apply fillLines v --pattern hatch --angle 0 --step 12.7 --weight 2.2');
  assert.equal(r.applied, true, JSON.stringify(r.skipped));
  for (const m of s.font.masters) {
    const facts = liveLayer(s.font.glyphs.v.layers[m.id], treatmentEnv(s.font, m.id)).applied[0];
    assert.equal(facts.dropped, 0, `${m.name}: ${JSON.stringify(facts)}`);
  }
});

test('hatch edges within the tolerance of a strip edge draw no piece outside the shape and never hang (review of PR 541)', () => {
  // Horizontal lines 10 apart, 4 thick, over a shape 100 high: one strip runs 53 to 57. An edge
  // almost along it, from 57 + 0.5e-9 (on the edge, within the tolerance) to 57 + 1.5e-9 (outside):
  // its crossing is clamped to the edge, so no piece reaches past the shape's x 0 to 700.
  const roof = [poly([[0, 0], [700, 0], [700, 100], [600, 100], [600, 57 + 0.5e-9], [0, 57 + 1.5e-9]])];
  let r = hatchParts(partsOfShape(roof), { angle: 0, step: 10, weight: 4, where: 'the roof' });
  assert.ok(r.ok);
  if (r.ok) for (const piece of r.lines) for (const p of piece[0]) assert.ok(p.x >= -1e-6 && p.x <= 700 + 1e-6, `a point at x ${p.x}`);
  // A step far below the tolerance's scale: a triangle whose only vertex outside the lowest strip
  // sits 2e-9 below its edge and the next 0.5e-9 below, so the edge between them reaches the strip
  // only by the tolerance. It returns, and the triangle's apex stands above the strip, so its piece
  // is no sliver: the rectangle's four pieces and the triangle's one, which only the tolerance
  // finds, so the count pins the tolerance on its own (Fable on PR 546).
  const step = 2.5e-4, weight = 1e-4, a = 0.0005 + (0 - 1.5) * step - weight / 2;
  const tri = poly([[0.0003, a - 2e-9], [0.0005, a - 0.5e-9], [0.0004, a + 2e-4]]);
  // Parts built directly: partsOfShape drops contours under 1e-6 square units.
  r = hatchParts([{ outer: rect(0, 0, 0.0002, 0.001), counters: [], sign: 1 }, { outer: tri, counters: [], sign: 1 }], { angle: 0, step, weight, where: 'the speck' });
  assert.ok(r.ok, JSON.stringify(r).slice(0, 200));
  if (r.ok) assert.equal(r.lines.length, 5, `pieces: ${r.lines.length}, dropped ${r.dropped}`);
});

test('a piece whose ends close as one chord is counted with the slivers (Fable on PR 546)', () => {
  // Horizontal lines 10 apart, 4 thick, over 100 units: one strip runs 53 to 57. The first shape's
  // top stays under it but for a bump to 53.2, inside the strip by 0.2, within a quarter unit of its
  // chord: the piece closes as one chord and encloses nothing, so it is dropped and counted.
  const bump = poly([[0, 0], [700, 0], [700, 52.9], [400, 52.9], [350, 53.2], [300, 52.9], [0, 52.9]]);
  const r = hatchParts(partsOfShape([bump, rect(800, 0, 100, 100)]), { angle: 0, step: 10, weight: 4, where: 'the bump' });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual({ pieces: r.lines.length, dropped: r.dropped }, { pieces: 15, dropped: 1 });
});

/** A font of a box B and a composite C of it, two masters, whose boxes are marked as drawn for one master when asked. */
function boxFont(/** @type {boolean} */ marked) {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const masters = [{ id: 'm1', name: 'Light', location: { wght: 300 }, metrics }, { id: 'm2', name: 'Bold', location: { wght: 700 }, metrics }];
  const B = { name: 'B', unicodes: [0x42], category: 'Letter', layers: /** @type {Record<string, any>} */ ({}) };
  const C = { name: 'C', unicodes: [0x43], category: 'Letter', layers: /** @type {Record<string, any>} */ ({}) };
  for (const [id, w] of /** @type {[string, number][]} */ ([['m1', 60], ['m2', 140]])) {
    B.layers[id] = makeLayer('B', id, 300, [{ closed: true, points: [[50, 0], [50 + w, 0], [50 + w, 700], [50, 700]] }]);
    if (marked) for (const p of B.layers[id].paths) p.perMaster = 'hatch';
    C.layers[id] = { ...makeLayer('C', id, 300, []), components: [{ id: 'c1', base: 'B', transform: [1, 0, 0, 1, 0, 0] }] };
  }
  return /** @type {any} */ ({ familyName: 'Boxes', unitsPerEm: 1000, defaultMaster: 'm1', masters, glyphs: { B, C }, rev: 0, settings: { font: { derivedStyles: { m1: { angle: 9 } } } } });
}

test('a path drawn for one master does not blend, whatever the counts, and a blend never carries the mark (#540)', () => {
  const place = [{ label: 'mid', location: { wght: 500 } }, { label: 'Light', location: { wght: 300 } }];
  const axes = designAxesOf(boxFont(false));
  const at = (/** @type {any} */ font) => glyphAtPlaces(font, 'B', place, { axes, draw: (l) => l });
  const [mid, master] = at(boxFont(true));
  assert.equal(mid.problem, PER_MASTER);
  assert.equal(master.problem, undefined, 'a place on a master draws from it alone');
  // One marked path in one layer is enough: a hatch can be drawn in one master and refused in another.
  for (const id of ['m1', 'm2']) {
    const one = boxFont(true);
    for (const p of one.glyphs.B.layers[id].paths) delete p.perMaster;
    one.glyphs.B.layers[id === 'm1' ? 'm2' : 'm1'].paths.unshift({ id: 'p9', closed: true, points: [] });
    assert.equal(at(one)[0].problem, PER_MASTER, `marked only outside ${id}, after a plain path`);
  }
  const blended = at(boxFont(false));
  assert.equal(blended[0].problem, undefined);
  for (const r of [master, ...blended]) assert.ok(r.layer?.paths.every((p) => !('perMaster' in p)), 'the blend has no such key');
  const stored = boxFont(true);
  for (const l of Object.values(stored.glyphs.B.layers)) for (const p of l.paths) p.perMaster = 'bakedHatch';
  const [between, alone] = at(stored);
  assert.equal(between.problem, BAKED_PER_MASTER);
  assert.ok(alone.layer?.paths.every((p) => p.perMaster === 'bakedHatch'), 'a stored mark stays with a place on one master, so drawing it out keeps it');
});

test('the mark reaches the worker and a cubic path, and an unmarked path gets no key (#540)', async () => {
  const over = (/** @type {boolean} */ marked) => {
    const { layers } = boxFont(marked).glyphs.B;
    return { layer: layers.m1, sent: decodeLayer(structuredClone(encodeLayers([{ glyph: 'B', master: 'm1', layer: layers.m1 }]).data[0])).paths[0], cubic: flatPaths(layers.m1, { glyphs: {} }).closed[0] };
  };
  assert.ok(!('perMaster' in encodeLayers([{ glyph: 'B', master: 'm1', layer: boxFont(false).glyphs.B.layers.m1 }]).data[0].paths[0]), 'nor does the record sent');
  for (const part of ['sent', 'cubic']) {
    assert.equal(/** @type {any} */ (over(true))[part].perMaster, 'hatch', part);
    assert.ok(!('perMaster' in /** @type {any} */ (over(false))[part]), part);
  }
  const font = boxFont(true), run = async (/** @type {any} */ task) => handleTask(structuredClone(task));
  const r = await glyphAtInPool({ run }, font, 'B', [{ label: 'mid', location: { wght: 500 } }], { axes: designAxesOf(font), draw: (/** @type {any} */ l) => l });
  assert.equal(r.reports[0].problem, PER_MASTER);
});

test('the variable font refuses a path drawn for one master, and its italic a composite of one too (#540)', async () => {
  const { compileVariable } = await import('../src/export/variable.js');
  const said = async (/** @type {any} */ font, /** @type {any} */ opts) => { try { return (await compileVariable(font, opts)) ? 'built' : 'nothing built'; } catch (err) { return /** @type {Error} */ (err).message; } };
  assert.equal(await said(boxFont(false), {}), 'built');
  assert.equal(await said(boxFont(false), { italic: true }), 'built');
  const upright = await said(boxFont(true), {}), italic = await said(boxFont(true), { italic: true });
  assert.match(upright, /1 glyph is not compatible between the masters: B .*drawn per master/);
  assert.match(italic, /2 glyphs are not compatible between the masters: B .*C .*drawn per master/, 'the slant takes components apart');
});
