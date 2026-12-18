// Glyphs drawn small in the chat: the agent trace's before and after for each step that changed an
// outline, and a proposal card's glyphs (docs/design/screen-layout.md, Decisions of 18 December 2026).
// Pure helpers that return markup strings; the callers put them in the page.

import { layerToD } from '../core/svgpath.js';

/** The most glyphs one step or card draws; the rest are counted. */
export const THUMBS_MAX = 3;

/**
 * The glyphs whose outline in this master differs between two fonts. The model is plain data that an
 * edit copies on write, so a glyph or layer an edit left alone is the same object in both fonts.
 * @param {any} before @param {any} after @param {string} master a master id
 * @returns {string[]} glyph names, in the after font's order
 */
export function changedGlyphs(before, after, master) {
  if (!before || !after || before === after || before.glyphs === after.glyphs) return [];
  const out = [];
  for (const [name, g] of Object.entries(after.glyphs ?? {})) {
    const was = before.glyphs?.[name];
    if (g === was) continue;
    if (layerOf(g, master) !== layerOf(was, master)) out.push(name);
  }
  return out;
}

/**
 * The layer drawn for a glyph: the master's own, else the glyph's first.
 * @param {any} glyph @param {string} master
 * @returns {any}
 */
export function layerOf(glyph, master) {
  if (!glyph?.layers) return null;
  const id = String(master ?? '').split('~')[0];
  return glyph.layers[id] ?? Object.values(glyph.layers)[0] ?? null;
}

/**
 * The on-curve nodes that moved or are new in after, by stable id.
 * @param {any} before @param {any} after a layer each
 * @returns {{ x: number, y: number }[]}
 */
export function movedNodes(before, after) {
  const was = new Map();
  for (const p of before?.paths ?? []) for (const pt of p.points) if (pt.kind === 'node') was.set(`${p.id}/${pt.id}`, pt);
  const out = [];
  for (const p of after?.paths ?? []) for (const pt of p.points) {
    if (pt.kind !== 'node') continue;
    const w = was.get(`${p.id}/${pt.id}`);
    if (!w || w.x !== pt.x || w.y !== pt.y) out.push({ x: pt.x, y: pt.y });
  }
  return out;
}

/**
 * The largest node move in font units, rounded, or null when no node kept its id and moved.
 * @param {any} before @param {any} after a layer each
 * @returns {number | null}
 */
export function largestMove(before, after) {
  const was = new Map();
  for (const p of before?.paths ?? []) for (const pt of p.points) if (pt.kind === 'node') was.set(`${p.id}/${pt.id}`, pt);
  let best = null;
  for (const p of after?.paths ?? []) for (const pt of p.points) {
    const w = pt.kind === 'node' && was.get(`${p.id}/${pt.id}`);
    if (!w) continue;
    const d = Math.hypot(pt.x - w.x, pt.y - w.y);
    if (d > 0 && (best === null || d > best)) best = d;
  }
  return best === null ? null : Math.round(best);
}

/**
 * One layer as a small SVG on the master's vertical metrics, with marks at the given points.
 * @param {any} layer @param {{ ascender?: number, descender?: number }} [metrics] @param {{ x: number, y: number }[]} [marks]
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
 * Before and after of the changed glyphs, at most THUMBS_MAX, each captioned with its name and its
 * largest node move. escape: the page's HTML escaper. live: the layer as drawn, with its live treatments
 * applied (the session's live), so an ink trap shows; the stored layer when left out.
 * @param {{ before: any, after: any, master: string, names: string[], escape: (s: string) => string, live?: (layer: any) => any }} o
 * @returns {string}
 */
export function beforeAfterHtml({ before, after, master, names, escape, live = (layer) => layer }) {
  if (!names.length) return '';
  const metrics = (after?.masters ?? before?.masters ?? []).find((m) => m.id === String(master).split('~')[0])?.metrics ?? {};
  const shown = names.slice(0, THUMBS_MAX).map((name) => {
    const sa = layerOf(before?.glyphs?.[name], master), sb = layerOf(after?.glyphs?.[name], master);
    const a = sa && live(sa), b = sb && live(sb);
    const move = largestMove(a, b), marks = movedNodes(a, b);
    const caption = `${name}${!a ? ' · new' : move !== null ? ` · ${move}\u2009u` : marks.length ? ` · ${marks.length} new node${marks.length === 1 ? '' : 's'}` : ''}`;
    return `<span class="glyph-pair" role="img" aria-label="${escape(`${name}, before and after`)}">` +
      (a ? thumbSvg(a, metrics) : '') +
      thumbSvg(b, metrics, marks) + `<span class="glyph-pair-caption">${escape(caption)}</span></span>`;
  }).join('');
  const more = names.length > THUMBS_MAX ? `<span class="glyph-more">+${names.length - THUMBS_MAX} more</span>` : '';
  return `<div class="glyph-strip">${shown}${more}</div>`;
}
