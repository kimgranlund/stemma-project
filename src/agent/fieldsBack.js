// What the designer changed since in the system spec, the axes, the instances and the intermediate layers that an accept would
// take back (#1043, docs/design/undo-authors.md). Each is one project field of many values, so each value in it is judged apart,
// as in a glyph (takenBack.js). A thing the proposal deletes goes with what was changed in it, as a master goes with its metrics.

import { PROJECT_FIELDS } from '../core/projectFields.js';
import { sameField } from './commitLater.js';

/** @typedef {{ key: 'system' | 'designspace', label: string, now: any }} FieldBack */

/** Keys of a listed thing that a save writes: the text an item was read from, and the UFO layer an intermediate layer is kept in. */
const WRITTEN = ['src', 'layer'];

/** A list of things with ids, by id; an object as it is; null for a single value. @param {any} v @returns {Record<string, any> | null} */
const partsOf = (v) => (Array.isArray(v) ? (v.length && v.every((x) => x && typeof x === 'object' && x.id) ? Object.fromEntries(v.map((x) => [x.id, x])) : null) : v && typeof v === 'object' ? v : null);

/**
 * The values changed since that the edit would leave exactly as it showed them. One it leaves some other way adds to what is there.
 * @param {any[]} values when it was proposed, as the proposal showed it, now, and after the accept
 * @param {string[]} at @param {(at: string[]) => boolean} judged @param {boolean} [listed] whether the values are one thing of a list
 * @returns {{ at: string[], now: any }[]}
 */
function back(values, at, judged, listed = false) {
  const [was, showed, now, next] = values;
  if (sameField(now, was) || sameField(next, now)) return [];
  const parts = values.map(partsOf);
  // An empty list, or a value that is not there, has no parts of its own.
  if (!parts.some(Boolean) || !values.every((v, i) => parts[i] || v == null || (Array.isArray(v) && !v.length))) return sameField(next, showed) ? [{ at, now }] : [];
  const things = values.some((v, i) => Array.isArray(v) && parts[i]);
  return [...new Set(parts.flatMap((p) => Object.keys(p ?? {})))].flatMap((k) => {
    const of = parts.map((p) => p?.[k]);
    // One the edit deletes, or one made since that the proposal did not show.
    if ((listed && WRITTEN.includes(k)) || (things && (!of[3] || (!of[0] && !of[1]))) || !judged([...at, k])) return [];
    return back(of, [...at, k], judged, things);
  });
}

/**
 * @param {{ madeOn?: any, meta?: { after: Record<string, any> } | null }} p @param {any} now the font now @param {any} next the font after the accept
 * @returns {FieldBack[]}
 */
export function fieldsBack(p, now, next) {
  const then = p.madeOn;
  if (!then) return [];
  const hasMaster = (/** @type {any} */ font, /** @type {string} */ id) => font.masters.some((/** @type {any} */ m) => m.id === id);
  // The spec of a master goes by the master: not one the edit deletes, nor one made since.
  const judged = (/** @type {string[]} */ [part, id]) => part !== 'masters' || !id || (hasMaster(then, id) && hasMaster(next, id));
  return /** @type {const} */ (['system', 'designspace']).flatMap((key) => {
    const { get } = PROJECT_FIELDS[key], was = get(then), showed = p.meta && Object.hasOwn(p.meta.after, key) ? p.meta.after[key] : was;
    /** @type {Map<string, FieldBack>} */
    const said = new Map(); // a place in user units over one in design units is one place: the one that is there comes last
    for (const b of back([was, showed, get(now), get(next)], [], judged)) {
      const name = label(now, key, b.at);
      said.set(name, { key, label: name, now: b.now });
    }
    return [...said.values()];
  });
}

/** @type {Record<string, string>} */
const WORDS = { familyName: 'family name', styleName: 'style name', location: 'place on', inner: 'map' };

/** One value in the words the panels use. @param {any} font @param {'system' | 'designspace'} key @param {string[]} at @returns {string} */
function label(font, key, at) {
  const [part, id, ...rest] = at, master = (/** @type {string} */ mid) => font.masters.find((/** @type {any} */ m) => m.id === mid)?.name ?? mid;
  if (key === 'system') return [...(part === 'masters' ? [master(id), ...rest] : at), 'in the system spec'].join(' ');
  if (part === 'extra') return 'designspace settings'; // its rules and variable fonts, as text
  const thing = id && font.designspace?.[part]?.find((/** @type {any} */ x) => x.id === id);
  if (!thing) return 'axes and instances';
  const name = part === 'axes' ? `axis ${thing.name ?? thing.tag}` : part === 'instances' ? `instance ${thing.styleName ?? id}` : `intermediate layer ${master(thing.master)} ${thing.name ?? id}`;
  return [name, ...rest.filter((k) => k !== 'user' && k !== 'design').map((k) => WORDS[k] ?? k)].join(' ');
}
