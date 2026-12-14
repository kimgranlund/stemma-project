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

/** A quantile by linear interpolation between ranks, so the quartiles of a small set are symmetric. */
function quartile(/** @type {number[]} */ sorted, /** @type {number} */ q) {
  const at = q * (sorted.length - 1), lo = Math.floor(at), hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/**
 * A measured grade from the spread of values that should agree: a robust coefficient of
 * variation (the interquartile range over 1.349 for the standard deviation, the median for the
 * mean), 0.05 or less is 4, up to 0.10 is 3, up to 0.20 is 2, up to 0.35 is 1, above that 0.
 * Robust so the bulk of the set decides the band; but a value more than three robust deviations
 * out (or 15% out of a set that otherwise agrees) is a lapse the grade must show, so it caps the
 * grade at 2 and is named. Fewer than 5 values get no grade.
 * @param {number[]} values
 * @returns {{ grade: number | null, cv: number | null, n: number, outliers: number[] }} outliers: indexes into values
 */
export function gradeOf(values) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 5) return { grade: null, cv: null, n: v.length, outliers: [] };
  const sorted = [...v].sort((a, b) => a - b);
  const mid = quartile(sorted, 0.5);
  if (!mid) return { grade: null, cv: null, n: v.length, outliers: [] };
  const sd = (quartile(sorted, 0.75) - quartile(sorted, 0.25)) / 1.349;
  const cv = Math.round((sd / Math.abs(mid)) * 1000) / 1000;
  const reach = Math.max(3 * sd, 0.15 * Math.abs(mid));
  const outliers = values.map((x, i) => (Number.isFinite(x) && Math.abs(x - mid) > reach ? i : -1)).filter((i) => i >= 0);
  const band = cv <= 0.05 ? 4 : cv <= 0.1 ? 3 : cv <= 0.2 ? 2 : cv <= 0.35 ? 1 : 0;
  return { grade: outliers.length ? Math.min(band, 2) : band, cv, n: v.length, outliers };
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
  const r = Math.round(ratio * 100) / 100;
  const bands = /** @type {const} */ ([[0.8, 2, 'None'], [0.65, 3, 'Very Low'], [0.48, 4, 'Low'], [0.3, 5, 'Medium Low'], [0.2, 6, 'Medium'], [0.15, 7, 'Medium High'], [0.08, 8, 'High']]);
  for (const [lo, digit, label] of bands) if (r > lo) return { digit, label };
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
 *   evidence: string[], note?: string, judged?: string[] }} Score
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
  // A glyph drawn mostly in hairlines (a 7, a slash) shows no stem, so position and grade read the
  // glyphs whose thick stroke is 0.6 of the set's or more. The ones left out are named, and when
  // they are more than a third of the set the grade is capped at 2: so many stemless glyphs may
  // be stems drawn too thin.
  const stemOf = median(fm.map((x) => x.stroke.thick)) ?? 0;
  const stems = fm.filter((x) => x.stroke.thick >= 0.6 * stemOf);
  const w = median(stems.map((x) => x.height / x.stroke.thick));
  const left = fm.filter((x) => !stems.includes(x));
  const wg0 = graded(stems.map((x) => x.stroke.thick / x.height), stems);
  const wg = { ...wg0, grade: wg0.grade != null && left.length > fm.length / 3 ? Math.min(wg0.grade, 2) : wg0.grade };
  out.push({ category: 'design-quality:weight', set, position: w == null ? null : { value: round(w), ...withLabel(weightBand(w)), scale: 'PANOSE Weight (2.3, 4.3): height over stem' }, ...wg, basis: 'measured', evidence: ids, note: `${sub}; over the ${stems.length} of ${fm.length} glyphs with a stem${left.length ? ` (no stem: ${left.map((x) => x.id).join(', ')})` : ''}${wg.note ? `; ${wg.note}` : ''}` });

  // Contrast reads the glyphs that have a thin stroke at all: a 1 or a 7 may have none, which is
  // the design, not a lapse. The grade is how alike their hairlines are.
  const { glyphs: cs, thin, floor } = hairlinesOf(fm);
  const ratios = cs.map((x) => x.stroke.thin / x.stroke.thick);
  const c = median(ratios);
  const cg = graded(ratios, cs);
  out.push({ category: 'design-quality:contrast', set, position: c == null ? null : { value: round(c), ...withLabel(contrastBand(c)), scale: 'PANOSE Contrast (2.5, 4.5): thinnest over thickest stroke' },
    ...(floor ? { grade: null, cv: cg.cv, confidence: round(Math.min(1, thin / 6) * (cg.confidence ?? 0)) } : cg),
    basis: 'measured', evidence: cs.map((x) => x.id),
    note: `thin over thick over the ${cs.length} glyphs with a thin stroke, not on O alone; hairlines about ${round(thin, 10)} px${floor ? ', at the resolution floor, so no grade and low confidence; a larger image would decide it' : ''}; Horizontal and Broken are judged${cg.note ? `; ${cg.note}` : ''}` });

  const pr = median(fm.map((x) => x.proportion));
  // Alignment reads the lines that are mostly at the main height (a line of figures or capitals),
  // not a line of symbols, whose brackets and dashes differ in height by design. On those lines it
  // grades every glyph within 30% of the main height, not only the 12% band the other measures
  // use, so a figure drawn a little short or tall shows in the grade and is named.
  const lines = new Map();
  const mainH = median(glyphs.filter(isFull).map((g) => g.box.y1 - g.box.y0)) ?? 0;
  for (const g of glyphs) lines.set(g.line, [...(lines.get(g.line) ?? []), g]);
  const aligned = [...lines.values()].filter((gs) => gs.filter(isFull).length > gs.length / 2)
    .map((gs) => gs.filter((/** @type {SpecimenGlyph} */ g) => Math.abs(g.box.y1 - g.box.y0 - mainH) <= 0.3 * mainH));
  const heights = aligned.map((gs) => ({ gs, g: gradeOf(gs.map((/** @type {SpecimenGlyph} */ x) => x.box.y1 - x.box.y0)) })).filter((l) => l.g.grade != null);
  const worst = heights.sort((a, b) => /** @type {number} */ (a.g.grade) - /** @type {number} */ (b.g.grade))[0];
  const off = worst ? worst.g.outliers.map((i) => worst.gs[i].id) : [];
  out.push({ category: 'design-quality:proportion', set, position: pr == null ? null : { value: round(pr), label: proportionBand(pr), scale: "width over height (Stemma's bands)" }, grade: worst?.g.grade ?? null, cv: worst?.g.cv ?? null, confidence: confidenceOf(fm.length), basis: 'measured', evidence: [...new Set([...ids, ...aligned.flat().map((/** @type {SpecimenGlyph} */ g) => g.id)])], note: `grade: height alignment along the lines of main-height glyphs, the worst line${off.length ? `; off the line's height: ${off.join(', ')}` : ''}` });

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
    position: !measures.length ? null : { value: patterned ? 4 : 2, label: patterned ? 'Patterned Fill (line-fill)' : 'None (solid fill)', scale: 'PANOSE Decorative Treatment (4.7)' },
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
 * The glyphs contrast is read from: those with a hairline (thin at most 0.6 of thick), or every
 * glyph with a stroke when fewer than two have one; with their median hairline and whether it is
 * at the resolution floor. A hairline one to three pixels wide is mostly rounding: one pixel
 * either way moves the ratio by a band or more, so at the floor the contrast grade and the
 * contrast outliers are withheld rather than read from pixel steps.
 * @param {GlyphMeasures[]} ms glyphs at the set's main height
 * @returns {{ glyphs: GlyphMeasures[], thin: number, floor: boolean, lined: boolean }}
 */
export function hairlinesOf(ms) {
  const thick = ms.filter((x) => x.stroke.thick > 0 && x.stroke.median > 0);
  const lined = thick.filter((x) => x.stroke.thin <= 0.6 * x.stroke.thick);
  const glyphs = lined.length >= 2 ? lined : thick;
  const thin = median(glyphs.map((x) => x.stroke.thin)) ?? 0;
  return { glyphs, thin, floor: glyphs.length > 0 && thin <= 3, lined: lined.length >= 2 };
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
/** A measured grade with its confidence, naming the glyphs outside the bulk when ms are given. */
function graded(/** @type {number[]} */ v, /** @type {GlyphMeasures[] | null} */ ms = null) {
  const g = gradeOf(v);
  const note = ms && g.outliers.length ? `outside the set: ${g.outliers.map((i) => ms[i].id).join(', ')}` : undefined;
  return { grade: g.grade, cv: g.cv, confidence: confidenceOf(g.n), ...(note ? { note } : {}) };
}
/** @returns {Score} */
function open(/** @type {RubricCategory} */ category, /** @type {string} */ set, /** @type {string} */ note) {
  return { category, set, position: null, grade: null, confidence: null, basis: 'judged', evidence: [], note };
}
