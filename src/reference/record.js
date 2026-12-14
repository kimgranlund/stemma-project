// The reference record, specimen-record/1 (docs/design/specimen-ingestion.md): what a specimen
// page shows, as data with its provenance. Every value carries its basis: measured (code, from
// pixels), judged (the model, from a crop) or stated (the source says so). The record holds no
// pixels, so a record of a page that cannot be shared publicly still can be.

import { RUBRIC } from './rubric.js';
import { quantile } from './brief.js';
import { PANEL_KINDS } from './kinds.js';
/** @import { GlyphMeasures } from './traits.js' */

export const RECORD_SCHEMA = 'specimen-record/1';
const BASES = ['measured', 'judged', 'stated'];

/**
 * @typedef {{ url: string | null, title: string, designer?: string | null, foundry?: string | null, publisher?: string | null,
 *   captured: string, how: string, licence: string, note?: string }} RecordSource
 * @typedef {{ concept: string, statement: string, value?: number | string | null, unit?: string | null, basis: 'measured' | 'judged' | 'stated', evidence: string[] }} Trait
 * @typedef {{ id: string, image: number, box: number[], background: number[], kind: string, rule: string, tags: string[],
 *   glyphs: string[], captions?: string[], rules?: string[], basis: 'measured' | 'judged', measuredKind?: string }} RecordPanel
 * @typedef {{ id: string, panel: string, line: number, box: number[], parts?: { box: number[], pixels: number, role: 'main' | 'detached' }[],
 *   character?: string | null, style?: string | null, judged?: string[], measures?: Omit<GlyphMeasures, 'id'>, basis?: 'measured' | 'judged',
 *   fused?: boolean }} RecordGlyph
 * @typedef {{ schema: string, id: string, source: RecordSource, images: { hash: string | null, width: number, height: number, background: number[], basis: 'measured' }[],
 *   family: object | null, panels: RecordPanel[], glyphs: RecordGlyph[], traits: Trait[], scores: import('./rubric.js').Score[] }} SpecimenRecord
 */

/**
 * The traits code can measure across a set of glyph measures: the shape of detached parts, ball
 * terminals, line-fill and its pitch, and glyphs that stand out from the rest.
 * @param {GlyphMeasures[]} ms every measured glyph
 * @param {{ outliers?: { id: string, measure: string, value: number, median: number }[], sets?: GlyphMeasures[] | null }} [o]
 *   sets: the glyphs that detached parts and balls are read from (the character sets), when there are any
 * @returns {Trait[]}
 */
export function traitsOf(ms, { outliers = [], sets = null } = {}) {
  const shown = sets?.length ? sets : ms;
  /** @type {Trait[]} */
  const out = [];
  /** @type {Map<string, Map<string, string[]>>} */
  const parts = new Map();
  for (const m of shown) for (const d of m.detached) {
    if (!d.shape) continue;
    const byShape = parts.get(d.place) ?? new Map();
    byShape.set(d.shape, [...(byShape.get(d.shape) ?? []), m.id]);
    parts.set(d.place, byShape);
  }
  for (const [place, byShape] of parts) for (const [shape, ids] of byShape) {
    out.push({ concept: `specimen:${shape}-part`, statement: `${ids.length} detached part${ids.length > 1 ? 's' : ''} ${place} the main shape ${ids.length > 1 ? 'are' : 'is'} ${shape}`, value: ids.length, unit: 'parts', basis: 'measured', evidence: ids });
  }
  const balled = shown.filter((m) => m.balls.length);
  if (balled.length) {
    const sizes = balled.flatMap((m) => m.balls.map((b) => b.toStroke ?? 0)).filter((v) => v > 0);
    const ratio = sizes.length ? quantile(sizes, 0.5) : null;
    out.push({ concept: 'specimen:ball-terminal', statement: `ball terminals on ${balled.length} glyphs${ratio == null ? '' : `, about ${Math.round(ratio * 10) / 10} times the stem across`}`, value: ratio == null ? null : Math.round(ratio * 100) / 100, unit: 'ball over stem', basis: 'measured', evidence: balled.map((m) => m.id) });
  }
  const lf = ms.filter((m) => m.lineFill);
  if (lf.length) {
    const fills = lf.map((m) => /** @type {NonNullable<GlyphMeasures['lineFill']>} */ (m.lineFill));
    const pitch = quantile(fills.map((f) => f.pitch ?? 0), 0.5);
    const modes = new Map();
    for (const f of fills) if (f.direction) modes.set(f.direction.mode, (modes.get(f.direction.mode) ?? 0) + 1);
    const mode = [...modes].sort((a, b) => b[1] - a[1])[0]?.[0];
    out.push({ concept: 'specimen:line-fill', statement: `${lf.length} glyphs drawn as lines filling an envelope, pitch ${Math.round(pitch * 10) / 10} px${mode ? `, ${mode === 'parallel' ? 'the lines parallel' : 'the lines following the form'}` : ''}`, value: Math.round(pitch * 100) / 100, unit: 'line pitch, pixels', basis: 'measured', evidence: lf.map((m) => m.id) });
  }
  for (const o of outliers) out.push({ concept: o.measure === 'contrast' ? 'design-quality:contrast' : 'design-quality:proportion', statement: `${o.id} stands out: ${o.measure === 'contrast' ? 'thin over thick' : 'width over height'} ${o.value} against ${Math.round(o.median * 100) / 100} for the set`, value: o.value, unit: o.measure, basis: 'measured', evidence: [o.id] });
  return out;
}

/**
 * Problems with a record: each says what is wrong and where. An empty list means it is sound.
 * @param {any} rec
 * @returns {string[]}
 */
export function checkRecord(rec) {
  /** @type {string[]} */
  const bad = [];
  if (!rec || typeof rec !== 'object') return ['a record is an object; build one with ingestSpecimen'];
  if (rec.schema !== RECORD_SCHEMA) bad.push(`schema is ${JSON.stringify(rec.schema)}; expected "${RECORD_SCHEMA}"`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(rec.id ?? '')) bad.push(`id ${JSON.stringify(rec.id)} is not kebab-case, as in "fab-figures"`);
  const s = rec.source ?? {};
  for (const k of ['title', 'captured', 'how', 'licence']) if (!s[k]) bad.push(`source.${k} is missing`);
  if (!s.url && !s.note) bad.push('source.url is missing; give it, or say in source.note why it is not known');
  if (s.captured && !/^\d{4}-\d{2}-\d{2}$/.test(s.captured)) bad.push(`source.captured ${JSON.stringify(s.captured)} is not a date like 2026-12-14`);
  // The shape first: a record read from a file may be anything, and the checks below iterate it.
  const before = bad.length;
  const objects = (/** @type {any} */ xs) => Array.isArray(xs) && xs.every((x) => x && typeof x === 'object' && !Array.isArray(x));
  for (const k of ['images', 'panels', 'glyphs', 'traits', 'scores']) if (!objects(rec[k])) bad.push(`${k} is not a list of objects`);
  const strings = (/** @type {any} */ xs) => xs === undefined || (Array.isArray(xs) && xs.every((x) => typeof x === 'string'));
  for (const k of ['traits', 'scores']) if (objects(rec[k])) rec[k].forEach((/** @type {any} */ x, /** @type {number} */ i) => {
    if (!Array.isArray(x.evidence) || !strings(x.evidence)) bad.push(`${k}[${i}].evidence is not a list of glyph ids`);
    if (!strings(x.judged)) bad.push(`${k}[${i}].judged is not a list of field names`);
  });
  for (const k of ['panels', 'glyphs']) if (objects(rec[k])) rec[k].forEach((/** @type {any} */ x, /** @type {number} */ i) => { if (typeof x.id !== 'string') bad.push(`${k}[${i}].id is not text`); });
  if (bad.length > before) return bad;
  const glyphs = new Set((rec.glyphs ?? []).map((/** @type {any} */ g) => g.id));
  const panels = new Set((rec.panels ?? []).map((/** @type {any} */ p) => p.id));
  for (const g of rec.glyphs ?? []) {
    if (!panels.has(g.panel)) bad.push(`glyph ${g.id} names panel ${g.panel}, which the record does not have`);
    if (g.basis !== undefined && !BASES.includes(g.basis)) bad.push(`glyph ${g.id} basis is ${JSON.stringify(g.basis)}; one of ${BASES.join(', ')}`);
  }
  (rec.images ?? []).forEach((/** @type {any} */ im, /** @type {number} */ i) => { if (im.basis !== undefined && !BASES.includes(im.basis)) bad.push(`images[${i}].basis is ${JSON.stringify(im.basis)}; one of ${BASES.join(', ')}`); });
  for (const p of rec.panels ?? []) if (p.basis !== undefined && !BASES.includes(p.basis)) bad.push(`panel ${p.id} basis is ${JSON.stringify(p.basis)}; one of ${BASES.join(', ')}`);
  for (const p of rec.panels ?? []) for (const k of ['kind', 'measuredKind']) if (p[k] !== undefined && !PANEL_KINDS.includes(p[k])) bad.push(`panel ${p.id} ${k} is ${JSON.stringify(p[k])}; one of ${PANEL_KINDS.join(', ')}`);
  const evidence = (/** @type {string} */ where, /** @type {string[]} */ ids) => { for (const id of ids ?? []) if (!glyphs.has(id)) bad.push(`${where} cites glyph ${id}, which the record does not have`); };
  (rec.traits ?? []).forEach((/** @type {any} */ t, /** @type {number} */ i) => {
    if (!BASES.includes(t.basis)) bad.push(`traits[${i}].basis is ${JSON.stringify(t.basis)}; one of ${BASES.join(', ')}`);
    evidence(`traits[${i}]`, t.evidence);
  });
  (rec.scores ?? []).forEach((/** @type {any} */ c, /** @type {number} */ i) => {
    if (!RUBRIC.includes(c.category)) bad.push(`scores[${i}].category ${JSON.stringify(c.category)} is not a rubric category; one of ${RUBRIC.join(', ')}`);
    if (!BASES.includes(c.basis)) bad.push(`scores[${i}].basis is ${JSON.stringify(c.basis)}; one of ${BASES.join(', ')}`);
    if (c.grade != null && !(Number.isInteger(c.grade) && c.grade >= 0 && c.grade <= 4)) bad.push(`scores[${i}].grade is ${c.grade}; a whole number from 0 to 4, or null when not yet judged`);
    if (c.confidence != null && !(c.confidence >= 0 && c.confidence <= 1)) bad.push(`scores[${i}].confidence is ${c.confidence}; from 0 to 1`);
    if (c.set !== 'all' && !panels.has(c.set)) bad.push(`scores[${i}].set ${JSON.stringify(c.set)} is not a panel of the record, nor "all"`);
    evidence(`scores[${i}]`, c.evidence);
  });
  return bad;
}
