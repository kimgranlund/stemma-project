// The Components pane's model, pure and free of Solid so node tests can read it
// (Solid's web build needs a document). Where the glyph in view is used through
// components in the master in view (issue #62, on componentUses in
// src/core/model.js), the placements it holds itself, and the return trail that
// takes the designer back after they go to a host or a source.

import { componentUses } from '../../core/model.js';
import { glyphIdOf, glyphNameOf } from '../../core/ids.js';

const fmt = (n) => String(Math.round(n * 100) / 100);

/** A transform in words: "at 20, 0", with "mirrored", "scaled" or "rotated" when it is not a plain shift. */
export function transformWords(t = [1, 0, 0, 1, 0, 0]) {
  const [a, b, c, d, e, f] = t;
  const notes = [];
  if (Math.abs(b) > 1e-9 || Math.abs(c) > 1e-9) notes.push('rotated or slanted');
  else {
    if (a < 0 || d < 0) notes.push(a < 0 && d < 0 ? 'turned half round' : a < 0 ? 'mirrored left to right' : 'mirrored top to bottom');
    if (Math.abs(Math.abs(a) - 1) > 1e-9 || Math.abs(Math.abs(d) - 1) > 1e-9) notes.push(`scaled ${fmt(Math.abs(a))} × ${fmt(Math.abs(d))}`);
  }
  return `at ${fmt(e)}, ${fmt(f)}${notes.length ? `, ${notes.join(', ')}` : ''}`;
}

const DIAGNOSTIC_WORDS = {
  cycle: (d) => `A loop of components: ${d.chain.join(' → ')}.`,
  missingLayer: (d) => `${d.glyph} has no layer in this master, so ${d.host} draws nothing there.`,
  truncated: (d) => `Stopped following a chain deeper than 16: ${d.chain.join(' → ')}.`,
  limit: (d) => `Stopped after the first routes (${d.note}).`,
  smart: (d) => `${d.host} places ${d.glyph} as a smart component, so its points do not move one for one.`,
};

/**
 * The "Used in" list for one glyph and master: a verdict line, rows (one per route, direct
 * first by host), and notes for an incomplete search. Read-only.
 * @returns {{ verdict: string, complete: boolean, rows: { host: string, direct: boolean, via: string, where: string, key: string }[], notes: string[] }}
 */
export function usesModel(font, glyph, masterId) {
  if (!font.glyphs[glyph]) return { verdict: `No glyph ${glyph}.`, complete: true, rows: [], notes: [] };
  if (!font.masters.some((m) => m.id === masterId)) return { verdict: 'No master in view.', complete: true, rows: [], notes: [] };
  const r = componentUses(font, glyph, masterId);
  const master = font.masters.find((m) => m.id === masterId).name;
  const n = r.occurrences.total;
  const verdict = n
    ? `Changing ${glyph} in ${master} changes ${r.hosts} glyph${r.hosts === 1 ? '' : 's'}, ${n} placement${n === 1 ? '' : 's'}${r.occurrences.indirect ? ` (${r.occurrences.indirect} through another component)` : ''}.`
    : `${glyph} is not placed as a component in ${master}.`;
  const rows = r.uses.map((u) => ({
    host: u.host,
    direct: u.depth === 1,
    // The chain runs from the host down; the glyphs between host and source are the route.
    via: u.chain.slice(1).map((c) => c.glyph).join(' → '),
    where: transformWords(u.transform),
    key: `${u.host}/${u.chain.map((c) => c.placement).join('/')}`,
  }));
  const notes = r.diagnostics.map((d) => (DIAGNOSTIC_WORDS[d.kind] ?? ((x) => JSON.stringify(x)))(d));
  return { verdict: r.complete ? verdict : `${verdict} The search is incomplete.`, complete: r.complete, rows, notes };
}

/** The placements the glyph in view holds in one master: id, base, where, and whether the base exists. */
export function placementsModel(font, glyph, masterId) {
  const layer = font.glyphs[glyph]?.layers[masterId];
  return (layer?.components ?? []).map((c) => ({
    id: c.id, base: c.base, where: transformWords(c.transform), exists: !!font.glyphs[c.base],
  }));
}

/**
 * A stop on the return trail: the glyph (by id, so a rename keeps it), the master, the
 * selected point ids and the viewport, taken before going to a host or a source.
 */
export function trailStop(font, { glyph, master, selection = [] }, viewport = null) {
  return { glyphId: glyphIdOf(font, glyph), glyph, master, selection: [...selection], viewport: viewport ? { ...viewport } : null };
}

/**
 * Where "Back" leads: the last stop whose glyph and master still exist, with its current
 * name; stops that no longer resolve are dropped. Returns { stop, trail } (stop null when none).
 */
export function resolveTrail(font, trail) {
  const left = [...trail];
  while (left.length) {
    const t = left.pop();
    const name = t.glyphId ? glyphNameOf(font, t.glyphId) : (font.glyphs[t.glyph] ? t.glyph : null);
    if (name && font.masters.some((m) => m.id === t.master)) return { stop: { ...t, glyph: name }, trail: left };
  }
  return { stop: null, trail: [] };
}
