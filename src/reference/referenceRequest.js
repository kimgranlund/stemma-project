// Validate normalized inputs for #818. The mapper, lookup and CLI share this
// contract. It performs no resolution, queue writes, searches or font operations.
import { canonicalJSON } from '../core/digest.js';
import { observable } from './observation.js';
import { checkReferenceSubject } from './subjects.js';
import { refChoice, refFields, refList, refObject, refText, rejectField } from './referenceFields.js';
/** @import { Vocabulary } from './observation.js' */

export const referenceVersions = [
  { request: 'numeral-request/1', answer: 'numeral-answer/1', key: 'digits', hit: 'digit' },
  { request: 'character-request/2', answer: 'character-answer/2', key: 'subjects', hit: 'subject' },
];

/** @param {unknown} text @returns {true} */
export function checkReferencePhrase(text) {
  if (new TextEncoder().encode(refText(text, 'phrase')).length > 512) {
    rejectField('phrase', 'Shorten the phrase to 512 UTF-8 bytes.', 'phrase-too-large');
  }
  return true;
}

/** @param {any} row @param {string} field @param {Vocabulary} vocab */
function concept(row, field, vocab) {
  const id = refText(row[field], 'request.' + field);
  if (vocab.get(id)?.uid !== id || (field === 'treatment' && !id.startsWith('treatment:'))) {
    rejectField('request.' + field, 'Use a canonical ' + (field === 'treatment' ? 'treatment' : 'vocabulary') + ' id.');
  }
}

/** @param {any} r @param {Vocabulary} vocab */
function predicates(r, vocab) {
  const scope = r.scope;
  refChoice(scope, 'request.scope', ['samePart', 'differentParts', 'sameOccurrence']);
  const items = refList(r.predicates, 'request.predicates', 1, 2);
  for (const [i, item] of items.entries()) {
    const path = 'request.predicates[' + i + ']';
    const p = refFields(item, path, 'concept state', 'position');
    if (!observable(vocab, refText(p.concept, path + '.concept'))) {
      rejectField(path + '.concept', 'Use an observable concept such as specimen:observed-inline.');
    }
    if (p.position !== undefined) refChoice(p.position, path + '.position', ['upper', 'lower']);
    refChoice(p.state, path + '.state', i && scope === 'samePart' ? ['present', 'absent'] : ['present']);
  }
  const [a, b] = items;
  if (!b) {
    if (scope !== (a.position ? 'samePart' : 'sameOccurrence')) rejectField('request.scope', 'Use samePart for a position and sameOccurrence otherwise.');
    return;
  }
  if (scope === 'samePart' && a.position && b.position && a.position !== b.position) {
    rejectField('request.predicates[1].position', 'Use a consistent position for the same part.');
  }
  if (a.concept === b.concept && (a.position === b.position || scope === 'samePart')
    || (b.state === 'absent' && vocab.isA(a.concept, b.concept))) {
    rejectField('request.predicates[1].concept', 'Remove the repeated or contradictory condition.');
  }
}

/**
 * @param {unknown} input @param {Vocabulary} vocab @returns {true}
 */
export function checkReferenceRequest(input, vocab) {
  const r = refObject(input, 'request');
  const version = referenceVersions.find(v => r.schema === v.request);
  if (!version) rejectField('request.schema', 'Choose a supported reference request version.', 'unknown-version');
  const { key, hit } = version;
  const prefix = 'schema intent ';
  switch (r.intent) {
    case 'define':
      refFields(r, 'request', prefix + 'concept');
      concept(r, 'concept', vocab);
      break;
    case 'edit':
      refFields(r, 'request', prefix + 'treatment executed ' + hit);
      concept(r, 'treatment', vocab);
      if (r.executed !== false) rejectField('request.executed', 'An edit preview requires false.');
      checkTarget(r[hit], 'request.' + hit, false);
      break;
    case 'clarify': {
      refFields(r, 'request', prefix + 'span reason choices');
      const [start, end] = refList(r.span, 'request.span', 2, 2);
      if (![start, end].every(Number.isInteger) || start < 0 || start >= end || end > 512) {
        rejectField('request.span', 'Supply a nonempty range in the original phrase.');
      }
      refText(r.reason, 'request.reason');
      const choices = refList(r.choices, 'request.choices', 0, 8);
      for (const c of choices) refText(c, 'request.choices');
      if (new Set(choices).size !== choices.length) rejectField('request.choices', 'Supply distinct choices.');
      break;
    }
    case 'unsupported':
      refFields(r, 'request', prefix + 'constraint');
      refText(r.constraint, 'request.constraint');
      break;
    case 'coverage':
    case 'find':
    case 'compare': {
      const inventory = r.intent === 'coverage', compare = r.intent === 'compare';
      if (inventory && key === 'digits') rejectField('request.intent', 'Coverage requires character-request/2.');
      refFields(r, 'request', prefix + key + (inventory ? '' : ' scope predicates'));
      const targets = refList(r[key], 'request.' + key, compare ? 2 : 1, compare ? 3 : 1);
      const seen = new Set();
      for (const [i, t] of targets.entries()) {
        const path = 'request.' + key + '[' + i + ']';
        checkTarget(t, path, inventory);
        const id = canonicalJSON(t);
        if (seen.has(id)) rejectField(path, 'Compare distinct subjects.');
        seen.add(id);
      }
      if (!inventory) predicates(r, vocab);
      break;
    }
    default: rejectField('request.intent', 'Choose a supported reference intent.', 'unknown-intent');
  }
  return true;

  /** @param {any} value @param {string} path @param {boolean} inventory */
  function checkTarget(value, path, inventory) {
    if (hit === 'digit') return refChoice(value, path, [...'0123456789']);
    checkReferenceSubject(value, path);
    if (!inventory && value.kind === 'glyph' && value.glyphId === 0) rejectField(path, 'Glyph zero is reserved for inventory.');
    if (inventory && value.kind === 'sequence') rejectField(path, 'Check individual scalar coverage or request shaped evidence.');
  }
}
