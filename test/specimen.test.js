// Specimen ingestion (src/reference/specimen.js, linefill.js, traits.js, kinds.js, rubric.js,
// record.js; docs/design/specimen-ingestion.md): a synthetic specimen page split into panels,
// each glyph isolated and measured, panels sorted by kind, character sets scored on the rubric,
// and the record checked. The real page (Fab Figures, issue #299) is checked too where a copy is
// kept locally: Kim's decision keeps it out of the repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { ingestSpecimen, decodeImage, checkRecord, RUBRIC, RECORD_SCHEMA } from '../src/reference/index.js';
import { glyphsOf, readPanelGlyphs, panelInk } from '../src/reference/specimen.js';
import { gradeOf, weightBand, contrastBand, scoreSet } from '../src/reference/rubric.js';
import { measureGlyph } from '../src/reference/traits.js';
import { specimenPage, zero, hatched } from './fixtures/specimenPage.js';

const SOURCE = { url: null, title: 'synthetic specimen page', captured: '2026-12-14', how: 'drawn by test/fixtures/specimenPage.js', licence: 'test fixture', note: 'synthetic: no URL' };
const rec = ingestSpecimen(specimenPage(), { id: 'synthetic-page', source: SOURCE });
const glyph = new Map(rec.glyphs.map((g) => [g.id, g]));
const panel = (/** @type {number} */ n) => rec.panels[n - 1];

test('the page splits into its five panels, each named by kind', () => {
  assert.deepEqual(rec.panels.map((p) => p.kind), ['detailPanel', 'characterSetPanel', 'styleComparisonPanel', 'detailPanel', 'settingPanel']);
  assert.deepEqual(panel(1).box, [20, 20, 620, 250]);
  assert.ok(panel(1).tags.includes('cropped'), 'the hero runs off the edge');
  assert.ok(panel(3).tags.includes('lineFill') && panel(4).tags.includes('lineFill'));
  assert.equal(panel(5).rules.length, 4, 'the rules across the setting are found, and do not split it into panels');
  assert.equal(panel(3).rules.length, 3);
});

test('each example glyph of the character set is isolated, its caption apart and its dot kept with it', () => {
  const cs = panel(2);
  assert.equal(cs.glyphs.length, 18);
  assert.equal(cs.captions.length, 18);
  assert.equal(new Set(cs.glyphs.map((id) => glyph.get(id).line)).size, 3, 'three lines of glyphs (the captions make lines of their own)');
  const dotted = cs.glyphs.filter((id) => glyph.get(id).measures.detached.length);
  assert.equal(dotted.length, 9, 'three lines of three i-like glyphs, each with its dot');
});

test("the dots' shapes are told apart: round, square and diamond, each above its stem", () => {
  const shapes = panel(2).glyphs.flatMap((id) => glyph.get(id).measures.detached.map((d) => `${d.place}:${d.shape}`));
  assert.deepEqual(shapes.sort(), ['above:diamond', 'above:diamond', 'above:diamond', 'above:round', 'above:round', 'above:round', 'above:square', 'above:square', 'above:square']);
  for (const shape of ['round', 'square', 'diamond']) {
    const t = rec.traits.find((x) => x.concept === `specimen:${shape}-part`);
    assert.ok(t && t.value === 3 && t.evidence.length === 3, `a trait for the ${shape} dots`);
  }
});

test('ball terminals are found on the glyphs that have them, and nowhere else', () => {
  const balled = rec.glyphs.filter((g) => g.measures.balls.length);
  assert.equal(balled.length, 3);
  for (const g of balled) assert.ok(g.measures.balls[0].toStroke > 1.8, 'a ball is wider than the arm it ends');
  assert.equal(new Set(balled.map((g) => g.panel)).size, 1);
});

test('line-fill reads as an envelope plus a fill: four hatched glyphs, pitch 7, weight 3', () => {
  const lf = rec.glyphs.filter((g) => g.measures.lineFill);
  assert.equal(lf.length, 4);
  for (const g of lf) {
    assert.equal(g.measures.lineFill.pitch, 7);
    assert.equal(g.measures.lineFill.weight, 3);
  }
  assert.equal(panel(4).glyphs.length, 2, 'the strands of each hatched figure are one glyph');
  const fill = rec.scores.find((s) => s.set === panel(2).id && s.category === 'specimen:fill-and-lining');
  assert.equal(fill.position.value, 2, 'the character set itself is solid');
});

test('the character set scores a position and a grade on the measured categories', () => {
  const set = rec.scores.filter((s) => s.set === panel(2).id);
  assert.deepEqual(set.map((s) => s.category), [...RUBRIC]);
  const by = Object.fromEntries(set.map((s) => [s.category, s]));
  assert.equal(by['design-quality:weight'].position.label, '6 Medium');
  assert.equal(by['design-quality:contrast'].position.label, '5 Medium Low');
  assert.equal(by['design-quality:proportion'].position.label, 'normal');
  for (const c of ['design-quality:contrast', 'design-quality:proportion']) assert.equal(by[c].grade, 4, `${c}: drawn alike, so graded exemplary`);
  // The ball glyphs' thick stroke reads the ball (twice 0.17 of the height, against stems of 0.17): they stand outside the set, are named, and cap the grade.
  assert.equal(by['design-quality:weight'].grade, 2);
  const balls = rec.glyphs.filter((g) => g.measures.balls.length).map((g) => g.id);
  assert.match(by['design-quality:weight'].note, new RegExp(`outside the set: ${balls.join(', ')}`));
  assert.equal(by['specimen:detached-part'].position.value, 'specimen:round-part');
  assert.match(by['specimen:terminal-shape'].position.label, /ball terminals on 3 of 18/);
  for (const c of ['design-quality:slant', 'classification:genre', 'specimen:family-structure']) {
    assert.equal(by[c].basis, 'judged');
    assert.equal(by[c].position, null, `${c} is left for the model`);
  }
});

test('the record is sound, and checkRecord names what is wrong with a broken one', () => {
  assert.equal(rec.schema, RECORD_SCHEMA);
  assert.deepEqual(checkRecord(rec), []);
  const broken = structuredClone(rec);
  broken.id = 'Fab Figures';
  delete broken.source.note;
  broken.scores[0].grade = 5;
  broken.scores[1].category = 'design-quality:colour';
  broken.traits[0].evidence = ['panel-9/g1'];
  broken.glyphs[0].basis = 'guessed';
  broken.panels[0].basis = 'measured; judged';
  broken.images[0].basis = 'seen';
  const bad = checkRecord(broken);
  assert.equal(bad.length, 8, bad.join('\n'));
  assert.match(bad.join('\n'), /glyph \S+ basis is "guessed"[\s\S]*images\[0\]\.basis[\s\S]*panel panel-1 basis/);
  assert.match(bad.join('\n'), /kebab-case[\s\S]*source\.url[\s\S]*cites glyph panel-9\/g1[\s\S]*whole number from 0 to 4[\s\S]*not a rubric category/);
});

test('grades follow their bands, and a lapse in a set that agrees caps the grade', () => {
  assert.equal(gradeOf([10, 10, 10, 10]).grade, null, 'under 5 values: no grade');
  assert.equal(gradeOf([10, 10, 10, 10, 10]).grade, 4);
  // Robust cv = IQR / 1.349 / median; each band includes its upper bound.
  const at = (/** @type {number} */ cv) => { const d = cv * 1.349 * 100 / 2; return gradeOf([100 - 2 * d, 100 - d, 100, 100 + d, 100 + 2 * d]).grade; };
  assert.deepEqual([0.05, 0.051, 0.1, 0.101, 0.2, 0.201, 0.35, 0.351].map(at), [4, 3, 3, 2, 2, 1, 1, 0]);
  const lapse = gradeOf([10, 10, 10, 10, 10, 10, 10, 10, 20, 20]);
  assert.equal(lapse.grade, 2, 'two glyphs at twice the stem are a lapse');
  assert.deepEqual(lapse.outliers, [8, 9]);
  assert.equal(gradeOf([1, 10, 10, 10, 100]).grade, 2);
  // Symmetric: a low value and a high one the same way out grade the same.
  assert.equal(gradeOf([1, 10, 10, 10, 10]).grade, gradeOf([19, 10, 10, 10, 10]).grade);
});

test('PANOSE Weight (2.3) and Contrast (2.5) bands, every bound', () => {
  // Weight: height over stem, rounded to two decimals; each band includes its lower bound.
  const w = [[35, 2, 'Very Light'], [18, 3, 'Light'], [10, 4, 'Thin'], [7.5, 5, 'Book'], [5.5, 6, 'Medium'], [4.5, 7, 'Demi'], [3.5, 8, 'Bold'], [2.5, 9, 'Heavy'], [2, 10, 'Black']];
  for (const [lo, digit, label] of w) {
    assert.deepEqual(weightBand(/** @type {number} */ (lo)), { digit, label }, `${lo} is ${label}`);
    assert.equal(weightBand(/** @type {number} */ (lo) - 0.01).digit, /** @type {number} */ (digit) + 1, `just under ${lo}`);
  }
  assert.deepEqual(weightBand(1.99), { digit: 11, label: 'Extra Black' });
  // Contrast: thin over thick, rounded to two decimals; each band includes its upper bound.
  const c = [[0.8, 3, 'Very Low'], [0.65, 4, 'Low'], [0.48, 5, 'Medium Low'], [0.3, 6, 'Medium'], [0.2, 7, 'Medium High'], [0.15, 8, 'High'], [0.08, 9, 'Very High']];
  for (const [hi, digit, label] of c) {
    assert.deepEqual(contrastBand(/** @type {number} */ (hi)), { digit, label }, `${hi} is ${label}`);
    assert.equal(contrastBand(/** @type {number} */ (hi) + 0.01).digit, /** @type {number} */ (digit) - 1, `just over ${hi}`);
  }
  assert.equal(contrastBand(0.204).digit, contrastBand(0.2).digit, 'rounded before banding, so 0.2 reads the same however it was reached');
});

test('a set with lapses grades low and names the glyphs', () => {
  const glyphs = Array.from({ length: 10 }, (_, i) => ({ id: `g${i + 1}`, line: 1, box: { x0: i * 40, y0: i === 9 ? 10 : 0, x1: i * 40 + 30, y1: 50 }, parts: [], pixels: 1 }));
  const measures = glyphs.map((g, i) => ({ id: g.id, width: 30, height: g.box.y1 - g.box.y0, proportion: 30 / (g.box.y1 - g.box.y0), stroke: { median: 8, thin: 4, thick: i >= 7 ? 16 : 8 }, contrast: 0.5, detached: [], balls: [], lineFill: null }));
  const by = Object.fromEntries(scoreSet('set', glyphs, measures).map((s) => [s.category, s]));
  assert.ok(by['design-quality:weight'].grade <= 2);
  assert.match(by['design-quality:weight'].note, /outside the set: g8, g9/);
  assert.ok(by['design-quality:proportion'].grade <= 2, 'a figure drawn short');
  assert.match(by['design-quality:proportion'].note, /off the line's height: g10/);
});

test('an empty set gets no floor note, and the graded glyphs are in the evidence', () => {
  const by = Object.fromEntries(scoreSet('set', [], []).map((s) => [s.category, s]));
  assert.doesNotMatch(by['design-quality:contrast'].note, /resolution floor/);
  assert.equal(by['specimen:fill-and-lining'].position, null);
  const glyphs = Array.from({ length: 6 }, (_, i) => ({ id: `g${i}`, line: 1, box: { x0: i * 40, y0: i === 5 ? 10 : 0, x1: i * 40 + 30, y1: 50 }, parts: [], pixels: 1 }));
  const measures = glyphs.map((g) => ({ id: g.id, width: 30, height: g.box.y1 - g.box.y0, proportion: 0.6, stroke: { median: 8, thin: 4, thick: 8 }, contrast: 0.5, detached: [], balls: [], lineFill: null }));
  const p = scoreSet('set', glyphs, measures).find((s) => s.category === 'design-quality:proportion');
  assert.ok(p.evidence.includes('g5'), 'the short glyph the grade names is in the evidence');
});

test('a line of symbols, whose heights differ by design, does not lower the alignment grade', () => {
  const box = (/** @type {number} */ i, /** @type {number} */ line, /** @type {number} */ h) => ({ x0: i * 40, y0: line * 100 + 50 - h, x1: i * 40 + 30, y1: line * 100 + 50 });
  const heights = [[50, 50, 50, 50, 50, 50], [60, 35, 35, 60, 61, 50]];
  const glyphs = heights.flatMap((hs, line) => hs.map((h, i) => ({ id: `l${line}g${i}`, line: line + 1, box: box(i, line, h), parts: [], pixels: 1 })));
  const measures = glyphs.map((g) => ({ id: g.id, width: 30, height: g.box.y1 - g.box.y0, proportion: 0.6, stroke: { median: 8, thin: 4, thick: 8 }, contrast: 0.5, detached: [], balls: [], lineFill: null }));
  const by = Object.fromEntries(scoreSet('set', glyphs, measures).map((s) => [s.category, s]));
  assert.equal(by['design-quality:proportion'].grade, 4);
});

test("a hatched glyph's envelope measures within 10% of the solid glyph it fills", () => {
  const W = 160, H = 220;
  const draw = (/** @type {{ inside: (x: number, y: number) => boolean }} */ sh) => { const m = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) m[y * W + x] = sh.inside(x + 0.5, y + 0.5) ? 1 : 0; return m; };
  const box = { x0: 0, y0: 0, x1: W, y1: H };
  const g = { id: 'g', line: 1, box, parts: [], pixels: 1 };
  const solid = measureGlyph(draw(zero(80, 110, 200, 0.3, 0.15)), W, g);
  const lined = measureGlyph(draw(hatched(zero(80, 110, 200, 0.3, 0.15))), W, g);
  assert.equal(solid.lineFill, null);
  assert.ok(lined.lineFill);
  assert.ok(Math.abs(lined.stroke.thick - solid.stroke.thick) <= 0.1 * solid.stroke.thick, `${lined.stroke.thick} against ${solid.stroke.thick}`);
});

test('rules apart are rules; parallel lines close together are a hatched glyph', () => {
  const W = 120, H = 120;
  const mask = new Uint8Array(W * H);
  const fill = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[y * W + x] = 1; };
  fill(5, 5, 115, 6); fill(5, 114, 115, 115);           // two rules
  for (let y = 30; y < 90; y += 7) fill(30, y, 90, y + 3); // a hatched square
  const gs = glyphsOf(mask, W, H);
  assert.equal(gs.filter((g) => g.rule).length, 2);
  assert.equal(gs.filter((g) => !g.rule).length, 1);
});

test('the rubric categories are the ones the vocabulary links to rubric category', () => {
  const concepts = ['specimen', 'designQuality', 'classification'].flatMap((f) => JSON.parse(readFileSync(new URL(`../src/vocab/schemes/${f}.json`, import.meta.url), 'utf8')).concepts);
  const root = concepts.find((c) => c.id === 'specimen:rubric-category');
  const linked = new Set([...root.related, ...concepts.filter((c) => c.broader?.includes(root.id)).map((c) => c.id)]);
  assert.deepEqual([...linked].sort(), [...RUBRIC].sort());
});

// The real page, only where a copy is kept locally (git-ignored); its record, with no pixels, is in the repository.
const LOCAL = process.env.STEMMA_FAB_FIGURES ?? new URL('../evals/references/local/fab-figures.png', import.meta.url).pathname;
test('the Fab Figures page gives the record kept in evals/references', { skip: !existsSync(LOCAL) && 'no local copy of the page (evals/references/local/fab-figures.png)' }, async () => {
  const kept = JSON.parse(readFileSync(new URL('../evals/references/fab-figures.json', import.meta.url), 'utf8'));
  const now = ingestSpecimen(await decodeImage(new Uint8Array(readFileSync(LOCAL))), { id: kept.id, source: kept.source });
  assert.deepEqual(now.panels.map((p) => p.kind), kept.panels.map((p) => p.kind));
  const pos = (/** @type {any} */ r) => r.scores.map((s) => `${s.set} ${s.category} ${s.position?.label ?? s.position?.value ?? '-'} ${s.grade}`);
  assert.deepEqual(pos(now), pos(kept));
  assert.deepEqual(now.traits.map((t) => t.statement), kept.traits.map((t) => t.statement), 'the traits too, so the outlier gate is exercised');
});

test('the kept Fab Figures record is sound and shows what the page shows', () => {
  const kept = JSON.parse(readFileSync(new URL('../evals/references/fab-figures.json', import.meta.url), 'utf8'));
  assert.deepEqual(checkRecord(kept), []);
  const kinds = kept.panels.map((p) => p.kind);
  assert.equal(kinds.filter((k) => k === 'characterSetPanel').length, 4, 'one per style shown');
  assert.deepEqual(kinds.slice(1, 12), ['detailPanel', 'styleComparisonPanel', 'characterSetPanel', 'characterSetPanel', 'characterSetPanel', 'characterSetPanel', 'settingPanel', 'settingPanel', 'detailPanel', 'detailPanel', 'detailPanel']);
  assert.ok(kept.traits.some((t) => t.concept === 'specimen:line-fill'));
  assert.equal(kept.source.url, 'https://www.behance.net/gallery/44142975/Fab-Figures-Typeface');
  assert.match(kept.source.note, /not fetched/);
  assert.ok(!JSON.stringify(kept).includes('rgba'), 'no pixels');
  // Its hairlines are about 3 px, the resolution floor: no contrast grade, and no contrast outliers.
  assert.ok(kept.scores.filter((s) => s.category === 'design-quality:contrast').every((s) => s.grade === null && /resolution floor/.test(s.note)));
  assert.ok(!kept.traits.some((t) => t.concept === 'design-quality:contrast'));
});

// Swash lettering (issues #313 to #315, found on a Herb Lubalin letterhead that stays local):
// letters joined by swashes, parallel flourishes with contrast, and balls the stroke swells into.
/** A mask of the given size with the shapes' pixels set: inside(x, y) at each pixel's centre. */
function maskOf(/** @type {number} */ w, /** @type {number} */ h, /** @type {((x: number, y: number) => boolean)[]} */ shapes) {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (shapes.some((s) => s(x + 0.5, y + 0.5))) m[y * w + x] = 1;
  return m;
}
const box = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => (/** @type {number} */ x, /** @type {number} */ y) => x >= x0 && x < x1 && y >= y0 && y < y1;

test('a part that swashes round lines of other letters is one fused glyph, and the letters inside stay apart (#313)', () => {
  // A tall stroke with hairline swashes across the top and bottom, round two rows of four letters.
  const swash = [box(20, 10, 34, 290), box(20, 10, 280, 13), box(20, 287, 280, 290)];
  const letters = [];
  for (const top of [60, 170]) for (let i = 0; i < 4; i++) letters.push(box(60 + i * 50, top, 80 + i * 50, top + 40));
  const mask = maskOf(300, 300, [...swash, ...letters]);
  const gs = glyphsOf(mask, 300, 300);
  assert.equal(gs.length, 9, 'the swash and the eight letters, not one glyph');
  const fused = gs.filter((g) => g.fused);
  assert.equal(fused.length, 1);
  assert.deepEqual(fused[0].box, { x0: 20, y0: 10, x1: 280, y1: 290 });
  assert.equal(new Set(gs.filter((g) => !g.fused).map((g) => g.line)).size, 2, 'the letters keep their two lines');
  // Measured on its own ink: the letters inside its box are not its strokes.
  const m = measureGlyph(mask, 300, fused[0]);
  assert.ok(m.stroke.thick >= 12 && m.stroke.thick <= 14, `the 14 px stroke, not a 20 px letter: ${m.stroke.thick}`);
  assert.equal(m.detached.length, 0);
});

test('a tall glyph with small captions under it is not fused (#313)', () => {
  const shapes = [box(100, 10, 130, 200)];
  for (let i = 0; i < 6; i++) shapes.push(box(40 + i * 30, 230, 55 + i * 30, 240));
  const gs = glyphsOf(maskOf(260, 260, shapes), 260, 260);
  assert.ok(gs.length >= 7 && !gs.some((g) => g.fused));
});

test('parallel flourishes set far apart are not a line-fill, though they cross an envelope several times (#314)', async () => {
  const { lineFillOf } = await import('../src/reference/linefill.js');
  const bandsOf = (/** @type {number[]} */ weights, /** @type {number} */ gap) => {
    const out = [];
    let y = 10;
    for (const t of weights) { out.push(box(10, y, 130, y + t)); y += t + gap; }
    return { shapes: out, h: y + 10 };
  };
  // Flourishes with contrast, 13 px apart: three of their widths and more.
  const far = bandsOf([6, 3, 6, 3, 6, 3, 6], 13);
  const lf = lineFillOf(maskOf(140, far.h, far.shapes), 140, far.h);
  assert.ok(lf.strands >= 3 && lf.inkShare <= 0.55, `the crossing rule alone would call it a fill (strands ${lf.strands}, share ${lf.inkShare})`);
  assert.equal(lf.lineFill, false, 'its strokes stand too far apart for a fill');
  // Lines that swell and thin, close together, are a fill (op-art figures, as in Fab Figures' patterned styles).
  const near = bandsOf([6, 2, 6, 2, 6, 2, 6, 2, 6], 4);
  assert.equal(lineFillOf(maskOf(140, near.h, near.shapes), 140, near.h).lineFill, true);
  const even = bandsOf([3, 3, 3, 3, 3, 3, 3], 5);
  assert.equal(lineFillOf(maskOf(140, even.h, even.shapes), 140, even.h).lineFill, true);
});

test('a ball the stroke swells into, with a spur, is a ball terminal (#315)', async () => {
  const { ballTerminals } = await import('../src/reference/traits.js');
  const C = { x: 50, y: 50 }, R = 12;
  const ball = (/** @type {number} */ x, /** @type {number} */ y) => (x - C.x) ** 2 + (y - C.y) ** 2 <= R * R;
  // The neck: along the diagonal, 11 px from its middle to its edge at the ball, 3 px 40 px out.
  const neck = (/** @type {number} */ x, /** @type {number} */ y) => {
    const s = ((x - C.x) + (y - C.y)) / Math.SQRT2, q = Math.abs((x - C.x) - (y - C.y)) / Math.SQRT2;
    const hw = s < 12 ? 11 : Math.max(3, 11 - (8 * (s - 12)) / 28);
    return s >= 0 && s <= 80 && q <= hw;
  };
  // A spur to the left, reaching past 1.4R but not to 2.2R.
  const spur = (/** @type {number} */ x, /** @type {number} */ y) => { const s = C.x - x; return s >= 8 && s <= 20 && Math.abs(y - C.y) <= 4 * (1 - (s - 8) / 12); };
  const crop = { mask: maskOf(140, 140, [ball, neck, spur]), width: 140, height: 140 };
  const balls = ballTerminals(crop);
  assert.equal(balls.length, 1);
  assert.ok(Math.hypot(balls[0].x - C.x, balls[0].y - C.y) <= 2 && Math.abs(balls[0].r - R) <= 1.5);
  // A stroke as thick as the ball going on is a stem's end, not a ball.
  const stem = { mask: maskOf(140, 140, [ball, box(38, 50, 62, 140)]), width: 140, height: 140 };
  assert.deepEqual(ballTerminals(stem), []);
});

test('a wedge-cut stroke end is not a ball, a round one is (PR 317 review)', async () => {
  const { ballTerminals } = await import('../src/reference/traits.js');
  // A stroke along +x ending flat at x = 40, half as wide as hw(s) at s px from its end.
  const stroke = (/** @type {(s: number) => number} */ hw) => (/** @type {number} */ x, /** @type {number} */ y) => x >= 40 && Math.abs(y - 80) <= hw(x - 40);
  const crop = (/** @type {any[]} */ shapes) => ({ mask: maskOf(160, 160, shapes), width: 160, height: 160 });
  // Swells into its end like a ball would, but the end is cut straight.
  assert.deepEqual(ballTerminals(crop([stroke((s) => Math.max(4, 12 - 0.4 * s))])), []);
  assert.deepEqual(ballTerminals(crop([stroke((s) => Math.max(3, 12 - 0.6 * s))])), []);
  // The same stroke with a round end is a ball.
  const round = (/** @type {number} */ x, /** @type {number} */ y) => (x - 40) ** 2 + (y - 80) ** 2 <= 144;
  const balls = ballTerminals(crop([stroke((s) => Math.max(3, 12 - 0.3 * s)), round]));
  assert.equal(balls.length, 1);
  assert.ok(Math.abs(balls[0].r - 12) <= 1.5, `r ${balls[0].r}`);
});

// Lettering compositions (five hand-lettered pieces Kim shared, kept local: someone else's
// artwork): words drawn as interlocking shapes that do not sit on lines.
/**
 * Seven words drawn as diagonal bands of parallel strokes joined at one end, side by side: they
 * never touch, and each one's box holds most of the others, as interlocking lettering does.
 * @param {number} n strokes per band @param {number} weight @param {number} pitch
 */
function bands(n, weight, pitch) {
  const W = 400, H = 400, R = Math.SQRT1_2, half = ((n - 1) * pitch) / 2 + weight / 2, step = 2 * half + 16;
  const unit = (/** @type {number} */ k) => (/** @type {number} */ x, /** @type {number} */ y) => {
    const px = x - W / 2, py = y - H / 2, t = (px + py) * R, s = (px - py) * R - (k - 3) * step;
    if (Math.abs(s) >= half || t < -100 || t >= 100) return false;
    if (t < -94) return true;
    for (let i = 0; i < n; i++) if (Math.abs(s - (i * pitch - ((n - 1) * pitch) / 2)) < weight / 2) return true;
    return false;
  };
  return { mask: maskOf(W, H, Array.from({ length: 7 }, (_, k) => unit(k))), W, H };
}

test('a lettering composition reads as its shapes, each one fused, and as a setting tagged lettering', async () => {
  const { panelKind } = await import('../src/reference/kinds.js');
  const { partsOf } = await import('../src/reference/bitmap.js');
  const { mask, W, H } = bands(3, 6, 14);
  assert.equal(partsOf(mask, W, H).parts.length, 7, 'seven shapes that do not touch');
  const { glyphs: gs, lettering } = readPanelGlyphs(mask, W, H);
  assert.ok(lettering);
  assert.equal(gs.length, 7, 'not one glyph: each shape is its own');
  assert.ok(gs.every((g) => g.fused), 'each may hold several letters');
  const k = panelKind({ width: W, height: H, glyphs: gs, measures: gs.map((g) => measureGlyph(mask, W, g)), mask, lettering });
  assert.equal(k.kind, 'settingPanel');
  assert.ok(k.tags.includes('lettering'));
  assert.equal(k.specimen.length, 7);
});

test('a fused shape is a line-fill only when its lines are fine against it: monoline lettering is not', async () => {
  const { lineFillOf } = await import('../src/reference/linefill.js');
  // Vertical strokes, joined by a bar across the top, as one connected shape.
  const comb = (/** @type {number} */ n, /** @type {number} */ weight, /** @type {number} */ pitch, /** @type {number} */ tall) => {
    const shapes = [box(10, 10, 10 + (n - 1) * pitch + weight, 10 + weight)];
    for (let i = 0; i < n; i++) shapes.push(box(10 + i * pitch, 10, 10 + i * pitch + weight, 10 + tall));
    const w = 20 + (n - 1) * pitch + weight, h = tall + 20;
    return { mask: maskOf(w, h, shapes), w, h, g: { id: 'g1', line: 1, box: { x0: 10, y0: 10, x1: w - 10, y1: h - 10 }, parts: [], pixels: 0, fused: true } };
  };
  // Six 6 px strokes 7 px apart, 160 px tall: 3% of the shape's height, a word drawn in monoline.
  const mono = comb(6, 6, 13, 160);
  assert.equal(lineFillOf(mono.mask, mono.w, mono.h).lineFill, true, 'the fill rule alone calls it a line-fill');
  assert.equal(measureGlyph(mono.mask, mono.w, mono.g).lineFill, null, 'a fused shape: lettering strokes');
  assert.ok(measureGlyph(mono.mask, mono.w, { ...mono.g, fused: false }).lineFill, 'one glyph: still a fill');
  // Twelve 3 px lines 3 px apart, 260 px tall: 1% of its height, a hatched fill.
  const fine = comb(12, 3, 6, 260);
  assert.ok(measureGlyph(fine.mask, fine.w, fine.g).lineFill);
});

/** An RGBA image, white, with each shape painted its colour. */
function paint(/** @type {number} */ W, /** @type {number} */ H, /** @type {[(x: number, y: number) => boolean, number[]][]} */ shapes) {
  const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (const [s, c] of shapes) if (s(x + 0.5, y + 0.5)) { rgba.set([...c, 255], (y * W + x) * 4); break; }
  return { width: W, height: H, rgba };
}
const RED = [220, 40, 40], BLUE = [40, 80, 220];
/** Nine diagonal words, red and blue in turn; two pairs touch where a red word's stroke runs on. */
const LETTERING = (() => {
  const W = 480, H = 480, R = Math.SQRT1_2;
  const word = (/** @type {number} */ k) => (/** @type {number} */ x, /** @type {number} */ y) => {
    const px = x - W / 2, py = y - H / 2, t = (px + py) * R, s = (px - py) * R - (k - 4) * 50;
    if (t < -90 || t >= 90) return false;
    if ((k === 2 || k === 6) && Math.abs(t) < 3 && s >= 0 && s < 34) return true; // the stroke that runs on into the next word
    // Red words' strokes are 6 px, blue words' 10 px.
    const half = k % 2 ? 5 : 3;
    if (Math.abs(s) >= 14 + half) return false;
    return t < -84 || Math.abs(s) < half || Math.abs(s - 14) < half || Math.abs(s + 14) < half;
  };
  const img = paint(W, H, Array.from({ length: 9 }, (_, k) => /** @type {[(x: number, y: number) => boolean, number[]]} */ ([word(k), k % 2 ? BLUE : RED])));
  return { W, H, img, ink: panelInk(img, { x0: 0, y0: 0, x1: W, y1: H }, [255, 255, 255]) };
})();

test('in a lettering composition, words of different colours that touch stay apart; a two-tone letter stays whole', async () => {
  const { W, H, ink } = LETTERING;
  assert.ok(ink.classes, 'two inks');
  assert.equal(glyphsOf(ink.mask, W, H).length, 7, 'by ink alone, the touching pairs are one shape each');
  const gs = glyphsOf(ink.mask, W, H, { classes: ink.classes });
  assert.equal(gs.filter((g) => g.fused).length, 9, 'by colour, every word is its own');
  // Six letters in a row, each red on its left and blue on its right: letters on a line, so
  // colour is not used, and no letter is cut in two.
  const letters = [];
  for (let i = 0; i < 6; i++) letters.push(/** @type {[(x: number, y: number) => boolean, number[]]} */ ([box(20 + i * 50, 20, 40 + i * 50, 80), RED]), /** @type {[(x: number, y: number) => boolean, number[]]} */ ([box(40 + i * 50, 20, 60 + i * 50, 80), BLUE]));
  const two = paint(330, 100, letters);
  const ink2 = panelInk(two, { x0: 0, y0: 0, x1: 330, y1: 100 }, [255, 255, 255]);
  assert.equal(glyphsOf(ink2.mask, 330, 100, { classes: ink2.classes }).length, 6);
});

test('a letter hatched with diagonal strands is one glyph, not a lettering composition (review of PR 324)', () => {
  // Eight straight diagonal strands, 3 px thick and 8 px apart, filling a square: rows and columns
  // do not join them (hatchedTogether), the lines do, and they do not interlock.
  const strands = [];
  for (let k = -4; k < 4; k++) strands.push((/** @type {number} */ x, /** @type {number} */ y) => x >= 40 && x < 160 && y >= 40 && y < 160 && Math.abs((x - 100) - (y - 100) - k * 11 * Math.SQRT2) < 1.5 * Math.SQRT2);
  const mask = maskOf(200, 200, strands);
  const r = readPanelGlyphs(mask, 200, 200);
  assert.equal(r.lettering, false);
  assert.equal(r.glyphs.filter((g) => !g.rule).length, 1);
});

test('in a lettering composition, a shape is measured on its own ink: not a touching word in another colour (review of PR 324)', () => {
  const { glyphs, labels } = readPanelGlyphs(LETTERING.ink.mask, LETTERING.W, LETTERING.H, { classes: LETTERING.ink.classes });
  // The red words that run on into a blue one: their own strokes are 6 px; the blue word's
  // 10 px ink inside the box is not theirs.
  const colourOf = (/** @type {any} */ g) => { const q = g.parts[0]; for (let y = q.box.y0; y < q.box.y1; y++) for (let x = q.box.x0; x < q.box.x1; x++) if (labels[y * LETTERING.W + x] === q.label) { const i = (y * LETTERING.W + x) * 4; return LETTERING.img.rgba[i] > 128 ? 'red' : 'blue'; } return null; };
  const red = glyphs.filter((g) => g.fused && colourOf(g) === 'red');
  assert.equal(red.length, 5);
  for (const g of red) {
    const m = measureGlyph(LETTERING.ink.mask, LETTERING.W, g, { labels });
    assert.ok(m.stroke.thick <= 8, `${g.id}: ${m.stroke.thick}`);
  }
});

test("a coloured word's pale rim stays with it, and one hue across a bin edge stays one class (review of PR 324)", async () => {
  const { panelInk } = await import('../src/reference/specimen.js');
  // A red word with hues both sides of 0° (350° and 8°), a navy word, each with a 1 px pale rim.
  const W = 200, H = 80;
  const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
  const put = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number[]} */ c) => rgba.set([...c, 255], (y * W + x) * 4);
  for (let y = 10; y < 70; y++) for (let x = 10; x < 190; x++) {
    const inA = x < 95, x0 = inA ? 10 : 105, x1 = inA ? 95 : 190;
    if (!inA && x < 105) continue;
    const rim = x === x0 || x === x1 - 1 || y === 10 || y === 69;
    if (rim) put(x, y, inA ? [150, 120, 125] : [90, 95, 110]);
    else if (inA) put(x, y, y % 2 ? [220, 30, 60] : [220, 60, 30]);
    else put(x, y, [20, 30, 110]);
  }
  const ink = panelInk({ width: W, height: H, rgba }, { x0: 0, y0: 0, x1: W, y1: H }, [255, 255, 255]);
  assert.ok(ink.classes);
  const cls = (/** @type {number} */ x0, /** @type {number} */ x1) => { const s = new Set(); for (let y = 10; y < 70; y++) for (let x = x0; x < x1; x++) if (ink.mask[y * W + x]) s.add(ink.classes?.[y * W + x]); return s; };
  assert.equal(cls(10, 95).size, 1, 'the red word, rim and both hues, is one class');
  assert.equal(cls(105, 190).size, 1, 'the navy word and its rim are one class');
  assert.notDeepEqual([...cls(10, 95)], [...cls(105, 190)]);
});

test('a lettering composition finds a line of small captions beside a tall shape (review of PR 324)', async () => {
  const { panelKind } = await import('../src/reference/kinds.js');
  const { mask, W, H } = bands(3, 6, 14);
  // Four small marks in a row beside the shapes, at the height of the middle ones: a caption line.
  const cap = maskOf(W + 80, H, [(x, y) => x < W && mask[Math.floor(y) * W + Math.floor(x)] === 1, ...[0, 1, 2, 3].map((i) => box(W + 10 + i * 15, 190, W + 20 + i * 15, 205))]);
  const r = readPanelGlyphs(cap, W + 80, H);
  assert.ok(r.lettering);
  const k = panelKind({ width: W + 80, height: H, glyphs: r.glyphs, measures: r.glyphs.map((g) => measureGlyph(cap, W + 80, g)), mask: cap, lettering: r.lettering });
  assert.equal(k.captions.length, 4);
  assert.equal(k.specimen.length, 7);
});

test('a letter hatched with diagonal strands beside interlocking lettering stays one glyph, not a fused glyph per strand (second review of PR 324)', () => {
  const { mask: words, W, H } = bands(3, 6, 14);
  // The seven interlocking words, and to their right a square hatched with eight diagonal strands.
  const strand = (/** @type {number} */ k) => (/** @type {number} */ x, /** @type {number} */ y) => x >= 430 && x < 550 && y >= 140 && y < 260 && Math.abs((x - 490) - (y - 200) - k * 11 * Math.SQRT2) < 1.5 * Math.SQRT2;
  const mask = maskOf(W + 180, H, [(x, y) => x < W && words[Math.floor(y) * W + Math.floor(x)] === 1, ...[-4, -3, -2, -1, 0, 1, 2, 3].map(strand)]);
  const r = readPanelGlyphs(mask, W + 180, H);
  assert.ok(r.lettering);
  const gs = r.glyphs.filter((g) => !g.rule);
  assert.equal(gs.filter((g) => g.fused).length, 7, 'the seven words, not the strands');
  const hatch = gs.filter((g) => g.box.x0 >= 420);
  assert.equal(hatch.length, 1, 'the hatched letter is one glyph');
  assert.ok(!hatch[0].fused && hatch[0].parts.length >= 8);
});
