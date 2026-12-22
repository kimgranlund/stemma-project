// Read-only English lookup (#824). Resolve language before opening any collection.
// A clarification here invites a new phrase and never creates a queue entry.
import { ulid } from '../core/ids.js';
import { vocab } from '../vocab/index.js';
import { searchPredicates } from '../workers/jobs.js';
import { createEvidencePages } from './evidencePages.js';
import { fitsLookup, LookupError } from './lookupEvidence.js';
import { numeralQuestion } from './numeralMapper.js';
import { mapNumeralPhrase, NUMERAL_GRAMMAR } from './numeralPhrase.js';

/** @typedef {Parameters<typeof createEvidencePages>[0]} Registry */
/** @typedef {Parameters<typeof createEvidencePages>[1]} Pin */

/** @param {string} phrase */
export function interpretPhrase(phrase) {
  let request;
  try { request = mapNumeralPhrase(phrase); }
  catch { throw new LookupError('Supply a nonempty phrase of at most 512 UTF-8 bytes.'); }
  const result = { request,
    ...(request.intent === 'clarify' ? { question: numeralQuestion(request) } : {}),
    ...(request.intent === 'define' ? { definition: structuredClone(vocab.describe(request.concept)) } : {}) };
  if (!fitsLookup(result)) throw new LookupError('Reference answer exceeds 4096 bytes. Narrow the phrase.');
  return result;
}

/** @param {any} shared */
export function interpretedEvidence(shared) {
  let previous, digest, pages;
  /** @param {Registry} registry @param {Pin} pin */
  return function evidence(registry, pin) {
    const scope = registry.cursorScope;
    if (previous !== scope || digest !== pin.digest) {
      const project = ulid();
      previous = scope;
      digest = pin.digest;
      pages = createEvidencePages(registry, pin, {
        revisions() {
          // The signed-off release pins the review records, methods and index
          // together. Recheck host approvals at every read, including inspection.
          registry.assertCursor(scope);
          return { project, projectRevision: String(shared.s.font.rev ?? 0),
            vocabulary: registry.vocabularyVersion(pin), grammar: NUMERAL_GRAMMAR.replace('/', '-'),
            permissions: String(registry.revision), review: pin.digest, method: pin.digest, index: pin.digest };
        },
        produce: (...args) => searchPredicates(shared.s.pool, ...args),
      });
    }
    return pages;
  };
}
