// Masters, axes and instances as editable records: the pure logic the master and
// designspace operations (src/ops/master.js, src/ops/designspace.js) and the
// designspace reader and writer (src/store/ufo.js) share.
//
// Coordinates follow the designspace format 5 spec (fontTools designspaceLib,
// Doc/source/designspaceLib/xml.rst, read 12 December 2026): an axis' minimum,
// default and maximum are user coordinates; an axis <map input output> maps a
// user coordinate (input) to a design coordinate (output); a <dimension xvalue>
// is a design coordinate and a uservalue a user coordinate. Master locations in
// the model are design coordinates.
//
// What is wrong with them is designspaceFaults, a list that survives an edit; designspaceProblems is its sentences, and
// newDesignspaceFaults what an edit added.
//
//   font.designspace.axes[]      { id, tag, name, minimum, default, maximum, hidden?, inner }
//                                inner holds the axis' children as written (<map>, <labelname>, <labels>);
//                                axisMap and withAxisMap read and replace its <map> elements
//   font.designspace.instances[] { id, name?, familyName?, styleName, location: { tag: { user } | { design } },
//                                  linkedMaster?, attrs, extra: [xml], src? }
//                                an instance keeps each coordinate in the space it was written in, so
//                                user 50 mapped to design 200 is read and written as user 50, never mapped twice.
//                                linkedMaster: the instance sits wherever that master sits (explicit only).
//                                src: the element as read; written back byte for byte until the record is replaced.
//
// Ids: axes 'axis1', instances 'inst1', in the designspace <lib> under com.stemma.designspace
// so they survive a retag or a rename. A master id is the one in its UFO lib (com.stemma.masterId).

import { defaultMasterOf } from './model.js';
/** @import { Font, Master } from './types.js' */

/**
 * An axis record, user coordinates; inner keeps its children as written.
 * @typedef {{ id: string, tag: string, name: string, minimum: number, default: number, maximum: number, hidden?: boolean, inner?: string, values?: number[], [key: string]: any }} AxisRecord
 */
/**
 * An instance record; each coordinate stays in the space it was written in.
 * @typedef {{ id: string, name?: string, familyName?: string, styleName?: string, location?: Record<string, { user?: number, design?: number, text?: string }>, linkedMaster?: string, unsupported?: boolean, [key: string]: any }} InstanceRecord
 */

/** Axes registered in the OpenType axis registry, with their names. */
/** @type {Record<string, string>} */
export const REGISTERED_AXES = { wght: 'Weight', wdth: 'Width', opsz: 'Optical size', ital: 'Italic', slnt: 'Slant' };

const EPS = 1e-9;

/**
 * The axis' <map> pairs as [[user, design]], sorted by user value.
 * @param {{ inner?: string } | null | undefined} axis
 * @returns {[number, number][]}
 */
export function axisMap(axis) {
  return [...(axis?.inner ?? '').matchAll(/<map\s+input="([^"]+)"\s+output="([^"]+)"\s*\/?>(?:<\/map>)?/g)]
    .map((m) => /** @type {[number, number]} */ ([Number(m[1]), Number(m[2])])).sort((p, q) => p[0] - q[0]);
}

/** The axis' inner XML with its <map> elements replaced by `pairs` (empty pairs removes them).
 * @param {string} [inner]
 * @param {[number, number][]} [pairs]
 */
export function withAxisMap(inner = '', pairs = []) {
  const rest = inner.replace(/\s*<map\s[^>]*?(\/>|>\s*<\/map>)/g, '');
  if (!pairs.length) return rest.trim() ? rest : '';
  const maps = pairs.map(([u, d]) => `\n      <map input="${fmt(u)}" output="${fmt(d)}"/>`).join('');
  const trimmed = rest.replace(/\s+$/, '');
  return `${maps}${trimmed ? trimmed : ''}\n    `;
}

/** @param {number} v */
const fmt = (v) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6));

/** @param {[number, number][]} pairs @param {number} value @returns {number} */
function piecewise(pairs, value) {
  if (!pairs.length) return value;
  if (value <= pairs[0][0]) return pairs[0][1];
  for (let i = 1; i < pairs.length; i++) {
    const [x0, y0] = pairs[i - 1], [x1, y1] = pairs[i];
    if (value <= x1) return x1 === x0 ? y1 : y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
  }
  return pairs[pairs.length - 1][1];
}

/**
 * A user coordinate in design coordinates, through the axis map (piecewise linear).
 * @param {{ inner?: string } | null | undefined} axis
 * @param {number} value
 */
export const userToDesign = (axis, value) => piecewise(axisMap(axis), value);

/**
 * A design coordinate in user coordinates, inverting the axis map.
 * @param {{ inner?: string } | null | undefined} axis
 * @param {number} value
 */
export const designToUser = (axis, value) => piecewise(axisMap(axis).map(([u, d]) => /** @type {[number, number]} */ ([d, u])).sort((p, q) => p[0] - q[0]), value);


/**
 * Every axis of the font as a record: the designspace's own, then one for each tag
 * a master uses that the designspace does not describe (its range from the masters).
 * @param {Font} font
 * @returns {AxisRecord[]}
 */
export function axesOf(font) {
  /** @type {AxisRecord[]} */
  const ds = font.designspace?.axes ?? [];
  const def = defaultMasterOf(font);
  const out = ds.map((a, i) => ({ ...a, id: a.id ?? `axis${i + 1}` }));
  for (const tag of new Set(font.masters.flatMap((m) => Object.keys(m.location ?? {})))) {
    if (out.some((a) => a.tag === tag)) continue;
    const vals = font.masters.map((m) => m.location?.[tag]).filter((v) => v != null).map(Number);
    out.push({ id: freeId(out.map((a) => a.id), 'axis'), tag, name: REGISTERED_AXES[tag] ?? tag, minimum: Math.min(...vals), maximum: Math.max(...vals), default: def.location?.[tag] ?? vals[0], inner: '' });
  }
  return out;
}

/**
 * The axes in design coordinates as the variation model takes them, ranges reaching every master, as
 * designAxes in src/formats/designspace.js reads them for export (core and ops may not import formats).
 * @param {any} font @returns {{ tag: string, min: number, max: number, default: number }[]} */
export function designAxesOf(font) {
  const def = defaultMasterOf(font);
  return axesOf(font).map((/** @type {any} */ a) => {
    const vals = font.masters.map((/** @type {any} */ m) => m.location?.[a.tag]).filter((/** @type {any} */ v) => v != null);
    return { tag: a.tag, min: Math.min(userToDesign(a, a.minimum), ...vals), max: Math.max(userToDesign(a, a.maximum), ...vals), default: def.location?.[a.tag] ?? userToDesign(a, a.default) };
  });
}

/**
 * The name of each master's designspace <source>, by master id. It says to other tools which source is meant ("a unique
 * name that can be used to identify this font", fontTools 4.69.1 designspaceLib xml.rst, read 22 December 2026), so it is
 * not the style name and a rename leaves it: ufo.sourceName holds it from when the
 * master is made or read (nameSources). A master without one gets its style name, numbered when another source has that.
 * @param {Font} font @returns {Map<string, string>}
 */
export function sourceNames(font) {
  const taken = new Set(font.masters.map((m) => m.ufo?.sourceName).filter(Boolean));
  return new Map(font.masters.map((m) => {
    if (m.ufo?.sourceName) return [m.id, m.ufo.sourceName];
    let name = m.name;
    for (let k = 2; taken.has(name); k++) name = `${m.name} ${k}`;
    taken.add(name);
    return [m.id, name];
  }));
}

/**
 * The masters, each holding its source's name, so that it is in every checkpoint and no later change of the others gives it
 * a new number. @param {Font} font @returns {any[]}
 */
export function nameSources(font) {
  const names = sourceNames(font);
  return font.masters.map((m) => (m.ufo?.sourceName ? m : { ...m, ufo: { ...m.ufo, sourceName: names.get(m.id) } }));
}

/** `${prefix}N` past every N in `taken`, so a deleted record's id is never given to a new one in the same list.
 * @param {Iterable<unknown>} taken
 * @param {string} prefix
 */
export function freeId(taken, prefix) {
  let n = 0;
  for (const id of taken) {
    const m = String(id).startsWith(prefix) ? /^\d+$/.exec(String(id).slice(prefix.length)) : null;
    if (m) n = Math.max(n, Number(m[0]));
  }
  return `${prefix}${n + 1}`;
}

/**
 * An axis by id or tag, or null.
 * @template {{ id?: string, tag: string }} A
 * @param {A[]} axes
 * @param {string} ref
 * @returns {A | null}
 */
export const axisByRef = (axes, ref) => axes.find((a) => a.id === ref) ?? axes.find((a) => a.tag === ref) ?? null;

/** The design default of an axis: its user default through the map. */
/** @param {AxisRecord} axis */
const designDefault = (axis) => userToDesign(axis, axis.default);

/** A master's full design location: every axis, missing ones at the axis' design default.
 * @param {Font} font
 * @param {Master} master
 * @param {AxisRecord[]} [axes]
 * @returns {Record<string, number>}
 */
function masterLocation(font, master, axes = axesOf(font)) {
  return Object.fromEntries(axes.map((a) => [a.tag, master.location?.[a.tag] ?? designDefault(a)]));
}

/** An instance's design location: its linked master's, else each coordinate in design space.
 * @param {Font} font
 * @param {InstanceRecord} inst
 * @param {AxisRecord[]} [axes]
 * @returns {Record<string, number>}
 */
export function instanceLocation(font, inst, axes = axesOf(font)) {
  const linked = inst.linkedMaster ? font.masters.find((m) => m.id === inst.linkedMaster) : null;
  if (linked) return masterLocation(font, linked, axes);
  return Object.fromEntries(axes.map((a) => {
    const c = inst.location?.[a.tag];
    return [a.tag, c?.design != null ? c.design : c?.user != null ? userToDesign(a, c.user) : designDefault(a)];
  }));
}

/** @param {Record<string, number>} loc @param {AxisRecord[]} axes */
const locKey = (loc, axes) => axes.map((a) => fmt(loc[a.tag] ?? 0)).join(',');

/**
 * One thing wrong with a font's masters, axes or instances, told so that the same fault is known again after an edit:
 * its kind, the id of what has it, the axis it is about and the bad values, apart from the sentence, which holds names.
 * For two masters at one place, `pair` holds both, by id, each with its place and the axes it gives no coordinate on.
 * For an instance's coordinate, `tag` is the one it is written under, since the font may have no axis with that tag.
 * listed: designspaceProblems shows it; where several faults share one sentence or one place, it shows the first.
 * @typedef {{ kind: string, id: string, axis: AxisRecord | null, values: unknown[], text: string, listed: boolean, pair?: PlacedMaster[], tag?: string }} DesignspaceFault
 */
/** @typedef {{ id: string, name: string, at: Record<string, number>, lacks: Set<string> }} PlacedMaster */

/** While one of these is there, a step by id reaches two records. */
const REPEATED_ID = new Set(['axis id', 'master id', 'instance id']);

/**
 * A font's axes, and every fault of its masters, axes and instances, in the order designspaceProblems lists them.
 * @param {Font} font
 * @returns {{ axes: AxisRecord[], faults: DesignspaceFault[] }}
 */
function faultsOf(font) {
  /** @type {DesignspaceFault[]} */
  const faults = [];
  /** @param {string} kind @param {unknown} id @param {AxisRecord | null} axis @param {unknown[]} values @param {string} text @param {Partial<DesignspaceFault>} [more] */
  const add = (kind, id, axis, values, text, more = {}) => { faults.push({ kind, id: String(id), axis, values, text, listed: true, ...more }); };
  const axes = axesOf(font);
  const ids = new Set(), tags = new Set();
  for (const a of axes) {
    if (ids.has(a.id)) add('axis id', a.id, null, [], `two axes have the id ${a.id}`);
    ids.add(a.id);
    if (typeof a.tag !== 'string' || !/^[\x20-\x7e]{1,4}$/.test(a.tag) || /^ /.test(a.tag)) add('axis tag', '', a, [a.tag], `axis tag ${JSON.stringify(a.tag)} is not 1 to 4 printable ASCII characters`);
    if (tags.has(a.tag)) add('axis tag twice', '', null, [a.tag], `two axes have the tag ${a.tag}`);
    tags.add(a.tag);
    for (const k of ['minimum', 'default', 'maximum']) if (!Number.isFinite(a[k])) add('axis number', k, a, [a[k]], `axis ${a.tag}: ${k} is ${a[k]}, not a number${a.inner?.includes('values=') ? ' (discrete axes are not supported yet)' : ''}`);
    const order = `axis ${a.tag}: minimum ${a.minimum}, default ${a.default} and maximum ${a.maximum} are not in order`;
    const low = a.minimum > a.default + EPS;
    if (low) add('axis order', 'minimum', a, [a.minimum, a.default], order);
    if (a.default > a.maximum + EPS) add('axis order', 'maximum', a, [a.default, a.maximum], order, { listed: !low });
    const map = axisMap(a);
    for (let i = 1; i < map.length; i++) {
      const values = [...map[i - 1], ...map[i]];
      if (!(map[i][0] > map[i - 1][0])) add('axis map', 'user', a, values, `axis ${a.tag}: two map points have the user value ${map[i][0]}`);
      else if (!(map[i][1] > map[i - 1][1])) add('axis map', 'design', a, values, `axis ${a.tag}: the map is not increasing at user ${map[i][0]} (design ${map[i - 1][1]} then ${map[i][1]}), so it cannot be inverted`);
    }
    const bad = map.filter(([u, d]) => !Number.isFinite(u) || !Number.isFinite(d));
    if (bad.length) add('axis map', 'number', a, bad.flat(), `axis ${a.tag}: a map value is not a number`);
  }
  const axisOf = (/** @type {string} */ tag) => axes.find((a) => a.tag === tag) ?? null;
  const mids = new Set(), names = new Set();
  /** @type {Map<string, PlacedMaster[]>} */
  const places = new Map();
  for (const m of font.masters) {
    if (mids.has(m.id)) add('master id', m.id, null, [], `two masters have the id ${m.id}`);
    mids.add(m.id);
    if (names.has(m.name)) add('master name', '', null, [m.name], `two masters are called ${m.name}`);
    names.add(m.name);
    for (const [tag, v] of Object.entries(m.location ?? {})) {
      if (!tags.has(tag)) add('master axis', m.id, null, [tag], `master ${m.name} sits on ${tag}, which is not an axis`);
      if (!Number.isFinite(v)) add('master place', m.id, axisOf(tag), [v], `master ${m.name}: ${tag} is ${v}, not a number`);
    }
    for (const [k, v] of Object.entries(m.metrics ?? {})) if (v != null && !Number.isFinite(v)) add('master metric', `${m.id} ${k}`, null, [v], `master ${m.name}: ${k} is ${v}, not a number`);
    const at = masterLocation(font, m, axes), key = locKey(at, axes);
    const here = { id: m.id, name: m.name, at, lacks: new Set(axes.filter((a) => m.location?.[a.tag] == null).map((a) => a.tag)) };
    const others = places.get(key) ?? [];
    others.forEach((o, i) => add('masters at one place', '', null, [], `masters ${o.name} and ${m.name} sit at the same location (${key}); two masters at one location cannot drive interpolation`, { listed: i === 0, pair: [o, here] }));
    places.set(key, [...others, here]);
  }
  const def = font.masters.find((m) => m.id === font.defaultMaster);
  if (font.defaultMaster != null && !def) add('default master', '', null, [font.defaultMaster], `the default master ${font.defaultMaster} does not exist`);
  const origin = def ?? font.masters[0];
  for (const a of axes) {
    const at = origin.location?.[a.tag] ?? designDefault(a);
    if (Math.abs(at - designDefault(a)) > 1e-6) add('axis default', origin.id, a, [at, designDefault(a)], `the default master ${origin.name} sits at ${a.tag} ${fmt(at)} (design), but the axis default is user ${fmt(a.default)} = design ${fmt(designDefault(a))}; move the master or set the axis default`);
  }
  const iids = new Set();
  for (const inst of /** @type {InstanceRecord[]} */ (font.designspace?.instances ?? [])) {
    if (iids.has(inst.id)) add('instance id', inst.id, null, [], `two instances have the id ${inst.id}`);
    iids.add(inst.id);
    if (inst.unsupported) continue;
    if (inst.linkedMaster && !mids.has(inst.linkedMaster)) add('instance link', inst.id, null, [inst.linkedMaster], `instance ${inst.styleName} follows master ${inst.linkedMaster}, which does not exist`);
    for (const [tag, c] of Object.entries(inst.location ?? {})) {
      if (!tags.has(tag)) add('instance axis', inst.id, null, [tag], `instance ${inst.styleName} sits on ${tag}, which is not an axis`);
      const v = c?.design ?? c?.user;
      if (!Number.isFinite(v)) add('instance place', inst.id, null, [v], `instance ${inst.styleName}: ${tag} is not a number`, { tag });
    }
  }
  return { axes, faults };
}

/**
 * Every fault of a font's masters, axes and instances; empty when designspaceProblems is.
 * @param {Font} font
 * @returns {DesignspaceFault[]}
 */
export const designspaceFaults = (font) => faultsOf(font).faults;

/**
 * Problems with a font's masters and axes as one list of sentences; empty when the
 * designspace can drive interpolation and be written. Checked on the final state of
 * an edit, so a swap of two masters passes through no false conflict.
 * @param {Font} font
 * @returns {string[]}
 */
export const designspaceProblems = (font) => designspaceFaults(font).filter((f) => f.listed).map((f) => f.text);

/**
 * The axis of `was` each axis of `now` is: the one with its id and tag, else with its tag, else (a retag) with its id.
 * axesOf numbers the axes a file does not describe by position, so an id alone could be another axis's.
 * @param {AxisRecord[]} was @param {AxisRecord[]} now
 * @returns {Map<AxisRecord, AxisRecord>}
 */
function sameAxes(was, now) {
  /** @type {Map<AxisRecord, AxisRecord>} */
  const out = new Map();
  const left = new Set(was);
  /** @type {((a: AxisRecord, b: AxisRecord) => boolean)[]} */
  const rules = [(a, b) => a.id === b.id && a.tag === b.tag, (a, b) => a.tag === b.tag, (a, b) => a.id === b.id];
  for (const same of rules) {
    for (const a of now) {
      const b = out.has(a) ? undefined : [...left].find((x) => same(a, x));
      if (b) { out.set(a, b); left.delete(b); }
    }
  }
  return out;
}

/**
 * Whether two pairs of masters at one place are the same fault: the same masters, no farther along any axis both fonts have.
 * An axis a master of the pair gives no coordinate on, before and after, moves it only as its default moves.
 * @param {PlacedMaster[]} was @param {PlacedMaster[]} now @param {Map<AxisRecord, AxisRecord>} axes
 */
function samePair(was, now, axes) {
  const pairs = now.map((m) => ({ m, o: was.find((x) => x.id === m.id) }));
  return [...axes].every(([a, b]) => pairs.some(({ m, o }) => o && m.lacks.has(a.tag) && o.lacks.has(b.tag))
    || pairs.every(({ m, o }) => o && fmt(m.at[a.tag]) === fmt(o.at[b.tag]))) && pairs.every(({ o }) => o);
}

/**
 * The faults a font has that it did not have before an edit. A fault is the same when its kind, what has it and the bad
 * values are, so one bad value changed into another is new; a rename or a retag makes nothing new. Of faults that are
 * the same, such as a name three masters have, those are new that there are more of. While an id is repeated every
 * fault counts, since a step by id reaches both records.
 * @param {Font} before
 * @param {Font} after
 * @returns {DesignspaceFault[]}
 */
export function newDesignspaceFaults(before, after) {
  const now = faultsOf(after);
  if (!now.faults.length || now.faults.some((f) => REPEATED_ID.has(f.kind))) return now.faults;
  const was = faultsOf(before);
  const axes = sameAxes(was.axes, now.axes);
  /** Whether a tag now is one from before, or its axis had that one. @param {string | undefined} now @param {string | undefined} before */
  const sameTag = (now, before) => now === before || [...axes].some(([a, b]) => a.tag === now && b.tag === before);
  /** @param {DesignspaceFault} f @param {DesignspaceFault} o */
  const same = (f, o) => f.kind === o.kind && f.id === o.id && (f.axis ? axes.get(f.axis) === o.axis : !o.axis)
    && f.values.length === o.values.length && f.values.every((v, i) => Object.is(v, o.values[i]))
    && sameTag(f.tag, o.tag) && (!f.pair || samePair(o.pair ?? [], f.pair, axes));
  const left = [...was.faults];
  return now.faults.filter((f) => {
    const i = left.findIndex((o) => same(f, o));
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
}

/**
 * Problems that a tag would raise against the axis registry: warnings, not failures.
 * @param {string} tag
 */
export function tagAdvice(tag) {
  if (REGISTERED_AXES[tag]) return null;
  if (/^[a-z]/.test(tag)) return `${tag} starts with a lowercase letter, which the OpenType axis registry keeps for registered axes (${Object.keys(REGISTERED_AXES).join(', ')}); a custom axis is usually uppercase, such as HGHT`;
  return null;
}

/**
 * Values outside a registered axis' range (user coordinates), as advice.
 * @param {AxisRecord} axis
 */
export function rangeAdvice(axis) {
  /** @param {number} v */
  const bad = (v) => (axis.tag === 'wght' ? v < 1 || v > 1000 : axis.tag === 'wdth' || axis.tag === 'opsz' ? v <= 0 : axis.tag === 'ital' ? v < 0 || v > 1 : axis.tag === 'slnt' ? v <= -90 || v >= 90 : false);
  const vals = [axis.minimum, axis.default, axis.maximum].filter(bad);
  return vals.length ? `${axis.tag} user values ${vals.join(', ')} are outside the registered range` : null;
}

/** The lib entry that keeps axis and instance ids: { axisIds: [...], instanceIds: [...], links: { instanceId: masterId } }. */
export const DESIGNSPACE_LIB_KEY = 'com.stemma.designspace';
