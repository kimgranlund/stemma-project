// How system redraw moves the points of a letter nobody edited instead of drawing it afresh, so point ids, live
// treatments and what names them stay (docs/design/glyph-creation.md, decision of 25 December 2026).
//
//   redrawInPlace(font, g, sk, fresh)       -> { steps, warnings } | { lost } | null
//   redrawKeepingHand(font, g, sk, fresh)   -> { steps, warnings, small, straight } | { cannot, would }
//                                              the same for a letter edited by hand, its corrections kept on it (handKept.js)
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
import { everyLayer, layerBounds, roundChangedLayers, settingsOf } from '../core/model.js';
import { drawnOutlines } from '../core/skeleton.js';
import { compileSkeleton } from '../draw/index.js';
import { liveLayer, treatmentEnv } from '../treatments/index.js';
import { clearGlyph } from './clearGlyph.js';
import { handCount, samePoints, withHand } from './handKept.js';

/** The cut at each end of every stroke, as addStroke reads them. @param {any[]} steps */
const cutsOf = (steps) => JSON.stringify(steps.filter((st) => st.op === 'addStroke').map(({ args: { cap = 'butt', closed } }) => (closed ? null : Array.isArray(cap) ? cap : [cap, cap])));

/** What a layer is made of, without where: each path's closedness and its points' kinds. @param {any} layer */
const shapeOf = (layer) => JSON.stringify([layer.paths.map((/** @type {any} */ p) => [!!p.closed, p.points.map((/** @type {any} */ n) => n.kind)]), (layer.components ?? []).length]);

/**
 * Whether a letter keeps a curve or a terminal that is neither the default nor the spec's now, each on its own.
 * @param {any} font @param {any} g
 */
export function keepsOtherSystem(font, g) {
  const { curve, terminal } = g.skeleton.system ?? {}, now = settingsOf(font).font.system ?? {};
  return (curve !== undefined && curve !== now.curve) || (terminal !== undefined && terminal !== now.terminal);
}

/**
 * The letter as it was drawn: drawn once more from what draws it now with the values it was drawn with, and the cuts of its strokes. Null
 * where that is not the letter the stored hashes say. The case's values come out of the system spec for it. Curve and terminal are the font's:
 * each is tried as it is by default and as the spec has it now. Those kept with the letter are tried last, only where they are neither
 * (keepsOtherSystem): a drawing found without them is the one found before they were kept, cuts and all, and the one a saved script without WHOLE_MARK finds.
 * @param {any} font @param {any} g @param {any} sk @returns {{ glyph: any, cuts: string } | null}
 */
function asDrawn(font, g, sk) {
  const { drawn = {}, values } = g.skeleton;
  const { masters: _values, curve, terminal, ...system } = settingsOf(font).font.system ?? {};
  const curves = curve === undefined ? [{}] : [{}, { curve }], ends = terminal === undefined ? [{}] : [{}, { terminal }];
  const tries = [...curves.flatMap((c) => ends.map((t) => ({ ...c, ...t }))), ...(keepsOtherSystem(font, g) ? [g.skeleton.system] : [])];
  for (const pair of tries) {
    // Cut to the one glyph: every value the strokes need is kept with the letter.
    const alone = { ...font, glyphs: {}, settings: { ...font.settings, font: { ...font.settings?.font, system: { ...system, ...pair } } } };
    let steps, again;
    try {
      ({ steps } = compileSkeleton(alone, sk, { glyph: g.name, held: values }));
      again = runStepsOnFont(registry, { ...alone, glyphs: { [g.name]: g } }, font.masters[0].id, [...clearGlyph(g), ...steps], { defaultGlyph: g.name }).font.glyphs[g.name];
    } catch { continue; } // it could not be drawn like this, so it was not
    const is = drawnOutlines(again, font);
    if (font.masters.every((/** @type {any} */ m) => is[m.id] === drawn[m.id])) return { glyph: landed(font, g, again), cuts: cutsOf(steps) };
  }
  return null;
}

/** A glyph as a commit rounds it. @param {any} font @param {any} was @param {any} g */
function landed(font, was, g) {
  const { rounding } = settingsOf(font).font;
  return rounding.enabled ? roundChangedLayers(was, g, rounding.grid) : g;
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

/** The step that puts a glyph's points where another drawing of it has them, in every master. @param {any} font @param {any} g @param {any} next */
function outlineStep(font, g, next) {
  const layers = Object.fromEntries(font.masters.map((/** @type {any} */ m) => {
    const was = g.layers[m.id], is = next.layers[m.id];
    const points = Object.fromEntries(was.paths.flatMap((/** @type {any} */ p, /** @type {number} */ i) => p.points.map((/** @type {any} */ n, /** @type {number} */ k) => {
      const { x, y, nodeType } = is.paths[i].points[k];
      return [n.id, [x, y, ...(nodeType ? [nodeType] : [])]];
    })));
    return [m.id, { width: is.width, points }];
  }));
  return { op: 'setDrawnOutline', args: { glyph: g.name, layers } };
}

/** A letter's record without what says no more than how it came by its values: an unmoved letter is unchanged whatever they are. @param {any} rec */
const withoutLabels = ({ system: _s, copied: _c, ...rec }) => rec;

/** What the steps would leave of a letter: nothing to do where it is already so, or the treatments that would stop drawing. @param {any} font @param {any} g @param {any[]} steps @returns {{ steps: any[] } | { lost: string }} */
function checked(font, g, steps) {
  const { masters } = font;
  const moved = landed(font, g, runStepsOnFont(registry, font, masters[0].id, steps, { defaultGlyph: g.name }).font.glyphs[g.name]);
  const plain = (/** @type {any} */ x) => [masters.map((/** @type {any} */ m) => [x.layers[m.id].width, x.layers[m.id].paths, x.layers[m.id].anchors]), withoutLabels(x.skeleton)];
  if (same(plain(moved), plain(g))) return { steps: [] };
  const before = notDrawn(font, g);
  const lost = [...notDrawn(font, moved)].filter(([k]) => !before.has(k)).map(([, t]) => `${t.id} in ${t.master} (${t.reason})`);
  return lost.length ? { lost: lost.join(', ') } : { steps };
}

/** The new drawing as it lands, and what drawing it said. Masters that do not match halfway through the strokes are no warning: edit looks for those in the result. @param {any} font @param {any} g @param {{ steps: any[] }} fresh */
function newDrawing(font, g, fresh) {
  const run = runStepsOnFont(registry, font, font.masters[0].id, fresh.steps, { defaultGlyph: g.name });
  return { next: landed(font, g, run.font.glyphs[g.name]), warnings: run.warnings.filter((w) => w.code !== 'incompatible') };
}

/** Whether a letter has an intermediate or a smart layer: it holds a drawing of its own, which the record does not cover. @param {any} g */
export const layersOfItsOwn = (g) => everyLayer(g).length > Object.keys(g.layers).length;
export const LAYERS_OF_ITS_OWN = 'it has intermediate or smart layers, which hold drawings of their own';
/** Whether a letter has other layers than its masters', or lacks one. @param {any} font @param {any} g */
const otherLayers = (font, g) => font.masters.some((/** @type {any} */ m) => !g.layers[m.id]) || everyLayer(g).length !== font.masters.length;
/** Whether two drawings of a letter are made of the same points in every master. @param {any} font @param {any} a @param {any} b */
const alike = (font, a, b) => font.masters.every((/** @type {any} */ m) => shapeOf(a.layers[m.id]) === shapeOf(b.layers[m.id]));

/**
 * The steps that redraw a letter by moving its points, or why it cannot be (the header above). The letter is as drawn in every master.
 * @param {any} font @param {any} g @param {any} sk @param {{ steps: any[], compiled: { steps: any[] } }} fresh
 * @returns {{ steps: any[], warnings: any[] } | { lost: string } | null}
 */
export function redrawInPlace(font, g, sk, fresh) {
  if (otherLayers(font, g)) return null;
  const { next, warnings } = newDrawing(font, g, fresh);
  if (!alike(font, next, g) || asDrawn(font, g, sk)?.cuts !== cutsOf(fresh.compiled.steps)) return null;
  const anchors = font.masters.flatMap((/** @type {any} */ m) => (next.layers[m.id].anchors ?? []).filter((/** @type {any} */ a, /** @type {number} */ i) => a.x !== g.layers[m.id].anchors[i].x)
    .map((/** @type {any} */ a) => ({ op: 'setAnchor', glyph: g.name, master: m.id, allMasters: false, args: { id: a.id, x: a.x } })));
  const r = checked(font, g, [outlineStep(font, g, next), ...anchors, fresh.steps[fresh.steps.length - 1]]);
  return 'lost' in r ? r : { ...r, warnings: r.steps.length ? warnings : [] };
}

/**
 * The steps that redraw a letter edited by hand with what the hand changed kept on it (handKept.js), or why that cannot be followed.
 * would: the points a fresh drawing would lose by master name, where the drawing they are counted against could be made again.
 * The record kept with the letter is the new drawing's, so the letter still counts as edited and the next redraw finds the same changes.
 * @param {any} font @param {any} g @param {any} sk @param {{ steps: any[], compiled: { steps: any[] } }} fresh
 * @returns {{ steps: any[], warnings: any[], small: Record<string, string[]>, straight: Record<string, string[]> } | { cannot: string, would?: Record<string, number> }}
 */
export function redrawKeepingHand(font, g, sk, fresh) {
  const { drawn = {}, values = {}, system } = g.skeleton;
  if (!Object.keys(drawn).length) return { cannot: 'its outline was never drawn from its skeleton, so there is no drawing to tell hand work from' };
  const added = font.masters.filter((/** @type {any} */ m) => !drawn[m.id] || !values[m.id]).map((/** @type {any} */ m) => m.name);
  if (added.length) return { cannot: `${added.join(', ')} ${added.length === 1 ? 'was' : 'were'} added after it was drawn` };
  if (otherLayers(font, g)) return { cannot: LAYERS_OF_ITS_OWN };
  const was = asDrawn(font, g, sk);
  if (!was) return { cannot: `the drawing it was corrected from cannot be made again: its recipe, a part, a named value, a height, ${system ? '' : 'the curve or terminal, '}the rounding grid or the version of Stemma has changed since` };
  const other = samePoints(was.glyph, g);
  if (other) return { cannot: other };
  const would = handCount(font, was.glyph, g);
  const { next, warnings } = newDrawing(font, g, fresh);
  if (!alike(font, next, g) || was.cuts !== cutsOf(fresh.compiled.steps)) return { cannot: 'the new drawing has other points, so there is no telling where the corrections go', would };
  const kept = withHand(font, was.glyph, g, next);
  if ('cannot' in kept) return { ...kept, would };
  // An anchor goes as far as the letter's left edge, corrected or not, went.
  const edge = (/** @type {any} */ l) => layerBounds(l)?.xMin ?? 0;
  const anchors = font.masters.flatMap((/** @type {any} */ m) => {
    const by = edge(kept.glyph.layers[m.id]) - edge(g.layers[m.id]);
    return by ? (g.layers[m.id].anchors ?? []).map((/** @type {any} */ a) => ({ op: 'setAnchor', glyph: g.name, master: m.id, allMasters: false, args: { id: a.id, x: a.x + by } })) : [];
  });
  const r = checked(font, g, [outlineStep(font, g, next), fresh.steps[fresh.steps.length - 1], outlineStep(font, g, kept.glyph), ...anchors]);
  if ('lost' in r) return { cannot: `the redraw would stop its live treatment ${r.lost} from drawing; bake or detach it first`, would };
  return { ...r, warnings: r.steps.length ? warnings : [], small: r.steps.length ? kept.small : {}, straight: r.steps.length ? kept.straight : {} };
}
