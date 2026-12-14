// Specimen ingestion (src/reference/specimen.js, linefill.js, traits.js, kinds.js, rubric.js,
// record.js; docs/design/specimen-ingestion.md): a synthetic specimen page split into panels,
// each glyph isolated and measured, panels sorted by kind, character sets scored on the rubric,
// and the record checked. The real page (Fab Figures, issue #299) is checked too where a copy is
// kept locally: Kim's decision keeps it out of the repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { ingestSpecimen, decodeImage, checkRecord, RUBRIC, RECORD_SCHEMA } from '../src/reference/index.js';
import { glyphsOf } from '../src/reference/specimen.js';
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
