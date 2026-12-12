// Designspace details shared by the UFO reader (src/store/ufo.js), the exporter
// and the agent: axis mapping between user and design coordinates, the axes, the
// named instances and places named by master, instance or axis values.
//
// Instances follow the designspace format 5 spec (fontTools designspaceLib,
// https://fonttools.readthedocs.io/en/latest/designspaceLib/xml.html, read 11
// December 2026): a <dimension> xvalue is a design coordinate, a uservalue is a
// user coordinate mapped to design through the axis <map> elements, and an axis'
// minimum, default and maximum are user coordinates. Master locations in the
// model are design coordinates (src/store/ufo.js).

import { parseXML, elements, firstElement } from './xml.js';

/** A user-space axis value in design coordinates, through the axis's <map> elements (piecewise linear). */
export function mapToDesign(axis, value) {
  const maps = [...axis.inner.matchAll(/<map\s+input="([^"]+)"\s+output="([^"]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]).sort((p, q) => p[0] - q[0]);
  if (!maps.length) return value;
  if (value <= maps[0][0]) return maps[0][1];
  for (let i = 1; i < maps.length; i++) {
    const [x0, y0] = maps[i - 1], [x1, y1] = maps[i];
    if (value <= x1) return y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
  }
  return maps[maps.length - 1][1];
}

/** Design-space value -> user-space value, inverting the axis map (piecewise linear). */
export function mapToUser(axis, value) {
  const maps = [...(axis.inner ?? '').matchAll(/<map\s+input="([^"]+)"\s+output="([^"]+)"/g)].map((m) => [Number(m[2]), Number(m[1])]).sort((p, q) => p[0] - q[0]);
  if (!maps.length) return value;
  if (value <= maps[0][0]) return maps[0][1];
  for (let i = 1; i < maps.length; i++) {
    const [x0, y0] = maps[i - 1], [x1, y1] = maps[i];
    if (value <= x1) return x1 === x0 ? y1 : y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
  }
  return maps[maps.length - 1][1];
}

/** Axes in design coordinates: [{ tag, name, min, default, max, inner }]. */
export function designAxes(font) {
  const def = font.masters.find((m) => m.id === font.defaultMaster) ?? font.masters[0];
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
