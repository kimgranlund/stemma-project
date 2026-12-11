// The vocabulary as runtime data. Each scheme is a JSON module (SKOS-style
// concept records). From them this module builds, in memory:
//   - the term resolver: every pref, alt and hidden label to one concept id
//   - enums: a scheme's notations, used as tool parameter enums
//   - the taxonomy: broader / narrower and branch membership
//   - the glossary the agent loads into its context
// A term is defined in exactly one place: these files.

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

export const schemes = [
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

/** Build a vocabulary object from scheme records. Exported so tests and the validator can build from other inputs. */
export function buildVocabulary(schemeList) {
  const concepts = new Map();
  const labels = new Map(); // normalised label -> concept id
  const collisions = [];
  for (const scheme of schemeList) {
    for (const c of scheme.concepts) {
      if (concepts.has(c.id)) collisions.push({ kind: 'duplicateId', id: c.id, schemes: [concepts.get(c.id).scheme, scheme.id] });
      concepts.set(c.id, { broader: [], related: [], altLabel: [], hiddenLabel: [], ...c, scheme: scheme.id });
    }
  }
  const addLabel = (label, id, kind) => {
    const key = normalizeLabel(label);
    if (!key) return;
    const prev = labels.get(key);
    if (prev && prev !== id) collisions.push({ kind: 'duplicateLabel', label, ids: [prev, id], labelKind: kind });
    else labels.set(key, id);
  };
  for (const c of concepts.values()) {
    addLabel(c.prefLabel, c.id, 'pref');
    for (const l of c.altLabel) addLabel(l, c.id, 'alt');
    for (const l of c.hiddenLabel) addLabel(l, c.id, 'hidden');
  }
  // Ids resolve to themselves too (camelCase ids are what tools and code use).
  for (const id of concepts.keys()) if (!labels.has(normalizeLabel(id))) labels.set(normalizeLabel(id), id);

  const narrower = new Map();
  for (const c of concepts.values()) for (const b of c.broader) {
    if (!narrower.has(b)) narrower.set(b, []);
    narrower.get(b).push(c.id);
  }

  const unknown = [];

  const vocab = {
    concepts,
    collisions,
    unknown,
    get: (id) => concepts.get(id) ?? null,

    /** Resolve a word or phrase to a concept id, or null (and queue it for review). */
    resolve(term, { log = true } = {}) {
      const key = normalizeLabel(term);
      const hit = labels.get(key) ?? labels.get(singular(key)) ?? labels.get(key.split(' ').map(singular).join(' '));
      if (hit) return hit;
      if (log && !unknown.includes(term)) unknown.push(term);
      return null;
    },

    /** Every concept in the branch under id, including id. */
    branch(id) {
      const out = [];
      const walk = (x) => { out.push(x); for (const n of narrower.get(x) ?? []) walk(n); };
      walk(id);
      return out;
    },

    /** Is `id` the concept `ancestor` or under it? */
    isA(id, ancestor) {
      const seen = new Set();
      const up = (x) => {
        if (x === ancestor) return true;
        if (seen.has(x)) return false;
        seen.add(x);
        return (concepts.get(x)?.broader ?? []).some(up);
      };
      return up(id);
    },

    /** The enum values of a scheme: notation where given, else id. */
    enumOf(schemeId) {
      const s = schemeList.find((x) => x.id === schemeId);
      if (!s) throw new Error(`No scheme ${schemeId}`);
      return s.concepts.map((c) => c.notation ?? c.id);
    },

    /** Concept for an enum value within a scheme. */
    conceptForNotation(schemeId, value) {
      const s = schemeList.find((x) => x.id === schemeId);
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
          lines.push(`- ${c.id}: ${c.prefLabel}${alts}. ${c.definition ?? ''}${note}${ex}`.replace(/\.\./g, '.'));
        }
      }
      return lines.join('\n');
    },

    schemes: schemeList,
  };
  return vocab;
}

export const vocab = buildVocabulary(schemes);
