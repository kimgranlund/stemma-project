// Glyphs drawn small in the chat: the agent trace's before and after for each step that changed a
// glyph, and a proposal card's glyphs (docs/design/screen-layout.md, Decisions of 18 December 2026).
// Pure helpers that return markup strings; the callers put them in the page.

import { layerToD } from '../core/svgpath.js';
import { layerOrMaster, masterOfTarget, targetLabel } from '../core/model.js';
import { standIns } from '../core/interpolate.js';

/** @import { Font, Glyph, Layer, Master } from '../core/types.js' */

/** What to draw of a change: the first letters, each with the layer targets it is drawn at, and how many more changed. @typedef {{ glyphs: { name: string, targets: string[] }[], more: number }} ThumbChanges */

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
 * How far each master is from one of them: by their places on the axes, each axis counted as 1 from end to end, and
 * then by the font's order, for masters with no places.
 * @param {readonly Master[]} masters @param {string} from @returns {(id: string) => number[]}
 */
function distanceFrom(masters, from) {
  const at = masters.findIndex((m) => m.id === from), here = masters[at]?.location ?? {};
  const spans = Object.keys(here).map((axis) => {
    const all = masters.map((m) => m.location?.[axis] ?? here[axis]);
    return /** @type {const} */ ([axis, Math.max(...all) - Math.min(...all)]);
  }).filter(([, span]) => span > 0);
  return (id) => {
    const i = masters.findIndex((m) => m.id === id), there = masters[i]?.location ?? {};
    return [spans.reduce((sum, [axis, span]) => sum + Math.abs((there[axis] ?? here[axis]) - here[axis]) / span, 0), Math.abs(i - at)];
  };
}

/**
 * What changed between two fonts, as the chat draws it: the first THUMBS_MAX letters, those that changed in the layer in
 * view before the others. Each is drawn in two places at most: the layer it shows in view when that changed, else the
 * first master that did; and, of its other masters that changed, the one farthest from it, so a Light and a Bold both
 * show. No letters when no drawing changed (kerning, font data). The model is plain data that an edit copies on write,
 * so a glyph or layer an edit left alone is the same object in both.
 * @param {Font | null | undefined} before @param {Font | null | undefined} after @param {string} view the layer target in view
 * @returns {ThumbChanges}
 */
export function changedDrawings(before, after, view) {
  if (!before || !after || before === after || before.glyphs === after.glyphs) return { glyphs: [], more: 0 };
  const masters = after.masters ?? [];
  const changed = (/** @type {string} */ name, /** @type {string} */ target) => layerOf(after.glyphs[name], target) !== layerOf(before.glyphs?.[name], target);
  /** @type {string[]} */
  const here = [], elsewhere = [];
  for (const [name, g] of Object.entries(after.glyphs ?? {})) {
    if (g === before.glyphs?.[name]) continue;
    if (changed(name, view)) here.push(name);
    else if (masters.some((m) => changed(name, m.id))) elsewhere.push(name);
  }
  const names = [...here, ...elsewhere];
  const glyphs = names.slice(0, THUMBS_MAX).map((name, i) => {
    const reached = masters.map((m) => m.id).filter((id) => changed(name, id));
    const first = i < here.length ? view : reached[0];
    // A glyph with no layer of its own in view shows its master's there, which is not drawn again.
    const shown = layerOrMaster(after.glyphs[name], first)?.target ?? first;
    const far = distanceFrom(masters, masterOfTarget(first));
    const second = reached.filter((id) => id !== shown).map((id) => ({ id, far: far(id) })).sort((a, b) => b.far[0] - a.far[0] || b.far[1] - a.far[1])[0];
    return { name, targets: second ? [first, second.id] : [first] };
  });
  return { glyphs, more: names.length - glyphs.length };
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
 * Before and after of the letters that changed (changedDrawings), captioned with the name, the layer drawn in a font with
 * more than one master, and the largest node move. A letter's own places stand beside each other.
 * escape: the page's HTML escaper. live: the layer as drawn from a font, with its live treatments applied
 * (the session's live), so an ink trap shows; the stored layer when left out. A base drawn as in its master is named under the drawings.
 * @param {{ before: Font, after: Font, changes: ThumbChanges, escape: (s: string) => string,
 *   live?: (layer: Layer, target: string, font: Font) => { layer: Layer, problems?: import('../core/interpolate.js').BaseProblem[] } }} o
 * @returns {string}
 */
export function beforeAfterHtml({ before, after, changes, escape, live = (layer) => ({ layer }) }) {
  if (!changes.glyphs.length) return '';
  const masters = after?.masters ?? before?.masters ?? [];
  /** @type {string[]} */
  const notes = [];
  const pair = (/** @type {string} */ name, /** @type {string} */ target) => {
    const metrics = masters.find((m) => m.id === masterOfTarget(target))?.metrics ?? {};
    // A glyph with no layer at an intermediate place shows its master's, drawn as that master (#700).
    const fa = before?.glyphs?.[name] ? layerOrMaster(before.glyphs[name], target) : null, fb = after?.glyphs?.[name] ? layerOrMaster(after.glyphs[name], target) : null;
    const da = fa && live(fa.layer, fa.target, before), db = fb && live(fb.layer, fb.target, after);
    const a = da && da.layer, b = db && db.layer;
    const said = [...new Set([standIns(da?.problems), standIns(db?.problems)])].filter(Boolean).map((x) => `${name}: ${x}`);
    notes.push(...said);
    const { marks, largest } = nodeMoves(a, b);
    const what = !a ? ' · new' : largest !== null ? ` · ${largest}\u2009u` : marks.length ? ` · ${marks.length} new node${marks.length === 1 ? '' : 's'}` : '';
    const caption = `${name}${masters.length > 1 ? ` (${fb || !fa ? targetLabel(after, fb?.target ?? target) : targetLabel(before, fa.target)})` : ''}${what}`;
    return `<span class="glyph-pair" role="img" aria-label="${escape([`${caption}, before and after`, ...said].join('. '))}">` +
      (a ? thumbSvg(a, metrics) : '') +
      thumbSvg(b, metrics, marks) + `<span class="glyph-pair-caption">${escape(caption)}</span></span>`;
  };
  const shown = changes.glyphs.flatMap(({ name, targets }) => targets.map((t) => pair(name, t))).join('');
  const more = changes.more ? `<span class="glyph-more">+${changes.more} more</span>` : '';
  return `<div class="glyph-strip">${shown}${more}${[...new Set(notes)].map((x) => `<span class="glyph-strip-note">${escape(x)}</span>`).join('')}</div>`;
}
