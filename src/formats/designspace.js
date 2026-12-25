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

import { parseXML, elements, firstElement, sourceOf, numberOfText, writableNumber } from './xml.js';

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

/** Whether fvar can hold a user value, head a font revision and post an italic angle: a Fixed, 32 bits with 16 of fraction (OpenType 1.9.1, fvar and "Data types", read 22 December 2026). @param {number} v */
export const fitsAxis = (v) => { const n = Math.round(v * 65536); return n >= -(2 ** 31) && n < 2 ** 31; };

/** Axes in design coordinates: [{ tag, name, min, default, max, inner, discrete? }]. */
export function designAxes(font) {
  const def = font.masters.find((m) => m.id === font.defaultMaster) ?? font.masters[0];
  const ds = font.designspace?.axes ?? [];
  const tags = [...new Set([...ds.map((a) => a.tag), ...font.masters.flatMap((m) => Object.keys(m.location ?? {}))])];
  return tags.map((tag) => {
    const a = ds.find((x) => x.tag === tag);
    const vals = font.masters.map((m) => m.location?.[tag]).filter((v) => v != null);
    if (a) {
      const lo = mapToDesign(a, a.minimum), hi = mapToDesign(a, a.maximum);
      return { tag, name: a.name, inner: a.inner, min: Math.min(lo, ...vals), max: Math.max(hi, ...vals), default: def.location?.[tag] ?? mapToDesign(a, a.default), ...(a.values ? { discrete: true } : {}) };
    }
    return { tag, name: tag, inner: '', min: Math.min(...vals), max: Math.max(...vals), default: def.location?.[tag] ?? vals[0] };
  });
}

/**
 * The designspace's instances as export targets, from the instance records (each coordinate in
 * the space it was written in, or following a linked master). An instance Stemma keeps only as
 * written (a location label, a yvalue) is reported and not exported: unread has its name and that line.
 */
export function readInstances(font, axes = designAxes(font)) {
  const out = [];
  const problems = [];
  /** @type {{ styleName: string, problem: string }[]} */
  const unread = [];
  for (const inst of instancesOf(font, axes)) {
    const styleName = inst.styleName ?? inst.name ?? 'Instance';
    if (inst.unsupported) {
      const problem = `Instance ${styleName} ${inst.unsupported}, which Stemma does not read yet, so it is not exported.`;
      problems.push(problem);
      unread.push({ styleName, problem });
      continue;
    }
    const linked = inst.linkedMaster ? font.masters.find((m) => m.id === inst.linkedMaster) : null;
    const loc = Object.fromEntries(axes.map((a) => {
      if (linked) return [a.tag, linked.location?.[a.tag] ?? a.default];
      const c = inst.location?.[a.tag];
      return [a.tag, c == null ? a.default : c.design != null ? c.design : mapToDesign(a, c.user)];
    }));
    // A place past an axis end is drawn at that end (the model does not extrapolate, and a variable
    // font clamps an out-of-range value: OpenType fvar, "Variation Instance Selection", read
    // 14 December 2026). It is flagged, never drawn silently (#68).
    const outside = linked ? [] : axes.flatMap((a) => {
      // The coordinate as written: a user value is tested against the axis' user range before the
      // map, which clamps it to the map's ends and would hide it.
      const c = inst.location?.[a.tag];
      if (c == null) return [];
      const [v, lo, hi] = c.design != null ? [c.design, a.min, a.max] : [c.user, mapToUser(a, a.min), mapToUser(a, a.max)];
      if (!(v < lo - 1e-9 || v > hi + 1e-9)) return [];
      const u = c.design != null ? mapToUser(a, v) : v;
      const [ulo, uhi] = [mapToUser(a, a.min), mapToUser(a, a.max)];
      return [`${a.tag} ${+u.toFixed(2)}${c.design != null ? ` (design ${+v.toFixed(2)})` : ''} is outside the axis (${+ulo.toFixed(2)} to ${+uhi.toFixed(2)})`];
    });
    const said = outside.length ? `Instance ${styleName} sits outside its axes (${outside.join('; ')}): it is drawn at the axis end.` : null;
    if (said) problems.push(said);
    // A place that is text or missing its number (uservalue="wide", 1e999). A map gives it the axis's end, so what is written is looked at.
    const lost = linked ? undefined : axes.find((a) => { const c = inst.location?.[a.tag]; return c != null && !Number.isFinite(c.design ?? c.user); });
    const attrs = inst.attrs ?? {};
    // Two instances with one style name still get ids of their own, so either can be chosen.
    let id = `instance:${styleName}`;
    for (let k = 2; out.some((t) => t.id === id); k++) id = `instance:${styleName}:${k}`;
    out.push({
      kind: 'instance', id, instanceId: inst.id, name: inst.name ?? null,
      familyName: inst.familyName ?? font.masters.find((/** @type {any} */ m) => m.id === font.defaultMaster)?.ufo?.fontinfo?.familyName ?? font.familyName, styleName,
      styleMapFamilyName: attrs.stylemapfamilyname, styleMapStyleName: attrs.stylemapstylename,
      postscriptFontName: attrs.postscriptfontname,
      ...(attrs.filename != null ? { fileName: attrs.filename } : {}),
      location: loc, userLocation: Object.fromEntries(axes.map((a) => [a.tag, mapToUser(a, loc[a.tag])])),
      ...(lost ? { noPlace: { problem: `Instance ${styleName} has a place on ${lost.name} (${lost.tag}) that is not a number, so it is not exported.`, said } } : {}),
      ...(outside.length ? { outside: `${outside.join('; ')}; drawn at the axis end` } : {}),
    });
  }
  return { instances: out, problems, unread };
}

/**
 * Where `at` names a place in the designspace: a master or an instance by id
 * (an instance's designspace id or export id) or by name,
 * or axis values ({ wght: 550 } or "wght=550,wdth=90"). Axis values are user coordinates unless
 * `design` is true; axes left out sit at their default. Values outside an axis are refused, since
 * the model does not extrapolate.
 */
export function resolveLocation(font, at, { axes = designAxes(font), instances = readInstances(font, axes).instances, design = false } = {}) {
  const userOf = (loc) => Object.fromEntries(axes.map((a) => [a.tag, mapToUser(a, loc[a.tag])]));
  if (typeof at === 'string' && !at.includes('=')) {
    // Stable ids first (a master's id, an instance's designspace id or export id), then names,
    // so an instance named like a master, or two instances with one name, are still told apart.
    const m = font.masters.find((x) => x.id === at);
    const inst = m ? null : instances.find((x) => x.instanceId === at || x.id === at);
    const master = m ?? (inst ? null : font.masters.find((x) => x.name === at));
    if (master) {
      const location = Object.fromEntries(axes.map((a) => [a.tag, master.location?.[a.tag] ?? a.default]));
      return { label: master.name, kind: 'master', location, userLocation: userOf(location) };
    }
    const named = inst ?? instances.find((x) => x.styleName === at || x.name === at);
    if (named) return { label: named.styleName, kind: 'instance', id: named.instanceId ?? named.id, location: named.location, userLocation: named.userLocation, ...(named.outside ? { outside: named.outside } : {}) };
    throw new Error(`No master or instance ${at}. Masters: ${font.masters.map((x) => x.name).join(', ')}${instances.length ? `. Instances: ${instances.map((x) => x.styleName).join(', ')}` : ''}. Or give axis values, such as ${axes[0]?.tag ?? 'wght'}=${axes[0]?.default ?? 400}.`);
  }
  const given = typeof at === 'string'
    ? Object.fromEntries(at.split(/[,\s]+/).filter(Boolean).map((kv) => { const [k, v] = kv.split('='); return [k, Number(v)]; }))
    : { ...(at ?? {}) };
  const location = /** @type {Record<string, any>} */ ({});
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

/**
 * The font's instance records. A font read by readSources has them; a font built in memory
 * with only <instances> XML in designspace.extra gets them parsed from it (not stored);
 * axes ({ tag, name }) name the dimensions.
 */
function instancesOf(font, axes) {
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
 * yvalue, is kept as written and marked unsupported: it is never edited, but for the name of an axis that is renamed.
 * One that is no number (wide, 1e999, no text) is NaN with its text, so that a save after an edit still has it.
 */
export function readInstance(text, el, axes, id, links) {
  const src = sourceOf(text, el);
  const { name, familyname, stylename, ...attrs } = el.attrs;
  const base = { id, ...(name != null ? { name } : {}), ...(familyname != null ? { familyName: familyname } : {}), styleName: stylename ?? name ?? 'Instance', attrs, src };
  const locEl = firstElement(el, 'location');
  const dims = locEl ? elements(locEl, 'dimension') : [];
  if (!locEl && el.attrs.location) return { ...base, unsupported: `is placed by the location label ${el.attrs.location}` };
  if (dims.some((d) => d.attrs.yvalue != null)) return { ...base, unsupported: 'uses a yvalue (anisotropic location)' };
  const location = /** @type {Record<string, any>} */ ({});
  for (const d of dims) {
    const axis = axes.find((a) => a.name === d.attrs.name || a.tag === d.attrs.name);
    if (!axis) return { ...base, unsupported: `uses a dimension ${d.attrs.name} that names no axis` };
    const key = d.attrs.xvalue != null ? 'xvalue' : 'uservalue', text = d.attrs[key];
    if (text == null) continue;
    const v = writableNumber(text);
    location[axis.tag] = { [key === 'xvalue' ? 'design' : 'user']: v, ...(Number.isNaN(v) ? { text } : {}) };
  }
  const extra = elements(el).filter((c) => c.name !== 'location').map((c) => sourceOf(text, c));
  return { ...base, location, extra, ...(links[id] ? { linkedMaster: links[id] } : {}) };
}

/** The designspace lib key that names the feature(s) rules compile to (fontTools varLib, read 12 December 2026). */
const FEATURE_TAG_KEY = 'com.github.fonttools.varLib.featureVarsFeatureTag';

/**
 * The designspace's <rules>, as fontTools designspaceLib reads them (4.69.1, read 12 December 2026):
 * { featureTags, rules: [{ name, conditionSets: [[{ tag, min, max }]], subs: [[from, to]] }], problems }.
 * Condition values are design coordinates, by axis name (varLib normalises them against each axis's
 * design minimum, default and maximum); a missing minimum or maximum is open on that side. The feature
 * is rvrn, or rclt when <rules processing="last">, unless the lib key above names others.
 * @param {any} font
 * @param {{ tag: string, name: string }[]} [axes]
 */
export function readRules(font, axes = designAxes(font)) {
  const extra = font.designspace?.extra ?? [];
  const problems = [];
  const rules = [];
  let last = false;
  for (const raw of extra) {
    if (!/^\s*<rules[\s>]/.test(raw)) continue;
    const root = parseXML(raw);
    if (root.attrs.processing === 'last') last = true;
    for (const r of elements(root, 'rule')) {
      const name = r.attrs.name ?? `rule ${rules.length + 1}`;
      const sets = elements(r, 'conditionset');
      // designspaceLib reads bare <condition>s outside a set as one set (format 3).
      const bare = elements(r, 'condition');
      const conditionSets = [];
      let bad = null;
      for (const cs of bare.length ? [...sets, { children: bare }] : sets) {
        const set = [];
        for (const c of elements(/** @type {any} */ (cs), 'condition')) {
          const axis = axes.find((a) => a.name === c.attrs.name) ?? axes.find((a) => a.tag === c.attrs.name);
          if (!axis) { bad = `a condition on ${c.attrs.name}, which is not an axis here`; continue; }
          const min = c.attrs.minimum == null ? null : numberOfText(c.attrs.minimum);
          const max = c.attrs.maximum == null ? null : numberOfText(c.attrs.maximum);
          if (min == null && max == null) { bad = `a condition on ${c.attrs.name} with neither minimum nor maximum`; continue; }
          set.push({ tag: axis.tag, min, max });
        }
        conditionSets.push(set);
      }
      const subs = elements(r, 'sub').map((s) => [s.attrs.name, s.attrs.with]);
      if (bad) { problems.push(`Rule ${name} has ${bad}, so it is left out.`); continue; }
      rules.push({ name, conditionSets, subs });
    }
  }
  const lib = extra.find((x) => /^\s*<lib[\s>]/.test(x));
  const tagged = lib ? new RegExp(`<key>${FEATURE_TAG_KEY.replace(/\./g, '\\.')}</key>\\s*<string>([^<]*)</string>`).exec(lib) : null;
  const featureTags = tagged ? [...new Set(tagged[1].split(',').map((t) => t.trim()).filter(Boolean))].sort() : [last ? 'rclt' : 'rvrn'];
  return { featureTags, rules, problems };
}

/**
 * The swaps the rules make at a design location, in rule and <sub> order, for glyphs the font has
 * (ufo2ft instantiator process_rules_swaps and designspaceLib evaluateRule, read 12 December 2026).
 * @param {{ conditionSets: { tag: string, min: number | null, max: number | null }[][], subs: string[][] }[]} rules
 * @param {Record<string, number>} location design coordinates by axis tag
 * @param {Set<string>} glyphNames
 * @returns {string[][]}
 */
export function ruleSwapsAt(rules, location, glyphNames) {
  const holds = (c) => { const v = location[c.tag]; return (c.min == null || c.min <= v) && (c.max == null || v <= c.max); };
  const swaps = [];
  for (const r of rules) {
    if (!r.conditionSets.some((set) => set.every(holds))) continue;
    for (const [from, to] of r.subs) if (glyphNames.has(from)) swaps.push([from, to]);
  }
  return swaps;
}
