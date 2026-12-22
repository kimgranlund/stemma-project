// Structured, read-only search and inspection (#796). One public session
// boundary validates every caller. Only the current session can resume a page.
import { interpretedEvidence, interpretPhrase } from './interpretLookup.js';
import { validate } from '../core/schema.js';
import { ulid } from '../core/ids.js';
import { checkReferenceSubject } from '../reference/index.js';
import { lookupSchema } from '../tools/lookupSchema.js';
import { searchReferences } from '../workers/jobs.js';
import { evidenceIndex, evidenceName, sameEvidence } from './evidenceProjection.js';
import { fitsLookup, lookupInspection, lookupGroup, lookupPreview, LookupError } from './lookupEvidence.js';

/** @typedef {ReturnType<typeof import('./numeralRegistry.js').createNumeralRegistry>} Registry */
/** @typedef {Parameters<Registry['observations']>[0]} Pin */

function invalid() {
  return new LookupError('Invalid lookupReference arguments. Describe lookupReference for the search, compare, inspect and interpret fields.');
}

/** @param {unknown} value */
function word(value) {
  return typeof value === 'string' && !!value.trim();
}

/** @param {any} record @param {string} fields */
function only(record, fields) {
  if (Object.keys(record).some(k => !fields.split(' ').includes(k))) throw invalid();
}

/** @param {any} input */
function queryOf(input) {
  const { action, characters, subjects, cursor, collection, ...filters } = input;
  if (['pin', 'occurrenceId', 'preview'].some(k => k in input)
    || !!characters === !!subjects || (cursor !== undefined && !word(cursor))) throw invalid();
  const targets = subjects ?? characters.map(value => ({ kind: 'scalar', value }));
  if (action === 'compare' && targets.length < 2) throw invalid();
  for (const target of targets) checkReferenceSubject(target);
  for (const key of ['sourceId', 'release', 'partId', 'collection']) {
    if (input[key] !== undefined && !word(input[key])) throw invalid();
  }
  for (const key of ['all', 'exclude', 'facets']) {
    if (filters[key] && !filters[key].every(word)) throw invalid();
  }
  if (filters.instance) {
    only(filters.instance, 'familyId styleId script form spacing alternate axes features');
    for (const [key, value] of Object.entries(filters.instance)) {
      if (key === 'axes' || key === 'features') {
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            Object.entries(value).some(([tag, n]) => !/^[ -~]{4}$/.test(tag) || !Number.isFinite(n))) throw invalid();
      } else if (!word(value)) throw invalid();
    }
  }
  if (filters.range) {
    const r = filters.range;
    only(r, 'quantity unit method methodVersion digest faceIndex recordDigest panelId min max target');
    if (!word(r.method) || !word(r.methodVersion)) throw invalid();
    for (const k of ['digest', 'recordDigest']) {
      if (k in r && !/^sha256:[0-9a-f]{64}$/.test(r[k])) throw invalid();
    }
    if (('panelId' in r && !word(r.panelId)) || ('faceIndex' in r && !Number.isSafeInteger(r.faceIndex))) throw invalid();
  }
  return { ...filters, intent: action === 'search' ? 'find' : 'compare', subjects: targets };
}

/** @param {Registry} registry @param {any} input */
function resolvePin(registry, input) {
  const { pins } = registry;
  if (!pins.length) throw new LookupError('No pinned reference collection. Open a project with an approved installed collection.');
  const inspect = input.action === 'inspect';
  if (inspect) {
    only(input, 'action pin occurrenceId preview snapshot');
    if (!input.pin || !word(input.occurrenceId)) throw invalid();
  }
  const pin = inspect ? pins.find(p => sameEvidence(p, input.pin))
    : !input.collection && pins.length === 1 ? pins[0] : pins.find(p => p.id === input.collection);
  if (!pin) throw new LookupError(inspect ? 'Stale collection pin. Repeat the search.'
    : 'Select one installed reference by collection id.');
  evidenceName(pin.id);
  return pin;
}

/** @param {any} shared the session's tools and API */
export function lookupTools(shared) {
  const pages = new Map();
  const evidence = interpretedEvidence(shared);

  /** @param {Registry} registry @param {any} input @param {Pin} pin @param {string} scope */
  async function search(registry, input, pin, scope) {
    let query;
    try { query = queryOf(input); } catch { throw invalid(); }
    const prior = pages.get(input.cursor);
    if (input.cursor) {
      pages.delete(input.cursor);
      if (!prior || prior.scope !== scope || !sameEvidence(prior.pin, pin) || !sameEvidence(prior.query, query)) {
        throw new LookupError('Stale reference cursor. Repeat the search without a cursor.');
      }
    }
    const result = await searchReferences(shared.s.pool, registry, pin, { ...query, limit: 10 });
    registry.assertCursor(scope);
    const rows = registry.observations(pin), index = evidenceIndex(rows);
    const start = prior?.next ?? 0, matches = [];
    const { missing, diagnostics } = result;
    const token = ulid();
    let answer;
    for (let i = start; i <= result.matches.length; i++) {
      const more = result.matches.length - i;
      const page = { pin, matches: matches.slice(), missing, diagnostics, omitted: result.omitted + more,
        ...(more ? { cursor: token } : {}) };
      if (!fitsLookup(page)) break;
      answer = page;
      if (!more || matches.length >= (input.limit ?? 3)) break;
      matches.push(lookupGroup(result.matches[i], rows, index));
    }
    if (!answer || (answer.cursor && !answer.matches.length)) {
      throw new LookupError('A complete reference group exceeds 4096 bytes. Narrow the search.');
    }
    if (answer.cursor) {
      if (pages.size >= 16) pages.delete(pages.keys().next().value);
      pages.set(token, { pin, scope, query, next: start + answer.matches.length });
    }
    return answer;
  }

  /** @param {unknown} value */
  async function lookupReference(value) {
    try {
      if (validate(lookupSchema, value).length) throw invalid();
      const input = /** @type {any} */ (structuredClone(value));
      const interpret = input.action === 'interpret';
      let request;
      if (interpret) {
        only(input, 'action phrase cursor');
        const result = interpretPhrase(input.phrase);
        request = result.request;
        if (!['find', 'compare'].includes(request.intent)) {
          if ('cursor' in input) throw invalid();
          return result;
        }
        if ('cursor' in input && !word(input.cursor)) throw invalid();
      } else if ('phrase' in input || ('snapshot' in input && input.action !== 'inspect')) throw invalid();
      const registry = /** @type {Registry} */ (shared.api.numerals);
      const scope = registry.cursorScope;
      const pin = resolvePin(registry, input);
      if (interpret) {
        const result = await evidence(registry, pin).page(request, { phrase: input.phrase, cursor: input.cursor });
        if ('diagnostic' in result) throw new LookupError(result.diagnostic.code + '. ' + result.diagnostic.next);
        return result;
      }
      if (input.action !== 'inspect') return await search(registry, input, pin, scope);
      const bound = input.snapshot && evidence(registry, pin);
      const row = bound ? bound.inspect(input.snapshot, input.occurrenceId).occurrence
        : registry.observations(pin).find(item => item.id === input.occurrenceId);
      if (!row) throw new LookupError('Unknown or stale occurrence. Repeat the search.');
      const toolContent = lookupInspection(pin, row);
      if (!input.preview) return toolContent;
      const image = await lookupPreview(registry, pin, row.id, scope);
      if (bound) bound.inspect(input.snapshot, row.id);
      return { toolContent, toolImages: [image] };
    } catch (error) {
      if (error instanceof LookupError) throw error;
      // Validation, approval and worker errors may name untrusted fields or storage.
      throw new LookupError('Check reference filters and current collection approval. Reopen the exact installed pin and retry stale searches.');
    }
  }
  return { lookupReference };
}
