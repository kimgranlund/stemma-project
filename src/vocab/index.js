// The vocabulary as runtime data. Each scheme is a JSON module (SKOS-style
// concept records). From them this module builds, in memory:
//   - the term resolver: every pref, alt and hidden label to one concept id
//   - enums: a scheme's notations, used as tool parameter enums
//   - the taxonomy: broader / narrower and branch membership
//   - the glossary the agent loads into its context
// A term is defined in exactly one place: these files.
//
// Ids. A concept's stored id is `scheme:kebab-id` (property:advance-width); its
// `code` is the camelCase name code uses (advanceWidth). Graph links in the
// files (broader, related, relations.to) use stored ids. Inside this module and
// for every caller, a concept is keyed by its code name and carries the stored id
// as `uid`; get, isA, branch and describe accept either spelling.

import model from './schemes/model.json' with { type: 'json' };
import nodeType from './schemes/nodeType.json' with { type: 'json' };
import segmentType from './schemes/segmentType.json' with { type: 'json' };
import layerKind from './schemes/layerKind.json' with { type: 'json' };
import glyphCategory from './schemes/glyphCategory.json' with { type: 'json' };
import caseScheme from './schemes/case.json' with { type: 'json' };
import contour from './schemes/contour.json' with { type: 'json' };
import geometricDetail from './schemes/geometricDetail.json' with { type: 'json' };
import anatomy from './schemes/anatomy.json' with { type: 'json' };
import treatment from './schemes/treatment.json' with { type: 'json' };
import property from './schemes/property.json' with { type: 'json' };
import unit from './schemes/unit.json' with { type: 'json' };
import operation from './schemes/operation.json' with { type: 'json' };
import check from './schemes/check.json' with { type: 'json' };
import vague from './schemes/vague.json' with { type: 'json' };

/** The scheme files as stored: concept ids are `scheme:kebab-id`, with a camelCase `code`. */
export const files = [
  model, nodeType, segmentType, layerKind, glyphCategory, caseScheme, contour,
  geometricDetail, anatomy, treatment, property, unit, operation, check, vague,
];

/** Normalise a label for lookup: lower case, unify dashes and spaces, drop trailing punctuation. */
export function normalizeLabel(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[‐-―_-]+/g, ' ').replace(/[^\p{L}\p{N}° ]+/gu, '').replace(/\s+/g, ' ').trim();
}

function singular(s) {
  if (s.endsWith('ies')) return s.slice(0, -3) + 'y';
  if (s.endsWith('es') && /(ch|sh|x|s)es$/.test(s)) return s.slice(0, -2);
  if (s.endsWith('s') && !s.endsWith('ss')) return s.slice(0, -1);
  return s;
}

// How a label reached a concept. Lower ranks win when a word has several senses.
const RANK = { id: 0, pref: 1, alt: 2, hidden: 3 };
const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'and', 'or', 'with', 'for', 'by', 'from', 'please', 'me', 'my', 'it', 'its']);

/** The fields an agent plans calls with, in one compact clause for the glossary. */
function structured(c) {
  const parts = [];
  if (c.status) parts.push(`status ${c.status}`);
  if (c.unit && c.scheme === 'property') parts.push(`unit ${c.unit}${c.values ? ` (${c.values.join(' | ')})` : ''}`);
  if (c.of?.length && c.scheme === 'property') parts.push(`of ${c.of.join(', ')}`);
  if (c.test) parts.push(`test [${c.test}]`);
  if (c.default && typeof c.default === 'object') {
    const d = c.default;
    parts.push(`default ${d.property ?? ''}${d.op ?? ''}${typeof d.value === 'string' ? d.value : d.value}${d.unit ? ' ' + d.unit : ''}${d.setting ? ` (setting ${d.setting})` : ''}`.replace('default  ', 'default '));
  }
  if (c.appliesTo?.length) parts.push(`applies to ${c.appliesTo.join(', ')}`);
  if (c.params) parts.push(`params ${Object.entries(c.params).map(([k, v]) => `${k}=${v.default}`).join(', ')}`);
  return parts.length ? ` [${parts.join('; ')}]` : '';
}

/** `nodeType` -> `node-type`: the kebab spelling used in stored ids. */
export const kebab = (s) => String(s).replace(/(?<=[a-z0-9])(?=[A-Z])/g, '-').toLowerCase();

/** The stored id a scheme and code name make: uidOf('property', 'advanceWidth') is 'property:advance-width'. */
export const uidOf = (schemeId, code) => `${kebab(schemeId)}:${kebab(code)}`;

/** Concept records whose stored id is not `scheme:kebab-id` made from their scheme and camelCase code. */
export function idProblems(schemeFiles) {
  const out = [];
  const uids = new Set(), codes = new Set(), seen = new Map();
  for (const s of schemeFiles) for (const c of s.concepts) { uids.add(c.id); if (c.code) codes.add(c.code); }
  for (const s of schemeFiles) for (const c of s.concepts) {
    if (!/^[a-z][A-Za-z0-9]*$/.test(c.code ?? '')) { out.push(`${s.id}/${c.id}: code must be a camelCase name`); continue; }
    if (c.id !== uidOf(s.id, c.code)) out.push(`${s.id}/${c.code}: id ${c.id} should be ${uidOf(s.id, c.code)}`);
    // Two code names may not share a stored id (aBc and aBC both make a-bc).
    if (seen.has(c.id)) out.push(`${s.id}/${c.code}: id ${c.id} is also ${seen.get(c.id)}'s`);
    seen.set(c.id, c.code);
    // Graph links name stored ids; fields code reads name code names.
    const links = [...(c.broader ?? []), ...(c.related ?? []), ...(c.narrower ?? []), ...(c.relations ?? []).map((r) => r.to)];
    for (const l of links) if (!uids.has(l) && codes.has(l)) out.push(`${s.id}/${c.code}: link ${l} is a code name; write ${[...seen].find(([, v]) => v === l)?.[0] ?? 'its stored id'}`);
    for (const k of ['of', 'appliesTo']) for (const v of c[k] ?? []) if (uids.has(v)) out.push(`${s.id}/${c.code}: ${k} ${v} is a stored id; code reads this field, so write the code name`);
    for (const v of [c.unit, c.default?.property]) if (v && uids.has(v)) out.push(`${s.id}/${c.code}: ${v} is a stored id; code reads this field, so write the code name`);
  }
  return out;
}

/**
 * Key each concept by its code name, keep its stored id as `uid`, and turn graph
 * links into code names. Records without `code` (older files, test inputs) pass
 * through with their id as the code name.
 */
function normalizeSchemes(schemeList) {
  const codeOf = new Map();
  for (const s of schemeList) for (const c of s.concepts) if (c.code) codeOf.set(c.id, c.code);
  const link = (x) => codeOf.get(x) ?? x;
  return schemeList.map((s) => ({
    ...s,
    concepts: s.concepts.map((c) => {
      if (!c.code && !codeOf.size) return c;
      const { code, ...rest } = c;
      const out = { ...rest, id: code ?? c.id, uid: code ? c.id : uidOf(s.id, c.id) };
      for (const k of ['broader', 'related', 'narrower']) if (c[k]) out[k] = c[k].map(link);
      if (c.relations) out.relations = c.relations.map((r) => ({ ...r, to: link(r.to) }));
      return out;
    }),
  }));
}

/** Build a vocabulary object from scheme records. Exported so tests and the validator can build from other inputs. */
export function buildVocabulary(rawSchemes) {
  const schemeList = normalizeSchemes(rawSchemes);
  const concepts = new Map();
  const byUid = new Map(); // stored id -> code name
  const schemeOf = new Map(schemeList.map((x) => [kebab(x.id), x.id])); // node-type -> nodeType
  /** Either spelling of a concept to its code name. */
  const key = (x) => (concepts.has(x) ? x : byUid.get(x) ?? x);
  // normalised label -> senses [{ id, scheme, via }]. A word may have one sense per scheme:
  // "serif" is the serif treatment (by id) and the serif anatomy part (by label).
  const labels = new Map();
  const collisions = [];
  for (const scheme of schemeList) {
    for (const c of scheme.concepts) {
      if (concepts.has(c.id)) collisions.push({ kind: 'duplicateId', id: c.id, schemes: [concepts.get(c.id).scheme, scheme.id] });
      concepts.set(c.id, { broader: [], related: [], altLabel: [], hiddenLabel: [], ...c, scheme: scheme.id });
      if (c.uid) byUid.set(c.uid, c.id);
    }
  }
  const addLabel = (label, c, via) => {
    const key = normalizeLabel(label);
    if (!key) return;
    if (!labels.has(key)) labels.set(key, []);
    const senses = labels.get(key);
    const same = senses.find((x) => x.id === c.id);
    if (same) { if (RANK[via] < RANK[same.via]) same.via = via; return; }
    // Within one scheme a word has one meaning; across schemes it may have several.
    const clash = senses.find((x) => x.scheme === c.scheme && x.via !== 'id' && via !== 'id');
    if (clash) collisions.push({ kind: 'duplicateLabel', label, ids: [clash.id, c.id], scheme: c.scheme, labelKind: via });
    senses.push({ id: c.id, scheme: c.scheme, via });
  };
  for (const c of concepts.values()) {
    addLabel(c.id, c, 'id'); // ids always resolve to themselves, ahead of any label
    addLabel(c.prefLabel, c, 'pref');
    for (const l of c.altLabel) addLabel(l, c, 'alt');
    for (const l of c.hiddenLabel) addLabel(l, c, 'hidden');
  }

  const narrower = new Map();
  for (const c of concepts.values()) for (const b of c.broader) {
    if (!narrower.has(b)) narrower.set(b, []);
    narrower.get(b).push(c.id);
  }

  const unknown = [];
  const ambiguous = [];

  const isA = (id, ancestor) => {
    id = key(id); ancestor = key(ancestor);
    const seen = new Set();
    const up = (x) => {
      if (x === ancestor) return true;
      if (seen.has(x)) return false;
      seen.add(x);
      return (concepts.get(x)?.broader ?? []).some(up);
    };
    return up(id);
  };

  /** The senses stored under a key, trying the word as given, then singular forms. */
  const lookup = (key) => labels.get(key) ?? labels.get(singular(key)) ?? labels.get(key.split(' ').map(singular).join(' ')) ?? [];

  /**
   * Rank the senses of a word. `expect` narrows them: a scheme id, a concept id
   * (its branch), or a list of either in order of preference.
   */
  const rankSenses = (term, expect) => {
    const exact = byUid.get(term);
    let senses = exact ? [{ id: exact, scheme: concepts.get(exact).scheme, via: 'id' }] : lookup(normalizeLabel(term));
    const wants = expect == null ? null : [expect].flat().map((w) => schemeOf.get(w) ?? key(w));
    const fit = (s) => wants.findIndex((w) => s.scheme === w || isA(s.id, w));
    if (wants) senses = senses.filter((s) => fit(s) >= 0);
    return senses
      .map((s) => ({ ...s, rank: RANK[s.via], pref: wants ? fit(s) : 0, prefLabel: concepts.get(s.id).prefLabel }))
      .sort((a, b) => a.rank - b.rank || a.pref - b.pref);
  };

  const vocab = {
    concepts,
    collisions,
    unknown,
    ambiguous,
    get: (id) => concepts.get(key(id)) ?? null,

    /** The stored id of a concept named either way, or null. */
    uid: (id) => concepts.get(key(id))?.uid ?? null,

    /** The code name of a concept named either way, or null. */
    code: (id) => (concepts.has(key(id)) ? key(id) : null),

    /**
     * Resolve a word or phrase to a concept id, or null. Unknown words are queued
     * for review; a word with two equally good senses is never guessed: it returns
     * null and is recorded in `ambiguous`, and `senses()` lists the candidates.
     * opts.expect picks the sense: resolve('serif', { expect: 'anatomy' }).
     * @param {string} term
     * @param {{ log?: boolean, expect?: string }} [opts]
     */
    resolve(term, { log = true, expect } = {}) {
      const ranked = rankSenses(term, expect);
      if (!ranked.length) {
        if (log && expect == null && !unknown.includes(term)) unknown.push(term);
        return null;
      }
      const [best, next] = ranked;
      if (next && next.rank === best.rank && next.pref === best.pref) {
        if (log && !ambiguous.some((a) => a.term === term)) ambiguous.push({ term, candidates: ranked.map((s) => s.id) });
        return null;
      }
      return best.id;
    },

    /** Every sense of a word, best first: [{ id, scheme, via, prefLabel }]. */
    senses(term, { expect } = {}) {
      return rankSenses(term, expect).map(({ id, scheme, via, prefLabel }) => ({ id, scheme, via, prefLabel }));
    },

    /**
     * Find the known terms in a sentence, longest phrase first: "add ink-bleed wells
     * to sharp inside corners" -> inkTrap, sharp, concaveCorner. Words that match
     * nothing come back in `leftover` (common function words are dropped).
     */
    scan(text, { expect, maxWords = 5 } = {}) {
      const words = String(text).split(/\s+/).map(normalizeLabel).filter(Boolean);
      const terms = [], leftover = [];
      for (let i = 0; i < words.length;) {
        let hit = null;
        for (let k = Math.min(maxWords, words.length - i); k >= 1 && !hit; k--) {
          const phrase = words.slice(i, i + k).join(' ');
          if (k === 1 && STOP.has(phrase)) break;
          const ranked = rankSenses(phrase, expect);
          if (!ranked.length) continue;
          const tie = ranked[1] && ranked[1].rank === ranked[0].rank && ranked[1].pref === ranked[0].pref;
          hit = { text: phrase, id: tie ? null : ranked[0].id, scheme: tie ? null : ranked[0].scheme, start: i, end: i + k };
          if (tie) hit.candidates = ranked.map((s) => s.id);
        }
        if (hit) { terms.push(hit); i = hit.end; continue; }
        if (!STOP.has(words[i])) leftover.push(words[i]);
        i++;
      }
      return { terms, leftover };
    },

    /** The structured record an agent needs to plan a call: labels, definition and every declared field. */
    describe(id) {
      id = key(id);
      const c = concepts.get(id);
      if (!c) return null;
      const out = { id, uid: c.uid, scheme: c.scheme };
      for (const k of ['prefLabel', 'altLabel', 'notation', 'definition', 'scopeNote', 'excludes', 'broader', 'appliesTo', 'params', 'test', 'default', 'override', 'unit', 'values', 'of', 'stored', 'status', 'kb']) {
        const v = c[k];
        if (v == null || (Array.isArray(v) && !v.length)) continue;
        out[k] = v;
      }
      const n = narrower.get(id);
      if (n?.length) out.narrower = n;
      return out;
    },

    /** Every concept in the branch under id, including id. */
    branch(id) {
      id = key(id);
      const out = [];
      const walk = (x) => { out.push(x); for (const n of narrower.get(x) ?? []) walk(n); };
      walk(id);
      return out;
    },

    /** Is `id` the concept `ancestor` or under it? */
    isA,

    /** The enum values of a scheme: notation where given, else id. */
    enumOf(schemeId) {
      const s = schemeList.find((x) => x.id === schemeId || kebab(x.id) === schemeId);
      if (!s) throw new Error(`No scheme ${schemeId}`);
      return s.concepts.map((c) => c.notation ?? c.id);
    },

    /** Concept for an enum value within a scheme. */
    conceptForNotation(schemeId, value) {
      const s = schemeList.find((x) => x.id === schemeId || kebab(x.id) === schemeId);
      return s?.concepts.find((c) => (c.notation ?? c.id) === value) ?? null;
    },

    /** Compact glossary for the agent's context: one line per concept. */
    glossary({ schemes: only } = {}) {
      const lines = [];
      for (const s of schemeList) {
        if (only && !only.includes(s.id)) continue;
        lines.push(`## ${s.prefLabel}`);
        for (const c of s.concepts) {
          const alts = c.altLabel?.length ? ` (also: ${c.altLabel.join(', ')})` : '';
          const ex = c.excludes ? ` Not: ${c.excludes}.` : '';
          const note = c.scopeNote ? ` ${c.scopeNote}` : '';
          lines.push(`- ${c.id}: ${c.prefLabel}${alts}. ${c.definition ?? ''}${note}${ex}${structured(c)}`.replace(/\.\./g, '.'));
        }
      }
      return lines.join('\n');
    },

    schemes: schemeList,
  };
  return vocab;
}

export const vocab = buildVocabulary(files);

/** The schemes as code reads them: each concept keyed by its code name, with its stored id as `uid`. */
export const schemes = vocab.schemes;
