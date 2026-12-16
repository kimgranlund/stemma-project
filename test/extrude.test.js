// convertPathsToShadow (src/ops/extrude.js): Glyphs' Extrude, checked against the sweep worked out point by point.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../src/kernel/index.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { runStepsOnFont } from '../src/core/compose.js';
import { makePath } from '../src/core/model.js';

const run = (font, glyph, args) => runStepsOnFont(registry, font, font.masters[0].id, [{ op: 'convertPathsToShadow', glyph, args }]);

/** A layer's closed paths flattened to polygons (cubics in 24 steps). */
function polygons(paths) {
  return paths.filter((p) => p.closed).map((p) => {
    const pts = p.points, n = pts.length, start = pts.findIndex((q) => q.kind !== 'handle');
    const out = [];
    let i = start;
    do {
      const a = pts[i], hs = [];
      let j = (i + 1) % n;
      while (pts[j].kind === 'handle') { hs.push(pts[j]); j = (j + 1) % n; }
      const b = pts[j];
      if (hs.length === 2) for (let k = 0; k < 24; k++) {
        const t = k / 24, u = 1 - t;
        out.push({ x: u * u * u * a.x + 3 * u * u * t * hs[0].x + 3 * u * t * t * hs[1].x + t * t * t * b.x, y: u * u * u * a.y + 3 * u * u * t * hs[0].y + 3 * u * t * t * hs[1].y + t * t * t * b.y });
      } else out.push({ x: a.x, y: a.y });
      i = j;
    } while (i !== start);
    return out;
  });
}
/** Nonzero winding of a point over polygons. */
function inside(polys, x, y) {
  let w = 0;
  for (const poly of polys) for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (a.y <= y) { if (b.y > y && (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y) > 0) w++; }
    else if (b.y <= y && (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y) < 0) w--;
  }
  return w !== 0;
}
const layerOf = (font, g) => font.glyphs[g].layers[font.masters[0].id];

const K = 0.5522847498;
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const backwards = (pts) => [pts[0], ...pts.slice(1).reverse()];
const circle = (cx, cy, r) => [[cx + r, cy], [cx + r, cy + K * r, 'o'], [cx + K * r, cy + r, 'o'], [cx, cy + r], [cx - K * r, cy + r, 'o'], [cx - r, cy + K * r, 'o'],
  [cx - r, cy], [cx - r, cy - K * r, 'o'], [cx - K * r, cy - r, 'o'], [cx, cy - r], [cx + K * r, cy - r, 'o'], [cx + r, cy - K * r, 'o']];

/** The sample font with glyph o redrawn as these closed paths in every master. */
function drawn(contours) {
  const font = createSampleFont();
  for (const m of font.masters) { const l = font.glyphs.o.layers[m.id]; l.paths = contours.map((points) => makePath(l, { closed: true, points })); }
  return font;
}

/**
 * Grid points where the op's result and the brute-force sweep (the shape moved in 64 steps) disagree, away from
 * edges (the flattening's tolerance), with how many the shadow should fill.
 */
function disagreements(glyph, args, font0 = createSampleFont(), step = 9) {
  const before = polygons(layerOf(font0, glyph).paths);
  const { font } = run(font0, glyph, args);
  const after = polygons(layerOf(font, glyph).paths);
  const rad = ((args.angle ?? 0) * Math.PI) / 180, dx = args.offset * Math.cos(rad), dy = args.offset * Math.sin(rad);
  const swept = (x, y) => { for (let k = 0; k <= 64; k++) if (inside(before, x - (dx * k) / 64, y - (dy * k) / 64)) return true; return false; };
  const near = (x, y) => [[3, 0], [-3, 0], [0, 3], [0, -3]].some(([ox, oy]) => swept(x + ox, y + oy) !== swept(x, y) || inside(before, x + ox, y + oy) !== inside(before, x, y));
  const xs = before.flat().map((q) => q.x), ys = before.flat().map((q) => q.y);
  const bad = [];
  let filled = 0;
  for (let x = Math.min(...xs) - Math.abs(dx) - 20; x <= Math.max(...xs) + Math.abs(dx) + 20; x += step) {
    for (let y = Math.min(...ys) - Math.abs(dy) - 20; y <= Math.max(...ys) + Math.abs(dy) + 20; y += step) {
      if (near(x, y)) continue;
      const want = swept(x, y) && !(args.subtract !== false && inside(before, x, y));
      if (want) filled++;
      if (inside(after, x, y) !== want) bad.push([x, y]);
    }
  }
  return { bad, filled };
}

/** The op's result matches the brute-force sweep and fills something. */
function assertSweep(label, glyph, args, font0, step) {
  const { bad, filled } = disagreements(glyph, args, font0, step);
  assert.ok(filled > 20, `${label} ${JSON.stringify(args)}: the shadow covers something`);
  assert.deepEqual(bad.slice(0, 5), [], `${label} ${JSON.stringify(args)}: ${bad.length} grid points disagree`);
}

test('convertPathsToShadow fills exactly what the outline sweeps over, less the shape unless subtract is false', () => {
  for (const [glyph, args] of [['o', { offset: 60, angle: -45 }], ['n', { offset: 80, angle: 30 }], ['o', { offset: 60, angle: -45, subtract: false }], ['v', { offset: 50, angle: 90 }]]) {
    assertSweep(glyph, glyph, args);
  }
});

test('convertPathsToShadow keeps open paths, refuses what it cannot extrude, and runs in every master', () => {
  const font0 = createSampleFont();
  for (const m of font0.masters) { const l = font0.glyphs.o.layers[m.id]; l.paths.push(makePath(l, { closed: false, points: [[0, -100], [100, -100]] })); }
  const open = font0.glyphs.o.layers[font0.masters[0].id].paths.at(-1);
  const { font } = run(font0, 'o', { offset: 40 });
  const kept = font.glyphs.o.layers[font0.masters[0].id].paths.filter((p) => !p.closed);
  assert.deepEqual(kept.map((p) => [p.id, p.points.map((q) => [q.x, q.y])]), [[open.id, [[0, -100], [100, -100]]]], 'the open path is kept as it was');
  for (const m of font.masters) assert.notDeepEqual(font.glyphs.o.layers[m.id].paths, font0.glyphs.o.layers[m.id].paths, `${m.name} extruded`);
  assert.throws(() => run(font0, 'o', { offset: 0 }));
  assert.throws(() => run(font0, 'o', { offset: 40, paths: ['p99'] }), /no closed path p99/);
});

test('convertPathsToShadow keeps the shadow of a rectangle along its own edges, at every right angle', () => {
  // The shadow's edges lie on the rectangle's: the boolean once dropped the whole outline there (PR 453).
  for (const angle of [0, 90, 180, 270]) for (const offset of [60, 250]) {
    for (const [label, shape] of [['square', rect(0, 0, 200, 200)], ['wide rectangle', rect(0, 0, 300, 80)]]) {
      assertSweep(label, 'o', { offset, angle }, drawn([shape]), 7);
    }
  }
});

test('convertPathsToShadow sweeps counters, overlapping paths and a counter that runs out of its outer path', () => {
  const ring = [circle(300, 300, 200), backwards(circle(300, 300, 120))];
  for (const offset of [250, 260]) for (const subtract of [true, false]) assertSweep('ring', 'o', { offset, angle: -45, subtract }, drawn(ring));
  assertSweep('two circles', 'o', { offset: 250, angle: -45 }, drawn([circle(300, 300, 150), circle(450, 300, 150)]));
  // At 30 degrees each circle's tangent point lies within a unit of where the circles cross.
  assertSweep('two circles', 'o', { offset: 40, angle: 30, subtract: false }, drawn([circle(300, 300, 150), circle(450, 300, 150)]));
  // The counter runs past the outer path's right edge; by nonzero winding the part outside is ink too.
  assertSweep('counter overrun', 'o', { offset: 120, angle: 30 }, drawn([rect(0, 0, 300, 300), backwards(rect(100, 100, 400, 200))]));
  assertSweep('frame', 'o', { offset: 90, angle: 0 }, drawn([rect(0, 0, 300, 300), backwards(rect(60, 60, 240, 240))]));
});

test('convertPathsToShadow extrudes only the paths it is given', () => {
  const font0 = drawn([rect(0, 0, 100, 100), rect(300, 0, 400, 100)]);
  const [left, right] = layerOf(font0, 'o').paths;
  const { font } = run(font0, 'o', { offset: 50, angle: 90, paths: [right.id] });
  const after = layerOf(font, 'o').paths;
  assert.deepEqual(after.find((p) => p.id === left.id), left, 'the other path is kept as it was');
  const polys = polygons(after);
  assert.ok(inside(polys, 350, 125) && !inside(polys, 350, 50), 'the chosen path became its shadow');
  assert.ok(!inside(polys, 50, 125), 'the other path cast no shadow');
});

test('convertPathsToShadow refuses a TrueType curve and a shadow with no area, and changes nothing', () => {
  const tt = drawn([[[0, 0], [100, -50, 'o'], [200, 0, 'o'], [250, 100, 'o'], [200, 200], [0, 200]]]);
  assert.throws(() => run(tt, 'o', { offset: 40 }), /TrueType/);
  // Far below a unit, the sweep less the shape is slivers only: refused rather than an empty glyph.
  assert.throws(() => run(drawn([rect(0, 0, 200, 200)]), 'o', { offset: 0.001 }), /no area/);
  assert.throws(() => run(drawn([rect(0, 0, 200, 200)]), 'o', { offset: 0.001, angle: 45 }), /no area/);
});

test('convertPathsToShadow leaves no stray nodes where the shadow runs along the outline', () => {
  // The sweep's outline follows the ring's own curves; split where the strips start, they flatten alike in the
  // boolean, which otherwise crossed them at every flattening step and left a node at each crossing.
  const { font } = run(drawn([circle(300, 300, 200), backwards(circle(300, 300, 120))]), 'o', { offset: 60, angle: 30, subtract: false });
  const nodes = layerOf(font, 'o').paths.map((p) => p.points.filter((q) => q.kind === 'node').length);
  assert.deepEqual(nodes, [8, 6], 'the outer outline and the counter carry only the curves\' own nodes and the tangent points');
});
