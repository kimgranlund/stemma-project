// Mark attachment for the static writer (issue #82): GPOS mark-to-base and
// mark-to-mark lookups and GDEF glyph classes, built from the anchors of the
// layers being exported, the same anchors the editor's live composites follow.
//
// A glyph with an incoming anchor (_top, _bottom ...) is a mark. For each
// anchor name X that some mark takes as _X:
//   mark  (MarkBasePos)  marks with _X onto non-mark glyphs with X
//   mkmk  (MarkMarkPos)  marks with _X onto marks with X, so stacks build up
// Names that are not attachment chains are left out with a note: ligature
// anchors (top_1), carets (caret_1) and cursive entry/exit.

import { otRound } from './tables.js';

const UNSUPPORTED = /^(caret_|vcaret_|entry$|exit$)|_\d+$/;

/** A row [gid, x, y], carrying the glyph and anchor it came from for the variable writer. */
function anchorRow(gid, glyph, a) {
  return Object.assign([gid, otRound(a.x), otRound(a.y)], { glyph, anchor: a.name });
}

/**
 * marks: { base: [{ name, marks, bases }], mark: [{ name, marks, bases }] } with
 * rows [gid, x, y]; classes: Map(gid -> 1 base | 3 mark); notes: strings.
 */
export function markAttachment(names, layers, gidOf) {
  const notes = new Set();
  const anchorsOf = (n) => layers[n]?.anchors ?? [];
  const isMark = new Map(names.map((n) => [n, anchorsOf(n).some((a) => a.name.startsWith('_'))]));
  const chains = new Set();
  const skipped = new Set();
  for (const n of names) {
    for (const a of anchorsOf(n)) {
      if (!a.name.startsWith('_')) continue;
      const x = a.name.slice(1);
      if (UNSUPPORTED.test(x) || !x) skipped.add(a.name); else chains.add(x);
    }
  }
  const base = [], mark = [];
  for (const x of [...chains].sort()) {
    const b = { name: x, marks: [], bases: [] }, m = { name: x, marks: [], bases: [] };
    for (const n of names) {
      const gid = gidOf.get(n);
      if (gid == null) continue;
      const one = (name) => {
        const found = anchorsOf(n).filter((a) => a.name === name);
        if (found.length > 1) notes.add(`${n} has two ${name} anchors; the first is used.`);
        return found[0];
      };
      const incoming = one('_' + x), outgoing = one(x);
      if (incoming) { const row = anchorRow(gid, n, incoming); b.marks.push(row); m.marks.push(row); }
      if (outgoing) (isMark.get(n) ? m.bases : b.bases).push(anchorRow(gid, n, outgoing));
    }
    if (!b.bases.length && !m.bases.length) notes.add(`Marks with _${x} have nothing to attach to: no glyph has a ${x} anchor.`);
    base.push(b);
    mark.push(m);
  }
  if (skipped.size) notes.add(`Anchors ${[...skipped].sort().join(', ')} are not attachment chains Stemma builds yet (ligature, caret or cursive anchors); they are left out of mark positioning.`);
  // Glyph classes for the glyphs the lookups attach, as feaLib infers them from mark lookups (and so
  // fontmake writes them): bases 1, marks 3, marks that take marks 3. Glyphs in no lookup stay unclassified.
  const classes = new Map();
  for (const [list, baseClass] of /** @type {[any[], number][]} */ ([[base, 1], [mark, 3]])) {
    for (const c of list) {
      if (!c.marks.length || !c.bases.length) continue;
      for (const [g] of c.bases) if (g) classes.set(g, Math.max(classes.get(g) ?? 0, baseClass));
      for (const [g] of c.marks) if (g) classes.set(g, 3);
    }
  }
  return { marks: { base, mark }, classes, notes: [...notes], count: chains.size };
}

/**
 * Mark attachment for a variable font: the default master's lookups, with each
 * anchor's x and y varying as the masters' anchors do. deltas(values, has)
 * returns a row of deltas over the font's regions for one value per master
 * (has[i] false where master i lacks it), or null when it does not vary. A
 * varying coordinate gets row[3] (x) or row[4] (y) = { row }, which the caller
 * fills with a device { outer, inner } once the item variation store is built.
 * Returns markAttachment's result plus refs: [{ row, device? }] in store order.
 */
export function variableMarkAttachment(names, masterLayers, defIdx, gidOf, deltas) {
  const attach = markAttachment(names, masterLayers[defIdx], gidOf);
  const refs = [];
  const missing = new Set();
  const seen = new Set();
  for (const list of [...attach.marks.base, ...attach.marks.mark]) {
    for (const row of [...list.marks, ...list.bases]) {
      if (seen.has(row)) continue;
      seen.add(row);
      const found = masterLayers.map((layers) => layers[row.glyph]?.anchors?.find((a) => a.name === row.anchor));
      const has = found.map(Boolean);
      if (masterLayers.some((layers, i) => layers[row.glyph] && !found[i])) missing.add(`${row.glyph} ${row.anchor}`);
      for (const [k, axis] of [[3, 'x'], [4, 'y']]) {
        const d = deltas(found.map((a) => (a ? otRound(a[axis]) : 0)), has);
        if (!d) continue;
        row[k] = { row: d };
        refs.push(row[k]);
      }
    }
  }
  // Lookups and classes come from the default master, as fontmake takes them; say what other masters add.
  const known = new Set([...seen].map((r) => `${r.glyph} ${r.anchor}`));
  const extra = new Set();
  masterLayers.forEach((layers, i) => {
    if (i === defIdx) return;
    for (const n of names) for (const a of layers[n]?.anchors ?? []) if (!known.has(`${n} ${a.name}`) && !masterLayers[defIdx][n]?.anchors?.some((d) => d.name === a.name)) extra.add(`${n} ${a.name}`);
  });
  if (extra.size) attach.notes.push(`Mark positioning follows the default master's anchors; ${[...extra].slice(0, 5).join(', ')}${extra.size > 5 ? ' ...' : ''} ${extra.size === 1 ? 'is' : 'are'} only in other masters and left out.`);
  if (missing.size) attach.notes.push(`Some masters lack an anchor the default master has (${[...missing].slice(0, 5).join(', ')}${missing.size > 5 ? ' ...' : ''}); it is interpolated from the masters that have it.`);
  return { ...attach, refs };
}
