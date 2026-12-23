// The Components pane's model, pure and free of Solid so node tests can read it
// (Solid's web build needs a document). Where the glyph in view is used through
// components in the master in view (issue #62, on componentUses in
// src/core/model.js), the placements it holds itself, and the return trail that
// takes the designer back after they go to a host or a source.

import { componentUses, findPath, findPoint, isSegId, nodeIdForSeg, layerInView, masterOfTarget, sourceTargets } from '../../core/model.js';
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
 * @param {any} font
 * @param {string} glyph
 * @param {string} masterId
 * @returns {{ verdict: string, complete: boolean, rows: { host: string, direct: boolean, placement: string, via: string, where: string, key: string }[], notes: string[] }}
 */
export function usesModel(font, glyph, masterId) {
  masterId = masterOfTarget(masterId); // where a glyph is placed is per master, also with an intermediate layer in view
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
    placement: u.chain[0].placement,
    via: u.chain.slice(1).map((c) => c.glyph).join(' → '),
    where: transformWords(u.transform),
    key: `${u.host}/${u.chain.map((c) => c.placement).join('/')}`,
  }));
  const notes = r.diagnostics.map((d) => (DIAGNOSTIC_WORDS[d.kind] ?? ((x) => JSON.stringify(x)))(d));
  return { verdict: r.complete ? verdict : `${verdict} The search is incomplete.`, complete: r.complete, rows, notes };
}

/** The placements the glyph in view holds in one master: id, base, where, and whether the base exists. */
export function placementsModel(font, glyph, masterId) {
  const layer = layerInView(font.glyphs[glyph], masterId);
  return (layer?.components ?? []).map((c) => ({
    id: c.id, base: c.base, where: transformWords(c.transform), exists: !!font.glyphs[c.base],
    x: Math.round((c.transform?.[4] ?? 0) * 100) / 100, y: Math.round((c.transform?.[5] ?? 0) * 100) / 100,
  }));
}

/**
 * @typedef {object} KeptView  the canvas's zoom and pan, and where they were taken (src/app.js keptView)
 * @property {number} zoom
 * @property {number} tx
 * @property {number} ty
 * @property {boolean} fitted   nobody had zoomed or panned it since its last fit
 * @property {'main' | 'split'} half
 * @property {string | null} scene   the scene that half showed
 * @property {boolean} split   whether Split was open
 */

/**
 * @typedef {object} TrailStop  a place to come back to, held by id (.claude/rules/ids.md)
 * @property {string | null} glyphId
 * @property {string} master          master id
 * @property {string[]} selection     selected point ids
 * @property {boolean} byAgent        whether the agent made that selection
 * @property {KeptView | null} viewport
 */

/** How many stops the trail keeps; older ones fall off. */
export const TRAIL_LIMIT = 20;

/**
 * A stop for the place in view, taken before going to a host or a source.
 * @param {any} font
 * @param {{ glyph: string, master: string, selection?: Iterable<string>, agentSelection?: boolean }} at
 * @param {KeptView | null} [viewport]
 * @returns {TrailStop}
 */
export function trailStop(font, { glyph, master, selection = [], agentSelection = false }, viewport = null) {
  return { glyphId: glyphIdOf(font, glyph), master, selection: [...selection], byAgent: !!agentSelection, viewport: viewport ? { ...viewport } : null };
}

/**
 * Where "Back" leads: the last stop whose glyph and master still exist, with the glyph's
 * current name and only the selected points that still exist; stops that no longer resolve
 * are dropped. Returns { stop, trail } (stop null when none).
 * @param {any} font
 * @param {TrailStop[]} trail
 * @returns {{ stop: (TrailStop & { glyph: string }) | null, trail: TrailStop[] }}
 */
export function resolveTrail(font, trail) {
  const left = [...trail];
  while (left.length) {
    const t = left.pop();
    const name = t.glyphId ? glyphNameOf(font, t.glyphId) : null;
    const layer = name ? font.glyphs[name].layers[t.master] : null;
    if (layer) return { stop: { ...t, glyph: name, selection: t.selection.filter((id) => findPoint(layer, id)) }, trail: left };
  }
  return { stop: null, trail: [] };
}

/**
 * @typedef {object} Viewport  the canvas zoom and pan (the panel context's viewport)
 * @property {() => KeptView} get
 * @property {(v: KeptView) => void} set   puts it back where it was taken, else fits
 * @property {() => void} [fit]
 */

/**
 * Go to a host or a source: keep a stop for the place in view, then show the glyph, fitted.
 * Only the view changes (no op, no undo step). Returns the new trail.
 * @param {any} session
 * @param {TrailStop[]} trail
 * @param {string} name
 * @param {Viewport} [viewport]
 * @returns {TrailStop[]}
 */
export function goToGlyph(session, trail, name, viewport) {
  const s = session.state;
  if (!s.font.glyphs[name] || name === s.glyph) return trail;
  const next = [...trail, trailStop(s.font, s, viewport?.get() ?? null)].slice(-TRAIL_LIMIT);
  session.canvas.setGlyph(name);
  viewport?.fit?.();
  return next;
}

/**
 * Back to the last stop: its glyph, master, selection and viewport. Returns the new trail.
 * @param {any} session
 * @param {TrailStop[]} trail
 * @param {Viewport} [viewport]
 * @returns {TrailStop[]}
 */
export function goBack(session, trail, viewport) {
  const { stop, trail: rest } = resolveTrail(session.state.font, trail);
  if (!stop) return rest;
  // Both setters clear the selection, so it goes back last.
  session.canvas.setGlyph(stop.glyph);
  session.canvas.setMaster(stop.master);
  if (stop.selection.length) session.canvas.setSelection(stop.selection, { byAgent: stop.byAgent });
  if (stop.viewport) viewport?.set(stop.viewport);
  return rest;
}

/**
 * The closed paths a selection touches in one layer, for "Extract selected paths" (#79):
 * a path id counts itself, a node, handle or segment id counts the path it is on. Paths keep
 * the layer's order. Open paths are listed apart, because the operation refuses them.
 * @param {any} layer
 * @param {Iterable<string>} selection
 * @returns {{ paths: string[], open: string[] }}
 */
export function selectedPaths(layer, selection) {
  const hit = new Set();
  if (!layer) return { paths: [], open: [] };
  for (const raw of selection) {
    const id = String(raw);
    if (id[0] === 'p' && findPath(layer, id)) { hit.add(id); continue; }
    const at = findPoint(layer, isSegId(id) ? nodeIdForSeg(id) : id);
    if (at) hit.add(layer.paths[at.pathIndex].id);
  }
  const paths = [], open = [];
  for (const p of layer?.paths ?? []) if (hit.has(p.id)) (p.closed ? paths : open).push(p.id);
  return { paths, open };
}

/** A free name for a new part of glyph: glyph.part1, glyph.part2 ... */
export function partName(font, glyph) {
  let i = 1;
  while (font.glyphs[`${glyph}.part${i}`]) i++;
  return `${glyph}.part${i}`;
}

/** What an edit result says in one line: applied, proposed for review, or its warnings. */
export function editWords(r) {
  if (!r) return '';
  if (!r.applied) return `Proposed for review${r.reason ? `: ${r.reason}` : ''}.`;
  return (r.warnings ?? []).join(' ');
}

/**
 * One placement in each master. Placement ids are given per layer, so the same placement can
 * carry another id in another master; it is matched by its base and its place among the
 * layer's placements of that base (the second o.part1 is the second o.part1 everywhere).
 * @returns {{ ids: Record<string, string>, missing: string[] }}
 */
export function placementAcross(font, glyph, masterId, id, masterIds) {
  const comps = (mid) => layerInView(font.glyphs[glyph], mid)?.components ?? [];
  const c = comps(masterId).find((x) => x.id === id);
  const ids = {}, missing = [];
  if (!c) return { ids, missing: masterIds };
  const nth = comps(masterId).filter((x) => x.base === c.base).indexOf(c);
  for (const mid of masterIds) {
    const there = comps(mid).filter((x) => x.base === c.base)[nth];
    if (there) ids[mid] = there.id; else missing.push(mid);
  }
  return { ids, missing };
}

/**
 * The steps a typed x or y offset makes: a moveComponent by the difference from the master in
 * view, in that master or (all) in every master, each naming that master's own placement id.
 * Empty when nothing would move.
 */
export function offsetSteps(font, glyph, masterId, id, axis, value, all = false) {
  const c = (layerInView(font.glyphs[glyph], masterId)?.components ?? []).find((x) => x.id === id);
  if (!c || !Number.isFinite(value)) return [];
  const d = value - c.transform[axis === 'x' ? 4 : 5];
  if (!d) return [];
  const { ids } = placementAcross(font, glyph, masterId, id, all ? (font.glyphs[glyph] ? sourceTargets(font.glyphs[glyph]) : []) : [masterId]);
  return Object.entries(ids).map(([mid, cid]) => ({ op: 'moveComponent', glyph, args: { id: cid, dx: axis === 'x' ? d : 0, dy: axis === 'y' ? d : 0 }, master: mid, scope: 'this' }));
}

/**
 * The step that decomposes one placement in every master, or the reason it can't be one step:
 * decomposeComponents runs in every master with the same ids.
 * @returns {{ step: { op: string, glyph: string, args: { ids: string[] } } } | { problem: string }}
 */
export function decomposeStep(font, glyph, masterId, id) {
  const all = font.masters.map((m) => m.id);
  const { ids, missing } = placementAcross(font, glyph, masterId, id, all);
  const name = (mid) => font.masters.find((m) => m.id === mid)?.name ?? mid;
  if (missing.length) return { problem: `${id} has no matching placement in ${missing.map(name).join(', ')}.` };
  const other = all.find((mid) => ids[mid] !== id);
  if (other) return { problem: `${id} is ${ids[other]} in ${name(other)}; placements with different ids in different masters can't be decomposed in one step yet.` };
  return { step: { op: 'decomposeComponents', glyph, args: { ids: [id] } } };
}
