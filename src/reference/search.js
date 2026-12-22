// Search checked observations for reviewed details (#795). Build a fresh subject index
// per snapshot. Neither this module nor its callers need a source file or preview.
import { canonicalJSON } from '../core/digest.js';
import { accepted, observable, OBSERVATION_SCHEMA } from './observation.js';
import { atPosition, bindWitnesses, compileReferencePredicates, pendingReading } from './bindPredicates.js';
/** @import { Scope, Choice } from './bindPredicates.js' */
import { facets } from './collection.js';

/**
 * @typedef {Parameters<typeof observable>[0]} Vocabulary
 * @typedef {{kind: 'scalar'|'sequence', value: string} | {kind: 'glyph', fileDigest: string, faceIndex: number, glyphId: number, axes: Record<string, number>}} Subject
 * @typedef {{quantity: 'ballRatio'|'pitch', unit: 'fontUnit'|'px', method: string, methodVersion: string,
 *   digest?: string, faceIndex?: number, recordDigest?: string, panelId?: string, min: number, max: number, target?: number}} Range
 * @typedef {{intent: 'find'|'compare', subjects: Subject[], all?: string[], exclude?: string[],
 *   facets?: (keyof typeof facets)[], samePart?: boolean, partId?: string, sourceId?: string,
 *   release?: string, instance?: Record<string, unknown>, range?: Range, limit?: number}} Query
 * @typedef {{requested: string, concept: string, partId: string|null, revision: number, state: string, value?: number, position?: string}} Witness
 * @typedef {{subject: Subject, occurrenceId: string, sourceId: string, identityRevision: number, witnesses: Witness[]}} Citation
 * @typedef {{family: string|null, citations: Citation[], indirect: number, distance: number, pending?: number}} Match
 * @typedef {{requested: string, roots: string[], negative?: boolean, range?: Range, position?: string}} Predicate
 */

/** @param {Query} q @param {Vocabulary} vocab @returns {Predicate[]} */
function predicates(q, vocab) {
  const { intent, subjects, limit = 3, all = [], exclude = [], facets: names = [], range } = q;
  if (Object.keys(q).some(k => !['intent', 'subjects', 'limit', 'all', 'exclude', 'facets', 'samePart', 'partId', 'sourceId', 'release', 'instance', 'range'].includes(k))
    || (q.partId !== undefined && (typeof q.partId !== 'string' || !q.partId.trim()))
    || !['find', 'compare'].includes(intent) || !Number.isSafeInteger(limit) || limit < 1
    || !Array.isArray(subjects) || !subjects.length || new Set(subjects.map(canonicalJSON)).size !== subjects.length
    || ![all, exclude, names].every(Array.isArray) || (q.samePart !== undefined && typeof q.samePart !== 'boolean')) {
    throw new Error('Expected a reference search with distinct subjects and a positive limit');
  }
  if (![...all, ...exclude].every(id => observable(vocab, id)) || names.some(name => !Object.hasOwn(facets, name))) {
    throw new Error('Expected canonical observed concepts and known facets');
  }
  /** @type {Predicate[]} */
  const tests = [
    ...all.map(requested => ({ requested, roots: [requested] })),
    ...exclude.map(requested => ({ requested, roots: [requested], negative: true })),
    ...names.map(requested => ({ requested, roots: facets[requested] })),
  ];
  if (range !== undefined) {
    const { quantity, unit, method, methodVersion, min, max, target, digest } = range;
    const scaled = unit === 'fontUnit' ? Number.isSafeInteger(range.faceIndex) : range.recordDigest && range.panelId;
    if (!['ballRatio', 'pitch'].includes(quantity) || !['fontUnit', 'px'].includes(unit)
      || !method || !methodVersion || (quantity === 'pitch' && (!digest || !scaled))
      || !Number.isFinite(min) || !Number.isFinite(max) || min > max || (target !== undefined && !Number.isFinite(target))) {
      throw new Error('Expected a comparable measurement range');
    }
    tests.push({ requested: quantity, roots: [quantity === 'pitch' ? 'specimen:line-fill' : 'specimen:ball-terminal'], range });
  }
  if (!tests.length && (q.samePart || q.partId !== undefined)) throw new Error('A part needs a predicate');
  return tests;
}

/** @param {any} row @param {any} claim @param {Vocabulary} vocab */
function consistent(row, claim, vocab, includePending = false) {
  const lastClaim = claim.history.at(-1);
  const value = includePending && pendingReading(lastClaim) ? lastClaim : accepted(claim.history);
  if (value?.state !== 'present' && value?.state !== 'absent') return false;
  return !row.claims.some((/** @type {any} */ other) => {
    if (other.partId !== claim.partId || other === claim) return false;
    if (value.state === 'present') return accepted(other.history)?.state === 'absent' && vocab.isA(claim.concept, other.concept);
    const last = other.history.at(-1);
    return last.review.status !== 'rejected' && (last.review.disputed || last.state === 'present') && vocab.isA(other.concept, claim.concept);
  });
}

/** @param {any} reading @param {any} locator @param {Range} range */
function measured(reading, locator, range) {
  const m = reading.measurement;
  if (m?.unit !== range.unit || reading.method !== range.method || reading.methodVersion !== range.methodVersion
    || (range.faceIndex !== undefined && range.faceIndex !== locator.faceIndex)
    || (range.panelId !== undefined && range.panelId !== locator.panelId)
    || (range.recordDigest !== undefined && range.recordDigest !== locator.recordDigest)
    || (range.digest !== undefined && range.digest !== (locator.imageHash ?? locator.fileDigest))) return;
  const value = range.quantity === 'pitch' ? m.pitch : m.diameter / m.stroke;
  return Number.isFinite(value) && value >= range.min && value <= range.max ? value : undefined;
}

/** @param {string} a @param {string} b */
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
/** @param {Match} a @param {Match} b */
function rank(a, b) {
  const score = (a.pending ?? 0) - (b.pending ?? 0) || a.indirect - b.indirect || a.distance - b.distance;
  if (score) return score;
  for (const [i, c] of a.citations.entries()) {
    const diff = order(c.occurrenceId, b.citations[i].occurrenceId);
    if (diff) return diff;
  }
  return 0;
}

/** @param {Choice} a @param {Choice} b */
function stable(a, b) {
  return order(a.witness.partId ?? '', b.witness.partId ?? '') || order(a.witness.concept, b.witness.concept);
}

/** @param {any} row @param {any[]} claims @param {Predicate} test @param {Vocabulary} vocab */
function candidates(row, claims, test, vocab) {
  const { requested, roots, negative, range, position } = test;
  /** @type {Choice[]} */
  const choices = [];
  for (const { concept, partId, history } of claims) {
    const last = history.at(-1);
    const { state, revision } = last;
    const exact = roots.includes(concept);
    if (negative ? state !== 'absent' || !exact : state !== 'present' || !roots.some(root => vocab.isA(concept, root))) continue;
    if (position && !atPosition(row, partId, position)) continue;
    const value = range && measured(last, row.locator, range);
    if (range && value === undefined) continue;
    const witness = { requested, concept, partId, revision, state, ...(range ? { value } : {}), ...(position ? { position } : {}) };
    choices.push({ witness, indirect: Number(!exact), distance: range?.target === undefined ? 0 : Math.abs(value - range.target), pending: pendingReading(last) });
  }
  return choices;
}

/**
 * @param {any} row @param {Subject} subject @param {Predicate[]} tests
 * @param {Query} q @param {Vocabulary} vocab @param {Scope} [scope]
 */
function proof(row, subject, tests, q, vocab, scope, includePending = false) {
  const claims = tests.length ? row.claims.filter((/** @type {any} */ c) =>
    (c.partId !== null || !scope || scope === 'sameOccurrence') && consistent(row, c, vocab, includePending)) : [];
  const lists = tests.map(test => candidates(row, claims, test, vocab));
  if (scope) {
    const selected = bindWitnesses(lists.map(list => list.sort(stable)), scope);
    return selected ? makeMatch(selected) : undefined;
  }
  // Legacy structured filters can have more than two predicates and numeric ranges.
  for (const list of lists) list.sort((a, b) => a.indirect - b.indirect || a.distance - b.distance || stable(a, b));
  const parts = q.partId !== undefined ? [q.partId] : q.samePart ? row.parts.map((/** @type {any} */ p) => p.id).sort() : [undefined];
  /** @type {Match[]} */
  const proofs = [];
  for (const part of parts) {
    const selected = lists.flatMap(list => list.filter(c => part === undefined || c.witness.partId === part).slice(0, 1));
    if (selected.length === tests.length) proofs.push(makeMatch(selected));
  }
  return proofs.sort(rank)[0];

  /** @param {Choice[]} tuple @returns {Match} */
  function makeMatch(tuple) {
    const witnesses = tuple.map(c => c.witness);
    const identity = row.identity.at(-1);
    const citation = { occurrenceId: row.id, identityRevision: identity.revision, sourceId: row.sourceId, subject, witnesses };
    return { family: row.instance.familyId, citations: [citation],
      pending: Number(pendingReading(identity) || tuple.some(c => c.pending)),
      indirect: tuple.reduce((n, c) => n + c.indirect, 0), distance: tuple.reduce((n, c) => n + c.distance, 0) };
  }
}

// The v1 adapter alone knows about character labels and pinned font locators.
// Inventory mappings do not enter this path. No labelled sequence exists in v1.
/** @param {any} row @returns {Subject[]} */
function subjectsOf(row, includePending = false) {
  if (row.schema !== OBSERVATION_SCHEMA) throw new Error('Unsupported observation schema');
  const last = row.identity.at(-1);
  const value = includePending && pendingReading(last) ? last.character : accepted(row.identity)?.character;
  if (!value) return [];
  const { kind, fileDigest, faceIndex, glyphId } = row.locator;
  const { axes } = row.instance;
  /** @type {Subject[]} */
  const subjects = [{ kind: 'scalar', value }];
  if (kind === 'font' && axes !== null) subjects.push({ kind: 'glyph', fileDigest, faceIndex, glyphId, axes });
  return subjects;
}

/** @param {any} row */
function instanceKey({ sourceId, release, instance, locator }) {
  if (!release || Object.values(instance).includes(null)) return null;
  const face = locator.kind === 'font' ? [locator.fileDigest, locator.faceIndex] : null;
  return canonicalJSON([sourceId, release, instance, face]);
}

/** @param {Match[]} tuple @returns {Match} */
function combine(tuple) {
  return { family: tuple[0].family, citations: tuple.flatMap(m => m.citations),
    pending: tuple.reduce((n, m) => n + (m.pending ?? 0), 0),
    indirect: tuple.reduce((n, m) => n + m.indirect, 0), distance: tuple.reduce((n, m) => n + m.distance, 0) };
}

/** @param {Map<string, Match[]>[]} buckets */
function intersect(buckets, distinct = false) {
  const matches = [];
  for (const key of buckets[0].keys()) {
    if (!buckets.every(bucket => bucket.has(key))) continue;
    const lists = buckets.map(bucket => (bucket.get(key) ?? []).sort(rank));
    if (!distinct) {
      matches.push(combine(lists.map(list => list[0])));
      continue;
    }
    // A scalar and a scoped glyph may identify the very same occurrence.
    // For n subjects at most n-1 better choices can already be occupied.
    /** @type {Match[][]} */
    let tuples = [[]];
    for (const list of lists) {
      tuples = tuples.flatMap(tuple => list.slice(0, lists.length)
        .filter(m => tuple.every(other => other.citations[0].occurrenceId !== m.citations[0].occurrenceId))
        .map(m => [...tuple, m]));
    }
    if (tuples.length) matches.push(tuples.map(combine).sort(rank)[0]);
  }
  return matches;
}

/** @param {Match[]} matches */
function diversify(matches) {
  const seen = new Set();
  /** @type {Match[]} */
  const first = [];
  /** @type {Match[]} */
  const repeats = [];
  for (const m of matches.sort(rank)) {
    (m.family && seen.has(m.family) ? repeats : first).push(m);
    seen.add(m.family);
  }
  return [...first, ...repeats];
}

/**
 * Internal, after observation and request validation. All filters apply to every
 * requested subject. Find interleaves subject lists. Compare joins before limiting.
 * @param {any[]} rows @param {Query} query @param {Vocabulary} vocab
 */
export function searchObservations(rows, query, vocab) {
  const tests = predicates(query, vocab);
  const { subjects, intent, limit = 3 } = query;
  const buckets = indexMatches(rows, query, tests, vocab);
  const missing = subjects.filter((_, i) => !buckets[i].size);
  const lists = intent === 'compare' ? [diversify(intersect(buckets))] : buckets.map(b => diversify([...b.values()].flat()));
  const total = lists.reduce((n, list) => n + list.length, 0);
  const count = Math.min(total, limit, 10);
  const matches = [];
  for (let i = 0; matches.length < count; i++) {
    for (const list of lists) if (list[i] && matches.length < count) matches.push(list[i]);
  }
  const diagnostics = total ? [] : [intent === 'compare' ? 'no-shared-instance' : 'no-confirmed-match'];
  return { matches: matches.map(m => m.citations), missing, omitted: total - count, diagnostics };
}

/** @param {any[]} rows @param {Query} query @param {Predicate[]} tests @param {Vocabulary} vocab @param {Scope} [scope] */
function indexMatches(rows, query, tests, vocab, scope, includePending = false) {
  const { subjects, intent, instance = {}, sourceId, release } = query;
  /** @type {Map<string, Map<string, Match[]>>} */
  const index = new Map(subjects.map(subject => [canonicalJSON(subject), new Map()]));
  for (const row of rows) {
    if ((sourceId !== undefined && row.sourceId !== sourceId) || (release !== undefined && row.release !== release)) continue;
    if (Object.entries(instance).some(([k, v]) => v === null || !Object.hasOwn(row.instance, k) || canonicalJSON(row.instance[k]) !== canonicalJSON(v))) continue;
    for (const subject of subjectsOf(row, includePending)) {
      const bucket = index.get(canonicalJSON(subject));
      if (!bucket) continue;
      const match = proof(row, subject, tests, query, vocab, scope, includePending);
      if (!match) continue;
      const key = intent === 'compare' ? instanceKey(row) : row.id;
      if (key === null) continue;
      if (!bucket.has(key)) bucket.set(key, []);
      bucket.get(key)?.push(match);
    }
  }
  const buckets = [...index.values()];
  return buckets;
}

/**
 * Internal projection for compact paging. Keep every eligible complete group
 * until the caller has applied the count and byte ceilings.
 * @param {any[]} rows @param {unknown} request @param {Vocabulary} vocab @param {string} mode
 */
export function searchBoundObservations(rows, request, vocab, mode) {
  const query = compileReferencePredicates(request, vocab, mode);
  const { subjects, intent, tests, scope, includePending } = query;
  const buckets = indexMatches(rows, query, tests, vocab, scope, includePending);
  const missing = subjects.filter((_, i) => ![...buckets[i].values()].some(list => list.some(m => !m.pending)));
  const groups = intent === 'compare' ? intersect(buckets, true) : [...buckets[0].values()].flat();
  const confirmed = diversify(groups.filter(g => !g.pending)).map(g => g.citations);
  const proposals = diversify(groups.filter(g => g.pending)).map(g => g.citations);
  const unsupported = subjects.some(s => s.kind === 'sequence' || (s.kind === 'scalar' && !/^[0-9]$/.test(s.value)));
  const diagnostics = confirmed.length ? [] : [intent === 'compare' ? 'no-shared-instance' : 'no-confirmed-match'];
  return { confirmed, proposals, missing, unresolved: unsupported ? ['unsupported-subject'] : [], diagnostics };
}
