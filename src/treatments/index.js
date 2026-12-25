// L2 treatments: named, parametric design moves on targets in an outline.
//
// A treatment is stored on a layer as data and re-applied whenever the
// outline changes (live, the default), like a Glyphs corner component:
//
//   layer.treatments = [{ id: 't1', type: 'inkTrap', target: { node: 'n18' }, params: { depth: '0.5stem' } }]
//
// A target is a node id, or a junction id ('nx7x22'): the corner where two
// overlapping outlines cross, which exists only on the ink outline (the union
// of the layer's paths). Junction targets make the live outline overlap-free.
// A serif's target is an ending: { ending: 's3' }, the flat segment at the end
// of a stroke (src/treatments/serif.js). A corner component fits a shared
// profile glyph to a corner (src/treatments/cornerComponent.js); its live
// outline is cached against the profile's layer too, so editing the profile
// redraws every host.
//
// params holds only what the request set. The rest comes from the font's
// defaults (settings.font.treatments.inkTrap), then the vocabulary's, so a
// change to the font default moves every trap that did not override it.
//
//   liveLayer(layer, env)      the outline with every treatment applied, cached per layer
//   bakeLayer(layer, env, ids) the same, as ordinary nodes, with those treatments removed
//   treatmentEnv(font, target) the env for a font and a layer: a master ('m1'), or one of its sub-layers ('m1~i1')

import { inkOutline } from '../pathops/index.js';
import { clone, settingsOf, masterById, unitsPerEmOf, splitTarget, everyLayer } from '../core/model.js';
import { designAxesOf } from '../core/designspace.js';
import { vocab } from '../vocab/index.js';
import { treatments } from './registry.generated.js';

export { treatments };
export { pairingProblem } from './pairing.js';

/** Treatments that draw from another glyph, named by their source param (corner and head components). */
export const SOURCED = new Set(Object.entries(treatments).filter(([, t]) => /** @type {any} */ (t).params?.properties?.source).map(([k]) => k));

/** The glyph refs (ids or names) a font's sourced treatments draw from. @param {any} font @returns {Set<string>} */
export function sourceGlyphRefs(font) {
  return new Set(Object.values(font.glyphs ?? {}).flatMap((/** @type {any} */ g) => Object.values(g.layers).flatMap((/** @type {any} */ l) => (l.treatments ?? []).filter((/** @type {any} */ t) => SOURCED.has(t.type)).map((/** @type {any} */ t) => t.params?.source))));
}

function getTreatment(type) {
  const t = treatments[type];
  if (!t) throw new Error(`No treatment ${type}. Treatments built so far: ${Object.keys(treatments).join(', ')}`);
  return t;
}

/** Defaults for a treatment: the vocabulary's, then the font's. */
export function treatmentDefaults(font, type) {
  const fromVocab = Object.fromEntries(Object.entries(vocab.get(type)?.params ?? {}).map(([k, v]) => [k, v.default]).filter(([, v]) => v !== undefined));
  const fromFont = settingsOf(font).font.treatments?.[type] ?? {};
  return { ...fromVocab, ...fromFont };
}

/**
 * The step that takes every live treatment off a glyph whose outline is drawn again; none when it has none. Every path
 * goes, so every treatment has lost what it sits on: left, one on the whole glyph or a junction would cut into the new
 * drawing, and one on a node or an ending would stay as a cut check reports as skipped (#537).
 * @param {any} g @returns {{ op: string, glyph: string, args: { ids: string[] } }[]}
 */
export function detachAll(g) {
  const ids = new Set((g ? everyLayer(g) : []).flatMap(([, l]) => (l.treatments ?? []).map((/** @type {any} */ t) => t.id)));
  return ids.size ? [{ op: 'detachTreatment', glyph: g.name, args: { ids: [...ids] } }] : [];
}

const envCache = new WeakMap();

/**
 * Everything a treatment needs from the font: units per em, defaults, the master, and which layer it draws (`layer`, a
 * master id or 'm1~i1') among the sources a glyph blends between (`sources`, the masters and intermediate layers, each
 * at a location with every axis filled). Memoised per font and layer; a sub-layer takes its master's defaults.
 * @param {any} font @param {string} target
 */
export function treatmentEnv(font, target) {
  // Keyed by the settings object, which survives glyph edits, so live outlines stay cached. The masters, the
  // intermediate layers, the axes and the default master place the sources, and a designspace op replaces them.
  const key = font.settings ?? font;
  const ds = font.designspace;
  let byTarget = envCache.get(key);
  const stale = !byTarget || byTarget.upm !== font.unitsPerEm || byTarget.masters !== font.masters || byTarget.intermediates !== ds?.intermediates || byTarget.axes !== ds?.axes || byTarget.defaultMaster !== font.defaultMaster;
  if (stale) {
    byTarget = Object.assign(new Map(), { upm: font.unitsPerEm, masters: font.masters, intermediates: ds?.intermediates, axes: ds?.axes, defaultMaster: font.defaultMaster });
    envCache.set(key, byTarget);
  }
  // The font's glyphs move on with every edit: a corner component reads its profile from them.
  if (byTarget.has(target)) { const e = byTarget.get(target); e.glyphs = font.glyphs; return e; }
  const [masterId] = splitTarget(target);
  const m = masterById(font, masterId);
  byTarget.sources ??= sourcesOf(font);
  const env = {
    unitsPerEm: unitsPerEmOf(font),
    master: m ? { id: m.id, name: m.name } : { id: masterId, name: masterId },
    // No target names no layer, and a treatment falls back to the layer's own master.
    ...(target == null ? {} : { layer: String(target) }),
    sources: byTarget.sources,
    masters: Object.fromEntries(font.masters.map((/** @type {any} */ x) => [x.id, { id: x.id, name: x.name }])),
    defaults: Object.fromEntries(Object.keys(treatments).map((t) => [t, treatmentDefaults(font, t)])),
    glyphs: font.glyphs,
  };
  byTarget.set(target, env);
  return env;
}

/**
 * The masters and intermediate layers a glyph can blend between, each with its location in design coordinates and
 * every axis filled with its default.
 * @param {any} font @returns {{ target: string, name: string, location: Record<string, number> }[]}
 */
function sourcesOf(font) {
  const axes = designAxesOf(font);
  const fill = (/** @type {Record<string, number> | undefined} */ loc) => Object.fromEntries(axes.map((a) => [a.tag, Number(loc?.[a.tag] ?? a.default)]));
  return [
    ...font.masters.map((/** @type {any} */ m) => ({ target: m.id, name: m.name, location: fill(m.location) })),
    ...(font.designspace?.intermediates ?? []).map((/** @type {any} */ x) => ({ target: `${x.master}~${x.id}`, name: `${masterById(font, x.master)?.name ?? x.master}~${x.id} (${x.name})`, location: fill(x.location) })),
  ];
}

const isJunction = (target) => typeof target?.junction === 'string';
// A shape target's id is marked (shape:p2, shape:*), so an address such as o/Light/shape:p2 never reads as the path itself.
export const targetId = (target) => target?.node ?? target?.junction ?? target?.ending ?? (target?.shape != null ? `shape:${target.shape}` : null);

/**
 * How many times the two segments a junction joins cross on an ink outline, or null when the
 * junction is not on it. Repeat crossings of one pair are told apart only by their order
 * along the first segment (nx4x7, nx4x7_1, ...), so when this count changes a stored
 * junction id may name another crossing (GitHub #98). The group is read from the source
 * map's segment pair, never parsed from the id.
 */
export function junctionCrossings(source, id) {
  const j = source?.get(id)?.junction;
  if (!j) return null;
  let n = 0;
  for (const s of source.values()) if (s.junction && s.junction.a === j.a && s.junction.b === j.b) n++;
  return n;
}

/**
 * Whether a junction treatment's crossing became ambiguous: it recorded how many crossings its
 * segment pair had when attached, and the outline now has another number. Returns a reason, or null.
 * A treatment with no recorded count (attached before #98) is never ambiguous.
 */
export function ambiguousJunction(t, source) {
  if (!isJunction(t.target) || typeof t.crossings !== 'number') return null;
  const now = junctionCrossings(source, t.target.junction);
  if (now == null || now === t.crossings) return null;
  return `ambiguous: its two segments crossed ${t.crossings} time${t.crossings === 1 ? '' : 's'} when it was attached and now cross ${now} times, so ${t.target.junction} may name another crossing. It is not drawn; attach it again at the crossing meant, or detach it`;
}

/**
 * The params of effective that mean something for this placement: a treatment whose params depend
 * on a choice (fill with lines' pattern) lists them with paramsFor; others keep every param.
 * @param {string} type @param {Record<string, any>} effective
 * @returns {Record<string, any>}
 */
export function relevantParams(type, effective) {
  const keep = /** @type {Record<string, any>} */ (treatments)[type]?.paramsFor?.(effective);
  return keep ? Object.fromEntries(Object.entries(effective).filter(([k]) => keep.includes(k))) : effective;
}

/** Effective params for one stored treatment. */
export function effectiveParams(t, env) {
  return { ...(env?.defaults?.[t.type] ?? {}), ...(t.params ?? {}) };
}

const liveCache = new WeakMap();

/**
 * The layer with its treatments applied.
 * Returns { layer, applied: [{ id, target, added }], skipped: [{ id, target, reason }], inked }.
 * The returned layer carries no treatments. Same layer and env give the same object.
 */
/**
 * @param {any} layer
 * @param {any} [env]
 * @param {{ only?: string[] }} [options]
 */
export function liveLayer(layer, env = {}, { only } = {}) {
  const list = (layer.treatments ?? []).filter((t) => !only || only.includes(t.id));
  if (!list.length) return { layer, applied: [], skipped: [], inked: false };
  // What the outline depends on besides this layer (a corner component's profile layer, the
  // first master's layer for flow strands).
  const deps = list.flatMap((t) => getTreatment(t.type).deps?.(effectiveParams(t, env), env, layer) ?? []);
  let hit = !only && liveCache.get(layer);
  const same = (/** @type {any[]} */ a, /** @type {any[]} */ b) => a.length === b.length && a.every((d, i) => d === b[i]);
  // Every master's layer of this glyph but this one, for a plan that compared them all (a refusal naming the odd one out).
  const otherLayers = () => Object.values(env.glyphs?.[layer.glyph]?.layers ?? {}).filter((l) => l !== layer);
  if (hit && hit.env === env && same(hit.deps, deps) && (!hit.others || same(hit.others, otherLayers()))) return hit.result;
  const inked = list.some((t) => isJunction(t.target));
  const ink = inked ? inkOutline(layer) : null;
  const base = inked ? ink.layer : layer;
  // Plan every treatment on the untreated outline, then cut them in order. The layer as it is stored goes along, since
  // its ink outline can have fewer paths.
  const plans = list.map((t) => {
    const id = targetId(t.target);
    const unsure = ink && ambiguousJunction(t, ink.source);
    if (unsure) return { t, id, r: { ok: false, reason: unsure, ambiguous: true } };
    try {
      return { t, id, r: getTreatment(t.type).plan(base, id, effectiveParams(t, env), env, layer) };
    } catch (err) {
      return { t, id, r: { ok: false, reason: err.message } };
    }
  });
  const draft = clone({ ...base, treatments: undefined });
  delete draft.treatments;
  const applied = [], skipped = [];
  // One cut per corner: a second corner treatment would cut into the node the first one moved.
  const cutBy = new Map();
  for (const { t, id, r } of plans) {
    if (!r.ok) { skipped.push({ id: t.id, target: id, reason: r.reason, ...(r.ambiguous ? { ambiguous: true } : {}) }); continue; }
    const corner = getTreatment(t.type).targetKind === 'corner';
    if (corner && cutBy.has(id)) {
      const first = cutBy.get(id);
      skipped.push({ id: t.id, target: id, reason: `${id} was already cut by ${first.id} (${first.type}), so ${t.type} has no corner left there; detach one of them` });
      continue;
    }
    const res = getTreatment(t.type).apply(draft, id, r);
    if (res.ok) {
      applied.push({ id: t.id, target: id, added: res.added, ...appliedFacts(t.type, r) });
      if (corner) cutBy.set(id, t);
    }
    else skipped.push({ id: t.id, target: id, reason: res.reason });
  }
  const result = { layer: draft, applied, skipped, inked };
  if (!only) liveCache.set(layer, { env, deps, others: plans.some((/** @type {any} */ p) => p.r.comparedAll) ? otherLayers() : null, result });
  return result;
}

/** The resolved numbers a plan used, as applied reports them. */
function appliedFacts(type, r) {
  if (type === 'serif') return { stem: r.stem, extend: r.extend, thickness: r.thickness, bracket: r.bracket };
  if (type === 'cornerComponent') return { source: r.source, entry: r.entry, exit: r.exit, angle: r.angle };
  if (type === 'headComponent') return { source: r.source, angle: r.angle };
  if (type === 'roundCorner') return { radius: r.radius, drawnRadius: r.drawnRadius, turn: r.turn };
  if (type === 'chamfer') return { length: r.length, turn: r.turn };
  if (type === 'inline') return { width: r.width, end: r.end, offset: r.offset, endWall: r.endWall, stem: r.stem, contours: r.contours, skippedParts: r.skippedParts, ...(r.ignored ? { ignored: r.ignored } : {}) };
  if (type === 'fillLines') return r.pattern === 'hatch' ? { pattern: r.pattern, angle: r.angle, step: r.step, weight: r.weight, stem: r.stem, lineCount: r.lineCount, dropped: r.dropped, contours: r.contours } : { pattern: r.pattern, count: r.count, weight: r.weight, inset: r.inset, stem: r.stem, contours: r.contours };
  return { stem: r.stem, depth: r.depth, aperture: r.aperture };
}

/**
 * Bake treatments into ordinary nodes. ids: which ones (default all).
 * Baking a junction treatment removes overlap first. Treatments not baked stay
 * attached, and so does one that was skipped (its target is gone or ambiguous), so it can be recovered.
 * A hatch's lines keep a mark that each master's are its own, so no blend takes them (#540). perMaster says whether this bake drew any.
 */
export function bakeLayer(layer, env = {}, ids) {
  const all = layer.treatments ?? [];
  const pick = ids ?? all.map((t) => t.id);
  const r = liveLayer(layer, env, { only: pick });
  const unresolved = new Set(r.skipped.map((x) => x.id));
  const rest = all.filter((t) => !pick.includes(t.id) || unresolved.has(t.id));
  const paths = r.layer.paths.map((/** @type {any} */ p) => (p.perMaster === 'hatch' ? { ...p, perMaster: 'bakedHatch' } : p));
  const out = { ...r.layer, paths, seq: Math.max(layer.seq ?? 0, r.layer.seq ?? 0) };
  if (rest.length) out.treatments = rest;
  return { layer: out, applied: r.applied, skipped: r.skipped, inked: r.inked, perMaster: r.layer.paths.some((/** @type {any} */ p) => p.perMaster === 'hatch') };
}
