// Rubric scoring for a specimen (docs/design/specimen-ingestion.md): each category gives a
// position on its scale (what the design is) and a quality grade from 0 to 4 (how well it is
// done). Positions use PANOSE's bands where PANOSE has one (Monotype's PANOSE metrics guide,
// sections 2.3, 2.5, 4.7 and 4.8, https://monotype.github.io/panose/pan2.htm and pan4.htm, as
// recorded in the prototype's ontology, retrieved 2026-12-10); elsewhere the scale is Stemma's
// and says so. A measured grade is consistency across the set; the categories code cannot
// measure come back with basis 'judged' and no value, for the model to fill from the crops.

import { quantile } from './brief.js';
/** @import { GlyphMeasures } from './traits.js' */
/** @import { SpecimenGlyph } from './specimen.js' */

/**
 * The rubric's categories, as concept ids in the vocabulary: each is related to
 * specimen:rubric-category there (test/specimen.test.js checks the two agree).
 */
export const RUBRIC = /** @type {const} */ ([
  'design-quality:weight', 'design-quality:contrast', 'design-quality:proportion', 'design-quality:slant',
  'specimen:terminal-shape', 'specimen:detached-part', 'specimen:fill-and-lining', 'specimen:spacing-rhythm',
  'classification:genre', 'specimen:character-set-coverage', 'specimen:family-structure',
]);
/** @typedef {typeof RUBRIC[number]} RubricCategory */

/** Grade anchors, 0 to 4. */
export const GRADE_ANCHORS = ['absent or broken', 'inconsistent', 'serviceable', 'consistent', 'exemplary'];

/**
 * A measured grade from the spread of values that should agree: a robust coefficient of
 * variation, 0.05 or less is 4, up to 0.10 is 3, up to 0.20 is 2, up to 0.35 is 1, above that 0.
 * @param {number[]} values
 * @returns {{ grade: number | null, cv: number | null, n: number }}
 */
export function gradeOf(values) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) return { grade: null, cv: null, n: v.length };
  // Robust: the interquartile range over 1.349 stands for the standard deviation and the median
  // for the mean, so one glyph that is meant to differ (a 1 among figures) does not sink the set.
  const mid = quantile(v, 0.5);
  if (!mid) return { grade: null, cv: null, n: v.length };
  const sd = (quantile(v, 0.75) - quantile(v, 0.25)) / 1.349;
  const cv = Math.round((sd / Math.abs(mid)) * 1000) / 1000;
  const grade = cv <= 0.05 ? 4 : cv <= 0.1 ? 3 : cv <= 0.2 ? 2 : cv <= 0.35 ? 1 : 0;
  return { grade, cv, n: v.length };
}

/** Confidence of a measured score: 1 on 5 or more glyphs, less with fewer. */
const confidenceOf = (/** @type {number} */ n) => Math.round(Math.min(1, n / 5) * 100) / 100;

/**
 * PANOSE Weight (Latin Text 2.3, used for Decorative 4.3): cap height over stem, rounded to two
 * decimals; each band includes its lower bound.
 * @param {number} ratio
 */
export function weightBand(ratio) {
  const r = Math.round(ratio * 100) / 100;
  const bands = /** @type {const} */ ([[35, 2, 'Very Light'], [18, 3, 'Light'], [10, 4, 'Thin'], [7.5, 5, 'Book'], [5.5, 6, 'Medium'], [4.5, 7, 'Demi'], [3.5, 8, 'Bold'], [2.5, 9, 'Heavy'], [2, 10, 'Black']]);
  for (const [lo, digit, label] of bands) if (r >= lo) return { digit, label };
  return { digit: 11, label: 'Extra Black' };
}

/**
 * PANOSE Contrast (Latin Text 2.5, used for Decorative 4.5): thinnest over thickest stroke;
 * each band includes its upper bound.
 * @param {number} ratio
 */
export function contrastBand(ratio) {
  const bands = /** @type {const} */ ([[0.8, 2, 'None'], [0.65, 3, 'Very Low'], [0.48, 4, 'Low'], [0.3, 5, 'Medium Low'], [0.2, 6, 'Medium'], [0.15, 7, 'Medium High'], [0.08, 8, 'High']]);
  for (const [lo, digit, label] of bands) if (ratio > lo) return { digit, label };
  return { digit: 9, label: 'Very High' };
}

/** Width over height, in Stemma's own bands (not PANOSE's, which measure particular letters). */
function proportionBand(/** @type {number} */ ratio) {
  return ratio < 0.5 ? 'condensed' : ratio <= 0.8 ? 'normal' : 'wide';
}

const median = (/** @type {number[]} */ v) => (v.length ? quantile(v, 0.5) : null);
const round = (/** @type {number | null} */ v, k = 100) => (v == null ? null : Math.round(v * k) / k);

/**
 * @typedef {{ category: RubricCategory, set: string, position: { value: number | string | null, label?: string, scale: string } | null,
 *   grade: number | null, cv?: number | null, confidence: number | null, basis: 'measured' | 'judged' | 'stated',
 *   evidence: string[], note?: string }} Score
 */

/**
 * Score one set of glyphs, usually one character-set panel (one style): the measured categories
 * with values, the judged ones open for the model.
 * @param {string} set the set's id (a panel id)
 * @param {SpecimenGlyph[]} glyphs the set's specimen glyphs (no rules or captions)
 * @param {GlyphMeasures[]} measures the same glyphs' measures
 * @returns {Score[]}
 */
export function scoreSet(set, glyphs, measures) {
  const m = new Map(measures.map((x) => [x.id, x]));
  // Weight, contrast and proportion read the full-height glyphs: figures here, capitals in a
  // text face. A figures-only set has no H, E or O, so the figure height stands for the cap height.
  const isFull = fullHeight(glyphs);
  const full = glyphs.filter(isFull).map((g) => m.get(g.id)).filter((x) => !!x && x.stroke.median > 0);
  const ids = full.map((x) => /** @type {GlyphMeasures} */ (x).id);
  const fm = /** @type {GlyphMeasures[]} */ (full);
  /** @type {Score[]} */
  const out = [];
  const sub = 'figure height stands for cap height (no H, E or O in a figures set)';

  // The stem is each glyph's thick stroke (its 90th percentile width), as PANOSE reads E's stem.
  // A glyph drawn mostly in hairlines (a 7, a slash) shows no stem, so glyphs whose thick stroke
  // is under 0.6 of the set's are left out of both the position and the grade.
  const stemOf = median(fm.map((x) => x.stroke.thick)) ?? 0;
  const stems = fm.filter((x) => x.stroke.thick >= 0.6 * stemOf);
  const w = median(stems.map((x) => x.height / x.stroke.thick));
  out.push({ category: 'design-quality:weight', set, position: w == null ? null : { value: round(w), ...withLabel(weightBand(w)), scale: 'PANOSE Weight (2.3, 4.3): height over stem' }, ...graded(stems.map((x) => x.stroke.thick / x.height)), basis: 'measured', evidence: stems.map((x) => x.id), note: `${sub}; over the ${stems.length} glyphs with a stem` });

  // Contrast reads the glyphs that have a thin stroke at all: a 1 or a 7 may have none, which is
  // the design, not a lapse. The grade is how alike their hairlines are.
  const thick = fm.filter((x) => x.stroke.thick > 0);
  const lined = thick.filter((x) => x.stroke.thin <= 0.6 * x.stroke.thick);
  const cs = lined.length >= 2 ? lined : thick;
  const c = median(cs.map((x) => x.stroke.thin / x.stroke.thick));
  // A hairline a pixel or two wide is mostly rounding, so contrast measured at that scale is less sure.
  const thin = median(cs.map((x) => x.stroke.thin)) ?? 0;
  const cg = graded(cs.map((x) => x.stroke.thin));
  out.push({ category: 'design-quality:contrast', set, position: c == null ? null : { value: round(c), ...withLabel(contrastBand(c)), scale: 'PANOSE Contrast (2.5, 4.5): thinnest over thickest stroke' }, ...cg, confidence: cg.confidence == null ? null : round(cg.confidence * Math.min(1, thin / 3)), basis: 'measured', evidence: cs.map((x) => x.id), note: `over the ${cs.length} glyphs with a thin stroke, not on O alone; hairlines about ${round(thin, 10)} px, and confidence falls below 3 px; Horizontal and Broken are judged` });

  const pr = median(fm.map((x) => x.proportion));
  const lines = new Map();
  for (const g of glyphs) if (isFull(g)) lines.set(g.line, [...(lines.get(g.line) ?? []), g.box.y1 - g.box.y0]);
  const heights = [...lines.values()].filter((h) => h.length >= 2).map((h) => gradeOf(h)).filter((g) => g.grade != null);
  const hg = heights.length ? Math.min(...heights.map((g) => /** @type {number} */ (g.grade))) : null;
  out.push({ category: 'design-quality:proportion', set, position: pr == null ? null : { value: round(pr), label: proportionBand(pr), scale: "width over height (Stemma's bands)" }, grade: hg, cv: heights.length ? Math.max(...heights.map((g) => /** @type {number} */ (g.cv))) : null, confidence: confidenceOf(fm.length), basis: 'measured', evidence: ids, note: 'grade: height alignment along each line, the worst line' });

  out.push(open('design-quality:slant', set, 'not measured from specimen crops yet'));

  const balled = measures.filter((x) => x.balls.length);
  out.push({ category: 'specimen:terminal-shape', set, position: balled.length ? { value: 'specimen:ball-terminal', label: `ball terminals on ${balled.length} of ${measures.length} glyphs`, scale: 'terminal shape' } : null, grade: null, confidence: null, basis: 'judged', evidence: balled.map((x) => x.id), note: 'balls are counted; the class and the finish are judged from the crops' });

  const parts = measures.flatMap((x) => x.detached.filter((d) => d.shape).map((d) => ({ id: x.id, shape: /** @type {string} */ (d.shape) })));
  const counts = new Map();
  for (const p of parts) counts.set(p.shape, (counts.get(p.shape) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1])[0];
  out.push({ category: 'specimen:detached-part', set, position: top ? { value: `specimen:${top[0]}-part`, label: `${top[0]}: ${top[1]} of ${parts.length} detached parts`, scale: 'part shape' } : null, grade: null, confidence: parts.length ? confidenceOf(parts.length) : null, basis: top ? 'measured' : 'judged', evidence: [...new Set(parts.map((p) => p.id))], note: 'the shape is measured; the grade is judged' });

  const lf = measures.filter((x) => x.lineFill);
  const lfShare = measures.length ? lf.length / measures.length : 0;
  const patterned = lfShare >= 0.5;
  out.push({ category: 'specimen:fill-and-lining', set,
    position: { value: patterned ? 4 : 2, label: patterned ? 'Patterned Fill (line-fill)' : 'None (solid fill)', scale: 'PANOSE Decorative Treatment (4.7)' },
    ...(patterned ? graded(lf.map((x) => /** @type {NonNullable<GlyphMeasures['lineFill']>} */ (x.lineFill).pitch ?? 0)) : { grade: null, cv: null, confidence: confidenceOf(measures.length) }),
    basis: 'measured', evidence: lf.map((x) => x.id), note: patterned ? 'grade: spread of the line pitch across glyphs; Lining (4.8) is judged' : 'solid; Lining (4.8) is judged' });

  // Rhythm: the gaps between neighbours on a line, over the stem.
  const stem = median(fm.map((x) => x.stroke.median));
  /** @type {number[]} */
  const gaps = [];
  const byLine = new Map();
  for (const g of glyphs) byLine.set(g.line, [...(byLine.get(g.line) ?? []), g]);
  for (const gs of byLine.values()) {
    gs.sort((/** @type {SpecimenGlyph} */ a, /** @type {SpecimenGlyph} */ b) => a.box.x0 - b.box.x0);
    for (let i = 1; i < gs.length; i++) { const d = gs[i].box.x0 - gs[i - 1].box.x1; if (d > 0) gaps.push(d); }
  }
  const gm = median(gaps);
  // A character set is laid out on a grid, not spaced as text, so its gaps follow the glyphs'
  // widths: the position is reported, and the grade waits for a set line (a setting panel).
  out.push({ category: 'specimen:spacing-rhythm', set, position: gm == null || !stem ? null : { value: round(gm / stem), scale: "gap over stem (Stemma's scale)" }, grade: null, cv: gradeOf(gaps).cv, confidence: round(0.5 * confidenceOf(gaps.length)), basis: 'measured', evidence: glyphs.map((g) => g.id), note: 'read from a character-set grid, which is not set as text; the grade needs a set line' });

  out.push(open('classification:genre', set, 'judged from the crops'));
  out.push({ category: 'specimen:character-set-coverage', set, position: { value: glyphs.length, label: `${glyphs.length} glyphs`, scale: 'count; categories need the judged labels' }, grade: null, confidence: null, basis: 'judged', evidence: glyphs.map((g) => g.id) });
  out.push(open('specimen:family-structure', set, 'stated by the source and judged across panels'));
  return out;
}

/**
 * Which glyphs stand at the set's main height: within 12% of the median height of the glyphs at
 * half the tallest or more, so brackets and slashes, which rise above figures and capitals, and
 * punctuation, which sits below them, are left out.
 * @param {SpecimenGlyph[]} glyphs
 * @returns {(g: SpecimenGlyph) => boolean}
 */
export function fullHeight(glyphs) {
  const h = (/** @type {SpecimenGlyph} */ g) => g.box.y1 - g.box.y0;
  const tall = Math.max(0, ...glyphs.map(h));
  const main = median(glyphs.map(h).filter((v) => v >= 0.5 * tall)) ?? 0;
  return (g) => Math.abs(h(g) - main) <= 0.12 * main;
}

function withLabel(/** @type {{ digit: number, label: string }} */ b) { return { label: `${b.digit} ${b.label}` }; }
function graded(/** @type {number[]} */ v) { const g = gradeOf(v); return { grade: g.grade, cv: g.cv, confidence: confidenceOf(g.n) }; }
/** @returns {Score} */
function open(/** @type {RubricCategory} */ category, /** @type {string} */ set, /** @type {string} */ note) {
  return { category, set, position: null, grade: null, confidence: null, basis: 'judged', evidence: [], note };
}
