// Build one variable TrueType font (glyf + gvar) from every master of a Stemma
// font, as fontmake -o variable does.
//
//   const { font: { fileName, bytes, glyphs, kernPairs, axes, instances }, notes } = await compileVariable(font, { tree, srcDir, now })
//   await compileVariable(font, { italic: true })   the variable italic: every master slanted by the default master's recipe
//
// Each master is resolved as for a static export (src/export/sources.js: live
// treatments drawn in, smart components drawn out), then every glyph is built
// in every master the same way, so the outlines stay point-compatible:
// overlaps are kept (a variable font cannot merge them per master), contour
// directions are set from the default master, and cubics become quadratics
// with the same number of pieces in every master (curvesToQuadratic). The
// default master's outlines and metrics fill the static tables; the other
// masters become deltas through the variation model (designModel in src/core/variation.js),
// region by region, in gvar (outlines and phantom points), HVAR (advances),
// MVAR (vertical metrics) and GDEF + GPOS (kerning, and mark and mkmk from the anchors, varying with the masters).

import { exportTargets, blendedBetween, glyphsWithout, resolveExportTarget, skipExportGlyphs, skippedTreatments, featuresSource, featureSyntaxProblem } from './sources.js';
import { fontLayout } from './features.js';
import { designAxes, mapToUser, readRules, fitsAxis } from '../formats/designspace.js';
import { parseXML, firstElement } from '../formats/xml.js';
import { fromElement, num } from '../formats/plist.js';
import { featureVariations, variationLookups } from './featureVars.js';
import { componentLoop, flatPaths, directionFlips, reversed, segmentList, compositeOK, asF2Dot14 } from './outlines.js';
import { perMasterReason, layersUnplaced } from '../core/interpolate.js';
import { pairingMismatch } from '../core/checks.js';
import { designspaceProblems } from '../core/designspace.js';
import { curvesToQuadratic } from './cu2qu.js';
import { designModel, normalizeValue } from '../core/variation.js';
import { boundsUnion, resolveInfo, checkFixedInfo, FIXED_RANGE, postscriptName, notdefLayer, postNamesNote, caltForExport, weightValuesAreClasses } from './compile.js';
import { makeHead, makeHhea, makeHmtx, makeMaxp, makeOS2, makeCmap, makeName, makePost, postNamesFit, customNameCount, makeGlyfLoca, otRound, otRoundPoint } from './tables.js';
import { variableMarkAttachment } from './marks.js';
import { makeFvar, makeAvar, makeSTAT, makeGvar, makeHvar, makeMvar, makeVarStore } from './vartables.js';
import { optimizeTuple } from './iup.js';
import { checkInfoNumbers, checkInfoValues } from './infoLimits.js';
import { writeSfnt } from './sfnt.js';
import { defaultMasterOf, unitsPerEmOf } from '../core/model.js';
import { validate } from '../core/schema.js';
import { featuresFromNamesOf, unicodesByName } from '../core/nameFeatures.js';
import { variableScalars } from './feaScalars.js';
import { variableItalicRecipe, derivedTarget, italicStyleName, italicSuffix, swapLayers, shearLayers, italicAngleOf } from './derive.js';

/** The axis <map> pairs, [user, design], sorted by user value. */
function axisMap(axis) {
  return [...(axis.inner ?? '').matchAll(/<map\s+input="([^"]+)"\s+output="([^"]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]).sort((p, q) => p[0] - q[0]);
}

/** fvar axes in user coordinates and the avar segment of each (fontTools varLib _add_fvar and _add_avar). */
/**
 * The axes a variable font varies along. A discrete axis (designspace 5 values=) is not in fvar: fontmake
 * builds one variable font per discrete value (fontTools varLib.build_vf, 4.62, read 13 December 2026). One
 * value is left out quietly; several are refused until Stemma builds a font per value.
 * @param {any} font
 */
function variableAxes(font) {
  const all = designAxes(font);
  const split = all.filter((a) => a.discrete && a.min !== a.max);
  if (split.length) throw new Error(`export variable: the discrete axis ${split.map((a) => a.name).join(', ')} has more than one value, and Stemma builds one variable font per value only for a single value so far. Export otf or ttf, or open each value's masters as a font of its own.`);
  return all.filter((a) => !a.discrete);
}

/** An axis as a message names it: "the Weight axis (wght)". @param {{ tag: string, name?: string }} a */
const axisWords = (a) => `the ${a.name ?? a.tag} axis${(a.name ?? a.tag) === a.tag ? '' : ` (${a.tag})`}`;

/** The user limits of an axis record, each with what it is called. @param {any} rec */
const limitsOf = (rec) => /** @type {[string, any][]} */ (rec ? [['minimum', rec.minimum], ['default', rec.default], ['maximum', rec.maximum]] : []);

/**
 * Why an axis reaches no number, and what would mend it: a master's place on it, or its minimum, default or maximum, is
 * missing or is none, or its map has a value that is none; null when every axis reaches one. A map gives such a limit its own end, and the default master's
 * place stands in for a default.
 * @param {any} font @param {{ tag: string, name?: string, min: number, default: number, max: number }[]} axes @returns {string | null}
 */
export function endlessAxis(font, axes) {
  for (const a of axes) {
    if (!axisMap(a).flat().every(Number.isFinite)) return `${axisWords(a)} has a map with a value that is not a number. Set the map again in the Masters pane`;
    if ([a.min, a.default, a.max].every(Number.isFinite)) continue;
    // An edit is refused while anything it leaves is no number, so with more than one such fault only the file can be mended.
    const faults = designspaceProblems(font).filter((p) => p.endsWith('not a number'));
    const inFile = 'More than this is not a number, so set them in the designspace file and open the font again';
    const at = (/** @type {any} */ m) => m.location?.[a.tag];
    const lost = font.masters.filter((/** @type {any} */ m) => at(m) != null && !Number.isFinite(at(m))).map((/** @type {any} */ m) => m.name);
    if (lost.length) return `the place of ${lost.join(' and ')} on ${axisWords(a)} is not a number. ${faults.length === 1 ? 'Set it in the Masters pane' : inFile}`;
    const limits = limitsOf(font.designspace?.axes?.find((/** @type {any} */ x) => x.tag === a.tag)), none = limits.filter(([, v]) => !Number.isFinite(v)).map(([k]) => k);
    // The pane has no field for the default, and setAxis takes the limits only together: with what the masters give.
    const own = Object.fromEntries(limits.filter(([, v]) => Number.isFinite(v))), places = [...font.masters.map(at), ...Object.values(own)].filter(Number.isFinite);
    const minimum = own.minimum ?? Math.min(...places);
    const set = { minimum, default: own.default ?? at(defaultMasterOf(font)) ?? minimum, maximum: own.maximum ?? Math.max(...places) };
    const mend = !faults.every((p) => p.startsWith(`axis ${a.tag}: `)) ? inFile
      : !none.includes('default') ? 'Set it in the Masters pane'
      : `On the command line, set what is missing in one step, for example: edit setAxis axis=${a.tag} ${none.map((k) => `${k}=${set[/** @type {keyof typeof set} */ (k)]}`).join(' ')} -- Set the axis`;
    return `${axisWords(a)} has no ${none.join(' and no ')}, or one that is not a number. ${mend}`;
  }
  return null;
}

/**
 * Which user values of an axis a font cannot hold, each with what gives it, and what would mend it; null for none.
 * Every 16.16 number the font takes from an axis is its minimum, default or maximum, or an instance's place held between
 * them (fvar, STAT); avar and the regions hold -1 to 1. One too large would wrap round: 40000 would be written as -25536.
 * @param {any} font @param {any} a the axis, in design coordinates @param {number[]} values its user values
 */
function farValues(font, a, values) {
  const far = [...new Set(values)].filter((v) => !fitsAxis(v));
  if (!far.length) return null;
  const limits = limitsOf(font.designspace?.axes?.find((/** @type {any} */ x) => x.tag === a.tag));
  const masters = new Set(), own = new Set();
  let homeless = false;
  const said = far.map((v) => {
    const at = font.masters.filter((/** @type {any} */ m) => m.location?.[a.tag] != null && mapToUser(a, m.location[a.tag]) === v).map((/** @type {any} */ m) => m.name);
    const of = limits.filter(([, x]) => x === v).map(([k]) => k);
    at.forEach((/** @type {string} */ n) => masters.add(n));
    // The pane has no field for the default: the default master's place, once it has one, is the default.
    of.forEach((k) => { if (k !== 'default') own.add(k); else if (!at.length) homeless = true; });
    const from = [...of.map((k) => `its ${k}`), ...at.map((/** @type {string} */ n) => `the place of ${n}`)];
    return `${v}${from.length ? ` (${from.join(', ')})` : ''}`;
  });
  const mend = [...(own.size ? [`change the axis's ${[...own].join(' and ')}`] : []), ...(masters.size ? [`move ${[...masters].join(' and ')}`] : []), ...(homeless ? [`give ${defaultMasterOf(font).name}, the default master, a place on it`] : [])].join(' and ') || 'change its map';
  return `${axisWords(a)} has the user value${far.length === 1 ? '' : 's'} ${said.join(' and ')}, which a variable font cannot hold: it holds an axis value ${FIXED_RANGE}. ${mend[0].toUpperCase()}${mend.slice(1)} in the Masters pane, or give the axis a map to user values that fit.`;
}

/** @param {any} font @param {any[]} axes */
function axesForFvar(font, axes) {
  const endless = endlessAxis(font, axes);
  if (endless) throw new Error(`export variable: ${endless}.`);
  return axes.map((a) => {
    // An axis map must rise: avar cannot hold one that turns back, and fontTools varLib refuses it
    // ("mapping output values must be in ascending order", varLib/__init__.py _add_avar, 4.69.1, read 13 December 2026).
    const pairs = axisMap(a);
    const back = pairs.findIndex(([, d], i) => i > 0 && d < pairs[i - 1][1]);
    if (back > 0) throw new Error(`export variable: the ${a.name ?? a.tag} axis map goes back down (user ${pairs[back - 1][0]} is design ${pairs[back - 1][1]}, user ${pairs[back][0]} is design ${pairs[back][1]}); fontmake refuses it too. Fix the axis map (in Glyphs, the masters' and instances' Axis Location values) so design values rise with user values.`);
    const user = { min: mapToUser(a, a.min), default: mapToUser(a, a.default), max: mapToUser(a, a.max) };
    const far = farValues(font, a, [user.min, user.default, user.max]);
    if (far) throw new Error(`export variable: ${far}`);
    const segment = axisMap(a).map(([u, d]) => [normalizeValue(u, [user.min, user.default, user.max]), normalizeValue(d, [a.min, a.default, a.max])]);
    return { ...a, user, segment };
  });
}

const regionKey = (r) => r.map((t) => t.join(':')).join('|');

/** A model support ({ tag: [lo, peak, hi] }) as a region over every axis, in axis order. */
const regionOf = (support, axes) => axes.map((a) => support[a.tag] ?? [0, 0, 0]);

/**
 * Which masters to name where some pair a path another way than the rest: the fewer of the two groups are the odd ones,
 * so one bad master is named even where it comes first. With as many on each side, neither is known to be wrong.
 * @param {boolean[]} differs whether each master pairs otherwise than the first @param {string[]} labels
 */
function oddMasters(differs, labels) {
  const groups = [true, false].map((v) => labels.filter((_, k) => differs[k] === v));
  const [odd, rest] = groups[0].length <= groups[1].length ? groups : groups.reverse();
  return { odd: odd.join(', '), other: rest.join(', '), tie: odd.length === rest.length };
}

/** A flattened path as its designer finds it: by its id, and the component it comes from ('c3:p1'). @param {string} id @param {any} layer */
function pathName(id, layer) {
  const parts = id.split(':'), comp = parts.length > 1 && layer.components?.find((/** @type {any} */ c) => c.id === parts[0]);
  return `path ${parts[parts.length - 1]}${comp ? ` of its component ${comp.base}` : ''}`;
}

/**
 * The glyph in every master that has it, as TrueType data: { kind: 'composite', comps: [[{ base, transform }]] }
 * or { kind: 'simple', contours: [[[{ x, y, on }]]] } (outer index: master), or { problem }, which names masters by `labels`.
 */
function compatibleGlyph(name, layers, flats, exported, maxErr, labels) {
  // Composites stay composites when every master can keep them and only the offsets vary.
  const comps = layers.map((l) => l.components ?? []);
  const sameBases = comps.every((c) => c.length === comps[0].length && c.every((x, i) => x.base === comps[0][i].base));
  if (sameBases && layers.every((l, k) => compositeOK(l, flats[k], exported))) {
    const lin = (c) => c.transform.slice(0, 4).map((v) => Math.round(v * 16384)).join(',');
    if (comps.every((c) => c.every((x, i) => lin(x) === lin(comps[0][i])))) {
      return { kind: 'composite', comps: comps.map((c) => c.map((x) => ({ base: x.base, transform: [...x.transform.slice(0, 4).map(asF2Dot14), otRound(x.transform[4]), otRound(x.transform[5])] }))) };
    }
  }
  const paths = layers.map((l, k) => flatPaths(l, flats[k]).closed);
  const perMaster = paths.length > 1 ? perMasterReason(paths.flat()) : null;
  if (perMaster) return { problem: perMaster };
  const n = paths[0].length;
  if (paths.some((p) => p.length !== n)) return { problem: `${paths.map((p) => p.length).join(' / ')} closed paths in the masters` };
  // Deltas pair points by index, so a path run backwards in one master folds between them: refused (#524). One that
  // starts elsewhere may only lose area there, which is a hint, not a refusal, as at an instance (test/collapse.test.js).
  /** @type {string[]} */
  const hints = [];
  for (let i = 0; i < n; i++) {
    const ref = paths[0][i].points;
    const found = paths.map((ps) => {
      const pts = ps[i].points;
      // Where the points differ in kind or number, the segments below say how.
      return pts.length === ref.length && pts.every((p, j) => p.kind === ref[j].kind) ? pairingMismatch(paths[0][i], ps[i]) : null;
    });
    if (found.includes('reversed')) {
      const { odd, other, tie } = oddMasters(found.map((m) => m === 'reversed'), labels);
      return { problem: `${pathName(paths[0][i].id, layers[0])} runs the other way in ${odd} than in ${other}; reverse it ${tie ? 'in one of them' : 'there'}` };
    }
    if (found.includes('start')) {
      const { odd, other, tie } = oddMasters(found.map((m) => m === 'start'), labels);
      hints.push(`${name}: ${pathName(paths[0][i].id, layers[0])} starts at another node in ${odd} than in ${other}, so it distorts between them; set its start node ${tie ? 'in one of them' : 'there'}.`);
    }
  }
  const flips = directionFlips(paths[0]);
  const segs = paths.map((ps) => ps.map((p, i) => segmentList(flips[i] ? reversed(p) : p)));
  for (let i = 0; i < n; i++) {
    const types = segs[0][i].map((s) => s.type).join();
    if (segs.some((m) => m[i].map((s) => s.type).join() !== types)) return { problem: `path ${i + 1} has a line in one master where another has a curve, or more segments` };
  }
  // Per contour: quadratics for each cubic, with the same piece count in every master.
  const contours = layers.map(() => []);
  for (let i = 0; i < n; i++) {
    const outs = layers.map(() => []);
    segs[0][i].forEach((s, j) => {
      if (s.type === 'line') { segs.forEach((m, k) => outs[k].push({ ...otRoundPoint(m[i][j].pts[1]), on: true })); return; }
      const qs = curvesToQuadratic(segs.map((m) => m[i][j].pts.map((pt) => [pt.x, pt.y])), maxErr);
      qs.forEach((q, k) => { for (let t = 1; t < q.length; t++) outs[k].push({ x: otRound(q[t][0]), y: otRound(q[t][1]), on: t === q.length - 1 }); });
    });
    outs.forEach((out, k) => {
      if (!out.length) return;
      // As in outlines.js: the start node first, then reversed to run clockwise around outer contours.
      out.unshift(out.pop());
      contours[k].push([out[0], ...out.slice(1).reverse()]);
    });
  }
  return { kind: 'simple', contours, hints };
}

function boundsOfPoints(pts) {
  if (!pts.length) return null;
  let b = { xMin: Infinity, yMin: Infinity, xMax: -Infinity, yMax: -Infinity };
  for (const p of pts) b = { xMin: Math.min(b.xMin, p.x), yMin: Math.min(b.yMin, p.y), xMax: Math.max(b.xMax, p.x), yMax: Math.max(b.yMax, p.y) };
  return b;
}

/** Kerning pairs as gid -> gid -> value, with the masters' deltas in GDEF's store when they vary. */
function variableKerning(masterKerning, gidOf, model, defIdx, regionIndex, regionCount) {
  const keys = new Set(masterKerning.flatMap((k) => [...k.keys()]));
  const pairs = new Map(), rows = [], refs = [];
  let n = 0;
  for (const key of keys) {
    const [a, b] = key.split(' ');
    if (!gidOf.has(a) || !gidOf.has(b)) continue;
    const vals = masterKerning.map((k) => otRound(k.get(key) ?? 0));
    if (vals.every((v) => v === 0)) continue;
    const deltas = model.deltas(vals, otRound);
    const row = new Array(regionCount).fill(0);
    model.supports.forEach((s, k) => { if (k) row[regionIndex(s)] += deltas[k]; });
    const ga = gidOf.get(a);
    if (!pairs.has(ga)) pairs.set(ga, new Map());
    const v = { value: vals[defIdx] };
    if (row.some((d) => d)) { refs.push(v); rows.push(row); }
    pairs.get(ga).set(gidOf.get(b), v);
    n++;
  }
  return { pairs, rows, refs, n };
}

/** Values MVAR can vary, by tag, read from resolveInfo's fields (OpenType MVAR value tags). */
const MVAR_TAGS = {
  hasc: 'hheaAscender', hdsc: 'hheaDescender', hlgp: 'hheaLineGap', hcla: 'winAscent', hcld: 'winDescent',
  tasc: 'typoAscender', tdsc: 'typoDescender', tlgp: 'typoLineGap', xhgt: 'xHeight', cpht: 'capHeight',
  sbxs: 'subXSize', sbys: 'subYSize', sbxo: 'subXOffset', sbyo: 'subYOffset',
  spxs: 'supXSize', spys: 'supYSize', spxo: 'supXOffset', spyo: 'supYOffset',
  strs: 'strikeoutSize', stro: 'strikeoutPosition', unds: 'underlineThickness', undo: 'underlinePosition',
};

/**
 * One variable TrueType font from every master. Throws with the glyphs that
 * are not compatible between masters, as fontmake does.
 */
/** What a variable font says of the glyphs that have no place to vary from. @param {string[]} why one reason for each */
export const cannotVary = (why) => `${why.length === 1 ? 'a glyph' : `${why.length} glyphs`} cannot vary between the masters: ${why.join('. ')}`;

/**
 * After a swap, a live placement of a glyph that a source has no drawing of is where it is blended between the sources that have one:
 * the anchors it follows can be missing there. sources: the masters, then the intermediates (with an id), each with its swapped glyphs
 * (flat, changed here) and the names it has no drawing of (blended).
 * @param {any} font @param {{ flat: Record<string, any>, blended: Set<string>, location: Record<string, number>, id?: string }[]} sources @param {any[]} axes
 */
function followSwaps(font, sources, axes) {
  const live = new Set(sources.flatMap((s) => [...s.blended]).filter((n) => sources.some((s) => s.flat[n]?.components?.some((/** @type {any} */ c) => c.bind?.mode === 'live'))));
  for (const name of live) {
    const own = sources.map((s) => (s.blended.has(name) ? undefined : s.flat[name]));
    const at = (/** @type {boolean} */ mid) => Object.fromEntries(sources.flatMap((s, i) => (own[i] && Boolean(s.id) === mid ? [[s.id ?? font.masters[i].id, own[i]]] : [])));
    const view = { ...font, glyphs: { [name]: { ...font.glyphs[name], layers: at(false), intermediates: at(true) } } };
    for (const s of sources) if (s.blended.has(name)) s.flat[name] = blendedBetween(view, name, s.location, axes, (/** @type {any} */ l) => l) ?? s.flat[name];
  }
}

/**
 * @param {any} font
 * @param {{ tree?: any, srcDir?: string, omitSkipped?: boolean, now?: number, italic?: boolean, linkItalic?: boolean, fontInfo?: Record<string, any> | null, iup?: boolean }} [opts]
 *   iup: leave out the gvar deltas that interpolation restores within half a unit (default), as fontmake does;
 *     false writes every point's delta, as fontmake --disable-iup
 *   italic: build the variable italic (issue #85) instead of the upright; null comes back when the default master has no enabled recipe
 *   linkItalic: the upright's variable italic is built beside it, so its STAT names it Roman, linked to Italic
 *   fontInfo: the variable font's own font info (public.fontInfo), applied over the default master's; left out,
 *     the designspace's root <lib> gives it (variableFontInfo), and null applies none
 */
export async function compileVariable(font, { tree = null, srcDir = '', omitSkipped = false, now = Date.now(), italic = false, linkItalic = false, fontInfo = undefined, iup = true } = {}) {
  if (font.masters.length < 2) throw new Error('export variable: a variable font needs at least two masters; this font has one. Export otf or ttf instead.');
  const feaProblem = featureSyntaxProblem(font, tree, srcDir);
  if (feaProblem) throw new Error(`export variable: ${feaProblem}`);
  const notes = new Set();
  const axes = variableAxes(font);
  const fvarAxes = axesForFvar(font, axes);
  // First, before anything is built: a glyph whose layers sit at one place, or at one that is not a number, cannot vary, and without it the font would lack a character (#934).
  const meet = Object.keys(font.glyphs).flatMap((name) => (font.glyphs[name].intermediates ? layersUnplaced(font, name, axes) ?? [] : []));
  if (meet.length) throw new Error(`export variable: ${cannotVary(meet)}`);
  const { targets, problems: targetProblems } = exportTargets(font);
  targetProblems.forEach((p) => notes.add(p));
  const masterTargets = targets.filter((t) => t.kind === 'master');
  const def = defaultMasterOf(font);
  const defIdx = font.masters.indexOf(def);
  // The variable italic: one recipe for every master, the default master's; glyphs swap before anything else.
  const slant = italic ? variableItalicRecipe(font, masterTargets, def.id, { styleNames: targets.filter((t) => t.kind !== 'derived').map((t) => t.styleName) }) : null;
  if (italic && !slant) return null;
  slant?.notes.forEach((n) => notes.add(n));
  // Every master and named instance takes what the default master's italic adds to its name ("Italic", or a name of the designer's).
  const suffix = slant ? italicSuffix(def.name, slant.recipe.styleName) : null;
  const italicName = (style) => italicStyleName(style, suffix);
  const skipped = skipExportGlyphs(font);
  // The glyph whose drawing a name has after the italic's swaps, and the other way round: a glyph takes part in one swap.
  const partner = new Map((slant?.recipe.swaps ?? []).flatMap(([a, b]) => [[a, b], [b, a]])), drawnAs = (/** @type {string} */ n) => partner.get(n) ?? n;
  // The names of a source whose drawing, the one the swaps give them, it does not have.
  const blendedIn = (/** @type {Record<string, any>} */ all, /** @type {(n: string) => any} */ has) => new Set(slant?.recipe.swaps?.length ? Object.keys(all).filter((n) => !has(drawnAs(n))) : []);
  const resolved = masterTargets.map((t) => {
    const r = resolveExportTarget(font, t, { tree, srcDir, axes });
    const all = { ...r.layers, ...glyphsWithout(font, t.id, axes) }, blended = blendedIn(all, (n) => r.layers[n]);
    // flat: every glyph there, also one this master has no drawing of. layers: those whose drawing it has, under the name that has it now.
    const flat = slant ? { ...swapLayers(font, all, slant.recipe.swaps, { skip: skipped, blended, notes, styleName: `${italicName(t.styleName)} (variable italic)` }) } : all;
    return { ...r, unswapped: r.layers, flat, blended, layers: Object.fromEntries(Object.entries(flat).filter(([n]) => r.layers[drawnAs(n)])) };
  });
  skippedTreatments('export variable', resolved.flatMap((r) => r.skipped), { omitSkipped }).forEach((n) => notes.add(n));
  // Intermediate layers (Glyphs brace layers) are sparse sources: each holds only the glyphs drawn there, and
  // varies them through a model of the sources that have them, as varLib does (docs/design/masters-and-axes.md).
  // A composite there finds its components as drawn at that location.
  const braced = (font.designspace?.intermediates ?? []).filter((im) => font.masters.some((m) => m.id === im.master) && Object.values(font.glyphs).some((g) => g.intermediates?.[im.id])).map((im) => {
    const at = resolveExportTarget(font, { kind: 'instance', styleName: im.name, location: { ...Object.fromEntries(axes.map((a) => [a.tag, a.default])), ...im.location } }, { tree, srcDir, axes, sparse: true });
    const blended = blendedIn(at.layers, (n) => font.glyphs[n].intermediates?.[im.id]);
    const flat = slant ? { ...swapLayers(font, at.layers, slant.recipe.swaps, { skip: skipped, blended, notes, styleName: `${im.name} (variable italic)` }) } : at.layers;
    const own = Object.fromEntries(Object.entries(flat).filter(([n]) => font.glyphs[drawnAs(n)]?.intermediates?.[im.id]));
    return { name: im.name, location: { ...Object.fromEntries(axes.map((a) => [a.tag, a.default])), ...im.location }, layers: own, flat, id: im.id, blended };
  }).filter((b) => Object.keys(b.layers).length);
  followSwaps(font, [...resolved.map((r, i) => ({ flat: r.flat, blended: r.blended, location: font.masters[i].location ?? {} })), ...braced], axes);
  if (braced.length) notes.add(`${braced.length} intermediate layer${braced.length === 1 ? '' : 's'} (${braced.map((b) => b.name).join(', ')}) vary ${new Set(braced.flatMap((b) => Object.keys(b.layers))).size} glyphs as sparse sources, as fontmake builds brace layers.`);
  // A contour that collapses between the masters (they start it at different points) exports blank
  // there. Check the named instances and the midpoint of every pair of masters; a finite sample.
  const samples = [
    ...targets.filter((t) => t.kind === 'instance').map((t) => ({ label: t.styleName, location: t.location })),
    ...font.masters.flatMap((a, i) => font.masters.slice(i + 1).map((b) => ({
      label: `between ${a.name} and ${b.name}`,
      location: Object.fromEntries(axes.map((x) => [x.tag, ((a.location?.[x.tag] ?? x.default) + (b.location?.[x.tag] ?? x.default)) / 2])),
    }))),
  ];
  const collapses = [];
  for (const smp of samples) {
    const r = resolveExportTarget(font, { kind: 'instance', styleName: smp.label, location: smp.location }, { tree, srcDir, axes });
    for (const p of r.problems) if (p.collapse) collapses.push(`${p.glyph} ${smp.label} (${p.problem})`);
    for (const h of r.hints ?? []) notes.add(`${h} (${smp.label})`);
  }
  if (collapses.length) throw new Error(`export variable: ${collapses.length} path${collapses.length === 1 ? '' : 's'} collapse between the masters (sampled ${samples.length} locations: the named instances and the midpoint of each pair of masters): ${collapses.slice(0, 5).join(', ')}${collapses.length > 5 ? ' ...' : ''}`);
  const locations = font.masters.map((m) => m.location ?? {});
  const model = designModel(locations, axes);
  const upm = unitsPerEmOf(font);
  const maxErr = upm / 1000;

  // Regions, shared by gvar, HVAR, MVAR and GDEF; a sparse glyph's own model may add some.
  const regions = [], regionIds = new Map();
  const regionIndex = (support) => {
    const r = regionOf(support, axes);
    const k = regionKey(r);
    if (!regionIds.has(k)) { regionIds.set(k, regions.length); regions.push(r); }
    return regionIds.get(k);
  };
  model.supports.slice(1).forEach(regionIndex);
  const submodels = new Map();
  const allLocations = [...locations, ...braced.map((b) => b.location)];
  const placeOf = allLocations.map((l) => axes.map((a) => normalizeValue(l[a.tag] ?? a.default, [a.min, a.default, a.max])).join(' '));
  const mastersOnly = allLocations.map((_, i) => (i < locations.length ? '1' : '0')).join('');
  const modelFor = (has) => {
    const key = has.map(Number).join('');
    if (key === mastersOnly) return model;
    if (!submodels.has(key)) submodels.set(key, designModel(allLocations.filter((_, i) => has[i]), axes));
    return submodels.get(key);
  };

  // Glyph order: as a static export, .notdef first, skipped glyphs out, glyphs the default master lacks out.
  const skip = skipped;
  const inDefault = resolved[defIdx].layers;
  const order = Object.keys(font.glyphs).filter((n) => !skip.has(n) && font.glyphs[n].layers && Object.values(resolved).some((r) => r.layers[n]));
  const missingDefault = order.filter((n) => !inDefault[n]);
  if (missingDefault.length) notes.add(`${missingDefault.length} glyph${missingDefault.length === 1 ? ' is' : 's are'} left out because the default master has no layer for ${missingDefault.length === 1 ? 'it' : 'them'}: ${missingDefault.slice(0, 5).join(', ')}.`);
  const names = order.filter((n) => inDefault[n]);
  if (!names.includes('.notdef')) {
    notes.add('A .notdef glyph (an empty box) was added, as fontmake does for a UFO without one.');
    for (const r of resolved) {
      const m = r.metrics;
      const box = { '.notdef': notdefLayer(upm, otRound(m.ascender ?? upm * 0.8), otRound(m.descender ?? -upm * 0.2)) };
      r.layers = { ...r.layers, ...box };
      r.flat = { ...r.flat, ...box };
    }
  }
  // Open paths are counted before a slant, which leaves them out.
  const openNames = new Set(Object.keys(inDefault).filter((n) => resolved.some((r) => r.layers[n]?.paths?.some((p) => !p.closed))));
  // So is what each glyph places: a slant draws the components in, and a glyph still follows the layers of what it was made of.
  const placed = new Map(Object.keys(font.glyphs).map((n) => [n, new Set(resolved.flatMap((r) => (r.unswapped[n]?.components ?? []).map((/** @type {any} */ c) => c.base)))]));
  if (slant) {
    // Every master slanted by the same recipe, overlaps kept: merging them per master would break point compatibility.
    // All the glyphs of a source at once: a composite needs its bases, which can have no drawing of their own there.
    for (const b of [...resolved, ...braced]) { b.flat = shearLayers(b.flat, { ...slant.recipe, overlap: 'keep' }); b.layers = Object.fromEntries(Object.keys(b.layers).map((n) => [n, b.flat[n]])); }
    if (slant.recipe.swaps?.length) notes.add(`${slant.recipe.swaps.map((p) => p.join(' and ')).join(', ')} swapped drawings, advances and anchors in every master; Unicode, export and kerning stay with the names.`);
    notes.add(`Every master is slanted by ${slant.recipe.angle}° with components decomposed and overlaps kept, as a variable font interpolates each master as drawn.`);
  }
  const glyphNames = ['.notdef', ...names.filter((n) => n !== '.notdef')];
  const exported = new Set(glyphNames);
  const gidOf = new Map(glyphNames.map((n, i) => [n, i]));
  const sources = [...resolved, ...braced];
  const labels = [...font.masters.map((m) => m.name), ...braced.map((b) => b.name)];
  const flats = sources.map((r) => ({ glyphs: Object.fromEntries(Object.entries(r.flat).map(([n, l]) => [n, { layers: { export: l } }])) }));

  const problems = [];
  let open = 0, decomposed = 0, sparse = 0;
  /** @type {string[]} */
  const short = []; // the glyphs whose own drawings end before the font's do, on an axis they vary along
  const reach = (/** @type {{ tag: string, default: number }} */ a, /** @type {(i: number) => boolean} */ of) => { const at = allLocations.filter((_, i) => of(i)).map((l) => l[a.tag] ?? a.default); return [Math.min(...at), Math.max(...at)]; };
  const endsShort = (/** @type {boolean[]} */ has) => axes.some((a) => { const [lo, hi] = reach(a, (i) => has[i]), [from, to] = reach(a, () => true); return (hi > a.default && hi < to) || (lo < a.default && lo > from); });
  const glyphs = [], gvarGlyphs = [], hvarRows = [];
  // Whether the components of a name's drawing, at any depth, are drawn in a source. A swapped drawing has the glyphs of a swap that it places drawn
  // in as they were (swapLayers): from there down (was) a name is the glyph as it was, whose drawing its partner has now.
  const drawnUse = sources.map(() => new Map());
  const usesDrawn = (name, k, was = false, seen = new Set()) => {
    const key = `${was} ${name}`;
    if (drawnUse[k].has(key)) return drawnUse[k].get(key);
    if (seen.has(key)) return false;
    seen.add(key);
    const out = [...placed.get(was ? name : drawnAs(name)) ?? []].some((b) => {
      const asWas = was || (partner.has(name) && partner.has(b));
      return Boolean(sources[k].layers[asWas ? drawnAs(b) : b]) || usesDrawn(b, k, asWas, seen);
    });
    drawnUse[k].set(key, out);
    return out;
  };
  for (const name of glyphNames) {
    let has = sources.map((r) => !!r.layers[name]);
    if (!has.slice(0, locations.length).every(Boolean)) sparse++;
    // By the drawings it has itself, before its components add any, and by the name they have in the font.
    if (has.includes(false) && names.includes(name) && endsShort(has)) short.push(drawnAs(name));
    let idx = [], layers = [], flatsFor = [];
    const pick = () => {
      idx = has.map((h, i) => (h ? i : -1)).filter((i) => i >= 0);
      layers = idx.map((i) => sources[i].layers[name] ?? sources[i].flat[name]);
      flatsFor = idx.map((i) => flats[i]);
      return compatibleGlyph(name, layers, flatsFor, exported, maxErr, idx.map((i) => labels[i]));
    };
    if (openNames.has(name)) open++;
    let g = pick();
    // A glyph drawn out of its components is defined wherever one of them is (ufo2ft's
    // ensureCompositeDefinedAtComponentLocations, 3.11.0, read 13 December 2026): at an intermediate
    // or a master it lacks, it takes its own drawing blended there, with the components as drawn there. An intermediate source
    // draws every glyph at its place, so of the layers that several masters have at one place, one is enough.
    if (!g.problem && g.kind === 'simple' && placed.get(drawnAs(name))?.size) {
      const taken = new Set(placeOf.filter((_, i) => has[i]));
      const more = has.map((h, i) => {
        if (h || taken.has(placeOf[i]) || !sources[i].flat[name] || !usesDrawn(name, i)) return h;
        taken.add(placeOf[i]);
        return true;
      });
      if (more.some((h, i) => h !== has[i])) { has = more; g = pick(); }
    }
    if (g.problem) { problems.push(`${name} (${g.problem})`); continue; }
    g.hints?.forEach((h) => notes.add(h));
    const d = idx.indexOf(defIdx);
    const advances = layers.map((l) => Math.max(0, otRound(l.width ?? 0)));
    const glyph = { name, unicodes: name === '.notdef' ? [] : [...(font.glyphs[name]?.unicodes ?? [])], advance: advances[d] };
    let coords; // per master: [{ x, y }] for every point, phantoms last
    let ends; // the last point of each contour, for IUP; a composite's components are one-point contours
    if (g.kind === 'composite') {
      ends = g.comps[d].map((_, i) => i);
      glyph.components = g.comps[d].map((c) => ({ gid: gidOf.get(c.base), base: c.base, transform: c.transform }));
      coords = g.comps.map((cs) => cs.map((c) => ({ x: c.transform[4], y: c.transform[5] })));
    } else {
      glyph.contours = g.contours[d];
      glyph.bounds = boundsOfPoints(glyph.contours.flat());
      glyph.points = glyph.contours.reduce((s, c) => s + c.length, 0);
      glyph.contourCount = glyph.contours.length;
      if (layers.some((l) => l.components?.length)) decomposed++;
      coords = g.contours.map((cs) => cs.flat().map((p) => ({ x: p.x, y: p.y })));
      let at = -1;
      ends = glyph.contours.map((c) => (at += c.length));
    }
    // Phantom points: origin, advance, and the vertical pair, which no table here varies.
    coords = coords.map((c, k) => [...c, { x: 0, y: 0 }, { x: advances[k], y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }]);
    const m = modelFor(has);
    const npts = coords[0].length;
    const dx = [], dy = [];
    for (let p = 0; p < npts; p++) {
      dx.push(m.deltas(coords.map((c) => c[p].x), otRound));
      dy.push(m.deltas(coords.map((c) => c[p].y), otRound));
    }
    const tuples = [];
    m.supports.forEach((s, k) => {
      if (!k) return;
      const tx = dx.map((v) => v[k]), ty = dy.map((v) => v[k]);
      if (tx.every((v) => v === 0) && ty.every((v) => v === 0)) return;
      const tuple = { region: regionOf(s, axes), dx: tx, dy: ty };
      const kept = iup ? optimizeTuple(tuple, coords[d], ends) : tuple;
      if (kept) tuples.push(kept);
      regionIndex(s);
    });
    gvarGlyphs.push(tuples);
    const advDeltas = m.deltas(advances, otRound);
    hvarRows.push({ supports: m.supports, deltas: advDeltas });
    glyphs.push(glyph);
  }
  if (problems.length) {
    throw new Error(`export variable: ${problems.length} glyph${problems.length === 1 ? ' is' : 's are'} not compatible between the masters: ${problems.slice(0, 5).join(', ')}${problems.length > 5 ? ' ...' : ''}`);
  }

  // Composite bounds and maxp counts from the glyphs they place (default master).
  const byName = new Map(glyphs.map((g) => [g.name, g]));
  const stats = (g, /** @type {string[]} */ path = []) => {
    if (g.stats) return g.stats;
    if (!g.components) return (g.stats = { points: g.points ?? 0, contours: g.contourCount ?? 0, depth: 0, pts: (g.contours ?? []).flat() });
    if (path.includes(g.name)) throw componentLoop(g.name, path);
    const acc = { points: 0, contours: 0, depth: 0, pts: [] };
    for (const c of g.components) {
      const s = stats(byName.get(c.base), [...path, g.name]);
      const [a, b, cc, dd, ex, ey] = c.transform;
      acc.points += s.points; acc.contours += s.contours; acc.depth = Math.max(acc.depth, s.depth + 1);
      for (const p of s.pts) acc.pts.push({ x: otRound(a * p.x + cc * p.y + ex), y: otRound(b * p.x + dd * p.y + ey) });
    }
    return (g.stats = acc);
  };
  for (const g of glyphs) {
    const s = stats(g);
    // A composite of empty glyphs gets fontTools' 0, 0, 0, 0 box (see compile.js).
    if (g.components) { g.points = s.points; g.contourCount = s.contours; g.depth = s.depth; g.bounds = boundsOfPoints(s.pts) ?? { xMin: 0, yMin: 0, xMax: 0, yMax: 0 }; }
    else g.depth = 0;
  }

  // HVAR rows over the shared regions.
  const rowOver = (supports, deltas) => {
    const row = new Array(regions.length).fill(0);
    supports.forEach((s, k) => { if (k) row[regionIndex(s)] += deltas[k]; });
    return row;
  };
  // Mark and mkmk from the anchors, each coordinate varying as the masters' anchors do.
  const attach = variableMarkAttachment(glyphs.map((g) => g.name), sources.map((r) => r.layers), defIdx, gidOf, (vals, has) => {
    const idx = has.map((h, i) => (h ? i : -1)).filter((i) => i >= 0);
    const m = modelFor(has);
    m.supports.forEach((sp, k) => { if (k) regionIndex(sp); }); // a sparse anchor's own model may add regions
    const deltas = m.deltas(idx.map((i) => vals[i]), otRound);
    const row = rowOver(m.supports, deltas);
    return row.some((d) => d) ? row : null;
  });
  attach.notes.forEach((n) => notes.add(n));
  const source = featuresSource(font, tree, srcDir);
  // Kerning: every master's pairs, the default's value plus deltas.
  const kern = variableKerning(resolved.map((r) => r.kerning), gidOf, model, defIdx, (s) => regionIndex(s), regions.length);
  const hvar = hvarRows.map((r) => rowOver(r.supports, r.deltas));
  const width = regions.length;
  const pad = (row) => [...row, ...new Array(width - row.length).fill(0)];

  // Font info: the default master's, as fontmake takes it; MVAR for the values that differ between masters.
  checkInfoValues(resolved[defIdx].info, { before: 'export variable: ', of: () => `the font info of ${def.name}` });
  const infos = masterTargets.map((t, i) => (slant
    ? resolveInfo(font, derivedTarget(t, slant.recipe, { styleName: t.id === def.id ? slant.recipe.styleName : italicName(t.styleName) }), { ...resolved[i], info: { ...resolved[i].info, italicAngle: italicAngleOf(slant.recipe) } })
    : resolveInfo(font, t, resolved[i])));
  // MVAR holds what the other masters' numbers add to the default's, so every master's have to fit.
  infos.forEach((x, i) => checkInfoNumbers(x, resolved[i].info, { before: 'export variable: ', of: () => `the font info of ${masterTargets[i].styleName}`, only: Object.values(MVAR_TAGS) }));
  let info = infos[defIdx];
  const before = info;
  const mvarRecords = [];
  for (const [tag, key] of Object.entries(MVAR_TAGS)) {
    const vals = infos.map((x) => otRound(x[key]));
    if (vals.every((v) => v === vals[0])) continue;
    mvarRecords.push({ tag, row: pad(rowOver(model.supports, model.deltas(vals, otRound))) });
  }
  // The variable font's own font info (public.fontInfo), over the default master's once the masters are
  // merged, as ufo2ft's InfoCompiler applies it: MVAR keeps the masters' deltas and only the default values change.
  /** @type {Record<string, any>} what of it applies here */
  let ownInfo = {};
  const own = fontInfo === undefined ? variableFontInfo(font).info : fontInfo;
  const OWN = 'the variable font\'s own font info (public.fontInfo)', DEFAULT = `the font info of ${def.name}`;
  const words = { before: 'export variable: ', of: (/** @type {string} */ key) => (ownInfo[key] != null ? OWN : DEFAULT) };
  if (own && Object.keys(own).length) {
    const { openTypeOS2WeightClass, openTypeOS2WidthClass, ...all } = own;
    // The derived italic is Stemma's own, not the font the info was written for: it keeps the family-wide
    // values and takes its style names from its recipe, so the upright's style names stay the upright's.
    const rest = slant ? Object.fromEntries(Object.entries(all).filter(([k]) => !STYLE_INFO.includes(k))) : all;
    ownInfo = rest;
    checkInfoValues(rest, words);
    const pick = (keys) => Object.fromEntries(keys.filter((k) => rest[k] != null).map((k) => [k, rest[k]]));
    const named = pick(TARGET_INFO);
    const metrics = Object.fromEntries(Object.entries(pick(METRIC_INFO)).map(([k, v]) => [k, num(v)]));
    const fields = Object.fromEntries(Object.entries(rest).filter(([k]) => !TARGET_INFO.includes(k) && !METRIC_INFO.includes(k)));
    const t = masterTargets[defIdx];
    const base = slant ? derivedTarget(t, slant.recipe, { styleName: slant.recipe.styleName }) : t;
    const baseInfo = slant ? { ...resolved[defIdx].info, italicAngle: italicAngleOf(slant.recipe) } : resolved[defIdx].info;
    info = { ...resolveInfo(font, { ...base, ...named }, { ...resolved[defIdx], metrics: { ...resolved[defIdx].metrics, ...metrics }, info: { ...baseInfo, ...fields } }), weightClass: info.weightClass, widthClass: info.widthClass };
    if (Object.keys(rest).length) notes.add(`The variable font's own font info (public.fontInfo) is applied over the default master's: ${Object.keys(rest).join(', ')}.`);
    if (slant && Object.keys(rest).length < Object.keys(all).length) notes.add(`The variable italic keeps its own style names; the upright's font info sets ${Object.keys(all).filter((k) => STYLE_INFO.includes(k)).join(', ')} for the upright only.`);
    if (openTypeOS2WeightClass != null || openTypeOS2WidthClass != null) notes.add('Its weight and width class stay the default master\'s, as fontmake 3.12.2 keeps them (ufo2ft 3.11.0 postProcessor apply_fontinfo restores both unless the key is openTypeOSWeightClass, a spelling no UFO uses).');
  }

  checkInfoNumbers(info, { ...resolved[defIdx].info, ...ownInfo }, words);
  checkFixedInfo(info, { before: 'export variable: ', version: (ownInfo.versionMajor ?? ownInfo.versionMinor) != null ? OWN : DEFAULT, angle: ownInfo.italicAngle != null ? OWN : DEFAULT }).forEach((n) => notes.add(n));

  // Names: the default master's, then axis names and instance names from 256, each string once.
  const nameRecords = { ...info.names };
  const extra = new Map();
  const nameID = (s) => {
    if (!extra.has(s)) extra.set(s, 256 + extra.size);
    return extra.get(s);
  };
  const fAxes = fvarAxes.map((a) => ({ tag: a.tag, ...a.user, nameID: nameID(a.name ?? a.tag) }));
  // fontTools varLib names an instance at the default location by name ID 2 or 17 when that record already says its
  // style name (varLib/__init__.py _add_fvar, 4.69.1), so a variable font's own font info that renames that record
  // renames the instance too, as fontmake's fonts show it (ufo2ft InfoCompiler moves 17 to 2 when 17 goes).
  const atDefaultName = (/** @type {string} */ s) => {
    if (info === before) return s;
    const id = before.names[2] === s ? 2 : before.names[17] === s ? 17 : null;
    return id == null ? s : (info.names[id] ?? info.names[2] ?? s);
  };
  const instances = targets.filter((t) => t.kind === 'instance').map((t) => ({ t, styleName: slant ? italicName(t.styleName) : t.styleName })).map(({ t, styleName }) => {
    const coords = fvarAxes.map((a) => Math.max(a.user.min, Math.min(a.user.max, t.userLocation[a.tag])));
    const shown = coords.every((c, k) => c === fvarAxes[k].user.default) ? atDefaultName(styleName) : styleName;
    return { styleName, upright: t.styleName, nameID: nameID(shown), coords };
  });
  // STAT axis values for the design axes, named from the upright named instances (see statValuesFromInstances).
  // The default master names the default too, when no instance sits there (a Light default with no instances is Light, not Regular).
  const atDefault = instances.some((i) => i.coords.every((c, k) => c === fAxes[k].default));
  const named = statValuesFromInstances(fAxes, atDefault ? instances : [...instances, { upright: def.name, coords: fAxes.map((a) => a.default) }]);
  named.notes.forEach((n) => notes.add(n));
  // The pair (issue #85): both files carry an `ital` axis in STAT, after the design axes and not in fvar.
  // The upright names ital 0 Roman, elidable and linked to 1; the italic names ital 1 by what its recipe adds.
  const pair = slant || linkItalic;
  const statAxes = pair ? [...fAxes, { tag: 'ital', nameID: nameID('Italic') }] : fAxes;
  const statValues = [
    ...named.values.map(({ name, ...v }) => ({ ...v, nameID: nameID(name) })),
    ...(slant ? [{ axisIndex: fAxes.length, nameID: nameID(suffix), value: 1 }]
      : linkItalic ? [{ axisIndex: fAxes.length, nameID: nameID('Roman'), value: 0, flags: 2, linkedValue: 1 }] : []),
  ];
  // The elided fallback is "Regular": name ID 2 where it says so, as in the upright; else a record of its own
  // (the italic's ID 2 says Italic, and a default master style-mapped bold says Bold).
  const elided = nameRecords[2] === 'Regular' ? 2 : nameID('Regular');
  for (const [s, id] of extra) nameRecords[id] = s;
  const wght = fvarAxes.find((a) => a.tag === 'wght');
  if (wght && !axisMap(wght).length && !weightValuesAreClasses(wght.user, font.masters.map((m) => m.location?.wght).filter((v) => v != null))) {
    notes.add(`The weight axis has no axis map, so it runs from ${wght.user.min} to ${wght.user.max} in the font, the masters' design values; CSS and apps expect weights such as 100 to 900. Add an axis map (in Glyphs, the Axis Location parameter) to fix it.`);
  }
  if (axes.some((a) => /<labels[\s>]/.test(a.inner ?? ''))) notes.add('The designspace axis labels are not read yet; STAT names each axis value from the named instances instead.');

  // One item variation store in GDEF for kerning and anchors.
  const varRows = [...kern.rows, ...attach.refs.map((r) => r.row)];
  // features.fea's variable values join the store too; their own models may need regions of their own,
  // which only GDEF's region list gets (gvar, HVAR and MVAR keep the shared one).
  const featureScalars = variableScalars(axes);
  // The kerning and anchor lookups see that they carry devices now; the indices come when the store is built.
  for (const v of [...kern.refs, ...attach.refs]) v.device = { outer: 0, inner: 0 };
  const finishStore = () => {
    const gRegions = regions.slice(), gIds = new Map(regionIds);
    const gIndex = (support) => {
      const r = regionOf(support, axes), k = regionKey(r);
      if (!gIds.has(k)) { gIds.set(k, gRegions.length); gRegions.push(r); }
      return gIds.get(k);
    };
    const scalarRows = featureScalars.items.map(({ supports, deltas }) => {
      const at = supports.map((sp, k) => (k ? gIndex(sp) : -1));
      return { at, deltas };
    }).map(({ at, deltas }) => { const row = new Array(gRegions.length).fill(0); at.forEach((i, k) => { if (k) row[i] += deltas[k]; }); return row; });
    const rows = [...varRows, ...scalarRows].map((r) => [...r, ...new Array(gRegions.length - r.length).fill(0)]);
    if (!rows.length) return null;
    const store = makeVarStore(gRegions, rows);
    kern.refs.forEach((v, i) => Object.assign(v.device, store.index[i]));
    attach.refs.forEach((v, i) => Object.assign(v.device, store.index[kern.rows.length + i]));
    featureScalars.items.forEach((item, i) => Object.assign(item.device, store.index[varRows.length + i]));
    return store.bytes;
  };
  const calt = caltForExport(font, gidOf, source?.text ?? null);
  // Designspace rules: glyph swaps by location, as GSUB feature variations (rvrn), the way varLib builds them.
  const { rules, featureTags, problems: ruleProblems } = readRules(font, axes);
  const lost = rules.find((r) => r.conditionSets.flat().some((/** @type {any} */ c) => Number.isNaN(c.min) || Number.isNaN(c.max)));
  if (lost) throw new Error(`export variable: the rule ${lost.name} has a limit that is not a number. Set it in the designspace and open the font again.`);
  ruleProblems.forEach((p) => notes.add(p));
  const fvars = rules.length ? featureVariations(rules, fvarAxes, gidOf) : null;
  if (fvars?.skipped.length) notes.add(`Rule substitutions left out, naming glyphs the font does not have: ${fvars.skipped.slice(0, 5).join('; ')}${fvars.skipped.length > 5 ? ' ...' : ''}`);
  if (fvars?.records.length) notes.add(`${rules.length} designspace rule${rules.length === 1 ? '' : 's'} became glyph swaps by location (${featureTags.join(', ')} feature variations).`);
  const layout = fontLayout({ source, gidOf, pairs: kern.pairs, marks: attach.count ? attach : null, calt, fromNames: featuresFromNamesOf(font), unicodes: unicodesByName(font), firstNameID: 256 + extra.size, variations: variationLookups(fvars, featureTags), axes, scalars: { resolve: featureScalars.resolve, finish: finishStore } });
  layout.notes.forEach((n) => notes.add(n));
  const { GPOS: gpos, GSUB: gsub, GDEF: gdef } = layout;
  const avar = makeAvar(fvarAxes.map((a) => a.segment));
  const mvar = makeMvar(regions, mvarRecords);
  const { glyf, loca, long } = makeGlyfLoca(glyphs, { overlaps: false });
  const b = glyphs.filter((g) => g.bounds).map((g) => g.bounds);
  const bbox = b.length ? boundsUnion(b) : { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
  const tables = {
    'OS/2': makeOS2(info, glyphs, { maxContext: layout.maxContext }),
    cmap: makeCmap(glyphs),
    hhea: makeHhea(info, glyphs),
    hmtx: makeHmtx(glyphs),
    maxp: makeMaxp(glyphs, true),
    name: makeName(nameRecords, layout.names),
    post: makePost(info, glyphs, true),
    glyf, loca,
    head: makeHead({ ...info, created: info.created ?? now, modified: now }, bbox, long),
    fvar: makeFvar(fAxes, instances),
    STAT: makeSTAT(statAxes, elided, statValues),
    gvar: makeGvar(axes.length, gvarGlyphs),
    HVAR: makeHvar(regions, hvar.map(pad)),
    ...(avar ? { avar } : {}),
    ...(mvar ? { MVAR: mvar } : {}),
    ...(gpos ? { GPOS: gpos } : {}),
    ...(gsub ? { GSUB: gsub } : {}),
    ...(gdef ? { GDEF: gdef } : {}),
  };

  if (open) notes.add(`${open} glyph${open === 1 ? ' has' : 's have'} open paths, which are left out: fonts hold closed outlines only.`);
  if (decomposed) notes.add(`${decomposed} glyph${decomposed === 1 ? ' has' : 's have'} components decomposed, because a component is mirrored, scaled differently between masters, mixed with outlines or left out of the font.`);
  if (short.length) notes.add(`${short.length} glyph${short.length === 1 ? ' has' : 's have'} no drawing at the end of an axis, and past the last one ${short.length === 1 ? 'it has goes' : 'they have go'} back to the default master's, as fontmake builds it: ${short.slice(0, 5).join(', ')}${short.length > 5 ? ' ...' : ''}. Draw ${short.length === 1 ? 'it' : 'them'} there too.`);
  if (sparse) notes.add(`${sparse} glyph${sparse === 1 ? ' is' : 's are'} missing from some masters and vary only between the masters that have ${sparse === 1 ? 'it' : 'them'}.`);
  if (skip.size) notes.add(`${[...skip].filter((n) => font.glyphs[n]).length} glyph${skip.size === 1 ? ' is' : 's are'} left out as public.skipExportGlyphs asks.`);
  notes.add('Overlapping paths are kept, as fontmake does for variable fonts: each master is interpolated as drawn.');
  notes.add('Curves are converted to quadratics within 0.001 em with the same number of points in every master, and the font carries no hinting.');
  if (source) notes.add('features.fea comes from the default master, as fontmake takes it; its positions vary only where it writes variable values, (wght=400:10 wght=700:20).');

  if (!postNamesFit(glyphs)) notes.add(postNamesNote(customNameCount(glyphs)));
  const bytes = writeSfnt(tables, 'ttf');
  const familyName = font.familyName ?? info.familyName;
  return {
    font: {
      fileName: `${postscriptName(familyName)}${slant ? `-${postscriptName(suffix)}` : ''}-VF.ttf`, bytes, styleName: slant ? slant.recipe.styleName : def.name, glyphs: glyphs.length, kernPairs: kern.n,
      axes: fAxes.map(({ tag, min, default: d, max }) => ({ tag, min, default: d, max })),
      instances: instances.map((i) => i.styleName),
    },
    notes: [...notes],
  };
}

/** public.fontInfo keys that name the target itself rather than a font info field resolveInfo reads. */
const TARGET_INFO = ['familyName', 'styleName', 'postscriptFontName', 'styleMapFamilyName', 'styleMapStyleName'];
/** public.fontInfo keys that name one style or set its slant, which the derived italic does not take from the upright's font info (its slant is its recipe's). */
const STYLE_INFO = ['italicAngle', 'postscriptSlantAngle', 'openTypeHheaCaretSlopeRise', 'openTypeHheaCaretSlopeRun', 'openTypeHheaCaretOffset', 'styleName', 'styleMapStyleName', 'postscriptFontName', 'postscriptFullName', 'openTypeNamePreferredSubfamilyName', 'openTypeNameWWSSubfamilyName', 'openTypeNameCompatibleFullName', 'openTypeNameUniqueID', 'postscriptUniqueID'];
/** public.fontInfo keys Stemma keeps as master metrics. */
const METRIC_INFO = ['ascender', 'descender', 'xHeight', 'capHeight'];

/**
 * The public.fontInfo dictionary in a <lib> element's text (a designspace's root <lib>, or a <variable-font>'s),
 * as fontTools 4.69.1 designspaceLib reads it: { info } (null when there is none), or { problem } when the lib is not a plist dict.
 * @param {string | null | undefined} libXML
 * @returns {{ info: Record<string, any> | null, problem?: string }}
 */
export function libFontInfo(libXML) {
  if (!libXML) return { info: null };
  try {
    const lib = parseXML(libXML);
    const dict = firstElement(lib, 'dict');
    const v = dict ? fromElement(dict) : {};
    const info = v['public.fontInfo'];
    if (info == null) return { info: null };
    if (typeof info !== 'object' || Array.isArray(info)) return { info: null, problem: 'its public.fontInfo is not a dictionary' };
    const bad = Object.keys(info).find((k) => validate(null, info[k]).length);
    if (bad) return { info: null, problem: `the ${bad} in its public.fontInfo is not a number a font can hold` };
    return { info };
  } catch (err) {
    return { info: null, problem: `its <lib> could not be read (${String(/** @type {any} */ (err)?.message ?? err)})` };
  }
}

/** The designspace root <lib>'s public.fontInfo, which every variable font the designspace describes starts from (fontTools split.py splitVariableFonts). */
export function variableFontInfo(font) {
  const raw = (font.designspace?.extra ?? []).find((x) => /^\s*<lib[\s>]/.test(x));
  return libFontInfo(raw);
}

const ELIDABLE = new Set(['regular', 'normal']);
// Words that can only name a weight or a width: the Google Fonts axis registry's names (googlefonts/axisregistry,
// weight.textproto and width.textproto, main, checked 12 December 2026) and their common spellings in Glyphs.
const WEIGHT_WORD = /^(thin|hairline|(extra|ultra)?light|book|regular|medium|(semi|demi)bold|bold|(extra|ultra)bold|heavy|black|(extra|ultra)black)$/i;
const WIDTH_WORD = /^((super|ultra|extra|semi)?(condensed|expanded|extended)|compressed|narrow|wide|normal)$/i;
/**
 * STAT format 1 axis values for the design axes, named from the upright named instances (no designspace
 * labels are read yet). For each axis, the instances are grouped by their value on it; a value's name is
 * the words every name in its group shares that belong to that axis. A word belongs to an axis when every
 * instance whose name has it sits at one value of that axis, and, when it could belong to more than one,
 * when it is a weight word (wght) or a width word (wdth); otherwise it names nothing. So "Bold SemiCondensed"
 * gives Bold on wght and SemiCondensed on wdth. The axis default is always
 * named, Regular (Normal on wdth) when no word names it; another value with no words is left out, with a note. Regular and Normal are elidable; wght 400 links to 700
 * when the instances have both, as gftools writes.
 * @param {{ tag: string, default: number }[]} axes
 * @param {{ upright: string, coords: number[] }[]} instances
 */
export function statValuesFromInstances(axes, instances) {
  const values = [], notes = [];
  const MODIFIER = /^(super|ultra|extra|semi|demi)$/i;
  const original = new Map();
  // A name's words, lowercased and each once; a modifier joins the word after it when together they name a
  // weight or width ("Extra Light" is one word, ExtraLight, written as the name had it).
  const wordsOf = (name) => {
    const t = String(name ?? '').trim().split(/\s+/).filter(Boolean), out = [];
    for (let k = 0; k < t.length; k++) {
      const joined = k + 1 < t.length && MODIFIER.test(t[k]) ? t[k] + t[k + 1] : null;
      const [key, shown] = joined && (WEIGHT_WORD.test(joined) || WIDTH_WORD.test(joined)) ? [joined.toLowerCase(), `${t[k]} ${t[++k]}`] : [t[k].toLowerCase(), t[k]];
      if (!out.includes(key)) out.push(key);
      if (!original.has(key)) original.set(key, shown);
    }
    return out;
  };
  const words = instances.map((i) => wordsOf(i.upright));
  // The axes on which every instance with the word sits at one value.
  const steady = (w) => axes.map((_, k) => new Set(instances.filter((_, j) => words[j].includes(w)).map((i) => i.coords[k])).size === 1);
  const owner = (w) => {
    const ks = steady(w).flatMap((ok, k) => (ok ? [k] : []));
    if (ks.length === 1) return ks[0];
    const tag = WEIGHT_WORD.test(w) ? 'wght' : WIDTH_WORD.test(w) ? 'wdth' : null;
    if (tag) return ks.find((k) => axes[k].tag === tag) ?? -1;
    // Otherwise the one axis on which the word sits off the default ("Display" alone at opsz 72).
    const off = ks.filter((k) => instances.find((_, j) => words[j].includes(w)).coords[k] !== axes[k].default);
    return off.length === 1 ? off[0] : -1;
  };
  axes.forEach((a, k) => {
    // Every instance's value, and the default even with no instance there, so the elidable Regular is named.
    const at = [...new Set([a.default, ...instances.map((i) => i.coords[k])])].sort((x, y) => x - y);
    const named = [];
    for (const v of at) {
      const group = words.filter((_, j) => instances[j].coords[k] === v);
      let name = (group[0] ?? []).filter((w) => group.every((g) => g.includes(w)) && owner(w) === k).map((w) => original.get(w)).join(' ');
      if (!name && v === a.default) name = a.tag === 'wdth' ? 'Normal' : 'Regular';
      if (!name) { notes.push(`STAT has no name for ${a.tag} ${v}: no word in the names of its instances belongs to that axis, so that value is left out.`); continue; }
      named.push({ axisIndex: k, value: v, name, flags: ELIDABLE.has(name.toLowerCase()) ? 2 : 0 });
    }
    // wght 400 links to 700 (bold) when both are named, as gftools writes.
    const has700 = named.some((n) => n.value === 700);
    for (const n of named) values.push(a.tag === 'wght' && n.value === 400 && has700 ? { ...n, linkedValue: 700 } : n);
  });
  return { values, notes };
}
