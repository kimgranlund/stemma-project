// Exact subjects for reference lookup. Preserve scalar order, case and variation
// selectors. Glyph numbers are meaningful only at the named file, face and axes.
import { refChoice, refDigest, refFields, refObject, rejectField } from './referenceFields.js';

/** @typedef {{ kind: 'scalar'|'sequence', value: string } | { kind: 'glyph', fileDigest: string, faceIndex: number, glyphId: number, axes: Record<string, number> }} ReferenceSubject */

/** @param {unknown} value @param {string} path @param {boolean} [features] */
export function checkReferenceTags(value, path, features = false) {
  for (const [tag, n] of Object.entries(refObject(value, path))) {
    if (!/^[ -~]{4}$/.test(tag) || !Number.isFinite(n) || (features && (!Number.isSafeInteger(n) || n < 0))) {
      rejectField(path, 'Use four printable ASCII characters per tag and ' +
        (features ? 'nonnegative integer feature values.' : 'finite axis coordinates.'));
    }
  }
}

/**
 * The inventory may name reserved GID 0. It cannot supply a visible detail.
 * @param {unknown} value @param {string} [path] @returns {true}
 */
export function checkReferenceSubject(value, path = 'subject') {
  const s = refObject(value, path);
  refChoice(s.kind, path + '.kind', ['scalar', 'sequence', 'glyph']);
  if (s.kind === 'glyph') {
    refFields(s, path, 'kind fileDigest faceIndex glyphId axes');
    refDigest(s.fileDigest, path + '.fileDigest');
    for (const key of ['faceIndex', 'glyphId']) {
      if (!Number.isSafeInteger(s[key]) || s[key] < 0) rejectField(path + '.' + key, 'Supply a nonnegative integer.');
    }
    checkReferenceTags(s.axes, path + '.axes');
  } else {
    refFields(s, path, 'kind value');
    if (typeof s.value !== 'string' || !s.value.isWellFormed() || !s.value.length
      || (s.kind === 'scalar') !== (Array.from(s.value).length === 1)) {
      rejectField(path + '.value', s.kind === 'scalar' ? 'Supply exactly one Unicode scalar.' : 'Supply at least two Unicode scalars in order.');
    }
  }
  return true;
}
