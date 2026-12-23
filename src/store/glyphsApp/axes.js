// Axis mappings and instances of a .glyphs file (Glyphs 3 shape; Glyphs 2 files arrive
// upgraded by glyphs2.js), as glyphsLib 6.17.2 builds them for fontmake (minimal mode).
// A port of builder/axes.py (to_designspace_axes, AxisDefinition.get_user_loc,
// update_mapping_from_instances, _choose_instance_or_master_mapping, _extend_to_masters,
// _trim_to_masters) and builder/instances.py (_to_designspace_instance) with
// builder/names.py (build_stylemap_names), read on 12 December 2026.
//
// The mapping of an axis comes from, in order:
//   the font's Axis Mappings parameter  { tag: { user: design } }
//   Axis Location on every master       [{ Axis, Location }]: each master's user location
//   the instances                       weight and width class (or Axis Location) against their design location
// Without any of them the axis is an identity (design values are user values).
// Disabled custom parameters count as absent, as in glyphsLib's minimal mode.

import { numberOr } from './glyphs2.js';
import { propertyValue, variableSettingInfo } from './customParams.js';

const WEIGHT_CODES = { Thin: 100, ExtraLight: 200, UltraLight: 200, Light: 300, Normal: 400, Regular: 400, Medium: 500, DemiBold: 600, SemiBold: 600, Bold: 700, UltraBold: 800, ExtraBold: 800, Black: 900, Heavy: 900 };
const WIDTH_CODES = { 'Ultra Condensed': 1, 'Extra Condensed': 2, Condensed: 3, SemiCondensed: 4, 'Medium (normal)': 5, 'Semi Expanded': 6, Expanded: 7, 'Extra Expanded': 8, 'Ultra Expanded': 9 };
const WIDTH_CLASS_TO_VALUE = { 1: 50, 2: 62.5, 3: 75, 4: 87.5, 5: 100, 6: 112.5, 7: 125, 8: 150, 9: 200 };

/** An enabled custom parameter's value, or undefined. */
function param(list, name) {
  const p = (list ?? []).find((x) => x.name === name && String(x.disabled ?? '0') !== '1');
  return p?.value;
}

/** fontTools' floatToFixedToFloat(v, 16): the value as fvar can hold it. */
const fixed16 = (v) => Math.round(v * 65536) / 65536;

/** Whether fvar can hold a user value: a Fixed, 32 bits with 16 of fraction (OpenType 1.9.1, fvar and "Data types", read 22 December 2026). @param {number} v */
export const fitsAxis = (v) => { const n = Math.round(v * 65536); return n >= -(2 ** 31) && n < 2 ** 31; };

/** What axisNumbers.js found: on an instance, the axes, by number, whose map it makes no point of; on a master, the axes it has no Axis Location for; on the font, the axes read without any Axis Location and without the Axis Mappings. */
export const REPLACED = Symbol('replaced'), NO_LOCATION = Symbol('no location'), NO_LOCATIONS = Symbol('no locations'), NO_MAPPING = Symbol('no mapping');

/** fontTools.varLib.models.piecewiseLinearMap. */
export function piecewiseLinearMap(v, mapping) {
  const keys = Object.keys(mapping).map(Number).sort((a, b) => a - b);
  if (!keys.length) return v;
  const at = (k) => mapping[k] ?? mapping[String(k)];
  if (keys.includes(v)) return at(v);
  const k0 = keys[0], k1 = keys[keys.length - 1];
  if (v < k0) return v + at(k0) - k0;
  if (v > k1) return v + at(k1) - k1;
  const a = Math.max(...keys.filter((k) => k < v)), b = Math.min(...keys.filter((k) => k > v));
  return at(a) + ((at(b) - at(a)) * (v - a)) / (b - a);
}

/** A Glyphs weight or width string (or number) -> user location; null when the string is not one of Glyphs'. */
function userLocFromCode(tag, value) {
  const lookup = (codes, v) => codes[v] ?? codes[String(v).split(/\s+/).join('')] ?? Object.entries(codes).find(([k]) => k.replace(/\s+/g, '') === String(v).replace(/\s+/g, ''))?.[1];
  if (tag === 'wght') {
    const n = value === undefined || value === null ? 400 : /^-?\d+(\.\d+)?$/.test(String(value)) ? Math.trunc(Number(value)) : lookup(WEIGHT_CODES, value);
    return Number.isFinite(n) ? n : null;
  }
  const c = value === undefined || value === null ? 5 : /^\d+$/.test(String(value)) ? Number(value) : lookup(WIDTH_CODES, value);
  return c == null ? null : WIDTH_CLASS_TO_VALUE[c] ?? null;
}

/**
 * glyphsLib's AxisDefinition for each axis: { name, tag, index }. A master or instance is
 * { axesValues, customParameters, weightClass?, widthClass?, isInstance }.
 */
export function designLoc(obj, axis) {
  const v = obj.axesValues?.[axis.index];
  return v === undefined ? (axis.index < 2 ? 100 : 0) : numberOr(v, 0);
}

function axisLocationCP(obj, axis) {
  const loc = param(obj.customParameters, 'Axis Location');
  if (!Array.isArray(loc)) return null;
  const e = loc.find((x) => x.Axis === axis.name);
  return e && e.Location !== undefined ? numberOr(e.Location) : null;
}

/** AxisDefinition.get_user_loc. Masters carry Glyphs' default weight and width names ("Regular", normal). */
function userLoc(obj, axis) {
  let u = axis.tag === 'wght' ? 400 : designLoc(obj, axis);
  if (axis.tag === 'wght' || axis.tag === 'wdth') {
    const code = axis.tag === 'wght' ? (obj.isInstance ? obj.weightClass : obj.weight) : (obj.isInstance ? obj.widthClass : obj.width);
    const v = userLocFromCode(axis.tag, code);
    if (v != null) u = v;
    const cls = param(obj.customParameters, axis.tag === 'wght' ? 'weightClass' : 'widthClass');
    if (cls !== undefined && Number.isFinite(Number(cls))) u = axis.tag === 'wght' ? Math.trunc(Number(cls)) : WIDTH_CLASS_TO_VALUE[Math.trunc(Number(cls))] ?? u;
  }
  const al = axisLocationCP(obj, axis);
  return al == null ? u : al;
}

const isIdentity = (m) => Object.entries(m).every(([u, d]) => Number(u) === d);
/** Whether design values reach from the lowest location to the highest. @param {number[]} design @param {number[]} locs */
export const covers = (design, locs) => design.length > 0 && Math.min(...design) <= Math.min(...locs) && Math.max(...locs) <= Math.max(...design);
const reverse = (m) => Object.fromEntries(Object.entries(m).sort((a, b) => Number(a[0]) - Number(b[0])).map(([u, d]) => [d, Number(u)]));
const interpolatedUserLoc = (m, d) => fixed16(piecewiseLinearMap(d, reverse(m)));

function extendToMasters(tag, mapping, masterLocs) {
  const points = Object.entries(mapping).map(([u, d]) => [d, Number(u)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const first = Math.min(...masterLocs), last = Math.max(...masterLocs);
  if (points.length < 2 || !points.some(([d]) => first <= d && d <= last)) return null;
  const valid = tag === 'wght' ? (v) => v >= 1 && v <= 1000 : tag === 'wdth' ? (v) => v > 0 : () => true;
  const out = { ...mapping };
  for (const d of [first, last]) {
    let seg;
    if (d < points[0][0]) seg = points.slice(0, 2);
    else if (d > points[points.length - 1][0]) seg = points.slice(-2);
    else continue;
    const [[d0, u0], [d1, u1]] = seg;
    if (!(d0 < d1 && u0 !== u1)) return null;
    const u = fixed16(u0 + ((d - d0) * (u1 - u0)) / (d1 - d0));
    if (!valid(u) || !fitsAxis(u)) return null;
    out[u] = d;
  }
  return out;
}

function trimToMasters(mapping, masterLocs) {
  const first = Math.min(...masterLocs), last = Math.max(...masterLocs);
  const trimmed = Object.fromEntries(Object.entries(mapping).filter(([, d]) => first <= d && d <= last));
  if (Object.keys(trimmed).length === Object.keys(mapping).length) return { ...mapping };
  for (const d of [first, last]) if (!Object.values(trimmed).includes(d)) trimmed[interpolatedUserLoc(mapping, d)] = d;
  return trimmed;
}

const sameMapping = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([u, d]) => b[u] === d);

/** Is an instance built? Glyphs reads both exports = 0 and active = 0 as off; variable-font settings are not instances. */
export function instanceActive(inst) {
  return String(inst.exports ?? '1') !== '0' && String(inst.active ?? '1') !== '0' && inst.type !== 'variable';
}

/**
 * The designspace axes: [{ name, tag, min, max, default, map: [[user, design]] | null }] in user
 * space, and the tags whose instances' user locations the map does not give back.
 * masters: [{ ...Glyphs master, location: { axisName: design } }], def: the default master.
 */
export function designspaceAxes(src, axes, masters, def) {
  const custom = param(src.customParameters, 'Axis Mappings');
  const active = (src.instances ?? []).filter(instanceActive).map((i) => ({ ...i, isInstance: true }));
  const usesAxisLocation = axes.length > 0 && masters.every((m) => Array.isArray(param(m.customParameters, 'Axis Location')));
  const out = [];
  const unmapped = new Set();
  axes.forEach((a, index) => {
    const axis = { ...a, index };
    const instances = active.filter((i) => !i[REPLACED]?.includes(index)); // a value put in for one that cannot be read maps nothing
    const masterLocs = masters.map((m) => designLoc(m, axis));
    const regularDesign = designLoc(def, axis);
    let mapping, regularUser, wanted = false;
    const mapped = custom && typeof custom === 'object';
    if (mapped && !custom[axis.tag]) return; // glyphsLib skips an axis the Axis Mappings leave out
    if (mapped && !src[NO_MAPPING]?.has(axis.tag) && Object.keys(custom[axis.tag]).length) {
      mapping = Object.fromEntries(Object.entries(custom[axis.tag]).map(([u, d]) => [Number(u), numberOr(d)]));
      regularUser = piecewiseLinearMap(regularDesign, reverse(mapping));
    } else if (usesAxisLocation && !src[NO_LOCATIONS]?.has(axis.name)) {
      mapping = {};
      for (const m of masters) if (!m[NO_LOCATION]?.includes(axis.name)) mapping[userLoc(m, axis)] = designLoc(m, axis);
      for (const i of instances) { const u = axisLocationCP(i, axis); if (u != null) mapping[u] = designLoc(i, axis); }
      const trimmed = trimToMasters(mapping, masterLocs);
      if (!sameMapping(trimmed, mapping)) unmapped.add(axis.tag);
      mapping = trimmed;
      regularUser = def[NO_LOCATION]?.includes(axis.name) ? piecewiseLinearMap(regularDesign, reverse(mapping)) : userLoc(def, axis);
    } else {
      const fromInstances = {};
      for (const i of instances) { const u = userLoc(i, axis); if (u != null) fromInstances[u] = designLoc(i, axis); }
      const fromMasters = Object.fromEntries(masterLocs.map((d) => [d, d]));
      let unm = false;
      if (!Object.keys(fromInstances).length) mapping = fromMasters;
      else if (isIdentity(fromInstances)) { mapping = fromMasters; unm = !covers(Object.values(fromMasters), Object.values(fromInstances)); }
      else {
        let im = fromInstances;
        let usable = true;
        if (!covers(Object.values(im), masterLocs)) { const ext = extendToMasters(axis.tag, im, masterLocs); if (ext) im = ext; else { mapping = fromMasters; unm = true; usable = false; } }
        if (usable) {
          mapping = trimToMasters(im, masterLocs);
          unm = !sameMapping(mapping, im);
          if (!Object.values(mapping).includes(regularDesign)) mapping[interpolatedUserLoc(mapping, regularDesign)] = regularDesign;
        }
      }
      if (unm) unmapped.add(axis.tag);
      wanted = unm && !isIdentity(fromInstances);
      regularUser = piecewiseLinearMap(regularDesign, reverse(mapping));
    }
    const users = Object.keys(mapping).map(Number);
    const min = Math.min(...users), max = Math.max(...users);
    const identity = isIdentity(mapping);
    // glyphsLib keeps every axis the Axes parameter (Glyphs 3's axes) names, even one that does
    // nothing. A Glyphs 2 file without one has the default axes (glyphs2.js marks them implicit,
    // with their default user location): one is kept when it spans a range, sits off that location,
    // has a map, or its instances map it in a way the masters do not give back.
    if (axis.implicit != null && min === max && min === Number(axis.implicit) && identity && !wanted) return;
    out.push({ name: axis.name, tag: axis.tag, hidden: axis.hidden, min, max, default: Math.min(max, Math.max(min, regularUser)), map: identity ? null : Object.entries(mapping).map(([u, d]) => [Number(u), d]).sort((x, y) => x[0] - y[0]) });
  });
  // No axis left: glyphsLib's last resort, a Weight axis at 400 that does nothing (fontmake issue 644).
  if (!out.length && axes.length) { const w = axes.find((a) => a.tag === 'wght') ?? axes[0]; out.push({ name: w.name, tag: w.tag, hidden: w.hidden, min: 400, max: 400, default: 400, map: null }); }
  return { axes: out, unmapped };
}

/** glyphsLib's _get_linked_style and build_stylemap_names. */
function stylemapNames(familyName, styleName, isBold, isItalic, linkStyle) {
  const styleMapStyleName = [isBold ? 'bold' : '', isItalic ? 'italic' : ''].filter(Boolean).join(' ') || 'regular';
  let linked = linkStyle;
  if (!linked || linked === 'Regular') {
    const parts = [];
    let isRegular = !(isBold || isItalic), bold = isBold, italic = isItalic;
    for (const part of String(styleName).split(/\s+/).filter(Boolean).reverse()) {
      if (part === 'Regular' && isRegular) isRegular = false;
      else if (part === 'Bold' && bold) bold = false;
      else if (part === 'Italic' && italic) italic = false;
      else parts.unshift(part);
    }
    linked = parts.join(' ');
  }
  return { styleMapFamilyName: linked ? `${familyName ?? ''} ${linked}` : familyName, styleMapStyleName };
}

/** A localised property's value (dflt or ENG first), or a plain one. */
function property(list, key) {
  return propertyValue(list, key);
}

/**
 * The active instances as designspace instances: { familyName, styleName, postscriptFontName,
 * styleMapFamilyName, styleMapStyleName, location: { axisName: design } }, on the axes kept.
 */
export function designspaceInstances(src, axes, kept, unmapped, family) {
  const tags = new Map(kept.map((a) => [a.tag, a]));
  return (src.instances ?? []).filter(instanceActive).map((inst) => {
    const familyName = property(inst.properties, 'familyNames') ?? param(inst.customParameters, 'familyName') ?? family;
    const styleName = String(inst.name ?? 'Regular');
    const location = {};
    axes.forEach((a, index) => {
      const k = tags.get(a.tag);
      if (!k) return;
      let d = designLoc(inst, { ...a, index });
      if (unmapped.has(a.tag)) {
        const ds = k.map ? k.map.map(([, x]) => x) : [k.min, k.max];
        const lo = Math.min(...ds), hi = Math.max(...ds);
        if ((d < lo || d > hi) && lo === hi) d = lo;
      }
      location[a.name] = d;
    });
    const isBold = String(inst.isBold ?? '0') === '1', isItalic = String(inst.isItalic ?? '0') === '1';
    return {
      familyName, styleName,
      postscriptFontName: property(inst.properties, 'variablePostscriptFontName') ?? property(inst.properties, 'postscriptFontName') ?? param(inst.customParameters, 'postscriptFontName') ?? null,
      ...stylemapNames(familyName, styleName, isBold, isItalic, inst.linkStyle),
      location,
    };
  });
}

/**
 * The Glyphs 3 variable font settings (instances with type = variable) as designspace <variable-font>s, as
 * glyphsLib 6.17.2 _to_designspace_varfont makes them (builder/instances.py, read 13 December 2026): one per
 * active setting, named after it, over every designspace axis in full, with the file name of its fileName
 * parameter, else the family name, "-" and the setting's name unless it is Regular, and "VF", spaces taken out
 * (Rubik's Regular gives RubikVF). Its parameters and properties become its public.fontInfo.
 * @param {any} src the .glyphs document
 * @param {{ name: string }[]} kept the designspace axes
 * @param {string} family the font's family name
 * @returns {{ name: string, number: number, filename: string, axes: string[], info: Record<string, any>, mapped: Set<string> }[]} number: which instance of the file it is, from 1
 */
export function variableFontSettings(src, kept, family) {
  return (src.instances ?? []).map((inst, i) => ({ inst, number: i + 1 })).filter(({ inst }) => inst.type === 'variable' && String(inst.exports ?? '1') !== '0' && String(inst.active ?? '1') !== '0').map(({ inst, number }) => {
    const name = String(inst.name ?? 'Regular');
    const fileParam = (inst.customParameters ?? []).find((p) => p.name === 'fileName' && String(p.disabled ?? '0') !== '1');
    const filename = fileParam ? String(fileParam.value) : `${family}${name !== 'Regular' ? `-${name}` : ''}VF`.replace(/ /g, '');
    const { info, mapped } = variableSettingInfo(inst);
    if (fileParam) mapped.add('fileName');
    return { name, number, filename, axes: kept.map((a) => a.name), info, mapped };
  });
}

