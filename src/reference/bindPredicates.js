// Compile only the two lookup intents into ordered tests. Keep the request
// independent of the worker and prevent an unknown qualifier weakening it.
import { checkReferenceRequest } from './referenceRequest.js';
import { rejectField } from './referenceFields.js';

/** @import { Subject, Predicate, Vocabulary } from './search.js' */
/** @typedef {'samePart' | 'sameOccurrence' | 'differentParts'} Scope */

/** @param {any} request @param {Vocabulary} vocab @param {string} mode */
export function compileReferencePredicates(request, vocab, mode) {
  checkReferenceRequest(request, vocab);
  if (request.intent !== 'find' && request.intent !== 'compare') {
    rejectField('request.intent', 'Only find and compare search observations.', 'unsupported-intent');
  }
  if (mode !== 'confirmed' && mode !== 'includeProposals') {
    rejectField('mode', 'Use confirmed or includeProposals.');
  }
  /** @type {Subject[]} */
  const subjects = request.subjects ?? request.digits.map((/** @type {string} */ value) => ({ kind: 'scalar', value }));
  /** @type {Predicate[]} */
  const tests = request.predicates.map((/** @type {any} */ p) => ({
    requested: p.concept, roots: [p.concept], negative: p.state === 'absent', position: p.position,
  }));
  return {
    subjects, tests, intent: /** @type {'find' | 'compare'} */ (request.intent),
    scope: /** @type {Scope} */ (request.scope),
    includePending: mode === 'includeProposals' && !tests.some(test => test.negative),
  };
}

/** @param {any} last */
export function pendingReading(last) {
  return last.review.status === 'pending' && !last.review.disputed && last.basis !== 'stated';
}

/** @param {any} row @param {string|null} id @param {string} position */
export function atPosition(row, id, position) {
  const part = row.parts.find((/** @type {any} */ p) => p.id === id);
  if (!part) return false;
  const { box, kind } = row.locator;
  const mid = box[1] / 2 + box[3] / 2;
  const high = (kind === 'font') === (position === 'upper');
  return high ? part.box[1] >= mid : part.box[3] <= mid;
}

/** @typedef {{witness: import('./search.js').Witness, indirect: number, distance: number, pending: boolean}} Choice */

/**
 * The two predicates have already passed the request check. Try later
 * candidates when the first pair fails the scope. Within a row, a confirmed
 * tuple always wins over a proposal, regardless of the stable id order.
 * @param {Choice[][]} lists @param {Scope} scope
 */
export function bindWitnesses(lists, scope) {
  const [first, second] = lists;
  for (const allowPending of [false, true]) {
    for (const a of first) {
      if (!allowPending && a.pending) continue;
      if (!second) return [a];
      const b = second.find(item => {
        if (!allowPending && item.pending) return false;
        return scope === 'sameOccurrence' || (scope === 'samePart') === (a.witness.partId === item.witness.partId);
      });
      if (b) return [a, b];
    }
  }
  return null;
}
