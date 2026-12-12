// A derived italic sibling of an export target (issue #85): built from the same
// source at export time, never drawn into the masters.
//
//   normalizeDerived(recipe, target)        -> the recipe as stored, checked
//   derivedTargets(font, targets)           -> [{ kind: 'derived', id: 'derived:<source id>', source, recipe, styleName, ... }]
//   shearLayers(layers, recipe)             -> layers decomposed, overlaps handled once, sheared
//
// Recipes live in the font settings (settings/font.json) under derivedStyles,
// keyed by the id of the target they derive from (a master id, or
// 'instance:<style name>'). The order of work follows the issue: resolve the
// target onto a private copy, decompose, apply the overlap policy once, then
// move every point and anchor by x' = x + y * tan(angle) with y unchanged.
// Advances stay as they were; bounds and side bearings are measured afterwards
// by the normal emission. Glyph swaps (zero <-> zero.slash) are not built yet:
// the swap policy in the issue is marked proposed and waits on Kim's decision,
// so a recipe that lists swaps is refused rather than half applied.

import { flatPaths } from './outlines.js';
import { pathOps } from '../pathops/index.js';

const STYLE_MAP = ['regular', 'bold', 'italic', 'bold italic'];
const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/** A recipe as stored. angle is the slant in degrees, positive leaning right (Glyphs' "Italic Angle"). */
export function normalizeDerived(input, target) {
  const angle = Number(input.angle);
  if (!Number.isFinite(angle) || angle === 0 || Math.abs(angle) > 45) throw new Error(`derive ${target.styleName}: the angle is a slant in degrees, not 0, from -45 to 45 (9 leans right by 9°); got ${input.angle}`);
  if (input.swaps?.length) throw new Error(`derive ${target.styleName}: glyph swaps are not built yet; the swap policy (drawings and advances swap, Unicode and export flags stay with the names) waits on Kim's decision.`);
  const overlap = input.overlap ?? 'remove';
  if (overlap !== 'remove' && overlap !== 'keep') throw new Error(`derive ${target.styleName}: overlap is remove or keep, not ${overlap}`);
  const upright = String(target.styleName ?? 'Regular').trim();
  const defaultStyle = /^(regular|roman|upright)$/i.test(upright) ? 'Italic' : `${upright} Italic`;
  const styleMapStyleName = input.styleMapStyleName ?? null;
  if (styleMapStyleName != null && !['italic', 'bold italic'].includes(styleMapStyleName)) throw new Error(`derive ${target.styleName}: the style map style of an italic is italic or bold italic, not ${styleMapStyleName}`);
  return {
    enabled: input.enabled !== false, angle, overlap,
    styleName: String(input.styleName ?? defaultStyle).trim(),
    ...(styleMapStyleName ? { styleMapStyleName } : {}),
    ...(input.postscriptFontName ? { postscriptFontName: String(input.postscriptFontName) } : {}),
  };
}

/** The upright's style-map family and style, as resolveInfo would give them. */
function uprightStyleMap(target) {
  const sub = String(target.styleName ?? 'Regular').trim();
  const ribbi = STYLE_MAP.includes(sub.toLowerCase());
  return {
    family: target.styleMapFamilyName ?? (ribbi ? target.familyName : `${target.familyName} ${sub}`),
    style: target.styleMapStyleName ?? (ribbi ? sub.toLowerCase() : 'regular'),
  };
}

/**
 * The derived targets for the enabled recipes, each linked to its upright: the
 * same style-map family, and italic (or bold italic) as its style-map style.
 * A recipe whose source target is gone is reported, not built.
 */
export function derivedTargets(font, targets) {
  const recipes = font.settings?.font?.derivedStyles ?? {};
  const out = [], problems = [];
  for (const [sourceId, raw] of Object.entries(recipes)) {
    const source = targets.find((t) => t.id === sourceId);
    if (!source) { problems.push(`A derived italic is set for ${sourceId}, which is not a master or instance any more; it is not built.`); continue; }
    let recipe;
    try { recipe = normalizeDerived(raw, source); } catch (err) { problems.push(err.message); continue; }
    if (!recipe.enabled) continue;
    const up = uprightStyleMap(source);
    out.push({
      ...source, kind: 'derived', id: `derived:${source.id}`, source, recipe,
      styleName: recipe.styleName,
      styleMapFamilyName: up.family,
      styleMapStyleName: recipe.styleMapStyleName ?? (up.style.startsWith('bold') ? 'bold italic' : 'italic'),
      postscriptFontName: recipe.postscriptFontName,
    });
  }
  return { targets: out, problems };
}

const shearPoint = (t) => (p) => ({ ...p, x: p.x + p.y * t });

/**
 * Layers of a resolved target, sheared: components decomposed, overlaps merged
 * once when the recipe says so, then every point and anchor moved. Widths kept.
 * The result has only closed cubic paths and no components.
 */
export function shearLayers(layers, recipe) {
  const t = Math.tan((recipe.angle * Math.PI) / 180);
  const flat = { glyphs: Object.fromEntries(Object.entries(layers).map(([n, l]) => [n, { layers: { export: l } }])) };
  const out = {};
  for (const [name, layer] of Object.entries(layers)) {
    let { closed: paths } = flatPaths(layer, flat);
    if (paths.length && recipe.overlap === 'remove') paths = pathOps.union(paths).paths.filter((p) => p.closed);
    out[name] = {
      ...layer, components: [],
      paths: paths.map((p) => ({ ...p, points: p.points.map(shearPoint(t)) })),
      ...(layer.anchors ? { anchors: layer.anchors.map(shearPoint(t)) } : {}),
    };
  }
  return out;
}

/** The italic angle a font's post table and font info take: counter-clockwise, so a right lean is negative. */
export const italicAngleOf = (recipe) => -recipe.angle;

/** Names a derived target gets, for the export summary. */
export function derivedSummary(t) {
  return { styleName: t.styleName, from: t.source.styleName, angle: t.recipe.angle, styleMap: `${t.styleMapFamilyName} ${titleCase(t.styleMapStyleName)}`, overlap: t.recipe.overlap };
}
