// A derived italic sibling of an export target (issue #85): built from the same
// source at export time, never drawn into the masters.
//
//   normalizeDerived(recipe, target)        -> the recipe as stored, checked
//   derivedTargets(font, targets)           -> [{ kind: 'derived', id: 'derived:<source id>', source, recipe, styleName, ... }]
//   swapLayers(font, layers, swaps)          -> drawings exchanged between named glyphs
//   shearLayers(layers, recipe)             -> layers decomposed, overlaps handled once, sheared
//   variableItalicRecipe(font, masters, id) -> the recipe a variable italic slants every master by
//
// Recipes live in the font settings (settings/font.json) under derivedStyles,
// keyed by the id of the target they derive from (a master id, or
// 'instance:<style name>'). The order of work follows the issue: resolve the
// target onto a private copy, decompose, apply the overlap policy once, then
// move every point and anchor by x' = x + y * tan(angle) with y unchanged.
// Advances stay as they were; bounds and side bearings are measured afterwards
// by the normal emission. Glyph swaps (zero <-> zero.slash) run first, on the
// same private copy, before decomposition (swapLayers).

import { flatPaths, reversed } from './outlines.js';
import { pathOps } from '../pathops/index.js';
import { isSmart } from '../core/smart.js';
import { resolveBindings } from '../core/bindings.js';
import { componentPaths } from '../core/model.js';

/** The four style-map names of a family's RIBBI styles, as the name table and fontinfo spell them. */
export const STYLE_MAP = ['regular', 'bold', 'italic', 'bold italic'];
/** @param {string} s */
export const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * Swap pairs as stored: [['zero', 'zero.slash'], ...]. Accepts "zero=zero.slash" strings too.
 * A glyph may take part in one pair only, and never with itself.
 */
function normalizeSwaps(list, target) {
  if (!Array.isArray(list)) throw new Error(`derive ${target.styleName}: swaps is a list of pairs, such as [["zero", "zero.slash"]]`);
  const seen = new Set();
  return list.map((pair) => {
    const p = typeof pair === 'string' ? pair.split('=').map((x) => x.trim()) : pair;
    if (!Array.isArray(p) || p.length !== 2 || p.some((n) => typeof n !== 'string' || !n)) throw new Error(`derive ${target.styleName}: a swap is two glyph names, such as zero=zero.slash; got ${JSON.stringify(pair)}`);
    if (p[0] === p[1]) throw new Error(`derive ${target.styleName}: ${p[0]} cannot swap with itself`);
    for (const n of p) {
      if (seen.has(n)) throw new Error(`derive ${target.styleName}: ${n} is in more than one swap; each glyph takes part in one`);
      seen.add(n);
    }
    return [p[0], p[1]];
  });
}

/**
 * Exchange the drawings of each swap pair on a private copy of the layers
 * (Kim's choice, 12 December 2026): paths, components, advance width and
 * anchors move between the two names; Unicode, export eligibility and kerning
 * stay with the names. Components keep pointing at names, so a composite of
 * zero picks up the drawing now under zero; a swapped drawing that itself
 * places a glyph of a swap has that placement drawn in first. Refused, naming the glyphs, when a
 * name is missing or left out of the export, when a glyph is a smart part
 * (its placements are already drawn out and cannot be redrawn), or when the
 * swap makes a component cycle.
 * blended: glyphs with no drawing of their own here, whose live placements need not follow (followSwaps in variable.js).
 * notes: told of the live placements of or after a glyph of a swap that could not follow before it either, and so stay where they were.
 */
export function swapLayers(font, layers, swaps, { skip = new Set(), styleName = '', blended = new Set(), notes = null } = {}) {
  if (!swaps?.length) return layers;
  const out = { ...layers };
  const bad = (why) => { throw new Error(`${styleName}: the swap ${why}`); };
  // A drawing that places a glyph of any swap (zero.slash built from zero and a slash) keeps
  // what it looked like: that placement is drawn in from the layers as they were before the swap,
  // so the swap neither changes its shape nor points it at itself.
  const participants = new Set(swaps.flat());
  const before = { glyphs: Object.fromEntries(Object.entries(layers).map(([n, l]) => [n, { name: n, layers: { export: l } }])) };
  const ownParts = (l) => {
    const comps = l.components ?? [];
    const inner = comps.filter((c) => participants.has(c.base));
    if (!inner.length) return { paths: l.paths, components: comps };
    const drawnIn = componentPaths({ ...l, components: inner, masterId: 'export' }, before).map(({ mirrored, ...p }) => (mirrored ? reversed(p) : p));
    return { paths: [...l.paths, ...drawnIn], components: comps.filter((c) => !participants.has(c.base)) };
  };
  for (const [a, b] of swaps) {
    for (const n of [a, b]) {
      if (n === '.notdef') bad(`${a}=${b} names .notdef, which stays glyph 0 as it is drawn`);
      if (!font.glyphs[n] || !layers[n]) bad(`${a}=${b} names ${n}, which this font does not have`);
      if (skip.has(n)) bad(`${a}=${b} names ${n}, which is left out of the export (public.skipExportGlyphs)`);
      if (isSmart(font.glyphs[n])) bad(`${a}=${b} names ${n}, a smart component whose placements are already drawn out, so they cannot follow the swap`);
    }
    const drawing = (l) => ({ ...ownParts(l), width: l.width, ...(l.anchors ? { anchors: l.anchors } : { anchors: undefined }) });
    out[a] = { ...layers[a], ...drawing(layers[b]), glyph: a };
    out[b] = { ...layers[b], ...drawing(layers[a]), glyph: b };
  }
  // A component cycle through a swapped glyph (zero.slash built from zero, say).
  const visit = (name, path) => {
    if (path.includes(name)) bad(`makes a component cycle: ${[...path, name].join(' -> ')}`);
    for (const c of out[name]?.components ?? []) visit(c.base, [...path, name]);
  };
  for (const n of swaps.flat()) visit(n, []);
  // Placements bound live to anchors or widths (src/core/bindings.js) were resolved against the
  // old drawings; resolve every user of a swapped glyph again, users after what they use.
  const flat = { glyphs: Object.fromEntries(Object.entries(out).map(([n, l]) => [n, { name: n, layers: { export: l } }])) };
  if (!Object.values(flat.glyphs).some((g) => g.layers.export.components?.some((c) => c.bind?.mode === 'live'))) return out;
  const r = resolveBindings(flat, swaps.flat());
  for (const n of r.changed) out[n] = r.font.glyphs[n].layers.export;
  // Only problems the swap made count: a placement that could not follow before is left as the upright has it.
  const key = (q) => `${q.glyph}|${q.id}|${q.reason}`;
  const old = new Set(resolveBindings(before, swaps.flat()).problems.map(key));
  const fresh = r.problems.filter((q) => !old.has(key(q)) && !blended.has(q.glyph));
  if (fresh.length) {
    const list = fresh.slice(0, 5).map((q) => `${q.glyph}: ${q.reason}`).join('; ');
    bad(`leaves ${fresh.length} live placement${fresh.length === 1 ? '' : 's'} unable to follow the new drawing: ${list}`);
  }
  // Only a placement of a glyph that a swap changed, or after one, could have moved.
  const swapped = (/** @type {string} */ n, /** @type {Set<string>} */ seen) => participants.has(n) || (!seen.has(n) && Boolean(seen.add(n)) && (out[n]?.components ?? []).some((/** @type {any} */ c) => swapped(c.base, seen)));
  const kept = r.problems.filter((q) => {
    const all = out[q.glyph].components;
    return !blended.has(q.glyph) && all.slice(0, all.findIndex((/** @type {any} */ c) => c.id === q.id) + 1).some((/** @type {any} */ c) => swapped(c.base, new Set()));
  });
  if (kept.length) notes?.add(`${styleName}: ${kept.length} live placement${kept.length === 1 ? ' stays' : 's stay'} where the drawing before the swap had ${kept.length === 1 ? 'it' : 'them'}: ${kept.slice(0, 5).map((q) => `${q.glyph} (${q.reason})`).join(', ')}${kept.length > 5 ? ' ...' : ''}.`);
  return out;
}

/**
 * The italic's style name: "Italic" for Regular (or Roman, Upright), else "<style> Italic". A name
 * that already says italic is kept. suffix replaces "Italic" (a variable italic named "Slanted").
 */
export function italicStyleName(uprightStyle, suffix = 'Italic') {
  const upright = String(uprightStyle ?? 'Regular').trim();
  if (new RegExp(`\\b${suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(upright) || /\bitalic\b/i.test(upright)) return upright;
  return /^(regular|roman|upright)$/i.test(upright) ? suffix : `${upright} ${suffix}`;
}

/** What a recipe's style name adds to its upright's ("Light Slanted" over "Light" adds "Slanted"; "Text Italic" over "Text Regular" adds "Italic"). */
export function italicSuffix(uprightStyle, styleName) {
  const upright = String(uprightStyle ?? 'Regular').trim();
  const name = String(styleName).trim();
  // The words of the name that the upright's name lacks, in order ("Text Italic" over "Text Regular" adds "Italic").
  const own = new Set(upright.toLowerCase().split(/\s+/));
  const added = name.split(/\s+/).filter((w) => !own.has(w.toLowerCase())).join(' ');
  return added || name;
}

/** A recipe as stored. angle is the slant in degrees, positive leaning right (Glyphs' "Italic Angle"). */
export function normalizeDerived(input, target) {
  const angle = Number(input.angle);
  if (!Number.isFinite(angle) || angle === 0 || Math.abs(angle) > 45) throw new Error(`derive ${target.styleName}: the angle is a slant in degrees, not 0, from -45 to 45 (9 leans right by 9°); got ${input.angle}`);
  const swaps = normalizeSwaps(input.swaps ?? [], target);
  const overlap = input.overlap ?? 'remove';
  if (overlap !== 'remove' && overlap !== 'keep') throw new Error(`derive ${target.styleName}: overlap is remove or keep, not ${overlap}`);
  const name = input.styleName == null ? null : String(input.styleName).trim();
  // A style name is one CLI value: no double quotes, nothing that reads as an option.
  if (name != null && (!name || name.includes('"') || name.startsWith('--'))) throw new Error(`derive ${target.styleName}: the style name ${JSON.stringify(input.styleName)} is empty, holds a double quote or starts with --; give one such as "${target.styleName} Italic"`);
  // An italic named as its upright, or named only by an upright word, could not be told from the upright.
  if (name != null && name !== italicStyleName(target.styleName) && (name.toLowerCase() === String(target.styleName ?? 'Regular').trim().toLowerCase() || /^(regular|roman|upright|normal)$/i.test(italicSuffix(target.styleName, name)))) {
    throw new Error(`derive ${target.styleName}: the style name ${JSON.stringify(name)} names the upright, not its italic; give one such as "${italicStyleName(target.styleName)}"`);
  }
  const defaultStyle = italicStyleName(target.styleName);
  const styleMapStyleName = input.styleMapStyleName ?? null;
  if (styleMapStyleName != null && !['italic', 'bold italic'].includes(styleMapStyleName)) throw new Error(`derive ${target.styleName}: the style map style of an italic is italic or bold italic, not ${styleMapStyleName}`);
  return {
    enabled: input.enabled !== false, angle, overlap, ...(swaps.length ? { swaps } : {}),
    styleName: name ?? defaultStyle,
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
    out.push(derivedTarget(source, recipe));
  }
  return { targets: out, problems };
}

/** One upright's derived italic target: the same style-map family, italic (or bold italic) as its style. */
export function derivedTarget(source, recipe, { styleName = recipe.styleName } = {}) {
  const up = uprightStyleMap(source);
  return {
    ...source, kind: 'derived', id: `derived:${source.id}`, source, recipe,
    styleName,
    styleMapFamilyName: up.family,
    styleMapStyleName: recipe.styleMapStyleName ?? (up.style.startsWith('bold') ? 'bold italic' : 'italic'),
    postscriptFontName: recipe.postscriptFontName,
  };
}

/**
 * The variable italic (issue #85): the default master's enabled recipe, applied to every master,
 * or null when the default master has none. Recipes on other masters that differ in angle or
 * swaps are named in notes, since one variable font takes one slant. styleNames are the masters' and
 * instances' names: a recipe that adds one of their words to every instance is refused.
 * @returns {{ recipe: any, notes: string[] } | null}
 */
export function variableItalicRecipe(font, masterTargets, defaultId, { styleNames = [] } = {}) {
  const def = masterTargets.find((t) => t.id === defaultId);
  const raw = font.settings?.font?.derivedStyles?.[defaultId];
  if (!def || !raw) return null;
  const recipe = normalizeDerived(raw, def);
  if (!recipe.enabled) return null;
  // Every named instance takes what the recipe adds, so a word that already names an upright style
  // ("Bold Italic" set on Regular) would give "Medium Bold Italic"; refused, naming the word.
  const added = italicSuffix(def.styleName, recipe.styleName);
  const taken = new Set(styleNames.flatMap((n) => String(n).toLowerCase().split(/\s+/)));
  const clash = added.split(/\s+/).find((w) => taken.has(w.toLowerCase()));
  if (clash) throw new Error(`derive ${def.styleName}: the variable italic adds "${added}" to every named instance, and "${clash}" already names an upright style; give a style name that adds only the italic, such as "${italicStyleName(def.styleName)}"`);
  const notes = [];
  const key = (r) => JSON.stringify([r.angle, r.swaps ?? []]);
  for (const t of masterTargets) {
    const other = font.settings.font.derivedStyles[t.id];
    if (t.id === defaultId || !other) continue;
    let r;
    try { r = normalizeDerived(other, t); } catch { continue; } // the static export reports a bad recipe
    if (key(r) !== key(recipe)) notes.push(`${t.styleName}'s italic recipe differs from ${def.styleName}'s; the variable italic slants every master as ${def.styleName}'s says (${recipe.angle}°${recipe.swaps ? `, swaps ${recipe.swaps.map((p) => p.join('=')).join(', ')}` : ''}).`);
  }
  return { recipe, notes };
}

const shearPoint = (t) => (p) => ({ ...p, x: p.x + p.y * t });

/**
 * Layers of a resolved target, sheared: components decomposed, overlaps merged
 * once when the recipe says so, then every point and anchor moved. Widths kept.
 * The result has only closed cubic paths and no components.
 */
export function shearLayers(layers, recipe, { only = null } = {}) {
  const t = Math.tan((recipe.angle * Math.PI) / 180);
  const flat = { glyphs: Object.fromEntries(Object.entries(layers).map(([n, l]) => [n, { layers: { export: l } }])) };
  const out = {};
  for (const [name, layer] of Object.entries(layers)) {
    if (only && !only.includes(name)) continue;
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
  return { styleName: t.styleName, from: t.source.styleName, angle: t.recipe.angle, ...(t.recipe.swaps ? { swaps: t.recipe.swaps.map((p) => p.join('=')) } : {}), styleMap: `${t.styleMapFamilyName} ${titleCase(t.styleMapStyleName)}`, overlap: t.recipe.overlap };
}
