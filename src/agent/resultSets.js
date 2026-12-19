// Named result sets ($c1, $c2...) from find, held by stable id.
//
// find returns addresses that print glyph and master names (n/Bold/p1/n4),
// because that is what people and the model read. A set keeps each match as
// { glyphId, masterId, rest } instead, and prints addresses again from the
// font as it is now, so a set made before renameGlyph still points at the
// same points after it. A match whose glyph has since been deleted drops out,
// and the set reports how many did (missing). So does a match whose layer's
// point ids were renamed since (renamePoints, #65): its id now names another point.
//
// The interface is a Map's (get, set, has, keys, clear, size, entries), so code
// that reads set.ids sees current addresses without knowing about ids. glyphIds
// and idsOfGlyph read a set one glyph at a time, so a list of a font-wide find
// redraws the glyph an edit changed and not all of them.

import { parseAddress, formatAddress, masterById } from '../core/model.js';
import { glyphIdOf, glyphNameOf } from '../core/ids.js';

/** The point-id renaming each layer of a glyph is at (one master's, or all of them), as one string. */
function epochOf(font, glyphId, masterId) {
  const g = glyphId ? font.glyphs[glyphNameOf(font, glyphId)] : null;
  if (!g) return '';
  const layers = masterId ? [g.layers[masterId]] : Object.values(g.layers);
  return layers.map((l) => l?.idEpoch ?? 0).join(',');
}

/** fontOf: () => the session's current font. */
export function createResultSets(fontOf) {
  const sets = new Map();
  /** @type {WeakMap<object, Map<string, any[]>>} */
  const grouped = new WeakMap();

  /** One address -> a ref by id. Addresses without a glyph or master keep what they have. */
  function toRef(addr) {
    const font = fontOf();
    const a = parseAddress(addr);
    const glyphId = a.glyph != null ? glyphIdOf(font, a.glyph) : null;
    const masterId = a.master != null && a.master !== '*' ? masterById(font, a.master)?.id ?? null : null;
    return {
      epoch: epochOf(font, glyphId, masterId),
      glyphId,
      glyph: glyphId ? null : a.glyph, // a glyph with no id yet keeps its name
      masterId,
      master: masterId ? null : a.master,
      path: a.path,
      id: a.id,
    };
  }

  /** A ref -> the address as it prints now, or null when its glyph is gone. */
  function toAddress(ref) {
    const font = fontOf();
    const glyph = ref.glyphId ? glyphNameOf(font, ref.glyphId) : ref.glyph;
    if (ref.glyphId && glyph == null) return null;
    if (ref.glyphId && ref.epoch !== epochOf(font, ref.glyphId, ref.masterId)) return null;
    const master = ref.masterId ? masterById(font, ref.masterId)?.name ?? ref.masterId : ref.master;
    return formatAddress(glyph, master, ref.path, ref.id);
  }

  function view(stored) {
    const ids = [];
    for (const ref of stored.refs) {
      const a = toAddress(ref);
      if (a != null) ids.push(a);
    }
    const missing = stored.refs.length - ids.length;
    const { refs, ...rest } = stored;
    return { ...rest, ids, ...(missing ? { missing } : {}) };
  }

  /** A set's refs by glyph id, sorted once: its refs never change. @param {any} stored @returns {Map<string, any[]>} */
  function refsByGlyph(stored) {
    let by = grouped.get(stored);
    if (!by) {
      by = new Map();
      for (const ref of stored.refs) if (ref.glyphId) { const list = by.get(ref.glyphId); if (list) list.push(ref); else by.set(ref.glyphId, [ref]); }
      grouped.set(stored, by);
    }
    return by;
  }

  return {
    /** The ids of the glyphs a set has matches in, in its order; a glyph since deleted stays. @param {string} handle @returns {string[]} */
    glyphIds(handle) { const stored = sets.get(handle); return stored ? [...refsByGlyph(stored).keys()] : []; },
    /** One glyph's addresses in a set, printed from the current font. @param {string} handle @param {string} glyphId @returns {string[]} */
    idsOfGlyph(handle, glyphId) {
      const stored = sets.get(handle);
      return (stored ? refsByGlyph(stored).get(glyphId) ?? [] : []).map(toAddress).filter((/** @type {string | null} */ a) => a != null);
    },
    /** Store a find result: { ids, count, ... }. */
    set(handle, result) {
      const { ids = [], ...rest } = result;
      sets.set(handle, { ...rest, refs: ids.map(toRef) });
      return this;
    },
    /** The set with ids printed from the current font, or undefined. */
    get(handle) {
      const stored = sets.get(handle);
      return stored ? view(stored) : undefined;
    },
    has: (handle) => sets.has(handle),
    keys: () => sets.keys(),
    delete: (handle) => sets.delete(handle),
    clear: () => sets.clear(),
    get size() { return sets.size; },
    *entries() { for (const [k, v] of sets) yield [k, view(v)]; },
    [Symbol.iterator]() { return this.entries(); },
  };
}
