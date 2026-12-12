// The designspace as a place to stand: its axes, its named instances, and any
// glyph blended at any location from the masters. Pure, so the canvas, the
// agent, the workers and export all read the same answer.
//
//   designAxes(font)                     -> [{ tag, name, min, default, max, inner }] in design coordinates
//   readInstances(font, axes)            -> { instances: [{ kind: 'instance', id, styleName, location, userLocation, ... }], problems }
//   resolveLocation(font, at, axes)      -> { label, location (design), userLocation }
//   glyphAt(font, glyph, location, opts) -> { layer, weights } or { problem }
//   glyphAtPlaces(font, glyph, places)   -> one read-only report per place (scrubbing, instance comparison)
//
// Instances follow the designspace format 5 spec (fontTools designspaceLib,
// https://fonttools.readthedocs.io/en/latest/designspaceLib/xml.html, read 11
// December 2026): a <dimension> xvalue is a design coordinate, a uservalue is a
// user coordinate mapped to design through the axis <map> elements, and an axis'
// minimum, default and maximum are user coordinates. Master locations in the
// model are design coordinates (src/store/ufo.js).

import { parseXML, elements, firstElement } from './xml.js';
import { designModel } from './variation.js';
import { drawOutSmart } from './smart.js';
import { pathArea, pathDirection, layerBounds, ZERO_AREA } from './model.js';

export const defaultMasterOf = (font) => font.masters.find((m) => m.id === font.defaultMaster) ?? font.masters[0];

const axisMaps = (axis) => [...(axis.inner ?? '').matchAll(/<map\s+input="([^"]+)"\s+output="([^"]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);

/** Piecewise-linear lookup through [x, y] pairs sorted by x, clamped at both ends. */
function piecewise(pairs, value) {
  if (!pairs.length) return value;
  if (value <= pairs[0][0]) return pairs[0][1];
  for (let i = 1; i < pairs.length; i++) {
    const [x0, y0] = pairs[i - 1], [x1, y1] = pairs[i];
    if (value <= x1) return x1 === x0 ? y1 : y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
  }
  return pairs[pairs.length - 1][1];
}

/** A user-space axis value in design coordinates, through the axis's <map> elements (piecewise linear). */
export function mapToDesign(axis, value) {
  return piecewise(axisMaps(axis).sort((p, q) => p[0] - q[0]), value);
}

/** Design-space value -> user-space value, inverting the axis map (piecewise linear). */
export function mapToUser(axis, value) {
  return piecewise(axisMaps(axis).map(([u, d]) => [d, u]).sort((p, q) => p[0] - q[0]), value);
}

/** Axes in design coordinates: [{ tag, name, min, default, max, inner }]. */
export function designAxes(font) {
  const def = defaultMasterOf(font);
  const ds = font.designspace?.axes ?? [];
  const tags = [...new Set([...ds.map((a) => a.tag), ...font.masters.flatMap((m) => Object.keys(m.location ?? {}))])];
  return tags.map((tag) => {
    const a = ds.find((x) => x.tag === tag);
    const vals = font.masters.map((m) => m.location?.[tag]).filter((v) => v != null);
    if (a) {
      const lo = mapToDesign(a, a.minimum), hi = mapToDesign(a, a.maximum);
      return { tag, name: a.name, inner: a.inner, min: Math.min(lo, ...vals), max: Math.max(hi, ...vals), default: def.location?.[tag] ?? mapToDesign(a, a.default) };
    }
    return { tag, name: tag, inner: '', min: Math.min(...vals), max: Math.max(...vals), default: def.location?.[tag] ?? vals[0] };
  });
}

/** The designspace's <instances>, read from the elements the model keeps as written. */
export function readInstances(font, axes = designAxes(font)) {
  const out = [];
  const problems = [];
  for (const xml of font.designspace?.extra ?? []) {
    if (!/^\s*<instances[\s>]/.test(xml)) continue;
    const root = parseXML(xml);
    for (const el of elements(root, 'instance')) {
      const styleName = el.attrs.stylename ?? el.attrs.name ?? 'Instance';
      const loc = {};
      const locEl = firstElement(el, 'location');
      if (!locEl && el.attrs.location) { problems.push(`Instance ${styleName} uses a location label (${el.attrs.location}); labels are not read yet, so it is not exported.`); continue; }
      for (const d of locEl ? elements(locEl, 'dimension') : []) {
        const axis = axes.find((a) => a.name === d.attrs.name || a.tag === d.attrs.name);
        if (!axis) continue;
        if (d.attrs.xvalue != null) loc[axis.tag] = Number(d.attrs.xvalue);
        else if (d.attrs.uservalue != null) loc[axis.tag] = mapToDesign(axis, Number(d.attrs.uservalue));
      }
      for (const a of axes) loc[a.tag] ??= a.default;
      // Two instances with one style name still get ids of their own, so either can be chosen.
      let id = `instance:${styleName}`;
      for (let k = 2; out.some((t) => t.id === id); k++) id = `instance:${styleName}:${k}`;
      out.push({
        kind: 'instance', id, name: el.attrs.name ?? null,
        familyName: el.attrs.familyname ?? font.familyName, styleName,
        styleMapFamilyName: el.attrs.stylemapfamilyname, styleMapStyleName: el.attrs.stylemapstylename,
        postscriptFontName: el.attrs.postscriptfontname,
        location: loc, userLocation: Object.fromEntries(axes.map((a) => [a.tag, mapToUser(a, loc[a.tag])])),
      });
    }
  }
  return { instances: out, problems };
}

/**
 * Where `at` names a place in the designspace: a master (name or id), an instance (style name),
 * or axis values ({ wght: 550 } or "wght=550,wdth=90"). Axis values are user coordinates unless
 * `design` is true; axes left out sit at their default. Values outside an axis are refused, since
 * the model does not extrapolate.
 */
export function resolveLocation(font, at, { axes = designAxes(font), instances = readInstances(font, axes).instances, design = false } = {}) {
  const userOf = (loc) => Object.fromEntries(axes.map((a) => [a.tag, mapToUser(a, loc[a.tag])]));
  if (typeof at === 'string' && !at.includes('=')) {
    const m = font.masters.find((x) => x.id === at || x.name === at);
    if (m) {
      const location = Object.fromEntries(axes.map((a) => [a.tag, m.location?.[a.tag] ?? a.default]));
      return { label: m.name, kind: 'master', location, userLocation: userOf(location) };
    }
    const inst = instances.find((x) => x.styleName === at || x.name === at || x.id === at);
    if (inst) return { label: inst.styleName, kind: 'instance', location: inst.location, userLocation: inst.userLocation };
    throw new Error(`No master or instance ${at}. Masters: ${font.masters.map((x) => x.name).join(', ')}${instances.length ? `. Instances: ${instances.map((x) => x.styleName).join(', ')}` : ''}. Or give axis values, such as ${axes[0]?.tag ?? 'wght'}=${axes[0]?.default ?? 400}.`);
  }
  const given = typeof at === 'string'
    ? Object.fromEntries(at.split(/[,\s]+/).filter(Boolean).map((kv) => { const [k, v] = kv.split('='); return [k, Number(v)]; }))
    : { ...(at ?? {}) };
  const location = {};
  for (const [k, v] of Object.entries(given)) {
    const a = axes.find((x) => x.tag === k || x.name === k);
    if (!a) throw new Error(`No axis ${k}. Axes: ${axes.map((x) => x.tag).join(', ') || 'none'}.`);
    if (!Number.isFinite(v)) throw new Error(`${k}: ${given[k]} is not a number.`);
    const [lo, hi] = design ? [a.min, a.max] : [mapToUser(a, a.min), mapToUser(a, a.max)];
    if (v < lo - 1e-9 || v > hi + 1e-9) throw new Error(`${a.tag}=${v} is outside the axis (${lo} to ${hi}).`);
    location[a.tag] = design ? v : mapToDesign(a, v);
  }
  for (const a of axes) location[a.tag] ??= a.default;
  const label = axes.map((a) => `${a.tag}=${+userOf(location)[a.tag].toFixed(2)}`).join(',');
  return { label, kind: 'location', location, userLocation: userOf(location) };
}

/** Interpolate layers that share their structure; a reason when they do not. */
function blendLayers(layers, weights, glyph) {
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
      ...(first.components?.length ? {
        components: first.components.map((c, i) => ({ ...c, transform: c.transform.map((_, t) => mix((l) => l.components[i].transform[t])) })),
      } : {}),
    },
  };
}

/** The masters an instance at `location` (design coordinates) draws from, with their weights. */
export function mastersAt(font, location, axes = designAxes(font)) {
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
export function glyphAt(font, glyph, location, { axes = designAxes(font), used = mastersAt(font, location, axes), draw = (l, mid) => drawOutSmart(font, { ...l, masterId: mid }) } = {}) {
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
export function glyphAtPlaces(font, glyph, places, { axes = designAxes(font), draw = null } = {}) {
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
