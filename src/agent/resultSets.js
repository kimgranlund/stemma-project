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
// that reads set.ids sees current addresses without knowing about ids. matches
// gives a set by stable ids and one glyph at a time, so a list of a font-wide
// find redraws the glyph an edit changed and not all of them.

import { parseAddress, formatAddress, masterById, layerInView, splitTarget, INK_PATH } from '../core/model.js';
import { glyphIdOf, glyphNameOf } from '../core/ids.js';

/** The point-id renaming each layer of a glyph is at (the layer a target names, or every master's), as one string. */
function epochOf(font, glyphId, target) {
  const g = glyphId ? font.glyphs[glyphNameOf(font, glyphId)] : null;
  if (!g) return '';
  const layers = target ? [layerInView(g, target)] : Object.values(g.layers);
  return layers.map((l) => l?.idEpoch ?? 0).join(',');
}

/** fontOf: () => the session's current font. */
export function createResultSets(fontOf) {
  const sets = new Map();

  /** One address -> a ref by id. Addresses without a glyph or master keep what they have. */
  function toRef(addr) {
    const font = fontOf();
    const a = parseAddress(addr);
    const glyphId = a.glyph != null ? glyphIdOf(font, a.glyph) : null;
    // A whole master name first, since a name may hold a '~'; else a master and its sub-layer (Light~i1).
    let masterId = null, sub = null;
    if (a.master != null && a.master !== '*') {
      masterId = masterById(font, a.master)?.id ?? null;
      if (!masterId) { const [name, sid] = splitTarget(a.master); masterId = sid ? masterById(font, name)?.id ?? null : null; if (masterId) sub = sid; }
    }
    const target = masterId && sub ? `${masterId}~${sub}` : masterId;
    return {
      epoch: epochOf(font, glyphId, target),
      glyphId,
      glyph: glyphId ? null : a.glyph, // a glyph with no id yet keeps its name
      masterId,
      sub,
      target,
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
    if (ref.glyphId && ref.epoch !== epochOf(font, ref.glyphId, ref.target)) return null;
    const name = ref.masterId ? masterById(font, ref.masterId)?.name ?? ref.masterId : ref.master;
    return formatAddress(glyph, ref.sub ? `${name}~${ref.sub}` : name, ref.path, ref.id);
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

  /** Counts the times the sets were cleared (another font was opened), so a list made before knows it is over. */
  let opened = 0;

  return {
    /**
     * A set's matches by stable ids, or null: the glyphs it has matches in, in its order, and each one's matches whose ids
     * still name what they named (target: the layer; ink: a junction of the ink outline). They stay this find's when its
     * handle is given to another; current() is false once another font is open.
     * @param {string} handle
     * @returns {{ glyphIds: string[], of: (glyphId: string) => { target: string, id: string, ink: boolean }[], current: () => boolean } | null}
     */
    matches(handle) {
      const stored = sets.get(handle);
      if (!stored) return null;
      /** @type {Map<string, any[]>} */
      const by = new Map();
      for (const ref of stored.refs) if (ref.glyphId && ref.target) { const list = by.get(ref.glyphId); if (list) list.push(ref); else by.set(ref.glyphId, [ref]); }
      const at = opened;
      return {
        glyphIds: [...by.keys()],
        of(glyphId) {
          const font = fontOf();
          /** @type {Map<string, string>} */
          const epochs = new Map();
          return (by.get(glyphId) ?? []).filter((ref) => {
            if (!epochs.has(ref.target)) epochs.set(ref.target, epochOf(font, glyphId, ref.target));
            return epochs.get(ref.target) === ref.epoch;
          }).map((ref) => ({ target: ref.target, id: ref.id ?? ref.path, ink: ref.path === INK_PATH }));
        },
        current: () => opened === at,
      };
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
    clear() { opened++; sets.clear(); },
    /** How many times the sets were cleared, which is once for each font opened: a caller that awaits compares it to know whether its font is still the open one. */
    opened: () => opened,
    get size() { return sets.size; },
    *entries() { for (const [k, v] of sets) yield [k, view(v)]; },
    [Symbol.iterator]() { return this.entries(); },
  };
}
