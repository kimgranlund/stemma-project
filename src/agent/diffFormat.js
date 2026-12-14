// One diff format for what an edit changes (docs/design/cli-ideas.md, section 3): per glyph and
// master, the nodes moved (dx, dy in font units, keyed by stable id), the points, paths, components,
// anchors and treatments added or removed, the width before and after, and glyphs created or
// deleted by name; with the kerning pairs, font fields and warnings the edit carries. --plan prints
// it; proposals, explain and CI comments are to print the same thing.
//
//   const d = editDiff({ before, after, masterName, kerning, fields, meta, warnings, skipped });
//   d.glyphs[0]  // { glyph: 'n', change: 'edited', masters: [{ master: 'Bold', moved: [{ id: 'n4', dx: 0, dy: 8 }] }] }
//   diffText(d)  // "1 glyph, 1 master: n Bold: moved n4 by (0, 8)"
//
// Pure: reads two glyph maps and returns data. Numbers are rounded to 1/1000 of a unit, so float
// noise does not read as a move.

/** @typedef {{ id: string, dx: number, dy: number }} Move */
/** @typedef {{ id: string, type: string, target: string }} TreatmentRef */
/**
 * @typedef {object} MasterDiff
 * @property {string} master the master's name
 * @property {Move[]} [moved] points (nodes and handles) that kept their id and moved
 * @property {string[]} [added] point ids added to paths that were already there
 * @property {string[]} [removed] point ids removed from paths that are still there
 * @property {{ id: string, before: string, after: string }[]} [retyped] points whose node type or kind changed
 * @property {string[]} [reordered] paths whose points run in another order (reversed, or a new start node)
 * @property {{ added?: string[], removed?: string[], changed?: string[] }} [paths] whole paths, by id; changed: differs in a way listed nowhere else (closed, names)
 * @property {{ added?: string[], removed?: string[], moved?: Move[], changed?: string[] }} [components] by id; moved: the offset only changed
 * @property {{ added?: string[], removed?: string[], moved?: Move[] }} [anchors] by name
 * @property {{ added?: TreatmentRef[], removed?: TreatmentRef[], changed?: TreatmentRef[] }} [treatments] by id, with the type and what it sits on
 * @property {{ before: number, after: number }} [width]
 * @property {string[]} [other] other layer fields that changed (metricsKeys, lib, …)
 */
/**
 * @typedef {object} GlyphDiff
 * @property {string} glyph
 * @property {'created' | 'deleted' | 'edited' | 'renamed'} change
 * @property {string} [from] for a renamed glyph, its name before
 * @property {MasterDiff[]} [masters] the masters whose layer changed; for a created glyph, what each master's layer holds
 * @property {string[]} [fields] glyph fields that changed (unicodes, category, anatomy, intermediates, …); for a created glyph, the fields it is made with
 */
/**
 * @typedef {object} EditDiff
 * @property {{ glyphs: number, masters: number, moved: number }} counts
 * @property {GlyphDiff[]} glyphs
 * @property {any} [kerning] the kerning preview (changes.js kerningPreview)
 * @property {any[]} [fields] font fields written, as labelledFields gives them
 * @property {string[]} [meta] font keys that changed (masters, axes, …)
 * @property {string[]} [warnings] "code: message"
 * @property {any[]} [skipped] targets skipped, with a reason
 */

const r3 = (/** @type {number} */ v) => Math.round(v * 1000) / 1000;
const ids = (/** @type {any[] | undefined} */ list, key = 'id') => new Map((list ?? []).map((x, i) => [x[key] ?? `#${i}`, x]));
/** JSON with keys sorted, so two records that differ only in key order read as the same. @param {any} v @returns {string} */
const stable = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`) : JSON.stringify(v) ?? 'null');
const same = (/** @type {any} */ a, /** @type {any} */ b) => a === b || stable(a) === stable(b);
/** The object without its empty lists, empty objects and nulls. @template {Record<string, any>} T @param {T} o @returns {T} */
const nonEmpty = (o) => { for (const k of Object.keys(o)) if (o[k] == null || (Array.isArray(o[k]) && !o[k].length) || (typeof o[k] === 'object' && !Array.isArray(o[k]) && !Object.keys(o[k]).length)) delete o[k]; return o; };

/** The layer fields the diff reads itself; any other that changed is listed under other. */
const LAYER_READ = new Set(['paths', 'components', 'anchors', 'treatments', 'width', 'seq', 'idEpoch', 'glyph', 'masterId']);
/** The glyph fields that are not glyph-level properties. */
const GLYPH_SKIP = new Set(['layers', 'name', 'id']);

/**
 * One master's layer, before and after.
 * @param {any} a @param {any} b @returns {Omit<MasterDiff, 'master'>}
 */
export function layerDiff(a, b) {
  const pa = ids(a.paths), pb = ids(b.paths);
  const moved = [], added = [], removed = [], retyped = [], reordered = [], pathChanged = [];
  const typeOf = (/** @type {any} */ q) => q.nodeType ?? q.ufoType ?? q.kind;
  for (const [pid, path] of pb) {
    const was = pa.get(pid);
    if (!was || was === path) continue;
    const old = ids(was.points);
    const now = ids(path.points);
    const before = moved.length + added.length + removed.length + retyped.length;
    for (const [id, q] of now) {
      const o = old.get(id);
      if (!o) { added.push(id); continue; }
      const dx = r3(q.x - o.x), dy = r3(q.y - o.y);
      if (dx || dy) moved.push({ id, dx, dy });
      if (typeOf(o) !== typeOf(q)) retyped.push({ id, before: typeOf(o), after: typeOf(q) });
    }
    for (const id of old.keys()) if (!now.has(id)) removed.push(id);
    // The same points in another order: reversed, or a new start node.
    const kept = (/** @type {any[]} */ list, /** @type {Map<string, any>} */ other) => list.map((q) => q.id).filter((id) => other.has(id)).join(' ');
    const order = kept(was.points, now) !== kept(path.points, old);
    if (order) reordered.push(pid);
    const listed = order || moved.length + added.length + removed.length + retyped.length > before;
    // Fields of the path itself (closed, a name) are listed even when its points changed too.
    if (!same({ ...was, points: null }, { ...path, points: null }) || (!listed && !same(was, path))) pathChanged.push(pid);
  }
  const ca = ids(a.components), cb = ids(b.components);
  const cMoved = [], cChanged = [];
  for (const [id, c] of cb) {
    const o = ca.get(id);
    if (!o || o === c) continue;
    const t = c.transform ?? [1, 0, 0, 1, 0, 0], u = o.transform ?? [1, 0, 0, 1, 0, 0];
    const onlyOffset = o.base === c.base && t.slice(0, 4).every((/** @type {number} */ v, /** @type {number} */ k) => v === u[k]) && same({ ...o, transform: null }, { ...c, transform: null });
    if (onlyOffset) cMoved.push({ id, dx: r3(t[4] - u[4]), dy: r3(t[5] - u[5]) });
    else cChanged.push(id);
  }
  const aa = ids(a.anchors, 'name'), ab = ids(b.anchors, 'name');
  const aMoved = [];
  for (const [name, x] of ab) {
    const o = aa.get(name);
    if (!o || o === x) continue;
    const dx = r3(x.x - o.x), dy = r3(x.y - o.y);
    if (dx || dy) aMoved.push({ id: name, dx, dy });
  }
  const ta = ids(a.treatments), tb = ids(b.treatments);
  const ref = (/** @type {any} */ t) => ({ id: t.id, type: t.type, target: Object.values(t.target ?? {}).join(' ') });
  const keysOnly = (/** @type {Map<string, any>} */ x, /** @type {Map<string, any>} */ y) => [...x.keys()].filter((k) => !y.has(k));
  return nonEmpty(/** @type {Omit<MasterDiff, 'master'>} */ ({
    moved, added, removed, retyped, reordered,
    paths: nonEmpty({ added: keysOnly(pb, pa), removed: keysOnly(pa, pb), changed: pathChanged }),
    components: nonEmpty({ added: keysOnly(cb, ca), removed: keysOnly(ca, cb), moved: cMoved, changed: cChanged }),
    anchors: nonEmpty({ added: keysOnly(ab, aa), removed: keysOnly(aa, ab), moved: aMoved }),
    treatments: nonEmpty({
      added: [...tb.values()].filter((t) => !ta.has(t.id)).map(ref),
      removed: [...ta.values()].filter((t) => !tb.has(t.id)).map(ref),
      changed: [...tb.values()].filter((t) => ta.has(t.id) && !same(ta.get(t.id), t)).map(ref),
    }),
    width: a.width !== b.width ? { before: a.width, after: b.width } : undefined,
    other: [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !LAYER_READ.has(k) && !same(a[k], b[k])).sort(),
  }));
}

/**
 * The diff of an edit: glyphs before and after (changes.js diffGlyphs), plus what the proposal carries.
 * @param {{ before: Record<string, any>, after: Record<string, any>, masterName: (id: string) => string,
 *   renamed?: Record<string, string>, kerning?: any, fields?: any[], meta?: string[], warnings?: string[], skipped?: any[] }} input
 * @returns {EditDiff}
 */
export function editDiff({ before, after, masterName, renamed = {}, kerning, fields, meta, warnings, skipped }) {
  /** @type {GlyphDiff[]} */
  const glyphs = [];
  const touched = new Set();
  let moved = 0;
  // A rename shows as the old name gone and the new one made: read it as one glyph, compared with itself.
  const renamedTo = new Map(Object.entries(renamed ?? {}));
  const renamedFrom = new Map([...renamedTo].map(([from, to]) => [to, from]));
  for (const name of Object.keys(after)) {
    if (renamedTo.has(name) && !after[name]) continue;
    const from = renamedFrom.get(name);
    // A name renamed away and made again is a new glyph, not an edit of the old one.
    const a = from ? before[from] : renamedTo.has(name) ? undefined : before[name], b = after[name];
    if (!a && !b) continue;
    if (!a) {
      // A created glyph lists what each master's layer holds, as additions to an empty layer of the same width.
      const masters = Object.entries(b.layers ?? {}).map(([mid, l]) => {
        const { other, ...d } = layerDiff({ paths: [], components: [], anchors: [], treatments: [], width: l.width }, l);
        return { master: masterName(mid), mid, ...d };
      }).filter((m) => Object.keys(m).length > 2);
      for (const m of masters) touched.add(m.mid);
      const fields = Object.keys(b).filter((k) => !GLYPH_SKIP.has(k) && b[k] != null).sort();
      glyphs.push(nonEmpty(/** @type {GlyphDiff} */ ({ glyph: name, change: 'created', masters: masters.map(({ mid, ...m }) => m), fields })));
      continue;
    }
    if (!b) { glyphs.push({ glyph: name, change: 'deleted' }); continue; }
    const masters = [];
    for (const mid of new Set([...Object.keys(a.layers ?? {}), ...Object.keys(b.layers ?? {})])) {
      const la = a.layers?.[mid], lb = b.layers?.[mid];
      if (la === lb) continue;
      const d = !la ? { other: ['layer added'] } : !lb ? { other: ['layer removed'] } : layerDiff(la, lb);
      if (!Object.keys(d).length) continue;
      touched.add(mid);
      moved += d.moved?.length ?? 0;
      masters.push({ master: masterName(mid), ...d });
    }
    const fieldsChanged = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !GLYPH_SKIP.has(k) && !same(a[k], b[k])).sort();
    // A glyph the steps touched but left as it was (a move by 0, nothing to remove) is not a change.
    if (!from && !masters.length && !fieldsChanged.length) continue;
    glyphs.push(nonEmpty(/** @type {GlyphDiff} */ ({ glyph: name, change: from ? 'renamed' : 'edited', from, masters, fields: fieldsChanged })));
  }
  /** @type {EditDiff} */
  const out = { counts: { glyphs: glyphs.length, masters: touched.size, moved }, glyphs };
  if (kerning?.pairs) out.kerning = kerning;
  if (fields?.length) out.fields = fields;
  if (meta?.length) out.meta = meta;
  if (warnings?.length) out.warnings = warnings;
  if (skipped?.length) out.skipped = skipped;
  return out;
}

const plural = (/** @type {number} */ n, /** @type {string} */ w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const num = (/** @type {number} */ v) => String(r3(v));

/** Moves grouped by their (dx, dy): "n4 n7 by (0, 8)". */
function moveText(/** @type {Move[]} */ moves) {
  const by = new Map();
  for (const m of moves) {
    const k = `(${num(m.dx)}, ${num(m.dy)})`;
    by.set(k, [...(by.get(k) ?? []), m.id]);
  }
  return [...by].map(([k, list]) => `${list.join(' ')} by ${k}`).join('; ');
}

/**
 * The diff as text, one line per glyph and master, for a terminal or a PR comment.
 * @param {EditDiff} d
 * @returns {string}
 */
export function diffText(d) {
  const lines = [`${plural(d.counts.glyphs, 'glyph')}, ${plural(d.counts.masters, 'master')}, ${plural(d.counts.moved, 'point')} moved`];
  for (const g of d.glyphs) {
    if (g.change === 'deleted') { lines.push(`${g.glyph}: deleted`); continue; }
    if (g.change === 'created') lines.push(`${g.glyph}: created${g.fields?.length ? ` with ${g.fields.join(', ')}` : ''}`);
    if (g.change === 'renamed') lines.push(`${g.glyph}: renamed from ${g.from}`);
    if (g.change !== 'created' && g.fields?.length) lines.push(`${g.glyph}: changed ${g.fields.join(', ')}`);
    for (const m of g.masters ?? []) {
      const parts = [];
      if (m.moved?.length) parts.push(`moved ${moveText(m.moved)}`);
      if (m.added?.length) parts.push(`added ${m.added.join(' ')}`);
      if (m.removed?.length) parts.push(`removed ${m.removed.join(' ')}`);
      if (m.retyped?.length) parts.push(m.retyped.map((x) => `${x.id} ${x.before} → ${x.after}`).join(', '));
      if (m.reordered?.length) parts.push(`reordered ${m.reordered.join(' ')}`);
      for (const [k, w] of /** @type {const} */ ([['paths', 'path'], ['components', 'component'], ['anchors', 'anchor'], ['treatments', 'treatment']])) {
        const x = /** @type {any} */ (m)[k];
        if (!x) continue;
        const named = (/** @type {any[]} */ list) => list.map((t) => (typeof t === 'string' ? t : `${t.id} (${t.type}${t.target ? ` at ${t.target}` : ''})`)).join(' ');
        if (x.added?.length) parts.push(`added ${w}${x.added.length === 1 ? '' : 's'} ${named(x.added)}`);
        if (x.removed?.length) parts.push(`removed ${w}${x.removed.length === 1 ? '' : 's'} ${named(x.removed)}`);
        if (x.moved?.length) parts.push(`moved ${w}${x.moved.length === 1 ? '' : 's'} ${moveText(x.moved)}`);
        if (x.changed?.length) parts.push(`changed ${w}${x.changed.length === 1 ? '' : 's'} ${named(x.changed)}`);
      }
      if (m.width) parts.push(`width ${num(m.width.before)} → ${num(m.width.after)}`);
      if (m.other?.length) parts.push(`changed ${m.other.join(', ')}`);
      lines.push(`${g.glyph} ${m.master}: ${parts.join('; ') || 'changed'}`);
    }
  }
  if (d.kerning?.pairs) {
    lines.push(`kerning: ${plural(d.kerning.pairs, 'pair')} change`);
    for (const [master, list] of Object.entries(d.kerning.masters ?? {})) {
      for (const k of /** @type {any[]} */ (list)) lines.push(`kerning ${master}: ${k.pair.join(' ')} ${num(k.before)} → ${num(k.after)}`);
    }
  }
  if (d.meta?.length) lines.push(`font: changed ${d.meta.join(', ')}`);
  for (const f of d.fields ?? []) lines.push(`field: ${typeof f === 'string' ? f : f.label ?? f.path ?? JSON.stringify(f)}`);
  for (const w of d.warnings ?? []) lines.push(`warning: ${w}`);
  // Skipped targets can run to hundreds over a font: the text shows the first few, the data keeps them all.
  const SKIPPED_SHOWN = 5;
  for (const sk of (d.skipped ?? []).slice(0, SKIPPED_SHOWN)) lines.push(`skipped: ${sk.glyph ? `${sk.glyph} ` : ''}${sk.target ?? ''} (${sk.reason})`);
  if ((d.skipped?.length ?? 0) > SKIPPED_SHOWN) lines.push(`skipped: ${d.skipped.length - SKIPPED_SHOWN} more (--json lists them all)`);
  return lines.join('\n');
}
