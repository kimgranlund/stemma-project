// Glyphs drawn small in the chat: the agent trace's before and after for each step that changed a
// glyph, and a proposal card's glyphs (docs/design/screen-layout.md, Decisions of 18 December 2026).
// Pure helpers that return markup strings; the callers put them in the page.

import { layerToD } from '../core/svgpath.js';
import { layerOrMaster, masterOfTarget } from '../core/model.js';
import { standIns } from '../core/interpolate.js';

/** @import { Font, Glyph, Layer } from '../core/types.js' */

/** The most glyphs one step or card draws; the rest are counted. */
export const THUMBS_MAX = 3;

/**
 * The layer drawn for a glyph at a layer target: the layer in view (an intermediate layer included),
 * else its master's layer.
 * @param {Glyph | undefined} glyph @param {string} target a master id or 'm1~i1'
 * @returns {Layer | null}
 */
export function layerOf(glyph, target) {
  return glyph ? layerOrMaster(glyph, target)?.layer ?? null : null;
}

/**
 * The glyphs whose drawing at one layer target differs between two fonts. The model is plain data
 * that an edit copies on write, so a glyph or layer an edit left alone is the same object in both.
 * @param {Font | null | undefined} before @param {Font | null | undefined} after @param {string} target
 * @returns {string[]} glyph names, in the after font's order
 */
export function changedGlyphs(before, after, target) {
  if (!before || !after || before === after || before.glyphs === after.glyphs) return [];
  const out = [];
  for (const [name, g] of Object.entries(after.glyphs ?? {})) {
    const was = before.glyphs?.[name];
    if (g !== was && layerOf(g, target) !== layerOf(was, target)) out.push(name);
  }
  return out;
}

/**
 * Where to draw what changed between two fonts: the layer in view when it changed, else the first
 * master (in the after font's order) whose drawing changed, so an edit to another master is drawn
 * in that master. null when no drawing changed (kerning, font data).
 * @param {Font | null | undefined} before @param {Font | null | undefined} after @param {string} view the layer target in view
 * @returns {{ target: string, names: string[] } | null}
 */
export function changedView(before, after, view) {
  const here = changedGlyphs(before, after, view);
  if (here.length) return { target: view, names: here };
  for (const m of after?.masters ?? []) {
    if (m.id === view) continue;
    const names = changedGlyphs(before, after, m.id);
    if (names.length) return { target: m.id, names };
  }
  return null;
}

/**
 * The on-curve nodes of after that moved or are new, by stable id, and the largest move in font units
 * (rounded; null when no node kept its id and moved).
 * @param {Layer | null} before @param {Layer | null} after
 * @returns {{ marks: { x: number, y: number }[], largest: number | null }}
 */
export function nodeMoves(before, after) {
  const was = new Map();
  for (const p of before?.paths ?? []) for (const pt of p.points) if (pt.kind === 'node') was.set(`${p.id}/${pt.id}`, pt);
  const marks = [];
  let best = null;
  for (const p of after?.paths ?? []) for (const pt of p.points) {
    if (pt.kind !== 'node') continue;
    const w = was.get(`${p.id}/${pt.id}`);
    if (!w) { marks.push({ x: pt.x, y: pt.y }); continue; }
    const d = Math.hypot(pt.x - w.x, pt.y - w.y);
    if (d === 0) continue;
    marks.push({ x: pt.x, y: pt.y });
    if (best === null || d > best) best = d;
  }
  return { marks, largest: best === null ? null : Math.round(best) };
}

/**
 * One layer as a small SVG on the master's vertical metrics, with marks at the given points. The frame
 * follows layerToSVG (src/core/svgpath.js), which writes a standalone file with a fixed size and fill.
 * @param {Layer | null} layer @param {{ ascender?: number, descender?: number }} [metrics] @param {{ x: number, y: number }[]} [marks]
 * @returns {string}
 */
function thumbSvg(layer, metrics = {}, marks = []) {
  if (!layer) return '<svg class="glyph-thumb" viewBox="0 0 1 1" aria-hidden="true"></svg>';
  const top = (metrics.ascender ?? 800) + 40, bottom = (metrics.descender ?? -200) - 40;
  const pad = 40, w = Math.max(layer.width ?? 0, 1) + 2 * pad;
  const r = Math.round((top - bottom) / 16);
  const dots = marks.map((m) => `<circle class="glyph-thumb-mark" cx="${m.x}" cy="${-m.y}" r="${r}" vector-effect="non-scaling-stroke"/>`).join('');
  return `<svg class="glyph-thumb" viewBox="${-pad} ${-top} ${w} ${top - bottom}" aria-hidden="true"><path transform="scale(1 -1)" d="${layerToD(layer)}"/>${dots}</svg>`;
}

/**
 * Before and after of the changed glyphs at one layer target, at most THUMBS_MAX, each captioned with
 * its name, its master when masterLabel is given, and its largest node move.
 * escape: the page's HTML escaper. live: the layer as drawn from a font, with its live treatments applied
 * (the session's live), so an ink trap shows; the stored layer when left out. A base drawn as in its master is named under the drawings.
 * @param {{ before: Font, after: Font, target: string, names: string[], escape: (s: string) => string,
 *   live?: (layer: Layer, target: string, font: Font) => { layer: Layer, problems?: import('../core/interpolate.js').BaseProblem[] }, masterLabel?: string }} o
 * @returns {string}
 */
export function beforeAfterHtml({ before, after, target, names, escape, live = (layer) => ({ layer }), masterLabel }) {
  if (!names.length) return '';
  const metrics = (after?.masters ?? before?.masters ?? []).find((m) => m.id === masterOfTarget(target))?.metrics ?? {};
  /** @type {string[]} */
  const notes = [];
  const shown = names.slice(0, THUMBS_MAX).map((name) => {
    // A glyph with no layer at an intermediate place shows its master's, drawn as that master (#700).
    const fa = before?.glyphs?.[name] ? layerOrMaster(before.glyphs[name], target) : null, fb = after?.glyphs?.[name] ? layerOrMaster(after.glyphs[name], target) : null;
    const da = fa && live(fa.layer, fa.target, before), db = fb && live(fb.layer, fb.target, after);
    const a = da && da.layer, b = db && db.layer;
    const said = [...new Set([standIns(da?.problems), standIns(db?.problems)])].filter(Boolean).map((x) => `${name}: ${x}`);
    notes.push(...said);
    const { marks, largest } = nodeMoves(a, b);
    const what = !a ? ' · new' : largest !== null ? ` · ${largest}\u2009u` : marks.length ? ` · ${marks.length} new node${marks.length === 1 ? '' : 's'}` : '';
    const caption = `${name}${masterLabel ? ` (${masterLabel})` : ''}${what}`;
    return `<span class="glyph-pair" role="img" aria-label="${escape([`${caption}, before and after`, ...said].join('. '))}">` +
      (a ? thumbSvg(a, metrics) : '') +
      thumbSvg(b, metrics, marks) + `<span class="glyph-pair-caption">${escape(caption)}</span></span>`;
  }).join('');
  const more = names.length > THUMBS_MAX ? `<span class="glyph-more">+${names.length - THUMBS_MAX} more</span>` : '';
  return `<div class="glyph-strip">${shown}${more}${notes.map((x) => `<span class="glyph-strip-note">${escape(x)}</span>`).join('')}</div>`;
}
