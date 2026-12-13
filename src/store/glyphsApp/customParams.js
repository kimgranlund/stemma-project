// Font and master custom parameters of a .glyphs file -> UFO font info, as glyphsLib 6.17.2 maps them
// (builder/custom_params.py, read 13 December 2026): the parameters with a fontinfo.plist field of their own
// (GLYPHS_UFO_CUSTOM_PARAMS, winAscent and winDescent made positive), "Use Typo Metrics" and "Has WWS Names"
// as bits 7 and 8 of openTypeOS2Selection, and Glyphs' defaults where ufo2ft's differ (DEFAULT_PARAMETERS).
// Font parameters apply to every master; a master's own parameters then win, as glyphsLib's builder applies
// them in that order (builders.py). A disabled parameter counts as absent (fontmake builds in minimal mode).
//   infoFromParams(params, info) -> the names it mapped, so the importer lists only the rest as not imported
//   paramsFromInfo(info)         -> the same fields back as custom parameters, for .glyphs export (#238): a
//                                   master's own fields, and Use Typo Metrics and Has WWS Names for the font

import { numberOr } from './glyphs2.js';

/** Glyphs custom parameter -> fontinfo.plist key, for the values that are numbers or lists of numbers. */
const PARAM_INFO = {
  hheaAscender: 'openTypeHheaAscender', hheaDescender: 'openTypeHheaDescender', hheaLineGap: 'openTypeHheaLineGap',
  panose: 'openTypeOS2Panose', fsType: 'openTypeOS2Type',
  typoAscender: 'openTypeOS2TypoAscender', typoDescender: 'openTypeOS2TypoDescender', typoLineGap: 'openTypeOS2TypoLineGap',
  strikeoutSize: 'openTypeOS2StrikeoutSize', strikeoutPosition: 'openTypeOS2StrikeoutPosition',
  subscriptXSize: 'openTypeOS2SubscriptXSize', subscriptYSize: 'openTypeOS2SubscriptYSize', subscriptXOffset: 'openTypeOS2SubscriptXOffset', subscriptYOffset: 'openTypeOS2SubscriptYOffset',
  superscriptXSize: 'openTypeOS2SuperscriptXSize', superscriptYSize: 'openTypeOS2SuperscriptYSize', superscriptXOffset: 'openTypeOS2SuperscriptXOffset', superscriptYOffset: 'openTypeOS2SuperscriptYOffset',
  winAscent: 'openTypeOS2WinAscent', winDescent: 'openTypeOS2WinDescent',
  vheaVertAscender: 'openTypeVheaVertTypoAscender', vheaVertDescender: 'openTypeVheaVertTypoDescender', vheaVertLineGap: 'openTypeVheaVertTypoLineGap',
  vheaVertTypoAscender: 'openTypeVheaVertTypoAscender', vheaVertTypoDescender: 'openTypeVheaVertTypoDescender', vheaVertTypoLineGap: 'openTypeVheaVertTypoLineGap',
  blueScale: 'postscriptBlueScale', blueShift: 'postscriptBlueShift',
  underlinePosition: 'postscriptUnderlinePosition', underlineThickness: 'postscriptUnderlineThickness',
};
const SELECTION_BITS = { 'Use Typo Metrics': 7, 'Has WWS Names': 8 };
/** Glyphs' defaults where ufo2ft's differ: fsType editable embedding, and the underline. */
export const GLYPHS_DEFAULT_INFO = Object.freeze({ openTypeOS2Type: [3], postscriptUnderlineThickness: 50, postscriptUnderlinePosition: -100 });

const enabled = (p) => String(p.disabled ?? '0') !== '1';
const truthy = (v) => v === true || v === 1 || String(v) === '1' || String(v).toLowerCase() === 'true';

/**
 * Writes the mapped parameters into `info` (a fontinfo.plist dictionary) and returns their names.
 * @param {{ name: string, value?: any, disabled?: any }[] | undefined} params
 * @param {Record<string, any>} info
 * @returns {Set<string>}
 */
export function infoFromParams(params, info) {
  const mapped = new Set();
  for (const p of params ?? []) {
    if (!enabled(p)) { mapped.add(p.name); continue; }
    const key = PARAM_INFO[p.name];
    if (key) {
      const v = Array.isArray(p.value) ? p.value.map((x) => numberOr(x)) : numberOr(p.value, NaN);
      if (Array.isArray(v) || Number.isFinite(v)) {
        info[key] = typeof v === 'number' && (p.name === 'winAscent' || p.name === 'winDescent') ? Math.abs(v) : v;
        mapped.add(p.name);
      }
      continue;
    }
    const bit = SELECTION_BITS[p.name];
    if (bit != null) {
      if (truthy(p.value)) info.openTypeOS2Selection = [...new Set([...(info.openTypeOS2Selection ?? []), bit])].sort((a, b) => a - b);
      mapped.add(p.name);
    }
  }
  return mapped;
}

/** fontinfo.plist key -> the Glyphs parameter that writes it (the first name, where two Glyphs names map to one key). */
const INFO_PARAM = Object.fromEntries(Object.entries(PARAM_INFO).reverse().map(([param, key]) => [key, param]));

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A master's fontinfo.plist fields that have a Glyphs custom parameter, as master custom parameters,
 * in PARAM_INFO's order; a value equal to Glyphs' own default (GLYPHS_DEFAULT_INFO) is left out, so it
 * reads back the same.
 * @param {Record<string, any>} info
 * @returns {{ name: string, value: any }[]}
 */
export function paramsFromInfo(info) {
  const out = [];
  for (const [key, param] of Object.entries(INFO_PARAM).reverse()) {
    const v = info?.[key];
    if (v == null || (Array.isArray(v) && !v.length)) continue;
    if (key in GLYPHS_DEFAULT_INFO && sameValue(GLYPHS_DEFAULT_INFO[key], v)) continue;
    out.push({ name: param, value: v });
  }
  return out;
}

/**
 * The fsSelection bits Glyphs keeps as font parameters (Use Typo Metrics, Has WWS Names), from the default master's info.
 * @param {Record<string, any>} info
 * @returns {{ name: string, value: number }[]}
 */
export function selectionParams(info) {
  const bits = new Set(info?.openTypeOS2Selection ?? []);
  return Object.entries(SELECTION_BITS).filter(([, bit]) => bits.has(bit)).map(([name]) => ({ name, value: 1 }));
}
