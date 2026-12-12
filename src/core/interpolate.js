// A glyph blended at any designspace location from its masters, and read-only
// reports of it for scrubbing and comparing instances. Pure, so the canvas, the
// agent, the workers and export all draw a location the same way. Axes, instances
// and place names come from src/formats/designspace.js.
//
//   mastersAt(font, location, axes)       -> [{ m, w }] the masters a location draws from
//   glyphAt(font, glyph, location, opts)  -> { layer, weights } or { problem }
//   glyphAtPlaces(font, glyph, places)    -> one read-only report per place
//   blendLayers(layers, weights, glyph)   -> { layer } or { reason }: compatible layers mixed by weight

import { designModel } from './variation.js';
import { drawOutSmart } from './smart.js';
import { pathArea, pathDirection, layerBounds, ZERO_AREA } from './model.js';

/** Interpolate layers that share their structure; a reason when they do not. */
export function blendLayers(layers, weights, glyph) {
  const [first] = layers;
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
  const mix = (get) => layers.reduce((s, l, k) => s + weights[k] * get(l), 0);
  return {
    layer: {
      glyph, masterId: 'export', width: mix((l) => l.width),
      paths: first.paths.map((p, i) => ({
        id: p.id, closed: p.closed,
        points: p.points.map((pt, j) => ({ ...pt, x: mix((l) => l.paths[i].points[j].x), y: mix((l) => l.paths[i].points[j].y) })),
      })),
      // Anchors interpolate by name when every master has exactly one of that name.
      ...(first.anchors?.length ? {
        anchors: first.anchors.filter((a) => layers.every((l) => (l.anchors ?? []).filter((b) => b.name === a.name).length === 1)).map((a) => {
          const at = (l) => l.anchors.find((b) => b.name === a.name);
          return { id: a.id, name: a.name, x: mix((l) => at(l).x), y: mix((l) => at(l).y) };
        }),
      } : {}),
      ...(first.components?.length ? {
        components: first.components.map((c, i) => ({ ...c, transform: c.transform.map((_, t) => mix((l) => l.components[i].transform[t])) })),
      } : {}),
    },
  };
}

/** The masters an instance at `location` (design coordinates) draws from, with their weights. */
export function mastersAt(font, location, axes) {
  const model = designModel(font.masters.map((m) => m.location ?? {}), axes);
  const all = model.weights(location);
  return font.masters.map((m, i) => ({ m, w: all[i] })).filter(({ w }) => Math.abs(w) > 1e-12);
}

/**
 * One glyph blended at a design location. draw(layer, masterId) turns a master layer into what the
 * binary draws (export and the session pass one that draws live treatments in); by default smart
 * placements are drawn out and nothing else. The layer carries masterId 'export'; ids are the
 * first master's, so a point id names the same landmark in every master and in the blend.
 */
export function glyphAt(font, glyph, location, { axes = /** @type {any} */ (null), used = mastersAt(font, location, axes), draw = (l, mid) => drawOutSmart(font, { ...l, masterId: mid }) } = {}) {
  const g = font.glyphs[glyph];
  if (!g) return { problem: `no glyph ${glyph}` };
  const src = used.map(({ m }) => g.layers[m.id]);
  if (src.some((l) => !l)) return { problem: 'missing in a master this location needs' };
  const r = blendLayers(used.map(({ m }, k) => draw(src[k], m.id)), used.map((u) => u.w), glyph);
  if (r.reason) return { problem: r.reason };
  return { layer: r.layer, weights: Object.fromEntries(used.map(({ m, w }) => [m.name, w])) };
}

/**
 * Read-only reports of one glyph at several places (from resolveLocation), for scrubbing and for
 * comparing named instances. Each report: { label, kind, location, userLocation, weights, width,
 * bounds, contours: [{ path, area, areaRatio, direction }], layer } or { label, ..., problem }.
 * areaRatio is the blended area over the smallest master area of that path: near 0 means the
 * contour collapses there although every master draws it.
 */
export function glyphAtPlaces(font, glyph, places, { axes, draw = null }) {
  const g = font.glyphs[glyph];
  if (!g) throw new Error(`No glyph ${glyph}.`);
  const drawnBy = new Map();
  const masterLayer = (m) => {
    if (!drawnBy.has(m.id)) drawnBy.set(m.id, g.layers[m.id] && (draw ? draw(g.layers[m.id], m.id) : drawOutSmart(font, { ...g.layers[m.id], masterId: m.id })));
    return drawnBy.get(m.id);
  };
  return places.map((place) => {
    const head = { label: place.label, kind: place.kind, location: place.location, userLocation: place.userLocation };
    const used = mastersAt(font, place.location, axes);
    const r = glyphAt(font, glyph, place.location, { axes, used, draw: (_, mid) => masterLayer(font.masters.find((m) => m.id === mid)) });
    if (r.problem) return { ...head, problem: r.problem };
    const contours = r.layer.paths.map((p, i) => {
      if (!p.closed) return { path: p.id, area: null, areaRatio: null, direction: 'open' };
      const area = pathArea(p);
      const least = Math.min(...used.map(({ m }) => Math.abs(pathArea(masterLayer(m).paths[i]))));
      return { path: p.id, area, areaRatio: least > ZERO_AREA ? Math.abs(area) / least : null, direction: pathDirection(p) };
    });
    return { ...head, weights: r.weights, width: r.layer.width, bounds: layerBounds(r.layer), contours, layer: r.layer };
  });
}
