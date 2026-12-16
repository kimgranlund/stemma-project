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

/** Grid points where the op's result and the brute-force sweep disagree, away from edges (the flattening's tolerance). */
function disagreements(glyph, args) {
  const font0 = createSampleFont();
  const before = polygons(layerOf(font0, glyph).paths);
  const { font } = run(font0, glyph, args);
  const after = polygons(layerOf(font, glyph).paths);
  const rad = ((args.angle ?? 0) * Math.PI) / 180, dx = args.offset * Math.cos(rad), dy = args.offset * Math.sin(rad);
  const swept = (x, y) => { for (let k = 0; k <= 64; k++) if (inside(before, x - (dx * k) / 64, y - (dy * k) / 64)) return true; return false; };
  const near = (x, y) => [[3, 0], [-3, 0], [0, 3], [0, -3]].some(([ox, oy]) => swept(x + ox, y + oy) !== swept(x, y) || inside(before, x + ox, y + oy) !== inside(before, x, y));
  const bad = [];
  let filled = 0;
  for (let x = -40; x <= 760; x += 9) for (let y = -260; y <= 860; y += 9) {
    if (near(x, y)) continue;
    const want = swept(x, y) && !(args.subtract !== false && inside(before, x, y));
    if (want) filled++;
    if (inside(after, x, y) !== want) bad.push([x, y]);
  }
  return { bad, filled };
}

test('convertPathsToShadow fills exactly what the outline sweeps over, less the shape unless subtract is false', () => {
  for (const [glyph, args] of [['o', { offset: 60, angle: -45 }], ['n', { offset: 80, angle: 30 }], ['o', { offset: 60, angle: -45, subtract: false }], ['v', { offset: 50, angle: 90 }]]) {
    const { bad, filled } = disagreements(glyph, args);
    assert.ok(filled > 50, `${glyph} ${JSON.stringify(args)}: the shadow covers something`);
    assert.deepEqual(bad.slice(0, 5), [], `${glyph} ${JSON.stringify(args)}: ${bad.length} grid points disagree`);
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
