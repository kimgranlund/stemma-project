// What an accept would take back of a glyph's later changes: the drawing, width, name and the rest that the designer set
// after the proposal was made, and a glyph they deleted that it would bring back (#987, docs/design/undo-authors.md).
// Kerning and the project's own values are commitLater.js's.
//
// A later change is taken back where the accept leaves exactly what the proposal showed, as if the change had not been
// made. An edit that builds on it, such as a move by 10 of a node the designer has moved, leaves something else and lands.
//
// Exports: takenBack, takenBackText.

import { glyphNameOf } from '../core/ids.js';

/** @typedef {{ name: string, deleted: boolean, what: string[] }} TakenBack name: the glyph's now, or the one it had; what: in words */

/** Not a person's: the number the next id takes, and whose layer it is. */
const OWN = new Set(['id', 'seq', 'idEpoch', 'glyph', 'masterId']);
/** @type {Record<string, string>} what a glyph's fields and a layer's are called; any other is one of its settings */
const WORDS = { name: 'name', unicodes: 'code points', width: 'width', paths: 'drawing', components: 'components', anchors: 'anchors', treatments: 'treatments', alternates: 'alternates', metricsKeys: 'spacing links', backgroundImage: 'background image', tags: 'tags', note: 'note', label: 'colour label', skeleton: 'drawing', anatomy: 'stroke tags' };
const LAYERS = new Set(['layers', 'intermediates', 'smartLayers']);

/** @param {any} a @param {any} b */
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** A list whose items each have a key of their own, as a record; null for any other. @param {any} v @returns {Record<string, any> | null} */
function byKey(v) {
  if (v === undefined) return {};
  if (v === null || typeof v !== 'object') return null;
  if (!Array.isArray(v)) return v;
  const keys = v.map((x) => x?.id ?? x?.smartId ?? null);
  return keys.includes(null) || new Set(keys).size !== keys.length ? null : Object.fromEntries(v.map((x, i) => [keys[i], x]));
}

/**
 * Whether anything the designer set since is as the proposal showed it, and not as they left it.
 * @param {any} was when it was proposed @param {any} edit as the proposal shows it @param {any} now @param {any} next as the accept leaves it @returns {boolean}
 */
function lost(was, edit, now, next) {
  if (same(now, was) || same(next, now)) return false;
  const all = [was, edit, now, next].map(byKey);
  if (all.includes(null) || all.every((v) => !Object.keys(v ?? {}).length)) return same(next, edit);
  const [w, e, n, x] = /** @type {Record<string, any>[]} */ (all);
  if ([...new Set([w, n].flatMap(Object.keys))].some((k) => !OWN.has(k) && lost(w[k], e[k], n[k], x[k]))) return true;
  // The order of what all four have, as a designer's own order of the paths is.
  const order = (/** @type {any} */ v) => (Array.isArray(v) ? Object.keys(byKey(v) ?? {}).filter((k) => all.every((o) => o && Object.hasOwn(o, k))).join('\n') : '');
  const [ow, oe, on, ox] = [was, edit, now, next].map(order);
  return on !== ow && ox !== on && ox === oe;
}

/** @param {any} was @param {any} edit @param {any} now @param {any} next @returns {string[]} */
function lostWords(was, edit, now, next) {
  /** @type {Set<string>} */
  const out = new Set();
  const fields = (/** @type {any[]} */ four, /** @type {boolean} */ layer) => {
    const [w, e, n, x] = four.map((v) => v ?? {});
    for (const k of new Set([w, n].flatMap(Object.keys))) {
      if (OWN.has(k)) continue;
      if (!layer && LAYERS.has(k)) {
        const sets = [w[k], e[k], n[k], x[k]].map((v) => v ?? {});
        for (const id of new Set(sets.flatMap(Object.keys))) {
          const at = sets.map((s) => s[id]);
          // One layer, or the part layers of a master.
          if (at.some(Array.isArray)) { if (lost(at[0], at[1], at[2], at[3])) out.add('drawing'); } else fields(at, true);
        }
      } else if (lost(w[k], e[k], n[k], x[k])) out.add(WORDS[k] ?? 'settings');
    }
  };
  fields([was, edit, now, next], false);
  return [...out];
}

/**
 * The glyphs whose later changes an accept would take back. A glyph the edit deletes is not one: what was done to it goes with it.
 * @param {{ before: Record<string, any>, after: Record<string, any> }} p the proposal, with each glyph as it was and as it is shown
 * @param {any} font the font now @param {(id: string) => any} next the glyph of an id as the accept leaves it, or undefined where it leaves it alone
 * @param {(name: string) => boolean} [wanted] whether a name the proposal shows is picked @returns {TakenBack[]}
 */
export function takenBack(p, font, next, wanted = () => true) {
  const shown = new Map(Object.entries(p.after).flatMap(([name, g]) => (g?.id ? [[g.id, { name, glyph: g }]] : [])));
  return Object.entries(p.before).flatMap(/** @returns {TakenBack[]} */ ([name, was]) => {
    const edit = was?.id && shown.get(was.id);
    if (!edit || !(wanted(name) || wanted(edit.name))) return [];
    const at = font.glyphs[name]?.id === was.id ? name : glyphNameOf(font, was.id), now = at == null ? undefined : font.glyphs[at];
    if (now === was) return [];
    const left = next(was.id);
    if (!left || left === now) return [];
    if (!now) return [{ name, deleted: true, what: [] }];
    const what = lostWords(was, edit.glyph, now, left);
    return what.length ? [{ name: at ?? name, deleted: false, what }] : [];
  });
}

/** What was changed or deleted since, in words; more: other things that changed. @param {TakenBack[]} back @param {string[]} more @param {(names: string[]) => string} list */
export function takenBackText(back, more, list) {
  const changed = [...back.filter((b) => !b.deleted).map(({ name, what }) => `the ${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0]} of ${name}`), ...more], gone = back.filter((b) => b.deleted).map((b) => b.name);
  return [...(changed.length ? [`${list(changed)} changed`] : []), ...(gone.length ? [`${list(gone)} ${gone.length > 1 ? 'were' : 'was'} deleted`] : [])].join(' and ');
}
