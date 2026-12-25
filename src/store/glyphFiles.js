// Which .glif files of a UFO are Stemma's to replace or remove, and which it only found there (#872,
// docs/design/stemma-project-folder.md, decision of 22 December 2026). A file its folder's contents.plist
// does not list is somebody else's: a save leaves it as it is, and an open says it is there. So is a layer's folder that
// its UFO's layercontents.plist does not list: which folder a new layer may take is decided here too (#935).
//
// Exports: glyphFilesOnDisk (what a save asks), glyphOfFile (whose a written file is), unlistedGlyphFiles (what an open says),
// layersOf (a listing's layers).

import { join, dirname, basename, toText } from '../formats/filePaths.js';
import { parsePlist } from '../formats/plist.js';
import { filesListed, layersListed } from './plistTypes.js';
import { DEFAULT_FOLDER, looksSmart } from './ufoLayers.js';

/** A folder a save gives a smart layer: with _ added where another layer has it (#1013). */
const SMART_FOLDER = /\.ufo\/glyphs\.com\.stemma\.smart\.\d+_*$/;
/** A smart layer's name, in a UFO folder of any name. */
const SMART_NAME = /^com\.stemma\.smart\.\d+$/;

/** contents.plist bytes -> what they list. The store never changes a bytes object in place, and a save keeps the one of a file it did not change. @type {WeakMap<Uint8Array, Map<string, string>>} */
const listings = new WeakMap();

/** What a contents.plist lists: glyph name -> file name. One that is missing or cannot be read lists nothing. @param {Uint8Array | string | null | undefined} data */
function listingOf(data) {
  if (!data) return new Map();
  const known = typeof data === 'string' ? undefined : listings.get(data);
  if (known) return known;
  /** @type {Record<string, string>} */
  let files = {};
  try { files = filesListed(parsePlist(toText(data))); } catch { /* lists nothing, so every file beside it is kept */ }
  const listing = new Map(Object.entries(files));
  if (typeof data !== 'string') listings.set(data, listing);
  return listing;
}

/** The layers a UFO's layercontents.plist lists, [name, folder] each; none when it is missing or cannot be read. @param {Uint8Array | string | null | undefined} data @returns {string[][]} */
export function layersOf(data) {
  try { return data ? layersListed(parsePlist(toText(data))) : []; } catch { return []; }
}

/** For the files a save writes: the glyphs whose layer a .glif file is, by the contents.plist beside it. @param {Map<string, any>} files @returns {(path: string) => string[]} */
export function glyphOfFile(files) {
  /** @type {Map<string, Map<string, string[]>>} */
  const folders = new Map();
  return (path) => {
    const dir = dirname(path);
    let names = folders.get(dir);
    if (!names) {
      folders.set(dir, names = new Map());
      for (const [name, file] of listingOf(files.get(join(dir, 'contents.plist')))) (names.get(file) ?? names.set(file, []).get(file))?.push(name);
    }
    return names.get(basename(path)) ?? [];
  };
}

/** The .glif files of a tree by folder. @param {Iterable<string>} paths @returns {Map<string, string[]>} */
function glifsByFolder(paths) {
  const folders = new Map();
  for (const p of paths) {
    if (!p.endsWith('.glif') || !p.includes('.ufo/')) continue;
    const dir = dirname(p);
    (folders.get(dir) ?? folders.set(dir, []).get(dir)).push(basename(p));
  }
  return folders;
}

/**
 * The glyph files on disk before a save. A file is Stemma's when its folder's contents.plist lists it for a
 * glyph whose own drawing one of the font's masters has there too: without that drawing the glyph was never read, so nobody deleted it
 * here and its smart and intermediate layers are kept. A save that stopped part way has been finished or undone
 * by now (saveProject), so contents.plist and the files agree.
 * @param {{ read: (path: string) => Promise<Uint8Array | null> }} fs
 * @param {Set<string>} existing every path in the project
 * @param {{ sourcesDir: string, masterDirs: Iterable<string>, disk: Map<string, Uint8Array> | null, isOurs?: (folder: string) => boolean }} at masterDirs: the masters' UFO folders, in sourcesDir; disk: bytes known to be on disk; isOurs: whether this open read a layer's folder or a save of it wrote one
 */
export async function glyphFilesOnDisk(fs, existing, { sourcesDir, masterDirs, disk, isOurs = () => false }) {
  /** @type {string[]} */
  const inSources = [], lists = [];
  for (const p of existing) {
    if (!p.startsWith(`${sourcesDir}/`)) continue;
    inSources.push(p);
    if (p.endsWith('/contents.plist')) lists.push(p);
  }
  const folders = glifsByFolder(inSources);
  /** @type {Map<string, Uint8Array | null>} */
  const contents = new Map();
  const bytesOf = async (/** @type {string} */ p) => { const known = disk?.get(p); return known?.length ? known : fs.read(p); }; // bytes posted away look empty
  for (const p of lists) contents.set(dirname(p), await bytesOf(p));
  const ufos = [...masterDirs].map((dir) => join(sourcesDir, dir)), defaults = ufos.map((ufo) => join(ufo, DEFAULT_FOLDER));
  /** @type {Map<string, string[][]>} */
  const layers = new Map();
  for (const ufo of ufos) { const p = join(ufo, 'layercontents.plist'); if (existing.has(p)) layers.set(ufo, layersOf(await bytesOf(p))); }
  /** A smart layer's folder that its UFO does not list was never read, so nothing in it is Stemma's (#935). @param {string} dir */
  const isUnlistedSmart = (dir) => SMART_FOLDER.test(dir) && !layers.get(dirname(dir))?.some(([, folder]) => folder === basename(dir));
  /** Whether this is a smart layer's folder: another program's layer can have one of that kind, and one of that name another folder (#1013). @param {string} dir */
  const isListedSmart = (dir) => SMART_FOLDER.test(dir) && !!layers.get(dirname(dir))?.some((row) => row[1] === basename(dir) && looksSmart(row));
  /** Every path, in lower case: made when a layer needs a new folder. @type {string[] | null} */
  let lowered = null;
  const wasRead = (/** @type {string} */ name) => defaults.some((dir) => {
    const file = listingOf(contents.get(dir)).get(name);
    return file !== undefined && existing.has(join(dir, file));
  });
  /** Folder -> its files that are not Stemma's. @type {Map<string, Set<string>>} */
  const kept = new Map();
  const keptIn = (/** @type {string} */ dir) => {
    let files = kept.get(dir);
    if (!files) {
      files = new Set(folders.get(dir));
      if (files.size && !isUnlistedSmart(dir)) for (const [name, file] of listingOf(contents.get(dir))) if (files.has(file) && wasRead(name)) files.delete(file);
      kept.set(dir, files);
    }
    return files;
  };
  return {
    /** The folders this UFO lists for a layer of this name: other layers can have the name too, the drawing's among them, whose folder no other takes. A smart layer's row is none of them. @param {string} ufo @param {string} name */
    layerFolders: (ufo, name) => (layers.get(ufo) ?? []).flatMap(([n, folder]) => (n === name && !SMART_NAME.test(name) ? [folder] : [])),
    /**
     * Whether a layer that has no folder yet must leave this one alone: something is there, in any case of its name, and this
     * open neither read it nor wrote it (an undo takes a layer out of the listing, and a redo wants its folder back), nor is it a smart layer's.
     * @param {string} folder
     */
    isFolderTaken(folder) {
      const name = folder.toLowerCase();
      lowered ??= inSources.map((p) => p.toLowerCase());
      return lowered.some((p) => p === name || p.startsWith(`${name}/`)) && !isOurs(folder) && !isListedSmart(folder);
    },
    /** The names a new glyph file in this folder may not take, in lower case. @param {string} dir */
    takenIn: (dir) => [...keptIn(dir)].map((file) => file.toLowerCase()),
    /**
     * Whether a glyph may keep the file name it was read with: its own file is there, or nobody else's is under
     * that name in any case. Two files Stemma read may differ in case alone, and both keep their names.
     * @param {string} dir @param {string} file
     */
    mayKeepName(dir, file) {
      const kept = keptIn(dir);
      if (!kept.size || (!kept.has(file) && existing.has(join(dir, file)))) return true;
      return ![...kept].some((other) => other.toLowerCase() === file.toLowerCase());
    },
    /**
     * What a save that writes these files leaves without a use: files of glyphs since deleted or renamed, and
     * what is Stemma's of a smart layer no longer used. A layer the save does not write is left alone.
     * @param {Map<string, any>} files
     */
    unused(files) {
      const out = [];
      const written = new Set([...files.keys()].filter((p) => p.endsWith('.ufo/metainfo.plist')).map(dirname));
      /** Whether the save lists this folder for a layer still, as another program's that had it beside the smart layer. In any case, as some disks compare names. @param {string} dir */
      const isListed = (dir) => layersOf(files.get(join(dirname(dir), 'layercontents.plist'))).some(([, folder]) => folder.toLowerCase() === basename(dir).toLowerCase());
      for (const dir of new Set([...folders.keys(), ...contents.keys()])) {
        const smartUnused = isListedSmart(dir) && !isListed(dir) && written.has(dirname(dir)) && !files.has(join(dir, 'contents.plist'));
        if (!smartUnused && !files.has(join(dir, 'contents.plist'))) continue;
        const kept = keptIn(dir);
        for (const file of folders.get(dir) ?? []) if (!kept.has(file) && !files.has(join(dir, file))) out.push(join(dir, file));
        if (smartUnused) for (const file of ['contents.plist', 'layerinfo.plist']) if (existing.has(join(dir, file))) out.push(join(dir, file));
      }
      return out;
    },
  };
}

/**
 * The glyph files an open finds that no contents.plist lists: one line for each folder it reads (the glyphs,
 * smart layers and intermediate layers; a background layer is not read at all).
 * @param {Map<string, any>} tree every file read
 * @param {{ masters: string[], layers: string[] }} folders the masters' UFOs, and the intermediate layers' folders
 * @returns {import('./openingReport.js').OpeningProblem[]}
 */
export function unlistedGlyphFiles(tree, { masters, layers }) {
  const problems = [];
  for (const [dir, files] of glifsByFolder(tree.keys())) {
    if (!masters.includes(dirname(dir)) || (basename(dir) !== DEFAULT_FOLDER && !SMART_FOLDER.test(dir) && !layers.includes(dir))) continue;
    const listed = new Set(listingOf(tree.get(join(dir, 'contents.plist'))).values());
    const extra = files.filter((file) => !listed.has(file));
    if (!extra.length) continue;
    const one = extra.length === 1, them = one ? 'it' : 'them';
    // A smart or intermediate drawing is read only for a glyph the font has, in a layer the UFO names.
    const use = basename(dir) === DEFAULT_FOLDER
      ? `List ${them} in a contents.plist in that folder to use ${them}`
      : `To use ${them}, list ${them} in a contents.plist in that folder, for ${one ? 'a glyph' : 'glyphs'} also drawn in the glyphs folder, and the folder in layercontents.plist`;
    problems.push({
      file: one ? join(dir, extra[0]) : dir,
      problem: `${one ? 'is not listed in a contents.plist in its folder' : `holds ${extra.length} glyph files that no contents.plist in it lists`}, so Stemma does not read ${them}${one ? '' : `: ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ` and ${extra.length - 5} more` : ''}`}. ${use}, or delete ${them}`,
      fix: 'A save leaves such a file as it is.',
      places: extra.map((file) => ({ kind: 'unlisted', file: join(dir, file), at: [] })),
    });
  }
  return problems;
}
