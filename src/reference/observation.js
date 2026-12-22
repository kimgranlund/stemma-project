// A glyph-observation/1 is one occurrence, with independently reviewable readings.
// checkObservations checks JSON against external pins. confirmedDetail reads a checked
// occurrence without joining evidence across parts (docs/design/ornamental-numerals.md).
import { validate } from '../core/schema.js';
import { canonicalJSON, digestOf } from '../core/digest.js';
import { checkRecord } from './record.js';
/** @import { Schema } from '../core/schema.js' */
/** @import { SpecimenRecord } from './record.js' */

export const OBSERVATION_SCHEMA = 'glyph-observation/1';
const digest = /^sha256:[0-9a-f]{64}$/;
const text = { type: 'string' };
const nullable = { type: ['string', 'null'] };
const index = { type: 'integer', minimum: 0 };
const number = { type: 'number' };
/** @param {Schema} items @param {number} [minItems] */
const list = (items, minItems = 0) => ({ type: 'array', items, minItems });
/** @param {Record<string, Schema>} fields @param {Record<string, Schema>} [optional] */
function fieldsOf(fields, optional = {}) {
  return { type: 'object', required: Object.keys(fields), additionalProperties: false,
    properties: Object.assign(Object.create(null), fields, optional) };
}
const box = list(number, 4);
const image = fieldsOf({ kind: { const: 'image' }, recordId: text, recordDigest: text, imageHash: text,
  page: index, panelId: text, glyphId: text, box });
const font = fieldsOf({ kind: { const: 'font' }, fileDigest: text, faceIndex: index,
  glyphId: { type: 'integer', minimum: 1 }, box,
  render: fieldsOf({ engine: text, version: text, ppem: { type: ['integer', 'null'], minimum: 1 }, hinting: { type: 'boolean' } }) });
const instance = fieldsOf({ familyId: nullable, styleId: nullable, script: { const: 'Latn' },
  form: { enum: ['lining', 'oldstyle', null] }, spacing: { enum: ['proportional', 'tabular', null] },
  alternate: nullable, axes: { type: ['object', 'null'] }, features: { type: ['object', 'null'] } });
const reading = {
  revision: { type: 'integer', minimum: 1 }, basis: { enum: ['measured', 'judged', 'stated'] },
  producer: text, method: text, methodVersion: text,
  evidence: fieldsOf({ occurrenceId: text, partId: nullable, digest: text }),
  review: fieldsOf({ status: { enum: ['pending', 'accepted', 'rejected'] },
    disputed: { type: 'boolean' }, by: text, at: text, reason: text }),
};
const point = list(number, 2);
const quantities = { unit: { enum: ['px', 'fontUnit'] }, axis: { enum: ['y-down', 'y-up'] } };
const ball = fieldsOf({ ...quantities, diameter: number, diameterAt: point, stroke: number, strokeAt: point });
const pitch = fieldsOf({ ...quantities, pitch: number, pitchAt: point });
const trait = fieldsOf({ ...reading, state: { enum: ['present', 'absent', 'unknown', 'inapplicable'] } },
  { measurement: { type: 'object' } });
const observation = fieldsOf({ schema: { const: OBSERVATION_SCHEMA }, id: text, sourceId: text, release: nullable,
  instance, locator: { type: 'object' }, parts: list(fieldsOf({ id: text, box })),
  identity: list(fieldsOf({ ...reading, character: { enum: [null, ...'0123456789'] } }), 1),
  claims: list(fieldsOf({ concept: text, partId: nullable, history: list(trait, 1) })) });

/** @param {number[]} b @param {boolean} pixels @param {number[]} [outer] */
function validBox(b, pixels, outer) {
  return Array.isArray(b) && b.length === 4 && b.every(pixels ? Number.isSafeInteger : Number.isFinite)
    && b[0] < b[2] && b[1] < b[3] && (!pixels || (b[0] >= 0 && b[1] >= 0))
    && (!outer || (b[0] >= outer[0] && b[1] >= outer[1] && b[2] <= outer[2] && b[3] <= outer[3]));
}

/**
 * Resolve a trusted page record once, without relabelling it or requiring its pixels.
 * Records without image hashes remain readable but cannot pin image evidence.
 * @param {SpecimenRecord} record
 * @returns {Promise<Map<string, Record<string, unknown>>>} by record-local glyph id
 */
export async function specimenLocators(record) {
  const errors = checkRecord(record);
  if (errors.length) throw new Error(errors.join('\n'));
  // Snapshot the fields and digest together before yielding to the caller.
  record = structuredClone(record);
  const recordDigest = await digestOf(new TextEncoder().encode(canonicalJSON(record)));
  const panels = new Map(record.panels.map(p => [p.id, p]));
  if (panels.size !== record.panels.length) throw new Error('panels.id must be unique within the record');
  const locators = new Map();
  const members = new Map();
  for (const p of record.panels) {
    if (!Array.isArray(p.glyphs)) throw new Error(`panel ${p.id}.glyphs needs a list of glyph ids`);
    for (const id of p.glyphs) {
      if (members.has(id)) throw new Error(`panel ${p.id}.glyphs repeats ${id}; list each glyph once`);
      members.set(id, p.id);
    }
  }
  for (const g of record.glyphs) {
    if (locators.has(g.id)) throw new Error(`glyphs.id duplicates ${g.id}; use a unique id`);
    const p = panels.get(g.panel);
    if (!p || members.get(g.id) !== p.id) throw new Error(`glyph ${g.id} must belong to panel ${g.panel}`);
    const im = record.images[p.image];
    if (!Number.isInteger(p.image) || !im || !Number.isSafeInteger(im.width) || !Number.isSafeInteger(im.height)
      || !validBox(p.box, true, [0, 0, im.width, im.height]) || !validBox(g.box, true, p.box)) {
      throw new Error(`glyph ${g.id}.box must be inside its panel and image`);
    }
    if (!im.hash || !digest.test(im.hash)) throw new Error(`images[${p.image}].hash needs sha256:<64 lowercase hex> before citation`);
    locators.set(g.id, { kind: 'image', recordId: record.id, recordDigest, imageHash: im.hash,
      page: p.image, panelId: p.id, glyphId: g.id, box: [...g.box] });
  }
  for (const id of members.keys()) if (!locators.has(id)) throw new Error(`panel references missing glyph ${id}; check glyphs`);
  return locators;
}

/** @param {any} value @param {string} path @param {string[]} bad */
function checkValues(value, path, bad) {
  if (typeof value === 'string' && !value.trim()) bad.push(`${path} needs nonblank text`);
  if (typeof value === 'number' && !Number.isFinite(value)) bad.push(`${path} needs a finite number`);
  if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) checkValues(v, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`, bad);
  }
}

/** @typedef {{ sourceId: string, release: string | null, instance: Record<string, unknown>, locator: Record<string, unknown>, glyphCount?: number }} OccurrencePin */
/** @param {any} row @param {OccurrencePin | undefined} pin @param {string} path @param {string[]} bad */
function checkPin(row, pin, path, bad) {
  const loc = row.locator;
  const pixels = loc.kind === 'image';
  const at = path + '.locator';
  const shape = validate(pixels ? image : font, loc, at);
  if (shape.length) { bad.push(...shape); return; }
  if (!validBox(loc.box, pixels)) bad.push(`${at}.box needs increasing bounds in source coordinates`);
  for (const k of pixels ? ['recordDigest', 'imageHash'] : ['fileDigest']) {
    if (!digest.test(loc[k])) bad.push(`${at}.${k} needs sha256:<64 lowercase hex>`);
  }
  for (const field of ['axes', 'features']) {
    for (const [tag, value] of Object.entries(row.instance[field] ?? {})) {
      if (!/^[ -~]{4}$/.test(tag) || typeof value !== 'number' || (field === 'features' && (!Number.isSafeInteger(value) || value < 0))) {
        bad.push(`${path}.instance.${field}.${tag} needs a four-character tag and numeric coordinate or nonnegative feature index`);
      }
    }
  }
  if (!pixels && loc.render.ppem === null && loc.render.hinting) bad.push(`${at}.render.ppem needs a pixel size for hinting`);
  if (!pin) { bad.push(`${path}.id has no source pin for ${row.id}`); return; }
  if (!pixels && (!Number.isSafeInteger(pin.glyphCount) || loc.glyphId >= (pin.glyphCount ?? 0))) {
    bad.push(`${at}.glyphId must identify a nonzero glyph in the pinned face`);
  }
  for (const k of /** @type {const} */ (['release', 'sourceId'])) {
    if (row[k] !== pin[k]) bad.push(`${path}.${k} differs from the pinned source`);
  }
  for (const field of /** @type {const} */ (['instance', 'locator'])) {
    for (const k of Object.keys(row[field])) {
      if (!Object.hasOwn(pin[field], k) || pin[field][k] === undefined || canonicalJSON(row[field][k]) !== canonicalJSON(pin[field][k])) {
        bad.push(`${path}.${field}.${k} differs from the pinned occurrence`);
      }
    }
  }
}

/** @param {any} r @param {string} concept @param {number[] | undefined} region @param {boolean} pixels @param {string} path @param {string[]} bad */
function checkMeasurement(r, concept, region, pixels, path, bad) {
  const m = r.measurement;
  const isBall = concept === 'specimen:ball-terminal';
  if (!region || (!isBall && concept !== 'specimen:line-fill') || r.basis !== 'measured' || r.state !== 'present') {
    bad.push(`${path} needs a measured, present ball or line fill on a specific part`);
    return;
  }
  const errors = validate(isBall ? ball : pitch, m, path);
  if (errors.length) { bad.push(...errors); return; }
  if (m.unit !== (pixels ? 'px' : 'fontUnit')) bad.push(`${path}.unit must match the locator`);
  if (m.axis !== (pixels ? 'y-down' : 'y-up')) bad.push(`${path}.axis must match the locator`);
  for (const k of isBall ? ['diameter', 'stroke'] : ['pitch']) {
    if (m[k] <= 0) bad.push(`${path}.${k} must be positive`);
    const sample = m[k + 'At'];
    const [x, y] = sample;
    if (sample.length !== 2 || x < region[0] || x >= region[2] || y < region[1] || y >= region[3]) {
      bad.push(`${path}.${k}At needs a sample [x,y] in the cited part`);
    }
  }
  if (isBall && !Number.isFinite(m.diameter / m.stroke)) bad.push(`${path}.stroke must give a finite diameter ratio`);
}

/** @param {any[]} history @param {any} row @param {any} claim @param {number[] | undefined} region @param {string} path @param {string[]} bad */
function checkHistory(history, row, claim, region, path, bad) {
  const loc = row.locator;
  history.forEach((r, i) => {
    const at = `${path}[${i}]`;
    if (r.revision !== i + 1) bad.push(`${at}.revision must be ${i + 1} to preserve history`);
    const time = r.review.at;
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(time) || !Number.isFinite(Date.parse(time))
      || new Date(time).toISOString() !== time.replace('Z', '.000Z') || (i && time < history[i - 1].review.at)) {
      bad.push(`${at}.review.at needs ordered UTC seconds like 2026-12-22T10:00:00Z`);
    }
    const e = r.evidence;
    if (e.occurrenceId !== row.id) bad.push(`${at}.evidence.occurrenceId must be ${row.id}`);
    if (e.partId !== (claim?.partId ?? null)) bad.push(`${at}.evidence.partId must match its subject`);
    if (e.digest !== (loc.recordDigest ?? loc.fileDigest)) bad.push(`${at}.evidence.digest must cite this source revision`);
    if (r.measurement) checkMeasurement(r, claim.concept, region, loc.kind === 'image', at + '.measurement', bad);
  });
}

/** @typedef {{get: (id: string) => {uid: string} | null | undefined, isA: (id: string, ancestor: string) => boolean}} Vocabulary */

// A visible channel does not establish which operation produced it. Panel kinds
// and set-level rubric categories also belong to the page, not a single glyph.
const traitRoots = ['specimen:detached-part', 'specimen:part-shape', 'specimen:terminal-shape',
  'specimen:terminal-curl', 'specimen:swash', 'specimen:observed-inline', 'specimen:line-fill',
  'specimen:envelope', 'specimen:line-pitch'];
/** @param {Vocabulary} vocab @param {string} id */
export function observable(vocab, id) {
  return vocab.get(id)?.uid === id && (/^(anatomy|design-quality|geometric-detail):/.test(id)
    || traitRoots.some(root => vocab.isA(id, root)));
}

/**
 * Validate a batch of JSON observations. Resolve pins independently, using specimenLocators
 * for pages or the actual face, glyph count and render settings for fonts.
 * @param {unknown} rows
 * @param {{ pins: ReadonlyMap<string, OccurrencePin>, vocab: Vocabulary }} sources
 * @returns {string[]} empty on success
 */
export function checkObservations(rows, { pins, vocab }) {
  if (!Array.isArray(rows)) return ['observations must be a list of glyph occurrences'];
  /** @type {string[]} */
  const bad = [];
  const ids = new Set();
  rows.forEach((row, i) => {
    const path = `observations[${i}]`;
    const errors = validate(observation, row, path);
    checkValues(row, path, errors);
    if (errors.length) { bad.push(...errors); return; }
    if (ids.has(row.id)) bad.push(`${path}.id duplicates occurrence ${row.id}`);
    ids.add(row.id);
    checkPin(row, pins.get(row.id), path, errors);
    if (errors.length) { bad.push(...errors); return; }
    const parts = new Map();
    for (const [j, part] of row.parts.entries()) {
      const at = `${path}.parts[${j}]`;
      if (parts.has(part.id)) bad.push(`${at}.id duplicates part ${part.id}`);
      parts.set(part.id, part.box);
      if (!validBox(part.box, row.locator.kind === 'image', row.locator.box)) bad.push(`${at}.box must fit inside the glyph`);
    }
    checkHistory(row.identity, row, null, undefined, path + '.identity', bad);
    const seen = new Set();
    for (const [j, claim] of row.claims.entries()) {
      const at = `${path}.claims[${j}]`;
      const { concept, partId } = claim;
      if (!observable(vocab, concept)) bad.push(`${at}.concept needs an observed trait id such as specimen:observed-inline`);
      if (partId !== null && !parts.has(partId)) bad.push(`${at}.partId must name a part on ${row.id}`);
      const key = JSON.stringify([partId, concept]);
      if (seen.has(key)) bad.push(`${at} duplicates a subject and concept; append a revision to its history`);
      seen.add(key);
      checkHistory(claim.history, row, claim, parts.get(partId), at + '.history', bad);
    }
  });
  return bad;
}

/** @typedef {{ basis: string, review: {status: string, disputed: boolean}, state?: string, character?: string | null }} Reading */
/** @param {Reading[]} history */
export function accepted(history) {
  const last = history.at(-1);
  return last?.review.status === 'accepted' && last.review.disputed === false && last.basis !== 'stated' ? last : null;
}

/**
 * Only for a validated occurrence. Omit concepts for an identity check. A null part
 * selects occurrence-level claims, never an implicit union of all its parts.
 * @param {{identity: Reading[], claims: {concept: string, partId: string | null, history: Reading[]}[]}} row
 * @param {string} digit @param {string | null} [partId] @param {string[]} [concepts]
 * @returns {boolean}
 */
export function confirmedDetail(row, digit, partId = null, concepts = []) {
  return typeof digit === 'string' && /^[0-9]$/.test(digit) && accepted(row.identity)?.character === digit
    && concepts.every(id => row.claims.some(c => c.partId === partId && c.concept === id && accepted(c.history)?.state === 'present'));
}
