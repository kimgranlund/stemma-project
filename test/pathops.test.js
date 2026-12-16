import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLayer, flattenPath, pathArea, segmentsOf, segmentCubic } from '../src/core/model.js';
import { cubicNearest } from '../src/core/geometry.js';
import { checkCompatibility } from '../src/core/checks.js';
import { pathOps, inkOutline, jsBackend } from '../src/pathops/index.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { handleTask } from '../src/workers/tasks.js';
import { encodeLayers } from '../src/workers/snapshot.js';

const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
const oval = (cx, cy, rx, ry) => {
  const k = 0.5523;
  return { closed: true, points: [
    [cx, cy - ry, 'smooth'], [cx + rx * k, cy - ry, 'o'], [cx + rx, cy - ry * k, 'o'], [cx + rx, cy, 'smooth'], [cx + rx, cy + ry * k, 'o'], [cx + rx * k, cy + ry, 'o'],
    [cx, cy + ry, 'smooth'], [cx - rx * k, cy + ry, 'o'], [cx - rx, cy + ry * k, 'o'], [cx - rx, cy, 'smooth'], [cx - rx, cy - ry * k, 'o'], [cx - rx * k, cy - ry, 'o'],
  ] };
};
const reversed = (spec) => ({ closed: true, points: [spec.points[0], ...spec.points.slice(1).reverse()] });

function winding(p, polys) {
  let w = 0;
  for (const pts of polys) for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const c = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
    if (a.y <= p.y) { if (b.y > p.y && c > 0) w++; } else if (b.y <= p.y && c < 0) w--;
  }
  return w;
}

/** Sample a grid: the union covers exactly what the input covers (nonzero), and never twice. */
function assertSameInk(input, output, box = [-100, -150, 700, 800], step = 6.7) {
  const A = input.map((p) => flattenPath(p, 48)), B = output.map((p) => flattenPath(p, 48));
  let mismatch = 0, doubled = 0;
  for (let x = box[0]; x < box[2]; x += step) for (let y = box[1]; y < box[3]; y += step) {
    const wa = winding({ x, y }, A), wb = winding({ x, y }, B);
    if ((wa !== 0) !== (wb !== 0)) mismatch++;
    if (wb < 0 || wb > 1) doubled++;
  }
  assert.ok(mismatch <= 2, `${mismatch} sample points differ`);
  assert.equal(doubled, 0);
}

test('union of two crossing rectangles: one outline, two junctions with their sources', () => {
  const L = makeLayer('t', 'm', 600, [rect(0, 0, 100, 300), rect(50, 100, 200, 80)]);
  const r = pathOps.union(L.paths);
  assert.equal(r.changed, true);
  assert.equal(r.paths.length, 1);
  const ids = r.paths[0].points.map((p) => p.id);
  assert.deepEqual(ids, ['n2', 'n3', 'nx4x8', 'n8', 'n9', 'nx10x4', 'n4', 'n5']);
  assert.equal(Math.round(pathArea(r.paths[0])), 100 * 300 + 200 * 80 - 50 * 80);
  const j = r.source.get('nx4x8').junction;
  assert.equal(j.a, 's4');
  assert.equal(j.b, 's8');
  assert.ok(Math.abs(j.ta - 1 / 3) < 1e-9);
  assert.deepEqual(r.source.get('n8'), { node: 'n8' });
});

test('an outline with no overlaps comes back unchanged, ids and all', () => {
  const font = createSampleFont();
  for (const g of Object.values(font.glyphs)) for (const layer of Object.values(g.layers)) {
    const r = inkOutline(layer);
    assert.equal(r.changed, false, `${g.name} changed`);
    assert.deepEqual(r.layer.paths, layer.paths);
  }
});

test('curves stay exact: every rebuilt curve lies on its source curve', () => {
  const L = makeLayer('t', 'm', 600, [oval(300, 250, 200, 250), rect(250, -100, 100, 700)]);
  const r = inkOutline(L);
  assert.equal(r.layer.paths.length, 1);
  assert.equal([...r.source.values()].filter((s) => s.junction).length, 4);
  const src = L.paths[0];
  const srcCubics = segmentsOf(src).map((s) => segmentCubic(src, s));
  const out = r.layer.paths[0];
  for (const seg of segmentsOf(out)) {
    if (seg.type !== 'cubic') continue;
    const c = segmentCubic(out, seg);
    for (const t of [0.25, 0.5, 0.75]) {
      const p = { x: c[0].x * (1 - t) ** 3 + 3 * c[1].x * (1 - t) ** 2 * t + 3 * c[2].x * (1 - t) * t * t + c[3].x * t ** 3, y: c[0].y * (1 - t) ** 3 + 3 * c[1].y * (1 - t) ** 2 * t + 3 * c[2].y * (1 - t) * t * t + c[3].y * t ** 3 };
      const d = Math.min(...srcCubics.map((sc) => cubicNearest(sc, p, 32).distance));
      assert.ok(d < 1e-6, `off the source curve by ${d}`);
    }
  }
  assertSameInk(L.paths, r.layer.paths);
});

test('overlapping strokes with a counter: same ink, no double cover', () => {
  const cases = [
    [rect(60, 0, 80, 720), oval(300, 250, 220, 260), reversed(oval(300, 250, 140, 190))],
    [oval(300, 250, 240, 260), reversed(oval(300, 250, 160, 200)), rect(70, 230, 460, 60), rect(270, -50, 60, 600)],
    [rect(60, 0, 60, 700), rect(460, 0, 60, 700), rect(40, 320, 520, 50)],
    [rect(0, 0, 100, 100), rect(0, 0, 100, 100)], // coincident
    [rect(0, 0, 100, 100), rect(100, 0, 100, 100)], // touching along an edge
  ];
  for (const specs of cases) {
    const L = makeLayer('t', 'm', 600, specs);
    const r = pathOps.union(L.paths);
    assertSameInk(L.paths, r.paths);
  }
});

test('near-tangent strokes (a shoulder hugging the stem) still trace closed loops', () => {
  const arch = reversed({ closed: true, points: [
    [60, 278], [60, 410, 'o'], [144, 498, 'o'], [270, 498, 'smooth'], [417, 498, 'o'], [480, 432, 'o'], [480, 344],
    [480, 0], [370, 0], [370, 344], [370, 410, 'o'], [375, 388, 'o'], [270, 388, 'smooth'], [186, 388, 'o'], [170, 399, 'o'], [170, 278],
  ] });
  for (const dx of [0, 0.09, -0.09, 3, -3]) {
    const L = makeLayer('t', 'm', 600, [rect(60 + dx, 0, 110, 500), arch]);
    const r = pathOps.union(L.paths);
    assert.ok(r.paths.length >= 1, `nothing traced at dx ${dx}`);
    assertSameInk(L.paths, r.paths);
  }
});

test('compatible drawings give the same junction ids in every master', () => {
  const light = makeLayer('t', 'light', 600, [rect(60, 0, 40, 700), rect(40, 320, 520, 40)]);
  const bold = makeLayer('t', 'bold', 600, [rect(50, 0, 110, 700), rect(30, 300, 540, 90)]);
  const a = inkOutline(light).layer, b = inkOutline(bold).layer;
  assert.deepEqual(a.paths[0].points.map((p) => p.id), b.paths[0].points.map((p) => p.id));
  assert.deepEqual(checkCompatibility({ light: a, bold: b }), []);
});

test('intersection, difference and xor', () => {
  const A = makeLayer('t', 'm', 600, [rect(0, 0, 100, 100)]).paths;
  const B = makeLayer('t', 'm', 600, [rect(50, 50, 100, 100)]).paths;
  const area = (r) => Math.round(r.paths.reduce((s, p) => s + pathArea(p), 0));
  assert.equal(area(pathOps.boolean(A, B, 'intersection')), 2500);
  assert.equal(area(pathOps.boolean(A, B, 'difference')), 7500);
  assert.equal(area(pathOps.boolean(A, B, 'xor')), 15000);
  assert.throws(() => pathOps.boolean(A, B, 'subtract'), /union, intersection, difference or xor/);
});

test('fit: a smooth run fits within tolerance; corners stay nodes', () => {
  const pts = Array.from({ length: 80 }, (_, i) => ({ x: i * 5, y: 80 * Math.sin(i / 12) }));
  const cubics = pathOps.fit(pts, { tolerance: 0.5 });
  assert.ok(cubics.length >= 1 && cubics.length < 10, `${cubics.length} cubics`);
  for (const p of pts) assert.ok(Math.min(...cubics.map((c) => cubicNearest(c, p, 16).distance)) < 0.6);
  const corner = pathOps.fit([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 100, y: 100 }]);
  assert.equal(corner.length, 2);
  assert.deepEqual(corner[0][3], { x: 100, y: 0 });
  const spec = pathOps.cubicsToSpec(corner);
  assert.equal(spec.points.filter((p) => p[2] !== 'o').length, 3);
});

test('the backend is swappable behind one interface', () => {
  let calls = 0;
  const prev = pathOps.use({ name: 'counting', boolean: (...a) => { calls++; return jsBackend.boolean(...a); }, fit: jsBackend.fit });
  try {
    assert.equal(pathOps.backend, 'counting');
    inkOutline(makeLayer('t', 'm', 600, [rect(0, 0, 10, 10)]));
    assert.equal(calls, 1);
  } finally { pathOps.use(prev); }
  assert.equal(pathOps.backend, 'js');
  assert.throws(() => pathOps.use({ name: 'x' }), /needs boolean/);
});

test('the ink-targets worker task answers junction targets, not a model', () => {
  const L = makeLayer('t', 'm', 600, [rect(0, 0, 100, 300), rect(50, 100, 200, 80)]);
  const { data } = encodeLayers([{ glyph: 't', master: 'm', layer: L }]);
  const selector = { glyphs: { all: true }, masters: { all: true }, element: 'corner', preds: [], not: [] };
  const [r] = handleTask({ type: 'inkTargets', selector, layers: data });
  assert.deepEqual(Object.keys(r).sort(), ['glyph', 'hidden', 'master', 'targets']);
  assert.deepEqual(r.targets.filter((t) => t.junction).map((t) => t.junction).sort(), ['nx10x4', 'nx4x8']);
  // The drawn corners the overlap covers (the bar's left end, inside the stem) come back as hidden ids, not targets.
  assert.ok(r.hidden.every((id) => !r.targets.some((t) => t.node === id)));
});

test('booleans keep the unshared runs of outlines that meet only at vertices along collinear edges', () => {
  // The square shares two corners and its bottom and top edges with the wider rectangle, whose nodes at x = 200 sit
  // on those edges: no edge crosses another, so only the shared vertices break the runs (PR 453).
  const layer = makeLayer('x', 'm', 600, [
    { closed: true, points: [[0, 0], [200, 0], [260, 0], [260, 200], [200, 200], [0, 200]] },
    rect(0, 0, 200, 200),
  ]);
  const [wide, square] = layer.paths;
  const box = (r) => r.paths.map((p) => p.points.map((q) => [q.x, q.y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]));
  const strip = [[[200, 0], [200, 200], [260, 0], [260, 200]]];
  assert.deepEqual(box(pathOps.boolean([wide], [square], 'difference')), strip, 'difference');
  const back = { ...square, points: [...square.points].reverse() };
  assert.deepEqual(box(pathOps.union([wide, back])), strip, 'union with the square run backwards');
  assert.deepEqual(box(pathOps.boolean([wide], [square], 'intersection')), [[[0, 0], [0, 200], [200, 0], [200, 200]]], 'intersection');
  assertSameInk([wide, square], pathOps.union([wide, square]).paths, [-20, -20, 300, 220], 5);
});

test('booleans keep a sliver thinner than the side samples once reached', () => {
  // B's bottom edge crosses A's top edge at x = 50, at a slope that leaves two slivers at most 2e thick: the
  // intersection is the left one, 25e square units. Samples 0.01 off each piece once overshot them (PR 453).
  for (const e of [0.0004, 0.003, 0.006]) {
    const layer = makeLayer('x', 'm', 600, [rect(0, 0, 100, 100), { closed: true, points: [[0, 100 - e], [100, 100 + e], [100, 200], [0, 200]] }]);
    const [a, b] = layer.paths;
    const area = (r) => r.paths.reduce((sum, p) => sum + pathArea(p), 0);
    assert.ok(Math.abs(area(pathOps.boolean([a], [b], 'intersection')) - 25 * e) < 1e-6, `intersection at ${e}`);
    assert.ok(Math.abs(area(pathOps.union([a, b])) - (20000 - 25 * e)) < 1e-6, `union at ${e}`);
    assert.ok(Math.abs(area(pathOps.boolean([a], [b], 'difference')) - (10000 - 25 * e)) < 1e-6, `difference at ${e}`);
  }
});
