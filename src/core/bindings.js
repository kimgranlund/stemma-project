// Live anchor bindings on component placements (issue #81).
//
// A placement may carry bind: { mode: 'live' | 'manual', anchor?, width? }.
//   anchor: 'top'   the placed glyph's incoming anchor _top is put on the
//                   nearest earlier placement's outgoing top, in the host's
//                   coordinates, so a stack (U, then dieresis, then acute)
//                   follows every anchor it is built from. Above and below
//                   marks chain separately because they use different names.
//   width: true     the host's advance width is the placed glyph's.
// Only translation is resolved: a placement that scales, skews or mirrors is
// reported and left where it is. 'manual' keeps the link but freezes the
// offset; a placement without bind is never moved (old placements stay as they
// were placed). The resolved offset is written into the transform, so other
// readers of the UFO see the same positions.

import { everyLayer, glyphNamed } from './model.js';
/** @import { Anchor, Layer, Glyph, Font, Component } from './types.js' */

/** What binding reads of a layer. @typedef {{ components?: Component[], masterId?: string, width: number, anchors?: Anchor[] }} BoundLayer */
/** What binding reads of a font. @typedef {{ glyphs: Record<string, { name: string, layers: Record<string, BoundLayer> }> }} BindingFont */
/** Why a live placement stays where it is. @typedef {{ id: string, base: string, reason: string }} BindingProblem */

const IDENTITY = [1, 0, 0, 1];
/** @param {number[]} t */
const isTranslation = (t) => IDENTITY.every((v, i) => t[i] === v);

/** A layer's anchors by name; with two of one name, the name maps to null (ambiguous).
 * @param {{ anchors?: Anchor[] } | null | undefined} layer
 * @returns {Map<string, Anchor | null>}
 */
export function anchorMap(layer) {
  /** @type {Map<string, Anchor | null>} */
  const m = new Map();
  for (const a of layer?.anchors ?? []) m.set(a.name, m.has(a.name) ? null : a);
  return m;
}

/**
 * Resolve one layer's live placements against the font. Returns
 * { layer (a new object when something moved, else the same one), problems: [{ id, base, reason }] }.
 * @template {BoundLayer} L
 * @param {L} layer
 * @param {BindingFont} font
 * @returns {{ layer: L, problems: BindingProblem[] }}
 */
export function resolveLayerBindings(layer, font) {
  const comps = layer.components ?? [];
  if (!comps.some((c) => c.bind?.mode === 'live')) return { layer, problems: [] };
  /** @type {BindingProblem[]} */
  const problems = [];
  /** @type {{ id: string, anchors: Map<string, [number, number] | null> }[]} */
  const placed = []; // [{ id, anchors: Map name -> [x, y] in host coordinates }]
  let width = layer.width;
  let changed = false;
  const next = comps.map((c) => {
    const base = layer.masterId === undefined ? undefined : glyphNamed(font, c.base)?.layers[layer.masterId];
    let comp = c;
    if (c.bind?.mode === 'live' && base) {
      if (c.bind.width && base.width !== width) { width = base.width; changed = true; }
      const name = c.bind.anchor;
      if (name) {
        const incoming = anchorMap(base).get('_' + name);
        /** @type {[number, number] | null | undefined} */
        let target;
        for (let k = placed.length - 1; k >= 0 && target === undefined; k--) if (placed[k].anchors.has(name)) target = placed[k].anchors.get(name);
        if (!isTranslation(c.transform)) problems.push({ id: c.id, base: c.base, reason: `${c.base} is scaled or skewed; only a moved placement can follow an anchor` });
        else if (incoming === undefined) problems.push({ id: c.id, base: c.base, reason: `${c.base} has no _${name} anchor` });
        else if (incoming === null) problems.push({ id: c.id, base: c.base, reason: `${c.base} has two _${name} anchors` });
        else if (target === undefined) problems.push({ id: c.id, base: c.base, reason: `nothing placed before ${c.base} has a ${name} anchor` });
        else if (target === null) problems.push({ id: c.id, base: c.base, reason: `the placement under ${c.base} has two ${name} anchors` });
        else {
          const dx = target[0] - incoming.x, dy = target[1] - incoming.y;
          if (dx !== c.transform[4] || dy !== c.transform[5]) { comp = { ...c, transform: [...c.transform.slice(0, 4), dx, dy] }; changed = true; }
        }
      }
    } else if (c.bind?.mode === 'live' && !base) problems.push({ id: c.id, base: c.base, reason: `${c.base} has no layer in this master` });
    const t = comp.transform;
    /** @type {Map<string, [number, number] | null>} */
    const anchors = new Map();
    for (const [n, a] of anchorMap(base)) {
      if (n.startsWith('_')) continue;
      anchors.set(n, a && [t[0] * a.x + t[2] * a.y + t[4], t[1] * a.x + t[3] * a.y + t[5]]);
    }
    placed.push({ id: comp.id, anchors });
    return comp;
  });
  if (!changed) return { layer, problems };
  return { layer: { ...layer, components: next, width }, problems };
}

/** The glyphs a glyph places directly, on any layer, kept per glyph object: a font is immutable, so an edit makes new objects of what it touched. @type {WeakMap<object, Set<string>>} */
const glyphBases = new WeakMap();

/**
 * Who places each glyph directly, on any layer, in the font's order: componentUsers of every name, in one pass.
 * @param {BindingFont} font
 * @returns {Map<string, string[]>}
 */
function usersOfAll(font) {
  /** @type {Map<string, string[]>} */
  const users = new Map();
  for (const g of Object.values(font.glyphs)) {
    let bases = glyphBases.get(g);
    if (!bases) glyphBases.set(g, bases = new Set(everyLayer(/** @type {any} */ (g)).flatMap(([, l]) => (l.components ?? []).map((c) => c.base))));
    for (const base of bases) {
      const list = users.get(base);
      if (list) list.push(g.name); else users.set(base, [g.name]);
    }
  }
  return users;
}

/**
 * Re-resolve every glyph with live placements that `names` (the glyphs an
 * edit changed) can reach, through any depth of components, users after the
 * glyphs they use. Returns { font, changed: [names], problems: [{ glyph, master, ... }] }.
 * @template {BindingFont} F
 * @param {F} font
 * @param {Iterable<string>} names
 * @returns {{ font: F, changed: string[], problems: (BindingProblem & { glyph: string, master: string })[] }}
 */
export function resolveBindings(font, names) {
  /** @type {Set<string>} */
  const todo = new Set(), users = usersOfAll(font);
  /** @param {string} n */
  const visit = (n) => { for (const u of users.get(n) ?? []) if (!todo.has(u)) { todo.add(u); visit(u); } };
  for (const n of names) { if (glyphNamed(font, n)) todo.add(n); visit(n); }
  // Users after what they use: order by depth of the component tree.
  /** @type {Map<string, number>} */
  const depth = new Map();
  /** @param {string} n @param {Set<string>} [seen] @returns {number} */
  const d = (n, seen = new Set()) => {
    const known = depth.get(n);
    if (known !== undefined) return known;
    if (seen.has(n)) return 0;
    seen.add(n);
    const g = glyphNamed(font, n);
    let v = 0;
    for (const layer of Object.values(g?.layers ?? {})) for (const c of layer.components ?? []) v = Math.max(v, 1 + d(c.base, seen));
    depth.set(n, v);
    return v;
  };
  const order = [...todo].sort((a, b) => d(a) - d(b));
  let current = font; // from the first change on, a font of its own whose list of glyphs is written in place
  /** @type {string[]} */
  const changed = [];
  /** @type {(BindingProblem & { glyph: string, master: string })[]} */
  const problems = [];
  for (const n of order) {
    const g = glyphNamed(current, n);
    if (!g) continue;
    /** @type {Record<string, BoundLayer> | null} */
    let layers = null;
    for (const [mid, layer] of Object.entries(g.layers)) {
      const r = resolveLayerBindings(layer, current);
      problems.push(...r.problems.map((p) => ({ ...p, glyph: n, master: mid })));
      if (r.layer !== layer) (layers ??= { ...g.layers })[mid] = r.layer;
    }
    if (layers) {
      if (current === font) current = /** @type {F} */ ({ ...font, glyphs: { ...font.glyphs } });
      current.glyphs[n] = { ...g, layers };
      changed.push(n);
    }
  }
  return { font: current, changed, problems };
}

// The follows-anchor flag, cached. Fonts are immutable and an edit shares every
// glyph it did not touch, so whether a glyph has a live placement is kept per
// glyph object, and the set of such glyphs per glyphs object, carried forward
// from the font before the edit by looking only at what the edit touched.
/** @type {WeakMap<Glyph, boolean>} */
const glyphFlag = new WeakMap(); // glyph -> boolean
/** @type {WeakMap<Font['glyphs'], Set<string>>} */
const fontSets = new WeakMap(); // font.glyphs -> Set of glyph names

/** @param {Glyph} g */
function glyphFollows(g) {
  let v = glyphFlag.get(g);
  if (v === undefined) {
    v = Object.values(g.layers).some((l) => !!l.components?.some((c) => c.bind?.mode === 'live'));
    glyphFlag.set(g, v);
  }
  return v;
}

/**
 * The names of the glyphs that have a placement bound live. Pass the font before
 * an edit and the names the edit touched to carry its set forward instead of
 * walking every glyph.
 * @param {Font} font
 * @param {Font} [prev]
 * @param {Iterable<string>} [touched]
 * @returns {Set<string>}
 */
export function liveGlyphs(font, prev, touched) {
  let set = fontSets.get(font.glyphs);
  if (set) return set;
  const from = prev && touched && fontSets.get(prev.glyphs);
  if (from) {
    set = new Set([...from].filter((n) => glyphNamed(font, n)));
    for (const n of touched) if (glyphNamed(font, n) && glyphFollows(font.glyphs[n])) set.add(n); else set.delete(n);
  } else {
    set = new Set(Object.keys(font.glyphs).filter((n) => glyphFollows(font.glyphs[n])));
  }
  fontSets.set(font.glyphs, set);
  return set;
}
