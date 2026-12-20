// A glyph blended at any designspace location from its masters, and read-only
// reports of it for scrubbing and comparing instances. Pure, so the canvas, the
// agent, the workers and export all draw a location the same way. Axes, instances
// and place names come from src/formats/designspace.js.
//
//   mastersAt(font, location, axes)       -> [{ m, w }] the masters a location draws from
//   glyphSources(font, glyph)            -> the masters and intermediate layers a glyph is drawn from
//   weightedSources(font, g, loc, axes, used) -> those a glyph at a location draws from, with weights
//   glyphAt(font, glyph, location, opts)  -> { layer, weights, sources } or { problem }
//   glyphAtPlaces(font, glyph, places)    -> one read-only report per place
//   blendLayers(layers, weights, glyph)   -> { layer } or { reason }: compatible layers mixed by weight
//   componentsAt(font, target, layer)     -> { font, problems }: the font a layer's components draw from there

import { designModel } from './variation.js';
import { drawOutSmart, isSmart } from './smart.js';
import { pathArea, pathDirection, layerBounds, ZERO_AREA, splitTarget, masterById, componentClosure, glyphNamed } from './model.js';
import { designAxesOf } from './designspace.js';
/** @import { Layer, Glyph, Master, Font, Path } from './types.js' */
/** @import { DesignAxis } from './variation.js' */

/** A layer a glyph is drawn from, and where. @typedef {{ layer: Layer, masterId: string, label: string, location: Record<string, number>, target?: string }} GlyphSource target: an intermediate layer's address, 'm1~i1' */
/** Turns a source layer into what the binary draws; target names an intermediate layer ('m1~i1'). @typedef {(layer: Layer, masterId: string, target?: string) => Layer} DrawLayer */

/** Why a layer with a path drawn for one master (Path.perMaster) does not blend: a live hatch, and one baked into nodes. */
export const PER_MASTER = 'a hatch is drawn per master and does not interpolate';
export const BAKED_PER_MASTER = 'its lines are a baked hatch, drawn per master, so they do not interpolate; deleteHatchMark clears the mark once they correspond';

/**
 * The reason these paths do not blend between masters, or null. A live hatch is named first: it is the one to remove.
 * @param {Path[]} paths every master's @returns {string | null}
 */
export function perMasterReason(paths) {
  const marked = paths.filter((p) => p.perMaster);
  return !marked.length ? null : marked.some((p) => p.perMaster === 'hatch') ? PER_MASTER : BAKED_PER_MASTER;
}

/**
 * Interpolate layers that share their structure; a reason when they do not, or when a path was drawn for one master.
 * @param {Layer[]} layers
 * @param {number[]} weights
 * @param {string} glyph
 * @returns {{ layer: Layer, reason?: undefined } | { reason: string, layer?: undefined }}
 */
export function blendLayers(layers, weights, glyph) {
  const [first] = layers;
  // Before the counts: each master's own lines can match by chance, and would pair the wrong ones (#540).
  const perMaster = layers.length > 1 ? perMasterReason(layers.flatMap((l) => l.paths)) : null;
  if (perMaster) return { reason: perMaster };
  for (const l of layers.slice(1)) {
    if (l.paths.length !== first.paths.length) return { reason: 'path counts differ between masters' };
    for (let i = 0; i < l.paths.length; i++) {
      const a = first.paths[i], b = l.paths[i];
      if (a.closed !== b.closed || a.points.length !== b.points.length) return { reason: `path ${i + 1} differs between masters` };
      for (let j = 0; j < a.points.length; j++) if (a.points[j].kind !== b.points[j].kind) return { reason: `path ${i + 1} has a node in one master where another has a handle` };
    }
    const ca = first.components ?? [], cb = l.components ?? [];
    if (ca.length !== cb.length || ca.some((c, i) => c.base !== cb[i].base)) return { reason: 'components differ between masters' };
  }
  /** @param {(l: Layer) => number} get */
  const mix = (get) => layers.reduce((s, l, k) => s + weights[k] * get(l), 0);
  return {
    layer: {
      glyph, masterId: 'export', width: mix((l) => l.width), seq: first.seq,
      paths: first.paths.map((p, i) => ({
        id: p.id, closed: p.closed,
        // Only a single layer gets here marked; a stored mark stays with its outline, a live one is drawn afresh.
        ...(p.perMaster === 'bakedHatch' ? { perMaster: p.perMaster } : {}),
        points: p.points.map((pt, j) => ({ ...pt, x: mix((l) => l.paths[i].points[j].x), y: mix((l) => l.paths[i].points[j].y) })),
      })),
      // Anchors interpolate by name when every master has exactly one of that name.
      ...(first.anchors?.length ? {
        anchors: first.anchors.filter((a) => layers.every((l) => (l.anchors ?? []).filter((b) => b.name === a.name).length === 1)).map((a) => {
          /** @param {Layer} l */
          const at = (l) => (l.anchors ?? []).find((b) => b.name === a.name);
          return { id: a.id, name: a.name, x: mix((l) => at(l)?.x ?? 0), y: mix((l) => at(l)?.y ?? 0) };
        }),
      } : {}),
      ...(first.components?.length ? {
        components: first.components.map((c, i) => ({ ...c, transform: c.transform.map((_, t) => mix((l) => (l.components ?? [])[i].transform[t])) })),
      } : {}),
    },
  };
}

/**
 * The masters an instance at `location` (design coordinates) draws from, with their weights.
 * @param {Font} font
 * @param {Record<string, number>} location
 * @param {DesignAxis[]} axes
 * @returns {{ m: Master, w: number }[]}
 */
export function mastersAt(font, location, axes) {
  const model = designModel(font.masters.map((m) => m.location ?? {}), axes);
  const all = model.weights(location);
  return font.masters.map((m, i) => ({ m, w: all[i] })).filter(({ w }) => Math.abs(w) > 1e-12);
}

/**
 * The places a glyph is drawn from: every master, then each intermediate (a Glyphs brace layer,
 * font.designspace.intermediates) this glyph has a layer for. Each { layer, masterId, label, location };
 * masterId is the master whose treatments draw the layer (an intermediate's own master).
 * @param {Font} font
 * @param {Glyph} g
 * @returns {GlyphSource[]}
 */
export function glyphSources(font, g) {
  /** @type {GlyphSource[]} */
  const out = font.masters.map((m) => ({ layer: g.layers[m.id], masterId: m.id, label: m.name, location: m.location ?? {} }));
  for (const im of font.designspace?.intermediates ?? []) {
    const layer = g.intermediates?.[im.id];
    if (layer) out.push({ layer, masterId: im.master, label: im.name, location: im.location ?? {}, target: `${im.master}~${im.id}` });
  }
  return out;
}

/**
 * The sources a glyph at `location` draws from, with their weights: the masters `used` gives, or,
 * for a glyph with intermediate layers, a variation model of the masters and those intermediates,
 * as fontmake treats a sparse source (one model per glyph over the sources that have it).
 * @param {Font} font
 * @param {Glyph} g
 * @param {Record<string, number>} location
 * @param {DesignAxis[]} axes
 * @param {{ m: Master, w: number }[]} used
 * @returns {(Omit<GlyphSource, 'location'> & { w: number })[]}
 */
export function weightedSources(font, g, location, axes, used) {
  if (!g.intermediates || !Object.keys(g.intermediates).length) return used.map(({ m, w }) => ({ layer: g.layers[m.id], masterId: m.id, label: m.name, w }));
  const all = glyphSources(font, g);
  const ws = designModel(all.map((s) => s.location), axes).weights(location);
  return all.map((s, i) => ({ ...s, w: ws[i] })).filter(({ w }) => Math.abs(w) > 1e-12);
}

/**
 * One glyph blended at a design location. draw(layer, masterId) turns a master layer into what the
 * binary draws (export and the session pass one that draws live treatments in); by default smart
 * placements are drawn out and nothing else. The layer carries masterId 'export'; ids are the
 * first master's, so a point id names the same landmark in every master and in the blend.
 * A glyph with intermediate layers blends through them too; `sources` lists, in draw order, the
 * weight of each layer drawn.
 * @param {Font} font
 * @param {string} glyph
 * @param {Record<string, number>} location
 * @param {{ axes?: DesignAxis[], used?: { m: Master, w: number }[], draw?: DrawLayer }} [options]
 * @returns {{ layer: Layer, weights: Record<string, number>, sources: { label: string, w: number }[], problem?: undefined } | { problem: string, layer?: undefined, weights?: undefined, sources?: undefined }}
 */
export function glyphAt(font, glyph, location, { axes = /** @type {DesignAxis[]} */ ([]), used = mastersAt(font, location, axes), draw = (l, mid) => drawOutSmart(font, { ...l, masterId: mid }) } = {}) {
  const g = glyphNamed(font, glyph);
  if (!g) return { problem: `no glyph ${glyph}` };
  const src = weightedSources(font, g, location, axes, used);
  if (src.some((s) => !s.layer)) return { problem: 'missing in a master this location needs' };
  const r = blendLayers(src.map((s) => draw(s.layer, s.masterId, s.target)), src.map((s) => s.w), glyph);
  if (r.reason !== undefined) return { problem: r.reason };
  return { layer: r.layer, weights: Object.fromEntries(src.map((s) => [s.label, s.w])), sources: src.map((s) => ({ label: s.label, w: s.w })) };
}

/**
 * Read-only reports of one glyph at several places (from resolveLocation), for scrubbing and for
 * comparing named instances. Each report: { label, kind, location, userLocation, weights, width,
 * bounds, contours: [{ path, area, areaRatio, direction }], layer } or { label, ..., problem }.
 * areaRatio is the blended area over the smallest master area of that path: near 0 means the
 * contour collapses there although every master draws it.
 * @param {Font} font
 * @param {string} glyph
 * @param {{ label: string, kind?: string, location: Record<string, number>, userLocation?: Record<string, number> }[]} places
 * @param {{ axes: DesignAxis[], draw?: DrawLayer | null }} options
 */
export function glyphAtPlaces(font, glyph, places, { axes, draw = null }) {
  const g = glyphNamed(font, glyph);
  if (!g) throw new Error(`No glyph ${glyph}.`);
  /** @type {Map<Layer, Layer>} */
  const drawnBy = new Map();
  /** @type {DrawLayer} */
  const drawnLayer = (l, mid, target) => {
    let d = drawnBy.get(l);
    if (!d) { d = draw ? draw(l, mid, target) : drawOutSmart(font, { ...l, masterId: mid }); drawnBy.set(l, d); }
    return d;
  };
  return places.map((place) => {
    const head = { label: place.label, kind: place.kind, location: place.location, userLocation: place.userLocation };
    const used = mastersAt(font, place.location, axes);
    /** @type {Layer[]} */
    const drawnHere = [];
    /** @type {ReturnType<typeof glyphAt>} */
    let r;
    try { r = glyphAt(font, glyph, place.location, { axes, used, draw: (l, mid, target) => { const d = drawnLayer(l, mid, target); drawnHere.push(d); return d; } }); } catch (err) {
      // A .glyphs file can hold a brace layer at one place under two masters. The masters were weighed in `used`, so it is
      // this glyph's own layers that meet: its report says so and the rest of a line still draws. Export stops on it.
      if (!(err instanceof Error && /same location/.test(err.message))) throw err;
      r = { problem: 'two of its layers sit at the same location; move or delete one of its intermediate layers' };
    }
    if (r.problem !== undefined) return { ...head, problem: r.problem };
    const contours = r.layer.paths.map((p, i) => {
      if (!p.closed) return { path: p.id, area: null, areaRatio: null, direction: 'open' };
      const area = pathArea(p);
      const least = Math.min(...drawnHere.map((d) => Math.abs(pathArea(d.paths[i]))));
      return { path: p.id, area, areaRatio: least > ZERO_AREA ? Math.abs(area) / least : null, direction: pathDirection(p) };
    });
    return { ...head, weights: r.weights, width: r.layer.width, bounds: layerBounds(r.layer), contours, layer: r.layer };
  });
}

/** Per font, the component views componentsAt built, by target and the layer's direct bases. @type {WeakMap<object, Map<string, { font: any, problems: string[] }>>} */
const componentViews = new WeakMap();

/**
 * The font a layer's components draw from when the layer is the one `target` names. On an
 * intermediate layer ('m1~i1') a component draws its base as the font draws it at that location:
 * the base's own intermediate drawing when it has one there, else the base blended there. That is
 * what export does with a composite at a brace layer, so the canvas, the metrics, the Sidebearings
 * pane and the metric ops agree with the font (#251 follow-up, decided 13 December 2026). The view
 * replaces, in every base the layer reaches, the layer of the intermediate's master; any other target
 * gets the font itself. A base that cannot be blended there keeps its master drawing and is named in
 * problems, so a caller can say so. Cached per font, target and direct bases.
 * @param {any} font
 * @param {string | null | undefined} target
 * @param {{ components?: { base: string }[] } | null | undefined} layer
 * @returns {{ font: any, problems: string[] }}
 */
export function componentsAt(font, target, layer) {
  const same = { font, problems: [] };
  if (!font || !layer?.components?.length || target == null) return same;
  const [mid, sid] = splitTarget(target);
  if (!sid) return same;
  const im = (font.designspace?.intermediates ?? []).find((/** @type {any} */ x) => x.id === sid && x.master === mid);
  if (!im) return same;
  const key = `${target}|${[...new Set(layer.components.map((c) => c.base))].sort().join(',')}`;
  let views = componentViews.get(font);
  if (!views) { views = new Map(); componentViews.set(font, views); }
  const hit = views.get(key);
  if (hit) return hit;
  const names = new Set();
  for (const c of layer.components) { names.add(c.base); componentClosure(font, c.base, names); }
  const axes = designAxesOf(font);
  const location = { ...Object.fromEntries(axes.map((a) => [a.tag, a.default])), ...masterById(font, mid)?.location, ...im.location };
  const glyphs = { ...font.glyphs };
  /** @type {string[]} */
  const problems = [];
  // A worklist, not the closure alone: componentClosure walks master layers, and a base's drawing at this
  // location (its own intermediate) can place a glyph no master places (a at {500} placing ogonek).
  const queue = [...names];
  /** @param {string} base */
  const reach = (base) => {
    for (const n of [base, ...componentClosure(font, base)]) if (!names.has(n)) { names.add(n); queue.push(n); }
  };
  while (queue.length) {
    const name = /** @type {string} */ (queue.shift());
    const g = glyphNamed(font, name);
    if (!g || isSmart(g)) continue; // a smart part keeps its own drawing at the placement's values
    const r = glyphAt(font, name, location, { axes });
    if (r.layer) {
      glyphs[name] = { ...g, layers: { ...g.layers, [mid]: { ...r.layer, masterId: mid } } };
      for (const c of r.layer.components ?? []) reach(c.base);
    } else problems.push(`${name} cannot be blended at ${im.name ?? sid} (${r.problem}), so it is drawn as in its master`);
  }
  const view = { font: { ...font, glyphs }, problems };
  views.set(key, view);
  return view;
}
