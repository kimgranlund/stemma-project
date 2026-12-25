// What an accept would take back of a glyph's later changes: the drawing, width, name and the rest that the designer set
// after the proposal was made, and a glyph they deleted that it would bring back (#987, docs/design/undo-authors.md).
// Kerning and the project's own values are commitLater.js's.
//
// A later change is taken back where the accept leaves exactly what the proposal showed, as if the change had not been
// made. An edit that builds on it, such as a move by 10 of a node the designer has moved, leaves something else and lands.
// The two are compared as they land, rounded where the font rounds, since a small change of the designer's can round away,
// and before that, since what a value rounds to depends on what is beside it: a handle the edit put level with a node off
// the grid rounds with it, and by itself once the node has moved. An edit that lands as the designer has it takes nothing back.
//
// Exports: takenBack, withUnshown, takenBackText.
import { registry } from '../kernel/index.js';

/** @typedef {{ name: string, shown: string[], deleted: boolean, what: string[] }} TakenBack name: the glyph's now, or the one it had; shown: its names in the proposal; what: in words */

/** Not a person's: the number the next id takes, and of a layer also whose it is. */
const OWN = new Set(['id', 'seq', 'idEpoch']), LAYER_OWN = new Set([...OWN, 'glyph', 'masterId']);
/** @type {Record<string, string>} what a glyph's fields and a layer's are called; any other is one of its settings */
const WORDS = { name: 'name', unicodes: 'code points', width: 'width', paths: 'drawing', components: 'components', anchors: 'anchors', treatments: 'treatments', alternates: 'alternates', metricsKeys: 'spacing links', backgroundImage: 'background image', tags: 'tags', note: 'note', label: 'colour label', skeleton: 'drawing', anatomy: 'stroke tags' };
const LAYERS = new Set(['layers', 'intermediates', 'smartLayers']);
/** @type {Record<string, string>} what layers that the designer added are called */
const ADDED = { intermediates: 'intermediate layers', smartLayers: 'part layers' };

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
 * @param {any} was when it was proposed @param {any} edit as the proposal shows it @param {any} now @param {any} next as the accept makes it
 * @param {any} editLands the edit as it would have landed, which can be rounded @param {any} nextLands what the accept makes as it lands @returns {boolean}
 */
function lost(was, edit, now, next, editLands, nextLands) {
  if (same(now, was) || same(nextLands, now)) return false;
  const all = [was, edit, now, next, editLands, nextLands].map(byKey);
  if (all.includes(null) || all.every((v) => !Object.keys(v ?? {}).length)) return same(next, edit) || same(nextLands, editLands);
  const [w, e, n, x, el, xl] = /** @type {Record<string, any>[]} */ (all);
  if ([...new Set([w, n].flatMap(Object.keys))].some((k) => !OWN.has(k) && lost(w[k], e[k], n[k], x[k], el[k], xl[k]))) return true;
  // The order of what all have, as a designer's own order of the paths is.
  const order = (/** @type {any} */ v) => (Array.isArray(v) ? Object.keys(byKey(v) ?? {}).filter((k) => all.every((o) => o && Object.hasOwn(o, k))).join('\n') : '');
  const [ow, oe, on, ox] = [was, edit, now, next].map(order);
  return on !== ow && ox !== on && ox === oe;
}

/** The places of a layer's points and anchors, by id. @param {any} layer @returns {Map<string, { x: number, y: number }>} */
const placesOf = (layer) => new Map([...(layer?.paths ?? []).flatMap((/** @type {any} */ p) => (p.points ?? []).map((/** @type {any} */ q) => [`${p.id} ${q.id}`, q])), ...(layer?.anchors ?? []).map((/** @type {any} */ a) => [a.id, a])]);

/** What most of these numbers are. @param {number[]} values */
function most(values) {
  /** @type {Map<number, number>} */
  const count = new Map();
  for (const v of values) { const k = Math.round(v * 1e6) / 1e6; count.set(k, (count.get(k) ?? 0) + 1); }
  return [...count].reduce((a, b) => (b[1] > a[1] ? b : a), [0, 0])[0];
}

/** The nodes beside each handle of a layer, by id as in placesOf. @param {any} layer @returns {Map<string, string[]>} */
const nodesOf = (layer) => new Map((layer?.paths ?? []).flatMap((/** @type {any} */ p) => (p.points ?? []).flatMap((/** @type {any} */ q, /** @type {number} */ i, /** @type {any[]} */ all) => (q.kind === 'handle'
  ? [[`${p.id} ${q.id}`, [all.at(i - 1), all[(i + 1) % all.length]].filter((o) => o.kind === 'node').map((o) => `${p.id} ${o.id}`)]] : []))));

/**
 * The layer an accept leaves, without a shift of the whole drawing that keeps what the designer moved within it. A sidebearing
 * set after they moved a stem puts the stem where the proposal showed it, and the rest as far from it as they left it.
 * It is no such shift where the designer moved most of the drawing, which half of it is not: that move is what the accept takes back.
 * Nor is a point the edit put somewhere itself part of it. Where that is a handle that only went with its node since, nothing of theirs is lost. Sideways only, as no edit gives a whole drawing a height.
 * @param {any} was @param {any} edit @param {any} now @param {any} next
 * @returns {{ half: boolean, its: Set<string>, without: (carried: Set<string>) => any } | null} half: they moved half of it; its: the points the shift carries; without: the layer with these put back; null where there is no such shift
 */
function unshifted(was, edit, now, next) {
  const [w, e, n, x] = [was, edit, now, next].map(placesOf), ids = [...w.keys()].filter((id) => e.has(id) && n.has(id) && x.has(id));
  const from = (/** @type {Map<string, any>} */ a, /** @type {Map<string, any>} */ b) => ids.map((id) => b.get(id).x - a.get(id).x);
  const moved = from(w, n), edited = from(w, e), off = from(e, x).map((d, i) => d - moved[i]), dx = off[0];
  const half = most(moved) !== 0;
  if (!dx || (half && moved.filter((d) => !d).length < ids.length / 2) || off.some((d) => Math.abs(d - dx) > 1e-6)) return null;
  const whole = most(edited), its = new Set(ids.filter((_, i) => Math.abs(edited[i] - whole) < 1e-6));
  const by = new Map(ids.map((id, i) => [id, moved[i]])), nodes = nodesOf(was), went = (/** @type {string} */ id) => by.has(id) && !!nodes.get(id)?.some((node) => by.get(node) === by.get(id));
  // Such a handle is given as the designer has it, which nothing counts as lost; one that they have where the edit put it is as it was.
  const back = (/** @type {Set<string>} */ carried, /** @type {any} */ q, /** @type {string} */ id) => (carried.has(id) ? { ...q, x: q.x - dx } : went(id) && n.get(id)?.x !== e.get(id)?.x ? { ...q, x: n.get(id)?.x } : q);
  return { half, its, without: (carried) => ({ ...next, ...(next.paths ? { paths: next.paths.map((/** @type {any} */ p) => ({ ...p, points: p.points?.map((/** @type {any} */ q) => back(carried, q, `${p.id} ${q.id}`)) })) } : {}), ...(next.anchors ? { anchors: next.anchors.map((/** @type {any} */ a) => back(carried, a, a.id)) } : {}) }) };
}
/**
 * What an accept makes of a layer and how that lands, each without such a shift. Rounding can make points that moved unlike each other seem to move as one, so where both have a shift it carries the same points in both, those it carries as it lands; and where they moved half of the drawing it is one only if both have it.
 * @param {any} was @param {any} edit @param {any} now @param {any} next @param {any} editLands @param {any} nextLands
 */
function bothUnshifted(was, edit, now, next, editLands, nextLands) {
  const a = unshifted(was, edit, now, next), b = unshifted(was, editLands, now, nextLands);
  if (a && b) return [a.without(b.its), b.without(b.its)];
  return a?.half || b?.half ? [next, nextLands] : [a?.without(a.its) ?? next, b?.without(b.its) ?? nextLands];
}

/** Part layers without whose they are. @param {any} v */
const parts = (v) => (Array.isArray(v) ? v.map(({ glyph: _g, masterId: _m, ...l }) => l) : v);

/** @param {any} was @param {any} edit @param {any} now @param {any} next @param {any} editLands @param {any} nextLands @returns {string[]} */
function lostWords(was, edit, now, next, editLands, nextLands) {
  /** @type {Set<string>} */
  const out = new Set();
  const fields = (/** @type {any[]} */ six, /** @type {boolean} */ layer) => {
    const [w, e, n, left, el, leftLands] = six.map((v) => v ?? {}), [x, xl] = layer ? bothUnshifted(w, e, n, left, el, leftLands) : [left, leftLands];
    for (const k of new Set([w, n].flatMap(Object.keys))) {
      if (LAYER_OWN.has(k)) continue;
      if (!layer && LAYERS.has(k)) {
        const sets = [w[k], e[k], n[k], x[k], el[k], xl[k]].map((v) => v ?? {});
        for (const id of new Set(sets.flatMap(Object.keys))) {
          const at = sets.map((s) => s[id]);
          // One layer, or the part layers of a master.
          if (ADDED[k] && at[0] === undefined && at[3] === undefined && at[2] !== undefined) out.add(ADDED[k]);
          else if (at.some(Array.isArray)) { const [a, b, c, d, f, g] = at.map(parts); if (lost(a, b, c, d, f, g)) out.add('drawing'); } else fields(at, true);
        }
      } else if (lost(w[k], e[k], n[k], x[k], el[k], xl[k])) out.add(WORDS[k] ?? 'settings');
    }
  };
  fields([was, edit, now, next, editLands, nextLands], false);
  return [...out];
}

/** A map's names by the id of their glyph. @param {Record<string, any>} glyphs @returns {Map<string, string[]>} */
function namesById(glyphs) {
  const out = new Map();
  for (const [name, g] of Object.entries(glyphs)) if (g?.id) out.set(g.id, [...out.get(g.id) ?? [], name]);
  return out;
}

/**
 * The proposal with the glyphs that land and that it does not show (#1014). A step on the whole font, such as the one rule for alternates
 * or the delete of an intermediate layer, changes each glyph that has the thing by then. It showed no change to one, so it showed it as it
 * was. One that was not in the font then had no alternates and no intermediate layers.
 * @param {{ before: Record<string, any>, after: Record<string, any>, glyphsThen: Record<string, any>, steps?: any[] }} p glyphsThen: every glyph as it was
 * @param {any} font the font now @param {Record<string, any>} next the glyphs that land @returns {typeof p}
 */
export function withUnshown(p, font, next) {
  const { before, after, glyphsThen, steps = [] } = p;
  const shown = new Set(Object.values(before).map((g) => g?.id)), names = Object.keys(next).filter((name) => font.glyphs[name] && !shown.has(font.glyphs[name].id));
  if (!names.length) return p;
  const had = namesById(glyphsThen), made = namesById(after);
  // What the edit puts back, by id: a glyph the designer has brought back since is compared with that.
  const back = new Map(steps.flatMap(({ op, args }) => (op === 'restoreGlyphs' ? Object.values(args.glyphs ?? {}) : [])).flatMap((g) => (g?.id && made.has(g.id) ? [[g.id, g]] : [])));
  // Under a key that is no glyph's name, as its name can be that of one the proposal shows. A glyph is found by its id.
  const unshown = names.map((name) => {
    const now = font.glyphs[name], [then] = had.get(now.id) ?? [], put = then === undefined ? back.get(now.id) : undefined;
    const was = put ?? (then === undefined ? { ...now, alternates: undefined, intermediates: undefined } : glyphsThen[then]);
    return { key: `${name} (not shown)`, was, edit: put ? after[/** @type {string[]} */ (made.get(now.id))[0]] : was };
  });
  return { ...p, before: { ...before, ...Object.fromEntries(unshown.map((u) => [u.key, u.was])) }, after: { ...after, ...Object.fromEntries(unshown.map((u) => [u.key, u.edit])) } };
}

/**
 * A glyph with the values of the parts it places under the names their axes have after the edit, so each is compared with what became
 * of it (#1014).
 * @param {{ steps?: any[], naming?: { ids?: Record<string, string | undefined> }[], glyphsThen?: Record<string, any> }} p naming: the names each font step gives, with the glyph each meant then
 * @returns {(glyph: any, glyphs: Record<string, any>) => any} glyphs: those of the font the glyph is in, which tell a part by the name it has there
 */
function withAxesOf({ steps = [], naming = [], glyphsThen = {} }) {
  /** @type {Map<string, [string, string][]>} a part's id -> its axes' names, as the steps change them */
  const by = new Map();
  /** @type {Map<string, string | undefined>} the id behind each name that the steps so far gave: a step names a part as they left it */
  const given = new Map(), idOf = (/** @type {string} */ name) => (given.has(name) ? given.get(name) : glyphsThen[name]?.id);
  let fontStep = 0;
  for (const { op, args } of steps) {
    if (registry.get(op).scope !== 'font') continue;
    const { ids = {} } = naming[fontStep++] ?? {};
    const to = op === 'setGlyphAxis' ? args.rename : undefined, id = idOf(args.glyph);
    if (id && to !== undefined) by.set(id, [...by.get(id) ?? [], [args.name, to]]);
    for (const [name, its] of Object.entries(ids)) given.set(name, its);
  }
  if (!by.size) return (glyph) => glyph;
  return (glyph, glyphs) => {
    // A value already under the new name, of an axis the edit deletes or one the designer named so since, stays apart: folded into one, its loss would not be seen. Always, so that the glyph as it was and as it is now are read alike.
    const placed = (/** @type {any} */ c) => {
      const names = c.values && by.get(glyphs[c.base]?.id);
      return names ? { ...c, values: names.reduce((v, [from, to]) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k === from ? to : k === to ? `${to} (another)` : k, x])), c.values) } : c;
    };
    // In the masters' layers, where the edit changes them (src/ops/smart.js).
    return { ...glyph, layers: Object.fromEntries(Object.entries(glyph.layers).map(([id, l]) => [id, l.components ? { ...l, components: l.components.map(placed) } : l])) };
  };
}

/**
 * The glyphs whose later changes an accept would take back. A glyph the edit deletes is not one: what was done to it goes with it.
 * Two glyphs can have one id, so a glyph is the one that keeps its name, and else one whose name is not the other's.
 * @param {{ before: Record<string, any>, after: Record<string, any>, steps?: any[], naming?: { ids?: Record<string, string | undefined> }[], glyphsThen?: Record<string, any> }} p the proposal, with each glyph as it was and as it is shown
 * @param {any} font the font now @param {Record<string, any>} next the glyphs as the accept makes them, not yet rounded; one it leaves alone can be missing
 * @param {(before: any, after: any) => any} landed a glyph as it lands, which can be rounded @param {(name: string) => boolean} [wanted] whether a name the proposal shows is picked
 * @returns {TakenBack[]}
 */
export function takenBack(p, font, next, landed, wanted = () => true) {
  const axes = withAxesOf(p);
  const ids = new Map([p.before, p.after, font.glyphs, next].map((m) => [m, /** @type {Map<string, string[]> | null} */ (null)]));
  const named = (/** @type {Record<string, any>} */ glyphs, /** @type {string} */ id) => {
    if (!ids.get(glyphs)) ids.set(glyphs, namesById(glyphs));
    return ids.get(glyphs)?.get(id) ?? [];
  };
  /** @param {Record<string, any>} glyphs @param {string} id @param {(string | undefined)[]} names those it can have @param {Record<string, any>} from what they were made from */
  const find = (glyphs, id, names, from) => names.find((n) => n !== undefined && glyphs[n]?.id === id) ?? named(glyphs, id).find((n) => from[n]?.id !== id);
  return Object.entries(p.before).flatMap(/** @returns {TakenBack[]} */ ([name, was]) => {
    if (!was?.id || font.glyphs[name] === was) return [];
    const to = find(p.after, was.id, [name], p.before);
    if (to === undefined || !(wanted(name) || wanted(to))) return [];
    const at = find(font.glyphs, was.id, [name], p.before), now = at === undefined ? undefined : font.glyphs[at];
    if (now === was) return [];
    const end = find(next, was.id, [at, to], font.glyphs), shown = [name, to];
    if (end === undefined || next[end] === now) return [];
    if (!now) return [{ name, shown, deleted: true, what: [] }];
    const what = lostWords(axes(was, p.glyphsThen ?? {}), p.after[to], axes(now, font.glyphs), next[end], landed(was, p.after[to]), landed(now, next[end]));
    return what.length ? [{ name: at ?? name, shown, deleted: false, what }] : [];
  });
}

/** What was changed or deleted since, in words; more: other things that changed. @param {TakenBack[]} back @param {string[]} more @param {(names: string[]) => string} list */
export function takenBackText(back, more, list) {
  /** @type {Map<string, string[]>} */
  const by = new Map();
  for (const { name, what, deleted } of back) if (!deleted) { const said = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0]; by.set(said, [...by.get(said) ?? [], name]); }
  const changed = [...[...by].map(([said, names]) => `the ${said} of ${list(names)}`), ...more], gone = back.filter((b) => b.deleted).map((b) => b.name);
  return [...(changed.length ? [`${list(changed)} changed`] : []), ...(gone.length ? [`${list(gone)} ${gone.length > 1 ? 'were' : 'was'} deleted`] : [])].join(' and ');
}
