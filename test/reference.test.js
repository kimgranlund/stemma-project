// Reference images (src/reference/, docs/design/reference-images.md, issue #270): PNG read and
// write, the ink and its threshold, calibration, tracing to polygons and cubics, compare with
// its diff image, and the style brief, on shapes rendered the way a logo export looks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeImage, readReference, calibrate, traceReference, strokesReference, matchReference, compareReference, briefReference, transformOf, PASS_IOU } from '../src/reference/index.js';
import { decodePNG, encodePalettePNG } from '../src/reference/png.js';
import { otsu, distanceTo } from '../src/reference/bitmap.js';
import { polygonArea } from '../src/core/geometry.js';
import { BOLT_M, ring, renderPNG } from './fixtures/referenceShapes.js';

// The bolt M at 0.8 px per unit, its left edge at x 50 once calibrated with left 50.
const VIEW = { width: 520, height: 700, k: 0.8, ox: 50, oy: 640 };
const asPaths = (/** @type {any[][][]} */ list) => list.map((pts) => ({ closed: true, points: pts.map(([x, y, t]) => ({ x, y, kind: t === 'o' ? 'handle' : 'node' })) }));
const shifted = (/** @type {number[][]} */ c, dx = 50) => c.map(([x, y]) => [x + dx, y]);

async function boltRef(opts = {}) {
  return readReference(await decodeImage(await renderPNG([BOLT_M], { ...VIEW, ...opts })));
}

test('a palette PNG reads back pixel for pixel, and a real PNG from the evals decodes', async () => {
  const idx = Uint8Array.from({ length: 6 * 4 }, (_, i) => i % 3);
  const png = await encodePalettePNG(6, 4, idx, [[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
  const img = await decodePNG(png);
  assert.equal(img.width, 6);
  assert.deepEqual([...img.rgba.slice(4, 8)], [0, 255, 0, 255]);
  const sketch = await decodeImage(new Uint8Array(readFileSync(new URL('../evals/images/n-sketch.png', import.meta.url))));
  assert.deepEqual([sketch.width, sketch.height], [480, 640]);
  await assert.rejects(() => decodeImage(new Uint8Array([0xff, 0xd8, 0xff, 0])), /only PNG/);
});

test('Otsu splits a two-level image in the middle, and the distance transform is Euclidean', () => {
  assert.equal(otsu(Uint8Array.from([0, 0, 0, 255, 255])), 127.5);
  const seed = new Uint8Array(10 * 10);
  seed[0] = 1;
  assert.equal(distanceTo(seed, 10, 10)[4 * 10 + 3], 5);
});

test('calibrate maps the ink to font units: lowest ink on the baseline, highest at the cap height', async () => {
  const r = await boltRef();
  const cal = calibrate(r, { topUnits: 700, left: 50 });
  assert.deepEqual(cal.ink, [50, 0, 550, 700]);
  assert.equal(cal.unitsPerPixel, 1.25);
  assert.equal(cal.assumed.length, 2, 'both rows were read from the ink, and the result says so');
  const tf = transformOf(cal.placement, r);
  assert.deepEqual(tf.toUnits({ x: 50, y: 640 }), { x: 50, y: 0 });
  // Rows the designer names win over the ink.
  const told = calibrate(r, { topUnits: 700, baseline: 640, top: 80 });
  assert.equal(told.assumed.length, 0);
  assert.throws(() => calibrate(r, { topUnits: 700, baseline: 80, top: 640 }), /below the top/);
});

test('a polygon trace finds every corner of the bolt M within 2 units and matches its ink', async () => {
  const r = await boltRef();
  const { placement } = calibrate(r, { topUnits: 700, left: 50 });
  const t = traceReference(r, placement, { mode: 'polygon' });
  assert.equal(t.paths.length, 1);
  const pts = t.paths[0].points;
  assert.equal(pts.length, BOLT_M.length);
  for (const [x, y] of shifted(BOLT_M)) assert.ok(pts.some(([px, py]) => Math.hypot(px - x, py - y) <= 2), `a node near (${x}, ${y})`);
  assert.ok(polygonArea(pts.map(([x, y]) => ({ x, y }))) > 0, 'the outer contour runs counterclockwise');
  assert.equal(t.landmarks[0].role, 'outer');
  assert.equal(t.landmarks[0].corners.length, BOLT_M.length);
  const c = await compareReference(r, placement, asPaths([pts]));
  assert.ok(c.iou >= 0.98, `IoU ${c.iou}`);
  assert.ok(c.pass);
  assert.ok(c.edgeGap.worst <= 3);
  // maxPoints keeps the corners that matter most.
  const fewer = traceReference(r, placement, { mode: 'polygon', maxPoints: 10 });
  assert.equal(fewer.paths[0].points.length, 10);
});

test('a curve trace of an O gives an outer and a counter, nodes at the extremes, and a close match', async () => {
  const [outer, inner] = ring();
  const r = readReference(await decodeImage(await renderPNG([outer, inner], { width: 600, height: 760, k: 0.8, ox: 100, oy: 660 })));
  const { placement } = calibrate(r, { topUnits: 680, baseline: 660, top: 116, left: -80 });
  const t = traceReference(r, placement, { mode: 'curves' });
  assert.equal(t.paths.length, 2);
  const roles = t.landmarks.map((l) => l.role).sort();
  assert.deepEqual(roles, ['counter', 'outer']);
  for (const [i, path] of t.paths.entries()) {
    const nodes = path.points.filter((p) => p[2] !== 'o');
    assert.equal(nodes.length, 4, 'one node per extreme');
    assert.ok(nodes.every((p) => p[2] === 'smooth'));
    const area = polygonArea(nodes.map(([x, y]) => ({ x, y })));
    assert.equal(area > 0, t.landmarks[i].role === 'outer', 'outer counterclockwise, counter clockwise');
  }
  const c = await compareReference(r, placement, asPaths(t.paths.map((p) => p.points)));
  assert.ok(c.iou >= 0.97, `IoU ${c.iou}`);
});

test('compare scores a blob below the pass, names what is missing and extra, and draws the diff', async () => {
  const r = await boltRef();
  const { placement } = calibrate(r, { topUnits: 700, left: 50 });
  // The failure from the session: the bolt drawn as a blob and the right stem nearly missing.
  const blob = [[50, 0], [480, 0], [480, 700], [380, 700], [300, 500], [150, 700], [50, 700]];
  const c = await compareReference(r, placement, asPaths([blob]));
  assert.ok(c.iou < PASS_IOU, `IoU ${c.iou}`);
  assert.equal(c.pass, false);
  assert.ok(c.differences.some((d) => d.kind === 'missing' && d.box[2] >= 540), 'the right stem is reported missing');
  assert.ok(c.differences.some((d) => d.kind === 'extra'));
  const diff = await decodePNG(/** @type {any} */ (c.diff).png);
  assert.equal(Math.max(diff.width, diff.height), 512);
  const colours = new Set();
  for (let p = 0; p < diff.rgba.length; p += 4) colours.add(diff.rgba.slice(p, p + 3).join());
  for (const want of ['64,64,64', '47,111,255', '229,56,59']) assert.ok(colours.has(want), `the diff shows ${want}`);
});

test('light marks on dark paper are read as ink, and a region picks one letter', async () => {
  const r = await boltRef({ reversed: true });
  assert.equal(r.inverted, true);
  const { placement } = calibrate(r, { topUnits: 700, left: 50 });
  assert.equal(traceReference(r, placement, { mode: 'polygon' }).paths[0].points.length, BOLT_M.length);
  // Two letters side by side; the region keeps the right one.
  const two = readReference(await decodeImage(await renderPNG([BOLT_M, shifted(BOLT_M, 650)], { width: 1100, height: 700, k: 0.8, ox: 30, oy: 640 })));
  const cal = calibrate(two, { topUnits: 700, left: 0 });
  const right = traceReference(two, cal.placement, { region: [600, -20, 1200, 720], mode: 'polygon' });
  assert.equal(right.paths.length, 1);
  assert.ok(right.landmarks[0].bounds[0] >= 640);
  assert.throws(() => traceReference(two, cal.placement, { region: [5000, 0, 5100, 10] }), /holds no part/);
});

test('the style brief measures stroke, contrast, slant, corners and spacing from the pixels', async () => {
  const r = await boltRef();
  const { placement } = calibrate(r, { topUnits: 700, left: 50 });
  const b = briefReference(r, placement, { capHeight: 700 });
  assert.ok(Math.abs(b.stroke.median - 100) <= 12, `stem ${b.stroke.median}`);
  assert.ok(/** @type {number} */ (b.corners.sharpShare) >= 0.5);
  assert.ok(Math.abs(b.slant) < 2);
  // A slanted bar leans about 12 degrees; an H with thick stems and a thin bar has contrast.
  const lean = Math.tan((12 * Math.PI) / 180) * 700;
  const bar = [[0, 0], [100, 0], [100 + lean, 700], [lean, 700]];
  const rb = readReference(await decodeImage(await renderPNG([bar], { width: 400, height: 700, k: 0.8, ox: 40, oy: 640 })));
  const sb = briefReference(rb, calibrate(rb, { topUnits: 700 }).placement);
  assert.ok(Math.abs(sb.slant - 12) <= 1.5, `slant ${sb.slant}`);
  const H = [[0, 0], [120, 0], [120, 320], [380, 320], [380, 0], [500, 0], [500, 700], [380, 700], [380, 350], [120, 350], [120, 700], [0, 700]];
  const rh = readReference(await decodeImage(await renderPNG([H, shifted(H, 600)], { width: 950, height: 700, k: 0.8, ox: 20, oy: 640 })));
  const bh = briefReference(rh, calibrate(rh, { topUnits: 700 }).placement);
  assert.ok(/** @type {number} */ (bh.contrast) >= 3, `contrast ${bh.contrast}`);
  assert.equal(bh.letters.length, 2);
  assert.ok(bh.spacing && Math.abs(bh.spacing.gap - 100) <= 4, `gap ${bh.spacing?.gap}`);
});

test('review fixes: quadratic splines fill, an upright N has no slant, an empty side has no edge gap', async () => {
  const { polygonsOf, fillPolygons } = await import('../src/reference/raster.js');
  // A TrueType-style diamond-ish blob: four handles before a qcurve node, and a path of handles only.
  const q = (x, y, kind = 'handle', ufoType) => ({ x, y, kind, ...(ufoType ? { ufoType } : {}) });
  const spline = { closed: true, points: [q(0, 10, 'node', 'qcurve'), q(0, 0), q(10, 0), q(20, 0), q(20, 10), q(20, 20), q(10, 20), q(0, 20)] };
  const ring = { closed: true, points: [q(0, 0), q(20, 0), q(20, 20), q(0, 20)] };
  for (const path of [spline, ring]) {
    const [poly] = polygonsOf([path]);
    const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
    assert.ok(Math.min(...xs) >= -1e-9 && Math.max(...xs) <= 20 + 1e-9 && Math.min(...ys) >= -1e-9 && Math.max(...ys) <= 20 + 1e-9, 'stays inside its handles');
    const m = fillPolygons([poly], 24, 24);
    assert.equal(m[10 * 24 + 10], 1, 'the middle is filled');
  }
  // An upright N: two stems and a steep diagonal; its slant is the stems', 0.
  const N = [[0, 0], [90, 0], [90, 480], [330, 0], [420, 0], [420, 700], [330, 700], [330, 220], [90, 700], [0, 700]];
  const rn = readReference(await decodeImage(await renderPNG([N], { width: 420, height: 700, k: 0.8, ox: 40, oy: 640 })));
  const bn = briefReference(rn, calibrate(rn, { topUnits: 700 }).placement);
  assert.ok(Math.abs(bn.slant) <= 1, `slant ${bn.slant}`);
  // An outline drawn wholly outside the reference's ink: no edges meet, so no gap is claimed.
  const r = await boltRef();
  const { placement } = calibrate(r, { topUnits: 700, left: 50 });
  const c = await compareReference(r, placement, asPaths([[[50, 0], [550, 0], [550, 700], [50, 700]]]), { region: [-10, -10, 20, 20], image: false });
  assert.equal(c.edgeGap, null);
});

test('review fixes: a tRNS key colour is transparent, a deflate bomb stops at the image size, a bowl gets an extreme node', async () => {
  const { deflateSync } = await import('node:zlib');
  const png = (/** @type {number} */ colour, /** @type {number} */ w, /** @type {number} */ h, /** @type {Uint8Array} */ raw, /** @type {Uint8Array | null} */ trns) => {
    const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (/** @type {Uint8Array} */ b) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (/** @type {string} */ t, /** @type {Uint8Array} */ d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(t, 4, 'ascii'); Buffer.from(d).copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = colour;
    return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...(trns ? [chunk('tRNS', trns)] : []), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array(0))]));
  };
  // 2 × 1 RGB: a black pixel and a white one keyed transparent.
  const keyed = await decodePNG(png(2, 2, 1, Uint8Array.from([0, 0, 0, 0, 255, 255, 255]), Uint8Array.from([0, 255, 0, 255, 0, 255])));
  assert.deepEqual([keyed.rgba[3], keyed.rgba[7]], [255, 0]);
  // The header says 4 × 4 grey, the data inflates to 64 MB: only the 20 bytes the image needs are read.
  const bomb = await decodePNG(png(0, 4, 4, new Uint8Array(64 * 1024 * 1024), null));
  assert.deepEqual([bomb.width, bomb.height, bomb.rgba.length], [4, 4, 64]);
  // A D: a straight stem and a bowl between two corners; the bowl gets a node on its rightmost point.
  const D = [[0, 0], [250, 0], ...Array.from({ length: 31 }, (_, i) => { const a = -Math.PI / 2 + (Math.PI * i) / 30; return [250 + 350 * Math.cos(a), 350 + 350 * Math.sin(a)]; }), [250, 700], [0, 700]].map(([x, y]) => [Math.round(x), Math.round(y)]);
  const rd = readReference(await decodeImage(await renderPNG([D], { width: 560, height: 700, k: 0.8, ox: 40, oy: 640 })));
  const { placement } = calibrate(rd, { topUnits: 700, left: 0 });
  const t = traceReference(rd, placement, { mode: 'curves' });
  const nodes = t.paths[0].points.filter((p) => p[2] !== 'o');
  assert.ok(nodes.some(([x, y, type]) => x >= 595 && Math.abs(y - 350) <= 6 && type === 'smooth'), `a smooth node at the bowl's right extreme: ${JSON.stringify(nodes)}`);
});

// Issue #299: a line-fill reads as the letterform its lines fill, not as a monoline sans of strands.
test('line-fill (#299): brief, trace and compare read the envelope, and asDrawn keeps the strands', async () => {
  const { zero, hatched } = await import('./fixtures/specimenPage.js');
  const W = 300, H = 360;
  const image = (/** @type {any} */ shape) => {
    const rgba = new Uint8Array(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (shape.inside(x + 0.5, y + 0.5)) rgba.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3);
    return { width: W, height: H, rgba };
  };
  const shape = zero(150, 180, 300, 0.17, 0.06);
  const solid = readReference(image(shape)), lines = readReference(image(hatched(shape, 7, 3)));
  const place = calibrate(solid, { topUnits: 700 }).placement;
  const a = briefReference(solid, place, { capHeight: 700 }), b = briefReference(lines, place, { capHeight: 700 });
  assert.equal(a.lineFill, undefined, 'a solid 0 is no line-fill');
  assert.ok(b.lineFill, 'the hatched 0 is a line-fill');
  assert.equal(b.lineFill.direction, 'parallel');
  assert.ok(Math.abs(b.lineFill.pitch - 7 * 700 / 300) < 3, `pitch ${b.lineFill.pitch} units`);
  assert.ok(Math.abs(b.contrast - a.contrast) <= 0.5, `contrast ${b.contrast} against ${a.contrast}`);
  assert.ok(Math.abs(b.stroke.thick - a.stroke.thick) / a.stroke.thick < 0.15, `thick ${b.stroke.thick} against ${a.stroke.thick}`);
  // The negative control: as drawn, each hairline is a stroke, which is what the issue reported.
  const drawn = briefReference(lines, place, { capHeight: 700, asDrawn: true });
  assert.equal(drawn.contrast, 1);
  assert.equal(drawn.stroke.thin, drawn.stroke.thick);
  const t = traceReference(lines, place);
  assert.equal(t.mode, 'curves');
  assert.equal(t.silhouette, true);
  assert.deepEqual(t.landmarks.map((l) => l.role), ['outer', 'counter']);
  assert.ok(traceReference(lines, place, { asDrawn: true }).paths.length > 20, 'as drawn, every strand is a path');
  const paths = t.paths.map((p) => ({ closed: true, points: p.points.map(([x, y, k]) => ({ x, y, kind: k === 'o' ? 'offcurve' : 'node' })) }));
  const c = await compareReference(lines, place, paths, { image: false });
  assert.ok(c.pass && c.lineFill, `IoU ${c.iou} against the envelope`);
  assert.ok(!(await compareReference(lines, place, paths, { image: false, asDrawn: true })).pass, 'against the strands it cannot pass');
  // Half the 0 drawn: the strands it misses still count, since the window grows by the envelope.
  const left = paths.map((p) => ({ ...p, points: p.points.map((q) => ({ ...q, x: Math.min(q.x, 350) })) }));
  const half = await compareReference(lines, place, left, { image: false });
  assert.ok(!half.pass, `half a 0 must not pass, IoU ${half.iou}`);
});

test('line-fill (#299, review): text and solid sketches are read as drawn', async () => {
  for (const f of ['n-width-spec.png', 'n-sketch.png', 'bolt-m.png']) {
    const r = readReference(await decodeImage(new Uint8Array(readFileSync(new URL(`../evals/images/${f}`, import.meta.url)))));
    const place = calibrate(r, { topUnits: 700 }).placement;
    assert.equal(briefReference(r, place, { capHeight: 700 }).lineFill, undefined, `${f} is no line-fill`);
    assert.equal(traceReference(r, place).silhouette, undefined, `${f} traces as drawn`);
  }
});

test('encodeRGBPNG writes RGB and RGBA that decode to the same bytes, and Sub-filters smooth rows small', async () => {
  const { encodeRGBPNG } = await import('../src/reference/png.js');
  const W = 300, H = 200, rgb = new Uint8Array(W * H * 3), rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // Paper lit unevenly, as a photographed page is: every pixel a shade off its neighbours.
    const c = [Math.round(160 + (x * x) / 1000 + y / 4) & 255, Math.round(150 + (x * x) / 1200 + y / 3) & 255, Math.round(120 + (x * x) / 1500 + y / 5) & 255];
    rgb.set(c, (y * W + x) * 3); rgba.set([...c, (x * 7) & 255], (y * W + x) * 4);
  }
  for (const [data, bpp] of [[rgb, 3], [rgba, 4]]) {
    const png = await encodeRGBPNG(W, H, /** @type {Uint8Array} */ (data));
    const img = await decodePNG(png);
    for (let i = 0; i < W * H; i++) for (let c = 0; c < bpp; c++) assert.equal(img.rgba[i * 4 + c], /** @type {Uint8Array} */ (data)[i * bpp + c]);
    if (bpp === 3) assert.ok(png.length < 0.1 * rgb.length, `${png.length} bytes for ${rgb.length} of RGB`);
  }
});

// Issue #461, slice 3: an inline (a thin channel of paper down each stroke) is read as the letter
// with its channels filled, plus the channel, not as two walls per stroke.
test('#461 slice 3: inlineOf reads an inline H as its envelope plus the channel, and solid, off-centre or wide-slot ink as no inline', async () => {
  const { inlineOf } = await import('../src/reference/inline.js');
  const W = 300, H = 360;
  const inBox = (/** @type {number[]} */ b, /** @type {number} */ x, /** @type {number} */ y) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3];
  const maskOf = (/** @type {number[][]} */ ink, /** @type {number[][]} */ paper) => {
    const m = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) m[y * W + x] = ink.some((b) => inBox(b, x + 0.5, y + 0.5)) && !paper.some((b) => inBox(b, x + 0.5, y + 0.5)) ? 1 : 0;
    return m;
  };
  // The H of scripts/make-inline-h.mjs: 60-pixel stems, a 45-pixel bar, a 10-pixel channel.
  const hInk = [[40, 30, 100, 330], [200, 30, 260, 330], [100, 160, 200, 205]];
  const channel = [[65, 55, 75, 305], [225, 55, 235, 305], [75, 177.5, 225, 187.5]];
  const k = inlineOf(maskOf(hInk, channel), W, H);
  assert.equal(k.inline, true, JSON.stringify({ ...k, envelope: null }));
  assert.ok(Math.abs(/** @type {number} */ (k.width) - 10) < 1, `channel ${k.width} px wide, drawn 10`);
  assert.equal(k.channels, 1, 'the three channels meet, so they are one hole');
  const solid = maskOf(hInk, []);
  assert.deepEqual([...(/** @type {Uint8Array} */ (k.envelope))], [...solid], 'the envelope is the H with its channel filled');
  assert.equal(inlineOf(solid, W, H).inline, false, 'a solid H has no inline');
  // A solid ring: its counter is a hole, but a wide one.
  assert.equal(inlineOf(maskOf([[40, 30, 260, 330]], [[100, 90, 200, 270]]), W, H).inline, false, 'an O\'s counter is no channel');
  // A heavy condensed O: its counter is thin, long and centred too, but filled it is one blob.
  const condensed = inlineOf(maskOf([[75, 30, 225, 330]], [[135, 55, 165, 305]]), W, H);
  assert.equal(condensed.inline, false, `a condensed O's counter is no channel (${JSON.stringify({ ...condensed, envelope: null })})`);
  // The same channel pushed against one side of each stroke: off centre, so not an inline.
  const offCentre = [[45, 55, 55, 305], [205, 55, 215, 305], [55, 165, 205, 175]];
  const off = inlineOf(maskOf(hInk, offCentre), W, H);
  assert.equal(off.inline, false, `a channel against a side is no inline (middle ${off.middle})`);
  // A channel broken into short dashes, each under 6 times as long as it is wide, is no inline.
  const dashes = [];
  for (let y = 55; y + 30 <= 305; y += 36) dashes.push([65, y, 75, y + 30], [225, y, 235, y + 30]);
  const dashed = inlineOf(maskOf(hInk, dashes), W, H);
  assert.equal(dashed.inline, false, `short dashes are no inline (${JSON.stringify({ ...dashed, envelope: null })})`);
  // A tight monoline loop (a cursive l: a 16-pixel pen round a 20-pixel eye) is no inline: its eye is
  // wider than the walls beside it, and filling it leaves the pen's entry and exit bare.
  // With its entry and exit strokes, so the filled loop is no blob and the eye's width alone decides.
  const loop = inlineOf(maskOf([[124, 60, 176, 300], [60, 284, 124, 300], [176, 284, 240, 300]], [[140, 76, 160, 284]]), W, H);
  assert.equal(loop.inline, false, `a tight loop is no inline (${JSON.stringify({ ...loop, envelope: null })})`);
  // A slot twice as wide as the walls beside it (a stencil cut, or a counter) is no inline.
  const wide = [[55, 55, 85, 305], [215, 55, 245, 305], [85, 172.5, 215, 192.5]];
  assert.equal(inlineOf(maskOf(hInk, wide), W, H).inline, false, 'a slot half the stroke wide is no inline');
  // Near the limits (#537): a channel may be 0.8 of the wall beside it, and must run along half the strokes.
  const stems = (/** @type {number} */ across, /** @type {number} */ y0, /** @type {number} */ y1) => [70, 230].map((x) => [x - across / 2, y0, x + across / 2, y1]);
  assert.equal(inlineOf(maskOf(hInk, stems(16, 55, 305)), W, H).inline, true, 'a channel 0.73 of its wall is an inline');
  // A wider channel, up to 1.5 walls, when no stroke is left bare and it keeps its width (#537).
  assert.equal(inlineOf(maskOf(hInk, stems(18, 55, 305)), W, H).inline, true, 'a channel 0.86 of its wall is an inline');
  const thirds = inlineOf(maskOf(hInk, [[60, 55, 80, 305], [220, 55, 240, 305], [80, 172.5, 220, 192.5]]), W, H);
  assert.ok(thirds.inline && Math.abs(/** @type {number} */ (thirds.width) - 20) < 1, `an equal-thirds H is an inline ${thirds.width} px wide, drawn 20`);
  assert.equal(inlineOf(maskOf(hInk, stems(26, 55, 305)), W, H).inline, true, 'a channel 1.5 of its wall is an inline');
  assert.equal(inlineOf(maskOf(hInk, stems(28, 55, 305)), W, H).inline, false, 'a channel 1.75 of its wall is none');
  // The same even, straight-sided eye in a pen's loop is none: its tails are bare, or so short that it is one blob.
  for (const eye of [18, 20, 22]) for (const tail of [8, 16, 64]) {
    const x0 = 150 - eye / 2, x1 = 150 + eye / 2;
    const l = inlineOf(maskOf([[x0 - 16, 60, x1 + 16, 300], [x0 - 16 - tail, 284, x0, 300], [x1, 284, x1 + 16 + tail, 300]], [[x0, 76, x1, 284]]), W, H);
    assert.equal(l.inline, false, `a loop with a ${eye}-pixel eye and ${tail}-pixel tails is no inline`);
  }
  // One short bare spur is enough: 16 pixels of it on the equal-thirds H, whose walls are 20 wide.
  const spur = inlineOf(maskOf([...hInk, [260, 100, 276, 120]], [[60, 55, 80, 305], [220, 55, 240, 305], [80, 172.5, 220, 192.5]]), W, H);
  assert.equal(spur.inline, false, 'a wide channel beside a bare spur is no inline');
  // Dust beside it is not a stroke, so it changes nothing.
  const dusty = inlineOf(maskOf([...hInk, [4, 4, 12, 12], [280, 340, 288, 348]], [[60, 55, 80, 305], [220, 55, 240, 305], [80, 172.5, 220, 192.5]]), W, H);
  assert.equal(dusty.inline, true, 'a wide inline with two specks of dust beside it is still an inline');
  // Where the thin channels alone make an inline, that reading stands: the 21-pixel slot in the block above the bar stays paper.
  const first = inlineOf(maskOf([...hInk, [115, 10, 185, 155]], [[62, 55, 78, 305], [78, 174, 223, 190], [223, 55, 237, 305], [139.5, 22, 160.5, 143]]), W, H);
  assert.deepEqual([first.inline, first.channels], [true, 1], 'a letter read by its thin channels does not take in a wide one');
  // Nor is a wide channel that swells from 14 to 24 pixels, with no stroke bare.
  const swell = [70, 230].flatMap((x) => [[x - 7, 55, x + 7, 150], [x - 12, 150, x + 12, 305]]);
  const swollen = inlineOf(maskOf(hInk, swell), W, H);
  assert.equal(swollen.inline, false, `a channel that swells is no wide inline (${JSON.stringify({ ...swollen, envelope: null })})`);
  assert.equal(inlineOf(maskOf(hInk, stems(10, 90, 270)), W, H).inline, true, 'channels along 0.55 of the strokes are an inline');
  assert.equal(inlineOf(maskOf(hInk, stems(10, 100, 260)), W, H).inline, false, 'channels along 0.49 of the strokes are none');
  // The other eval images: none carries an inline.
  for (const f of ['hatched-zero', 'monoline-ho', 'n-sketch', 'bolt-m']) {
    const r = readReference(await decodeImage(new Uint8Array(readFileSync(new URL(`../evals/images/${f}.png`, import.meta.url)))));
    assert.equal(inlineOf(r.mask, r.width, r.height).inline, false, `${f} has no inline`);
  }
});

test('#461 slice 3: strokes read an inline H as three strokes and the channel; compare reads the ink as drawn', async () => {
  const { strokesReference, matchReference } = await import('../src/reference/index.js');
  const r = readReference(await decodeImage(new Uint8Array(readFileSync(new URL('../evals/images/inline-h.png', import.meta.url)))));
  const place = calibrate(r, { topUnits: 700, left: 0 }).placement;
  const k = /** @type {any} */ (strokesReference(r, place, {}));
  assert.equal(k.strokes.length, 3, 'two stems and a bar, not the walls either side of each channel');
  assert.ok(k.inline && Math.abs(k.inline.width - 23.3) < 2, `inline ${JSON.stringify(k.inline)}: 10 px at 2.33 units a pixel`);
  assert.equal(k.inline.end, 'stop');
  const b = /** @type {any} */ (briefReference(r, place, {}));
  assert.ok(b.inline, 'the brief reports the inline');
  assert.ok(!(/** @type {any} */ (briefReference(r, place, { asDrawn: true })).inline), 'asDrawn keeps the channel in the brief');
  const drawn = /** @type {any} */ (strokesReference(r, place, { inline: false }));
  assert.ok(!drawn.inline && drawn.strokes.length !== 3, `inline: false reads the walls as drawn (${drawn.strokes.length} strokes)`);
  // A solid H drawn over it does not pass: compare reads the channel as paper.
  const solidH = [[[0, 0], [140, 0], [140, 300], [373, 300], [373, 0], [513, 0], [513, 700], [373, 700], [373, 405], [140, 405], [140, 700], [0, 700]]];
  const m = matchReference(r, place, asPaths(solidH)).result;
  assert.ok(!m.lineFill && m.iou < 0.95, `a solid H matches the inline H at IoU ${m.iou}, which counts the channel`);
});

test('#677: strokes are placed from pixel centres, so a level or upright stroke lands on the ink', async () => {
  const { readStrokes } = await import('../src/reference/strokes.js');
  const N = 120, tf = { scale: 1, toUnits: (/** @type {{ x: number, y: number }} */ p) => p };
  for (const w of [9, 10, 17, 18]) for (const upright of [true, false]) {
    const m = new Uint8Array(N * N);
    for (let a = 10; a < 110; a++) for (let b = 40; b < 40 + w; b++) m[upright ? a * N + b : b * N + a] = 1;
    const { strokes } = readStrokes(m, N, N, { x0: 0, y0: 0, x1: N, y1: N }, tf);
    assert.equal(strokes.length, 1);
    // An odd width has a middle pixel; an even one's middle falls between two, and thinning takes either.
    for (const p of strokes[0].points) {
      const off = Math.abs(Number(p[upright ? 0 : 1]) - (40 + w / 2));
      assert.ok(off <= (w % 2 ? 0.05 : 0.55), `${w} pixels wide, ${upright ? 'upright' : 'level'}: ${off} pixels off`);
    }
  }
  // The half pixel is the image's, so it is scaled and turned over with the rest: 2 units a pixel, y up.
  const m = new Uint8Array(N * N);
  for (let a = 10; a < 110; a++) for (let b = 40; b < 49; b++) m[b * N + a] = 1;
  const { strokes } = readStrokes(m, N, N, { x0: 0, y0: 0, x1: N, y1: N }, { scale: 2, toUnits: (/** @type {{ x: number, y: number }} */ p) => ({ x: 2 * p.x, y: 700 - 2 * p.y }) });
  for (const p of strokes[0].points) assert.ok(Math.abs(Number(p[1]) - (700 - 2 * 44.5)) < 0.1, `the level stroke's line at y ${p[1]}`);
});

test('#690: a straight stroke that tapers is one piece with a width at each end, and the drawn stroke has them', async () => {
  const { readStrokes } = await import('../src/reference/strokes.js');
  const { expandStroke } = await import('../src/core/stroke.js');
  const N = 260, tf = { scale: 1, toUnits: (/** @type {{ x: number, y: number }} */ p) => p };
  /** A stroke `from` wide narrowing to `to` over `len`, cut at an angle at both ends. */
  const read = (/** @type {{ from: number, to: number, len: number, deg: number, cut?: number, extra?: (a: number, b: number) => boolean }} */ { from, to, len, deg, cut = 0, extra }) => {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180), k = Math.tan((cut * Math.PI) / 180), m = new Uint8Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x + 0.5 - 130, dy = y + 0.5 - 130, a = dx * c + dy * s, b = dy * c - dx * s;
      m[y * N + x] = (Math.abs(a - b * k) <= len / 2 && Math.abs(b) <= (from + ((to - from) * (a + len / 2)) / len) / 2) || extra?.(a, b) ? 1 : 0;
    }
    return readStrokes(m, N, N, { x0: 0, y0: 0, x1: N, y1: N }, tf, { reach: [true, true] }).strokes;
  };
  for (const [from, to, len, deg, cut] of [[34, 20, 170, 75, 0], [36, 12, 170, 35, 25], [30, 8, 170, 110, -25], [30, 8, 120, 60, 0], [36, 12, 120, 110, 10]]) {
    const name = `${from} to ${to}, ${len} long at ${deg}°, cut ${cut}°`, [s, ...rest] = read({ from, to, len, deg, cut });
    assert.equal(rest.length, 0, name);
    assert.equal(s.points.length, 2, `${name}: ${s.points.length} points`);
    // The `from` end is the one further back along the axis.
    const c = Math.cos((deg * Math.PI) / 180), d = Math.sin((deg * Math.PI) / 180), back = (/** @type {any} */ p) => p[0] * c + p[1] * d;
    const w = back(s.points[0]) < back(s.points[1]) ? [...(s.widths ?? [])] : [...(s.widths ?? [])].reverse();
    assert.equal(w.length, 2, `${name}: one width, ${s.width}`);
    assert.ok(Math.abs(w[0] - from) < 2.5 && Math.abs(w[1] - to) < 2.5, `${name} reads ${w}`);
    // Drawn again, the stroke's sides are two straight lines that far apart at the ends.
    const [outline] = expandStroke({ points: /** @type {any} */ (s.points) }, { widths: /** @type {number[]} */ (s.widths) }).paths;
    assert.equal(outline.points.length, 4, `${name}: drawn with ${outline.points.length} nodes`);
  }
  // An even stroke keeps one width, and one joined by a bar is not read as tapering for its wide place there.
  for (const s of [...read({ from: 24, to: 24, len: 170, deg: 35 }), ...read({ from: 24, to: 24, len: 170, deg: 0, extra: (a, b) => Math.abs(a - 50) < 12 && b > 0 && b < 80 })]) assert.ok(Math.abs((s.width ?? 0) - 24) < 2, `24 wide reads ${s.width ?? s.widths}`);
  // Nor does a short one taper for the few widths read between its cut ends.
  for (const [w, len, deg, cut] of [[24, 72, 110, 20], [12, 42, 170, 0]]) for (const s of read({ from: w, to: w, len, deg, cut })) assert.ok(Math.abs((s.width ?? 0) - w) < 2, `${w} wide and ${len} long reads ${s.width ?? s.widths}`);
  // However a short stroke is cut, no end is read much wider than its ink.
  for (const deg of [0, 20, 40, 60, 80]) for (const s of read({ from: 12, to: 12, len: 26, deg, cut: 40 })) for (const w of s.widths ?? [s.width ?? 0]) assert.ok(w < 18, `12 wide and 26 long at ${deg}° reads ${s.widths ?? s.width}`);
  // A stroke that comes to a point still has a width there, as the stroke operation needs.
  for (const len of [60, 78, 150]) for (const s of read({ from: 24, to: 0, len, deg: 20 })) assert.ok((s.widths ?? [s.width ?? 0]).every((w) => w >= 1), `a point reads ${s.widths}`);
});

test('#679: the square or slanted end of a straight stroke is read on its axis, and a real bend is kept', async () => {
  const { readStrokes } = await import('../src/reference/strokes.js');
  const N = 260, tf = { scale: 1, toUnits: (/** @type {{ x: number, y: number }} */ p) => p };
  /** @param {(a: number, b: number) => boolean} ink along and across the axis @param {number} deg @param {[boolean, boolean]} reach */
  const ends = (ink, deg, reach) => {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180), m = new Uint8Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const dx = x + 0.5 - 130, dy = y + 0.5 - 130; m[y * N + x] = ink(dx * c + dy * s, dy * c - dx * s) ? 1 : 0; }
    const { strokes } = readStrokes(m, N, N, { x0: 0, y0: 0, x1: N, y1: N }, tf, { reach });
    assert.equal(strokes.length, 1);
    const pts = strokes[0].points.map((p) => ({ along: (Number(p[0]) - 130) * c + (Number(p[1]) - 130) * s, off: Math.abs((Number(p[1]) - 130) * c - (Number(p[0]) - 130) * s) }));
    return { nodes: pts.length, first: pts[0], last: pts[pts.length - 1], width: strokes[0].width, widths: strokes[0].widths };
  };
  for (const deg of [20, 35, 70, 160]) for (const w of [16, 30]) for (const cut of [0, 20]) for (const butt of deg === 70 ? [false, true] : [false]) {
    const skew = Math.tan((cut * Math.PI) / 180), name = `${deg}°, ${w} wide, cut ${cut}°, ${butt ? 'butt' : 'plain'}`;
    const r = ends((a, b) => Math.abs(b) <= w / 2 && Math.abs(a - b * skew) <= 80, deg, [butt, butt]);
    assert.equal(r.nodes, 2, `${name}: ${r.nodes} nodes`);
    for (const e of [r.first, r.last]) {
      assert.ok(e.off < 1.6, `${name}: an end ${e.off} off the axis`);
      assert.ok(Math.abs(Math.abs(e.along) - (butt ? 80 : 80 - w / 2)) < 2.6, `${name}: an end at ${e.along} along it`);
    }
  }
  // A stroke that really turns 45° over its last half width: there is ink outside the straight stroke's sides.
  const w = 24, foot = (/** @type {number} */ a, /** @type {number} */ b) => { const t = Math.max(0, Math.min(12, ((a - 60) + b) / Math.SQRT2)); return Math.hypot(a - 60 - t / Math.SQRT2, b - t / Math.SQRT2) <= w / 2; };
  const bent = ends((a, b) => (Math.abs(b) <= w / 2 && a >= -80 && a <= 60) || foot(a, b), 20, [false, false]);
  assert.ok(Math.max(bent.first.off, bent.last.off) > 5, `a real bend was flattened: ${JSON.stringify(bent)}`);
  // A bend of 35° with a leg of one and a half widths: no straight width lies before the end, so it is not laid on a line across the bend.
  const cos = Math.cos((35 * Math.PI) / 180), sin = Math.sin((35 * Math.PI) / 180);
  const leg = ends((a, b) => (Math.abs(b) <= 13 && a >= -80 && a <= 40) || (Math.abs(b * cos - (a - 40) * sin) <= 13 && (a - 40) * cos + b * sin >= 0 && (a - 40) * cos + b * sin <= 39), 20, [true, true]);
  assert.ok([leg.first, leg.last].some((e) => Math.hypot(e.along - (40 + 39 * cos), e.off - 39 * sin) < 2.5), `the leg's end: ${JSON.stringify(leg)}`);
  // An end laid straight takes the stroke's width, not the corner's it was read in, and so do the points that carry it out to the edge.
  const steep = ends((a, b) => Math.abs(b) <= 17 && Math.abs(a - b * Math.tan((40 * Math.PI) / 180)) <= 80, 45, [true, true]);
  assert.ok(Math.abs(steep.width - 34) < 3, `a stroke 34 wide cut 40° at both ends reads ${steep.width} wide`);
  // A stroke that tapers from 26 to 22: a line taken from one width of it pointed the ends 11 pixels off.
  const taper = ends((a, b) => Math.abs(a) <= 75 && Math.abs(b) <= 13 - (a + 75) / 75, 25, [true, true]);
  for (const e of [taper.first, taper.last]) assert.ok(e.off < 1.6, `a tapered stroke's end ${e.off} off its axis`);
  // Cut 20° at both ends and nicked one width from each: the ends take the stroke's usual width, not the width at the nick.
  // Nor, where the nick is shallower, the line through the widths there, which it pulls down by less than 18%.
  for (const [cut, deg, at, deep] of [[20, 70, 51, 5], [40, 35, 48.6, 3]]) {
    const nicked = ends((a, b) => Math.abs(a - b * Math.tan((cut * Math.PI) / 180)) <= 75 && Math.abs(b) <= 12 - (Math.abs(Math.abs(a) - at) < 4 ? deep : 0), deg, [true, true]);
    assert.ok(Math.abs(nicked.width - 24) < 2, `a nicked stroke 24 wide, cut ${cut}°, reads ${nicked.width} wide`);
  }
  // A stroke that narrows from 36 to 12, cut 25° at both ends: its thin end takes the width the stroke has there, not its usual one.
  const narrows = ends((a, b) => Math.abs(a - b * Math.tan((25 * Math.PI) / 180)) <= 85 && Math.abs(b) <= 12 - (a * 12) / 170, 60, [true, true]);
  assert.ok(Math.min(...(narrows.widths ?? [narrows.width]).slice(-1)) < 18, `the thin end of a stroke 36 to 12 wide reads ${narrows.widths}`);
  // A thin arc, 40° of a circle of radius 200: it bows by under a pixel over the part a line is taken from, and its ends stay on it.
  const arc = new Uint8Array(N * N), [cx, cy] = [-11.4, 271.4];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) arc[y * N + x] = Math.abs(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - 200) <= 3 && Math.abs(Math.atan2(cy - y - 0.5, x + 0.5 - cx) - Math.PI / 4) <= Math.PI / 9 ? 1 : 0;
  const [curve] = readStrokes(arc, N, N, { x0: 0, y0: 0, x1: N, y1: N }, tf, { reach: [true, true] }).strokes;
  for (let k = 0; k + 1 < curve.points.length;) {
    const bend = curve.points[k + 1][2] === 'o', q = (bend ? [0, 1, 2, 3] : [0, 0, 1, 1]).map((j) => curve.points[k + j].map(Number));
    for (let s = 0; s <= 10; s++) {
      const u = s / 10, v = 1 - u, at = (/** @type {number} */ i) => v ** 3 * q[0][i] + 3 * v * v * u * q[1][i] + 3 * v * u * u * q[2][i] + u ** 3 * q[3][i], off = Math.abs(Math.hypot(at(0) - cx, at(1) - cy) - 200);
      assert.ok(off < 1, `a thin arc's line lies ${off} off it`);
    }
    k += bend ? 3 : 1;
  }
  // A V with level tops, its arms about 24 wide there: the tops read as the arm does, where the corner's width was 16.
  const outline = [[40, 20], [68.1, 20], [130, 171.3], [191.9, 20], [220, 20], [130, 240]], v = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let inside = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) { const [x0, y0] = outline[j], [x1, y1] = outline[i]; if ((y0 > y + 0.5) !== (y1 > y + 0.5) && x + 0.5 < ((x1 - x0) * (y + 0.5 - y0)) / (y1 - y0) + x0) inside = !inside; }
    v[y * N + x] = inside ? 1 : 0;
  }
  for (const s of readStrokes(v, N, N, { x0: 0, y0: 0, x1: N, y1: N }, tf, { reach: [true, true] }).strokes) {
    const tops = s.points.flatMap((p, i) => (p[2] !== 'o' && Number(p[1]) < 40 ? [s.widths?.[i] ?? s.width] : []));
    for (const top of tops) assert.ok(Math.abs(Number(top) - 24) < 3, `a V's top reads ${top} wide`);
  }
});

test('#680: a cap cut at its node reaches the ink\'s edge past a knot of unread pixels, but an end on a stroke goes no further', async () => {
  const { readStrokes } = await import('../src/reference/strokes.js');
  const N = 260, tf = { scale: 1, toUnits: (/** @type {{ x: number, y: number }} */ p) => p };
  /** The strokes of ink given along and across an axis at deg through the middle. @param {number} deg @param {(a: number, b: number) => boolean} ink */
  const read = (deg, ink) => {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180), m = new Uint8Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const dx = x + 0.5 - 130, dy = y + 0.5 - 130; m[y * N + x] = ink(dx * c + dy * s, dy * c - dx * s) ? 1 : 0; }
    return readStrokes(m, N, N, { x0: 0, y0: 0, x1: N, y1: N }, tf, { reach: [true, true] }).strokes.map((st) => [st.points[0], st.points[st.points.length - 1]].map((p) => ({ x: Number(p[0]), y: Number(p[1]), along: (Number(p[0]) - 130) * c + (Number(p[1]) - 130) * s })));
  };
  // Each of these left a knot at an end, which then stopped about half a width short: 62 to 69 of 80.
  for (const [w, cut, deg] of [[30, 20, 120], [22, 20, 130], [22, 0, 80]]) {
    const [bar] = read(deg, (a, b) => Math.abs(b) <= w / 2 && Math.abs(a - b * Math.tan((cut * Math.PI) / 180)) <= 80);
    for (const e of bar) assert.ok(Math.abs(Math.abs(e.along) - 80) < 3, `${w} wide, cut ${cut}°, at ${deg}°: an end ${e.along} along it`);
  }
  // A stem that ends on a bar starts at the bar's line (y 70), not half a width past it.
  const tee = read(0, (a, b) => (Math.abs(b + 60) <= 7 && Math.abs(a) <= 70) || (Math.abs(a) <= 7 && b >= -60 && b <= 70));
  const stem = tee.find(([p, q]) => Math.abs(p.x - q.x) < 1);
  assert.ok(stem && Math.min(stem[0].y, stem[1].y) > 69, `the stem of a T starts at y ${stem && Math.min(stem[0].y, stem[1].y)}`);
  // The stroke of a 6 ends on its own side (x 85), and is not carried out through it.
  const [six] = read(0, (a, b) => Math.abs(Math.hypot(a, b - 30) - 45) <= 7 || (Math.abs(a + 45) <= 7 && b <= 30 && b >= -80));
  const closing = six.reduce((p, q) => (q.y > p.y ? q : p));
  assert.ok(closing.x > 84, `the 6 closes at x ${closing.x}`);
});

test('#686: a stroke that really slants by a few degrees keeps its slant, and one a hair off level or plumb is made exact', async () => {
  const { readStrokes } = await import('../src/reference/strokes.js');
  const N = 260;
  /** How far apart the two ends of a bar 160 pixels long lie across level (or plumb), in pixels. @param {number} deg @param {number} w @param {boolean} upright @param {number} scale */
  const rise = (deg, w, upright, scale) => {
    const t = ((deg + (upright ? 90 : 0)) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), m = new Uint8Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const dx = x + 0.5 - 130, dy = y + 0.5 - 130; m[y * N + x] = Math.abs(dx * c + dy * s) <= 80 && Math.abs(dy * c - dx * s) <= w / 2 ? 1 : 0; }
    const tf = { scale, toUnits: (/** @type {{ x: number, y: number }} */ p) => ({ x: scale * p.x, y: 700 - scale * p.y }) };
    const { strokes } = readStrokes(m, N, N, { x0: 0, y0: 0, x1: N, y1: N }, tf, { reach: [true, true] });
    assert.equal(strokes.length, 1);
    const p = strokes[0].points, k = upright ? 0 : 1;
    return Math.abs(Number(p[0][k]) - Number(p[p.length - 1][k])) / scale;
  };
  for (const scale of [0.25, 1, 4]) for (const upright of [false, true]) for (const w of [16, 18]) {
    const name = `${w} wide, ${upright ? 'upright' : 'level'}, ${scale} units a pixel`;
    assert.ok(Math.abs(rise(5, w, upright, scale) - 160 * Math.sin((5 * Math.PI) / 180)) < 4, `5° off, ${name}: ${rise(5, w, upright, scale)} pixels across`);
    assert.equal(rise(0.6, w, upright, scale), 0, `0.6° off, ${name}`);
  }
  // The limit is a tenth of the width, and 1 pixel for a thin stroke: the first two lie inside it and the last two outside.
  assert.equal(rise(0.65, 8, false, 1), 0, '8 wide, 0.65° off');
  assert.equal(rise(1.5, 40, false, 1), 0, '40 wide, 1.5° off');
  assert.ok(rise(3, 40, false, 1) > 6, `40 wide, 3° off: ${rise(3, 40, false, 1)} pixels across`);
  assert.ok(rise(1.5, 12, false, 1) > 2, `12 wide, 1.5° off: ${rise(1.5, 12, false, 1)} pixels across`);
});

test('#692: a slightly slanted bar is read as one straight line, and a gentle arc stays an arc', async () => {
  const { readStrokes } = await import('../src/reference/strokes.js');
  const N = 360, tf = { scale: 1, toUnits: (/** @type {{ x: number, y: number }} */ p) => p };
  /** The one stroke read from the pixels `inside` covers, measured from the centre. @param {(x: number, y: number) => boolean} inside */
  const read = (inside) => {
    const m = new Uint8Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) m[y * N + x] = inside(x + 0.5 - N / 2, y + 0.5 - N / 2) ? 1 : 0;
    const { strokes } = readStrokes(m, N, N, { x0: 0, y0: 0, x1: N, y1: N }, tf, { reach: [true, true] });
    assert.equal(strokes.length, 1);
    return strokes[0].points;
  };
  const curves = (/** @type {any[]} */ p) => p.filter((q) => q[2] === 'o').length / 2;
  /** The stroke's line, each curve sampled at 16 places. @param {any[]} p @returns {number[][]} */
  const along = (p) => {
    const out = [p[0]];
    for (let i = 0; i < p.length - 1;) {
      if (p[i + 1][2] !== 'o') { out.push(p[++i]); continue; }
      const q = p.slice(i, i + 4);
      for (let k = 1; k <= 16; k++) { const t = k / 16, u = 1 - t; out.push([0, 1].map((c) => u ** 3 * q[0][c] + 3 * u * u * t * q[1][c] + 3 * u * t * t * q[2][c] + t ** 3 * q[3][c])); }
      i += 3;
    }
    return out;
  };
  // Length, width and degrees of bars whose thinned ends stray from their line.
  for (const [len, w, deg] of [[160, 17, 3], [160, 17, 93], [300, 34, 7], [160, 34, 7], [100, 24, 4], [100, 24, 86]]) {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
    const p = read((x, y) => Math.abs(x * c + y * s) <= len / 2 && Math.abs(y * c - x * s) <= w / 2);
    assert.equal(curves(p), 0, `${len} long, ${w} wide at ${deg}° is straight: ${JSON.stringify(p)}`);
    const off = Math.max(...p.map((q) => Math.abs((q[1] - N / 2) * c - (q[0] - N / 2) * s)));
    assert.ok(off < 0.75, `${len} long, ${w} wide at ${deg}° lies ${off} pixels off its axis`);
  }
  // Radius, width, sweep and tilt of arcs: the first would read as two straight pieces if any near line did, and the
  // rest have an end a few degrees off level or plumb that must not be turned.
  for (const [R, w, sweep, tilt] of [[150, 12, 40, 0], [200, 9, 40, 25], [200, 6, 40, 25], [250, 9, 70, 0]]) {
    const t = ((tilt - 90) * Math.PI) / 180, cx = -R * Math.cos(t), cy = -R * Math.sin(t);
    const p = read((x, y) => {
      const a = Math.atan2(y - cy, x - cx) - t;
      return Math.abs(Math.hypot(x - cx, y - cy) - R) <= w / 2 && Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) <= (sweep * Math.PI) / 360;
    });
    assert.ok(curves(p) > 0, `a ${sweep}° arc of radius ${R} is curved`);
    const off = Math.max(...along(p).map((q) => Math.abs(Math.hypot(q[0] - N / 2 - cx, q[1] - N / 2 - cy) - R)));
    assert.ok(off < 1.1, `a ${sweep}° arc of radius ${R}, ${w} wide, lies ${off} pixels off its circle`);
  }
  // A tilted S shows no bow, so only the limit on how far its points stray keeps it curved. Each is 100 pixels long and 3 high.
  for (const [w, deg] of [[8, 12], [12, 30]]) {
    const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
    const p = read((x, y) => {
      const along = x * c + y * s, across = y * c - x * s;
      return Math.abs(along) <= 50 && Math.abs(across - 3 * Math.sin((along * Math.PI) / 50)) <= w / 2;
    });
    assert.ok(curves(p) > 0, `an S ${w} wide at ${deg}° is curved`);
  }
});

// Issue #499: parallel lines are measured across them, so a hatch can be rebuilt at their angle, pitch and weight.
test('line-fill (#499): rings hatched at any angle read their angle within 1°, pitch within 0.4 px and weight within 0.5 px', async () => {
  const { lineFillOf } = await import('../src/reference/linefill.js');
  const S = 3;
  // A ring hatched at `font` degrees (counterclockwise, y up), drawn with 3 × 3 samples per pixel,
  // W pixels square with radii 0.4 W and 0.2 W.
  const ringImage = (/** @type {number} */ font, /** @type {number} */ pitch, /** @type {number} */ weight, W = 300) => {
    const t = ((180 - font) * Math.PI) / 180, nx = -Math.sin(t), ny = Math.cos(t);
    const rgba = new Uint8Array(W * W * 4).fill(255);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      let k = 0;
      for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
        const px = x + (i + 0.5) / S, py = y + (j + 0.5) / S, r = Math.hypot(px - W / 2, py - W / 2);
        if (r <= 0.4 * W && r >= 0.2 * W && ((((px * nx + py * ny) % pitch) + pitch) % pitch) < weight) k++;
      }
      rgba.fill(Math.round(255 * (1 - k / (S * S))), (y * W + x) * 4, (y * W + x) * 4 + 3);
    }
    return { width: W, height: W, rgba };
  };
  const turn = (/** @type {number} */ a, /** @type {number} */ b) => { const d = Math.abs(a - b) % 180; return Math.min(d, 180 - d); };
  for (const [font, weight] of [[0, 3], [15, 3], [30, 3], [45, 3], [60, 3], [90, 3], [4, 4.5]]) {
    const r = readReference(ringImage(font, 8, weight));
    const lf = lineFillOf(r.mask, r.width, r.height);
    assert.ok(lf.lineFill && lf.across, `the ring at ${font}° is a parallel line-fill`);
    const a = /** @type {NonNullable<typeof lf.across>} */ (lf.across);
    assert.ok(turn(a.fontAngle, font) <= 1, `font angle ${a.fontAngle} for ${font}°`);
    assert.ok(turn(a.angle, 180 - font) <= 1, `image angle ${a.angle} for ${font}°`);
    assert.ok(Math.abs(a.pitch - 8) <= 0.4, `pitch ${a.pitch} at ${font}°`);
    assert.ok(Math.abs(a.weight - weight) <= 0.5, `weight ${a.weight} for ${weight} at ${font}°`);
  }
  // A ring 900 pixels across is read in blocks (more than 120,000 envelope pixels): lines along the
  // rows or columns keep their weight, which one fixed pixel per block read as 2 for 3.
  // At 1,200 pixels (a stride of 3) at oblique angles too: spreading each sample over its block
  // read 3-pixel lines as 4.1 at 30° and 4.2 at 45°.
  for (const [font, size] of [[0, 900], [90, 900], [45, 900], [30, 1200], [45, 1200]]) {
    const r = readReference(ringImage(font, 8, 3, size));
    const a = lineFillOf(r.mask, r.width, r.height).across;
    assert.ok(a && turn(a.fontAngle, font) <= 1 && Math.abs(a.weight - 3) <= 0.5 && Math.abs(a.pitch - 8) <= 0.4, `${size} px at ${font}°: ${JSON.stringify(a)}`);
  }
});

// Issue #550: where the lines happen to cut a stem must not change the strokes read from it.
test('strokes (#550): an H hatched with its lines at any of eight places reads the strokes of the solid H', async () => {
  const { letterH, hatchedAt } = await import('./fixtures/specimenPage.js');
  const W = 320, H = 360, s = 700 / 300;
  const place = /** @type {any} */ ({ x: 0, y: -30 * s, height: H * s });
  const read = async (/** @type {any} */ shape) => {
    const idx = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) idx[y * W + x] = shape.inside(x + 0.5, y + 0.5) ? 1 : 0;
    return readReference(await decodeImage(await encodePalettePNG(W, H, idx, [[255, 255, 255], [0, 0, 0]])));
  };
  /** A straight stroke from its first point to its last, as an outline. @param {any} k */
  const bar = (k) => {
    const [a, b] = [k.points[0], k.points.at(-1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]), w = k.width / 2;
    const nx = (-(b[1] - a[1]) / d) * w, ny = ((b[0] - a[0]) / d) * w;
    return [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
  };
  // Upright lines still bend a stem's axis by up to 9 units where the bar joins; the solid H's is straight.
  // Lines square to the stems' ends or sides end on straight edges; slanted ones leave longer notches and read less exactly.
  for (const [angle, most, least] of [[90, 10, 0.94], [0, 1, 0.94], [60, 20, 0.88], [45, 20, 0.85], [75, Infinity, 0.72]]) for (let x = 40; x < 48; x++) {
    const solid = await read(letterH(x, 30, 300));
    const { strokes } = strokesReference(await read(hatchedAt(letterH(x, 30, 300), angle, 8, 3)), place, { asDrawn: false, reach: [true, true] });
    const at = `lines at ${angle}°, H at ${x}`;
    if (angle !== 75) assert.equal(strokes.length, 3, at); // at 75° one place reads a fourth
    for (const k of strokes) {
      const [a, b] = [k.points[0], k.points.at(-1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (const [px, py] of k.points) {
        const off = Math.abs((px - a[0]) * (b[1] - a[1]) - (py - a[1]) * (b[0] - a[0])) / d;
        assert.ok(off <= most, `${at}: a point ${off.toFixed(1)} units off its stroke's line`);
      }
    }
    const { result } = matchReference(solid, place, asPaths(strokes.map(bar)));
    assert.ok(result.iou >= least, `${at}: IoU ${result.iou} with the solid H`);
  }
  // Solid letters: a plus is two strokes though its crossing thins to a few pixels side by side, and a
  // diagonal that thins to a staircase of short chains is one stroke, not one long crossing.
  const limb = (/** @type {number} */ ax, /** @type {number} */ ay, /** @type {number} */ bx, /** @type {number} */ by, /** @type {number} */ w) => (/** @type {number} */ x, /** @type {number} */ y) => {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = ((x - ax) * dx + (y - ay) * dy) / l;
    return t >= 0 && t <= 1 && Math.abs((x - ax) * dy - (y - ay) * dx) / Math.sqrt(l) <= w / 2;
  };
  const count = async (/** @type {any[]} */ limbs) => strokesReference(await read({ inside: (/** @type {number} */ x, /** @type {number} */ y) => limbs.some((f) => f(x, y)) }), place).strokes.length;
  for (const w of [15, 24, 33, 42]) assert.equal(await count([limb(160, 40, 160, 320, w), limb(50, 180, 270, 180, w)]), 2, `a plus of ${w} px strokes`);
  for (const w of [18, 39]) assert.equal(await count([limb(60, 50, 260, 50, w), limb(250, 50, 70, 310, w), limb(60, 310, 260, 310, w)]), 3, `a Z of ${w} px strokes`);
  // A ring joined across such a place is still closed.
  const zero = readReference(await decodeImage(new Uint8Array(readFileSync(new URL('../evals/images/hatched-zero.png', import.meta.url)))));
  const ring = strokesReference(zero, { x: 0, y: 0, height: 700 }, { asDrawn: false }).strokes;
  assert.deepEqual(ring.map((k) => k.closed), [true], 'the hatched zero is one closed stroke');
});
