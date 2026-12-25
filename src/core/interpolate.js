// A glyph blended at any designspace location from its masters, and read-only
// reports of it for scrubbing and comparing instances. Pure, so the canvas, the
// agent, the workers and export all draw a location the same way. Axes, instances
// and place names come from src/formats/designspace.js.
//
//   mastersAt(font, location, axes)       -> [{ m, w }] the masters a location draws from
//   glyphSources(font, glyph)            -> the masters and intermediate layers a glyph is drawn from
//   weightedSources(font, g, loc, axes, used) -> those a glyph at a location draws from, with weights
//   sourcesAt(font, g, loc, axes, used)   -> { src } from the two above, or { problem, kind: 'noModel' } when nothing blends
//   meetings, notNumbers, layersMeet      -> why nothing blends: sources at one place, or a value that is not a number
//   strayLayers                           -> which intermediate layers of a glyph sit at a place that is not a number, or null
//   layersUnplaced                        -> why a glyph with intermediate layers does not blend for their places, or null
//   glyphAt(font, glyph, location, opts)  -> { layer, weights, sources } or { problem }
//   glyphAtPlaces(font, glyph, places)    -> one read-only report per place
//   blendLayers(layers, weights, glyph)   -> { layer } or { reason }: compatible layers mixed by weight
//   componentsAt(font, target, layer)     -> { font, problems }: the font a layer's components draw from there
//   componentsToEdit(font, target, layer, fail) -> that font, for an edit, which never keeps a stand-in
//   unplaced, standIns                    -> what a caller of componentsAt says: why it refuses, or what it drew

import { designModel, normalizeValue } from './variation.js';
import { drawOutSmart, isSmart } from './smart.js';
import { pathArea, pathDirection, layerBounds, ZERO_AREA, splitTarget, masterById, componentClosure, glyphNamed } from './model.js';
import { designAxesOf } from './designspace.js';
/** @import { Layer, Glyph, Master, Font, Path } from './types.js' */
/** @import { DesignAxis } from './variation.js' */

/** A layer a glyph is drawn from, and where. @typedef {{ layer: Layer, masterId: string, label: string, location: Record<string, number>, target?: string }} GlyphSource target: an intermediate layer's address, 'm1~i1' */
/** Turns a source layer into what the binary draws; target names an intermediate layer ('m1~i1'). @typedef {(layer: Layer, masterId: string, target?: string) => Layer} DrawLayer */

/** The variation model could not be made: two sources sit at one place, or a value is not a number. @typedef {'noModel'} NoModel */
/** A master or an intermediate layer, as a message names it; layer: how a layer is named in a list of them. @typedef {{ id: string, name: string, layer?: string }} Source */
/** A base that a layer's components could not draw at its place. @typedef {{ glyph: string, text: string, kind?: NoModel }} BaseProblem */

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
 * What keeps every glyph of a font from being measured: a master's place, or else a limit of the axis, that is not a
 * number, one cause per axis; empty for none.
 * @param {any} font @param {'was' | 'is'} verb @param {DesignAxis[]} axes
 * @param {any[]} [written] the axes' own records, to read their limits too: a map can hide one that is not a number, and then the model is sound
 */
export function notNumbers(font, verb, axes, written = []) {
  return axes.flatMap((a) => {
    const masters = font.masters.filter((/** @type {any} */ m) => m.location?.[a.tag] != null && !Number.isFinite(m.location[a.tag]));
    if (masters.length) return masters.map((/** @type {any} */ m) => `the place of ${m.name} on ${a.tag} ${verb} not a number`);
    const own = written.find((x) => x.tag === a.tag);
    const limits = [a.min, a.default, a.max, ...(own ? [own.minimum, own.default, own.maximum] : [])];
    return limits.every(Number.isFinite) ? [] : [`a limit of the axis ${a.tag} ${verb} not a number`];
  }).join('; ');
}

/**
 * The masters and intermediate layers a glyph draws from that sit at one place, a list per place, as the variation
 * model finds them (designModel in src/core/variation.js); of a glyph the font lacks, the masters. A glyph blends nowhere while there is one.
 * On an axis the model cannot normalise (notNumbers) the coordinates are compared as written: against a limit at
 * Infinity every value on that side would come out at 0, and so together.
 * @param {any} font @param {string} glyph @param {DesignAxis[]} axes @returns {Source[][]}
 */
export function meetings(font, glyph, axes) {
  /** @type {Map<string, Source[]>} */
  const places = new Map();
  for (const s of glyphSources(font, glyphNamed(font, glyph) ?? /** @type {any} */ ({ layers: {} }))) {
    const place = axes.map((a) => {
      const v = s.location[a.tag] ?? a.default;
      const n = [a.min, a.default, a.max].every(Number.isFinite) ? normalizeValue(v, [a.min, a.default, a.max]) : NaN;
      return Number.isFinite(n) ? n : `${v}`;
    }).join();
    const layer = s.target ? `${s.label} of ${masterById(font, s.masterId)?.name ?? s.masterId}` : undefined;
    places.set(place, [...(places.get(place) ?? []), { id: s.target ?? s.masterId, name: layer ? `the intermediate layer ${layer}` : s.label, ...(layer ? { layer } : {}) }]);
  }
  return [...places.values()].filter((at) => at.length > 1);
}

/** "a and b", or "a, b and c". @param {string[]} names */
const listed = (names) => `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * The layers of a glyph that sit at one place, and what to do: "the intermediate layers {500} of Light and {500} b of
 * Bold of n sit at the same location; move or delete one of them". Null when none do.
 * @param {any} font @param {string} glyph @param {DesignAxis[]} axes @returns {string | null}
 */
export function layersMeet(font, glyph, axes) {
  const at = meetings(font, glyph, axes).filter((list) => list.some((x) => x.layer));
  if (!at.length) return null;
  const who = at.map((list) => `${list.every((x) => x.layer) ? `the intermediate layers ${listed(list.map((x) => x.layer ?? ''))}` : listed(list.map((x) => x.name))} of ${glyph} sit at the same location`);
  return `${who.join('; ')}; move or delete one of them${at.length > 1 ? ' at each' : ''}`;
}

/**
 * Why a glyph's own intermediate layers keep it from blending: one sits at a place that is not a number (#983), or they
 * meet (layersMeet). The first comes first, as a value that is not a number can seem to be another layer's place. Null when neither.
 * @param {any} font @param {string} glyph @param {DesignAxis[]} axes @returns {string | null}
 */
export function layersUnplaced(font, glyph, axes) {
  return strayLayers(font, glyphNamed(font, glyph), axes) ?? layersMeet(font, glyph, axes);
}

/** Which of these intermediate layers sit at a place that is not a number, and what to do; null for none. @param {any} font @param {any[]} list their records @param {DesignAxis[]} axes @param {string} [of] the glyph they draw */
function strayPlaces(font, list, axes, of) {
  const stray = list.flatMap((im) => axes.filter((a) => im.location?.[a.tag] != null && !Number.isFinite(im.location[a.tag]))
    .map((a) => `the place of the intermediate layer ${im.name} of ${masterById(font, im.master)?.name ?? im.master}${of ? ` of ${of}` : ''} on ${a.tag} is not a number`));
  return stray.length ? `${stray.join('; ')}; move or delete ${stray.length > 1 ? 'them' : 'it'}` : null;
}

/** strayPlaces of the layers a glyph has. @param {any} font @param {any} g @param {DesignAxis[]} axes */
export const strayLayers = (font, g, axes) => (g?.intermediates ? strayPlaces(font, (font.designspace?.intermediates ?? []).filter((/** @type {any} */ im) => g.intermediates[im.id]), axes, g.name) : null);

/**
 * The variation model of these places, or an error of kind noModel that says why there is none. The cause is looked for
 * only once the model has refused, so a sound font pays nothing for it; a layer at a place that is not a number is looked for before (strayLayers).
 * @param {Record<string, number>[]} locations @param {DesignAxis[]} axes
 * @param {() => string | null} why the cause, where the model's own words do not name it
 */
function modelOf(locations, axes, why) {
  try { return designModel(locations, axes); } catch (err) {
    if (!(err instanceof Error) || err.name !== 'Error') throw err; // a fault of the code, not of the font
    throw Object.assign(new Error(why() || err.message), { kind: /** @type {NoModel} */ ('noModel') });
  }
}

/**
 * The masters an instance at `location` (design coordinates) draws from, with their weights.
 * Throws an error of kind noModel, which says why, when they do not make a variation model.
 * @param {Font} font
 * @param {Record<string, number>} location
 * @param {DesignAxis[]} axes
 * @returns {{ m: Master, w: number }[]}
 */
export function mastersAt(font, location, axes) {
  const model = modelOf(font.masters.map((m) => m.location ?? {}), axes, () => notNumbers(font, 'is', axes));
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
 * Throws an error of kind noModel, which names the layers, when two of these sit at one place or one at a place that is not a number.
 * @param {Font} font
 * @param {Glyph} g
 * @param {Record<string, number>} location
 * @param {DesignAxis[]} axes
 * @param {{ m: Master, w: number }[]} used
 * @returns {(Omit<GlyphSource, 'location'> & { w: number })[]}
 */
export function weightedSources(font, g, location, axes, used) {
  if (!g.intermediates || !Object.keys(g.intermediates).length) return used.map(({ m, w }) => ({ layer: g.layers[m.id], masterId: m.id, label: m.name, w }));
  const all = glyphSources(font, g), stray = strayLayers(font, g, axes); // before the model is made: it can give weights that leave such a layer out unsaid
  if (stray) throw Object.assign(new Error(stray), { kind: /** @type {NoModel} */ ('noModel') });
  const ws = modelOf(all.map((s) => s.location), axes, () => layersMeet(font, g.name, axes) ?? notNumbers(font, 'is', axes)).weights(location);
  return all.map((s, i) => ({ ...s, w: ws[i] })).filter(({ w }) => Math.abs(w) > 1e-12);
}

/**
 * weightedSources, where a model that could not be made is an answer and not an error.
 * @param {Font} font @param {Glyph} g @param {Record<string, number>} location @param {DesignAxis[]} axes
 * @param {{ m: Master, w: number }[]} [used] the masters at the location, when the caller has them
 * @returns {{ src: ReturnType<typeof weightedSources>, problem?: undefined, kind?: undefined } | { src?: undefined, problem: string, kind: NoModel }}
 */
export function sourcesAt(font, g, location, axes, used) {
  try { return { src: weightedSources(font, g, location, axes, used ?? mastersAt(font, location, axes)) }; } catch (err) {
    const e = /** @type {Error & { kind?: string }} */ (err);
    if (e?.kind !== 'noModel') throw err;
    return { problem: e.message, kind: e.kind };
  }
}

/**
 * One glyph blended at a design location. draw(layer, masterId) turns a master layer into what the
 * binary draws (export and the session pass one that draws live treatments in); by default smart
 * placements are drawn out and nothing else. The layer carries masterId 'export'; ids are the
 * first master's, so a point id names the same landmark in every master and in the blend.
 * A glyph with intermediate layers blends through them too; `sources` lists, in draw order, the
 * weight of each layer drawn. A problem of kind noModel is one that no file, grade or edit may draw a stand-in for (#934).
 * @param {Font} font
 * @param {string} glyph
 * @param {Record<string, number>} location
 * @param {{ axes?: DesignAxis[], used?: { m: Master, w: number }[], draw?: DrawLayer }} [options]
 * @returns {{ layer: Layer, weights: Record<string, number>, sources: { label: string, w: number }[], problem?: undefined, kind?: undefined } | { problem: string, kind?: NoModel, layer?: undefined, weights?: undefined, sources?: undefined }}
 */
export function glyphAt(font, glyph, location, { axes = /** @type {DesignAxis[]} */ ([]), used, draw = (l, mid) => drawOutSmart(font, { ...l, masterId: mid }) } = {}) {
  const g = glyphNamed(font, glyph);
  if (!g) return { problem: `no glyph ${glyph}` };
  const { src, problem, kind } = sourcesAt(font, g, location, axes, used);
  if (!src) return { problem: problem ?? '', kind };
  if (src.some((s) => !s.layer)) return { problem: 'missing in a master this location needs' };
  const r = blendLayers(src.map((s) => draw(s.layer, s.masterId, s.target)), src.map((s) => s.w), glyph);
  if (r.reason !== undefined) return { problem: r.reason };
  return { layer: r.layer, weights: Object.fromEntries(src.map((s) => [s.label, s.w])), sources: src.map((s) => ({ label: s.label, w: s.w })) };
}

/**
 * Read-only reports of one glyph at several places (from resolveLocation), for scrubbing and for
 * comparing named instances. Each report: { label, kind, location, userLocation, weights, width,
 * bounds, contours: [{ path, area, areaRatio, direction }], layer } or { label, ..., problem, problemKind }:
 * kind is the place's, and problemKind the problem's (glyphAt).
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
    const r = glyphAt(font, glyph, place.location, { axes, used, draw: (l, mid, target) => { const d = drawnLayer(l, mid, target); drawnHere.push(d); return d; } });
    if (r.problem !== undefined) return { ...head, problem: r.problem, ...(r.kind ? { problemKind: r.kind } : {}) };
    const contours = r.layer.paths.map((p, i) => {
      if (!p.closed) return { path: p.id, area: null, areaRatio: null, direction: 'open' };
      const area = pathArea(p);
      const least = Math.min(...drawnHere.map((d) => Math.abs(pathArea(d.paths[i]))));
      return { path: p.id, area, areaRatio: least > ZERO_AREA ? Math.abs(area) / least : null, direction: pathDirection(p) };
    });
    return { ...head, weights: r.weights, width: r.layer.width, bounds: layerBounds(r.layer), contours, layer: r.layer };
  });
}

/** Per font, the component views componentsAt built, by target and the layer's direct bases. @type {WeakMap<object, Map<string, { font: any, problems: BaseProblem[] }>>} */
const componentViews = new WeakMap();

/**
 * The font a layer's components draw from when the layer is the one `target` names. On an
 * intermediate layer ('m1~i1') a component draws its base as the font draws it at that location:
 * the base's own intermediate drawing when it has one there, else the base blended there. That is
 * what export does with a composite at a brace layer, so the canvas, the metrics, the Sidebearings
 * pane and the metric ops agree with the font (#251 follow-up, decided 13 December 2026). The view
 * replaces, in every base the layer reaches, the layer of the intermediate's master; any other target
 * gets the font itself. A base that cannot be blended there keeps its master drawing and is named in
 * problems, so a caller can say so (standIns). Of kind noModel, only a picture may draw it so: a file, a grade and an
 * edit never hold a stand-in for a base that could not be placed (unplaced, componentsToEdit; #934). Cached per font, target and direct bases.
 * @param {any} font
 * @param {string | null | undefined} target
 * @param {{ components?: { base: string }[] } | null | undefined} layer
 * @returns {{ font: any, problems: BaseProblem[] }}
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
  const glyphs = { ...font.glyphs }, stray = strayPlaces(font, [im], axes); // no base can be drawn at a place that is not a number (#983)
  /** @type {BaseProblem[]} */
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
    const r = stray ? { problem: stray, kind: /** @type {NoModel} */ ('noModel'), layer: undefined } : glyphAt(font, name, location, { axes });
    if (r.layer) {
      glyphs[name] = { ...g, layers: { ...g.layers, [mid]: { ...r.layer, masterId: mid } } };
      for (const c of r.layer.components ?? []) reach(c.base);
    } else problems.push({ glyph: name, text: `${name} cannot be blended at ${im.name ?? sid} (${(r.problem ?? '').replace(/\.$/, '')})`, ...(r.kind ? { kind: r.kind } : {}) });
  }
  const view = { font: { ...font, glyphs }, problems };
  views.set(key, view);
  return view;
}

/** What a picture or a number says of the bases it drew as in their master; '' for none. @param {readonly BaseProblem[]} [problems] */
export const standIns = (problems = []) => problems.map((p) => `${p.text}, so it is drawn as in its master`).join('; ');

/** Why the bases of kind noModel cannot be placed, for a file, a picture for the agent or an edit that refuses them; '' for none. @param {readonly BaseProblem[]} [problems] */
export const unplaced = (problems = []) => problems.filter((p) => p.kind === 'noModel').map((p) => p.text).join('; ');

/**
 * The font a layer's components draw from there, for an edit. It refuses a base that could not be placed; one whose
 * layers do not match is measured and drawn as in its master, as the canvas shows it.
 * @param {any} font @param {string | null | undefined} target @param {{ components?: { base: string }[] } | null | undefined} layer
 * @param {(message: string) => never} fail the operation's ctx.fail
 */
export function componentsToEdit(font, target, layer, fail) {
  const v = componentsAt(font, target, layer), why = unplaced(v.problems);
  return why ? fail(why) : v.font;
}
