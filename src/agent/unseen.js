// What the chat's agent has not been told: the changes others made since it was last told, and its own from an
// answer the chat dropped (docs/design/undo-authors.md, "Edits the agent has not seen").
//
//   const unseen = createUnseen({ font: () => s.font });
//   unseen.begin();                        // the chat sends a request: from the first one on, changes are kept
//   unseen.moved(entry, 'redo', false);    // a step landed or was redone ('redo'), or was undone ('undo'); true: by a call the chat made
//   unseen.tell();                         // the note for the model, at most ten lines, or null; what it says is then told
//   unseen.meets(step);                    // the untold changes a step would write over, as lines; null when there are none
//   unseen.end(kept);                      // the answer ended: one the chat dropped gives back what it told
//
// A step is kept by reference when it lands, and read only when the list is, so a drag costs nothing more. Each
// value a step changes has a key (a width, a point, a kerning pair), with the value as the agent last knew it.

import { fieldLabel, PROJECT_FIELDS } from '../core/projectFields.js';

/** @import { Font } from '../core/types.js' */
/** @typedef {{ was: any, why: string[] }} Item a changed value as the agent last knew it, and the steps that changed it */
/** @typedef {{ label: string, by?: import('../core/policy.js').CallerKind, glyphs: Record<string, { before: any, after: any }>, masters?: { before: any[], after: any[] } | null, meta?: any, order?: { before: string[], after: string[] } }} UndoStep an undo step, as far as this file reads it */

/** How many lines one note says; the rest wait for the next one. */
const LINES = 10;
/** How many points, pairs or fields one line names before it counts the rest. */
const NAMED = 4;
/** A step that changes more glyphs than this is one change, named as a whole, so the list and the work stay small in a large font. */
const MANY = 20;
/** How long one name, label or value may be. A line is never cut, since all it stands for counts as told: past NAMED it counts. */
const WORDS = 60;
/** How many glyphs a step that changed many names, and how many a stop names past its lines. */
const GLYPHS = 100;

/** The most characters a list of names takes in a message to the model: names can be long, so a count alone is no cap. */
const LIST_CHARS = 2000;

/**
 * Names joined by commas, the first most of them and no more than LIST_CHARS characters, then how many are left out.
 * @param {readonly string[]} list @param {number} most @returns {string}
 */
export function nameList(list, most) {
  let n = 0, length = 0;
  while (n < list.length && n < most && (!n || length + list[n].length + 2 <= LIST_CHARS)) length += list[n++].length + 2;
  return `${list.slice(0, n).join(', ')}${n < list.length ? ` and ${list.length - n} more` : ''}`;
}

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

/** A glyph's values, by key, but for what it shares with skip. @param {any} g @param {any} [skip] @returns {Map<string, any>} */
function glyphValues(g, skip = null) {
  const out = new Map();
  if (!g) return out;
  out.set(key('glyph', g.id), true);
  for (const k of Object.keys(g)) if (k !== 'id' && k !== 'layers' && !(skip && skip[k] === g[k])) out.set(key('glyph', g.id, 'field', k), g[k]);
  for (const [mid, l] of Object.entries(g.layers ?? {})) {
    if (l === skip?.layers?.[mid]) continue;
    // all: whether the layer is there and which points its ids name. A change to it covers every key inside.
    out.set(key('glyph', g.id, 'layer', mid, 'all'), l.idEpoch ?? 0);
    layerValues(l, (value, ...parts) => out.set(key('glyph', g.id, 'layer', mid, ...parts), value));
  }
  return out;
}

/** The masters' values by key: each pair, each group, each number, and anything else whole; what a master shares with its namesake in skip is left out. @param {readonly any[] | undefined} masters @param {readonly any[]} [skip] @returns {Map<string, any>} */
function masterValues(masters, skip = []) {
  const out = new Map();
  for (const m of masters ?? []) {
    const other = skip.find((o) => o.id === m.id);
    if (other === m) continue;
    out.set(key('master', m.id), true);
    for (const [k, v] of Object.entries(m)) {
      const held = other?.[k];
      if (k === 'id' || (other && held === v)) continue;
      const each = (/** @type {any} */ from, /** @type {any} */ to, /** @type {string[]} */ ...at) => { for (const [a, x] of Object.entries(from ?? {})) if (!(to && a in to && to[a] === x)) out.set(key('master', m.id, ...at, a), x); };
      if (k === 'kerning') { for (const [a, row] of Object.entries(v ?? {})) if (held?.[a] !== row) each(row, held?.[a], 'kerning', a); }
      else if (['groups', 'metrics', 'zones', 'location'].includes(k)) each(v, held, k);
      else if (k === 'ufo') {
        for (const [part, x] of Object.entries(v ?? {})) {
          if (x && typeof x === 'object') each(x, held?.[part], part);
          else out.set(key('master', m.id, part), x);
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

/** The steps that changed many glyphs, each by a number of its own. @type {WeakMap<UndoStep, string>} */
const manyIds = new WeakMap();
let manyCount = 0;
const manyId = (/** @type {UndoStep} */ step) => { if (!manyIds.has(step)) manyIds.set(step, String(++manyCount)); return /** @type {string} */ (manyIds.get(step)); };

/** Whether a glyph changed at all, but for the layers of masters that came or went: what it shares is compared by reference. @param {any} a @param {any} b @param {ReadonlySet<string>} without */
function touched(a, b, without) {
  if (!a || !b) return true;
  if ([...new Set([...Object.keys(a), ...Object.keys(b)])].some((k) => k !== 'layers' && a[k] !== b[k])) return true;
  return [...new Set([...Object.keys(a.layers ?? {}), ...Object.keys(b.layers ?? {})])].some((m) => !without.has(m) && a.layers?.[m] !== b.layers?.[m]);
}

/**
 * Whether glyphs both orders hold change places: one added, deleted or renamed does not move the others.
 * @param {string[]} from @param {string[]} to @param {Map<string, { a?: any, b?: any }>} [byId] the glyphs changed between them, which a rename is followed by
 */
function reordered(from, to, byId = new Map()) {
  const was = new Map(), now = new Map();
  for (const [id, { a, b }] of byId) if (a && b && a.name !== b.name) { was.set(a.name, id); now.set(b.name, id); }
  const old = from.map((n) => was.get(n) ?? n), here = to.map((n) => now.get(n) ?? n);
  const [inOld, inHere] = [new Set(old), new Set(here)];
  const stayed = here.filter((n) => inOld.has(n));
  return old.filter((n) => inHere.has(n)).some((n, i) => n !== stayed[i]);
}

/**
 * Every value a step changed, by key, with its value before. way: 'redo' for a step that landed or came back,
 * 'undo' for one taken back. A master that came or went is its own key, which covers its layer in every glyph.
 * @param {UndoStep} step @param {'undo' | 'redo'} way @param {ReadonlySet<string> | null} [only] read these glyphs alone, each value by value however many the step changed @returns {Map<string, any>}
 */
function stepValues(step, way, only = null) {
  const [from, to] = way === 'redo' ? /** @type {const} */ (['before', 'after']) : /** @type {const} */ (['after', 'before']);
  const out = new Map();
  const add = (/** @type {Map<string, any>} */ m) => { for (const [k, v] of m) out.set(k, v); };
  const held = (/** @type {'before' | 'after'} */ side) => new Set((step.masters?.[side] ?? []).map((m) => m.id));
  const [old, now] = [held(from), held(to)];
  const without = new Set([...old, ...now].filter((id) => !old.has(id) || !now.has(id)));
  // Glyphs are matched by id, so a rename is one glyph, and one deleted and made again by name is two.
  /** @type {Map<string, { a?: any, b?: any }>} */
  const byId = new Map();
  for (const sides of Object.values(step.glyphs)) {
    if (sides[from]) byId.set(sides[from].id, { ...byId.get(sides[from].id), a: sides[from] });
    if (sides[to]) byId.set(sides[to].id, { ...byId.get(sides[to].id), b: sides[to] });
  }
  const changed = [...byId.entries()].filter(([id, { a, b }]) => (!only || only.has(id)) && touched(a, b, without));
  if (!only && changed.length > MANY) out.set(key('many', manyId(step)), { state: way === 'redo' ? 'undone' : 'done', how: changed.every(([, { a }]) => !a) ? 'added' : changed.every(([, { b }]) => !b) ? 'deleted' : 'changed', glyphs: new Map(changed.map(([id, { a, b }]) => [id, (b ?? a).name])) });
  else for (const [, { a, b }] of changed) add(changedValues(glyphValues(a, b), glyphValues(b, a)));
  if (step.masters) add(changedValues(masterValues(step.masters[from], step.masters[to]), masterValues(step.masters[to], step.masters[from])));
  for (const k of step.meta?.keys ?? []) out.set(key('font', k), step.meta[from]?.[k]);
  if (step.order && reordered(step.order[from], step.order[to], byId)) out.set(key('order'), step.order[from]);
  return out;
}

/**
 * The error of a change that is stopped (commitTools.js): nothing landed, and the same call sent again applies.
 */
export class UnseenChange extends Error {
  /** @param {string} reason the caller policy's @param {string[]} lines what changed */
  constructor(reason, lines) {
    super(`Not run, and the font was not changed: ${reason}. Changed since you last looked:\n${lines.map((l) => `- ${l}`).join('\n')}\nIf what you asked for still fits what is there now, send it again and it applies; otherwise change it, or ask the designer.`);
    this.name = 'UnseenChange';
  }
}

/** The keys that cover a key: itself, and the whole glyph, layer or master it is in. @param {string} k @returns {string[]} */
function covers(k) {
  const p = k.split(SEP);
  return [k, ...(p[0] === 'glyph' || p[0] === 'master' ? [key(p[0], p[1])] : []), ...(p[2] === 'layer' ? [key(...p.slice(0, 4), 'all'), key('master', p[3])] : [])];
}

/** @param {{ font: () => Font }} opts */
export function createUnseen({ font }) {
  let on = false;
  /** @type {{ step: UndoStep, way: 'undo' | 'redo', own: boolean }[]} */
  let moves = [];
  /** What the agent has not been told. @type {Map<string, Item>} */
  let items = new Map();
  /** What this answer told it or changed itself: the chat forgets both if it drops the answer. @type {Map<string, Item>} */
  let known = new Map();
  /** Whether each step that changed many glyphs is in the font now. @type {Map<string, 'done' | 'undone'>} */
  const states = new Map();
  /** What a stopped edit's error named, each with its value then: told when the next note goes, since calls of the same answer run before the agent reads it. @type {Map<string, any>} */
  const named = new Map();
  const clear = () => { moves = []; items = new Map(); known = new Map(); states.clear(); named.clear(); };
  const told = (/** @type {string} */ k) => {
    const item = items.get(k), before = known.get(k);
    if (item) known.set(k, before ? { was: before.was, why: [...new Set([...before.why, ...item.why])] } : item);
    items.delete(k);
  };

  /** Read the steps that landed since the last time. */
  function fold() {
    for (const { step, way, own } of moves) {
      const why = way === 'undo' ? `undone: ${step.label}` : step.label;
      for (const [k, was] of stepValues(step, way)) {
        if (k.startsWith(`many${SEP}`)) states.set(k, way === 'redo' ? 'done' : 'undone');
        const item = items.get(k) ?? { was, why: [] };
        if (!item.why.includes(why)) item.why.push(why);
        if (!own) { items.set(k, item); continue; }
        // The agent's own change is its to know, unless the answer is dropped. One on top of a change it has not been
        // told of leaves that untold, with what the value is now.
        if (items.has(k)) continue;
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
    /** @type {Map<string, Item & { now: any }>} */
    const out = new Map();
    if (!items.size) return out;
    const f = font();
    // Only the glyphs and masters on the list are read, so a large font costs no more than a small one.
    const ids = { glyph: new Set(), master: new Set() };
    for (const k of items.keys()) { const [kind, id] = k.split(SEP); if (kind === 'glyph' || kind === 'master') ids[kind].add(id); }
    const values = masterValues(f.masters.filter((m) => ids.master.has(m.id)));
    if (items.has(key('order'))) values.set(key('order'), Object.keys(f.glyphs));
    if (ids.glyph.size) for (const g of Object.values(f.glyphs)) if (ids.glyph.has(g.id ?? '')) for (const [k, v] of glyphValues(g)) values.set(k, v);
    for (const [k, item] of items) {
      const parts = k.split(SEP);
      const now = parts[0] === 'font' ? PROJECT_FIELDS[/** @type {keyof typeof PROJECT_FIELDS} */ (parts[1])].get(f)
        : parts[0] === 'many' ? { ...item.was, state: states.get(k) } : values.get(k);
      // An order is back only while every glyph the agent knew is there by its name: one renamed or gone since may be the one that moved.
      const back = parts[0] === 'many' ? item.was.state === now.state
        : parts[0] === 'order' ? !reordered(item.was, now) && item.was.every((/** @type {string} */ n) => Object.hasOwn(f.glyphs, n)) : same(item.was, now);
      if (back) items.delete(k);
      else out.set(k, { ...item, now });
    }
    return out;
  }

  return {
    /** A request starts. Before the chat's first one nothing is kept: the agent knows nothing that could be out of date. */
    begin() { on = true; },
    /** A step landed, was undone or was redone. @param {UndoStep} step @param {'undo' | 'redo'} way @param {boolean} own a call the chat made did it */
    moved(step, way, own) { if (on) moves.push({ step, way, own }); },
    /** The note for the model, or null. What it says counts as told; lines past the tenth wait for the next note. @returns {string | null} */
    tell() {
      if (!on) return null;
      const untold = open();
      // What a stop named is told by now, unless it changed again since.
      for (const [k, now] of named) if (untold.has(k) && same(untold.get(k)?.now, now)) { told(k); untold.delete(k); }
      named.clear();
      if (!untold.size) return null;
      const lines = unseenLines(untold, font());
      const said = lines.slice(0, LINES);
      for (const l of said) for (const k of l.keys) told(k);
      const rest = lines.length - said.length;
      return [
        '[Changed since you last looked, not by you. What you read before about these is out of date.]',
        ...said.map((l) => `- ${l.text}`),
        ...(rest ? [`- and ${rest} more change${rest === 1 ? '' : 's'}, listed next time.`] : []),
      ].join('\n');
    },
    /**
     * The untold changes a step would write over, as lines for its error, or null. Asked before a call the chat makes
     * lands it. What the lines say is told once the results go to the model.
     * @param {UndoStep} step the change, as the undo step it would be @returns {string[] | null}
     */
    meets(step) {
      if (!on) return null;
      const untold = open();
      if (!untold.size) return null;
      const keys = [...untold.keys()].map((k) => ({ k, parts: k.split(SEP) }));
      const ids = new Set(keys.filter(({ parts }) => parts[0] === 'glyph').map(({ parts }) => parts[1]));
      const writes = new Set(stepValues(step, 'redo', ids).keys());
      const around = new Set([...writes].flatMap(covers));
      const sides = Object.values(step.glyphs);
      const hit = new Set(keys.filter(({ k, parts: [kind, id, ...rest] }) => around.has(k) || covers(k).some((c) => writes.has(c))
        || (kind === 'many' && sides.some(({ before, after }) => untold.get(k)?.was.glyphs.has((before ?? after)?.id)))
        || (kind === 'master' && !rest.length && sides.some(({ before, after }) => before?.layers?.[id] !== after?.layers?.[id]))).map(({ k }) => k));
      if (!hit.size) return null;
      // A path whose list of points changed is said by the points that came and went.
      for (const { k, parts } of keys) {
        if (!hit.has(k) || parts[4] !== 'path') continue;
        const { was, now } = /** @type {{ was: any, now: any }} */ (untold.get(k));
        const [old, here] = [new Set(was?.points), new Set(now?.points)];
        for (const id of new Set([...old, ...here])) if (old.has(id) !== here.has(id)) hit.add(key(...parts.slice(0, 4), 'point', id));
      }
      // What a glyph, layer or master that is named as a whole covers is told with it.
      const said = new Map([...untold].filter(([k]) => covers(k).some((c) => hit.has(c))));
      for (const [k, { now }] of said) named.set(k, now);
      const lines = unseenLines(said, font());
      const rest = lines.slice(LINES);
      return [...lines.slice(0, LINES).map((l) => l.text), ...(rest.length ? [`and in ${rest.length} more: ${nameList(rest.map((l) => l.head), GLYPHS)}`] : [])];
    },
    /** The answer ended. kept: the chat keeps it. A dropped one's words are gone, so what it told, and what it changed, is untold again. @param {boolean} kept */
    end(kept) {
      fold();
      if (!kept) for (const [k, item] of known) items.set(k, { was: item.was, why: [...new Set([...item.why, ...(items.get(k)?.why ?? [])])] });
      known = new Map();
      named.clear();
    },
    /** Another font opened: the same conversation, with nothing of this font told or untold. */
    fontOpened: clear,
    /** A new conversation. */
    reset() { clear(); on = false; },
  };
}

/** Text someone typed, as one line of bounded length: a line break in a name or a label cannot start a line of its own in the note. @param {string} t @param {number} [max] */
const clean = (t, max = WORDS) => {
  const line = t.slice(0, max * 4).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
  return line.length > max || t.length > max * 4 ? `${line.slice(0, max - 1)}…` : line;
};
const num = (/** @type {any} */ v) => (typeof v === 'number' ? String(Math.round(v * 100) / 100) : v == null ? 'none' : typeof v === 'string' ? clean(v) : null);
/** The first few, then a count. @param {string[]} list @param {number} [most] */
const some = (list, most = NAMED) => (list.length > most ? `${list.slice(0, most).map((x) => clean(x)).join(', ')} and ${list.length - most} more` : list.map((x) => clean(x)).join(', '));

/** The stored fields whose names are the code's, in words. @type {Record<string, string>} */
const FIELD_WORDS = { familyName: 'family name', defaultMaster: 'default master', designspace: 'axes and instances', system: 'type system', derivedStyles: 'derived styles', metricsKeys: 'spacing links', dir: 'direction', intermediates: 'intermediate layers' };

/**
 * The untold changes as lines, one per glyph and master, with the keys each line tells.
 * @param {Map<string, Item & { now: any }>} open @param {Font} font @returns {{ head: string, text: string, keys: string[] }[]}
 */
function unseenLines(open, font) {
  const masterName = (/** @type {string} */ id) => font.masters.find((m) => m.id === id)?.name ?? open.get(key('master', id, 'name'))?.was ?? id;
  const ids = new Set([...open.keys()].map((k) => k.split(SEP)).filter(([kind]) => kind === 'glyph').map(([, id]) => id));
  const glyphName = new Map(ids.size ? Object.entries(font.glyphs).filter(([, g]) => ids.has(g.id ?? '')).map(([name, g]) => [g.id, name]) : []);
  /** @type {Map<string, { head: string, master: string, keys: string[], parts: [string[], Item & { now: any }][] }>} */
  const groups = new Map();
  for (const [k, item] of open) {
    const parts = k.split(SEP);
    const [kind, id] = parts;
    const layer = kind === 'glyph' && parts[2] === 'layer' ? parts[3] : null;
    // A glyph or master that came or went is one line, which covers everything inside it.
    const around = (kind === 'glyph' || kind === 'master') && open.has(key(kind, id)) ? key(kind, id) : layer && open.has(key('master', layer)) ? key('master', layer) : null;
    const name = kind === 'glyph' ? glyphName.get(id) ?? open.get(key('glyph', id, 'field', 'name'))?.was ?? id : kind === 'master' ? masterName(id) : '';
    const at = around ?? (kind === 'font' || kind === 'order' ? 'font' : key(kind, id ?? '', layer ?? ''));
    const head = around === key('master', layer ?? '') ? clean(masterName(layer ?? '')) : layer && !around ? `${clean(name)} ${clean(masterName(layer))}`
      : kind === 'many' ? '' : name ? clean(name) : 'font';
    const group = groups.get(at) ?? { head, master: kind === 'master' ? id : '', keys: [], parts: [] };
    group.keys.push(k);
    if (!around || k === around) group.parts.push([layer ? parts.slice(4) : parts.slice(kind === 'glyph' || kind === 'master' ? 2 : 0), item]);
    groups.set(at, group);
  }
  return [...groups.values()].map(({ head, master, keys, parts }) => {
    // A master's number or font info in Glyphs' words, without the master's name, which the line opens with.
    const label = (/** @type {string[]} */ p) => fieldLabel(font, ['masters', master, ...p].join('/')).replace(`${masterName(master)} `, '');
    const why = [...new Set(keys.flatMap((k) => /** @type {Item} */ (open.get(k)).why))];
    const what = changeText(parts, label);
    return { head: head || what, text: `${head && `${head}: `}${what} (${some(why)})`, keys };
  });
}

/** What more than NAMED of one kind are called. @type {Record<string, string>} */
const KINDS = { kerning: 'kerning pairs', groups: 'kerning groups', metrics: 'metrics', zones: 'zones', location: 'axis positions', fontinfo: 'font info values', lib: 'settings', field: 'fields', font: 'fields', other: 'fields' };

/** What changed in one glyph, layer or master. @param {[string[], Item & { now: any }][]} parts @param {(parts: string[]) => string} fieldWords @returns {string} */
function changeText(parts, fieldWords) {
  const many = parts.find(([p]) => p[0] === 'many');
  if (many) return `${many[1].was.glyphs.size} glyphs ${many[1].was.how}: ${some([...many[1].was.glyphs.values()], GLYPHS)}`;
  const all = parts.find(([p]) => !p.length || p[0] === 'all');
  if (all) return all[1].now === undefined ? 'deleted' : all[1].was === undefined ? 'added' : 'redrawn or renumbered, so its point ids name other points';
  // Grouped once: a step can change many thousands of pairs.
  /** @type {Map<string, typeof parts>} */
  const byKind = new Map();
  for (const part of parts) { const list = byKind.get(part[0][0]); if (list) list.push(part); else byKind.set(part[0][0], [part]); }
  const of = (/** @type {string} */ kind) => byKind.get(kind) ?? [];
  const out = [];
  const wordsOf = (/** @type {string[]} */ [kind, a = '', b = '']) => {
    if (['metrics', 'zones', 'location', 'fontinfo', 'lib'].includes(kind)) return clean(fieldWords([kind, a]));
    if (kind === 'kerning') return `kerning ${clean(a)} ${clean(b)}`;
    if (kind === 'groups') return `kerning group ${clean(a)}`;
    if (['field', 'font', 'other'].includes(kind)) return FIELD_WORDS[a] ?? clean(a);
    return kind === 'order' ? 'glyph order' : clean(kind);
  };
  for (const [p, { was, now }] of parts) {
    const label = wordsOf(p);
    if (['path', 'point', 'component', 'anchor', 'treatment'].includes(p[0])) continue;
    const a = num(was), b = num(now);
    const alike = of(p[0]);
    if (alike.length > NAMED) {
      if (alike[0][0] === p) out.push(`${alike.length} ${KINDS[p[0]] ?? p[0]} changed: ${some(alike.map(([q]) => (['kerning', 'groups'].includes(q[0]) ? q.slice(1).join(' ') : wordsOf(q))))}`);
      continue;
    }
    out.push(a != null && b != null ? `${label} ${a} to ${b}` : `${label} changed`);
  }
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
