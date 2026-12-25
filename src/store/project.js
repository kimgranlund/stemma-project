// The .stemma project folder: save and load a font with its settings and
// history, on any adapter from fs.js.
//
//   Atlas.stemma/
//     stemma.json                 manifest
//     sources/Atlas.designspace   always written, even for one master
//     sources/Atlas-Light.ufo/    one UFO 3 per master
//     settings/font.json, agent.json, treatments.json
//     history/index.jsonl         one line per change, kept
//     history/sessions/*.jsonl    full detail per session, dropped after keepSessionsDays
//     history/scripts/*.stemma-script  the session script without what only says what a person typed, kept (fileSave.js writes it)
//     vocab/unknown.json          words the vocabulary did not know, with their requests
//     vocab/scripts/*.stemma-script  the session script whole, request text included; stays local
//     skills/*.md                 the project's own chat skills; read on open; a save writes one only for an accepted skill proposal
//     cache/                      disposable; holds the save journal; never zipped or committed
//     originals/                  files as they were before a save that would lose something of them (originals.js)
//     .gitignore                  cache/ and vocab/
//
// "If it describes the glyph, it lives in the UFO; if it describes the work,
// it lives in .stemma." Files Stemma does not write are left alone, so other
// tools' data in the folder survives a save.
//
// A save writes every changed file as <name>.stemma-tmp and then renames it,
// with cache/journal.jsonl recording the batch. An interrupted save is
// finished (all temp files written) or rolled back (not all written) on the
// next open.

import { nameSources } from '../core/designspace.js';
import { KERNING_FILES, readSourcesSteps, donorDir, ownUfoDir, ufoDirsOf, withUfoDirs, writeSources } from './ufo.js';
import { smartProblems } from '../core/smart.js';
import { exportNameProblems } from '../export/compile.js';
import { mergeQueues } from '../vocab/queue.js';
import { settingsOf } from '../core/model.js';
import { join, dirname, basename, normalize, relative, safeName, sameBytes, toText, toBytes } from '../formats/filePaths.js';
import { ensureGlyphIds, ulid } from '../core/ids.js';
import { VERSION } from '../core/version.js';
import { storedId, codeName, mapTreatmentKeys } from './storedIds.js';
import { fileError, readOf } from './fileFaults.js';
import { escapeAttr } from '../formats/xml.js';
import { writeGlifBytes } from './glif.js';
import { eachFile, holdsFile } from './fs.js';
import { glyphFilesOnDisk, glyphOfFile, layersOf } from './glyphFiles.js';
import { parseCheckpoint } from './checkpoints.js';
import { settlePlaces } from './places.js';
import { isOriginals, addKept, keepOriginals, takesName, freeName } from './originals.js';
import { drain } from '../core/slices.js';
import { shortPaths } from '../core/shortPaths.js';

export const FORMAT = 'stemma-project';
// 2.0 (12 December 2026): treatment types and anatomy tags are stored as scheme:kebab ids (storedIds.js).
export const FORMAT_VERSION = '2.0';
export const APP_VERSION = `Stemma ${VERSION}`;
const TMP = '.stemma-tmp';
const DAY = 86400000;

export const DEFAULT_MANIFEST = Object.freeze({
  locale: 'en',
  history: Object.freeze({ commit: true, keepSessionsDays: 90 }), // decided: commit history, keep session detail 90 days
});

const json = (v) => JSON.stringify(v, null, 2) + '\n';

/**
 * cache/saved.json: a fresh token, written by every save that writes anything, in the same journaled
 * batch. A store that remembers what it wrote (savedState) trusts that memory only while the token on
 * disk is the one it last saw, so another tab's save, or any other Stemma that saved the folder,
 * makes its next save read every file again.
 */
export const SAVE_TOKEN = 'cache/saved.json';

/** The save journal: listed while a batch is being written, or was left part way. */
const JOURNAL = 'cache/journal.jsonl';

/**
 * What a store remembers of one project's files between saves (docs/design/stemma-project-folder.md,
 * decision of 16 December 2026). Owned by the store and passed to saveProject as `known`:
 *   disk: path -> the bytes last read from or written to that file, or null when not known; set only
 *     after a save's batch is written (a save that fails sets it to null), and trusted only while the
 *     token on disk is `token`, every path in it is still listed and no save journal is (a batch left
 *     part way; the token is renamed before any other file of a batch, so such a batch changed it).
 *     A file a save did not change keeps the bytes object it had, so an object tells whether it changed.
 *   token: the SAVE_TOKEN text on disk when disk was last set (null when there was none).
 *   listing: every file path in the project's file system, from a real list() and kept up to date by
 *     each batch this store wrote, or null. A save skips listing the folder only while the token on disk,
 *     read by path, is a token (not null) equal to `token` and no save journal is there (read by path):
 *     every save of any tab renews the token, so the folder is then as this store left it.
 *   glifs: layer -> { glyph, isDefault, bytes }, so a save does not write the .glif of an unchanged
 *     layer of an unchanged glyph again. The bytes are the object disk holds, so they are in memory once. Keyed by object: the font is immutable apart from glyph-id
 *     fills, which make a new glyph record in saveProject.
 * @returns {{ disk: Map<string, Uint8Array> | null, token: string | null, listing: Set<string> | null, glifs: WeakMap<object, { glyph: object, isDefault: boolean, bytes: Uint8Array }> }}
 */
export function savedState() {
  return { disk: null, token: null, listing: null, glifs: new WeakMap() };
}

// ---------------------------------------------------------------- find

/** The folder holding stemma.json (the shallowest one), or null. */
export function findProjectRoot(paths) {
  const hits = paths.filter((p) => basename(p) === 'stemma.json').sort((a, b) => a.split('/').length - b.split('/').length);
  return hits.length ? dirname(hits[0]) : null;
}

/** For a folder with no manifest: its designspace, or its UFOs. One kept in originals/ is not the font's. */
export function findSources(paths) {
  const ds = paths.filter((p) => p.endsWith('.designspace') && !p.includes('.ufo/') && !isOriginals(p)).sort((a, b) => a.split('/').length - b.split('/').length);
  if (ds.length) return { designspace: ds[0] };
  const ufos = [...new Set(paths.map((p) => /^(.*?\.ufo)\//.exec(p)?.[1]).filter(Boolean))];
  return ufos.length ? { ufos } : null;
}

/** A designspace for UFOs that have none: masters on no axes. @param {string[]} ufos their paths from its folder */
export function designspaceOf(ufos) {
  const sources = ufos.map((u) => `<source filename="${escapeAttr(u)}" name="${escapeAttr(basename(u).replace(/\.ufo$/, ''))}"/>`).join('');
  return `<?xml version="1.0"?><designspace format="5.0"><sources>${sources}</sources></designspace>`;
}

// ---------------------------------------------------------------- load

/**
 * Open a project from an fs. Works on a .stemma folder, or on a folder that
 * only holds a designspace or UFOs (which then becomes a new project on save).
 * seen: a Map filled with path -> bytes of every file read (a store's savedState().disk).
 * listed: a Set filled with every path in the folder, as it is once a save cut short is recovered (a store's savedState().listing).
 * parsed: .glif and plist paths whose content is already known (readSources); those files are not read.
 * mint: makes the id of each glyph that has none, in glyph order (ensureGlyphIds; default a new ULID each).
 * drive: runs the build's generators (src/core/slices.js): drain by default, inSlices on the page.
 * faults: goes on past a file that cannot be read, which it gets (fileFaults.js); not past stemma.json or the designspace.
 * Returns { font, report, unknownWords, skills } with report = { assignedIds, recovered, problems, readOnly, imported, migratedFrom? };
 * migratedFrom is the older format version a project was saved in, when the next save will upgrade it;
 * unknownWords is vocab/unknown.json ({ version, words }) or null; skills is [{ path, text }]
 * for each skills/*.md (checked later, by the session's skill set).
 */
export async function loadProject(fs, { seen = null, listed = null, parsed = null, mint = undefined, drive = null, faults = undefined } = {}) {
  let paths = await fs.list();
  const root = findProjectRoot(paths) ?? await cutSaveRoot(fs, paths);
  const recovered = root == null ? null : await recoverJournal(fs, root);
  // The recovery puts files in place and takes others away, so what was listed before it is out of date.
  if (recovered || (root != null && paths.includes(join(root, JOURNAL)))) paths = await fs.list();
  if (listed) for (const p of paths) listed.add(p);
  /** @type {{ assignedIds: number, recovered: any, problems: import('./openingReport.js').OpeningProblem[], readOnly: boolean, imported: boolean, migratedFrom?: string }} */
  const report = { assignedIds: 0, recovered, problems: [], readOnly: false, imported: root == null };
  const inManifest = (/** @type {string} */ key) => [{ kind: /** @type {const} */ ('format'), file: 'stemma.json', at: [key], ...(manifest[key] === undefined ? {} : { was: typeof manifest[key] === 'string' ? manifest[key] : JSON.stringify(manifest[key]) }) }];
  let manifest = null, dsPath, unknownWords = null;
  const skills = [];

  if (root != null) {
    const at = join(root, 'stemma.json'), data = await fs.read(at);
    manifest = readOf(at, () => JSON.parse(toText(data)));
    if (!manifest?.sources?.designspace) throw fileError(at, new Error('names no designspace (sources.designspace), so the font cannot be found'));
    if (manifest.format !== FORMAT) report.problems.push({ file: 'stemma.json', problem: `format is "${manifest.format}"`, fix: `Expected "${FORMAT}".`, places: inManifest('format') });
    const major = Number(String(manifest.formatVersion ?? '1.0').split('.')[0]);
    if (major > Number(FORMAT_VERSION.split('.')[0])) {
      report.readOnly = true;
      report.problems.push({ file: 'stemma.json', problem: `made by a newer Stemma (format ${manifest.formatVersion})`, fix: 'Opened read-only. Update Stemma to edit it.', places: inManifest('formatVersion') });
    } else if (major < Number(FORMAT_VERSION.split('.')[0])) {
      // Older majors read as they are (storedIds.js accepts code names); the next save writes FORMAT_VERSION.
      report.migratedFrom = String(manifest.formatVersion || '1.0');
    }
    dsPath = join(root, manifest.sources.designspace);
  } else {
    const found = findSources(paths);
    if (!found) throw new Error('No stemma.json, designspace or UFO in this folder.');
    dsPath = found.designspace ?? null;
    if (!dsPath) {
      // Plain UFOs with no designspace: read them as masters on no axes.
      dsPath = '__stemma__.designspace';
      paths.push(dsPath);
      fs = withExtraFile(fs, dsPath, designspaceOf(found.ufos));
    }
  }

  const tree = await readTree(fs, paths.filter((p) => (p === dsPath || p.startsWith(dirname(dsPath) ? dirname(dsPath) + '/' : '')) && !parsed?.has(p) && !isOriginals(p)));
  if (seen && root != null) for (const [p, d] of tree) seen.set(p, toBytes(d));
  const { font, report: r, idsIn } = await (drive ?? drain)(readSourcesSteps(tree, dsPath, { parsed, faults }));
  report.assignedIds = r.assignedIds;
  // Loops, not spreads: a font of 65,535 glyphs can name 131,070 problems, past what a call passes (issue #481).
  for (const list of [r.problems, smartProblems(font), exportNameProblems(font)]) for (const p of list) report.problems.push(p);
  if (dsPath === '__stemma__.designspace') {
    delete font.designspace.file;
    for (const m of font.masters) delete m.ufo.sourceName; // the designspace made above named them, no file did
  }
  font.masters = nameSources(font);

  if (root != null) {
    const read = async (p) => { const at = join(root, p), d = await fs.read(at); return d == null ? undefined : readOf(at, () => JSON.parse(toText(d)), faults); };
    const storedDefaults = (await read('settings/treatments.json')) ?? {};
    const treatmentDefaults = mapTreatmentKeys(storedDefaults, codeName);
    // The code names left out: the same treatment is there by its id.
    const twice = Object.keys(storedDefaults).filter((k) => !k.includes(':') && Object.keys(storedDefaults).some((o) => o !== k && o.includes(':') && codeName('treatment', o) === codeName('treatment', k)));
    if (Object.keys(treatmentDefaults).length < Object.keys(storedDefaults).length) report.problems.push({ file: 'settings/treatments.json', problem: 'a treatment is listed twice, once by its id and once by its code name', fix: 'The id spelling was kept; delete the other key.', altered: true, places: twice.map((k) => ({ kind: 'listed-twice', file: 'settings/treatments.json', at: [k] })) });
    font.settings = { font: { ...((await read('settings/font.json')) ?? {}), ...(Object.keys(treatmentDefaults).length ? { treatments: treatmentDefaults } : {}) }, agent: (await read('settings/agent.json')) ?? {} };
    unknownWords = (await read('vocab/unknown.json')) ?? null;
    for (const p of paths.filter((x) => x.startsWith(join(root, 'skills') + '/') && /^[^/]+\.md$/i.test(x.slice(join(root, 'skills').length + 1))).sort()) {
      skills.push({ path: p.slice(root ? root.length + 1 : 0), text: toText(await fs.read(p)) ?? '' });
    }
    font.project = { dir: root, manifest, readOnly: report.readOnly, ufoDirs: withUfoDirs(font, new Map(font.masters.map((/** @type {any} */ m) => [m.id, m.ufo.dir]))) };
    if (!manifest.name) font.project.manifest = { ...manifest, name: font.familyName };
  } else {
    const dsDir = dirname(dsPath);
    font.project = { dir: null, sourcesDir: dsPath === '__stemma__.designspace' ? '' : dsDir, imported: true };
  }

  const { missing, repeated: all } = await (drive ?? drain)(assignGlyphIds(font, mint ?? (() => ulid())));
  const repeated = all.length ? firstOfEachFile(font, all, idsIn) : []; // the line about the file they share says the rest
  if (missing.length) {
    report.problems.push({ problem: `${missing.length} glyph${missing.length === 1 ? '' : 's'} had no Stemma glyph id`, fix: 'Ids were assigned and are written on the next save.', places: missingIdPlaces(font, missing) });
  }
  if (repeated.length) {
    const some = repeated.slice(0, 5).map(([name, first]) => `${name} had ${first}'s`).join(', ');
    report.problems.push({
      problem: `${repeated.length} glyph${repeated.length === 1 ? '' : 's'} had the Stemma glyph id of another glyph: ${some}${repeated.length > 5 ? ` and ${repeated.length - 5} more` : ''}`,
      fix: 'Each got an id of its own, written on the next save. Spacing links, history and proposals saved with the shared id now mean the glyph that kept it, and a checkpoint made before this holds only one of the glyphs that shared it.', altered: true,
      places: repeated.map(([name, first]) => ({ kind: 'repeated-glyph-id', ...idPlace(font, name, idsIn), was: font.glyphs[first].id, used: font.glyphs[name].id })),
    });
  }
  settlePlaces(report.problems, font, { designspace: dsPath, root });
  return { font, report, unknownWords, skills };
}

/** Where a glyph's id is: the lib of the .glif its fields were read from (readSources). One list for all, since every glyph of a font from another app is one. */
const GLYPH_ID_AT = ['lib', 'com.stemma.glyphId'];
/** @param {any} font @param {string} name @param {Map<string, string>} [idsIn] the master of each id that was in another file than its source's */
const idPlace = (font, name, idsIn) => ({ file: '', at: GLYPH_ID_AT, glyph: name, master: idsIn?.get(name) ?? (font.glyphs[name].layers[font.defaultMaster] ? font.defaultMaster : Object.keys(font.glyphs[name].layers)[0]) });

/** The repeats whose id was in a file of their own: the first glyph of each file, since a later one has the id only as the file's. @param {any} font @param {[string, string][]} repeated @param {Map<string, string>} idsIn */
function firstOfEachFile(font, repeated, idsIn) {
  const contents = new Map(font.masters.map((/** @type {any} */ m) => [m.id, m.ufo.contents])), first = new Map();
  const fileOf = (/** @type {string} */ name) => { const { master } = idPlace(font, name, idsIn); return `${master}/${contents.get(master)?.[name] ?? name}`; };
  for (const name of Object.keys(font.glyphs)) { const file = fileOf(name); if (!first.has(file)) first.set(file, name); }
  return repeated.filter(([name]) => first.get(fileOf(name)) === name);
}

/** The place of each missing id: one for glyphs that are read from one file, the first glyph's. @param {any} font @param {string[]} names @returns {import('../core/problemIds.js').ProblemPlace[]} */
function missingIdPlaces(font, names) {
  const contents = new Map(font.masters.map((/** @type {any} */ m) => [m.id, m.ufo.contents])), seen = new Set();
  const places = [];
  for (const name of names) {
    const place = idPlace(font, name), file = `${place.master}/${contents.get(place.master)?.[name] ?? name}`;
    if (!seen.has(file)) places.push({ kind: /** @type {const} */ ('no-glyph-id'), ...place });
    seen.add(file);
  }
  return places;
}

export { ensureGlyphIds };

/**
 * ensureGlyphIds for a font just read, yielding after each glyph (src/core/slices.js). A .glif copied outside
 * Stemma brings its glyph's id with it, so an id read twice stays with the first glyph in order and the others
 * get their own. Returns the names that had none, and each repeat as [name, the glyph that kept the id].
 */
function* assignGlyphIds(font, mint) {
  const missing = [], repeated = [], holder = new Map();
  for (const [name, g] of Object.entries(font.glyphs)) {
    const first = holder.get(g.id);
    if (!g.id) missing.push(name);
    else if (first !== undefined) repeated.push([name, first]);
    if (!g.id || first !== undefined) g.id = mint(name);
    holder.set(g.id, name);
    yield;
  }
  return { missing, repeated };
}

/**
 * A new project's font as saveProject writes it and loadProject reads it back: what a project opened
 * from its own folder adds to a font read from sources (settings, the designspace's file name, and
 * the project with its manifest), with no file written or read. The compiled-font import runs it on
 * both sides (src/store/fontFile.js, fontFromBytes): the store worker saves the font it returns, and
 * the page shows the one it returns from its own read, so the two hold the same font (Fable's plan
 * review of 16 December 2026, finding 1). projectId and now are the page's.
 * @param {any} font @param {{ projectId: string, now: number }} ids
 */
export function importedProject(font, { projectId, now }) {
  const root = `${safeName(font.familyName, 'Untitled')}.stemma`;
  const file = font.designspace?.file ?? `${safeName(font.familyName, 'Font')}.designspace`;
  const manifest = manifestOf({ id: projectId }, font, relative(root, join(root, 'sources', file)), now);
  const { fontSettings, agentSettings, treatments } = settingsFiles(font);
  const asRead = (v) => JSON.parse(JSON.stringify(v));
  const defaults = mapTreatmentKeys(asRead(treatments), codeName);
  return {
    ...font,
    designspace: { ...font.designspace, file },
    settings: { font: { ...asRead(fontSettings), ...(Object.keys(defaults).length ? { treatments: defaults } : {}) }, agent: asRead(agentSettings) },
    project: { dir: root, manifest: asRead(manifest), readOnly: false, ufoDirs: withUfoDirs(font, ufoDirsOf(font)) },
  };
}

/** The manifest a save writes, from the one before (prev) and the designspace's path in the project folder. */
function manifestOf(prev, font, designspace, now) {
  const iso = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
  const manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    id: prev.id ?? ulid(now),
    name: prev.name ?? font.familyName,
    created: prev.created ?? iso,
    createdWith: prev.createdWith ?? APP_VERSION,
    ...prev,
    sources: { ...(prev.sources ?? {}), designspace },
    locale: prev.locale ?? DEFAULT_MANIFEST.locale,
    history: { ...DEFAULT_MANIFEST.history, ...(prev.history ?? {}) },
  };
  manifest.formatVersion = FORMAT_VERSION;
  return manifest;
}

/** What a save writes to settings/font.json, agent.json and treatments.json. */
function settingsFiles(font) {
  const settings = settingsOf(font);
  // Treatment defaults live in font.settings.font.treatments in the model and in settings/treatments.json on disk.
  const { treatments, ...fontSettings } = settings.font;
  return { fontSettings, agentSettings: { ...settings.agent, autoAccept: settings.agent.autoAccept ?? [] }, treatments: mapTreatmentKeys(treatments ?? {}, storedId) };
}

// ---------------------------------------------------------------- save

/**
 * Save a font as a .stemma project into fs.
 * opts.history: entries to append, [{ why, glyphs: [name], masters: [id], fields?: [key], outcome, steps? }]
 * opts.sessionId: groups the detail lines in one session file
 * opts.unknownWords: the session's unknown-word queue (queue.toJSON()); merged with vocab/unknown.json on disk
 * opts.unknownWordsBase: the queue as last read or saved (queue.base()), so counts already on disk aren't added twice
 * The result's unknownWords is the merged queue as written (pass it to queue.markSaved).
 * opts.extraFiles: { path (relative to the project folder): text or bytes } written in the same journaled batch
 *   (checkpoints, objects, proposals), so a crash never leaves a checkpoint without its objects
 * opts.removeFiles: [path relative to the project folder] removed in the same batch (closed proposals)
 * opts.known: the store's savedState() for this project. A file whose bytes it holds is compared in
 *   memory rather than read; a layer whose .glif it wrote is not written again; and while the token
 *   and the journal, read by path, say no other save wrote the folder since, the folder is not listed
 *   either. Without it, or when the token on disk says another save wrote the folder since, the
 *   folder is listed and every file is read and compared.
 * opts.batch: an object whose `landed` is set once this save's journal is ready: from then on whoever recovers it finishes it.
 *   Its `ufoDirs` is the font.project.ufoDirs that is true from then on; so is the result's.
 * opts.originals: { opened, places, refused, slow } from a store, when a save is to keep what it would lose of the files on
 *   disk (originals.js): opened is what the store knows of the open this save belongs to (openedState), changed here once
 *   the save lands, whether or not it then fails; places and refused are what that open found. Kept files are in the save's own
 *   batch and are not in written; opened.untold counts them.
 * Returns { root, written: [path], unchanged, removed: [path], manifest, unknownWords, glyphIds, compared, full, listed, ufoDirs }:
 * compared counts the files read back from disk to compare, full is true when `known` was not
 * trusted (or not given), so every file that exists was read, and listed is true when the folder was
 * listed. SAVE_TOKEN is never in written.
 */
export async function saveProject(fs, font, { history = [], sessionId = null, unknownWords = null, unknownWordsBase = null, now = Date.now(), extraFiles = null, removeFiles = null, known = null, batch = null, originals = null } = {}) {
  batch ??= { landed: false };
  if (font.project?.readOnly) throw new Error('This project was made by a newer Stemma and is open read-only.');
  const root = font.project?.dir ?? `${safeName(font.familyName, 'Untitled')}.stemma`;
  // What this store last saw on disk, if nothing else has written the folder since: the token and the
  // journal are read by path, and the folder is listed only when they do not say so.
  const tokenPath = join(root, SAVE_TOKEN);
  const look = async () => {
    const tokenOnDisk = known || originals ? toText(await fs.read(tokenPath)) : null;
    const trusted = !!known?.listing && known.token != null && tokenOnDisk === known.token && (await fs.read(join(root, JOURNAL))) == null;
    return { tokenOnDisk, trusted, existing: trusted ? new Set(known.listing) : new Set(await fs.list()) };
  };
  let seen = await look();
  if (seen.existing.has(join(root, JOURNAL))) {
    // A save stopped part way, whoever made it: finish or undo it before anything of the folder is used, so this
    // save's journal never takes the place of one still needed (#886). Then look again, trusting nothing.
    if (known) { known.disk = null; known.listing = null; }
    try { await recoverJournal(fs, root); } catch (err) {
      const why = String(/** @type {any} */ (err)?.message ?? err);
      throw new Error(`an earlier save that was cut short could not be finished (${why}), so nothing of this one was written. Your changes are still open here. Save again; if it fails again, make room where the project is kept first (in the browser, Browser storage in the Stemma menu)`, { cause: err });
    }
    seen = await look();
  }
  const { tokenOnDisk, trusted, existing } = seen;
  if (font.project?.dir == null && existing.has(join(root, 'stemma.json')) && font.project?.manifest?.id == null) {
    // Importing into a folder that already holds a different project: refuse rather than merge.
    const other = JSON.parse(toText(await fs.read(join(root, 'stemma.json'))));
    if (other.id) throw new Error(`${root} already holds a project (${other.id}).`);
  }
  const iso = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
  const missingIds = Object.values(font.glyphs).filter((g) => !g.id);
  if (missingIds.length) font = { ...font, glyphs: Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => [n, g.id ? g : { ...g, id: ulid(now) }])) };

  const disk = known?.disk && tokenOnDisk === known.token && [...known.disk.keys()].every((p) => existing.has(p)) ? known.disk : null;
  if (known) { known.disk = null; known.listing = null; } // set again only once this save's batch is written
  const glifOf = new Map(); // bytes -> what known.glifs holds for them
  // Without known, the layers written are still remembered for this one save: the font as read is written beside it.
  const glifs = known?.glifs ?? new WeakMap();
  const glif = (g, layer, opts) => {
    const hit = glifs.get(layer);
    if (hit && hit.glyph === g && hit.isDefault === opts.isDefault) return hit.bytes;
    const made = { glyph: g, isDefault: opts.isDefault, bytes: writeGlifBytes(g, layer, opts) };
    glifs.set(layer, made);
    glifOf.set(made.bytes, made);
    return made.bytes;
  };
  // No token where there was one: the folder is another copy, and what this open wrote is not in it.
  const ours = originals?.opened.token != null && tokenOnDisk == null ? null : originals?.opened, sources = sourcesDirOf(font, root);
  const place = { fs, root, existing, disk, now, isOurs: (/** @type {string} */ folder) => !!ours && (ours.settled.has(join(folder, 'contents.plist')) || ours.layersRead.has(relative(sources, folder))) };
  const { files, sourcesDir, ufoDirs, manifest, onDisk } = await fontFiles(font, { ...place, glif });
  const ofFont = new Set(files.keys());
  const nextDirs = withUfoDirs(font, ufoDirs);
  batch.ufoDirs = nextDirs;
  // A duplicated master (addMaster) gets the files Stemma does not model (features, background layers) from its donor's folder, once: a file already in its own folder is never overwritten.
  // The donor goes first, since one not saved yet gets its own from its donor in this same save.
  const copied = new Map(), byDir = new Map(font.masters.map((/** @type {any} */ m) => [ufoDirs.get(m.id), m]));
  const copyFromDonor = async (/** @type {any} */ m) => {
    const dir = ufoDirs.get(m.id), from = donorDir(font, m, ufoDirs);
    if (!byDir.delete(dir) || !from || from === dir) return; // each master once
    if (byDir.has(from)) await copyFromDonor(byDir.get(from));
    const src = join(sourcesDir, from) + '/', dst = join(sourcesDir, dir) + '/';
    // Its own smart layers are written above. Another layer in such a folder (#1013) is one its list has there that no smart layer of it took.
    const others = new Set(layersOf(files.get(dst + 'layercontents.plist')).map(([, folder]) => folder).filter((folder) => !files.has(`${dst}${folder}/contents.plist`)));
    for (const p of [...existing, ...copied.keys()]) {
      if (!p.startsWith(src)) continue;
      const rel = p.slice(src.length);
      const smart = /^glyphs\.com\.stemma\.smart\.\d+_*(?=\/)/.exec(rel)?.[0];
      if (rel.startsWith('glyphs/') || (smart && !others.has(smart)) || KERNING_FILES.includes(rel) || files.has(dst + rel) || existing.has(dst + rel)) continue;
      copied.set(dst + rel, copied.get(p) ?? await fs.read(p));
      files.set(dst + rel, copied.get(dst + rel));
    }
  };
  for (const m of font.masters) await copyFromDonor(m);
  // The unknown-word queue: merged with the file on disk, so another tab's words and counts survive.
  let mergedWords = null;
  if (unknownWords?.words?.length || existing.has(join(root, 'vocab/unknown.json'))) {
    const qPath = join(root, 'vocab/unknown.json');
    const disk = existing.has(qPath) ? JSON.parse(toText(await fs.read(qPath))) : null;
    mergedWords = mergeQueues(disk, unknownWords, unknownWordsBase);
    if (mergedWords.words.length) files.set(qPath, json(mergedWords));
  }
  // vocab/ holds the designer's own requests (unknown words), so it stays out of git (Kim, 11 December 2026).
  // A project saved before that gets the line added to its .gitignore; other lines are left alone.
  const ignorePath = join(root, '.gitignore');
  if (!existing.has(ignorePath)) files.set(ignorePath, manifest.history.commit ? 'cache/\nvocab/\n' : 'cache/\nvocab/\nhistory/\nobjects/\nproposals/\n');
  else {
    const ignore = toText(await fs.read(ignorePath)) ?? '';
    if (!ignore.split('\n').some((l) => /^\/?vocab\/?$/.test(l.trim()))) files.set(ignorePath, `${ignore}${ignore && !ignore.endsWith('\n') ? '\n' : ''}vocab/\n`);
  }

  // History: one index line per change, full detail in the session file. A line whose id a file has already came
  // with an earlier try at this save, which stopped and was finished since, so it is not added again (#886).
  const removals = [];
  if (history.length) {
    const sid = sessionId ?? 'local';
    const indexPath = join(root, 'history/index.jsonl');
    const ids = (names) => names.map((n) => font.glyphs[n]?.id ?? n);
    const masterName = (id) => font.masters.find((m) => m.id === id)?.name ?? id;
    // Git keeps these files, so a path in a reason is cut to the file's name; the session's undo label stays whole.
    const entries = history.map((h) => ({ id: h.id ?? ulid(now), t: h.t ?? iso, ...h, ...(h.why ? { why: shortPaths(h.why) } : {}) }));
    const linesBefore = async (path) => { const text = toText(await fs.read(path)) ?? ''; return { text, ids: new Set([...text.matchAll(/^\{"id":"([^"]+)"/gm)].map((m) => m[1])) }; };
    const inIndex = await linesBefore(indexPath);
    const index = entries.filter((h) => !inIndex.ids.has(h.id)).map((h) => JSON.stringify({ id: h.id, t: h.t, session: sid, why: h.why, glyphs: h.glyphs?.length ?? 0, glyphIds: ids(h.glyphs ?? []), masters: (h.masters ?? []).map(masterName), ...(h.fields?.length ? { fields: h.fields } : {}), outcome: h.outcome ?? 'applied' }) + '\n').join('');
    files.set(indexPath, inIndex.text + index);
    const sessionsDir = join(root, 'history/sessions');
    const sessionFile = [...existing].find((p) => p.startsWith(sessionsDir + '/') && p.endsWith(`_${sid}.jsonl`)) ?? join(sessionsDir, `${iso.replace(/[-:]/g, '').replace(/(\d{4})(\d{2})(\d{2})T(\d{4})\d{2}Z/, '$1-$2-$3T$4Z')}_${sid}.jsonl`);
    const inSession = await linesBefore(sessionFile);
    const detail = entries.filter((h) => !inSession.ids.has(h.id)).map((h) => JSON.stringify({ ...h, glyphIds: ids(h.glyphs ?? []) }) + '\n').join('');
    files.set(sessionFile, inSession.text + detail);
  }
  // Session detail past keepSessionsDays is dropped; index lines stay.
  const keep = manifest.history.keepSessionsDays;
  if (keep != null) {
    for (const p of existing) {
      const m = /history\/sessions\/(\d{4}-\d{2}-\d{2})T/.exec(p);
      if (m && p.startsWith(root + '/') && now - Date.parse(m[1]) > keep * DAY && !files.has(p)) removals.push(p);
    }
  }
  for (const [p, data] of Object.entries(extraFiles ?? {})) {
    // A checkpoint that is there came with an earlier try at this save, as a history line does: it stays as it is (#889).
    // One that is not whole counts as not there.
    if (/^history\/checkpoints\//.test(p) && existing.has(join(root, p)) && parseCheckpoint(await fs.read(join(root, p)))) continue;
    files.set(join(root, p), data);
  }
  for (const p of removeFiles ?? []) if (existing.has(join(root, p)) && !files.has(join(root, p))) removals.push(join(root, p));
  // Glyph files Stemma wrote or read that no glyph uses now; a file no contents.plist listed stays (glyphFiles.js).
  // And the kerning and groups that this open read or a save of it wrote, of a master that has none now (#1051): an undo or a restore took them away.
  const cleared = [...ufoDirs.values()].flatMap((dir) => KERNING_FILES.map((name) => join(dir, name))).filter((p) => ours?.kerning.has(p)).map((p) => join(sourcesDir, p)).filter((p) => !files.has(p) && existing.has(p));
  const unused = [...onDisk.unused(files), ...cleared];
  for (const p of unused) removals.push(p);

  // Skip files whose bytes did not change: compared with what this store last saw there, or read.
  const bytes = new Map([...files].map(([p, d]) => [p, toBytes(d)]));
  const changes = new Map();
  let unchanged = 0, compared = 0;
  const same = new Set();
  /** What is there now of each file that is written over. @type {Map<string, Uint8Array>} */
  const replaced = new Map();
  await eachFile([...files.keys()].filter((p) => existing.has(p)), async (p) => {
    const b = bytes.get(p);
    let was = disk?.get(p);
    if (was === undefined) { compared++; was = await fs.read(p); }
    if (was !== b && !sameBytes(was, b)) {
      const there = !originals || was?.length ? was : await fs.read(p); // bytes posted away look empty
      if (originals && there) replaced.set(p, there);
      return;
    }
    same.add(p);
    const kept = disk?.get(p);
    if (!kept || kept === b) return;
    bytes.set(p, kept);
    const made = glifOf.get(b);
    if (made) made.bytes = kept;
  });
  for (const [p, b] of bytes) {
    if (same.has(p)) { unchanged++; continue; }
    changes.set(p, b);
  }
  const written = [...changes.keys()];
  const opened = originals?.opened;
  // No token where there was one: the folder is another copy than the one this open has saved to (an import of the same project).
  if (opened?.token != null && tokenOnDisk == null) { opened.settled.clear(); opened.layersRead.clear(); opened.kerning.clear(); }
  const asRead = async () => {
    // Held since the open, unless somebody else has saved since. Read again, it is read from what this save has in memory.
    const now = { ...fs, list: async () => [...existing], read: async (/** @type {string} */ p) => (!existing.has(p) ? null : (same.has(p) ? bytes.get(p) : replaced.get(p)) ?? fs.read(p)) };
    // A glyph with no id of its own in its files gets one at each read, whatever the reason: such an id tells nothing of the font being saved.
    const made = new Set(), mint = () => { const id = ulid(); made.add(id); return id; };
    const again = opened?.font && opened.token === tokenOnDisk ? null : await loadProject(now, { mint });
    const was = again?.font ?? opened?.font;
    const r = await fontFiles(was, { ...place, glif: (g, layer, opts) => { const hit = glifs.get(layer); return hit && hit.glyph === g && hit.isDefault === opts.isDefault ? hit.bytes : writeGlifBytes(g, layer, opts); } });
    // A glyph keeps its id under a new name, so one whose id is gone was deleted, unless this read made that id. A list there is another object at each read.
    const ids = new Set(Object.values(font.glyphs).map((g) => g.id)), isDeleted = (/** @type {any} */ id) => id != null && typeof id !== 'object' && !made.has(id) && !ids.has(id);
    const glyphOf = glyphOfFile(r.files);
    const deleted = (/** @type {string} */ p) => { const names = glyphOf(p); return names.length > 0 && names.every((n) => isDeleted(was.glyphs[n]?.id)); };
    return { files: r.files, removed: new Set(r.onDisk.unused(r.files)), places: again && again.report.problems.flatMap((p) => (p.altered ? p.places ?? [] : [])), deleted };
  };
  const kept = opened ? await keepOriginals({ fs, root, existing, replaced, writes: changes, unused, ofFont, asRead, opened, places: originals.places ?? [], refused: originals.refused ?? [], now, slow: originals.slow }) : null;
  for (const [p, b] of kept?.files ?? []) changes.set(p, b);
  // A file of the project that has the folder's name gets another, before the journal: a stop leaves it under one of the two.
  const own = (/** @type {string} */ p) => (root ? p.slice(root.length + 1) : p), top = kept ? [...existing].filter((p) => !root || p.startsWith(`${root}/`)).map(own) : [];
  for (const name of top.filter(takesName)) {
    const to = freeName(top.map((p) => p.split('/')[0]));
    await fs.rename(join(root, name), join(root, to));
    existing.delete(join(root, name));
    existing.add(join(root, to));
    top.push(to);
    opened?.renamed.push([name, to]);
  }
  // A remembering store that finds no token writes one, so its next save can trust what it remembers
  // without listing the folder (a null token never counts as one it saw).
  const renew = changes.size > 0 || removals.length > 0 || (!!known && tokenOnDisk == null);
  const token = renew ? JSON.stringify({ saved: ulid(now) }) + '\n' : tokenOnDisk;
  if (renew) changes.set(tokenPath, toBytes(token));
  // The token is renamed before any other file, so a save that dies part way has always changed it.
  try { await writeBatch(fs, root, changes, removals, { first: tokenPath, batch }); batch.landed = true; } finally {
    if (opened && batch.landed) {
      opened.font = null;
      opened.token = token;
      for (const p of [...files.keys(), ...removals]) opened.settled.add(p);
      for (const p of files.keys()) if (KERNING_FILES.includes(basename(p))) opened.kerning.add(relative(sourcesDir, p));
      for (const p of cleared) opened.kerning.delete(relative(sourcesDir, p)); // one that comes there now is somebody else's
      opened.untold = addKept(opened.untold, kept && { ...kept.kept, ...(opened.renamed.length ? { renamed: opened.renamed } : {}) });
      if (kept) opened.renamed = [];
    }
  }
  if (known) {
    // The batch is on disk: remember what is there now.
    const next = disk ?? new Map();
    for (const [p, b] of bytes) next.set(p, b);
    for (const p of removals) next.delete(p);
    known.disk = next;
    known.token = token;
    // The folder as this batch left it: what was there, with what it wrote, less what it removed.
    const listing = existing;
    for (const p of changes.keys()) listing.add(p);
    for (const p of removals) listing.delete(p);
    known.listing = listing;
  }
  return { root, written, unchanged, removed: removals, manifest, unknownWords: mergedWords, glyphIds: Object.fromEntries(Object.values(font.glyphs).map((g) => [g.name, g.id])), compared, full: !disk, listed: !trusted, ufoDirs: nextDirs };
}

/**
 * What a save writes from the font itself: the designspace and its UFOs, stemma.json and the settings. Nothing is written.
 * @param {any} font
 * @param {{ fs: any, root: string, existing: Set<string>, disk: Map<string, Uint8Array> | null, now: number, isOurs: (folder: string) => boolean, glif: (g: any, layer: any, opts: { isDefault: boolean }) => any }} place
 */
async function fontFiles(font, { fs, root, existing, disk, now, isOurs, glif }) {
  const sourcesDir = sourcesDirOf(font, root);
  // A master with no folder yet gets a free one. The disk is asked, since a save that trusts what it remembers lists nothing.
  const settled = new Set(font.masters.map((m) => ownUfoDir(font, m)?.toLowerCase()).filter(Boolean)).size === font.masters.length;
  /** @type {Set<string>} */
  const inSources = new Set();
  // A folder with no file in it is nobody's: a save undone before its journal was ready leaves its new folders empty.
  if (!settled) for (const p of await fs.children(sourcesDir)) if (!p.endsWith('/') || await holdsFile(fs, join(sourcesDir, p.slice(0, -1)))) inSources.add(p.replace(/\/$/, '').toLowerCase());
  const ufoDirs = ufoDirsOf(font, (dir) => inSources.has(dir.toLowerCase()));
  const onDisk = await glyphFilesOnDisk(fs, existing, { sourcesDir, masterDirs: ufoDirs.values(), disk, isOurs });
  const { files, designspace } = writeSources(font, sourcesDir, { ufoDirs, glif, takenIn: onDisk.takenIn, mayKeepName: onDisk.mayKeepName, layerFolders: onDisk.layerFolders, isFolderTaken: onDisk.isFolderTaken });
  const manifest = manifestOf(font.project?.manifest ?? {}, font, relative(root, designspace), now);
  files.set(join(root, 'stemma.json'), json(manifest));
  const { fontSettings, agentSettings, treatments } = settingsFiles(font);
  files.set(join(root, 'settings/font.json'), json(fontSettings));
  files.set(join(root, 'settings/agent.json'), json(agentSettings));
  files.set(join(root, 'settings/treatments.json'), json(treatments));
  return { files, sourcesDir, ufoDirs, manifest, onDisk };
}

/** The folder a save writes a font's designspace and UFOs into, under the project folder root. */
function sourcesDirOf(font, root) {
  const ds = font.project?.manifest?.sources?.designspace;
  return font.project?.dir != null && ds ? dirname(join(root, ds)) : join(root, 'sources');
}

// ---------------------------------------------------------------- journal

/**
 * first: a path of changes renamed into place before any other (SAVE_TOKEN). batch.landed is set once the journal is
 * ready. If the write that says so throws, the journal is read back; if that throws too it counts as not ready, so
 * words are at worst counted twice, never lost.
 */
async function writeBatch(fs, root, changes, removals, { first = null, batch = null } = {}) {
  if (!changes.size && !removals.length) return;
  const journal = join(root, JOURNAL);
  const files = [...changes.keys()];
  await fs.write(journal, JSON.stringify({ begin: Date.now(), files, remove: removals }) + '\n');
  await eachFile(changes, ([p, bytes]) => fs.write(p + TMP, bytes));
  try {
    await fs.write(journal, JSON.stringify({ begin: Date.now(), files, remove: removals }) + '\n' + JSON.stringify({ ready: true }) + '\n');
  } catch (err) {
    if (batch) batch.landed = await readJournal(fs, root).then((j) => !!j?.ready, () => false);
    throw err;
  }
  if (batch) batch.landed = true;
  if (first && changes.has(first)) await fs.rename(first + TMP, first);
  await eachFile(files.filter((p) => p !== first), (p) => fs.rename(p + TMP, p));
  await eachFile(removals, (p) => fs.remove(p));
  await fs.remove(journal);
}

/** The batch a save journal names, and whether its files were all written; null with no journal. */
async function readJournal(fs, root) {
  const text = toText(await fs.read(join(root, JOURNAL)));
  if (text == null) return null;
  const lines = text.trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } });
  return { begin: lines.find((l) => l?.begin), ready: lines.some((l) => l?.ready) };
}

/**
 * The project folder of a save cut short while it put stemma.json in place: a rename can take the old file away
 * first (fs.js), so for that moment only the temp file is there. Null where none is, where the save had not
 * written every temp file, since then stemma.json was not touched, or where the journal names another folder's.
 * @param {any} fs @param {string[]} paths every path that may be such a temp file
 */
export async function cutSaveRoot(fs, paths) {
  for (const p of paths) {
    if (basename(p) !== `stemma.json${TMP}`) continue;
    const left = await readJournal(fs, dirname(p));
    if (left?.ready && left.begin?.files?.includes(join(dirname(p), 'stemma.json'))) return dirname(p);
  }
  return null;
}

/** The text of a project's stemma.json, or of the one a save cut short was putting in place (cutSaveRoot). @param {any} fs @param {string} root */
export async function manifestText(fs, root) {
  const path = join(root, 'stemma.json');
  return toText((await fs.read(path)) ?? (await fs.read(path + TMP)));
}

/** Finish or roll back a save that was interrupted. Returns 'finished', 'rolled back' or null. */
export async function recoverJournal(fs, root) {
  const journal = join(root, JOURNAL);
  const left = await readJournal(fs, root);
  if (!left) return null;
  const { begin, ready } = left;
  if (!begin) { await fs.remove(journal); return null; }
  for (const p of begin.files ?? []) {
    const tmp = await fs.read(p + TMP);
    if (tmp == null) continue;
    if (ready) await fs.rename(p + TMP, p);
    else await fs.remove(p + TMP);
  }
  if (ready) for (const p of begin.remove ?? []) await fs.remove(p);
  await fs.remove(journal);
  return ready ? 'finished' : 'rolled back';
}

// ---------------------------------------------------------------- trees

/** Read files into a Map of path -> bytes. */
export async function readTree(fs, paths) {
  const read = new Map();
  await eachFile(paths, async (p) => { const d = await fs.read(p); if (d != null) read.set(p, d); });
  // In the order asked for, whatever order the reads finished in.
  return new Map(paths.filter((p) => read.has(p)).map((p) => [p, read.get(p)]));
}

/** Every file of the workspace except cache/ and temp files, and those in except: what a zip or a linked folder gets. @param {any} fs @param {Set<string>} [except] */
export async function exportTree(fs, except = new Set()) {
  const paths = (await fs.list()).filter((p) => !/(^|\/)cache\//.test(p) && !p.endsWith(TMP) && !except.has(p));
  return readTree(fs, paths);
}

function withExtraFile(fs, path, text) {
  const bytes = toBytes(text);
  return { ...fs, read: (p) => (normalize(p) === path ? Promise.resolve(bytes) : fs.read(p)) };
}
