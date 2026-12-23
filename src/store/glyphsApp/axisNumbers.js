// The numbers of a .glyphs file that say where a master or an instance is on an axis, made sound before anything reads
// them: the locations, the axes' ranges and their maps are each made from the file's values, so one mended later would
// leave the others (docs/design/stemma-project-folder.md, 22 December 2026, #910). A layer's numbers are checked in
// readGlyphs.js, where the layer is left out.
//
//   an axis value       replaced by the one Glyphs gives a missing one; an instance's then makes no point of a map,
//                       nor does one whose other numbers here are bad and left no user location
//   Axis Location       not used; when the rest no longer reach every master, no Axis Location is used on that axis
//   a master's weight or width class   the same, where it stands for an Axis Location the master does not have
//   Axis Mappings       the pair is left out; when the rest no longer reach every master, the axis has no mapping
//   an instance's weight or width class   not used
//
// What axes.js has to know of it goes under the symbols it exports, which no key of a file can be.
//
// Exports: withAxisNumbers, finiteDesignspace, badDesign.

import { numberOrText, AXIS_FIELDS } from './glyphs2.js';
import { designLoc, covers, instanceActive, REPLACED, NO_LOCATION, NO_LOCATIONS, NO_MAPPING } from './axes.js';
import { fitsAxis } from '../../formats/designspace.js';
import { UnreadNumber } from '../../formats/plist.js';

/** Whether a design value can be written: formatNumber (src/formats/xml.js) multiplies it by a million. @param {any} n */
const writable = (n) => Number.isFinite(n) && Number.isFinite(n * 1e6);
/** A number's text when it is none or one that ok refuses, else undefined. @param {any} v @param {(n: number) => boolean} ok @returns {string | undefined} */
const badText = (v, ok) => { const n = numberOrText(v); return n instanceof UnreadNumber ? n.text : ok(n) ? undefined : String(v); };
/** The text of a bad design value. It is no value of the font's own axis, so only its size as a number counts. @param {any} v */
export const badDesign = (v) => badText(v, writable);
/** The text of a bad user value, which the font holds as it is. @param {any} v */
const badUser = (v) => badText(v, fitsAxis);
/** The text of a bad weight or width class in a field, where a name such as "SemiBold" is none. @param {any} v */
const badClass = (v) => (typeof v === 'object' || /^\s*[-+.]?\d/.test(String(v)) ? badUser(v) : undefined);
/** The axes whose user value comes from a class: the parameter, and the field of a master and of an instance. @type {Record<string, [string, string]>} */
const CLASSES = { wght: ['weightClass', 'weight'], wdth: ['widthClass', 'width'] };

/** The parameter axes.js reads: the first enabled one. @param {any} obj @param {string} name */
const enabled = (obj, name) => (obj.customParameters ?? []).find((/** @type {any} */ p) => p.name === name && String(p.disabled ?? '0') !== '1');

/**
 * @param {any} src the parsed file, its customParameters lists @param {import('./readGlyphs.js').Unread} unread told each one
 * @param {Set<string>} asUser the tags of axes whose design values are the font's own, since nothing maps them
 * @returns {any}
 */
export function withAxisNumbers(src, unread, asUser) {
  /** @type {any[]} */
  const axes = (src.axes ?? []).map((/** @type {any} */ a, /** @type {number} */ index) => ({ ...a, index, called: a.name ?? a.tag ?? `axis ${index + 1}` }));
  /** @param {any} obj @param {string} name @param {string[]} at @param {'master' | 'instance'} kind @param {string} [master] */
  const mendValues = (obj, name, at, kind, master) => {
    const bad = (/** @type {any} */ v, /** @type {any} */ axis) => (asUser.has(axis.tag) ? badUser(v) : badDesign(v));
    // The readers take one item for each axis, so a text gives them its letters: it is bad as a whole when one of them is.
    const whole = typeof obj.axesValues === 'string' && axes.some((axis, k) => bad(obj.axesValues[k], axis) !== undefined);
    if (!Array.isArray(obj.axesValues) && !whole) return obj;
    /** @type {any[]} */
    const given = whole ? axes.map(() => obj.axesValues) : obj.axesValues;
    /** @type {number[]} */
    const replaced = [];
    const axesValues = given.map((v, k) => {
      const axis = axes[k], was = axis && (whole ? v : bad(v, axis));
      if (was === undefined) return v;
      const used = axis[AXIS_FIELDS]?.missing ?? (k < 2 ? 100 : 0); // as designLoc and glyphs2.js (glyphsLib 6.17.2)
      unread(`${name}: the ${axis.called} value`, [{ at: [...at, ...(axis[AXIS_FIELDS] ? [axis[AXIS_FIELDS][kind]] : ['axesValues', String(k + 1)])], was, used, ...(master ? { master } : {}) }]);
      replaced.push(k);
      return used;
    });
    return replaced.length ? { ...obj, axesValues, [REPLACED]: replaced } : obj;
  };
  const locationOf = (/** @type {any} */ obj, /** @type {any} */ axis) => {
    const value = enabled(obj, 'Axis Location')?.value;
    return Array.isArray(value) ? value.find((/** @type {any} */ e) => e.Axis === axis.name)?.Location : undefined;
  };
  /** The entries of an object's Axis Location that cannot be read. @param {any} obj @returns {{ axis: any, was: string, key?: string }[]} */
  const badLocations = (obj) => axes.flatMap((axis) => { const was = badUser(locationOf(obj, axis)); return was === undefined ? [] : [{ axis, was }]; });
  /** The bad class of an object on an axis: its parameter, else its field. @param {any} obj @param {any} axis @param {0 | 1} own which key the field has: 0 on an instance, 1 on a master */
  const badClassOf = (obj, axis, own) => {
    const keys = CLASSES[axis.tag], param = keys && enabled(obj, keys[0])?.value;
    const was = keys && (param === undefined ? badClass(obj[keys[own]]) : badUser(param));
    return was === undefined ? [] : [{ axis, was, key: param === undefined ? keys[own] : keys[0] }];
  };
  // A map is of use when it reaches every master.
  const reaches = (/** @type {number[]} */ design, /** @type {any} */ axis) => covers(design, masters.map((m) => designLoc(m, axis)));

  /** @type {any[]} */
  const masters = src.fontMaster.map((/** @type {any} */ m, /** @type {number} */ i) => mendValues(m, m.name ?? `Master ${i + 1}`, ['master', String(m.id)], 'master', String(m.id)));
  /** @type {Set<string>} */
  const noLocations = new Set(), noMapping = new Set();
  const located = masters.every((m) => Array.isArray(enabled(m, 'Axis Location')?.value));
  const bad = masters.map((m) => [...badLocations(m), ...(located ? axes.filter((axis) => locationOf(m, axis) === undefined).flatMap((axis) => badClassOf(m, axis, 1)) : [])]);
  for (const axis of axes) {
    const good = masters.filter((_, i) => !bad[i].some((b) => b.axis === axis));
    if (good.length < masters.length && !reaches(good.map((m) => designLoc(m, axis)), axis)) noLocations.add(axis.name);
  }
  const fontMaster = masters.map((m, i) => {
    for (const { axis, was, key } of bad[i]) unread(`${m.name ?? `Master ${i + 1}`}: ${key ? `its ${key}` : `the Axis Location of ${axis.called}`}`, [{ at: ['master', String(m.id), ...(key ? [key] : ['Axis Location', axis.called])], was, master: String(m.id) }], noLocations.has(axis.name) ? `no master's Axis Location is used for ${axis.called}` : undefined);
    return bad[i].length ? { ...m, [NO_LOCATION]: bad[i].map((b) => b.axis.name) } : m;
  });

  // An instance has no id, and two can share a name, so its place is its number in the file. One that is off is not brought in.
  const instances = src.instances?.map((/** @type {any} */ given, /** @type {number} */ i) => {
    if (!instanceActive(given)) return given;
    const name = `the instance ${given.name ?? 'Regular'}`, at = ['instance', String(i + 1)];
    const inst = mendValues(given, name, at, 'instance');
    const locations = badLocations(inst);
    for (const { axis, was } of locations) unread(`${name}: the Axis Location of ${axis.called}`, [{ at: [...at, 'Axis Location', axis.called], was }]);
    const unplaced = new Set([...(inst[REPLACED] ?? []), ...locations.map((b) => b.axis.index)]);
    for (const { axis, was, key } of axes.flatMap((axis) => badClassOf(inst, axis, 0))) {
      unread(`${name}: its ${key}`, [{ at: [...at, key], was }]);
      if (locationOf(inst, axis) === undefined) unplaced.add(axis.index);
    }
    return unplaced.size ? { ...inst, [REPLACED]: [...unplaced] } : inst;
  });

  let font = src;
  const mappings = enabled(src, 'Axis Mappings');
  if (mappings?.value && typeof mappings.value === 'object') {
    const value = { ...mappings.value };
    for (const axis of axes) {
      const pairs = Object.entries(value[axis.tag] ?? {});
      const good = pairs.filter(([u, d]) => badUser(u) === undefined && badDesign(d) === undefined);
      if (good.length === pairs.length) continue;
      if (!reaches(good.map(([, d]) => Number(numberOrText(d))), axis)) noMapping.add(axis.tag);
      for (const [u, d] of pairs) {
        const was = badUser(u) ?? badDesign(d);
        if (was !== undefined) unread(`the Axis Mappings of ${axis.called}: a value of the pair ${u} = ${badDesign(d) ?? d}`, [{ at: ['font', 'Axis Mappings', axis.tag, u], was }], noMapping.has(axis.tag) ? `${axis.called} is read without its Axis Mappings` : 'the pair was left out');
      }
      value[axis.tag] = Object.fromEntries(good);
    }
    font = { ...src, customParameters: src.customParameters.map((/** @type {any} */ p) => (p === mappings ? { ...p, value } : p)) };
  }
  return { ...font, fontMaster, ...(instances ? { instances } : {}), [NO_LOCATIONS]: noLocations, [NO_MAPPING]: noMapping };
}

/**
 * The parts of a designspace with only numbers it can hold, whatever the readers before let through: the last step before it is
 * written, so that no number they missed shuts the font. The values it has then stand in: an axis goes as far as its map or
 * its masters do, and a place that is none is the axis's start. A map's pair and a rule are left out.
 * @template {{ axes: any[], masters: any[], instances: any[], rules: any[], braceSources: any[] }} T
 * @param {T} parts @param {import('./readGlyphs.js').Unread} unread told each one @returns {T}
 */
export function finiteDesignspace(parts, unread) {
  /** @param {string} what @param {any} v @param {string[]} at @param {number} used @param {string} [master] */
  const mended = (what, v, at, used, master) => {
    if (writable(v)) return v;
    unread(what, [{ at, was: String(v), used, ...(master ? { master } : {}) }]);
    return used;
  };
  const axes = parts.axes.map((a) => {
    const map = a.map?.filter((/** @type {any[]} */ pair) => {
      const bad = pair.find((v) => !writable(v));
      if (bad !== undefined) unread(`the map of ${a.name}: a value`, [{ at: ['axis', String(a.name), 'map', String(pair[0])], was: String(bad) }], 'the pair was left out');
      return bad === undefined;
    });
    const reach = (map?.length ? map.map((/** @type {number[]} */ p) => p[0]) : parts.masters.map((m) => m.location[a.name])).filter(writable);
    const end = (/** @type {string} */ key, /** @type {number} */ used) => mended(`the ${a.name} axis: its ${key}`, a[key], ['axis', String(a.name), key], used);
    const min = end('min', reach.length ? Math.min(...reach) : 0), max = end('max', reach.length ? Math.max(...reach) : min);
    return { ...a, map: map?.length ? map : null, min, max, default: end('default', min) };
  });
  /** @param {any} location @param {string} name @param {string[]} at @param {string} [master] */
  const placed = (location, name, at, master) => ({ ...location, ...Object.fromEntries(axes.map((a) => [a.name, mended(`${name}: its place on ${a.name}`, location[a.name], [...at, String(a.name)], a.map ? a.map[0][1] : a.min, master)])) });
  return {
    ...parts, axes,
    masters: parts.masters.map((m) => ({ ...m, location: placed(m.location, m.name, ['master', m.id, 'location'], m.id) })),
    instances: parts.instances.map((inst, i) => ({ ...inst, location: placed(inst.location, `the instance ${inst.styleName}`, ['instance', String(i + 1), 'location']) })),
    braceSources: parts.braceSources.map((b) => ({ ...b, location: placed(b.location, `the layer ${b.name}`, ['layer', b.master, b.name, 'location'], b.master) })),
    rules: parts.rules.filter((r) => {
      const bad = Object.values(r.box).flat().find((v) => !writable(v));
      if (bad !== undefined) unread(`the rule ${r.name}: a limit`, [{ at: ['rule', r.name], was: String(bad) }], 'the rule was left out');
      return bad === undefined;
    }),
  };
}
