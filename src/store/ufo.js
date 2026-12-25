// UFO 3 masters and the designspace <-> the Stemma font model.
//
// writeSources(font, dir) returns a Map of file path -> text for the
// designspace and one UFO per master under `dir`. readSources(tree, path)
// reads them back from any tree (a Map of path -> bytes or text).
//
// Model fields this module adds, all plain data and all optional:
//   font.defaultMaster   id of the master at the designspace default
//   font.designspace     { file, axes: [{ id, tag, name, minimum, maximum, default, values? (a discrete axis), hidden?, inner }], instances: [Instance], extra: [xml],
//                          intermediates?: [Intermediate], extraSources: [xml] }
//   Intermediate         { id, name, master, location, layer, sourceName?, extra? } a sparse layer source (a Glyphs brace
//                        layer): a UFO layer named `name` in its master's UFO at `layer` (its folder), placed at a full
//                        design `location`; glyph.intermediates[id] holds a glyph's drawing there (docs/design/masters-and-axes.md)
//   master.ufo           { dir, fontinfo, lib, layers: [[name, dir]], contents: { glyph: file }, sourceExtra: [xml], copyFrom?,
//                          sourceName?, styleName?, defaultLayer?, layerOrder?, namesLayer? } sourceName: its designspace <source>'s name, kept through a rename (sourceNames,
//                          src/core/designspace.js). styleName { own, readAs }: the UFO's own styleName, when the designspace names
//                          the master otherwise (readAs). defaultLayer: the name of the layer in glyphs when it is not
//                          public.default; layerOrder: the folders of all its layers as layercontents.plist listed them, when
//                          there are more; namesLayer: its designspace <source> names the default layer (src/store/ufoLayers.js)
//   master.zones         { metric: overshoot } signed alignment-zone sizes at the metrics, from and to
//                        postscriptBlueValues / postscriptOtherBlues when every zone sits on a metric
// Axes and instances are editable records (src/core/designspace.js); their ids live in the
// designspace <lib> under com.stemma.designspace. An instance nobody edited is written back
// byte for byte; <instances> keeps its place among the other top-level elements.
//   master.groups        groups.plist as read (kerning groups and any others); absent when the UFO has none
//   master.kerning       kerning.plist as read, values as numbers; absent when the UFO has none
// fontinfo and lib hold the keys Stemma does not model; layers holds the
// non-default UFO layers (backgrounds), whose folders are kept as they are.

import { escapeAttr, parseXML, elements, firstElement, sourceOf, attrString, formatNumber } from '../formats/xml.js';
import { parsePlist, writePlist, num } from '../formats/plist.js';
import { LIB, readGlif, writeGlif, glyphFileName, sortKeys, glyphSourceMaster, dropGlyphOwned } from './glif.js';
import { join, dirname, basename, safeName, toText } from '../formats/filePaths.js';
import { mapToDesign } from '../formats/designspace.js';

// The agent reads axes, instances and places through the store, which owns the designspace.
export { designAxes, readInstances, resolveLocation, mapToUser } from '../formats/designspace.js';
import { guessCategory } from '../core/unicode.js';
import { zonesToBlues, BLUE_METRICS } from '../core/checks.js';
import { defaultMasterOf } from '../core/model.js';
import { userToDesign, axesOf, sourceNames, DESIGNSPACE_LIB_KEY } from '../core/designspace.js';
import { fromElement, toPlistLines } from '../formats/plist.js';
import { readInstance } from '../formats/designspace.js';
import { drain } from '../core/slices.js';
import { soundEntries, textOfNumber, unreadableProblem } from './unreadable.js';
import { sourcesAtDefault, defaultByPlace, defaultByIds, soundAxis, soundPlace, instanceProblems, ruleProblems, namedDefault, sayMapFirst, wayTo } from './designspaceNumbers.js';
import { designspaceLibProblems } from './designspaceLib.js';
import { unlistedGlyphFiles } from './glyphFiles.js';
import { fileError, passFault, readOf } from './fileFaults.js';
import { DEFAULT_FOLDER, DEFAULT_NAME, SMART_LAYER, inListOrder, isSmartLayer, looksSmart, settleLayers, unreadBackground, unreadSource } from './ufoLayers.js';
import { DICT, INFO_TYPES, LIST, NUMBER, TEXT } from './fontInfoTypes.js';
import { dictAtTop, filesListed, isDict, isList, isNumber, isText, kindOf, layersListed, rightTypes, saidOfWrong, textOfValue, wrongTypeProblem } from './plistTypes.js';

/** @import { Master } from '../core/types.js' */

export const MASTER_ID_KEY = 'com.stemma.masterId';
/** The files a UFO has for what lives on the master (src/core/kerning.js). */
export const KERNING_FILES = ['groups.plist', 'kerning.plist'];
const AXIS_NAMES = { wght: 'Weight', wdth: 'Width', opsz: 'Optical size', ital: 'Italic', slnt: 'Slant' };
const METRIC_KEYS = ['ascender', 'descender', 'xHeight', 'capHeight'];

/** The keys of a UFO's lib.plist that the reader or an export uses; any other is kept as it is. */
const LIB_TYPES = new Map(/** @type {[string, { is: (v: any) => boolean, wanted: string }][]} */ ([[MASTER_ID_KEY, TEXT], ['public.glyphOrder', LIST], ['public.skipExportGlyphs', LIST]]));

/** Where <instances> sat among the designspace's other top-level elements. */
const INSTANCES_SLOT = '<!-- stemma:instances -->';

// ---------------------------------------------------------------- write

/** A UFO folder named after a master. @param {any} font @param {any} m @returns {string} */
const namedDir = (font, m) => `${safeName(font.familyName, 'Font')}-${safeName(m.name, m.id)}.ufo`;

/** The UFO folder a master asks for: the one it was read from or made with, or one named after it. @param {any} font @param {any} m @returns {string} */
const wishedDir = (font, m) => m.ufo?.dir ?? namedDir(font, m);

/**
 * The folder that is this master's already, or null. font.project.ufoDirs, { master id: { the folder it asked for, in lower
 * case: the folder it has } }, holds the folders the font was read from and those it has been saved to, so a folder that
 * is not in it is somebody else's (#883). A master a checkpoint brings back asks for the name it was made with, and
 * finds the numbered folder it has since been read from: one that namesFor could have given it, whatever it is called
 * now. A master with no folder read or made asks by its name, so a rename moves it. With no record, a folder a master
 * names is its own.
 * @param {any} font @param {any} m @returns {string | null}
 */
export function ownUfoDir(font, m) {
  const all = font.project?.ufoDirs, wish = wishedDir(font, m).toLowerCase();
  if (!all) return m.ufo?.dir ?? null;
  const mine = Object.hasOwn(all, m.id) ? all[m.id] : {}, stem = wish.replace(/\.ufo$/, '');
  const numbered = (/** @type {string} */ from) => Object.values(mine).find((dir) => dir.toLowerCase().startsWith(from) && /^-\d+\.ufo$/i.test(dir.slice(from.length)));
  return mine[wish] ?? numbered(stem) ?? (m.ufo?.dir && /-\d+$/.test(stem) ? numbered(stem.replace(/-\d+$/, '')) : null) ?? null;
}

/**
 * The names a master's folder may have, in turn: the one it asks for, then numbered ones. A number at the end of the name
 * asked for goes on counting only when it is not the master's own: Font-Black-2 is followed by Font-Black-3, and the
 * folder of a master called 55, Font-55, by Font-55-2.
 * @param {any} font @param {any} m @returns {Generator<string, never, unknown>}
 */
function* namesFor(font, m) {
  const wish = wishedDir(font, m);
  yield wish;
  let stem = wish.replace(/\.ufo$/i, ''), k = 2;
  const numbered = /^(.*)-(\d+)$/.exec(stem);
  if (numbered && numbered[1].toLowerCase() === namedDir(font, m).slice(0, -'.ufo'.length).toLowerCase()) { stem = numbered[1]; k = Number(numbered[2]) + 1; }
  for (;;) yield `${stem}-${k++}.ufo`;
}

/**
 * The UFO folder of each master, by id: its own (ownUfoDir), else the first of its names (namesFor) that no other master
 * has and that is not taken. Names are compared without case.
 * @param {any} font @param {(dir: string) => boolean} [taken] whether something is on disk under that name
 * @returns {Map<string, string>}
 */
export function ufoDirsOf(font, taken = () => false) {
  const used = new Set(), found = new Map();
  if (font.project?.ufoDirs) for (const m of font.masters) {
    const own = ownUfoDir(font, m);
    if (own == null || used.has(own.toLowerCase())) continue; // a designspace can name one UFO for two masters
    used.add(own.toLowerCase());
    found.set(m.id, own);
  }
  return new Map(font.masters.map((m) => {
    let d = found.get(m.id);
    if (d == null) {
      const own = ownUfoDir(font, m)?.toLowerCase();
      for (d of namesFor(font, m)) if (!used.has(d.toLowerCase()) && (d.toLowerCase() === own || !taken(d))) break;
      used.add(d.toLowerCase());
    }
    return [m.id, d];
  }));
}

/**
 * The folder of the master this one was made from (ufo.copyFrom, which names the folder that one asked for), or null
 * when it is not known to be this font's. A master of the font comes before one that is gone.
 * @param {any} font @param {any} m @param {Map<string, string>} ufoDirs @returns {string | null}
 */
export function donorDir(font, m, ufoDirs) {
  // A designspace can name one UFO for two masters: the second gets a UFO of its own, with what the first one's holds beside the drawing (#1004).
  const shared = !m.ufo?.copyFrom && font.masters.find((/** @type {any} */ x) => x !== m && x.ufo?.dir && x.ufo.dir === m.ufo?.dir && ufoDirs.get(x.id) === x.ufo.dir);
  if (shared) return m.ufo.dir;
  const asked = m.ufo?.copyFrom?.toLowerCase();
  if (!asked) return null;
  const donor = font.masters.find((/** @type {any} */ x) => x !== m && wishedDir(font, x).toLowerCase() === asked);
  if (donor) return ufoDirs.get(donor.id) ?? null;
  const all = font.project?.ufoDirs;
  return all ? Object.values(all).map((had) => had[asked]).find(Boolean) ?? null : m.ufo.copyFrom;
}

/** font.project.ufoDirs once the masters have these folders. @param {any} font @param {Map<string, string>} ufoDirs @returns {Record<string, Record<string, string>>} */
export function withUfoDirs(font, ufoDirs) {
  const out = { ...(font.project?.ufoDirs ?? {}) };
  for (const m of font.masters) {
    const dir = /** @type {string} */ (ufoDirs.get(m.id));
    out[m.id] = { ...out[m.id], [wishedDir(font, m).toLowerCase()]: dir };
  }
  return out;
}

/**
 * A master's styleName in its UFO: its own, until the master gets another name than it was read with. The two differ when
 * the designspace names the master otherwise.
 * @param {Master} m
 */
function styleNameOf(m) {
  const kept = m.ufo?.styleName;
  return kept && kept.readAs === m.name ? kept.own : m.name;
}

/**
 * Files for the designspace and its UFOs. `dir` is the sources folder; the
 * designspace keeps the file name it was read with, or gets Family.designspace.
 * glif writes one layer's .glif (writeGlif's signature); a save passes one that remembers what it
 * wrote for a layer it has seen before (project.js, savedState). takenIn gives the lower-case file names a
 * folder holds that are not Stemma's to write over (glyphFiles.js); a new glyph file gets another name.
 * mayKeepName says whether a glyph's file may have the name it was read with. ufoDirs: each master's folder.
 * layerFolders gives the folders a UFO on disk lists for a layer's name; isFolderTaken says whether one is there that is not Stemma's.
 * @param {any} font @param {string} dir
 * @param {{ glif?: typeof writeGlif, takenIn?: (folder: string) => Iterable<string>, mayKeepName?: (folder: string, file: string) => boolean, ufoDirs?: Map<string, string>, layerFolders?: (ufo: string, name: string) => string[], isFolderTaken?: (folder: string) => boolean }} [opts]
 */
export function writeSources(font, dir, { glif = writeGlif, takenIn = () => [], mayKeepName = () => true, ufoDirs = ufoDirsOf(font), layerFolders = () => [], isFolderTaken = () => false } = {}) {
  const files = new Map();
  const family = safeName(font.familyName, 'Font');
  const dsFile = font.designspace?.file ?? `${family}.designspace`;
  const def = defaultMasterOf(font);
  const masterIds = font.masters.map((m) => m.id);

  files.set(join(dir, dsFile), writeDesignspace(font, ufoDirs));
  const order = Object.keys(font.glyphs);
  for (const m of font.masters) {
    const ufo = join(dir, ufoDirs.get(m.id));
    files.set(join(ufo, 'metainfo.plist'), writePlist({ creator: 'app.stemma', formatVersion: 3 }));
    const info = { ...(m.ufo?.fontinfo ?? {}), familyName: m.ufo?.fontinfo?.familyName ?? font.familyName, styleName: styleNameOf(m), unitsPerEm: font.unitsPerEm };
    for (const k of METRIC_KEYS) if (m.metrics?.[k] != null) info[k] = m.metrics[k];
    if (m.zones) Object.assign(info, zonesToBlues(m));
    files.set(join(ufo, 'fontinfo.plist'), writePlist(sortKeys(info)));
    const lib = { ...(m.ufo?.lib ?? {}), 'public.glyphOrder': order, [MASTER_ID_KEY]: m.id };
    files.set(join(ufo, 'lib.plist'), writePlist(sortKeys(lib)));
    // Kerning lives on the master (src/core/kerning.js); a master with none writes no file, and a save takes away the one it had.
    if (m.groups) files.set(join(ufo, 'groups.plist'), writePlist(sortKeys(m.groups)));
    if (m.kerning) files.set(join(ufo, 'kerning.plist'), writePlist(sortKeys(Object.fromEntries(Object.entries(m.kerning).map(([l, row]) => [l, sortKeys(row)])))));
    // Smart layers of part glyphs (src/core/smart.js): the k-th smart layer of every glyph in UFO layer com.stemma.smart.k.
    const smartCount = smartLayersOf(font, m);
    // Another program's layer can have the folder a smart layer would get, so that one takes the next name free (#1013). It is found again by its name.
    const ims = (font.designspace?.intermediates ?? []).filter((im) => im.master === m.id);
    // An old checkpoint can have a row for the drawing among them (#965).
    const beside = (m.ufo?.layers ?? []).filter(([, f]) => f !== DEFAULT_FOLDER);
    /** The folders a layer was read from or last saved to. @param {any} im @returns {string[]} */
    const had = (im) => (im.layer != null ? [im.layer] : layerFolders(ufo, im.name));
    const others = new Set([...beside.map(([, f]) => f), ...ims.flatMap(had)].map((f) => f.toLowerCase()));
    const smartLayers = Array.from({ length: smartCount }, (_, i) => {
      let folder = `glyphs.${SMART_LAYER}${i + 1}`;
      if (others.has(folder.toLowerCase())) do folder += '_'; while (others.has(folder.toLowerCase()) || isFolderTaken(join(ufo, folder)));
      return [`${SMART_LAYER}${i + 1}`, folder];
    });
    // glyphs is the master's own: a layer that has the name of the default layer is another one.
    const usedFolders = new Set([DEFAULT_FOLDER, ...[...smartLayers, ...beside].map(([, f]) => f.toLowerCase())]);
    // A layer keeps the folder it was read from or last saved to; the others then take one that is free (#935). Without case, as some disks compare names.
    const folders = new Map();
    for (const im of [...ims.filter((im) => im.layer != null), ...ims.filter((im) => im.layer == null)]) {
      const own = had(im).find((f) => !usedFolders.has(f.toLowerCase()));
      if (own === undefined) continue;
      usedFolders.add(own.toLowerCase());
      folders.set(im, own);
    }
    const imLayers = ims.map((im) => {
      let folder = folders.get(im);
      if (folder == null) {
        folder = im.layer ?? `glyphs.${glyphFileName(im.name, new Set()).replace(/\.glif$/, '')}`;
        while (usedFolders.has(folder.toLowerCase()) || isFolderTaken(join(ufo, folder))) folder += '_';
        usedFolders.add(folder.toLowerCase());
      }
      return [im.name, folder];
    });
    const layers = [[m.ufo?.defaultLayer ?? DEFAULT_NAME, DEFAULT_FOLDER], ...smartLayers, ...imLayers, ...beside];
    files.set(join(ufo, 'layercontents.plist'), writePlist(inListOrder(layers, m.ufo?.layerOrder)));
    ims.forEach((im, i) => {
      const folder = imLayers[i][1];
      const used = new Set(takenIn(join(ufo, folder)));
      const c = {};
      for (const name of order) {
        const l = font.glyphs[name].intermediates?.[im.id];
        if (!l) continue;
        c[name] = glyphFileName(name, used);
        files.set(join(ufo, folder, c[name]), glif(font.glyphs[name], l, { isDefault: false }));
      }
      files.set(join(ufo, folder, 'contents.plist'), writePlist(sortKeys(c)));
    });
    smartLayers.forEach(([, folder], i) => {
      const used = new Set(takenIn(join(ufo, folder)));
      const c = {};
      for (const name of order) {
        const sl = font.glyphs[name].smartLayers?.[m.id]?.[i];
        if (!sl) continue;
        c[name] = glyphFileName(name, used);
        files.set(join(ufo, folder, c[name]), glif(font.glyphs[name], sl, { isDefault: false }));
      }
      files.set(join(ufo, folder, 'contents.plist'), writePlist(sortKeys(c)));
    });

    // Keep the file names a glyph was read with, so a save does not rename files. Of glyphs that were listed with one
    // file, the first keeps it (#883).
    const known = m.ufo?.contents ?? {};
    const taken = new Set(takenIn(join(ufo, 'glyphs')));
    const contents = {}, kept = new Set();
    for (const name of order) if (font.glyphs[name].layers[m.id] && Object.hasOwn(known, name) && !kept.has(known[name]) && mayKeepName(join(ufo, 'glyphs'), known[name])) { contents[name] = known[name]; kept.add(known[name]); taken.add(known[name].toLowerCase()); }
    for (const name of order) if (font.glyphs[name].layers[m.id] && !Object.hasOwn(contents, name)) contents[name] = glyphFileName(name, taken);
    files.set(join(ufo, 'glyphs/contents.plist'), writePlist(sortKeys(contents)));
    for (const name of order) {
      const g = font.glyphs[name], layer = g.layers[m.id];
      if (!layer) continue;
      files.set(join(ufo, 'glyphs', contents[name]), glif(g, layer, { isDefault: m.id === glyphSourceMaster(g, def.id, masterIds) }));
    }
  }
  return { files, designspace: join(dir, dsFile), ufoDirs };
}

/** How many smart layers a master's UFO gets: as many as the glyph with the most. A loop, as a spread of one argument per glyph overflows a worker's stack at 65,535 glyphs (issue #481). @param {any} font @param {any} m */
function smartLayersOf(font, m) {
  let most = 0;
  for (const n of Object.keys(font.glyphs)) most = Math.max(most, font.glyphs[n].smartLayers?.[m.id]?.length ?? 0);
  return most;
}

function writeDesignspace(font, ufoDirs) {
  const def = defaultMasterOf(font);
  const tags = new Set(font.masters.flatMap((m) => Object.keys(m.location ?? {})));
  // Axes the designspace describes keep their order; an axis no master sits on is kept too.
  const axes = axesOf(font).filter((a) => tags.has(a.tag) || (font.designspace?.axes ?? []).some((x) => x.tag === a.tag)).map((a) => {
    // A place that is no number says nothing of how far the axis goes.
    const vals = font.masters.map((m) => m.location?.[a.tag]).filter(Number.isFinite), own = def.location?.[a.tag];
    // An axis with a <map> keeps its user-space range: master locations are design coordinates.
    if (/<map\b/.test(a.inner ?? '')) return a;
    return {
      ...a, name: a.name ?? AXIS_NAMES[a.tag] ?? a.tag,
      minimum: Math.min(...vals, a.minimum ?? Infinity), maximum: Math.max(...vals, a.maximum ?? -Infinity),
      default: Number.isFinite(own) ? own : a.default ?? vals[0], inner: a.inner ?? '',
    };
  });
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<designspace format="5.0">'];
  if (axes.length) {
    out.push('  <axes>');
    for (const a of axes) {
      const range = a.values ? { values: a.values.map(formatNumber).join(' ') } : { minimum: formatNumber(a.minimum), maximum: formatNumber(a.maximum) };
      const attrs = attrString({ tag: a.tag, name: a.name, ...range, default: formatNumber(a.default), hidden: a.hidden ? '1' : undefined });
      out.push(a.inner ? `    <axis${attrs}>${a.inner}</axis>` : `    <axis${attrs}/>`);
    }
    out.push('  </axes>');
  }
  const names = sourceNames(font);
  out.push('  <sources>');
  for (const m of font.masters) {
    // The default layer's name says which is meant only while no layer beside it has it too.
    const own = m.ufo?.defaultLayer ?? DEFAULT_NAME;
    const shared = font.designspace?.intermediates?.some((/** @type {any} */ im) => im.master === m.id && im.name === own) || m.ufo?.layers?.some((/** @type {string[]} */ [name]) => name === own)
      || (isSmartLayer([own]) && Number(own.slice(SMART_LAYER.length)) <= smartLayersOf(font, m));
    const layer = m.ufo?.namesLayer && !shared ? own : undefined;
    out.push(`    <source${attrString({ filename: ufoDirs.get(m.id), name: names.get(m.id), layer, familyname: m.ufo?.fontinfo?.familyName ?? font.familyName, stylename: m.name })}>`);
    out.push('      <location>');
    for (const a of axes) out.push(`        <dimension${attrString({ name: a.name, xvalue: formatNumber(m.location?.[a.tag] ?? userToDesign(a, a.default)) })}/>`);
    out.push('      </location>');
    for (const raw of m.ufo?.sourceExtra ?? []) out.push('      ' + raw);
    out.push('    </source>');
  }
  for (const im of font.designspace?.intermediates ?? []) {
    out.push(`    <source${attrString({ filename: ufoDirs.get(im.master), layer: im.name, name: im.sourceName })}>`);
    out.push('      <location>');
    for (const a of axes) out.push(`        <dimension${attrString({ name: a.name, xvalue: formatNumber(im.location?.[a.tag] ?? userToDesign(a, a.default)) })}/>`);
    out.push('      </location>');
    for (const raw of im.extra ?? []) out.push('      ' + raw);
    out.push('    </source>');
  }
  for (const raw of font.designspace?.extraSources ?? []) out.push('    ' + raw);
  out.push('  </sources>');
  const instances = font.designspace?.instances ?? [];
  const instancesXML = instances.length ? writeInstances(font, axes, instances) : null;
  const extra = [...(font.designspace?.extra ?? [])];
  if (instancesXML && !extra.includes(INSTANCES_SLOT)) {
    const lib = extra.findIndex((x) => /^\s*<lib[\s>]/.test(x));
    extra.splice(lib < 0 ? extra.length : lib, 0, INSTANCES_SLOT);
  }
  const intermediateIds = (font.designspace?.intermediates ?? []).map((im) => im.id);
  // The default master is named where a reader would take another by the places: one listed before it can stand at the default too (#917).
  const written = (/** @type {number} */ v) => Number(formatNumber(v));
  const atDefault = font.masters.find((m) => axes.every((a) => written(m.location?.[a.tag] ?? userToDesign(a, a.default)) === mapToDesign({ inner: a.inner ?? '' }, written(a.default))));
  const defaultMaster = (atDefault ?? font.masters[0]).id === def.id ? undefined : def.id;
  const ids = { axisIds: axes.map((a) => a.id), instanceIds: instances.map((i) => i.id), links: Object.fromEntries(instances.filter((i) => i.linkedMaster).map((i) => [i.id, i.linkedMaster])), intermediateIds, defaultMaster };
  // Ids are written only when they differ from what a reader would assign (axis1.., inst1.., i1..), so an untouched file stays as it was.
  const plainIntermediates = intermediateIds.every((id, i) => id === `i${i + 1}`);
  const plain = ids.axisIds.every((id, i) => id === `axis${i + 1}`) && ids.instanceIds.every((id, i) => id === `inst${i + 1}`) && !Object.keys(ids.links).length && plainIntermediates && !defaultMaster;
  const hasLib = extra.some((x) => /^\s*<lib[\s>]/.test(x));
  const hadIds = extra.some((x) => /^\s*<lib[\s>]/.test(x) && x.includes(DESIGNSPACE_LIB_KEY));
  if (!hasLib && !plain) extra.push('<lib><dict/></lib>');
  for (const raw of extra) {
    if (raw === INSTANCES_SLOT) { if (instancesXML) out.push(instancesXML); continue; }
    out.push('  ' + (/^\s*<lib[\s>]/.test(raw) && (!plain || hadIds) ? withStemmaLib(raw, ids) : raw));
  }
  out.push('</designspace>', '');
  return out.join('\n');
}

/** The designspace <lib> with Stemma's ids set under com.stemma.designspace; other keys kept. */
function withStemmaLib(raw, ids) {
  const dictEl = firstElement(parseXML(raw), 'dict');
  const dict = dictEl ? fromElement(dictEl, { keepText: true }) : {};
  const plainIntermediates = ids.intermediateIds.every((id, i) => id === `i${i + 1}`);
  const value = { axisIds: ids.axisIds, instanceIds: ids.instanceIds, ...(Object.keys(ids.links).length ? { links: ids.links } : {}), ...(plainIntermediates ? {} : { intermediateIds: ids.intermediateIds }), ...(ids.defaultMaster ? { defaultMaster: ids.defaultMaster } : {}) };
  const lines = toPlistLines({ ...dict, [DESIGNSPACE_LIB_KEY]: value }, 0).map((l) => '    ' + l.replace(/\t/g, '  '));
  return ['<lib>', ...lines, '  </lib>'].join('\n');
}

/** <instances>: records nobody edited as read, the rest from their fields. */
function writeInstances(font, axes, instances) {
  const lines = ['  <instances>'];
  for (const inst of instances) {
    if (inst.src && (inst.unsupported || !inst.linkedMaster)) { lines.push('    ' + inst.src); continue; }
    const attrs = { ...(inst.attrs ?? {}), name: inst.name ?? undefined, familyname: inst.familyName ?? undefined, stylename: inst.styleName };
    lines.push(`    <instance${attrString(attrs)}>`);
    lines.push('      <location>');
    const linked = inst.linkedMaster ? font.masters.find((m) => m.id === inst.linkedMaster) : null;
    for (const a of axes) {
      if (linked) { lines.push(`        <dimension${attrString({ name: a.name, xvalue: formatNumber(linked.location?.[a.tag] ?? userToDesign(a, a.default)) })}/>`); continue; }
      const c = inst.location?.[a.tag];
      if (!c) continue;
      const v = c.design ?? c.user;
      // One that is no number goes back as the file had it (readInstance).
      lines.push(`        <dimension${attrString({ name: a.name, [c.design != null || c.user === undefined ? 'xvalue' : 'uservalue']: Number.isFinite(v) ? formatNumber(v) : c.text ?? formatNumber(v) })}/>`);
    }
    lines.push('      </location>');
    for (const raw of inst.extra ?? []) lines.push('      ' + raw);
    lines.push('    </instance>');
  }
  lines.push('  </instances>');
  return lines.join('\n');
}

/** Zones from postscriptBlueValues and postscriptOtherBlues when each pair has one end on a metric; else null (kept as written). */
function bluesToZones(info, metrics) {
  const blues = (info.postscriptBlueValues ?? []).map(num), others = (info.postscriptOtherBlues ?? []).map(num);
  if (!blues.length && !others.length) return null;
  const zones = {};
  const take = (list, keys) => {
    for (let i = 0; i + 1 < list.length; i += 2) {
      const [lo, hi] = [list[i], list[i + 1]];
      const k = keys.find((key) => zones[key] == null && ((key === 'baseline' ? metrics.baseline ?? 0 : metrics[key]) === lo || (key === 'baseline' ? metrics.baseline ?? 0 : metrics[key]) === hi));
      if (!k) return false;
      const at = k === 'baseline' ? metrics.baseline ?? 0 : metrics[k];
      zones[k] = at === lo ? hi - lo : lo - hi;
    }
    return list.length % 2 === 0;
  };
  return take(blues, BLUE_METRICS) && take(others, ['descender']) ? zones : null;
}

// ---------------------------------------------------------------- read

/**
 * Read a designspace and its UFOs from a tree. Returns { font, report } where
 * report lists ids that were assigned and problems found.
 * parsed: .glif paths whose glyph is already known, each with what readGlif would make of the file
 * ({ name, unicodes, glyphFields, layer, assignedIds }); those files are not read or parsed. A compiled
 * font's import builds them from its outlines (fontFile.js), and the save after it from the model it
 * saved (storeImport.js), so the import never writes glif text to read it back. A layer whose masterId
 * is already its master's, with no lib and no ufoExtra, is kept as the same object. A plist path in
 * parsed gives the plist's value in place of its text (a compiled font's glyph order and contents).
 * @param {Map<string, any>} tree @param {string} designspacePath
 * @param {{ parsed?: Map<string, any> | null }} [opts]
 * @returns {{ font: any, report: { assignedIds: number, problems: any[] }, idsIn: Map<string, string> }} idsIn: the master whose file held a glyph's id, by its name, where that is not the glyph's source
 */
export function readSources(tree, designspacePath, { parsed = null } = {}) {
  return drain(readSourcesSteps(tree, designspacePath, { parsed }));
}

/**
 * readSources as a generator that yields after each glyph (src/core/slices.js), so the page can build
 * a font in slices (a compiled font's open, src/store/fontFile.js) with the code every reader runs.
 * faults: goes on past a file that cannot be read, which it gets (fileFaults.js); not past the designspace, or one that is missing or names no sources.
 * @param {Map<string, any>} tree @param {string} designspacePath
 * @param {{ parsed?: Map<string, any> | null, faults?: import('./fileFaults.js').FileFaults }} [opts]
 * @returns {Generator<void, { font: any, report: { assignedIds: number, problems: import('./openingReport.js').OpeningProblem[] }, idsIn: Map<string, string> }, unknown>}
 */
export function* readSourcesSteps(tree, designspacePath, { parsed = null, faults } = {}) {
  const report = { assignedIds: 0, problems: [] };
  const stop = (/** @type {string} */ message) => fileError(designspacePath, new Error(message));
  const text = readOf(designspacePath, () => toText(tree.get(designspacePath)));
  if (text == null) throw stop(`The designspace ${designspacePath} is missing.`);
  const root = readOf(designspacePath, () => parseXML(text));
  if (root.name !== 'designspace') throw stop(`${designspacePath} is not a designspace file.`);
  const dsDir = dirname(designspacePath);

  const axesEl = firstElement(root, 'axes');
  const libEl = firstElement(root, 'lib');
  const libDict = libEl && firstElement(libEl, 'dict') ? readOf(designspacePath, () => fromElement(firstElement(libEl, 'dict'))) : {};
  const ids = libDict[DESIGNSPACE_LIB_KEY] ?? {};
  const sourceEls = elements(firstElement(root, 'sources') ?? { children: [] }, 'source');
  // One that names the default layer means what one with no layer does ("If no layer attribute is given assume the foreground
  // layer should be used", https://fonttools.readthedocs.io/en/latest/designspaceLib/xml.html, read 23 December 2026).
  const sure = sourceEls.filter((el) => (!el.attrs.layer && !namesNamelessLayer(tree, dsDir, el, sourceEls, parsed, faults)) || namesDefaultLayer(tree, join(dsDir, el.attrs.filename), el.attrs.layer, parsed, faults));
  // Where none of a UFO's sources says so, the first that names its drawing by a name that another layer has too means the drawing: the font would lack that master (#1004).
  const isFor = (/** @type {any} */ el) => (/** @type {any} */ o) => join(dsDir, o.attrs.filename ?? '') === join(dsDir, el.attrs.filename ?? ''); // one file can be spelled two ways
  const masterEls = sourceEls.filter((el) => sure.includes(el) || (!sure.some(isFor(el)) && el === sourceEls.filter(isFor(el)).find((o) => o.attrs.layer && namesDefaultLayer(tree, join(dsDir, o.attrs.filename), o.attrs.layer, parsed, faults, true))));
  if (!masterEls.length) throw stop(`${designspacePath} names no sources.`);
  const axisEls = axesEl ? elements(axesEl, 'axis') : [];
  const atDefault = sourcesAtDefault(text, axisEls, masterEls);
  // The default master as it will be: the one a save named, by the id in its UFO, or as its place or the glyphs' ids tell.
  const idIn = (/** @type {any} */ el) => { const lib = plistAt(tree, join(dsDir, el.attrs.filename, 'lib.plist'), parsed, faults), id = isDict(lib) ? lib[MASTER_ID_KEY] : undefined; return isText(id) ? id : el.attrs.name; };
  const chosen = ids.defaultMaster === undefined ? undefined : masterEls.find((el) => idIn(el) === ids.defaultMaster), byPlace = defaultByPlace(text, axisEls, masterEls);
  const ofIds = chosen || byPlace.isTold ? undefined : masterByIds(tree, dsDir, masterEls, parsed, faults);
  const home = chosen ?? ofIds?.el ?? (ofIds && !ofIds.hasIds ? byPlace.standsIn : undefined) ?? byPlace.el;
  const axes = axisEls.map((el, i) => {
    const id = ids.axisIds?.[i] ?? `axis${i + 1}`;
    return {
      id, tag: el.attrs.tag, name: el.attrs.name,
      ...soundAxis(designspacePath, text, root, el, id, masterEls, home, report.problems),
      ...(el.attrs.hidden === '1' || el.attrs.hidden === 'true' ? { hidden: true } : {}),
    };
  });
  report.problems.push(...ruleProblems(designspacePath, root), ...designspaceLibProblems(designspacePath, root));
  let instances = [], instanceEls = [];
  const extra = elements(root).filter((el) => el.name !== 'axes' && el.name !== 'sources').map((el) => {
    if (el.name !== 'instances') return sourceOf(text, el);
    instanceEls = elements(el, 'instance');
    instances = instanceEls.map((ie, i) => readInstance(text, ie, axes, ids.instanceIds?.[i] ?? `inst${i + 1}`, ids.links ?? {}));
    return INSTANCES_SLOT;
  });
  const extraSources = [];

  /** @type {string | undefined} */
  let homeId;
  const sources = [], layerSources = [];
  for (const el of sourceEls) {
    const { location, unread } = soundPlace(designspacePath, root, el, axes);
    // Other children (familyname, and the deprecated lib, info, features, kerning, glyph) are kept as written.
    const extra = elements(el).filter((c) => c.name !== 'location').map((c) => sourceOf(text, c));
    // A sparse layer source (a Glyphs brace layer as glyphsLib writes it) becomes an intermediate below.
    (masterEls.includes(el) ? sources : layerSources).push({ filename: el.attrs.filename, name: el.attrs.name, styleName: el.attrs.stylename, layer: el.attrs.layer, location, unread, atDefault: atDefault.includes(el), extra, el, raw: sourceOf(text, el) });
  }
  for (const a of axes) for (const s of [...sources, ...layerSources]) if (s.location[a.tag] == null) s.location[a.tag] = a.designDefault;

  const font = { familyName: null, unitsPerEm: 1000, masters: [], glyphs: {}, rev: 0 };
  const sourceFamilies = new Map(); // master id -> its UFO's familyName
  const sourceUnits = new Map(); // master id -> { file: its UFO, value: its unitsPerEm as read }
  const perMaster = [];
  let defaultId = null;
  const usedIds = new Set(['__proto__']); // no key of an object, as an id is of a glyph's layers
  for (const s of sources) {
    const ufo = join(dsDir, s.filename), before = report.problems.length;
    report.problems.push(...s.unread);
    const r = yield* readUFO(tree, ufo, report, parsed, s.styleName, faults, layerSources.flatMap((l) => (l.filename === s.filename ? [l.layer] : [])));
    let id = r.lib[MASTER_ID_KEY] ?? (s.name || (r.info.styleName ?? basename(ufo)));
    while (usedIds.has(id)) id += '*';
    usedIds.add(id);
    for (let i = before; i < report.problems.length; i++) for (const place of report.problems[i].places) place.master = id;
    const { [MASTER_ID_KEY]: _ignored, 'public.glyphOrder': order, ...libRest } = r.lib;
    const { familyName, styleName, ...infoRest } = r.info;
    const metrics = { baseline: 0 };
    for (const k of METRIC_KEYS) { if (infoRest[k] != null) metrics[k] = num(infoRest[k]); delete infoRest[k]; }
    const zones = bluesToZones(infoRest, metrics);
    if (zones) { delete infoRest.postscriptBlueValues; delete infoRest.postscriptOtherBlues; }
    if (familyName != null) sourceFamilies.set(id, familyName);
    if (r.unitsPerEm != null) sourceUnits.set(id, { file: ufo, value: r.unitsPerEm });
    const name = s.styleName ?? styleName ?? (s.name || id);
    const master = {
      id, name, location: s.location, metrics, ...(zones ? { zones } : {}),
      ufo: { dir: s.filename, fontinfo: infoRest, lib: libRest, layers: r.layers, contents: r.contents, ...r.asListed, ...(s.layer ? { namesLayer: true } : {}), ...(s.name ? { sourceName: s.name } : {}), ...(s.extra.length ? { sourceExtra: s.extra } : {}), ...(styleName != null && styleName !== name ? { styleName: { own: styleName, readAs: name } } : {}) },
      ...(r.groups ? { groups: r.groups } : {}),
      ...(r.kerning ? { kerning: r.kerning } : {}),
    };
    font.masters.push(master);
    if (s.el === home) homeId = id;
    perMaster.push({ master, order: order ?? [], glyphs: r.glyphs, smart: r.smart, filename: s.filename, ufo, misnamed: r.misnamed });
    if (s.atDefault) defaultId ??= id;
  }
  // A save names it where its place does not tell (writeDesignspace).
  font.defaultMaster = font.masters.find((m) => m.id === ids.defaultMaster)?.id ?? homeId ?? font.masters[0].id;
  // Nothing to say where the numbers come to the same master, or the lib names another by an id of its own.
  if (ofIds?.el && ofIds.el !== byPlace.el && font.defaultMaster === homeId) report.problems.push(defaultByIds(designspacePath, root, ofIds.el, font.defaultMaster, defaultMasterOf(font).name));
  const named = namedDefault(designspacePath, root, axisEls, axes, ids.defaultMaster, font, defaultId);
  if (named) report.problems.push(named);
  sayMapFirst(report.problems, axes, font.defaultMaster);
  // The family is the default source's, as fontmake names a font after it (issue #252); a source in another
  // family keeps its own name in its font info (Mutator Slab's masters in Mutator Sans and Slab).
  font.familyName = sourceFamilies.get(font.defaultMaster) ?? [...sourceFamilies.values()][0] ?? basename(designspacePath).replace(/\.designspace$/, '');
  for (const m of font.masters) {
    const own = sourceFamilies.get(m.id);
    if (own != null && own !== font.familyName) m.ufo.fontinfo.familyName = own;
  }
  const units = settleUnits(font.masters, font.defaultMaster, sourceUnits);
  font.unitsPerEm = units.value;
  for (const p of units.problems) report.problems.push(p);
  // Intermediates: each sparse layer source whose UFO is a master's; one in any other UFO is kept as written.
  const intermediates = [];
  const intermediateGlyphs = new Map(), took = new Set(); // the UFO and layer each source read here took
  for (const s of layerSources) {
    const p = perMaster.find((x) => x.filename === s.filename);
    // Where the list has layers under a name they may not have, the sources that say it mean those, each the next one.
    const renamed = (p?.misnamed ?? []).flatMap(([was, own]) => (was === s.layer ? [own] : [])), meant = renamed.length ? renamed : [s.layer];
    const entry = p && p.master.ufo.layers.find(([n]) => meant.includes(n));
    // One too many names the layer as it is called now: kept as it was, it would name the drawing after the save.
    if (!entry) {
      const now = meant[0] === s.layer ? undefined : meant[0];
      extraSources.push(now === undefined ? s.raw : withLayer(s.raw, now));
      const other = s.filename && perMaster.find((x) => x.ufo === join(dsDir, s.filename));
      const why = !p ? (other ? 'spelled' : 'no master') : meant.some((n) => took.has(JSON.stringify([s.filename, n]))) ? 'taken' : meant.some((n) => isSmartLayer([n])) ? 'smart' : 'no layer';
      report.problems.push(unreadSource(designspacePath, s, [...wayTo(root, s.el), 'layer'], why, { now, spelled: other ? other.filename : undefined }));
      continue;
    }
    const layer = entry[0];
    // The line about the layer's new name is about the source too, since a save writes it there.
    if (renamed.length) report.problems.find((x) => x.places?.some((place) => place.file === join(p.ufo, 'layercontents.plist') && place.used === layer))?.places?.push({ kind: 'changed', file: designspacePath, at: [...wayTo(root, s.el), 'layer'], was: s.layer, used: layer, master: p.master.id });
    took.add(JSON.stringify([s.filename, layer]));
    const id = ids.intermediateIds?.[intermediates.length] ?? `i${intermediates.length + 1}`;
    for (const u of s.unread) report.problems.push({ ...u, places: u.places.map((place) => ({ ...place, master: p.master.id })) });
    p.master.ufo.layers = p.master.ufo.layers.filter((l) => l !== entry);
    intermediates.push({ id, name: layer, master: p.master.id, location: s.location, layer: entry[1], ...(s.name ? { sourceName: s.name } : {}), ...(s.extra.length ? { extra: s.extra } : {}) });
    intermediateGlyphs.set(id, readLayerGlyphs(tree, p.ufo, entry[1], report, parsed, `${p.master.name} ${layer}`, p.master.id, faults));
  }
  font.designspace = { file: basename(designspacePath), axes: axes.map(({ designDefault, ...a }) => a), instances, extra, extraSources, ...(intermediates.length ? { intermediates } : {}) };
  for (const inst of instances) if (inst.linkedMaster && !font.masters.some((m) => m.id === inst.linkedMaster)) delete inst.linkedMaster;
  report.problems.push(...instanceProblems(designspacePath, root, instanceEls, instances, axes, font.masters));

  // Glyph order: the default master's public.glyphOrder, then any other glyphs.
  const def = perMaster.find((p) => p.master.id === font.defaultMaster);
  const names = [...new Set([...def.order, ...perMaster.flatMap((p) => [...p.order, ...p.glyphs.keys()])])].filter((n) => perMaster.some((p) => p.glyphs.has(n)));
  const sourceOfGlyph = (/** @type {string} */ name) => def.glyphs.get(name) ?? perMaster.map((p) => p.glyphs.get(name)).find(Boolean);
  const ownIds = new Set(names.map((name) => sourceOfGlyph(name).glyphFields.id)), idsIn = new Map();
  for (const name of names) {
    const first = sourceOfGlyph(name), hasColor = first.layer.lib?.['public.markColor'] != null;
    // The file that was its source at the last save holds the glyph's fields, also where another program has listed the masters in
    // another order since, or made another the default (#1033). An id that another glyph has in its own source is a copy.
    const from = first.glyphFields.id ? undefined : perMaster.find((p) => { const id = p.glyphs.get(name)?.glyphFields.id; return id && !ownIds.has(id); });
    const holder = from?.glyphs.get(name);
    if (from) idsIn.set(name, from.master.id);
    // What the source of now says for itself comes first, a mark colour that is no label too.
    const { label, ...held } = holder?.glyphFields ?? {};
    const glyph = { name, unicodes: first.unicodes, ...held, ...(label != null && !hasColor ? { label } : {}), ...first.glyphFields, layers: {} };
    const taken = { note: first.glyphFields.note == null, color: !hasColor };
    if (!glyph.category || !glyph.case) Object.assign(glyph, guessCategory(glyph.unicodes), pick(glyph, ['category', 'case']));
    for (const p of perMaster) {
      const g = p.glyphs.get(name);
      // The glif the glyph's fields came from gives up its copies of them; every other layer keeps its own.
      if (g) glyph.layers[p.master.id] = ownLayer(g, p.master.id, g === first ? undefined : g === holder ? taken : null);
      const smart = p.smart.get(name);
      if (smart?.length) (glyph.smartLayers ??= {})[p.master.id] = smart.map((l, k) => ({ ...l, smartId: l.smartId ?? `s${k + 1}`, masterId: p.master.id }));
    }
    for (const im of intermediates) {
      const l = intermediateGlyphs.get(im.id).get(name);
      // An intermediate layer draws with its master's treatments and metrics, so it carries that master's id.
      if (l) (glyph.intermediates ??= {})[im.id] = { ...l.layer, masterId: im.master };
    }
    font.glyphs[name] = glyph;
    yield;
  }
  reportSharedFiles(font, report, perMaster.map((p) => p.ufo));
  yield* reportIncompatibleLayers(font, report);
  const layerDirs = intermediates.map((im) => join(dsDir, font.masters.find((m) => m.id === im.master).ufo.dir, im.layer));
  for (const p of unlistedGlyphFiles(tree, { masters: perMaster.map((p) => p.ufo), layers: layerDirs })) {
    for (const place of p.places) place.master = perMaster.find((x) => place.file.startsWith(`${x.ufo}/`))?.master.id;
    report.problems.push(p);
  }
  return { font, report, idsIn };
}

/**
 * The font's one units per em, from what each master's UFO gives, and what the opening report says of it. It is the
 * default master's, as fontTools' varLib starts a variable font from the default master (varLib/__init__.py, build,
 * 4.69.1, read 22 December 2026); when that gives none, the first master's that does; else 1000. Only a number above
 * zero counts. The UFO 3 spec allows "non-negative integer or float" (fontinfo.plist, read 22 December 2026), but
 * nothing can be drawn to an em of 0 units.
 * @param {Master[]} masters @param {string} defaultMaster @param {Map<string, { file: string, value: any }>} read master id -> its UFO and the value there
 * @returns {{ value: number, problems: import('./openingReport.js').OpeningProblem[] }}
 */
function settleUnits(masters, defaultMaster, read) {
  const isSound = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  /** @type {Map<string, number>} */
  const units = new Map();
  for (const [id, { value }] of read) if (isSound(num(value))) units.set(id, num(value));
  const from = units.has(defaultMaster) ? defaultMaster : [...units.keys()][0];
  const used = units.get(from) ?? 1000;
  // Two masters of one name are told apart by their UFOs.
  const nameOf = (id) => {
    const m = masters.find((x) => x.id === id);
    return masters.some((x) => x !== m && x.name === m.name) ? m.ufo.dir : m.name;
  };
  const problems = [];
  for (const [id, { file, value }] of read) {
    if (units.has(id)) continue;
    const now = from == null ? `No master has one that can be used, so the font now uses ${used}` : `The font now uses ${used} (${nameOf(from)})`;
    problems.push({
      file, problem: `${masters.find((m) => m.id === id).name}: the font info unitsPerEm was ${valueText(value)}, which is not a number a font can hold, so it was left out. ${now}, and a save writes it here. To use another, set it in the file and open the font again`,
      fix: `The next save writes ${used} in the file.`, altered: true,
      places: [{ kind: 'unread', file: join(file, 'fontinfo.plist'), at: ['unitsPerEm'], was: textOfValue(value), used, master: id }],
    });
  }
  const values = [...new Set([used, ...units.values()])];
  if (values.length > 1) {
    const some = (list) => (list.length > 2 ? `${list.slice(0, 2).join(', ')} and ${list.length - 2} more` : list.join(', '));
    const each = values.slice(0, 3).map((v) => `${v} in ${some([...units.keys()].filter((id) => units.get(id) === v).map(nameOf))}`).join('; ');
    problems.push({
      problem: `The masters differ in units per em: ${each}${values.length > 3 ? `; and ${values.length - 3} more` : ''}. The font now uses ${used} (${nameOf(from)}), and a save writes it in every master. Nothing was scaled: scale a master drawn to another size in its own app, and open the font again`,
      fix: `The next save writes ${used} in every master.`, altered: true,
      places: [...units].filter(([, v]) => v !== used).map(([id, v]) => ({ kind: 'units-differ', file: join(/** @type {any} */ (read.get(id)).file, 'fontinfo.plist'), at: ['unitsPerEm'], was: String(v), used, master: id })),
    });
  }
  return { value: used, problems };
}

/** A plist value where a number belongs, as a report says it. @param {any} v */
function valueText(v) {
  if (typeof v === 'string') return v === '' ? 'an empty text' : `the text "${v}"`;
  return isNumber(v) || typeof v === 'boolean' ? String(num(v)) : kindOf(v);
}

/**
 * A glif's layer in its master: a copy with the master's id, or the same object when it already has it
 * and the glyph's fields have nothing to take off it (a parsed glyph, readSources).
 * @param {any} g @param {string} masterId @param {{ note: boolean, color: boolean } | null} [gives] which of them it gives up: both by default, none for null
 */
function ownLayer(g, masterId, gives) {
  if (g.layer.masterId === masterId && !g.layer.lib && !g.layer.ufoExtra) return g.layer;
  const layer = { ...g.layer, masterId };
  return gives === null ? layer : dropGlyphOwned(layer, gives);
}

/** A glif from the tree, or as given in parsed (readSources); null when the tree does not hold it, or past a fault. @param {Map<string, any>} tree @param {string} path @param {Map<string, any> | null} parsed @param {import('./fileFaults.js').FileFaults} [faults] */
function glifAt(tree, path, parsed, faults) {
  const known = parsed?.get(path);
  if (known) return known;
  const data = tree.get(path);
  return data == null ? null : readOf(path, () => readGlif(toText(data), null), faults) ?? null;
}

/** A plist's value, with the text of a number that cannot be read, or as given in parsed (readSources); undefined when the tree does not hold it, or past a fault. @param {Map<string, any>} tree @param {string} path @param {Map<string, any> | null} parsed @param {import('./fileFaults.js').FileFaults} [faults] @returns {any} */
function plistAt(tree, path, parsed, faults) {
  if (parsed?.has(path)) return parsed.get(path);
  const data = tree.get(path);
  return data == null ? undefined : readOf(path, () => parsePlist(toText(data), { keepText: true }), faults);
}

/** What the contents.plist of a layer lists, glyph name -> file name; what is there of another type is said and left out. @param {Map<string, any>} tree @param {string} folder @param {{ problems: any[] }} report @param {Map<string, any> | null} parsed @param {string} [master] its id @param {import('./fileFaults.js').FileFaults} [faults] past a fault in the list, it is taken to list every .glif beside it, so that their faults are found too */
function contentsAt(tree, folder, report, parsed, master, faults) {
  const path = join(folder, 'contents.plist'), value = plistAt(tree, path, parsed, faults);
  if (faults?.has(path)) return Object.fromEntries([...tree.keys()].filter((p) => p.endsWith('.glif') && dirname(p) === folder).map((p) => [basename(p), basename(p)]));
  /** @type {import('./plistTypes.js').WrongType[]} */
  const wrong = [];
  const listed = value === undefined ? {} : filesListed(value, wrong);
  if (wrong.length) report.problems.push(wrongTypeProblem(path, wrong, master));
  return listed;
}

/**
 * The master that was the default at the last save, by its files, and whether any file holds a glyph's id. The id is in the
 * default master's file, and in another's only for a glyph the default does not draw (glyphSourceMaster). So a master is not
 * it when it holds none, or another holds the id of a glyph it draws, and it is the only one left. The text is searched and not read, as a
 * large font has many files.
 * @param {Map<string, any>} tree @param {string} dsDir @param {any[]} masterEls their sources @param {Map<string, any> | null} parsed @param {import('./fileFaults.js').FileFaults} [faults]
 * @returns {{ el?: any, hasIds: boolean }}
 */
function masterByIds(tree, dsDir, masterEls, parsed, faults) {
  const id = new RegExp(`<key>${LIB.glyphId.replaceAll('.', '\\.')}</key>\\s*<string>[^<]`);
  const masters = masterEls.map((el) => {
    const at = join(dsDir, el.attrs.filename, DEFAULT_FOLDER), files = Object.entries(contentsAt(tree, at, { problems: [] }, parsed, undefined, faults));
    const held = files.filter(([, file]) => { const data = tree.get(join(at, file)); return data != null && id.test(toText(data)); });
    return { el, drawn: new Set(files.map(([name]) => name)), held: held.map(([name]) => name) };
  });
  const left = masters.filter((m) => m.held.length && !masters.some((o) => o !== m && o.held.some((name) => m.drawn.has(name))));
  return { el: left.length === 1 ? left[0].el : undefined, hasIds: masters.some((m) => m.held.length > 0) };
}

/** The glyphs of one UFO layer folder: name -> readGlif result. where: what the report calls the layer; master: its id. */
function readLayerGlyphs(tree, ufo, dir, report, parsed, where, master, faults) {
  const glyphs = new Map();
  for (const [name, file] of Object.entries(contentsAt(tree, join(ufo, dir), report, parsed, master, faults))) {
    const g = glifAt(tree, join(ufo, dir, file), parsed, faults);
    if (g == null) { report.problems.push({ file: join(ufo, dir, file), problem: `layer ${dir} lists ${name} but the file is missing`, fix: 'Restore the file or remove it from that layer\'s contents.plist.', altered: true, places: [{ kind: 'missing', file: join(ufo, dir, file), at: [name], glyph: name, master }] }); continue; }
    if (g.unreadable) report.problems.push(unreadableProblem(name, where, g.unreadable, join(ufo, dir, file), master));
    glyphs.set(name, g);
  }
  return glyphs;
}

/** A UFO's layers: the drawing's, the others, their order and what is to be said of the list (settleLayers). @param {Map<string, any>} tree @param {string} ufo @param {string[][] | undefined} rows none without a list @param {Map<string, any> | null} parsed @param {any} [value] the list as it is in the file @param {(row: string[]) => boolean} [isIntermediate] */
function layersIn(tree, ufo, rows = [[DEFAULT_NAME, DEFAULT_FOLDER]], parsed, value, isIntermediate) {
  const contents = join(ufo, DEFAULT_FOLDER, 'contents.plist');
  return settleLayers(rows, { file: join(ufo, 'layercontents.plist'), hasDrawing: tree.has(contents) || !!parsed?.has(contents), hasFolder: (folder) => [...tree.keys()].some((p) => dirname(p) === join(ufo, folder)), count: value?.length, placeOf: (row) => value.indexOf(row) + 1, isIntermediate });
}

/** Whether a designspace source's layer is its UFO's default one, and no other there has that name; shared: whether one there may have it too. A list that is no plist stops the open, since without it nobody can tell; past that fault the source counts as a master, so that the rest of its UFO is read. @param {Map<string, any>} tree @param {string} ufo @param {string} name @param {Map<string, any> | null} parsed @param {import('./fileFaults.js').FileFaults} [faults] @param {boolean} [shared] */
function namesDefaultLayer(tree, ufo, name, parsed, faults, shared = false) {
  if (!tree.has(join(ufo, 'metainfo.plist'))) return false;
  const list = join(ufo, 'layercontents.plist'), value = plistAt(tree, list, parsed, faults);
  if (faults?.has(list)) return true;
  try {
    const { names, others, misnamed } = layersIn(tree, ufo, value === undefined ? undefined : layersListed(value), parsed, value);
    return names.includes(name) && (shared || (!(name === DEFAULT_NAME && misnamed.some(([was]) => was === DEFAULT_NAME)) && !others.some(([other]) => other === name)));
  } catch { return false; } // a list with no drawing that stops the open does so where its UFO is read; the source of any other UFO is kept as written
}

/** A <source> as written, with another layer: its attributes are read one by one, since the value of one can look like another. @param {string} raw @param {string} layer */
const withLayer = (raw, layer) => raw.replace(/^(<source(?:\s+[^\s=]+\s*=\s*(?:"[^"]*"|'[^']*'))*?\s+layer\s*=\s*)(?:"[^"]*"|'[^']*')/, (_, before) => `${before}"${escapeAttr(layer)}"`);

/**
 * Whether a source with an empty `layer` means a layer that its UFO lists with no name, as a Stemma before #988 could write an
 * intermediate layer. Another source has to give that UFO's drawing; a source by itself is a master, as one with no `layer` is.
 * @param {Map<string, any>} tree @param {string} dsDir @param {any} el @param {any[]} all @param {Map<string, any> | null} parsed @param {import('./fileFaults.js').FileFaults} [faults]
 */
function namesNamelessLayer(tree, dsDir, el, all, parsed, faults) {
  if (el.attrs.layer !== '' || !all.some((o) => o.attrs.filename === el.attrs.filename && o.attrs.layer !== '' && (!o.attrs.layer || namesDefaultLayer(tree, join(dsDir, o.attrs.filename), o.attrs.layer, parsed, faults)))) return false;
  const rows = plistAt(tree, join(dsDir, el.attrs.filename, 'layercontents.plist'), parsed, faults);
  return Array.isArray(rows) && rows.length > 0 && layersListed(rows).some(([name]) => name === '');
}

/** styleName: the master's name in the designspace, when it gives one; sourced: the layer of this UFO that each source names, in their order. */
function* readUFO(tree, ufo, report, parsed, styleName, faults, /** @type {string[]} */ sourced = []) {
  const plist = (/** @type {string} */ p) => plistAt(tree, join(ufo, p), parsed, faults);
  /** A plist through a reader that takes out what is of another type than it needs, which is said; undefined with no file. @template T @param {string} p @param {(value: any, wrong: import('./plistTypes.js').WrongType[]) => T} read @returns {T | undefined} */
  const typed = (p, read) => {
    const value = plist(p), wrong = /** @type {import('./plistTypes.js').WrongType[]} */ ([]);
    // With nothing in it there is nothing to lose, so it is as if it were not there; but with no list the other layers are not read.
    if (value === undefined || (value === null && p !== 'layercontents.plist')) return undefined;
    const right = read(value, wrong);
    if (wrong.length) report.problems.push(wrongTypeProblem(join(ufo, p), wrong));
    return right;
  };
  const metainfo = join(ufo, 'metainfo.plist'), isUFO = tree.has(metainfo);
  if (!isUFO) passFault([...tree.keys()].some((p) => p.startsWith(`${ufo}/`)) ? metainfo : ufo, Object.assign(new Error(`The UFO ${ufo} is missing or has no metainfo.plist.`), { missingUFO: ufo }), faults);
  const meta = plist('metainfo.plist') ?? {}; // an empty one gives no format, which is said
  if (isUFO && !faults?.has(metainfo) && num(meta.formatVersion) !== 3) report.problems.push({ file: ufo, problem: `UFO format ${num(meta.formatVersion)}; Stemma reads UFO 3`, fix: 'Convert it with ufoLib or fontmake first.', altered: true, places: [{ kind: 'format', file: join(ufo, 'metainfo.plist'), at: ['formatVersion'], ...(meta.formatVersion == null ? {} : { was: textOfValue(meta.formatVersion) }) }] });
  // The units per em are the font's, so they are settled, and said, once every master is read (settleUnits).
  const { unitsPerEm, ...rawInfo } = typed('fontinfo.plist', (v, wrong) => rightTypes(dictAtTop(v, wrong), (k) => INFO_TYPES.get(k), wrong)) ?? {};
  const master = styleName ?? rawInfo.styleName ?? basename(ufo);
  // master and the glyphs' ids are not known here: readSourcesSteps and settlePlaces put them in the places.
  /** @param {any} record @param {string} what @param {string} file the plist @param {string[]} [at] what the keys are under */
  const sound = (record, what, file, at = []) => soundEntries(record, (key, value, was) => report.problems.push({ file: ufo, problem: `${master}: ${what}${key} was ${value}, which is not a number a font can hold, so it was left out. Set it again`, fix: 'The next save writes the file without it.', altered: true, places: [{ kind: 'unread', file: join(ufo, file), at: [...at, key], was }] }));
  const info = sound(rawInfo, 'the font info ', 'fontinfo.plist');
  const lib = sound(typed('lib.plist', (v, wrong) => rightTypes(dictAtTop(v, wrong), (k) => LIB_TYPES.get(k), wrong)) ?? {}, 'the lib entry ', 'lib.plist');
  /** @type {any} */
  let list;
  const rows = typed('layercontents.plist', (v, wrong) => layersListed(list = v, wrong));
  // Stemma's smart layers have their id in each .glif, and no source names one: that is an intermediate layer. A source means
  // one layer, so of more such rows than sources the first are intermediate layers, and the rest are read as the list has them.
  const left = [...sourced];
  const named = (rows ?? []).filter(([name, dir]) => {
    const at = left.indexOf(name);
    if (at < 0 || dir === DEFAULT_FOLDER) return false;
    if (looksSmart([name, dir]) && Object.values(contentsAt(tree, join(ufo, dir), { problems: [] }, parsed, undefined, faults)).some((file) => glifAt(tree, join(ufo, dir, file), parsed, faults)?.layer.smartId !== undefined)) return false;
    left.splice(at, 1);
    return true;
  });
  const layerList = join(ufo, 'layercontents.plist');
  const { drawing, others, misnamed, problems } = readOf(layerList, () => layersIn(tree, ufo, rows, parsed, list, (row) => named.includes(row)), faults) ?? layersIn(tree, ufo, undefined, parsed);
  for (const p of problems) report.problems.push(p);
  const layers = others.filter((l) => !isSmartLayer(l));
  // What no source names is a background, which is not read: only whether its list of files can be (#1020).
  const intermediate = new Set(named.map(([, dir]) => dir));
  const asked = new Set(report.problems.map((p) => p.file)); // two masters can share a UFO, and two rows a folder
  for (const [name, dir] of layers) {
    const file = join(ufo, dir, 'contents.plist');
    if (intermediate.has(dir) || asked.has(file)) continue;
    asked.add(file);
    const own = /** @type {import('./fileFaults.js').FileFaults} */ (new Map()), value = plistAt(tree, file, parsed, own), wrong = /** @type {import('./plistTypes.js').WrongType[]} */ ([]);
    if (value !== undefined) filesListed(value, wrong);
    const why = own.get(file)?.message ?? (wrong.length ? saidOfWrong(wrong).text : undefined);
    if (why !== undefined) report.problems.push(unreadBackground(file, name, why, wrong.some((w) => w.at.length)));
  }
  const asListed = { ...(drawing[0] && drawing[0] !== DEFAULT_NAME ? { defaultLayer: drawing[0] } : {}), ...(rows && others.length && rows.some(([, folder]) => folder === DEFAULT_FOLDER) ? { layerOrder: [...new Set(rows.map(([, folder]) => folder))] } : {}) };
  // Smart layers, in layer order: glyph name -> [layer].
  const smart = new Map();
  for (const [n, dir] of others.filter(isSmartLayer).sort((a, b) => Number(a[0].slice(SMART_LAYER.length)) - Number(b[0].slice(SMART_LAYER.length)))) {
    for (const [name, file] of Object.entries(contentsAt(tree, join(ufo, dir), report, parsed, undefined, faults))) {
      const g = glifAt(tree, join(ufo, dir, file), parsed, faults);
      if (g == null) { report.problems.push({ file: join(ufo, dir, file), problem: `smart layer ${n} of ${name} is listed but the file is missing`, fix: 'Restore the file or remove it from that layer\'s contents.plist.', altered: true, places: [{ kind: 'missing', file: join(ufo, dir, file), at: [name], glyph: name }] }); continue; }
      if (g.unreadable) report.problems.push(unreadableProblem(name, `${master} smart layer ${n.slice(SMART_LAYER.length)}`, g.unreadable, join(ufo, dir, file)));
      (smart.get(name) ?? smart.set(name, []).get(name)).push(g.layer);
    }
  }
  const glyphDir = join(ufo, DEFAULT_FOLDER);
  const contents = contentsAt(tree, glyphDir, report, parsed, undefined, faults);
  const glyphs = new Map();
  for (const [name, file] of Object.entries(contents)) {
    const g = glifAt(tree, join(glyphDir, file), parsed, faults);
    if (g == null) { report.problems.push({ file: join(glyphDir, file), problem: `glyph ${name} is listed in contents.plist but the file is missing`, fix: 'Remove it from contents.plist or restore the file.', altered: true, places: [{ kind: 'missing', file: join(glyphDir, file), at: [name], glyph: name }] }); continue; }
    report.assignedIds += g.assignedIds;
    if (g.unreadable) report.problems.push(unreadableProblem(name, master, g.unreadable, join(glyphDir, file)));
    glyphs.set(name, g);
    yield;
  }
  // Kerning groups and pairs (groups.plist also holds any other groups, kept as they are).
  const rawGroups = typed('groups.plist', (v, wrong) => rightTypes(dictAtTop(v, wrong), () => LIST, wrong));
  const groups = rawGroups && sound(rawGroups, 'the group ', 'groups.plist');
  const rawKerning = typed('kerning.plist', (v, wrong) => Object.fromEntries(Object.entries(rightTypes(dictAtTop(v, wrong), () => DICT, wrong)).map(([l, row]) => [l, rightTypes(row, () => NUMBER, wrong, [l])])));
  const kerning = rawKerning && Object.fromEntries(Object.entries(rawKerning).map(([l, row]) => [l, sound(Object.fromEntries(Object.entries(row).map(([r, v]) => [r, num(v)])), `the kerning of ${l} and `, 'kerning.plist', [l])]));
  return { info, unitsPerEm, lib, layers, asListed, contents, glyphs, smart, groups, kerning, misnamed };
}

/**
 * Glyphs that a contents.plist lists with one file (#883): one line for the glyphs, however many UFOs list them so.
 * @param {any} font @param {{ problems: any[] }} report @param {string[]} ufos the masters' UFOs
 */
function reportSharedFiles(font, report, ufos) {
  /** @type {Map<string, { file: string, glif: string, names: string[], more: number, places: import('../core/problemIds.js').ProblemPlace[] }>} */
  const found = new Map();
  font.masters.forEach((/** @type {any} */ m, /** @type {number} */ i) => {
    /** @type {Map<string, string[]>} */
    const byFile = new Map();
    for (const name of Object.keys(font.glyphs)) {
      if (!font.glyphs[name].layers[m.id] || !Object.hasOwn(m.ufo.contents, name)) continue;
      const file = m.ufo.contents[name];
      (byFile.get(file) ?? byFile.set(file, []).get(file))?.push(name);
    }
    for (const [glif, names] of byFile) {
      if (names.length < 2) continue;
      const seen = found.get(names.join('\n')), file = join(ufos[i], 'glyphs/contents.plist');
      /** @type {import('../core/problemIds.js').ProblemPlace[]} */
      const places = names.slice(1).map((name) => ({ kind: 'shared-file', file, at: [name], was: glif, glyph: name, master: m.id }));
      if (seen) { seen.more++; for (const p of places) seen.places.push(p); }
      else found.set(names.join('\n'), { file, glif, names, more: 0, places });
    }
  });
  for (const { file, glif, names: [first, ...others], more, places } of found.values()) {
    const rest = others.length > 1 ? `${others.slice(0, -1).join(', ')} and ${others.at(-1)}` : others[0];
    report.problems.push({
      file, problem: `lists one file, ${glif}, for ${others.length > 1 ? `${first}, ${rest}` : `${first} and ${rest}`}${more ? `, as ${more === 1 ? 'one other UFO does' : `${more} other UFOs do`}` : ''}. ${first} keeps it, and ${rest} ${others.length > 1 ? 'each get' : 'gets'} a copy with a file and a glyph id of its own`,
      fix: `The next save writes the ${others.length > 1 ? 'copies. Look at all of these glyphs' : 'copy. Look at both glyphs'}, since one of them may have had another drawing once.`, altered: true, places,
    });
  }
}

/** Compatible masters must carry the same path and point ids in the same order. */
function* reportIncompatibleLayers(font, report) {
  for (const g of Object.values(font.glyphs)) {
    yield;
    const sigs = Object.entries(g.layers).map(([mid, l]) => [mid, l.paths.map((p) => p.id + ':' + p.points.map((pt) => pt.id).join(',')).join('|')]);
    if (sigs.length < 2) continue;
    const odd = sigs.filter(([, s]) => s !== sigs[0][1]).map(([mid]) => mid);
    if (odd.length) report.problems.push({ glyph: g.name, problem: `node ids differ between masters (${[sigs[0][0], ...odd].join(', ')})`, fix: 'Edits that run in every master will not line up until the masters are made compatible.', places: odd.map((master) => ({ kind: 'masters-differ', file: '', at: ['point ids', g.name], glyph: g.name, master })) });
  }
}


const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] != null).map((k) => [k, o[k]]));
