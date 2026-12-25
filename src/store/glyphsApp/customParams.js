// Font and master custom parameters of a .glyphs file -> UFO font info, as glyphsLib 6.17.2 maps them
// (builder/custom_params.py, read 13 December 2026): the parameters with a fontinfo.plist field of their own
// (GLYPHS_UFO_CUSTOM_PARAMS, winAscent and winDescent made positive), "Use Typo Metrics" and "Has WWS Names"
// as bits 7 and 8 of openTypeOS2Selection, and Glyphs' defaults where ufo2ft's differ (DEFAULT_PARAMETERS).
// Font parameters apply to every master; a master's own parameters then win, as glyphsLib's builder applies
// them in that order (builders.py). A disabled parameter counts as absent (fontmake builds in minimal mode).
//   infoFromParams(params, info) -> the names it mapped, so the importer lists only the rest as not imported
//   variableSettingInfo(inst)    -> a variable font setting's public.fontInfo (#252), and the parameters it mapped
//   variableSettingFromInfo(info) -> that public.fontInfo back as properties and parameters, for .glyphs export
//   paramsFromInfo(info)         -> the same fields back as custom parameters, for .glyphs export (#238): a
//                                   master's own fields, and Use Typo Metrics and Has WWS Names for the font

import { numberOr, numberOrText } from './glyphs2.js';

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
 * One of a list that cannot be read keeps its text, for the caller to take out with soundEntries.
 * @returns {Set<string>}
 */
export function infoFromParams(params, info) {
  const mapped = new Set();
  for (const p of params ?? []) {
    if (!enabled(p)) { mapped.add(p.name); continue; }
    const key = PARAM_INFO[p.name];
    if (key) {
      const v = Array.isArray(p.value) ? p.value.map((x) => numberOrText(x)) : numberOr(p.value, NaN);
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

/** The custom parameter that a fontinfo.plist key comes from, or the key. @param {string} key @returns {string} */
export const paramOfInfo = (key) => INFO_PARAM[key] ?? key;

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

/**
 * Glyphs 3 properties (and their custom parameter names) with a fontinfo.plist field, as glyphsLib 6.17.2 maps them
 * (custom_params.py GLYPHS_UFO_CUSTOM_PARAMS_GLYPHS3_PROPERTIES, read 13 December 2026): [parameter, fontinfo key, property].
 * familyNames, styleNames, the style map names and variableStyleNames are left out there, so here too.
 */
const PROPERTY_INFO = [
  ['versionString', 'openTypeNameVersion', 'versionString'], ['vendorID', 'openTypeOS2VendorID', 'vendorID'], ['uniqueID', 'openTypeNameUniqueID', 'uniqueID'],
  ['license', 'openTypeNameLicense', 'licenses'], ['licenseURL', 'openTypeNameLicenseURL', 'licenseURL'], ['trademark', 'trademark', 'trademarks'],
  ['description', 'openTypeNameDescription', 'descriptions'], ['sampleText', 'openTypeNameSampleText', 'sampleTexts'],
  ['postscriptFullName', 'postscriptFullName', 'postscriptFullName'], ['postscriptFontName', 'postscriptFontName', 'postscriptFontName'],
  ['preferredFamilyName', 'openTypeNamePreferredFamilyName', 'preferredFamilyNames'], ['preferredSubfamilyName', 'openTypeNamePreferredSubfamilyName', 'preferredSubfamilyNames'],
  ['WWSFamilyName', 'openTypeNameWWSFamilyName', 'WWSFamilyName'], ['WWSSubfamilyName', 'openTypeNameWWSSubfamilyName', 'WWSSubfamilyName'],
];
/** Custom parameters glyphsLib copies to the fontinfo key of the same name (GLYPHS_UFO_CUSTOM_PARAMS_NO_SHORT_NAME), the ones that are text. */
const SAME_NAME_INFO = ['styleMapFamilyName', 'styleMapStyleName', 'postscriptWeightName'];

/** A localised property's value as glyphsLib reads it (classes.py GSFontInfoValue.value): dflt, default, ENG, else the first. */
export function propertyValue(list, key) {
  const p = (list ?? []).find((x) => x.key === key);
  if (!p) return undefined;
  if (!p.values?.length) return p.value;
  for (const lang of ['dflt', 'default', 'ENG']) { const v = p.values.find((x) => x.language === lang); if (v) return v.value; }
  return p.values[0].value;
}

/**
 * A Glyphs 3 variable font setting's font info (public.fontInfo of its <variable-font>), as glyphsLib 6.17.2's
 * _to_designspace_varfont builds it (builder/instances.py, read 13 December 2026): its custom parameters and
 * properties through the same mapping as a master's, with none of Glyphs' defaults added (set_default_params=False).
 * @param {{ customParameters?: any[], properties?: any[] }} inst
 * @returns {{ info: Record<string, any>, mapped: Set<string> }}
 */
export function variableSettingInfo(inst) {
  const info = /** @type {Record<string, any>} */ ({});
  const mapped = infoFromParams(inst.customParameters, info);
  const params = (inst.customParameters ?? []).filter(enabled);
  for (const [name, key, prop] of PROPERTY_INFO) {
    const fromProp = propertyValue(inst.properties, prop);
    const p = params.find((x) => x.name === name) ?? params.find((x) => x.name === key);
    if (p) mapped.add(p.name);
    const v = fromProp ?? p?.value;
    if (v != null) info[key] = String(v);
  }
  for (const name of SAME_NAME_INFO) {
    const p = params.find((x) => x.name === name);
    if (p) { mapped.add(name); info[name] = String(p.value); }
  }
  return { info, mapped };
}

const LOCALISED = new Set(['licenses', 'trademarks', 'descriptions', 'sampleTexts', 'preferredFamilyNames', 'preferredSubfamilyNames']);

/**
 * A variable font's public.fontInfo back as a Glyphs 3 variable font setting's properties and custom parameters,
 * the reverse of variableSettingInfo; `left` names the keys Glyphs has no field for.
 * @param {Record<string, any>} info
 * @returns {{ properties: any[], customParameters: { name: string, value: any }[], left: string[] }}
 */
export function variableSettingFromInfo(info) {
  const properties = [], used = new Set();
  for (const [, key, prop] of PROPERTY_INFO) {
    if (info?.[key] == null) continue;
    used.add(key);
    properties.push(LOCALISED.has(prop) ? { key: prop, values: [{ language: 'dflt', value: String(info[key]) }] } : { key: prop, value: String(info[key]) });
  }
  const customParameters = [];
  for (const name of SAME_NAME_INFO) if (info?.[name] != null) { used.add(name); customParameters.push({ name, value: String(info[name]) }); }
  // Every value, Glyphs' defaults too: a variable font setting starts from none (variableSettingInfo).
  for (const [key, param] of Object.entries(INFO_PARAM).reverse()) if (info?.[key] != null) { used.add(key); customParameters.push({ name: param, value: info[key] }); }
  for (const p of selectionParams(info)) customParameters.push(p);
  if (info?.openTypeOS2Selection) used.add('openTypeOS2Selection');
  return { properties, customParameters, left: Object.keys(info ?? {}).filter((k) => !used.has(k)) };
}
