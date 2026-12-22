// Project a labelled specimen-record/1 into numeral observations (#791). Reviews
// and measurements belong to this capture only. Never change the saved page.
import { digestOf } from '../core/digest.js';
import { panelInk } from './specimen.js';
import { cropMask } from './traits.js';
import { ballSampler } from './ballSamples.js';
import { OBSERVATION_SCHEMA, checkObservations, specimenLocators } from './observation.js';
/** @import { RecordGlyph, RecordPanel, SpecimenRecord } from './record.js' */
/** @import { RGBAImage } from './png.js' */
/** @import { Vocabulary, OccurrencePin } from './observation.js' */

/**
 * @typedef {{ glyphId: string, recordDigest: string, character: string, role: 'digit' | 'caption' | 'price' | 'page-number' | 'fragment' | 'fused' | 'clipped' | 'degraded',
 *   status: 'pending' | 'rejected' | 'accepted', disputed: boolean, by: string, at: string, reason: string, styleId?: string, familyId?: string, form?: 'lining' | 'oldstyle',
 *   spacing?: 'tabular' | 'proportional', alternate?: string, axes?: Record<string, number>, features?: Record<string, number> }} LabelReview
 * @typedef {{sourceId: string, release: string | null, at: string, vocab: Vocabulary, images: Uint8Array[],
 *   decode: (bytes: Uint8Array) => Promise<RGBAImage>, reviews?: ReadonlyMap<string, LabelReview>}} NumeralOptions
 * @typedef {{glyphId: string, reason: string}} Flag
 */

/** @param {RecordGlyph} glyph @param {RecordPanel} panel @param {LabelReview | undefined} decision @param {boolean} price */
function exclusions(glyph, panel, decision, price) {
  /** @type {Set<string>} */
  const reasons = new Set();
  const label = glyph.character ?? '';
  if (decision && decision.role !== 'digit') reasons.add(decision.role);
  if (panel.captions?.includes(glyph.id) || panel.kind === 'textPanel') reasons.add('caption');
  if (price) reasons.add('price');
  if (glyph.fused || (/[0-9]/.test(label) && label.length > 1 && !price)) reasons.add('fused');
  if (glyph.box.some((edge, i) => Math.abs(edge - panel.box[i]) <= 1)) reasons.add('clipped');
  if (Math.min(glyph.box[2] - glyph.box[0], glyph.box[3] - glyph.box[1]) < 6) reasons.add('degraded');
  return [...reasons];
}

/** @param {RecordGlyph} g @param {RecordPanel} panel @param {ReturnType<typeof panelInk>} ink
 * @param {boolean} safe @param {string} id @param {string} digest @param {string} at */
function traits(g, panel, ink, safe, id, digest, at) {
  /** @type {{id: string, box: number[]}[]} */
  const parts = [];
  /** @type {{partId: string, concept: string, history: object[]}[]} */
  const claims = [];
  /** @param {string} partId @param {number[]} box @param {string} concept @param {object | null} [measurement] */
  function add(partId, box, concept, measurement = null) {
    parts.push({ id: partId, box });
    claims.push({ partId, concept, history: [{ revision: 1, producer: 'Stemma', basis: 'measured', state: 'present',
      method: measurement ? 'local normal sections' : 'specimen glyph', methodVersion: '1',
      evidence: { occurrenceId: id, partId, digest }, ...(measurement ? { measurement } : {}),
      review: { status: 'pending', disputed: false, by: 'Stemma', at, reason: 'Check the detected shape against its crop.' } }] });
  }
  // Measures are panel-relative. Record glyph boxes already include the panel offset.
  const [px, py] = panel.box, [x0, y0, x1, y1] = g.box;
  const m = g.measures;
  if (m?.lineFill) add('fill', [...g.box], 'specimen:line-fill');
  for (const { box: b, shape } of m?.detached ?? []) {
    add(`piece-${b.x0}-${b.y0}`, [px + b.x0, py + b.y0, px + b.x1, py + b.y1],
      shape ? `specimen:${shape}-part` : 'specimen:detached-part');
  }
  if (m?.balls.length) {
    const sample = safe && !m.lineFill ? ballSampler(cropMask(ink.mask, ink.width,
      { x0: x0 - px, y0: y0 - py, x1: x1 - px, y1: y1 - py }), g.box) : null;
    for (const b of m.balls) {
      const x = px + b.x, y = py + b.y;
      const measurement = sample?.(x, y, b.r);
      const margin = Math.ceil(b.r * (measurement ? 2 : 1.2));
      add(`ball-${b.x}-${b.y}`, [Math.max(x0, x - margin), Math.max(y0, y - margin),
        Math.min(x1, x + margin + 1), Math.min(y1, y + margin + 1)], 'specimen:ball-terminal', measurement);
    }
  }
  return { parts, claims };
}

/** @param {RecordGlyph} glyph @param {LabelReview | undefined} review */
function instanceFor(glyph, review) {
  return { familyId: review?.familyId ?? null, styleId: review?.styleId ?? glyph.style ?? null, script: 'Latn',
    form: review?.form ?? null, spacing: review?.spacing ?? null, alternate: review?.alternate ?? null,
    axes: review?.axes ?? null, features: review?.features ?? null };
}

/**
 * Extract after specimen labelling. The host supplies permitted original bytes in
 * page order and its decoder. Reviews are keyed by record-local glyph id.
 * @param {SpecimenRecord} record @param {NumeralOptions} options
 */
export async function extractNumerals(record, { images, decode, sourceId, release, at, vocab, reviews = new Map() }) {
  const page = structuredClone(record);
  /** @type {ReadonlyMap<string, LabelReview>} */
  const decisions = structuredClone(reviews);
  const originals = images.map(bytes => new Uint8Array(bytes));
  const locators = await specimenLocators(page);
  const glyphs = new Map(page.glyphs.map(g => [g.id, g]));
  for (const [key, review] of decisions) {
    if (!['digit', 'caption', 'price', 'page-number', 'fragment', 'fused', 'clipped', 'degraded'].includes(review.role)) {
      throw new Error(`reviews[${key}].role needs a digit or a reason to withhold it`);
    }
    if (!glyphs.has(key) || review.glyphId !== key || !review.recordDigest || review.recordDigest !== locators.get(key)?.recordDigest
      || review.character !== glyphs.get(key)?.character) throw new Error(`reviews[${key}] needs the current glyph label and recordDigest`);
  }
  if (originals.length !== page.images.length) throw new Error('images needs the original bytes for every page');
  for (const [i, bytes] of originals.entries()) {
    if (await digestOf(bytes) !== page.images[i].hash) throw new Error(`images[${i}].hash changed; ingest the new capture before labelling`);
  }
  const observations = [];
  /** @type {Flag[]} */
  const flags = [];
  /** @type {Map<string, OccurrencePin>} */
  const pins = new Map();
  for (const [i, bytes] of originals.entries()) {
    const image = await decode(bytes);
    if (image.width !== page.images[i].width || image.height !== page.images[i].height || image.rgba.length !== image.width * image.height * 4) {
      throw new Error(`images[${i}] needs the recorded dimensions and four channels`);
    }
    for (const panel of page.panels.filter(p => p.image === i)) {
      for (const glyphId of panel.captions ?? []) flags.push({ glyphId, reason: 'caption' });
      const group = panel.glyphs.map(key => /** @type {RecordGlyph} */ (glyphs.get(key)));
      const prices = new Set(group.filter(g => /\p{Sc}|[0-9][.,][0-9]{2}$/u.test(g.character ?? '')).map(g => g.line));
      const [x0, y0, x1, y1] = panel.box;
      const ink = panelInk(image, { x0, y0, x1, y1 }, /** @type {[number, number, number]} */ (panel.background));
      for (const g of group) {
        const decision = decisions.get(g.id);
        const reasons = exclusions(g, panel, decision, prices.has(g.line));
        for (const reason of reasons) flags.push({ glyphId: g.id, reason });
        if (!g.character || !/^[0-9]$/.test(g.character) || reasons.some(r => r !== 'clipped' && r !== 'degraded')) continue;
        const locator = /** @type {Record<string, unknown>} */ (locators.get(g.id));
        const digest = String(locator.recordDigest);
        const id = `${page.id}/${g.id}`;
        const instance = instanceFor(g, decision);
        pins.set(id, { sourceId, release, instance, locator });
        const safe = !reasons.length;
        const review = safe && decision?.role === 'digit'
          ? { status: decision.status, disputed: decision.disputed, by: decision.by, at: decision.at, reason: decision.reason }
          : { status: 'pending', disputed: false, by: 'Stemma', at, reason: reasons.join(', ') || 'Confirm the label and isolation of the digit.' };
        const identity = [{ revision: 1, character: safe ? g.character : null, producer: 'specimen label', method: 'crop inspection',
          methodVersion: '1', basis: 'judged', evidence: { occurrenceId: id, partId: null, digest }, review }];
        observations.push({ schema: OBSERVATION_SCHEMA, id, sourceId, release, locator: structuredClone(locator), instance: structuredClone(instance),
          identity, ...traits(g, panel, ink, safe, id, digest, at) });
      }
    }
  }
  const errors = checkObservations(observations, { pins, vocab });
  if (errors.length) throw new Error(errors.join('\n'));
  return { observations, pins, flags };
}
