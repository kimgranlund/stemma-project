// Designspace details shared by the UFO reader (src/store/ufo.js) and the exporter.

import { parseXML, elements, firstElement, sourceOf } from './xml.js';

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

/**
 * The font's instance records. A font read by readSources has them; a font built in memory
 * with only <instances> XML in designspace.extra gets them parsed from it (not stored);
 * axes ({ tag, name }) name the dimensions.
 */
export function instancesOf(font, axes) {
  if (font.designspace?.instances) return font.designspace.instances;
  const out = [];
  for (const xml of font.designspace?.extra ?? []) {
    if (!/^\s*<instances[\s>]/.test(xml)) continue;
    for (const el of elements(parseXML(xml), 'instance')) out.push(readInstance(xml, el, axes, `inst${out.length + 1}`, {}));
  }
  return out;
}

/**
 * One <instance> as a record. Each coordinate stays in the space it was written in
 * (xvalue design, uservalue user). An instance placed by a location label, or with a
 * yvalue, is kept as written and marked unsupported: it is never edited or retagged.
 */
export function readInstance(text, el, axes, id, links) {
  const src = sourceOf(text, el);
  const { name, familyname, stylename, ...attrs } = el.attrs;
  const base = { id, ...(name != null ? { name } : {}), ...(familyname != null ? { familyName: familyname } : {}), styleName: stylename ?? name ?? 'Instance', attrs, src };
  const locEl = firstElement(el, 'location');
  const dims = locEl ? elements(locEl, 'dimension') : [];
  if (!locEl && el.attrs.location) return { ...base, unsupported: `placed by the location label ${el.attrs.location}` };
  if (dims.some((d) => d.attrs.yvalue != null)) return { ...base, unsupported: 'a yvalue (anisotropic location)' };
  const location = {};
  for (const d of dims) {
    const axis = axes.find((a) => a.name === d.attrs.name || a.tag === d.attrs.name);
    if (!axis) return { ...base, unsupported: `a dimension ${d.attrs.name} that names no axis` };
    if (d.attrs.xvalue != null) location[axis.tag] = { design: Number(d.attrs.xvalue) };
    else if (d.attrs.uservalue != null) location[axis.tag] = { user: Number(d.attrs.uservalue) };
  }
  const extra = elements(el).filter((c) => c.name !== 'location').map((c) => sourceOf(text, c));
  return { ...base, location, extra, ...(links[id] ? { linkedMaster: links[id] } : {}) };
}
