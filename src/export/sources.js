// What each exported font is built from: one target per master and one per
// designspace instance, each resolved to plain layers (treatments drawn in),
// vertical metrics, font info and kerning.
//
//   exportTargets(font)                 -> [{ kind, id, familyName, styleName, location, userLocation, ... }]
//   resolveExportTarget(font, target, tree, srcDir) -> { layers: { [glyph]: layer }, metrics, info, kerning: Map('L R' -> value), problems }
//
// Axes and instances are read by src/formats/designspace.js and glyphs are
// blended by src/core/interpolate.js, so the agent and the workers draw a
// location the way export builds it.

import { parseXML, firstElement } from '../formats/xml.js';
import { parsePlist, num } from '../formats/plist.js';
import { join, dirname, toText } from '../formats/filePaths.js';
import { defaultMasterOf } from '../core/model.js';
import { parseFea, FeaError } from '../formats/fea.js';
import { designAxes, readInstances, mapToUser, readRules, ruleSwapsAt } from '../formats/designspace.js';
import { glyphAt, mastersAt } from '../core/interpolate.js';
import { liveLayer, treatmentEnv, sourceGlyphRefs } from '../treatments/index.js';
import { drawOutSmart } from '../core/smart.js';
import { pathArea, masterOfTarget } from '../core/model.js';
import { flattenKerning } from '../core/kerning.js';

export { flattenKerning };

/** Every font an export can build: the masters, then the instances. leftOut: the instances with no place; unread: those Stemma keeps only as written. */
export function exportTargets(font) {
  const axes = designAxes(font);
  const masters = font.masters.map((m) => ({
    kind: 'master', id: m.id, familyName: m.ufo?.fontinfo?.familyName ?? font.familyName, styleName: m.name,
    styleMapFamilyName: m.ufo?.fontinfo?.styleMapFamilyName, styleMapStyleName: m.ufo?.fontinfo?.styleMapStyleName,
    postscriptFontName: m.ufo?.fontinfo?.postscriptFontName,
    location: { ...Object.fromEntries(axes.map((a) => [a.tag, a.default])), ...(m.location ?? {}) },
    userLocation: Object.fromEntries(axes.map((a) => [a.tag, mapToUser(a, m.location?.[a.tag] ?? a.default)])),
  }));
  const read = readInstances(font, axes);
  let { problems } = read;
  // An instance whose place is no number is nowhere to draw. One of Infinity was also said to be drawn at the axis's end, which it is not.
  const leftOut = read.instances.filter((t) => t.noPlace).map((t) => ({ ...t, problem: t.noPlace.problem }));
  if (leftOut.length) problems = [...problems.filter((p) => !leftOut.some((t) => t.noPlace.said === p)), ...leftOut.map((t) => t.problem)];
  return { axes, targets: [...masters, ...read.instances.filter((t) => !t.noPlace)], problems, leftOut, unread: read.unread };
}

// ---------------------------------------------------------------- kerning

/**
 * One master's kerning as glyph pairs: from the model when the master holds it, else from its UFO on disk.
 * Kept per master object and tree, since every instance of an export blends the same masters' kerning
 * (issue #190). The model is immutable, so an edited master is a new object and is flattened again.
 */
const kerningCache = new WeakMap();
function masterKerning(m, tree, srcDir) {
  const byTree = kerningCache.get(m) ?? new Map();
  kerningCache.set(m, byTree);
  const key = tree ?? byTree;
  if (!byTree.has(key) || byTree.get(key).srcDir !== srcDir) byTree.set(key, { srcDir, pairs: flatKerning(m, tree, srcDir) });
  return byTree.get(key).pairs;
}
function flatKerning(m, tree, srcDir) {
  if (m.kerning || m.groups) return flattenKerning(m.kerning ?? {}, m.groups ?? {});
  if (!tree || !m.ufo?.dir) return new Map();
  const read = (f) => { const t = toText(tree.get(join(srcDir, m.ufo.dir, f))); return t ? parsePlist(t) : null; };
  return flattenKerning(read('kerning.plist') ?? {}, read('groups.plist') ?? {});
}

/** The default master's features.fea as text, or null when there is none (or no tree to read it from). */
export function featuresText(font, tree, srcDir = '') {
  return featuresSource(font, tree, srcDir)?.text ?? null;
}

/**
 * The default master's features.fea, as fontmake compiles it for every font of a family: its text,
 * its path, and a reader for include(). An included path is read relative to the folder that holds
 * the UFO, then to the UFO itself, as ufo2ft 3.11.0 does (featureCompiler.parseLayoutFeatures,
 * read 12 December 2026); an absolute path is read from the tree's root. Null with no file.
 * @param {any} font
 * @param {Map<string, any> | null} tree
 * @param {string} [srcDir]
 * @returns {{ text: string, file: string, include: (path: string) => { text: string, file: string } | null } | null}
 */
export function featuresSource(font, tree, srcDir = '') {
  const def = defaultMasterOf(font);
  if (!tree || !def?.ufo?.dir) return null;
  const ufo = join(srcDir, def.ufo.dir);
  const file = join(ufo, 'features.fea');
  const text = toText(tree.get(file));
  if (text == null) return null;
  const include = (path) => {
    for (const p of path.startsWith('/') ? [path.slice(1)] : [join(dirname(ufo), path), join(ufo, path)]) {
      const t = toText(tree.get(p));
      if (t != null) return { text: t, file: p };
    }
    return null;
  };
  return { text, file, include };
}

/**
 * features.fea read once for syntax before any font is built (issue #239): a mistake in it fails
 * every target the same way, so the export reports it at once instead of after building each
 * outline. Returns the error message, or null when the file parses (or there is none). Problems
 * that depend on the glyphs of one target (a glyph left out of it) still come from the build.
 * @param {any} font @param {any} tree @param {string} [srcDir]
 * @returns {string | null}
 */
export function featureSyntaxProblem(font, tree, srcDir = '') {
  const source = featuresSource(font, tree, srcDir);
  if (!source) return null;
  try {
    parseFea(source.text, { glyphs: new Set(Object.keys(font.glyphs ?? {})), file: source.file, include: source.include });
    return null;
  } catch (err) {
    if (err instanceof FeaError) return err.message;
    throw err;
  }
}

/**
 * Glyphs left out of binaries: public.skipExportGlyphs from the designspace
 * <lib>, as fontmake reads it when it builds from a designspace, else from the
 * default master's UFO lib. Source glyphs of corner and head components are always left out.
 */
export function skipExportGlyphs(font) {
  // A corner or head component's source glyph is a drawing tool, not a letter: it is never exported.
  const profiles = sourceGlyphRefs(font);
  const names = Object.values(font.glyphs ?? {}).filter((g) => profiles.has(g.id) || profiles.has(g.name)).map((g) => g.name);
  return new Set([...listedSkips(font), ...names]);
}

function listedSkips(font) {
  for (const xml of font.designspace?.extra ?? []) {
    if (!/^\s*<lib[\s>]/.test(xml)) continue;
    const dict = firstElement(parseXML(xml), 'dict');
    if (!dict) continue;
    const lib = parsePlist(`<plist version="1.0">${xml.slice(xml.indexOf('<dict'), xml.lastIndexOf('</lib>'))}</plist>`);
    if (Array.isArray(lib?.['public.skipExportGlyphs'])) return new Set(lib['public.skipExportGlyphs']);
  }
  return new Set(defaultMasterOf(font).ufo?.lib?.['public.skipExportGlyphs'] ?? []);
}

// ---------------------------------------------------------------- layers

const INFO_NUMBERS = ['italicAngle', 'postscriptUnderlinePosition', 'postscriptUnderlineThickness', 'openTypeOS2TypoAscender', 'openTypeOS2TypoDescender', 'openTypeOS2TypoLineGap', 'openTypeOS2WinAscent', 'openTypeOS2WinDescent', 'openTypeHheaAscender', 'openTypeHheaDescender', 'openTypeHheaLineGap', 'openTypeOS2StrikeoutPosition', 'openTypeOS2StrikeoutSize'];
const METRICS = ['ascender', 'descender', 'xHeight', 'capHeight'];
/** The font info ufo2ft's instantiator copies from the default source to an instance (UFO_INFO_ATTRIBUTES_TO_COPY_TO_INSTANCES, ufo2ft 3.11.0, read 13 December 2026). */
const COPIED_INFO = new Set(['copyright', 'familyName', 'note', 'openTypeGaspRangeRecords', 'openTypeHeadCreated', 'openTypeHeadFlags', 'openTypeNameDescription', 'openTypeNameDesigner', 'openTypeNameDesignerURL', 'openTypeNameLicense', 'openTypeNameLicenseURL', 'openTypeNameManufacturer', 'openTypeNameManufacturerURL', 'openTypeNameRecords', 'openTypeNameSampleText', 'openTypeNameVersion', 'openTypeOS2CodePageRanges', 'openTypeOS2FamilyClass', 'openTypeOS2Panose', 'openTypeOS2Selection', 'openTypeOS2Type', 'openTypeOS2UnicodeRanges', 'openTypeOS2VendorID', 'postscriptDefaultCharacter', 'postscriptForceBold', 'postscriptIsFixedPitch', 'postscriptWindowsCharacterSet', 'trademark', 'versionMajor', 'versionMinor', 'woffMajorVersion', 'woffMetadataCopyright', 'woffMetadataCredits', 'woffMetadataDescription', 'woffMetadataExtensions', 'woffMetadataLicense', 'woffMetadataLicensee', 'woffMetadataTrademark', 'woffMetadataVendor', 'woffMinorVersion']);

/**
 * A layer with its live treatments drawn in, as every export target draws it (the binary, and .glyphs).
 * A treatment that could not be drawn (its target is gone) is added to `skipped`, so export can name it. `target` is
 * the layer's: a master id, or 'm1~i1' for an intermediate layer, which is drawn as the session draws it.
 */
export function treatedLayer(font, layer, target, skipped = null, glyph = layer.glyph) {
  if (!layer.treatments?.length) return layer;
  const r = liveLayer(layer, treatmentEnv(font, target));
  const masterId = masterOfTarget(target);
  const master = font.masters.find((m) => m.id === masterId)?.name ?? masterId;
  for (const s of r.skipped) skipped?.push({ glyph, master, id: s.id, target: s.target, reason: s.reason, ...(s.ambiguous ? { ambiguous: true } : {}) });
  return r.layer;
}

/** A layer as the font binary draws it: live treatments drawn in, then smart placements drawn out at their values. */
function drawn(font, layer, target, skipped = null, glyph = layer.glyph) {
  return drawOutSmart(font, { ...treatedLayer(font, layer, target, skipped, glyph), masterId: masterOfTarget(target) });
}

/**
 * The error, or the notes, for live treatments a target could not draw. By default
 * the target is not built; omitSkipped builds it without them and names each one.
 */
export function skippedTreatments(label, skipped, { omitSkipped = false } = {}) {
  if (!skipped?.length) return [];
  const list = skipped.map((s) => `${s.glyph} ${s.id} at ${s.target} in ${s.master}${s.ambiguous ? ' (its crossing is ambiguous)' : ''}`);
  const why = skipped.every((s) => s.ambiguous) ? 'its crossing is ambiguous' : skipped.some((s) => s.ambiguous) ? 'its target is gone or ambiguous' : 'its target is gone';
  if (omitSkipped) return list.map((x) => `Omitted live treatment (${why}): ${x}. The project keeps it.`);
  const lead = why === 'its target is gone' ? 'the target is gone' : why.replace(/^its/, 'the');
  throw new Error(`${label}: ${skipped.length} live treatment${skipped.length === 1 ? '' : 's'} cannot be drawn because ${lead}: ${list.slice(0, 5).join(', ')}${list.length > 5 ? ' ...' : ''}. Undo the edit that changed it, attach it again, move or remove the treatment, or export with --omit-skipped to build without it. The project can still be saved.`);
}

/** These glyphs and every glyph they place at any depth, in the layers of a resolved target. One with no layer there is among them. @param {Record<string, any>} layers @param {Iterable<string>} names @returns {Set<string>} */
export function withBases(layers, names) {
  const all = new Set(names);
  for (const name of all) for (const c of layers[name]?.components ?? []) all.add(c.base); // a set also hands out what is added while it is read
  return all;
}

/**
 * Refuse a resolved target by name when a glyph it needs could not be placed there (kind noModel, src/core/interpolate.js).
 * names: the glyphs needed; every glyph when left out. any: also for another reason, such as masters that do not match, for a drawing that would lack the glyph unsaid.
 * @param {{ problems: { glyph: string, problem: string, kind?: string }[] }} resolved @param {string} label @param {Iterable<string>} [names] @param {{ any?: boolean }} [opts]
 */
export function refuseUnplaced(resolved, label, names, { any = false } = {}) {
  const needed = names && new Set(names);
  const found = resolved.problems.filter((p) => (any || p.kind === 'noModel') && (!needed || needed.has(p.glyph)));
  const seen = new Set(), bad = found.filter((p) => !seen.has(p.glyph) && seen.add(p.glyph)); // the first of each glyph
  if (bad.length) throw new Error(`${label}: ${bad.length === 1 ? 'a glyph' : `${bad.length} glyphs`} cannot be drawn between the masters: ${[...new Set(bad.slice(0, 5).map((p) => (p.kind === 'noModel' ? p.problem : `${p.glyph}: ${p.problem}`)))].join('. ')}${bad.length > 5 ? ' ...' : ''}`);
}

/** Below this many square units a blended contour has collapsed (a point or a line). */
const COLLAPSED = 1;

/**
 * Closed contours whose every source has area but whose blend has none, as when
 * the masters start a contour at different corners and opposite corners meet: a
 * reason for each (blocks the target). `hints` gets contours that kept less than three
 * quarters of the area their sources predict (a review hint only, never a block).
 */
function collapsedContours(sources, blended, weights, hints, glyph) {
  const reasons = [];
  blended.paths.forEach((p, i) => {
    if (!p.closed || p.points.filter((q) => q.kind === 'node').length < 3) return;
    const areas = sources.map((l) => Math.abs(pathArea(l.paths[i])));
    if (areas.some((a) => a < COLLAPSED)) return;
    const area = Math.abs(pathArea(p));
    const expected = Math.abs(areas.reduce((s, a, k) => s + weights[k] * a, 0));
    if (area < COLLAPSED) {
      reasons.push(`path ${p.id} collapses to no area here although every source has area (${areas.map((a) => Math.round(a)).join(', ')}); the masters probably start it at different points`);
    } else if (hints && area < 0.75 * expected) {
      hints.push(`${glyph}: path ${p.id} keeps ${Math.round(area)} of the ${Math.round(expected)} square units its sources predict; check that the masters start it at the same point.`);
    }
  });
  return reasons;
}

/**
 * The font info a target's names come from, without building it: a master's own over the default
 * master's; an instance's, only what ufo2ft's instantiator copies from the default master (names are its
 * own, see resolveExportTarget); a derived italic's, its source's.
 * @param {any} font @param {any} target
 * @returns {Record<string, any>}
 */
export function targetNameInfo(font, target) {
  if (target.kind === 'derived') return targetNameInfo(font, target.source);
  const def = defaultMasterOf(font);
  if (target.kind === 'master') {
    const m = font.masters.find((x) => x.id === target.id);
    return { ...(def.ufo?.fontinfo ?? {}), ...(m?.ufo?.fontinfo ?? {}) };
  }
  return Object.fromEntries(Object.entries(def.ufo?.fontinfo ?? {}).filter(([k]) => COPIED_INFO.has(k)));
}

/**
 * The file name stem fontmake gives a static instance: the stem of its designspace `filename`
 * (fontmake 3.12.2 font_project._output_path, `Path(filename).stem`, read 13 December 2026), so
 * `instances/Fraunces-Thin.ufo` names `Fraunces-Thin.ttf`. Only the last path part counts, split at
 * / or \\, so the value never picks a folder. A stem with characters a file name cannot carry on
 * macOS or Windows is refused rather than rewritten. null when the target has no filename (or it
 * leaves nothing): the file is then named after the PostScript name.
 * @param {any} target
 * @returns {{ stem: string } | { problem: string } | null}
 */
export function fileStemOf(target) {
  if (target.kind !== 'instance' || target.fileName == null) return null;
  const base = String(target.fileName).split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  if (!stem.trim()) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f:*?"<>|]/.test(stem) || /[. ]$/.test(stem) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) {
    return { problem: `its designspace filename "${target.fileName}" gives the file name "${stem}", which macOS or Windows cannot store; change the instance's filename` };
  }
  return { stem };
}

/** The font with the masters that draw a glyph, as it varies between those alone; the font itself where all do, or the default master does not. @param {any} font @param {string} name */
function withMastersOf(font, name) {
  const masters = font.masters.filter((/** @type {any} */ m) => font.glyphs[name].layers?.[m.id]);
  return masters.length === font.masters.length || !masters.includes(defaultMasterOf(font)) ? font : { ...font, masters };
}

/** A glyph at a place, blended between the masters that draw it; null where that cannot be. @param {any} font @param {string} name @param {Record<string, number>} location @param {any[]} axes @param {any} draw @returns {any} */
export function blendedBetween(font, name, location, axes, draw) {
  const some = withMastersOf(font, name);
  return glyphAt(some, name, location, { axes, used: mastersAt(some, location, axes), draw }).layer ?? null;
}

/**
 * The glyphs that a master has no drawing of, as they vary there between the masters that have one: a composite drawn out of its
 * components has a place wherever one of those is drawn, and needs the others there too.
 * @param {any} font @param {string} id the master @param {any[]} axes @returns {Record<string, any>}
 */
export function glyphsWithout(font, id, axes) {
  const location = font.masters.find((/** @type {any} */ m) => m.id === id).location ?? {};
  return Object.fromEntries(Object.entries(font.glyphs).flatMap(([name, g]) => {
    if (!g.layers || g.layers[id]) return [];
    const layer = blendedBetween(font, name, location, axes, (/** @type {any} */ l, /** @type {string} */ mid, /** @type {string} */ at) => drawn(font, l, at ?? mid, [], name));
    return layer ? [[name, layer]] : [];
  }));
}

/**
 * The layers, metrics, info and kerning of one target. Layers carry no
 * treatments (they are drawn in) and masterId 'export'.
 * sparse: the place of an intermediate layer, as a source of a variable font and not an instance: the glyphs keep their own
 * drawings, since the rules swap them in the font itself, and one that some masters lack is blended from those that have it.
 */
export function resolveExportTarget(font, target, { tree = null, srcDir = '', axes = designAxes(font), sparse = false } = {}) {
  const problems = [];
  const def = defaultMasterOf(font);
  if (target.kind === 'master') {
    const m = font.masters.find((x) => x.id === target.id);
    const layers = {}, skipped = [];
    for (const [name, g] of Object.entries(font.glyphs)) {
      const l = g.layers[m.id];
      if (l) layers[name] = { ...drawn(font, l, m.id, skipped, name), masterId: 'export' };
    }
    const info = targetNameInfo(font, target);
    return { layers, metrics: { ...m.metrics }, info, kerning: masterKerning(m, tree, srcDir), problems, skipped };
  }

  const used = mastersAt(font, target.location, axes);
  const weights = used.map((u) => u.w);
  const layers = {}, skipped = [], hints = [];
  for (const name of Object.keys(font.glyphs)) {
    const sources = [], some = sparse ? withMastersOf(font, name) : font;
    const r = glyphAt(some, name, target.location, { axes, used: some === font ? used : mastersAt(some, target.location, axes), draw: (l, mid, at) => { const d = drawn(font, l, at ?? mid, skipped, name); sources.push(d); return d; } });
    if (r.problem) { problems.push({ glyph: name, problem: r.problem, ...(r.kind ? { kind: r.kind } : {}) }); continue; }
    const collapsed = collapsedContours(sources, r.layer, r.sources.map((x) => x.w), hints, name);
    if (collapsed.length) problems.push({ glyph: name, problem: collapsed.join('; '), collapse: true });
    else layers[name] = r.layer;
  }
  const metrics = {};
  for (const k of METRICS) {
    const vals = used.map(({ m }) => m.metrics?.[k]);
    if (vals.every((v) => v != null)) metrics[k] = vals.reduce((s, v, i) => s + weights[i] * v, 0);
  }
  // An instance takes from the default master only the info ufo2ft's instantiator copies, and numbers
  // (interpolated below, or kept as the closest guess); names such as the default master's preferred
  // subfamily or full name are its own, so they would name every instance after the default master.
  const info = Object.fromEntries(Object.entries(def.ufo?.fontinfo ?? {}).filter(([k, v]) => COPIED_INFO.has(k) || typeof v === 'number' || (Array.isArray(v) && v.every((x) => typeof x === 'number'))));
  for (const k of INFO_NUMBERS) {
    const vals = used.map(({ m }) => num(m.ufo?.fontinfo?.[k] ?? def.ufo?.fontinfo?.[k]));
    if (vals.every((v) => typeof v === 'number')) info[k] = vals.reduce((s, v, i) => s + weights[i] * v, 0);
  }
  const kerning = new Map();
  used.forEach(({ m }, i) => {
    for (const [k, v] of masterKerning(m, tree, srcDir)) kerning.set(k, (kerning.get(k) ?? 0) + weights[i] * v);
  });
  if (sparse) return { layers, metrics, info, kerning, problems, skipped, hints };
  // Designspace rules swap glyphs at the instance's location, as fontmake's instantiator does.
  const swaps = ruleSwapsAt(readRules(font, axes).rules, target.location, new Set(Object.keys(layers)));
  const swapped = swaps.length ? swapRuleGlyphs(layers, kerning, swaps) : { layers, kerning, missing: [] };
  const kept = dropUnusedBrackets(swapped.layers, swapped.kerning, featuresText(font, tree, srcDir) ?? '');
  for (const m of swapped.missing) problems.push({ glyph: m, problem: `a designspace rule swaps ${m}, which this font does not have` });
  return { layers: kept.layers, metrics, info, kerning: kept.kerning, problems, skipped, hints, swaps: swaps.filter(([a, b]) => a !== b && !swapped.missing.includes(b)), weights: Object.fromEntries(used.map(({ m }, i) => [m.name, weights[i]])) };
}

/**
 * Rule swaps on an instance's layers, as ufo2ft's instantiator swap_glyph_names makes them (ufo2ft
 * 3.11.0, read 12 December 2026): outlines, components, advance width and anchors change places;
 * every component that places one of the two now places the other, so composites keep their look;
 * kerning follows the drawings (kerning here is already flat, so group membership is covered);
 * Unicode stays with the names. A swap naming a glyph the instance lacks is listed in missing.
 * @param {Record<string, any>} layers
 * @param {Map<string, number>} kerning
 * @param {string[][]} swaps
 */
export function swapRuleGlyphs(layers, kerning, swaps) {
  // The swaps are applied in order, as the instantiator does, but composed first into one renaming,
  // so the layers and the kerning are each walked once (issue #190: Work Sans spent 12 s here).
  // After swaps s1..sk, the drawing at x is the one at P(x) = s1(s2(...sk(x))) before them, and a
  // component or a kerning pair naming r names Q(r) = sk(...s1(r)) after them; Q undoes P.
  const missing = [];
  const done = [];
  for (const [a, b] of swaps) {
    if (a === b) continue;
    if (!layers[b]) { missing.push(b); continue; }
    done.push([a, b]);
  }
  if (!done.length) return { layers, kerning, missing };
  const swap = (n, [a, b]) => (n === a ? b : n === b ? a : n);
  const touched = new Set(done.flat());
  const P = (n) => (touched.has(n) ? done.reduceRight(swap, n) : n);
  const Q = (n) => (touched.has(n) ? done.reduce(swap, n) : n);
  const drawing = (l) => ({ paths: l.paths, components: l.components, width: l.width, anchors: l.anchors });
  const out = { ...layers };
  for (const n of touched) out[n] = { ...layers[n], ...drawing(layers[P(n)]) };
  for (const [name, l] of Object.entries(out)) {
    if (!(l.components ?? []).some((c) => touched.has(c.base))) continue;
    out[name] = { ...l, components: l.components.map((c) => (touched.has(c.base) ? { ...c, base: Q(c.base) } : c)) };
  }
  const kern = new Map();
  for (const [k, v] of kerning) {
    const sp = k.indexOf(' ');
    const l = k.slice(0, sp), r = k.slice(sp + 1);
    kern.set(touched.has(l) || touched.has(r) ? `${Q(l)} ${Q(r)}` : k, v);
  }
  return { layers: out, kerning: kern, missing };
}

/** Glyphs glyphsLib makes from bracket layers: <glyph>.BRACKET.<box> (builder/constants.py BRACKET_GLYPH_RE). */
export const BRACKET_GLYPH_RE = /^(.+)\.BRACKET\.(.*)$/;

/**
 * A static instance keeps only the bracket glyphs it still uses, as glyphsLib's
 * remove_unused_bracket_glyphs (6.17.2, read 12 December 2026) does for fontmake's instances of a
 * Glyphs source: the rules have swapped in the ones for this location, and a static font has no
 * feature variations to reach the rest. One that a kept glyph's component or the features name stays.
 * @param {Record<string, any>} layers
 * @param {Map<string, number>} kerning
 * @param {string} features
 * @returns {{ layers: Record<string, any>, kerning: Map<string, number>, removed: string[] }}
 */
export function dropUnusedBrackets(layers, kerning, features) {
  const brackets = new Set(Object.keys(layers).filter((n) => BRACKET_GLYPH_RE.test(n)));
  if (!brackets.size) return { layers, kerning, removed: [] };
  const used = new Set([...brackets].filter((n) => features.includes(n)));
  const todo = [...Object.keys(layers).filter((n) => !brackets.has(n)), ...used];
  while (todo.length) {
    for (const c of layers[todo.pop()]?.components ?? []) {
      if (brackets.has(c.base) && !used.has(c.base)) { used.add(c.base); todo.push(c.base); }
    }
  }
  const removed = [...brackets].filter((n) => !used.has(n));
  if (!removed.length) return { layers, kerning, removed };
  const gone = new Set(removed);
  const out = Object.fromEntries(Object.entries(layers).filter(([n]) => !gone.has(n)));
  const kern = new Map([...kerning].filter(([k]) => !k.split(' ').some((n) => gone.has(n))));
  return { layers: out, kerning: kern, removed };
}

/** One line naming a target, for choosing between targets: "m-bold (master Bold, wght 700)". */
function describeTarget(t) {
  const where = Object.entries(t.userLocation ?? {}).map(([tag, v]) => `${tag} ${v}`).join(', ');
  return `${t.id} (${t.kind} ${t.styleName}${where ? `, ${where}` : ''})`;
}

/**
 * The targets an otf or ttf export builds. `only` picks one by id, or by style
 * name (any case) when exactly one target has it; a style name that two targets
 * share is refused with their ids, so the wrong font is never built. `masters`
 * keeps the masters only. leftOut: the instances with no place (exportTargets), so that naming one says why it is not there.
 */
export function selectTargets(targets, { only = null, masters = false, leftOut = /** @type {any[]} */ ([]) } = {}) {
  if (masters && !only) return targets.filter((t) => t.kind === 'master' || t.source?.kind === 'master');
  if (!only) { const twins = instanceTwins(targets); return targets.filter((t) => !twins.has(t.id)); }
  const byId = targets.filter((t) => t.id === String(only));
  if (byId.length) return byId;
  const byName = targets.filter((t) => t.styleName.toLowerCase() === String(only).toLowerCase());
  if (byName.length > 1) {
    throw new Error(`export: "${only}" names ${byName.length} fonts: ${byName.map(describeTarget).join('; ')}. Choose one by id, as in --only ${byName[0].id}.`);
  }
  const [lost] = byName.length ? [] : leftOutOf(leftOut, { only });
  if (lost) throw new Error(`export: ${lost.problem}`);
  if (!byName.length) throw new Error(`export: no master or instance named "${only}". Fonts: ${targets.map(describeTarget).join('; ')}`);
  return byName;
}

/** Which of the left out instances an export with these options would have built. @template {{ id?: string, styleName: string }} T @param {T[]} leftOut @param {{ only?: string | null, masters?: boolean }} options */
export const leftOutOf = (leftOut, { only = null, masters = false }) => leftOut.filter((t) => (only ? t.id === String(only) || t.styleName.toLowerCase() === String(only).toLowerCase() : !masters));

/**
 * Masters whose font an instance would overwrite: the same file name (family and style, or PostScript
 * name; any case). Map of master id -> that instance's id. Usually the instance sits on the master (a
 * designspace that lists an instance on each master, as Intel One Mono's does); in a Glyphs family the
 * master is often named after the instance near it but sits elsewhere (Atkinson Hyperlegible Next's
 * "Bold" master is at 158, its Bold instance at 146). Either way a build of every target builds the
 * instance only, as fontmake -i and Glyphs' own export do; --masters or --only <master id> still reach the master.
 */
export function instanceTwins(targets) {
  // The name the font file takes: an instance with a family or PostScript name of its own is a different font.
  const psKey = (t) => String(t.postscriptFontName ?? `${t.familyName ?? ''}-${t.styleName}`).replace(/\s/g, '').toLowerCase();
  // An instance's file may be named by its designspace filename instead (fileStemOf).
  const fileKey = (t) => { const f = fileStemOf(t); return f && 'stem' in f ? f.stem.toLowerCase() : psKey(t); };
  const twins = new Map();
  const instances = targets.filter((t) => t.kind === 'instance');
  for (const m of targets.filter((t) => t.kind === 'master')) {
    const twin = instances.find((i) => psKey(i) === psKey(m) || fileKey(i) === psKey(m));
    if (twin) twins.set(m.id, twin.id);
  }
  return twins;
}

/**
 * File names that clash once case is folded (as on macOS and Windows disks and in
 * most zip tools): [{ fileName, targets: [styleName...] }]. Empty when every name is distinct.
 */
export function fileNameClashes(built) {
  const by = new Map();
  for (const f of built) {
    const k = f.fileName.toLowerCase();
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(f);
  }
  return [...by.values()].filter((fs) => fs.length > 1).map((fs) => ({ fileName: fs[0].fileName, targets: fs.map((f) => f.target.id ?? f.target.styleName) }));
}
