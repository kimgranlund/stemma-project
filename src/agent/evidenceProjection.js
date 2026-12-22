// Snapshot-local addresses for the immutable collection. The slots refer to
// the release's canonical row order. Only the host can supply observations.
import { canonicalJSON } from '../core/digest.js';

/** @param {unknown} value */
export function evidenceBytes(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** @param {unknown} a @param {unknown} b */
export function sameEvidence(a, b) {
  return canonicalJSON(a) === canonicalJSON(b);
}

/** @param {unknown} value */
function requireEvidence(value) {
  if (!value) throw new Error('Unresolved citation. Repeat the search.');
}

// Manifest ids can contain arbitrary text. Only public, opaque tokens
// belong in a compact answer. Keep the original values for inspection.
/** @param {string} value */
export function evidenceName(value) {
  requireEvidence(typeof value === 'string' && value !== '.' && value !== '..' && /^[\p{L}\p{M}\p{N}\p{S}._:-]+$/u.test(value));
  return value;
}

// The specimen extractor's record/panel-N/gN format is an address, not
// three free-text fields. Match all three against the pinned locator.
/** @param {any} row */
function occurrence(row) {
  const { id, locator } = row;
  if (locator.kind === 'image' && id === locator.recordId + '/' + locator.glyphId &&
      /^panel-\d+\/g\d+$/.test(locator.glyphId) && locator.glyphId.startsWith(locator.panelId + '/')) {
    evidenceName(locator.recordId);
    return id;
  }
  return evidenceName(id);
}

/** @param {any[]} rows */
export function evidenceIndex(rows) {
  const instances = new Map();
  return new Map(rows.map(({ id, sourceId, release, locator, instance }, i) => {
    const face = locator.kind === 'font' ? [locator.fileDigest, locator.faceIndex] : null;
    const key = canonicalJSON([sourceId, release, face, instance]);
    if (!instances.has(key)) instances.set(key, 'i' + i);
    return [id, { locatorId: 'l' + i, instance: instances.get(key), slot: i }];
  }));
}

/** @param {any} reading @param {number} revision */
function status(reading, revision) {
  requireEvidence(reading?.revision === revision && reading.review.disputed === false);
  return { basis: reading.basis, status: reading.review.status };
}

/** @param {any} row @param {any} w */
function witness(row, w) {
  const { requested, concept, state, position, partId } = w;
  const claim = row.claims.find((/** @type {any} */ c) => c.concept === concept && c.partId === partId);
  const r = claim?.history.at(-1);
  requireEvidence(r && r.state === state);
  if (partId !== null) evidenceName(partId);
  const result = { requested, actual: concept, state, partId, ...status(r, w.revision),
    ...(position === undefined ? {} : { position }) };
  const m = r.measurement;
  if (!m) return result;
  const method = r.method.split(' ').map(evidenceName).join(' '), version = evidenceName(r.methodVersion);
  const measurement = concept === 'specimen:ball-terminal'
    ? { kind: 'ballToStroke', value: m.diameter / m.stroke, unit: 'ratio', method, version }
    : { kind: 'linePitch', value: m.pitch, unit: m.unit, method, version };
  return { ...result, measurement };
}

/** @param {any} row @param {any} subject */
function checkIdentity(row, subject) {
  const { fileDigest, faceIndex, glyphId, kind } = row.locator;
  const { character } = row.identity.at(-1);
  requireEvidence(character !== null && (subject.kind === 'scalar' ? character === subject.value :
    kind === 'font' && sameEvidence(subject, { kind: 'glyph', fileDigest, faceIndex, glyphId, axes: row.instance.axes })));
}

/**
 * Match the producer's revision pointers against the original readings. The
 * worker proves geometry and scope. The wire validator checks each full group.
 * @param {any[]} citations @param {any[]} rows @param {ReturnType<typeof evidenceIndex>} index @param {boolean} characters
 */
export function evidenceGroup(citations, rows, index, characters) {
  const instance = index.get(citations[0].occurrenceId)?.instance;
  const hits = citations.map(({ occurrenceId, sourceId, subject, identityRevision, witnesses }) => {
    const slot = index.get(occurrenceId);
    if (!slot || slot.instance !== instance) throw new Error('Check the cited collection instance.');
    const row = rows[slot.slot];
    requireEvidence(row.id === occurrenceId && row.sourceId === sourceId);
    checkIdentity(row, subject);
    return { ...(characters ? { subject } : { digit: subject.value }),
      sourceId: evidenceName(sourceId), occurrenceId: occurrence(row), locatorId: slot.locatorId,
      ...status(row.identity.at(-1), identityRevision),
      witnesses: witnesses.map((/** @type {any} */ w) => witness(row, w)) };
  });
  return { instance, hits };
}
