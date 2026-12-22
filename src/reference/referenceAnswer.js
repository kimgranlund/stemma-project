// Compact evidence on the wire (#818). Validate a complete response against an
// independently held request and snapshot before exposing any groups. Inspection
// must still resolve citations and current permissions against the registry.
import { canonicalJSON } from '../core/digest.js';
import { observable } from './observation.js';
import { checkReferenceSubject, checkReferenceTags } from './subjects.js';
import { checkReferenceRequest, referenceVersions } from './referenceRequest.js';
import { refChoice, refDigest, refFields, refList, refObject, refText, rejectField } from './referenceFields.js';
/** @import { Vocabulary } from './observation.js' */

const bound = 'request snapshot mode limit';
const revisions = 'project projectRevision vocabulary grammar permissions review method index';

/** @param {Record<string, any>} context @param {Vocabulary} vocab */
function binding(context, vocab) {
  const { request, snapshot, mode, limit } = context;
  checkReferenceRequest(request, vocab);
  refFields(snapshot, 'snapshot', 'collection ' + revisions);
  for (const key of revisions.split(' ')) refText(snapshot[key], 'snapshot.' + key);
  const pin = refFields(snapshot.collection, 'snapshot.collection', 'id version digest');
  refText(pin.id, 'snapshot.collection.id');
  refText(pin.version, 'snapshot.collection.version');
  refDigest(pin.digest, 'snapshot.collection.digest');
  refChoice(mode, 'mode', ['confirmed', 'includeProposals']);
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) rejectField('limit', 'Choose 1 through 10. The default is 3.');
}

/** @param {any} found @param {any} expected @param {string} fields @param {boolean} [snapshot] */
function matchFields(found, expected, fields, snapshot = false) {
  for (const name of fields.split(' ')) {
    if (canonicalJSON(found[name]) !== canonicalJSON(expected[name])) {
      if (!snapshot) rejectField(name, 'Cite a single instance with compatible shaping settings.');
      rejectField(name, 'Start a fresh search in the current project.', 'stale-reference');
    }
  }
}

/**
 * The host resolves the opaque cursor against its own records. No session token
 * belongs in the durable citation. Treat the stored binding as an immutable copy.
 * @param {unknown} cursor @param {unknown} stored @param {unknown} current @param {Vocabulary} vocab @returns {true}
 */
export function checkReferenceCursor(cursor, stored, current, vocab) {
  const keys = bound + ' session';
  const saved = refFields(stored, 'stored', keys + ' cursor');
  const active = refFields(current, 'current', keys);
  binding(saved, vocab);
  binding(active, vocab);
  refText(active.session, 'session');
  refText(saved.session, 'stored.session');
  if (refText(cursor, 'cursor') !== saved.cursor) rejectField('cursor', 'Start a fresh search.', 'stale-reference');
  matchFields(saved, active, keys, true);
  return true;
}

/** @param {any} row @param {string} path */
function reading(row, path) {
  refChoice(row.basis, path + '.basis', ['judged', 'measured']);
  refChoice(row.status, path + '.status', ['accepted', 'pending']);
  return row.status === 'pending';
}

/** @param {any} m @param {any} w @param {string} path */
function measurement(m, w, path) {
  refFields(m, path, 'kind value unit method version');
  if (w.partId === null || w.state !== 'present' || w.basis !== 'measured' || !Number.isFinite(m.value) || m.value <= 0) {
    rejectField(path, 'Use a positive measured value for a present trait.');
  }
  refText(m.method, path + '.method');
  refText(m.version, path + '.version');
  if (w.actual === 'specimen:ball-terminal') {
    refChoice(m.kind, path + '.kind', ['ballToStroke']);
    refChoice(m.unit, path + '.unit', ['ratio']);
  } else if (w.actual === 'specimen:line-fill') {
    refChoice(m.kind, path + '.kind', ['linePitch']);
    refChoice(m.unit, path + '.unit', ['px', 'fontUnit']);
  } else rejectField(path, 'Use a supported measured trait.');
}

/** @param {any} hit @param {string} path @param {any} request @param {Vocabulary} vocab */
function proof(hit, path, request, vocab) {
  const { predicates, scope } = request;
  const witnesses = refList(hit.witnesses, path + '.witnesses', predicates.length, predicates.length);
  let pending = reading(hit, path);
  for (const [i, witness] of witnesses.entries()) {
    const p = predicates[i], at = path + '.witnesses[' + i + ']';
    const w = refFields(witness, at, 'requested actual state partId status basis', 'position measurement');
    if (w.requested !== p.concept || w.state !== p.state) rejectField(at, 'Preserve predicate order, state and concept.');
    if (w.position !== p.position) rejectField(at + '.position', 'Preserve the requested position.');
    if (!observable(vocab, refText(w.actual, at + '.actual'))
      || (p.state === 'absent' ? w.actual !== p.concept : !vocab.isA(w.actual, p.concept))) {
      rejectField(at + '.actual', 'Cite the requested concept or a positive descendant.');
    }
    if (w.partId !== null || p.position || scope !== 'sameOccurrence') refText(w.partId, at + '.partId');
    if (i && scope !== 'sameOccurrence' && (witnesses[0].partId === w.partId) !== (scope === 'samePart')) {
      rejectField(at + '.partId', 'Bind each condition to the requested part scope.');
    }
    if (i && w.partId === witnesses[0].partId) {
      if (w.position && witnesses[0].position && witnesses[0].position !== w.position) {
        rejectField(at + '.position', 'A single part cannot occupy opposite positions.');
      }
      if (w.state === 'absent' && vocab.isA(witnesses[0].actual, w.actual)) {
        rejectField(at + '.actual', 'A positive descendant contradicts this absence.');
      }
    }
    pending = reading(w, at) || pending;
    if (w.measurement !== undefined) measurement(w.measurement, w, at + '.measurement');
  }
  if (pending && predicates.some((/** @type {any} */ p) => p.state === 'absent')) {
    rejectField(path, 'Only confirmed readings can establish absence.');
  }
  return pending;
}

// One current identity per occurrence, one position per part and one reading
// per observed concept. A second group may cite another part or another child.
/** @param {Map<string,string>} readings @param {any} hit @param {string} instance @param {any} target @param {string} path */
function consistent(readings, hit, instance, target, path) {
  const { occurrenceId, sourceId, locatorId, status, basis, shaping } = hit;
  remember([occurrenceId], [instance, sourceId, locatorId, target, status, basis, shaping ?? null], 'identity');
  for (const w of hit.witnesses) {
    if (w.position) remember([occurrenceId, w.partId], w.position, 'position');
    remember([occurrenceId, w.partId, w.actual], [w.state, w.status, w.basis, w.measurement ?? null], 'claim');
  }

  /** @param {any[]} id @param {any} value @param {string} label */
  function remember(id, value, label) {
    const key = canonicalJSON(id), reading = canonicalJSON(value);
    if (readings.has(key) && readings.get(key) !== reading) {
      rejectField(path + '.occurrenceId', 'Use a consistent ' + label + ' for this occurrence across all groups.');
    }
    readings.set(key, reading);
  }
}

/** @param {any} input @param {string} path */
function shaping(input, path) {
  const s = refFields(input, path, 'script language direction features glyphs');
  refText(s.script, path + '.script');
  refText(s.language, path + '.language');
  refChoice(s.direction, path + '.direction', ['ltr', 'rtl', 'ttb', 'btt']);
  checkReferenceTags(s.features, path + '.features', true);
  let first;
  for (const glyph of refList(s.glyphs, path + '.glyphs', 1, 512)) {
    checkReferenceSubject(glyph, path + '.glyphs');
    if (glyph.kind !== 'glyph' || !glyph.glyphId) rejectField(path + '.glyphs', 'Cite non-reserved output glyphs.');
    if (first) matchFields(glyph, first, 'fileDigest faceIndex axes');
    first = glyph;
  }
  return first;
}

/**
 * @param {unknown} input @param {string} path @param {any} request
 * @param {typeof referenceVersions[number]} version @param {Vocabulary} vocab @param {Map<string,string>} readings
 */
function group(input, path, request, version, vocab, readings) {
  const { instance, hits } = refFields(input, path, 'instance hits');
  refText(instance, path + '.instance');
  const targets = request[version.key], ids = new Set();
  const coverage = request.intent === 'coverage';
  let pending = false, face, run;
  for (const [i, item] of refList(hits, path + '.hits', targets.length, targets.length).entries()) {
    const at = path + '.hits[' + i + ']', target = targets[i];
    const shape = target.kind === 'sequence';
    const required = coverage ? 'mapping empty' : 'occurrenceId status basis witnesses' + (shape ? ' shaping' : '');
    const h = refFields(item, at, version.hit + ' sourceId locatorId ' + required);
    refText(h.sourceId, at + '.sourceId');
    refText(h.locatorId, at + '.locatorId');
    if (version.hit === 'subject') checkReferenceSubject(h.subject, at + '.subject');
    else refText(h.digit, at + '.digit');
    if (canonicalJSON(h[version.hit]) !== canonicalJSON(target)) rejectField(at + '.' + version.hit, 'Cite the ordered request subject.');
    if (coverage) {
      checkReferenceSubject(h.mapping, at + '.mapping');
      if (typeof h.empty !== 'boolean' || h.mapping.kind !== 'glyph'
        || (target.kind === 'glyph' ? canonicalJSON(h.mapping) !== canonicalJSON(target) : !h.mapping.glyphId)) {
        rejectField(at, 'Supply an exact inventory mapping and empty flag.');
      }
    } else {
      const occurrence = refText(h.occurrenceId, at + '.occurrenceId');
      if (ids.has(occurrence)) rejectField(at, 'Cite a separate occurrence for each subject.');
      ids.add(occurrence);
      let output = target.kind === 'glyph' ? target : null;
      if (shape) {
        output = shaping(h.shaping, at + '.shaping');
        if (run) matchFields(h.shaping, run, 'script language direction features');
        run = h.shaping;
      }
      if (output) {
        if (face) matchFields(output, face, 'fileDigest faceIndex axes');
        face = output;
      }
      pending = proof(h, at, request, vocab) || pending;
      consistent(readings, h, instance, target, at);
    }
  }
  return pending;
}

/**
 * Validate decoded JSON. Pass the expected binding separately. A diagnostic is
 * a complete no-hit envelope and supports unfamiliar codes on a known schema.
 * @param {unknown} input @param {unknown} expected @param {Vocabulary} vocab @returns {true}
 */
export function checkReferenceAnswer(input, expected, vocab) {
  const a = refObject(input, 'answer');
  const version = referenceVersions.find(v => v.answer === a.schema);
  if (!version) rejectField('answer.schema', 'Choose a supported answer version.', 'unknown-version');
  let json;
  try { json = JSON.stringify(a); }
  catch { rejectField('answer', 'Supply a JSON answer.'); }
  if (new TextEncoder().encode(json).length > 4096) {
    rejectField('answer', 'Request a smaller page or inspect one citation.', 'response-too-large');
  }
  if (Object.hasOwn(a, 'diagnostic')) {
    refFields(a, 'answer', 'schema diagnostic');
    if (expected !== null) {
      const current = refFields(expected, 'expected', bound);
      binding(current, vocab);
      if (version.request !== current.request.schema) rejectField('answer.schema', 'Use the matching request and answer version.');
    }
    const d = refFields(a.diagnostic, 'diagnostic', 'code field next');
    for (const key of ['code', 'field', 'next']) refText(d[key], 'diagnostic.' + key);
    return true;
  }
  refFields(a, 'answer', 'schema confirmed proposals unresolved missing cursor ' + bound);
  const current = refFields(expected, 'expected', bound);
  binding(current, vocab);
  binding(a, vocab);
  matchFields(a, current, bound, true);
  if (version.request !== a.request.schema) rejectField('answer.schema', 'Use the matching request and answer version.');
  const confirmed = refList(a.confirmed, 'confirmed', 0, a.limit);
  const proposals = refList(a.proposals, 'proposals', 0, a.mode === 'confirmed' ? 0 : a.limit - confirmed.length);
  const lookup = ['find', 'compare', 'coverage'].includes(a.request.intent);
  const total = confirmed.length + proposals.length;
  if (!lookup && total) rejectField('answer', 'Return no hits for a non-search request.');
  if (a.cursor !== null) {
    refText(a.cursor, 'cursor');
    if (!total) rejectField('cursor', 'Only return a cursor with a complete group.');
  }
  for (const key of ['unresolved', 'missing']) {
    for (const code of refList(a[key], key, 0, 512)) refText(code, key);
  }
  const readings = new Map();
  for (const key of ['confirmed', 'proposals']) {
    for (const [i, row] of a[key].entries()) {
      const path = key + '[' + i + ']';
      if (group(row, path, a.request, version, vocab, readings) !== (key === 'proposals')) rejectField(path, 'Separate confirmed and pending evidence.');
    }
  }
  return true;
}
