// Live smart components: a part glyph with axes, smart layers at locations on
// them, and placements (components) with values. See docs/design/smart-components.md.
//
//   glyph.axes                   [{ name, min, max }]
//   layer.location               { Height: 100 } where a master or smart layer sits; an axis left out
//                                sits at max on a master layer (Glyphs: an omitted pole on the default
//                                layer is the top) and at the master layer's value on a smart layer
//   glyph.smartLayers[masterId]  [{ id: 's1', masterId, location, width, paths, components, ... }]
//   component.values             { Height: 80 }; an axis left out sits at the master layer's value
//
// smartBase() draws a part at a placement's values: the master layer and that
// master's smart layers are the masters of a VariationModel (normalised as
// glyphsLib 6.17.2 builder/smart_components.py does, extrapolation on), and
// every point coordinate is interpolated. Nested smart placements inside a part
// are drawn out first, in every layer, so their points interpolate too.

import { VariationModel, normalizeValue } from './variation.js';

const models = new WeakMap(); // glyph -> Map(masterId -> { model, layers, triples } | null)

export const isSmart = (glyph) => !!glyph?.axes?.length;

/** Where a layer sits, every axis filled in. */
export function layerLocation(glyph, layer, master = layer) {
  const out = {};
  for (const a of glyph.axes ?? []) {
    const own = layer.location?.[a.name];
    out[a.name] = own ?? (layer === master ? a.max : layerLocation(glyph, master)[a.name]);
  }
  return out;
}

function modelFor(font, glyph, masterId) {
  let perMaster = models.get(glyph);
  if (!perMaster) models.set(glyph, (perMaster = new Map()));
  if (perMaster.has(masterId)) return perMaster.get(masterId);
  const master = glyph.layers[masterId];
  const smart = glyph.smartLayers?.[masterId] ?? [];
  let entry = null;
  if (master && smart.length) {
    const def = layerLocation(glyph, master);
    const triples = Object.fromEntries(glyph.axes.map((a) => [a.name, [Math.min(a.min, def[a.name]), def[a.name], Math.max(a.max, def[a.name])]]));
    const layers = [master, ...smart];
    const locations = layers.map((l) => {
      const loc = layerLocation(glyph, l, master);
      return Object.fromEntries(glyph.axes.map((a) => [a.name, normalizeValue(loc[a.name], triples[a.name], true)]));
    });
    try {
      entry = { model: new VariationModel(locations, { axisOrder: glyph.axes.map((a) => a.name), extrapolate: true }), layers, triples };
    } catch (err) {
      entry = { error: err.message };
    }
  }
  perMaster.set(masterId, entry);
  return entry;
}

/** A layer's outline as one flat list of points, nested smart placements drawn out. */
function flatPaths(font, layer, depth) {
  const out = layer.paths.map((p) => ({ ...p, points: p.points.map((q) => ({ ...q })) }));
  for (const c of layer.components ?? []) {
    const g = font.glyphs[c.base];
    if (!isSmart(g)) continue;
    const base = smartBase(font, c.base, layer.masterId, c.values, depth + 1);
    if (!base) continue;
    for (const p of base.paths) out.push({ ...p, id: `${c.id}:${p.id}`, points: p.points.map((q) => ({ ...q, id: `${c.id}:${q.id}`, ...apply(c.transform, q) })) });
  }
  return out;
}

const apply = ([a, b, c, d, e, f], p) => ({ x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f });

/**
 * The part glyph `name` in `masterId`, drawn at `values`: a layer whose paths are
 * interpolated and whose plain components are the master layer's. The master
 * layer itself when the glyph has no axes or no smart layers in that master.
 * Incompatible layers (point counts differ) draw the master layer, with
 * `smartProblem` set.
 */
export function smartBase(font, name, masterId, values = {}, depth = 0) {
  const glyph = font.glyphs[name];
  const master = glyph?.layers[masterId];
  if (!master || depth > 16) return master ?? null;
  if (!isSmart(glyph)) return master;
  const hasNestedSmart = (master.components ?? []).some((c) => isSmart(font.glyphs[c.base]));
  const entry = modelFor(font, glyph, masterId);
  if (!entry) return hasNestedSmart ? { ...master, paths: flatPaths(font, master, depth), components: plain(font, master) } : master;
  if (entry.error) return { ...master, smartProblem: entry.error };
  const flats = entry.layers.map((l) => flatPaths(font, l, depth));
  const count = (ps) => ps.map((p) => p.points.length).join(',');
  if (flats.some((f) => count(f) !== count(flats[0]))) return { ...master, smartProblem: `the smart layers of ${name} are not compatible with its master layer` };
  const loc = Object.fromEntries(glyph.axes.map((a) => [a.name, normalizeValue(values?.[a.name] ?? entry.triples[a.name][1], entry.triples[a.name], true)]));
  const coords = entry.model.interpolateFromMasters(loc, flats.map((f) => f.flatMap((p) => p.points.flatMap((q) => [q.x, q.y]))));
  let k = 0;
  const paths = flats[0].map((p) => ({ ...p, points: p.points.map((q) => ({ ...q, x: coords[k++], y: coords[k++] })) }));
  const width = entry.model.interpolateFromMasters(loc, entry.layers.map((l) => l.width ?? 0));
  return { ...master, width, paths, components: plain(font, master) };
}

const plain = (font, layer) => (layer.components ?? []).filter((c) => !isSmart(font.glyphs[c.base]));

/** Every smart placement in a layer drawn out into paths (for files that other tools read). */
export function drawOutSmart(font, layer) {
  const smart = (layer.components ?? []).filter((c) => isSmart(font.glyphs[c.base]));
  if (!smart.length) return layer;
  const paths = [...layer.paths];
  for (const c of smart) {
    const base = smartBase(font, c.base, layer.masterId, c.values);
    if (!base) continue;
    const flips = c.transform[0] * c.transform[3] - c.transform[1] * c.transform[2] < 0;
    for (const p of base.paths) {
      let points = p.points.map((q) => ({ ...q, id: `${c.id}-${q.id}`, ...apply(c.transform, q) }));
      if (flips) points = reversePoints(points, p.closed);
      paths.push({ ...p, id: `${c.id}-${p.id}`, points });
    }
  }
  const keep = (layer.components ?? []).filter((c) => !smart.includes(c));
  const nested = smart.flatMap((c) => (smartBase(font, c.base, layer.masterId, c.values)?.components ?? []).map((n) => ({ ...n, id: `${c.id}-${n.id}`, transform: compose(c.transform, n.transform) })));
  return { ...layer, paths, components: [...keep, ...nested] };
}

const compose = ([a, b, c, d, e, f], [A, B, C, D, E, F]) => [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];

/** Reverse a path's direction, keeping its first point first (a closed path's start node stays the start). */
function reversePoints(points, closed) {
  return closed ? [points[0], ...points.slice(1).reverse()] : [...points].reverse();
}

/** Open-check problems: part glyphs whose smart layers cannot be interpolated in some master. */
export function smartProblems(font) {
  const out = [];
  for (const g of Object.values(font.glyphs)) {
    if (!isSmart(g)) continue;
    const bad = font.masters.filter((m) => smartBase(font, g.name, m.id)?.smartProblem).map((m) => m.name);
    if (bad.length) out.push({ glyph: g.name, problem: `${smartBase(font, g.name, font.masters.find((m) => m.name === bad[0]).id).smartProblem} (${bad.join(', ')})`, fix: 'Placements draw the part at its master shape until every smart layer has the same paths and nodes as the master layer.' });
  }
  return out;
}
