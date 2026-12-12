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
      if (incoming) { const row = [gid, otRound(incoming.x), otRound(incoming.y)]; b.marks.push(row); m.marks.push(row); }
      if (outgoing) (isMark.get(n) ? m.bases : b.bases).push([gid, otRound(outgoing.x), otRound(outgoing.y)]);
    }
    if (!b.bases.length && !m.bases.length) notes.add(`Marks with _${x} have nothing to attach to: no glyph has a ${x} anchor.`);
    base.push(b);
    mark.push(m);
  }
  if (skipped.size) notes.add(`Anchors ${[...skipped].sort().join(', ')} are not attachment chains Stemma builds yet (ligature, caret or cursive anchors); they are left out of mark positioning.`);
  const classes = new Map();
  if (chains.size) for (const n of names) if (gidOf.get(n)) classes.set(gidOf.get(n), isMark.get(n) ? 3 : 1);
  return { marks: { base, mark }, classes, notes: [...notes], count: chains.size };
}
