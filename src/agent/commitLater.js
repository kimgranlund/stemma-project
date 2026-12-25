// What changed in the kerning and the project fields while a proposal waited: commit runs the proposal again on the
// font as it is and lands its difference, never the font it was made on (#972, docs/design/undo-authors.md).

import { registry } from '../kernel/index.js';
import { KERN1, groupName, isGroupKey } from '../core/kerning.js';
import { PROJECT_FIELDS, applyFields, fieldHash, fieldLabel } from '../core/projectFields.js';

/** Whether a step sets kerning to what it was shown with. Scaling and tidying change what is there, whatever it is, so they lose nothing. @param {any} st */
export const setsKerning = (st) => st.op === 'restoreProject' || (registry.get(st.op).namespace === 'kerning' && st.op !== 'tidyKerning' && !(st.op === 'transformKerning' && !st.args.from));

/**
 * The name an edit leaves what was kerned under one, step by step, or null where a step deletes that glyph. A record that
 * puts the glyph back under another name takes it along; one drawn over it leaves the name to the kerning.
 * @param {readonly any[]} steps @param {readonly Record<string, any>[]} results as runStepsOnFont returns them, one for each step on the font
 * @param {string} name @param {string | undefined} id the id of the glyph that has the name before the edit @returns {string | null}
 */
export function nameLeft(steps, results, name, id) {
  let at = name;
  for (const [i, st] of steps.filter((s) => registry.get(s.op).scope === 'font').entries()) {
    const { renamed, deleted } = results[i];
    if (st.op === 'deleteGlyph' && deleted.includes(at)) return null;
    if (st.op === 'restoreGlyphs' && id && Object.hasOwn(st.args.glyphs, at)) at = Object.keys(st.args.glyphs).find((n) => st.args.glyphs[n]?.id === id) ?? at;
    at = renamed?.[at] ?? at;
  }
  return at;
}

/** Whether two values are alike; none and null are. @param {any} a @param {any} b */
export const sameField = (a, b) => a === b || fieldHash(a ?? undefined) === fieldHash(b ?? undefined);
const plain = (/** @type {any} */ v) => v == null || (typeof v === 'object' && !Array.isArray(v));
/** @param {any[]} list */
const keysOf = (...list) => [...new Set(list.flatMap((v) => Object.keys(v ?? {})))];

/**
 * A value where the edit left it alone is the one there is now, and elsewhere the edit's. clash hears where both changed it.
 * @param {string[]} at @param {any} was when it was proposed @param {any} edit after the edit @param {any} now @param {(at: string[]) => void} clash @returns {any}
 */
function merge(at, was, edit, now, clash) {
  if (sameField(edit, was)) return now;
  if (sameField(now, was) || sameField(now, edit)) return edit;
  // The system spec and one derived style's recipe are each one value.
  if (![was, edit, now].every(plain) || at[0] === 'system' || (at[0] === 'derivedStyles' && at.length > 1)) { clash(at); return now; }
  const out = keysOf(now, edit).map((k) => [k, merge([...at, k], was?.[k], edit?.[k], now?.[k], clash)]).filter(([, v]) => v !== undefined);
  return out.length || (edit && now) ? Object.fromEntries(out) : undefined;
}

/** Kerning groups, glyph by glyph: each glyph is in a group or not. @param {any} was @param {any} edit @param {any} now */
function mergeGroups(was, edit, now) {
  return Object.fromEntries(keysOf(now, edit).flatMap((k) => {
    const [w, e, n] = [was, edit, now].map((g) => /** @type {string[]} */ (g?.[k] ?? []));
    const list = [...new Set([...n, ...e])].filter((g) => (w.includes(g) === e.includes(g) ? n : e).includes(g));
    const kept = !!was?.[k] === !!edit?.[k] ? now?.[k] : edit?.[k]; // an empty group stays while something is kerned with it
    return list.length || kept ? [[k, list]] : [];
  }));
}

/**
 * The font an edit that waited leaves, with what changed meanwhile kept: in the font as it was run again on the font
 * now, the masters and fields a restoreProject sets back whole take only what the edit changes. Every other step
 * writes only its own values. clashes: what both changed, in words.
 * @param {{ steps: readonly any[], masters?: { before: any[] } | null, meta?: { before: Record<string, any> } | null }} p
 * @param {any} now the font now @param {any} ran the font after the edit
 * @param {(font: 'was' | 'now' | 'moved', project: { masters: any[], derivedStyles?: any }) => any} named the project with its glyphs under the names ran has, without those it has not; 'moved' keeps those too, but not one the edit deletes
 * @returns {{ font: any, clashes: string[] }}
 */
export function keepLater(p, now, ran, named) {
  const clashes = new Set(), whole = p.steps.some((st) => st.op === 'restoreProject');
  // A record gives a glyph its old name back and leaves the kerning, which had none on it when it was proposed: what it has now goes with it.
  if (!whole && p.steps.some((st) => st.op === 'restoreGlyphs') && !p.steps.some((st) => registry.get(st.op).namespace === 'kerning')) {
    const moved = named('moved', { masters: now.masters }).masters.map((/** @type {any} */ { id, kerning, groups }) => ({ id, ...(kerning ? { kerning } : {}), ...(groups ? { groups } : {}) }));
    if (sameField(moved, now.masters.map((/** @type {any} */ { id, kerning, groups }) => ({ id, kerning, groups })))) return { font: ran, clashes: [] };
    return { font: { ...ran, masters: ran.masters.map((/** @type {any} */ m) => ({ ...m, ...moved.find((/** @type {any} */ o) => o.id === m.id) })) }, clashes: [] };
  }
  if (!p.masters || !p.steps.some(setsKerning)) return { font: ran, clashes: [] };
  const ids = (/** @type {any[]} */ ms) => ms.map((m) => m.id).join('\n');
  if (whole && ids(p.masters.before) !== ids(now.masters)) return { font: ran, clashes: ['the masters'] };
  const styles = PROJECT_FIELDS.derivedStyles, had = p.meta?.before ?? {};
  const was = named('was', { masters: p.masters.before, derivedStyles: had.derivedStyles }), is = named('now', { masters: now.masters, derivedStyles: styles.get(now) });
  const clash = (/** @type {string[]} */ at) => { clashes.add(fieldLabel(now, at.filter((k) => k !== 'ufo').join('/'))); };
  const masters = ran.masters.map((/** @type {any} */ m) => {
    const [w, n] = [was, is].map((x) => x.masters.find((/** @type {any} */ o) => o.id === m.id));
    if (!w || !n) return m;
    const { kerning: k0, groups: g0, ...w1 } = w, { kerning: k1, groups: g1, ...e1 } = m, { kerning: k2, groups: g2, ...n1 } = n;
    const unlike = (/** @type {string[]} */ pair) => { clashes.add(`the kerning of ${pair.map(groupName).join(' ')}`); };
    const kerning = whole ? merge([], k0, k1, k2, unlike) : k1, groups = whole ? mergeGroups(g0, g1, g2) : g1;
    // A pair changed since that is not what it was made, or that has a group with no glyph left in it.
    const empty = (/** @type {string} */ k) => isGroupKey(k) && g2?.[k]?.length && !groups?.[k]?.length;
    for (const a of keysOf(k0, k2)) for (const b of keysOf(k0?.[a], k2?.[a])) {
      const v = k2?.[a]?.[b];
      if (v !== k0?.[a]?.[b] && (kerning?.[a]?.[b] !== v || (v !== undefined && (empty(a) || empty(b))))) unlike([a, b]);
    }
    const inGroups = (/** @type {any} */ groups, /** @type {string} */ glyph, /** @type {boolean} */ first) => Object.keys(groups ?? {}).filter((k) => k.startsWith(KERN1) === first && groups[k].includes(glyph)).sort().join('\n');
    for (const glyph of new Set([g0, g2].flatMap((g) => Object.values(g ?? {}).flat()))) for (const first of [true, false]) {
      const at = inGroups(g2, glyph, first);
      if (at !== inGroups(g0, glyph, first) && at !== inGroups(groups, glyph, first)) clashes.add(`the kerning group of ${glyph}`);
    }
    return whole ? { ...merge(['masters', m.id], w1, e1, n1, clash), ...(kerning ? { kerning } : {}), ...(groups && (g1 || g2) ? { groups } : {}) } : m;
  });
  if (!whole) return { font: ran, clashes: [...clashes] };
  /** @type {Record<string, any>} */
  const fields = {};
  for (const [k, { get }] of Object.entries(PROJECT_FIELDS)) {
    const [w, at] = k === 'derivedStyles' ? [was.derivedStyles, is.derivedStyles] : [had[k], get(now)];
    const value = k in had ? merge([k], w, get(ran), at, clash) : at;
    fields[k] = sameField(value, get(now)) ? get(now) : value;
  }
  return { font: clashes.size ? ran : applyFields({ ...ran, masters }, fields), clashes: [...clashes] };
}
