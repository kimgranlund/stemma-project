// What the chat's agent has not been told: the changes others made since it was last told, and its own from an
// answer the chat dropped (docs/design/undo-authors.md, "Edits the agent has not seen").
//
//   const unseen = createUnseen({ font: () => s.font });
//   unseen.begin();                        // the chat sends a request: from the first one on, changes are kept
//   unseen.moved(entry, 'redo', false);    // a step landed or was redone ('redo'), or was undone ('undo'); true: by a call the chat made
//   unseen.tell();                         // the note for the model, at most ten lines, or null; what it says is then told
//   unseen.end(kept);                      // the answer ended: one the chat dropped gives back what it told
//
// A step is kept by reference when it lands, and read only when the list is, so a drag costs nothing more. Each
// value a step changes has a key (a width, a point, a kerning pair), with the value as the agent last knew it.

import { fieldLabel } from '../core/projectFields.js';

/** @import { Font } from '../core/types.js' */
/** @typedef {{ was: any, why: string[] }} Item a changed value as the agent last knew it, and the steps that changed it */
/** @typedef {{ label: string, by?: import('../core/policy.js').CallerKind, glyphs: Record<string, { before: any, after: any }>, masters?: { before: any[], after: any[] } | null, meta?: any, order?: { before: string[], after: string[] } }} Step an undo step, as far as this file reads it */

/** How many lines one note says; the rest wait for the next one. */
const LINES = 10;
/** How many points, pairs or fields one line names before it counts the rest. */
const NAMED = 4;
const SEP = '\u0000';
const key = (/** @type {string[]} */ ...parts) => parts.join(SEP);

/** JSON with keys sorted, so two values that differ only in key order are the same. @param {any} v @returns {string} */
const stable = (v) => (v && typeof v === 'object'
  ? Array.isArray(v) ? `[${v.map(stable).join(',')}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
  : JSON.stringify(v) ?? 'null');
const same = (/** @type {any} */ a, /** @type {any} */ b) => a === b || stable(a) === stable(b);

/** The layer's own bookkeeping, which no reader is told of. */
const LAYER_SKIP = new Set(['seq', 'idEpoch', 'glyph', 'masterId', 'width', 'paths', 'components', 'anchors', 'treatments']);

/** One layer's values by kind and id. @param {any} l @param {(value: any, ...parts: string[]) => void} put */
function layerValues(l, put) {
  put(l.width, 'width');
  for (const p of l.paths ?? []) {
    put({ ...p, points: p.points.map((/** @type {any} */ q) => q.id) }, 'path', p.id);
    for (const q of p.points) put(q, 'point', q.id);
  }
  for (const c of l.components ?? []) put(c, 'component', c.id);
  for (const a of l.anchors ?? []) put(a, 'anchor', a.name);
  for (const t of l.treatments ?? []) put(t, 'treatment', t.id);
  // Anything else a layer holds has a key too, so no change is without one.
  for (const k of Object.keys(l)) if (!LAYER_SKIP.has(k)) put(l[k], 'other', k);
}

/** A glyph's values, by key, but for the layers it shares with skip. @param {any} g @param {any} [skip] @returns {Map<string, any>} */
function glyphValues(g, skip = null) {
  const out = new Map();
  if (!g) return out;
  out.set(key('glyph', g.id), true);
  for (const k of Object.keys(g)) if (k !== 'id' && k !== 'layers') out.set(key('glyph', g.id, 'field', k), g[k]);
  for (const [mid, l] of Object.entries(g.layers ?? {})) {
    if (l === skip?.layers?.[mid]) continue;
    // all: whether the layer is there and which points its ids name. A change to it covers every key inside.
    out.set(key('glyph', g.id, 'layer', mid, 'all'), l.idEpoch ?? 0);
    layerValues(l, (value, ...parts) => out.set(key('glyph', g.id, 'layer', mid, ...parts), value));
  }
  return out;
}

/** The masters' values by key: each pair, each group, each number, and anything else whole. @param {readonly any[] | undefined} masters @param {readonly any[]} [skip] @returns {Map<string, any>} */
function masterValues(masters, skip = []) {
  const out = new Map();
  for (const m of masters ?? []) {
    if (skip.includes(m)) continue;
    out.set(key('master', m.id), true);
    for (const [k, v] of Object.entries(m)) {
      if (k === 'id') continue;
      if (k === 'kerning') for (const [a, row] of Object.entries(v ?? {})) for (const [b, n] of Object.entries(/** @type {any} */ (row))) out.set(key('master', m.id, 'kerning', a, b), n);
      else if (['groups', 'metrics', 'zones', 'location'].includes(k)) for (const [a, x] of Object.entries(v ?? {})) out.set(key('master', m.id, k, a), x);
      else if (k === 'ufo') {
        for (const [part, held] of Object.entries(v ?? {})) {
          if (held && typeof held === 'object') for (const [a, x] of Object.entries(held)) out.set(key('master', m.id, part, a), x);
          else out.set(key('master', m.id, part), held);
        }
      } else out.set(key('master', m.id, k), v);
    }
  }
  return out;
}

/** The keys whose value differs between two maps, each with its value in the first. @param {Map<string, any>} a @param {Map<string, any>} b @returns {Map<string, any>} */
function changedValues(a, b) {
  const out = new Map();
  for (const [k, v] of a) if (!b.has(k) || !same(v, b.get(k))) out.set(k, v);
  for (const k of b.keys()) if (!a.has(k)) out.set(k, undefined);
  return out;
}

/**
 * Every value a step changed, by key, with its value before. way: 'redo' for a step that landed or came back,
 * 'undo' for one taken back.
 * @param {Step} step @param {'undo' | 'redo'} way @returns {Map<string, any>}
 */
function stepValues(step, way) {
  const [from, to] = way === 'redo' ? /** @type {const} */ (['before', 'after']) : /** @type {const} */ (['after', 'before']);
  const out = new Map();
  const add = (/** @type {Map<string, any>} */ m) => { for (const [k, v] of m) out.set(k, v); };
  // Glyphs are matched by id, so a rename is one glyph, and one deleted and made again by name is two.
  /** @type {Map<string, { a?: any, b?: any }>} */
  const byId = new Map();
  for (const sides of Object.values(step.glyphs)) {
    if (sides[from]) byId.set(sides[from].id, { ...byId.get(sides[from].id), a: sides[from] });
    if (sides[to]) byId.set(sides[to].id, { ...byId.get(sides[to].id), b: sides[to] });
  }
  for (const { a, b } of byId.values()) add(changedValues(glyphValues(a, b), glyphValues(b, a)));
  if (step.masters) add(changedValues(masterValues(step.masters[from], step.masters[to]), masterValues(step.masters[to], step.masters[from])));
  for (const k of step.meta?.keys ?? []) out.set(key('font', k), step.meta[from]?.[k]);
  if (step.order && ![...byId.values()].some(({ a, b }) => !a || !b || a.name !== b.name)) out.set(key('order'), step.order[from]);
  return out;
}

/** @param {{ font: () => Font }} opts */
export function createUnseen({ font }) {
  let on = false;
  /** @type {{ step: Step, way: 'undo' | 'redo', own: boolean }[]} */
  let moves = [];
  /** What the agent has not been told. @type {Map<string, Item>} */
  let items = new Map();
  /** What this answer told it or changed itself: the chat forgets both if it drops the answer. @type {Map<string, Item>} */
  let known = new Map();
  const clear = () => { moves = []; items = new Map(); known = new Map(); };

  /** Read the steps that landed since the last time. */
  function fold() {
    for (const { step, way, own } of moves) {
      const why = way === 'undo' ? `undone: ${step.label}` : step.label;
      for (const [k, was] of stepValues(step, way)) {
        const item = items.get(k) ?? { was, why: [] };
        if (!item.why.includes(why)) item.why.push(why);
        if (!own) { items.set(k, item); continue; }
        // The agent's own change is its to know, unless the answer is dropped.
        items.delete(k);
        const before = known.get(k);
        if (!before) known.set(k, item);
        else if (!before.why.includes(why)) before.why.push(why);
      }
    }
    moves = [];
  }

  /** The untold values that still differ from what the agent knew, each with its value now. */
  function open() {
    fold();
    const f = font();
    const values = new Map([...masterValues(f.masters), [key('order'), Object.keys(f.glyphs)]]);
    const ids = new Set([...items.keys()].filter((k) => k.startsWith(`glyph${SEP}`)).map((k) => k.split(SEP)[1]));
    for (const g of Object.values(f.glyphs)) if (ids.has(g.id ?? '')) for (const [k, v] of glyphValues(g)) values.set(k, v);
    /** @type {Map<string, Item & { now: any }>} */
    const out = new Map();
    for (const [k, item] of items) {
      const parts = k.split(SEP);
      const now = parts[0] === 'font' ? /** @type {any} */ (f)[parts[1]] : values.get(k);
      if (same(item.was, now)) items.delete(k); // changed back
      else out.set(k, { ...item, now });
    }
    return out;
  }

  return {
    /** A request starts. Before the chat's first one nothing is kept: the agent knows nothing that could be out of date. */
    begin() { on = true; },
    /** A step landed, was undone or was redone. @param {Step} step @param {'undo' | 'redo'} way @param {boolean} own a call the chat made did it */
    moved(step, way, own) { if (on) moves.push({ step, way, own }); },
    /** The note for the model, or null. What it says counts as told; lines past the tenth wait for the next note. @returns {string | null} */
    tell() {
      if (!on) return null;
      const lines = unseenLines(open(), font());
      if (!lines.length) return null;
      const said = lines.slice(0, LINES);
      for (const l of said) for (const k of l.keys) { if (!known.has(k)) known.set(k, /** @type {Item} */ (items.get(k))); items.delete(k); }
      const rest = lines.length - said.length;
      return [
        '[Changed since you last looked, not by you. What you read before about these is out of date.]',
        ...said.map((l) => `- ${l.text}`),
        ...(rest ? [`- and ${rest} more change${rest === 1 ? '' : 's'}, listed next time; read a glyph again before you edit it.`] : []),
      ].join('\n');
    },
    /** The answer ended. kept: the chat keeps it. A dropped one's words are gone, so what it told, and what it changed, is untold again. @param {boolean} kept */
    end(kept) {
      fold();
      if (!kept) for (const [k, item] of known) items.set(k, { was: item.was, why: [...new Set([...item.why, ...(items.get(k)?.why ?? [])])] });
      known = new Map();
    },
    /** Another font opened: the same conversation, with nothing of this font told or untold. */
    fontOpened: clear,
    /** A new conversation. */
    reset() { clear(); on = false; },
  };
}

const num = (/** @type {any} */ v) => (typeof v === 'number' ? String(Math.round(v * 100) / 100) : v == null ? 'none' : typeof v === 'string' ? v : null);
const short = (/** @type {string} */ t) => (t.length > 60 ? `${t.slice(0, 59)}…` : t);
/** The first few, then a count. @param {string[]} list @param {string} [what] */
const some = (list, what = 'more') => (list.length > NAMED ? `${list.slice(0, NAMED).join(', ')} and ${list.length - NAMED} ${what}` : list.join(', '));

/**
 * The untold changes as lines, one per glyph and master, with the keys each line tells.
 * @param {Map<string, Item & { now: any }>} open @param {Font} font @returns {{ text: string, keys: string[] }[]}
 */
function unseenLines(open, font) {
  const masterName = (/** @type {string} */ id) => font.masters.find((m) => m.id === id)?.name ?? id;
  const glyphName = new Map(Object.entries(font.glyphs).map(([name, g]) => [g.id, name]));
  /** @type {Map<string, { head: string, keys: string[], parts: [string[], Item & { now: any }][] }>} */
  const groups = new Map();
  for (const [k, item] of open) {
    const parts = k.split(SEP);
    const [kind, id] = parts;
    // A glyph or master that came or went is one line, which covers everything inside it.
    const whole = kind !== 'font' && kind !== 'order' && open.has(key(kind, id));
    const layer = kind === 'glyph' && parts[2] === 'layer' ? parts[3] : null;
    const name = kind === 'glyph' ? glyphName.get(id) ?? open.get(key('glyph', id, 'field', 'name'))?.was ?? id : kind === 'master' ? masterName(id) : '';
    const at = whole ? key(kind, id) : key(kind, id ?? '', layer ?? '');
    const group = groups.get(at) ?? { head: layer && !whole ? `${name} ${masterName(layer)}` : kind === 'glyph' || kind === 'master' ? name : 'font', keys: [], parts: [] };
    group.keys.push(k);
    if (!whole || parts.length === 2) group.parts.push([layer ? parts.slice(4) : parts.slice(kind === 'font' || kind === 'order' ? 0 : 2), item]);
    groups.set(at, group);
  }
  return [...groups.values()].map(({ head, keys, parts }) => {
    // A master's number or font info in Glyphs' words, without the master's name, which the line opens with.
    const label = (/** @type {string[]} */ p) => fieldLabel(font, ['masters', keys[0].split(SEP)[1], ...p].join('/')).replace(`${head} `, '');
    const why = [...new Set(keys.flatMap((k) => /** @type {Item} */ (open.get(k)).why))].map(short);
    return { text: `${head}: ${changeText(parts, label)} (${some(why)})`, keys };
  });
}

/** What changed in one glyph, layer or master. @param {[string[], Item & { now: any }][]} parts @param {(parts: string[]) => string} fieldWords @returns {string} */
function changeText(parts, fieldWords) {
  const all = parts.find(([p]) => !p.length || p[0] === 'all');
  if (all) return all[1].now === undefined ? 'deleted' : all[1].was === undefined ? 'added' : 'redrawn or renumbered, so its point ids name other points';
  const of = (/** @type {string} */ kind) => parts.filter(([p]) => p[0] === kind);
  const out = [];
  for (const [p, { was, now }] of parts) {
    const label = { width: 'width', field: p[1], font: p[1], kerning: `kerning ${p[1]} ${p[2]}`, groups: `kerning group ${p[1]}`, other: p[1], order: 'glyph order' }[p[0]]
      ?? (['metrics', 'zones', 'location', 'fontinfo', 'lib'].includes(p[0]) ? fieldWords(p) : undefined);
    if (p[0] === 'kerning' && of('kerning').length > NAMED) continue;
    if (['path', 'point', 'component', 'anchor', 'treatment'].includes(p[0])) continue;
    const a = num(was), b = num(now);
    out.push(a != null && b != null ? `${label ?? p[0]} ${a} to ${b}` : `${label ?? p[0]} changed`);
  }
  if (of('kerning').length > NAMED) out.push(`${of('kerning').length} kerning pairs changed`);
  // A path's points are told by their path when it came or went.
  const paths = of('path');
  const listed = new Set(paths.filter(([, i]) => !i.was || !i.now).flatMap(([, i]) => (i.was ?? i.now).points));
  const things = (/** @type {string} */ kind, /** @type {typeof parts} */ list, /** @type {(i: any) => string} */ nameOf) => {
    const come = list.filter(([, i]) => i.was === undefined), gone = list.filter(([, i]) => i.now === undefined), rest = list.filter(([, i]) => i.was !== undefined && i.now !== undefined);
    const names = (/** @type {typeof parts} */ l) => some(l.map(([p, i]) => `${p[1]}${nameOf(i)}`));
    const word = (/** @type {typeof parts} */ l) => (l.length === 1 ? kind : `${kind}s`);
    if (come.length) out.push(`${word(come)} added: ${names(come)}`);
    if (gone.length) out.push(`${word(gone)} removed: ${names(gone)}`);
    if (rest.length) out.push(`${word(rest)} changed: ${some(rest.map(([p, i]) => (typeof i.now.x === 'number' && (i.now.x !== i.was.x || i.now.y !== i.was.y) ? `${p[1]} to (${num(i.now.x)}, ${num(i.now.y)})` : `${p[1]}${nameOf(i)}`)))}`);
  };
  const points = of('point').filter(([p]) => !listed.has(p[1]));
  things('point', points, () => '');
  // A path that only lists its points anew is told by those points.
  things('path', paths.filter(([, i]) => !i.was || !i.now || !same({ ...i.was, points: 0 }, { ...i.now, points: 0 }) || !points.some(([, q]) => !q.was || !q.now)), () => '');
  things('component', of('component'), (i) => ` (${(i.now ?? i.was).base})`);
  things('anchor', of('anchor'), () => '');
  things('treatment', of('treatment'), (i) => ` (${(i.now ?? i.was).type})`);
  return out.join('; ');
}
