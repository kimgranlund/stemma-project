// Build static OpenType fonts (CFF-flavoured .otf, TrueType .ttf) from a
// Stemma font: one per master and one per designspace instance.
//
//   const { fonts, notes, problems } = await compileFonts(font, { format: 'otf' | 'ttf', tree, srcDir, only, masters, keepOverlaps, now })
//   fonts: [{ fileName, bytes, target, glyphs }]
//
// Every table but CFF is written by src/export/tables.js, the CFF table by
// src/export/cffWrite.js. No export loads opentype.js; the proof reader
// (src/export/proof.js) does.

import { exportTargets, resolveExportTarget, refuseUnplaced, skipExportGlyphs, selectTargets, instanceTwins, fileNameClashes, skippedTreatments, featuresSource, featureSyntaxProblem, fileStemOf, targetNameInfo } from './sources.js';
import { staticScalars } from './feaScalars.js';
import { fontLayout } from './features.js';
import { designAxes, fitsAxis } from '../formats/designspace.js';
import { componentLoop, glyphOutline } from './outlines.js';
import { makeHead, makeHhea, makeHmtx, makeMaxp, makeOS2, makeCmap, makeName, makePost, postNamesFit, customNameCount, POST_NAMES_MAX, makeGlyfLoca, otRound } from './tables.js';
import { caltRule, caltFeatureText, feaDefinesCalt } from '../core/alternates.js';
import { featuresFromNamesOf, unicodesByName } from '../core/nameFeatures.js';
import { markAttachment } from './marks.js';
import { derivedTargets, shearLayers, swapLayers, italicAngleOf, STYLE_MAP, titleCase } from './derive.js';
import { checkInfoNumbers, checkInfoValues, infoList } from './infoLimits.js';
import { writeSfnt } from './sfnt.js';
import { autohintTarget } from './autohint.js';
import { cffFromGlyphs } from './cffWrite.js';
import { num } from '../formats/plist.js';
import { defaultMasterOf, unitsPerEmOf } from '../core/model.js';

const WIDTH_CLASSES = [[50, 1], [62.5, 2], [75, 3], [87.5, 4], [100, 5], [112.5, 6], [125, 7], [150, 8], [200, 9]];
function widthClassOf(wdth) {
  const v = Math.min(Math.max(wdth, 50), 200);
  for (let i = 1; i < WIDTH_CLASSES.length; i++) {
    const [x0, c0] = WIDTH_CLASSES[i - 1], [x1, c1] = WIDTH_CLASSES[i];
    if (v <= x1) return otRound(c0 + ((v - x0) / (x1 - x0)) * (c1 - c0));
  }
  return 9;
}

// Weight classes by style-name word (OpenType 1.9.1 OS/2 usWeightClass, checked 11 December 2026:
// https://learn.microsoft.com/en-us/typography/opentype/spec/os2#usweightclass). Compound words first,
// so "ExtraLight" is 200 and not Light's 300.
/** @type {Array<[RegExp, number]>} */
const WEIGHT_WORDS = [
  [/(extra|ultra)[\s-]*light/, 200], [/(semi|demi)[\s-]*bold/, 600], [/(extra|ultra)[\s-]*bold/, 800],
  [/hairline|thin/, 100], [/light/, 300], [/medium/, 500], [/bold/, 700], [/black|heavy/, 900],
];
export function weightClassFromName(styleName) {
  const s = String(styleName ?? '').toLowerCase();
  for (const [re, w] of WEIGHT_WORDS) if (re.test(s)) return w;
  return 400;
}

/**
 * Do unmapped wght values read as weight classes? All from 100 to 1000, and either the default
 * from 300 to 500 or every master on a hundred (Outfit: Thin 100, Medium 500, Black 900, default Thin).
 * @param {{ min: number, max: number, default: number }} a
 * @param {number[]} [masterValues]
 */
export function weightValuesAreClasses(a, masterValues = []) {
  return a.min >= 100 && a.max <= 1000 && ((a.default >= 300 && a.default <= 500) || (masterValues.length > 0 && masterValues.every((v) => v % 100 === 0)));
}

/**
 * Where usWeightClass comes from when a font's info does not set it. A wght axis with a <map>
 * gives user-space values, which are weight classes. Without a map, the design values are taken
 * as weight classes only if they look like them (weightValuesAreClasses). Otherwise (Glyphs'
 * stem-like master values, say 17 to 220) the style name decides. masterValues: the masters' wght.
 * @param {Array<{ tag: string, inner?: string, min: number, max: number, default: number }>} axes
 * @param {number[]} [masterValues]
 */
export function weightRule(axes, masterValues = []) {
  const a = axes.find((x) => x.tag === 'wght');
  if (!a) return { kind: 'none', note: null };
  if (/<map\s/.test(a.inner ?? '')) return { kind: 'map', note: 'OS/2 weight class is the user-space wght value of each font, through the axis map.' };
  const looks = weightValuesAreClasses(a, masterValues);
  if (looks) return { kind: 'values', note: `OS/2 weight class is the wght value of each font: the axis has no map, and its values (${a.min} to ${a.max}) read as weight classes.` };
  return { kind: 'names', note: `OS/2 weight class comes from each style name (Thin 100, Light 300, Regular 400, Bold 700, Black 900 and so on): the wght axis has no map, and its values (${a.min} to ${a.max}) are not weight classes. Add an axis map, or set the weight class in font info, to choose it.` };
}


/** PostScript name: printable ASCII without spaces or []{}()<>/%, at most 63 characters. */
export function postscriptName(s) {
  return s.normalize('NFKD').replace(/[^\x21-\x7e]|[[\](){}<>/%]/g, '').slice(0, 63);
}

/** A target's PostScript name, as resolveInfo makes it: its own, else the preferred family and subfamily. */
export function psNameOf(font, target, info) {
  const prefFamily = info.openTypeNamePreferredFamilyName ?? target.familyName ?? font.familyName ?? 'New Font';
  const prefSub = info.openTypeNamePreferredSubfamilyName ?? target.styleName ?? 'Regular';
  return target.postscriptFontName ?? postscriptName(`${prefFamily}-${prefSub}`);
}

/**
 * The file each target will be written as, before anything is built: the instance's designspace
 * filename stem (fileStemOf) or the PostScript name, with the format's extension; or the reason the
 * name is refused. Export proposals and the open check show these, so a clash is seen before accepting.
 * @param {any} font @param {any[]} targets @param {string} format
 * @returns {{ target: any, fileName?: string, problem?: string }[]}
 */
export function plannedFiles(font, targets, format) {
  return targets.map((target) => {
    const own = fileStemOf(target);
    if (own && 'problem' in own) return { target, problem: own.problem };
    return { target, fileName: `${own && 'stem' in own ? own.stem : psNameOf(font, target, targetNameInfo(font, target))}.${format}` };
  });
}

/** What a 16.16 number holds, as a message says it: the most is 2 ** 31 - 1 of its steps, and what rounds to that fits (fitsAxis). */
export const FIXED_RANGE = 'rounded to 1/65536, from -32768 to 32767.99998';

/**
 * Check the font info that head and post hold as 16.16: a number too large would wrap round to another one, so it is
 * refused. A version that is no number is written as 0, and the note says so. Only the info a font is written with.
 * @param {{ version: string, fontRevision: number, italicAngle: number }} info
 * @param {{ version?: string, angle?: string, before?: string }} [words] where the version and the angle come from, and what a refusal opens with
 * @returns {string[]} notes
 */
export function checkFixedInfo(info, { version = 'the font info', angle = 'the font info', before = '' } = {}) {
  const said = info.version.replace(/^Version /, 'version '), lost = Number.isNaN(info.fontRevision);
  const bad = !lost && !fitsAxis(info.fontRevision) ? `${said} in ${version}` : !fitsAxis(info.italicAngle) ? `italic angle ${info.italicAngle} in ${angle}` : null;
  if (bad) throw new Error(`${before}the ${bad} cannot be written: a font holds it ${FIXED_RANGE}. Change it in the file it comes from and open the font again.`);
  return lost ? [`The ${said} in ${version} is not a number a font can hold, so the font revision is written as 0.`] : [];
}

/** Font info resolved with ufo2ft's fallbacks (fontInfoData.py). */
export function resolveInfo(font, target, resolved) {
  const info = resolved.info;
  const v = (k, fallback) => { const x = num(info[k]); return x == null ? fallback : x; };
  const upm = unitsPerEmOf(font);
  const m = resolved.metrics;
  const ascender = m.ascender ?? otRound(upm * 0.8);
  const descender = m.descender ?? -otRound(upm * 0.2);
  const familyName = target.familyName ?? font.familyName ?? 'New Font';
  const styleName = target.styleName ?? 'Regular';
  const prefFamily = info.openTypeNamePreferredFamilyName ?? familyName;
  const prefSub = info.openTypeNamePreferredSubfamilyName ?? styleName;
  const styleMapStyle = (target.styleMapStyleName ?? (STYLE_MAP.includes(prefSub.trim().toLowerCase()) ? prefSub.trim().toLowerCase() : 'regular'));
  const styleMapFamily = target.styleMapFamilyName ?? (STYLE_MAP.includes(prefSub.trim().toLowerCase()) ? prefFamily : `${prefFamily} ${prefSub}`).trim();
  const typoLineGap = otRound(v('openTypeOS2TypoLineGap', Math.max(Math.trunc(upm * 1.2) - ascender + descender, 0)));
  const versionMajor = v('versionMajor', 0), versionMinor = v('versionMinor', 0);
  const psName = psNameOf(font, target, info);
  const version = `Version ${versionMajor}.${String(versionMinor).padStart(3, '0')}`;
  const vendorID = String(info.openTypeOS2VendorID ?? '    ').padEnd(4, ' ').slice(0, 4);
  const italicAngle = v('italicAngle', 0);
  const xHeight = m.xHeight ?? otRound(upm * 0.5);
  const underlineThickness = otRound(v('postscriptUnderlineThickness', upm * 0.05));
  const tan = (deg) => Math.tan((-deg * Math.PI) / 180);
  const subY = otRound(v('openTypeOS2SubscriptYOffset', upm * 0.075));
  const supY = otRound(v('openTypeOS2SuperscriptYOffset', upm * 0.35));
  const subX = otRound(v('openTypeOS2SubscriptXSize', upm * 0.65));
  const subYS = otRound(v('openTypeOS2SubscriptYSize', upm * 0.6));
  // Weight: the UFO's openTypeOS2WeightClass for a master, else by the rule weightRule() picked.
  const rule = resolved.weightRule ?? weightRule(designAxes(font), font.masters.map((m) => m.location?.wght).filter((v) => v != null));
  const wght = target.userLocation?.wght;
  const fromMaster = target.kind === 'master' || target.source?.kind === 'master';
  const weightClass = fromMaster && info.openTypeOS2WeightClass != null ? v('openTypeOS2WeightClass')
    : rule.kind !== 'names' && wght != null ? Math.max(1, Math.min(1000, otRound(wght)))
    : rule.kind === 'names' ? weightClassFromName(styleName)
    : v('openTypeOS2WeightClass', 400);
  // Width: the UFO's openTypeOS2WidthClass, else the user-space wdth mapped to the OS/2 classes
  // (ufo2ft instantiator width_class_from_wdth_value: piecewise linear over the class percentages, rounded).
  const wdth = target.userLocation?.wdth;
  const widthClass = fromMaster && info.openTypeOS2WidthClass != null ? v('openTypeOS2WidthClass')
    : wdth != null ? widthClassOf(wdth) : v('openTypeOS2WidthClass', 5);
  const bit = (list) => (list ?? []).reduce((s, b) => s | (1 << b), 0);
  const familyClass = infoList(info.openTypeOS2FamilyClass) ?? [0], unicodeRanges = infoList(info.openTypeOS2UnicodeRanges), codePageRanges = infoList(info.openTypeOS2CodePageRanges);
  let fsSelection = bit(infoList(info.openTypeOS2Selection));
  fsSelection |= { regular: 1 << 6, bold: 1 << 5, italic: 1, 'bold italic': (1 << 5) | 1 }[styleMapStyle];
  const macStyle = { regular: 0, bold: 1, italic: 2, 'bold italic': 3 }[styleMapStyle];
  const fullName = `${prefFamily} ${prefSub}`;
  const created = Date.parse(String(info.openTypeHeadCreated ?? '').replace(/^(\d+)\/(\d+)\/(\d+) /, '$1-$2-$3T') + 'Z');
  return {
    upm, familyName, styleName, psName, fullName, version,
    fontRevision: Number(`${versionMajor}.${String(versionMinor).padStart(3, '0')}`),
    flags: bit(info.openTypeHeadFlags ? infoList(info.openTypeHeadFlags) : [0, 1]), lowestRecPPEM: v('openTypeHeadLowestRecPPEM', 6), macStyle,
    created: Number.isFinite(created) ? created : null,
    hheaAscender: otRound(v('openTypeHheaAscender', ascender + typoLineGap)),
    hheaDescender: otRound(v('openTypeHheaDescender', descender)),
    hheaLineGap: otRound(v('openTypeHheaLineGap', 0)),
    caretSlopeRise: italicAngle ? otRound(1000) : 1, caretSlopeRun: italicAngle ? otRound(1000 * tan(italicAngle)) : 0,
    weightClass, widthClass, fsType: bit(info.openTypeOS2Type ? infoList(info.openTypeOS2Type) : [2]),
    subXSize: subX, subYSize: subYS, subYOffset: subY, subXOffset: otRound(v('openTypeOS2SubscriptXOffset', italicAngle ? -subY * tan(italicAngle) : 0)),
    supXSize: otRound(v('openTypeOS2SuperscriptXSize', subX)), supYSize: otRound(v('openTypeOS2SuperscriptYSize', subYS)), supYOffset: supY,
    supXOffset: otRound(v('openTypeOS2SuperscriptXOffset', italicAngle ? supY * tan(italicAngle) : 0)),
    strikeoutSize: otRound(v('openTypeOS2StrikeoutSize', underlineThickness)),
    strikeoutPosition: otRound(v('openTypeOS2StrikeoutPosition', xHeight ? xHeight * 0.6 : upm * 0.22)),
    familyClass: (familyClass[0] << 8) + (familyClass[1] ?? 0),
    panose: infoList(info.openTypeOS2Panose) ?? [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    unicodeRanges: unicodeRanges || info.openTypeOS2UnicodeRanges ? new Set(unicodeRanges) : null,
    codePageRanges: codePageRanges || info.openTypeOS2CodePageRanges ? new Set(codePageRanges) : null,
    vendorID, fsSelection,
    typoAscender: otRound(v('openTypeOS2TypoAscender', ascender)), typoDescender: otRound(v('openTypeOS2TypoDescender', descender)), typoLineGap,
    winAscent: otRound(v('openTypeOS2WinAscent', ascender + typoLineGap)), winDescent: otRound(v('openTypeOS2WinDescent', Math.abs(descender))),
    xHeight: otRound(xHeight), capHeight: otRound(m.capHeight ?? upm * 0.7),
    italicAngle, underlinePosition: otRound(v('postscriptUnderlinePosition', upm * -0.075)), underlineThickness,
    isFixedPitch: !!info.postscriptIsFixedPitch,
    names: {
      0: info.copyright, 1: styleMapFamily, 2: titleCase(styleMapStyle), 3: info.openTypeNameUniqueID ?? `${version.replace('Version ', '')};${vendorID};${psName}`,
      4: fullName, 5: info.openTypeNameVersion ?? version, 6: psName, 7: info.trademark, 8: info.openTypeNameManufacturer, 9: info.openTypeNameDesigner,
      10: info.openTypeNameDescription, 11: info.openTypeNameManufacturerURL, 12: info.openTypeNameDesignerURL, 13: info.openTypeNameLicense, 14: info.openTypeNameLicenseURL,
      ...(prefFamily !== styleMapFamily ? { 16: prefFamily } : {}),
      ...(prefSub !== titleCase(styleMapStyle) ? { 17: prefSub } : {}),
    },
  };
}

/** The .notdef ufo2ft draws when a UFO has none: a box as wide as half the em, 5% of the em thick. */
export function notdefLayer(upm, ascender, descender) {
  const width = otRound(upm * 0.5), s = otRound(upm * 0.05);
  const rect = (x0, y0, x1, y1, ccw) => {
    const pts = ccw ? [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] : [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];
    return { id: ccw ? 'po' : 'pi', closed: true, points: pts.map(([x, y], i) => ({ id: `n${ccw ? i : i + 4}`, kind: 'node', x, y })) };
  };
  return { glyph: '.notdef', masterId: 'export', width, paths: [rect(s, descender, width - s, ascender, true), rect(2 * s, descender + s, width - 2 * s, ascender - s, false)] };
}

/** One font's glyph list: .notdef first, skipped glyphs left out, outlines built for the flavour. */
function buildGlyphs(font, resolved, flavor, { keepOverlaps, maxErr }, notes) {
  const skip = skipExportGlyphs(font);
  const order = Object.keys(font.glyphs).filter((n) => resolved.layers[n] && !skip.has(n));
  const flat = { glyphs: Object.fromEntries(Object.entries(resolved.layers).map(([n, l]) => [n, { layers: { export: l } }])) };
  // A derived italic brings its own slanted box (a .notdef layer the font's glyphs lack).
  if (!order.includes('.notdef') && !resolved.notdefAdded) {
    const m = resolved.metrics, upm = unitsPerEmOf(font);
    flat.glyphs['.notdef'] = { layers: { export: notdefLayer(upm, otRound(m.ascender ?? upm * 0.8), otRound(m.descender ?? -upm * 0.2)) } };
    notes.add('A .notdef glyph (an empty box) was added, as fontmake does for a UFO without one.');
  }
  const names = ['.notdef', ...order.filter((n) => n !== '.notdef')];
  const exported = new Set(names);
  const gidOf = new Map(names.map((n, i) => [n, i]));
  let open = 0, decomposedCount = 0;
  /** @type {Array<Record<string, any> & { name: string, points?: number, contourCount?: number, depth?: number }>} */
  const glyphs = names.map((name) => {
    const layer = flat.glyphs[name].layers.export;
    const o = glyphOutline(flat, name, { flavor, keepOverlaps, exported, maxErr });
    if (layer.paths?.some((p) => !p.closed)) open++;
    if (o.decomposed) decomposedCount++;
    return { name, unicodes: name === '.notdef' ? [] : [...(font.glyphs[name]?.unicodes ?? [])], advance: Math.max(0, otRound(layer.width ?? 0)), ...o };
  });
  // TrueType composites: glyph ids, their bounds and maxp counts from the glyphs they place.
  if (flavor === 'ttf') {
    const byName = new Map(glyphs.map((g) => [g.name, g]));
    const stats = (g, /** @type {string[]} */ path = []) => {
      if (g.stats) return g.stats;
      if (!g.components) return (g.stats = { points: g.contours.reduce((s, c) => s + c.length, 0), contours: g.contours.length, depth: 0, pts: g.contours.flat() });
      if (path.includes(g.name)) throw componentLoop(g.name, path);
      const acc = { points: 0, contours: 0, depth: 0, pts: [] };
      for (const c of g.components) {
        const s = stats(byName.get(c.base), [...path, g.name]);
        const [a, b, cc, d, dx, dy] = c.transform;
        acc.points += s.points; acc.contours += s.contours; acc.depth = Math.max(acc.depth, s.depth + 1);
        for (const p of s.pts) acc.pts.push({ x: otRound(a * p.x + cc * p.y + dx), y: otRound(b * p.x + d * p.y + dy) });
      }
      return (g.stats = acc);
    };
    for (const g of glyphs) {
      const s = stats(g);
      g.points = s.points; g.contourCount = s.contours; g.depth = s.depth;
      if (g.components) {
        g.components = g.components.map((c) => ({ gid: gidOf.get(c.base), transform: c.transform }));
        // A composite of empty glyphs (U+2800 placing an empty template) has no points: fontTools
        // gives it a 0, 0, 0, 0 box, which head and hhea then count, so it does here too.
        g.bounds = s.pts.length ? s.pts.reduce((b, p) => ({ xMin: Math.min(b.xMin, p.x), yMin: Math.min(b.yMin, p.y), xMax: Math.max(b.xMax, p.x), yMax: Math.max(b.yMax, p.y) }), { xMin: Infinity, yMin: Infinity, xMax: -Infinity, yMax: -Infinity }) : { ...EMPTY_BOX };
      }
    }
  }
  if (open) notes.add(`${open} glyph${open === 1 ? ' has' : 's have'} open paths, which are left out: fonts hold closed outlines only.`);
  if (decomposedCount && flavor === 'cff') notes.add('Components are decomposed: CFF outlines have no components.');
  if (skip.size) notes.add(`${[...skip].filter((n) => font.glyphs[n]).length} glyph${skip.size === 1 ? ' is' : 's are'} left out as public.skipExportGlyphs asks.`);
  return { glyphs, gidOf };
}

const EMPTY_BOX = { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };

/** The refusal for autohint on anything but a static otf. */
const AUTOHINT_TTF = 'autohint adds CFF hints, so it is for export otf only; TrueType hinting is not built yet (issue #44). Export otf --autohint, or ttf without it.';

/**
 * The note for a .otf whose names do not fit: its own threshold, apart from the .ttf's (#487).
 * @param {number} count
 */
function cidNote(count) {
  return `${count.toLocaleString('en-US')} glyphs: more glyph names than a CFF-flavoured .otf can hold (about 64,600, a few less for the font's own names), so the .otf is CID-keyed and carries no glyph names. Drawing, shaping and character mapping are unchanged; other editors show the glyphs as cid00001 and so on, and a sample compare matches characters by the cmap without comparing glyph names, so a /name is not found in it. A .ttf keeps its names up to 65,278 custom names.`;
}

function fontBBox(glyphs) {
  const b = glyphs.filter((g) => g.bounds).map((g) => g.bounds);
  if (!b.length) return { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
  return boundsUnion(b);
}

/** The box around boxes, by a loop: Math.min(...boxes.map()) overflows a worker's stack at 65,535 glyphs (issue #481). @param {{ xMin: number, yMin: number, xMax: number, yMax: number }[]} b */
export function boundsUnion(b) {
  const out = { xMin: Infinity, yMin: Infinity, xMax: -Infinity, yMax: -Infinity };
  for (const x of b) {
    if (x.xMin < out.xMin) out.xMin = x.xMin;
    if (x.yMin < out.yMin) out.yMin = x.yMin;
    if (x.xMax > out.xMax) out.xMax = x.xMax;
    if (x.yMax > out.yMax) out.yMax = x.yMax;
  }
  return out;
}

/** Kerning pairs by glyph id; zero pairs left out. */
function kerningPairs(kerning, gidOf) {
  const pairs = new Map();
  let n = 0;
  for (const [k, v] of kerning) {
    const [a, b] = k.split(' ');
    const val = otRound(v);
    if (!val || !gidOf.has(a) || !gidOf.has(b)) continue;
    const ga = gidOf.get(a);
    if (!pairs.has(ga)) pairs.set(ga, new Map());
    pairs.get(ga).set(gidOf.get(b), val);
    n++;
  }
  return { pairs, n };
}

/**
 * The contextual alternates rule by glyph id in this font, or null with no rule. Throws when the
 * rule cannot build what the editor shows: a problem in the rule, a glyph of it left out of this
 * font, or calt code of the font's own in features.fea (only one of the two can define calt).
 */
export function caltForExport(font, gidOf, fea) {
  const rule = caltRule(font);
  if (!rule) return null;
  const fail = (why) => { throw new Error(`contextual alternates (calt): ${why}. The rule is:\n${caltFeatureText(rule)}`); };
  if (rule.problems.length) fail(rule.problems.join('; '));
  if (feaDefinesCalt(fea)) fail('features.fea defines calt too; delete one of the two (deleteAlternates, or the calt block in features.fea) so the font has one definition');
  const out = rule.pairs.filter((p) => !gidOf.has(p.default) || !gidOf.has(p.alternate)).flatMap((p) => [p.default, p.alternate].filter((n) => !gidOf.has(n)));
  if (out.length) fail(`${[...new Set(out)].join(', ')} ${out.length === 1 ? 'is' : 'are'} not in this font (left out of export, or not drawn in the masters it needs)`);
  return { mode: rule.mode, pairs: rule.pairs.map((p) => ({ from: gidOf.get(p.default), to: gidOf.get(p.alternate) })), count: rule.pairs.length };
}

/**
 * One font file for one target.
 * @param {any} font
 * @param {any} target
 * autohint adds CFF stem hints to an otf (src/export/autohint.js); a target that cannot be hinted fails.
 * @param {{ format?: 'otf' | 'ttf', tree?: Map<string, string> | null, srcDir?: string, keepOverlaps?: boolean, omitSkipped?: boolean, autohint?: boolean, now?: number, axes?: ReturnType<typeof designAxes> }} [options]
 */
export async function compileTarget(font, target, { format, tree = null, srcDir = '', keepOverlaps = false, omitSkipped = false, autohint = false, now = Date.now(), axes = designAxes(font) } = {}) {
  const flavor = format === 'otf' ? 'cff' : 'ttf';
  if (autohint && flavor !== 'cff') throw new Error(AUTOHINT_TTF);
  let resolved = resolveExportTarget(font, target.kind === 'derived' ? target.source : target, { tree, srcDir, axes });
  // A derived italic (src/export/derive.js): its own copy of the source's layers, decomposed,
  // overlaps handled once and sheared; the masters are never touched. Overlap removal is not
  // run again when the glyphs are emitted.
  let overlapsDone = false;
  const derivedNotes = [], kept = new Set();
  if (target.kind === 'derived' && !resolved.problems.length) {
    const { recipe } = target;
    let layers = swapLayers(font, resolved.layers, recipe.swaps, { skip: skipExportGlyphs(font), styleName: target.styleName, notes: kept });
    derivedNotes.push(...kept);
    let notdefAdded = false;
    if (recipe.swaps?.length) derivedNotes.push(`${target.styleName}: ${recipe.swaps.map((p) => p.join(' and ')).join(', ')} swapped drawings, advances and anchors; Unicode, export and kerning stay with the names.`);
    // The .notdef box is slanted with the rest when the font has none of its own.
    if (!layers['.notdef'] || skipExportGlyphs(font).has('.notdef')) {
      const m = resolved.metrics, upm = unitsPerEmOf(font);
      layers = { ...layers, '.notdef': notdefLayer(upm, otRound(m.ascender ?? upm * 0.8), otRound(m.descender ?? -upm * 0.2)) };
      notdefAdded = true;
      derivedNotes.push('A .notdef glyph (an empty box) was added, as fontmake does for a UFO without one.');
    }
    resolved = { ...resolved, notdefAdded, layers: shearLayers(layers, recipe), info: { ...resolved.info, italicAngle: italicAngleOf(recipe) } };
    overlapsDone = recipe.overlap === 'remove';
  }
  refuseUnplaced(resolved, target.styleName);
  if (resolved.problems.length) {
    const list = resolved.problems.slice(0, 5).map((p) => `${p.glyph} (${p.problem})`).join(', ');
    throw new Error(`${target.styleName}: ${resolved.problems.length} glyph${resolved.problems.length === 1 ? ' is' : 's are'} not compatible between the masters it interpolates: ${list}${resolved.problems.length > 5 ? ' ...' : ''}`);
  }
  const notes = new Set([...skippedTreatments(target.styleName, resolved.skipped, { omitSkipped }), ...(resolved.hints ?? []), ...derivedNotes]);
  const rule = weightRule(axes, font.masters.map((m) => m.location?.wght).filter((v) => v != null));
  checkInfoValues(resolved.info);
  const info = resolveInfo(font, target, { ...resolved, weightRule: rule });
  checkInfoNumbers(info, resolved.info);
  checkFixedInfo(info).forEach((n) => notes.add(n));
  if (rule.note && !((target.kind === 'master' || target.source?.kind === 'master') && resolved.info.openTypeOS2WeightClass != null)) notes.add(rule.note);
  const maxErr = unitsPerEmOf(font) / 1000;
  const keep = target.kind === 'derived' ? target.recipe.overlap === 'keep' : keepOverlaps;
  const { glyphs, gidOf } = buildGlyphs(font, resolved, flavor, { keepOverlaps: keep || overlapsDone, maxErr }, notes);
  const { pairs, n: kernPairs } = kerningPairs(resolved.kerning, gidOf);
  const attach = markAttachment(glyphs.map((g) => g.name), resolved.layers, gidOf);
  attach.notes.forEach((n) => notes.add(n));
  const source = featuresSource(font, tree, srcDir);
  const calt = caltForExport(font, gidOf, source?.text ?? null);
  // features.fea's variation blocks and variable values, at this instance's location.
  const userLocation = (target.kind === 'derived' ? target.source : target).userLocation ?? {};
  const layout = fontLayout({ source, gidOf, pairs, marks: attach.count ? attach : null, calt, fromNames: featuresFromNamesOf(font), unicodes: unicodesByName(font), axes, location: userLocation, scalars: staticScalars(axes, userLocation) });
  layout.notes.forEach((n) => notes.add(n));
  const { GPOS: gpos, GSUB: gsub, GDEF: gdef } = layout;
  const headInfo = { ...info, created: info.created ?? now, modified: now };
  /** @type {Record<string, Uint8Array>} */
  const tables = {
    'OS/2': makeOS2(info, glyphs, { maxContext: layout.maxContext }),
    cmap: makeCmap(glyphs),
    hhea: makeHhea(info, glyphs),
    hmtx: makeHmtx(glyphs),
    maxp: makeMaxp(glyphs, flavor === 'ttf'),
    name: makeName(info.names, layout.names),
    post: makePost(info, glyphs, flavor === 'ttf'),
    ...(gpos ? { GPOS: gpos } : {}),
    ...(gsub ? { GSUB: gsub } : {}),
    ...(gdef ? { GDEF: gdef } : {}),
  };
  const bbox = fontBBox(glyphs);
  if (flavor === 'cff') {
    const cff = cffFromGlyphs(glyphs, info);
    tables['CFF '] = cff.bytes;
    if (cff.cid) notes.add(cidNote(glyphs.length));
    if (autohint) {
      const hinted = autohintTarget(font, target, resolved, glyphs, tables['CFF '], unitsPerEmOf(font));
      tables['CFF '] = hinted.bytes;
      hinted.notes.forEach((n) => notes.add(n));
    }
    tables.head = makeHead(headInfo, bbox, false);
  } else {
    if (!postNamesFit(glyphs)) notes.add(postNamesNote(customNameCount(glyphs)));
    const { glyf, loca, long } = makeGlyfLoca(glyphs, { overlaps: keep });
    Object.assign(tables, { glyf, loca, head: makeHead(headInfo, bbox, long) });
  }
  const bytes = writeSfnt(tables, flavor === 'cff' ? 'OTTO' : 'ttf');
  const own = fileStemOf(target);
  if (own && 'problem' in own) throw new Error(`${target.styleName}: ${own.problem}`);
  return { fileName: `${own && 'stem' in own ? own.stem : info.psName}.${format}`, bytes, target: { kind: target.kind, id: target.id, styleName: target.styleName, ...(target.kind === 'derived' ? { from: target.source.id, angle: target.recipe.angle } : {}) }, glyphs: glyphs.length, kernPairs, caltPairs: calt?.count ?? 0, hinted: autohint, notes: [...notes] };
}

/** The export note when a .ttf leaves its glyph names out (post format 3.0): the .ttf's own limit, apart from any other format's. */
export function postNamesNote(n) {
  return `${n.toLocaleString('en-US')} glyph names fall outside the 258 standard ones, and a .ttf's glyph-name table (post) indexes at most ${POST_NAMES_MAX.toLocaleString('en-US')} of them, so this .ttf carries no glyph names (post format 3.0). It draws, shapes and maps characters as usual; other tools name a glyph from its character where it has one (uni4E00) and number the rest (glyph00001), PDF software cannot use the names to recover text from unencoded glyphs, and a sample compare matches characters by the cmap without comparing glyph names, so a /name is not found in it. The font in the project keeps every name.`;
}

/**
 * For the open check: instances (and masters) a static export would write to one file, and instance
 * filenames a file system cannot store, before anyone asks for an export (#237). [{ file, problem, fix, places }],
 * a place with no file: it is the designspace, whose path the opener knows (src/store/places.js).
 * @param {any} font
 * @returns {{ file: string, problem: string, fix: string, places: import('../core/problemIds.js').ProblemPlace[] }[]}
 */
export function exportNameProblems(font) {
  const { targets } = exportTargets(font);
  const planned = plannedFiles(font, selectTargets(targets), 'ttf');
  const file = font.designspace?.file ?? 'designspace';
  return [
    ...fileNameClashes(planned.filter((p) => p.fileName)).map((c) => ({ file, problem: `${c.targets.join(' and ')} would both be exported as ${c.fileName.replace(/\.ttf$/, '')}`, fix: 'Give one a different style name, postscriptFontName or filename in the designspace, or export one with --only <id>; fontmake writes one over the other.', places: [{ kind: /** @type {const} */ ('export-name'), file: '', at: c.targets }] })),
    ...planned.filter((p) => p.problem).map((p) => ({ file, problem: `instance ${p.target.styleName}: ${p.problem}`, fix: 'Change the filename attribute of the instance.', places: [{ kind: /** @type {const} */ ('export-name'), file: '', at: [p.target.id ?? p.target.styleName], was: p.target.fileName }] })),
  ];
}

/** The refusal for fonts that would share a file name. */
export function clashMessage(clashes) {
  return `export: ${clashes.map((c) => `${c.targets.join(' and ')} would both be written as ${c.fileName}`).join('; ')}. Give one a different style name, postscriptFontName or filename, or export one with --only <id>.`;
}

/**
 * Fonts for every master and instance (or `only` one, by style name), with
 * notes and the targets that could not be built.
 * @param {any} font
 * @param {{ format?: 'otf' | 'ttf', tree?: Map<string, string> | null, srcDir?: string, only?: string | null, masters?: boolean, keepOverlaps?: boolean, omitSkipped?: boolean, autohint?: boolean, now?: number }} [options]
 */
export async function compileFonts(font, { format, tree = null, srcDir = '', only = null, masters = false, keepOverlaps = false, omitSkipped = false, autohint = false, now = Date.now() } = {}) {
  if (format !== 'otf' && format !== 'ttf') throw new Error(`compileFonts: format is otf or ttf, not ${format}`);
  if (autohint && format !== 'otf') throw new Error(AUTOHINT_TTF);
  const { axes, targets: own, problems, leftOut } = exportTargets(font);
  const derived = derivedTargets(font, own);
  for (const p of derived.problems) problems.push(p);
  const targets = [...own, ...derived.targets];
  const chosen = selectTargets(targets, { only, masters, leftOut });
  const fonts = [], failed = [], notes = new Set(problems);
  const twins = only || masters ? new Map() : instanceTwins(targets);
  if (twins.size) {
    const names = targets.filter((t) => twins.has(t.id)).map((t) => t.styleName);
    notes.add(`${names.join(', ')}: built once, from the instance${names.length === 1 ? '' : 's'} with the same name as the master${names.length === 1 ? '' : 's'}, as fontmake -i and Glyphs do (--masters builds the masters).`);
  }
  // Two fonts with one file name would overwrite each other: refused before anything is built, naming both.
  const planned = plannedFiles(font, chosen, format);
  const early = fileNameClashes(planned.filter((p) => p.fileName));
  if (early.length) throw new Error(clashMessage(early));
  // A mistake in features.fea would fail every target alike: report it once, before any is built.
  const feaProblem = featureSyntaxProblem(font, tree, srcDir);
  for (const t of chosen) {
    if (feaProblem) { failed.push({ font: t.styleName, reason: feaProblem }); continue; }
    try {
      const f = await compileTarget(font, t, { format, tree, srcDir, keepOverlaps, omitSkipped, autohint, now, axes });
      f.notes.forEach((n) => notes.add(n));
      fonts.push(f);
    } catch (err) {
      failed.push({ font: t.styleName, reason: err.message });
    }
  }
  // Two fonts with one file name would overwrite each other in the zip (or on disk): refuse, naming both.
  const clashes = fileNameClashes(fonts);
  if (clashes.length) throw new Error(clashMessage(clashes));
  notes.add(keepOverlaps ? 'Overlapping paths are kept.' : 'Overlapping paths are merged (overlap removal), as fontmake does for static fonts.');
  if (format === 'ttf') notes.add('Curves are converted to quadratics within 0.001 em (1 unit at 1000 units per em), and the fonts carry no hinting.');
  const def = defaultMasterOf(font);
  return { fonts, failed, notes: [...notes], defaultMaster: def?.name };
}
