// How system redraw moves the points of a letter nobody edited instead of drawing it afresh, so point ids, live
// treatments and what names them stay (docs/design/glyph-creation.md, decision of 25 December 2026).
//
//   redrawInPlace(font, g, sk, fresh)   -> { steps, warnings } | { lost } | null
//     sk      the skeleton the letter would be drawn from now
//     fresh   what drawSteps gives for it: the steps of today's redraw, and its compiled strokes
//     steps   setDrawnOutline, the anchors, setSkeleton; none when the letter is already as they would leave it
//     lost    why a live treatment would stop drawing
//     null    the letter is to be drawn afresh, because its ids would not name the same places
//
// The ids name the same places when the letter comes from the same strokes in the same order, with only their values
// changed. That is tested by drawing it once more from what draws it now with the values it was drawn with: the hash
// stored with the letter comes out only if what draws it has not changed since. No geometry is compared. A stroke's
// cuts are the one thing compileSkeleton chooses from geometry, so they are compared besides.

import { registry } from '../kernel/index.js';
import { runStepsOnFont } from '../core/compose.js';
import { everyLayer, roundChangedLayers, settingsOf } from '../core/model.js';
import { drawnOutlines } from '../core/skeleton.js';
import { compileSkeleton } from '../draw/index.js';
import { liveLayer, treatmentEnv } from '../treatments/index.js';
import { clearGlyph } from './clearGlyph.js';

/** The cut at each end of every stroke, as addStroke reads them. @param {any[]} steps */
const cutsOf = (steps) => JSON.stringify(steps.filter((st) => st.op === 'addStroke').map(({ args: { cap = 'butt', closed } }) => (closed ? null : Array.isArray(cap) ? cap : [cap, cap])));

/** What a layer is made of, without where: each path's closedness and its points' kinds. @param {any} layer */
const shapeOf = (layer) => JSON.stringify([layer.paths.map((/** @type {any} */ p) => [!!p.closed, p.points.map((/** @type {any} */ n) => n.kind)]), (layer.components ?? []).length]);

/**
 * Whether the letter, drawn once more with the values it was drawn with, is the letter that was drawn, with its strokes
 * cut as the redraw cuts them. The case's values come out of the system spec for it. Curve and terminal are the font's
 * and are not kept with a letter, so each is tried as it is by default and as the spec has it now.
 * @param {any} font @param {any} g @param {any} sk @param {string} cuts cutsOf the redraw's strokes
 */
function drawnFromThis(font, g, sk, cuts) {
  const { drawn = {}, values } = g.skeleton;
  const { masters: _values, curve, terminal, ...system } = settingsOf(font).font.system ?? {};
  const curves = curve === undefined ? [{}] : [{}, { curve }], ends = terminal === undefined ? [{}] : [{}, { terminal }];
  for (const c of curves) for (const t of ends) {
    // Cut to the one glyph: every value the strokes need is kept with the letter.
    const alone = { ...font, glyphs: {}, settings: { ...font.settings, font: { ...font.settings?.font, system: { ...system, ...c, ...t } } } };
    let steps, again;
    try {
      ({ steps } = compileSkeleton(alone, sk, { glyph: g.name, held: values }));
      again = runStepsOnFont(registry, { ...alone, glyphs: { [g.name]: g } }, font.masters[0].id, [...clearGlyph(g), ...steps], { defaultGlyph: g.name }).font.glyphs[g.name];
    } catch { continue; } // it could not be drawn like this, so it was not
    const is = drawnOutlines(again, font);
    if (font.masters.every((/** @type {any} */ m) => is[m.id] === drawn[m.id])) return cutsOf(steps) === cuts;
  }
  return false;
}

/** Whether two values are the same, their numbers within half a thousandth: a saved font keeps fewer digits than a drawn one. @param {any} a @param {any} b @returns {boolean} */
function same(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 5e-4;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.every((k) => same(a[k], b[k]));
}

/** The treatments of a glyph that do not draw, by master and id, each with why. @param {any} font @param {any} g @returns {Map<string, { id: string, master: string, reason: string }>} */
function notDrawn(font, g) {
  const f = { ...font, glyphs: { ...font.glyphs, [g.name]: g } };
  return new Map(font.masters.flatMap((/** @type {any} */ m) => liveLayer(g.layers[m.id], treatmentEnv(f, m.id)).skipped
    .map((/** @type {any} */ t) => [`${m.id} ${t.id}`, { id: t.id, master: m.name, reason: t.reason }])));
}

/**
 * The steps that redraw a letter by moving its points, or why it cannot be (the header above). The letter is as drawn in every master.
 * @param {any} font @param {any} g @param {any} sk @param {{ steps: any[], compiled: { steps: any[] } }} fresh
 * @returns {{ steps: any[], warnings: any[] } | { lost: string } | null}
 */
export function redrawInPlace(font, g, sk, fresh) {
  const { masters } = font;
  // An intermediate or smart layer holds a drawing of its own, which the record does not cover.
  if (masters.some((/** @type {any} */ m) => !g.layers[m.id]) || everyLayer(g).length !== masters.length) return null;
  const run = runStepsOnFont(registry, font, masters[0].id, fresh.steps, { defaultGlyph: g.name });
  const { rounding } = settingsOf(font).font;
  const drawn = run.font.glyphs[g.name], next = rounding.enabled ? roundChangedLayers(g, drawn, rounding.grid) : drawn;
  if (masters.some((/** @type {any} */ m) => shapeOf(next.layers[m.id]) !== shapeOf(g.layers[m.id]))) return null;
  if (!drawnFromThis(font, g, sk, cutsOf(fresh.compiled.steps))) return null;

  const layers = Object.fromEntries(masters.map((/** @type {any} */ m) => {
    const was = g.layers[m.id], is = next.layers[m.id];
    const points = Object.fromEntries(was.paths.flatMap((/** @type {any} */ p, /** @type {number} */ i) => p.points.map((/** @type {any} */ n, /** @type {number} */ k) => {
      const { x, y, nodeType } = is.paths[i].points[k];
      return [n.id, [x, y, ...(nodeType ? [nodeType] : [])]];
    })));
    return [m.id, { width: is.width, points }];
  }));
  const anchors = masters.flatMap((/** @type {any} */ m) => (next.layers[m.id].anchors ?? []).filter((/** @type {any} */ a, /** @type {number} */ i) => a.x !== g.layers[m.id].anchors[i].x)
    .map((/** @type {any} */ a) => ({ op: 'setAnchor', glyph: g.name, master: m.id, allMasters: false, args: { id: a.id, x: a.x } })));
  const steps = [{ op: 'setDrawnOutline', args: { glyph: g.name, layers } }, ...anchors, fresh.steps[fresh.steps.length - 1]];
  const moved = runStepsOnFont(registry, font, masters[0].id, steps, { defaultGlyph: g.name }).font.glyphs[g.name];
  const plain = (/** @type {any} */ x) => [masters.map((/** @type {any} */ m) => [x.layers[m.id].width, x.layers[m.id].paths, x.layers[m.id].anchors]), x.skeleton];
  if (same(plain(moved), plain(g))) return { steps: [], warnings: [] };

  const before = notDrawn(font, g);
  const lost = [...notDrawn(font, moved)].filter(([k]) => !before.has(k)).map(([, t]) => `${t.id} in ${t.master} (${t.reason})`);
  if (lost.length) return { lost: lost.join(', ') };
  // Masters that do not match halfway through the strokes are no warning: edit looks for those in the result.
  return { steps, warnings: run.warnings.filter((w) => w.code !== 'incompatible') };
}
