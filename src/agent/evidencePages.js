// Local paging over ranked citation groups (#822). Only the compact answer
// crosses the tool boundary. Neither the index nor cursor state is persisted.
import { canonicalJSON, digestOf } from '../core/digest.js';
import { ulid } from '../core/ids.js';
import { checkReferenceRequest, checkReferenceAnswer, checkReferenceCursor } from '../reference/index.js';
import { vocab } from '../vocab/index.js';
import { evidenceBytes, evidenceGroup, evidenceIndex, evidenceName, sameEvidence } from './evidenceProjection.js';

/**
 * @typedef {ReturnType<typeof import('./numeralRegistry.js').createNumeralRegistry>} Registry
 * @typedef {Parameters<Registry['observations']>[0]} Pin
 * @typedef {{project:string, projectRevision:string, vocabulary:string, grammar:string,
 *   permissions:string, review:string, method:string, index:string}} Revisions
 * @typedef {{confirmed:any[][], proposals:any[][], missing:any[], diagnostics:string[], unresolved:string[],
 *   pin:Pin, project:number, revision:number}} Ranked
 * @typedef {{mode?:'confirmed'|'includeProposals', limit?:number, cursor?:string|null, phrase?:string}} Options
 * @typedef {{schema:string, diagnostic:{code:string, field:string, next:string}}} Problem
 */

const budget = 4096;
const known = ['no-confirmed-match', 'no-shared-instance', 'unsupported-subject'];

/** @param {string} schema @param {string} code @param {string} field @param {string} next @returns {Problem} */
function problem(schema, code, field, next) {
  const error = { schema, diagnostic: { code, field, next } };
  checkReferenceAnswer(error, null, vocab);
  return error;
}

/** @param {string} schema */
const overflow = schema => problem(schema, 'response-too-large', 'answer', 'Inspect one citation or narrow the search.');

/** @param {Ranked} result @param {any} request */
function constraints(result, request) {
  const unresolved = [...new Set([...result.unresolved, ...result.diagnostics])];
  if (!unresolved.every(code => known.includes(code))) throw new Error('Check the lookup diagnostic.');
  const subjects = request.subjects ?? request.digits.map((/** @type {string} */ value) => ({ kind: 'scalar', value }));
  const missing = result.missing.map(subject => {
    const i = subjects.findIndex((/** @type {any} */ target) => sameEvidence(target, subject));
    if (i < 0) throw new Error('Check the missing subject.');
    return request.subjects ? 'subjects[' + i + ']' : request.digits[i];
  });
  return { unresolved, missing };
}

/**
 * A host supplies a stable project id, opaque revision ids and the search
 * producer. Recreate the service on project switch. The producer returns ALL
 * ranked groups. Cursor records keep only the next offset and a digest of the
 * ordered proof, so no untrusted text, images or readings sit in a page cache.
 * @param {Registry} registry @param {Pin} collection
 * @param {{revisions:()=>Revisions, produce:(registry:Registry,pin:Pin,request:any,mode:'confirmed'|'includeProposals')=>Promise<Ranked>}} host
 */
export function createEvidencePages(registry, collection, { revisions, produce }) {
  const pin = Object.freeze(structuredClone(collection));
  const project = registry.project;
  /** @type {Map<string,{binding:any, offset:number, digest:string, phraseDigest?:string}>} */
  const cursors = new Map();

  function snapshot() {
    if (registry.project !== project) throw new Error('Reopen reference lookup in this project.');
    const ids = structuredClone(revisions());
    for (const value of [...Object.values(ids), pin.id, pin.version]) evidenceName(value);
    return { ...ids, collection: pin };
  }

  /** @param {unknown} previous */
  function resolve(previous) {
    if (!sameEvidence(snapshot(), previous)) throw new Error('Stale reference. Repeat the search.');
    const rows = registry.observations(pin);
    return { rows, index: evidenceIndex(rows) };
  }

  /** @param {any} input @param {Options} [options] */
  async function page(input, { mode = 'confirmed', limit = 3, cursor = null, phrase } = {}) {
    const characters = input?.schema === 'character-request/2';
    const schema = characters ? 'character-answer/2' : 'numeral-answer/1';
    const stale = problem(schema, 'stale-reference', 'snapshot', 'Check the approved collection and repeat the search.');
    let request;
    try {
      request = structuredClone(input);
      checkReferenceRequest(request, vocab);
      if (!['find', 'compare'].includes(request.intent)) {
        return problem(schema, 'unsupported-intent', 'request.intent', 'Choose find or compare for observed details.');
      }
      // Subject sequences come from the caller rather than source metadata.
      // Preserve script controls and whitespace without admitting pasted paths.
      for (const s of request.subjects ?? []) if (s.kind === 'sequence' && /[\\/]/.test(s.value)) {
        return problem(schema, 'invalid-request', 'request.subjects', 'Choose an individual character or a shaped sequence.');
      }
    } catch {
      return problem(schema, 'invalid-request', 'request', 'Supply a valid normalized reference request.');
    }
    if (!['confirmed', 'includeProposals'].includes(mode)) {
      return problem(schema, 'invalid-mode', 'mode', 'Choose confirmed or includeProposals.');
    }
    if (!Number.isInteger(limit) || limit < 1) return problem(schema, 'invalid-limit', 'limit', 'Choose a positive group limit.');
    limit = Math.min(limit, 10);
    const session = registry.cursorScope;
    try {
      const bound = { request, mode, limit, snapshot: snapshot() };
      const binding = { ...bound, session };
      // Different spellings can map to the same request. Bind the original
      // spelling for continuation without retaining it or publishing its digest.
      const phraseDigest = phrase === undefined ? undefined : await digestOf(new TextEncoder().encode(JSON.stringify(phrase)));
      const prior = cursor === null ? undefined : cursors.get(cursor);
      if (cursor !== null) {
        if (!prior || prior.phraseDigest !== phraseDigest) return stale;
        checkReferenceCursor(cursor, prior.binding, binding, vocab);
      }
      const answer = { schema, ...bound, confirmed: /** @type {any[]} */ ([]), proposals: /** @type {any[]} */ ([]),
        unresolved: /** @type {string[]} */ ([]), missing: /** @type {string[]} */ ([]), cursor: /** @type {string|null} */ (null) };
      if (evidenceBytes(answer) > budget) return overflow(schema);
      checkReferenceAnswer(answer, bound, vocab);
      const result = structuredClone(await produce(registry, pin, structuredClone(request), mode));
      const { confirmed, proposals } = result;
      if (mode === 'confirmed' && proposals.length) return stale;
      const groups = [...confirmed, ...proposals];
      if (new Set(groups.map(group => canonicalJSON(group.map(c => c.occurrenceId)))).size !== groups.length) return stale;
      const notes = constraints(result, request);
      const digest = await digestOf(new TextEncoder().encode(canonicalJSON([confirmed, proposals, notes])));
      registry.assertCursor(session);
      if (!sameEvidence(result.pin, pin) || result.project !== project || result.revision !== registry.revision ||
          (cursor !== null && (prior?.digest !== digest || cursors.get(cursor) !== prior))) return stale;
      const { rows, index } = resolve(bound.snapshot);
      Object.assign(answer, notes);
      const token = ulid(), start = prior?.offset ?? 0, total = confirmed.length + proposals.length;
      let i = start;
      for (; i < total && i - start < limit; i++) {
        const key = i < confirmed.length ? 'confirmed' : 'proposals';
        const group = key === 'confirmed' ? confirmed[i] : proposals[i - confirmed.length];
        answer[key].push(evidenceGroup(group, rows, index, characters));
        answer.cursor = i + 1 < total ? token : null;
        if (evidenceBytes(answer) > budget) {
          if (i === start) return overflow(schema);
          answer[key].pop();
          answer.cursor = token;
          break;
        }
      }
      if (evidenceBytes(answer) > budget) return overflow(schema);
      checkReferenceAnswer(answer, bound, vocab);
      if (cursor !== null) cursors.delete(cursor);
      if (answer.cursor !== null) {
        if (cursors.size >= 64) cursors.delete([...cursors.keys()][0]);
        cursors.set(token, { binding: structuredClone({ ...binding, cursor: token }), offset: i, digest, phraseDigest });
      }
      return structuredClone(answer);
    } catch {
      // Never echo producer, host or validation errors. They can contain paths or raw records.
      return stale;
    }
  }

  return {
    page,
    /** Explicit local reads only. Never attach these records to a compact answer.
     * @param {unknown} previous @param {string} id @param {{preview?:boolean}} [options] */
    inspect(previous, id, { preview = false } = {}) {
      const { rows, index } = resolve(previous);
      const slot = index.get(id);
      if (!slot) throw new Error('Unknown occurrence. Repeat the search.');
      return { occurrence: rows[slot.slot], locatorId: slot.locatorId, instance: slot.instance,
        ...(preview ? { preview: registry.preview(pin, id) } : {}) };
    },
    /** @param {unknown} previous */
    exportCollection(previous) {
      resolve(previous);
      return registry.exportCollection(pin);
    },
    /** @param {string} concept */
    define(concept) {
      const term = vocab.get(concept);
      if (!term || term.uid !== concept) throw new Error('Choose a canonical vocabulary id.');
      return structuredClone(vocab.describe(concept));
    },
    sizes() {
      const { rows, index } = resolve(snapshot());
      return { projectionBytes: evidenceBytes([...index]), observationBytes: evidenceBytes(rows) };
    },
  };
}
