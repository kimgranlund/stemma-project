// Vocabulary names in saved fonts: the model and the code use code names
// (inkTrap, serifPart), and files store the concept's id (treatment:ink-trap,
// anatomy:serif-part). Kim, 12 December 2026: treatment types and anatomy tags
// are stored as scheme:kebab ids, from project format 2.0. Reading accepts
// either spelling, so fonts saved before 2.0 still open; a name the vocabulary
// does not know is kept as written.

import { vocab } from '../vocab/index.js';

/**
 * The stored id of a code name in a scheme, or the name unchanged when the
 * vocabulary has no such concept in that scheme.
 * @param {string} scheme
 * @param {unknown} name
 */
export function storedId(scheme, name) {
  if (typeof name !== 'string') return name;
  const c = vocab.get(name);
  return c && c.scheme === scheme ? c.uid : name;
}

/**
 * The code name for a stored id or a code name in a scheme, or the value
 * unchanged when the vocabulary has no such concept in that scheme.
 * @param {string} scheme
 * @param {unknown} id
 */
export function codeName(scheme, id) {
  if (typeof id !== 'string') return id;
  const c = vocab.get(id);
  return c && c.scheme === scheme ? c.id : id;
}

/** A glyph's anatomy ({ endings: [{ part }] }) with each part mapped by `fn`. */
export function mapAnatomy(anatomy, fn) {
  if (!anatomy || typeof anatomy !== 'object' || !Array.isArray(anatomy.endings)) return anatomy;
  return { ...anatomy, endings: anatomy.endings.map((e) => (e && typeof e === 'object' && 'part' in e ? { ...e, part: fn('anatomy', e.part) } : e)) };
}

/** A layer's treatment stack ([{ type }]) with each type mapped by `fn`. */
export function mapTreatments(stack, fn) {
  if (!Array.isArray(stack)) return stack;
  return stack.map((t) => (t && typeof t === 'object' && 'type' in t ? { ...t, type: fn('treatment', t.type) } : t));
}

/**
 * A stored treatment stack as the current code reads it. A line-fill saved before flow became
 * the default pattern (14 December 2026) holds no pattern, because apply stored only the params
 * it was given; it was drawn as concentric lines, so it reopens as concentric lines rather than
 * silently redrawing as flow. Since then apply stores the pattern it used.
 * @param {any[]} stack
 * @returns {any[]}
 */
export function upgradeTreatments(stack) {
  return stack.map((t) => (t?.type === 'fillLines' && !(t.params && 'pattern' in t.params) ? { ...t, params: { ...(t.params ?? {}), pattern: 'concentric' } } : t));
}

/** Treatment defaults keyed by type ({ inkTrap: {...} }) with each key mapped by `fn`. */
export function mapTreatmentKeys(defaults, fn) {
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return defaults;
  // A key spelled both ways (a merge of a 1.x and a 2.0 branch): the stored id wins, whatever the order.
  const entries = Object.entries(defaults).sort(([a], [b]) => Number(a.includes(':')) - Number(b.includes(':')));
  return Object.fromEntries(entries.map(([k, v]) => [fn('treatment', k), v]));
}
