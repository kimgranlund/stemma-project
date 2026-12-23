// The numbers of a .glyphs file that say where a master or an instance is on an axis, made sound before anything reads
// them: the locations, the axes' ranges and their maps are each made from the file's values, so one mended later would
// leave the others (docs/design/stemma-project-folder.md, 22 December 2026, #910). A layer's numbers are checked in
// readGlyphs.js, where the layer is left out.
//
//   an axis value       replaced by the one Glyphs gives a missing one; an instance's then makes no point of a map,
//                       nor does one whose other numbers here are bad and left no user location
//   Axis Location       left out; when the rest no longer reach every master, no Axis Location is used on that axis
//   Axis Mappings       the pair is left out; when the rest no longer reach every master, the axis's mapping is
//   weightClass, widthClass of an instance   left out
//
// Marks for axes.js: _replaced on an instance (the axes, by number, whose map it makes no point of), _noLocation on a master, and _noLocations and
// _noMapping on the font (axis names and tags).

import { numberOrText } from './glyphs2.js';
import { designLoc, covers, instanceActive } from './axes.js';
import { UnreadNumber } from '../../formats/plist.js';

/** A number's text when it is none, else undefined. @param {any} v @returns {string | undefined} */
const badText = (v) => { const n = numberOrText(v); return n instanceof UnreadNumber ? n.text : undefined; };

/** An object with one custom parameter's value changed; undefined takes it out. @param {any} obj @param {any} param @param {any} value */
const withParam = (obj, param, value) => ({ ...obj, customParameters: obj.customParameters.flatMap((/** @type {any} */ p) => (p !== param ? [p] : value === undefined ? [] : [{ ...p, value }])) });
/** The parameter axes.js reads: the first enabled one. @param {any} obj @param {string} name */
const enabled = (obj, name) => (obj.customParameters ?? []).find((/** @type {any} */ p) => p.name === name && String(p.disabled ?? '0') !== '1');

/** @param {any} src the parsed file @param {import('./readGlyphs.js').Unread} unread told each one @returns {any} */
export function withAxisNumbers(src, unread) {
  /** @type {any[]} */
  const axes = (src.axes ?? []).map((/** @type {any} */ a, /** @type {number} */ index) => ({ ...a, index }));
  /** @param {any} obj @param {string} name @param {string[]} at @param {string} [master] */
  const mendValues = (obj, name, at, master) => {
    if (!Array.isArray(obj.axesValues)) return obj;
    /** @type {number[]} */
    const _replaced = [];
    const axesValues = obj.axesValues.map((/** @type {any} */ v, /** @type {number} */ k) => {
      const was = axes[k] && badText(v);
      if (was === undefined) return v;
      const used = axes[k].missing ?? (k < 2 ? 100 : 0); // as designLoc and glyphs2.js (glyphsLib 6.17.2)
      unread(`${name}: the ${axes[k].name} value`, was, { at: [...at, 'axesValues', String(k + 1)], was, used, ...(master ? { master } : {}) });
      _replaced.push(k);
      return used;
    });
    return _replaced.length ? { ...obj, axesValues, _replaced } : obj;
  };
  /** The entries of an object's Axis Location that cannot be read, as { axis, was }. @param {any} obj */
  const badLocations = (obj) => {
    const value = enabled(obj, 'Axis Location')?.value;
    return Array.isArray(value) ? axes.flatMap((axis) => { const was = badText(value.find((/** @type {any} */ e) => e.Axis === axis.name)?.Location); return was === undefined ? [] : [{ axis, was }]; }) : [];
  };
  const withoutLocations = (/** @type {any} */ obj, /** @type {any[]} */ bad) => {
    if (!bad.length) return obj;
    const param = enabled(obj, 'Axis Location');
    return withParam(obj, param, param.value.filter((/** @type {any} */ e) => !bad.some((b) => b.axis.name === e.Axis)));
  };
  // A map is of use when it reaches every master.
  const reaches = (/** @type {number[]} */ design, /** @type {any} */ axis) => covers(design, masters.map((m) => designLoc(m, axis)));

  /** @type {any[]} */
  const masters = src.fontMaster.map((/** @type {any} */ m, /** @type {number} */ i) => mendValues(m, m.name ?? `Master ${i + 1}`, ['master', String(m.id)], String(m.id)));
  /** @type {Set<string>} */
  const _noLocations = new Set(), _noMapping = new Set();
  const bad = masters.map(badLocations);
  for (const axis of axes) {
    const good = masters.filter((_, i) => !bad[i].some((b) => b.axis === axis));
    if (good.length < masters.length && !reaches(good.map((m) => designLoc(m, axis)), axis)) _noLocations.add(axis.name);
  }
  const fontMaster = masters.map((m, i) => {
    for (const { axis, was } of bad[i]) unread(`${m.name ?? `Master ${i + 1}`}: the Axis Location of ${axis.name}`, was, { at: ['master', String(m.id), 'Axis Location', axis.name], was, master: String(m.id) }, _noLocations.has(axis.name) ? `no master's Axis Location is used for ${axis.name}` : undefined);
    return bad[i].length ? { ...withoutLocations(m, bad[i]), _noLocation: bad[i].map((b) => b.axis.name) } : m;
  });

  // An instance has no id, and two can share a name, so its place is its number in the file. One that is off is not brought in.
  const instances = src.instances?.map((/** @type {any} */ given, /** @type {number} */ i) => {
    if (!instanceActive(given)) return given;
    const name = `the instance ${given.name ?? 'Regular'}`, at = ['instance', String(i + 1)];
    let inst = mendValues(given, name, at);
    const locations = badLocations(inst);
    for (const { axis, was } of locations) unread(`${name}: the Axis Location of ${axis.name}`, was, { at: [...at, 'Axis Location', axis.name], was });
    inst = withoutLocations(inst, locations);
    const unplaced = new Set([...(inst._replaced ?? []), ...locations.map((b) => b.axis.index)]);
    for (const [key, tag] of [['weightClass', 'wght'], ['widthClass', 'wdth']]) {
      const param = enabled(inst, key), was = badText(param?.value);
      if (was === undefined) continue;
      unread(`${name}: its ${key}`, was, { at: [...at, key], was });
      inst = withParam(inst, param, undefined);
      const located = enabled(inst, 'Axis Location')?.value;
      for (const axis of axes) if (axis.tag === tag && !(Array.isArray(located) && located.some((/** @type {any} */ e) => e.Axis === axis.name))) unplaced.add(axis.index);
    }
    return unplaced.size ? { ...inst, _replaced: [...unplaced] } : inst;
  });

  let font = src;
  const mappings = enabled(src, 'Axis Mappings');
  if (mappings?.value && typeof mappings.value === 'object') {
    const value = { ...mappings.value };
    for (const axis of axes) {
      const pairs = Object.entries(value[axis.tag] ?? {});
      const good = pairs.filter(([u, d]) => badText(u) === undefined && badText(d) === undefined);
      if (good.length === pairs.length) continue;
      if (!reaches(good.map(([, d]) => Number(numberOrText(d))), axis)) _noMapping.add(axis.tag);
      for (const [u, d] of pairs) {
        const was = badText(u) ?? badText(d);
        if (was !== undefined) unread(`the Axis Mappings of ${axis.name}: a value of the pair ${u} = ${d}`, was, { at: ['font', 'Axis Mappings', axis.tag, u], was }, _noMapping.has(axis.tag) ? `${axis.name} is read without its Axis Mappings` : 'the pair was left out');
      }
      value[axis.tag] = Object.fromEntries(good);
    }
    font = withParam(src, mappings, value);
  }
  return { ...font, fontMaster, ...(instances ? { instances } : {}), _noLocations, _noMapping };
}
