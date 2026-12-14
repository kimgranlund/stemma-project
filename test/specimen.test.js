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
import { gradeOf, weightBand, contrastBand } from '../src/reference/rubric.js';
import { specimenPage } from './fixtures/specimenPage.js';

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
  for (const c of ['design-quality:weight', 'design-quality:contrast', 'design-quality:proportion']) assert.equal(by[c].grade, 4, `${c}: drawn alike, so graded exemplary`);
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
  const bad = checkRecord(broken);
  assert.equal(bad.length, 5, bad.join('\n'));
  assert.match(bad.join('\n'), /kebab-case[\s\S]*source\.url[\s\S]*cites glyph panel-9\/g1[\s\S]*whole number from 0 to 4[\s\S]*not a rubric category/);
});

test('grades and PANOSE bands follow their tables', () => {
  assert.equal(gradeOf([10, 10, 10, 10]).grade, 4);
  assert.equal(gradeOf([10]).grade, null, 'one value is no spread');
  assert.equal(gradeOf([8, 9, 10, 11, 12]).grade, 2);
  assert.equal(gradeOf([2, 6, 10, 14, 30]).grade, 0);
  // PANOSE Weight 2.3: bands include their lower bound.
  assert.deepEqual([35, 34.99, 7.5, 2, 1.99].map((r) => weightBand(r).digit), [2, 3, 5, 10, 11]);
  // PANOSE Contrast 2.5: bands include their upper bound.
  assert.deepEqual([0.81, 0.8, 0.3, 0.08, 0.05].map((r) => contrastBand(r).digit), [2, 3, 6, 9, 9]);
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
});

test('the kept Fab Figures record is sound and shows what the page shows', () => {
  const kept = JSON.parse(readFileSync(new URL('../evals/references/fab-figures.json', import.meta.url), 'utf8'));
  assert.deepEqual(checkRecord(kept), []);
  const kinds = kept.panels.map((p) => p.kind);
  assert.equal(kinds.filter((k) => k === 'characterSetPanel').length, 4, 'one per style shown');
  assert.deepEqual(kinds.slice(1, 12), ['detailPanel', 'styleComparisonPanel', 'characterSetPanel', 'characterSetPanel', 'characterSetPanel', 'characterSetPanel', 'settingPanel', 'settingPanel', 'detailPanel', 'detailPanel', 'detailPanel']);
  assert.ok(kept.traits.some((t) => t.concept === 'specimen:line-fill'));
  assert.equal(kept.source.url, null);
  assert.ok(!JSON.stringify(kept).includes('rgba'), 'no pixels');
});
