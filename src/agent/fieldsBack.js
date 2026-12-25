// What the designer changed since in the system spec, the axes and the instances that an accept would take back (#1043,
// docs/design/undo-authors.md). Each is one project field of many values, so each value in it is judged apart, as in a glyph (takenBack.js).

import { PROJECT_FIELDS } from '../core/projectFields.js';
import { sameField } from './commitLater.js';

/** @typedef {{ key: 'system' | 'designspace', label: string, now: any }} FieldBack */

/** A list of things with ids, by id; an object as it is; null for a single value. @param {any} v @returns {Record<string, any> | null} */
const partsOf = (v) => (Array.isArray(v) ? (v.length && v.every((x) => x && typeof x === 'object' && x.id) ? Object.fromEntries(v.map((x) => [x.id, x])) : null) : v && typeof v === 'object' ? v : null);

/**
 * The values changed since that the edit would leave exactly as it showed them. One it leaves some other way adds to what is there.
 * @param {any} was when it was proposed @param {any} showed what the proposal showed @param {any} now @param {any} next after the accept
 * @param {string[]} at @returns {{ at: string[], now: any }[]}
 */
function back(was, showed, now, next, at) {
  if (sameField(now, was) || sameField(next, now)) return [];
  const parts = [was, showed, now, next].map(partsOf);
  // An empty list, or a value that is not there, has no parts of its own.
  if (parts.some(Boolean) && [was, showed, now, next].every((v, i) => parts[i] || v == null || (Array.isArray(v) && !v.length))) {
    // Taken away whole by the edit: the thing is named, not each value in it.
    if (now != null && next == null) return sameField(showed, next) ? [{ at, now }] : [];
    // src is the text the item was read from, which any change of it drops and a save writes again.
    return [...new Set(parts.flatMap((p) => Object.keys(p ?? {})))].filter((k) => k !== 'src').flatMap((k) => {
      const [w, s, n, x] = parts.map((p) => p?.[k]);
      return back(w, s, n, x, [...at, k]);
    });
  }
  return sameField(next, showed) ? [{ at, now }] : [];
}

/**
 * @param {{ madeOn?: any, meta?: { after: Record<string, any> } | null }} p @param {any} now the font now @param {any} next the font after the accept
 * @returns {FieldBack[]}
 */
export function fieldsBack(p, now, next) {
  return /** @type {const} */ (['system', 'designspace']).flatMap((key) => {
    const { get } = PROJECT_FIELDS[key], was = p.madeOn && get(p.madeOn);
    const showed = p.meta && Object.hasOwn(p.meta.after, key) ? p.meta.after[key] : was;
    return p.madeOn ? back(was, showed, get(now), get(next), []).map((b) => ({ key, label: label(now, key, b.at), now: b.now })) : [];
  });
}

/** @type {Record<string, string>} */
const WORDS = { familyName: 'family name', styleName: 'style name' };

/** One value in the words the panels use. @param {any} font @param {'system' | 'designspace'} key @param {string[]} at @returns {string} */
function label(font, key, at) {
  const [part, id, ...rest] = at;
  if (key === 'system') {
    const words = part === 'masters' ? [font.masters.find((/** @type {any} */ m) => m.id === id)?.name ?? id, ...rest] : at;
    return [...words, 'in the system spec'].join(' ');
  }
  const thing = id && font.designspace?.[part]?.find((/** @type {any} */ x) => x.id === id);
  if (part === 'axes' && thing) return ['axis', thing.name ?? thing.tag, ...rest].join(' ');
  if (part === 'instances' && thing) return ['instance', thing.styleName ?? thing.name ?? id, ...rest.filter((k) => k !== 'user' && k !== 'design').map((k) => WORDS[k] ?? k)].join(' ');
  return 'axes and instances';
}
