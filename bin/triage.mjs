// stemma triage FONT: why a font will not open (docs/design/triage.md, step 4). An open stops at the first file it cannot
// read; this names every one in one run, with its place, what is wrong and what a person can do. It writes nothing.
//
// The font is first opened as the binary opens it, in memory: when that works, the font opens, and what the open reports is
// listed. When it does not, the same readers go over the files again and past each fault (src/store/fileFaults.js), and
// where stemma.json or the designspace is at fault, one made from the files that are there stands in for it.
//
// A reader stops at a file's first fault, so a second one in that file shows after the first is mended. A .glyphs file, a
// compiled font and a zip that cannot be unpacked are one file each, so there it is one fault at a time; the answer says so.
//
// Exports: triage (the answer, as --json prints it), triageText (the same for a person).

import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { openSource, readPastFaults, createNodeFS } from './host.mjs';
import { nodeCollections } from './collections.mjs';
import { shortLine, problemLines } from './terminal.mjs';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { useSurface } from '../src/surfaces/index.js';
import { createFileService } from '../src/store/files.js';
import { createProjectStore } from '../src/store/store.js';
import { createMemoryFS } from '../src/store/fs.js';
import { FORMAT, FORMAT_VERSION, designspaceOf, findProjectRoot, findSources, loadProject } from '../src/store/project.js';
import { findPackage, readPackage } from '../src/store/glyphsApp/package.js';
import { readGlyphsData } from '../src/store/glyphsApp/readGlyphs.js';
import { parseOpenStep } from '../src/store/glyphsApp/openstep.js';
import { isOriginals } from '../src/store/originals.js';
import { hidePlaces } from '../src/store/places.js';
import { unzipTree } from '../src/store/zip.js';
import { dirname, join, relative, toBytes, toText } from '../src/formats/filePaths.js';

/** @typedef {import('../src/store/openingReport.js').OpeningProblem} OpeningProblem */
/** @typedef {import('../src/store/fileFaults.js').FileFaults} FileFaults */
/** A file that stops the open: file is null when the open does not say which. line and column where the file has such a place. @typedef {{ file: string | null, problem: string, fix: string, line?: number, column?: number }} Stop */
/** Something the open leaves out or misreads and does not say. @typedef {{ file: string, problem: string }} Unsaid */
/** @typedef {{ path: string, opens: boolean, stops: Stop[], problems: OpeningProblem[], unsaid: Unsaid[], notes: string[] }} Triage */
/** What there is to read. @typedef {{ tree: Map<string, any>, faults: FileFaults, notRead: Map<string, string>, disk?: { at: string, name: string } }} Found disk: the folder given, where there is one, and what its paths begin with */

const GOOD_COPY = 'put back a good copy, from a backup or from git';
const FIX = {
  text: `Mend the place named in a text editor, or ${GOOD_COPY}.`,
  empty: `There is nothing in it to mend: ${GOOD_COPY}.`,
  missing: 'Put it back, from a backup or from git, or mend its name in the file that lists it.',
  manifest: 'Put it back, from a backup or from git, or bring the sources into a new project: stemma New.stemma --from FOLDER.',
  designspace: 'Put it back, from a backup or from git, or mend its name in stemma.json (sources.designspace).',
  encoding: 'Save it again as UTF-8, in a text editor.',
  allowed: 'Give yourself permission to read it (chmod u+r, and u+rx for a folder).',
  entry: 'Put a file of that name there, with what belongs in it.',
  folderEntry: 'Put the folder itself there, with its files.',
  outside: 'Move the UFO into the folder that holds the designspace, and give its new place in the designspace (filename).',
  cache: 'Move the UFO into a folder with another name, and give its new place in the designspace (filename).',
  spelled: 'Write its name in the designspace as it is on the disk, letter for letter.',
  accents: 'Copy its name from the disk into the designspace: typed by hand it can look right and still differ.',
  unread: `It cannot be mended as text: ${GOOD_COPY}, or move it out of the folder if the font does not need it.`,
  font: `Make it again where it came from (a new export or a new zip), or ${GOOD_COPY}.`,
};
/** The kinds of problem that one file shows by itself. The others compare files, so with one of those unread they can be wrong. */
const OF_ONE_FILE = new Set(['unread', 'missing', 'format', 'unlisted']);
/** Files that are text, and a folder with such a name. */
const TEXT = /\.(glif|plist|designspace|json|glyph|glyphs|fea|md)$/i;
const AS_FOLDER = /^(.*?\.(?:glif|plist|designspace|json|glyph|fea))\//i;

const isFolderOf = (/** @type {string} */ p, /** @type {string} */ folder) => folder === '.' || p === folder || p.startsWith(`${folder}/`);
/** The folders the disk would not list. @param {FileFaults} faults */
const unreadFolders = (faults) => [...faults].filter(([, err]) => /** @type {any} */ (err).syscall === 'scandir').map(([p]) => p);
/** Whether a folder with these files is meant as a font. @param {string} name @param {string[]} paths */
const isFont = (name, paths) => /\.(stemma|ufo|glyphspackage)$/.test(name) || findProjectRoot(paths) !== null || !!findSources(paths) || findPackage(paths) !== null;

/** Where an error of a parser is. @param {any} error @param {string} text @returns {{ line?: number, column?: number }} */
function placeOf(error, text) {
  for (let e = error; e; e = e.cause) {
    if (Number.isInteger(e.offset)) { const before = text.slice(0, e.offset).split('\n'); return { line: before.length, column: before[before.length - 1].length + 1 }; }
    const said = /\bline (\d+)(?: column (\d+))?/.exec(e.message); // JSON.parse, where it says so, and a .glyphs file's reader
    if (said) return { line: Number(said[1]), ...(said[2] ? { column: Number(said[2]) } : {}) };
  }
  return {};
}

/** What an entry that is not read is, in words. @param {string} kind */
const entryText = (kind) => ({ folder: 'is a folder where a file belongs', 'broken link': 'is a link that leads nowhere', link: 'is a link, and Stemma does not follow links' }[kind] ?? 'is not a file');

/** @param {string} file @param {any} error @param {any} data its bytes, undefined when it could not be read @param {string | undefined} entry what is there in its place @returns {Stop} */
function stopOf(file, error, data, entry) {
  const said = String(error.message);
  if (entry) return { file, problem: entryText(entry), fix: error.missingUFO === file ? FIX.folderEntry : FIX.entry };
  if (['EACCES', 'EPERM'].includes(error.code)) return { file, problem: 'may not be read: permission denied', fix: FIX.allowed };
  if (error.code || error instanceof RangeError) return { file, problem: said, fix: FIX.unread };
  if (data == null) return { file, problem: said, fix: error.fix ?? (file === 'stemma.json' ? FIX.manifest : FIX.missing) };
  const bytes = toBytes(data);
  if (!bytes.length) return { file, problem: 'is empty', fix: FIX.empty };
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return { file, problem: 'is written in UTF-16, and Stemma reads UTF-8', fix: FIX.encoding };
  if (!bytes.some((/** @type {number} */ b) => b)) return { file, problem: 'holds only zeros, as a file does that was not written to the end', fix: FIX.empty };
  return { file, problem: (said.startsWith(file) ? said.slice(file.length).replace(/^:? /, '') : said).replace(/ at offset \d+$/, ''), fix: FIX.text, ...placeOf(error, toText(bytes)) };
}

/** The folder a font's UFOs are read in, which is the one of its designspace. @param {Map<string, any>} tree @returns {string} */
function sourcesFolder(tree) {
  const paths = [...tree.keys()], root = findProjectRoot(paths);
  let named;
  if (root !== null) try { named = JSON.parse(toText(tree.get(join(root, 'stemma.json'))) ?? '').sources.designspace; } catch { /* a manifest at fault */ }
  return dirname(typeof named === 'string' && named ? join(root ?? '', named) : findSources(paths)?.designspace ?? ''); // the designspace that is there stands in, as in readAll
}

/**
 * A UFO on disk by its metainfo.plist, under the name given or one the disk takes for the same and Stemma does not: upper and
 * lower case, or an accent. Its path as the disk spells it, or link: the first link on the way, past which nothing is looked at. Null when there is none.
 * @param {string} dir @param {string} ufo @returns {Promise<{ path: string, link?: boolean } | null>}
 */
async function onDisk(dir, ufo) {
  const fold = (/** @type {string} */ s) => s.normalize('NFC').toLowerCase(), own = [];
  for (const step of ufo.split('/')) {
    const entries = await readdir(resolve(dir, ...own), { withFileTypes: true }).catch(() => []), entry = entries.find((e) => e.name === step) ?? entries.find((e) => fold(e.name) === fold(step));
    if (!entry) return null;
    own.push(entry.name);
    if (entry.isSymbolicLink()) return { path: own.join('/'), link: true };
  }
  return await lstat(resolve(dir, ...own, 'metainfo.plist')).catch(() => null) ? { path: own.join('/') } : null;
}

/**
 * Why a UFO that the open calls missing was not read, when it is not missing: it is outside the folder it is read in, a link is
 * on the way to it, it is in a folder called cache, or the disk spells its name another way. Null when it is missing.
 * @param {string} file the UFO @param {Found} found @returns {Promise<Stop | null>}
 */
async function thereAfterAll(file, { tree, notRead, disk }) {
  const inTree = tree.has(join(file, 'metainfo.plist')), beyond = disk?.name ? !isFolderOf(file, disk.name) : file.startsWith('../');
  if (beyond) return { file, problem: 'is outside the folder of the designspace that lists it, and Stemma reads the UFOs in that folder only. It was not looked for', fix: FIX.outside };
  if (inTree) return isFolderOf(file, sourcesFolder(tree) || '.') ? null : { file, problem: 'is there, but outside the folder of the designspace that lists it, and Stemma reads the UFOs in that folder only. What is in it was not read', fix: FIX.outside };
  const own = disk?.name ? file.slice(disk.name.length + 1) : file, there = disk ? await onDisk(disk.at, own) : null, path = there && join(disk?.name ?? '', there.path);
  const entry = [join(file, 'metainfo.plist'), ...(path && there.link ? [path] : [])].find((p) => notRead.has(p));
  if (entry) return { file: entry, problem: entryText(/** @type {string} */ (notRead.get(entry))), fix: entry === path ? FIX.folderEntry : FIX.entry };
  if (!path || there.link) return null;
  const alike = path.normalize('NFC') === file.normalize('NFC');
  if (path !== file) return { file, problem: `is there under a name that is written another way: ${path}${alike ? ', which looks the same and has its accents stored in another way' : ''}`, fix: alike ? FIX.accents : FIX.spelled };
  return /(^|\/)cache\//.test(own) ? { file, problem: 'is there, but in a folder called cache, which Stemma does not read', fix: FIX.cache } : null;
}

/** The file service of a session of its own, on projects in memory. @param {string} path */
function filesInMemory(path) {
  useSurface('claude-code');
  /** @type {any} */
  const store = createProjectStore(createMemoryFS(), { locks: null });
  const { collectionContext, readCollection } = nodeCollections(path);
  store.readCollection = readCollection;
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const files = createFileService({ store, session, collectionContext });
  files.markSaved();
  return { files, session };
}

/** The sources a font's folder has besides one designspace, as a designspace. @param {string[]} paths @param {string} at the designspace's path @returns {string | null} */
function standIn(paths, at) {
  const dir = dirname(at), found = findSources(paths.filter((p) => !p.endsWith('.designspace') && (!dir || p.startsWith(`${dir}/`))));
  return found?.ufos?.length ? designspaceOf(found.ufos.map((u) => relative(dir, u))) : null;
}

/**
 * Every file that stops the open, by the readers an open uses, going on past each.
 * @param {Found} found @param {{ project: boolean }} opts project: it must have a stemma.json at its top
 * @returns {Promise<{ faults: FileFaults, problems: OpeningProblem[], notes: string[], other: any }>} other: an error that says no file, past which nothing was read
 */
async function readAll({ tree: given, faults: refused }, { project }) {
  let tree = new Map(given);
  /** Those of the disk, then stemma.json and the designspace; the rest are found again each time round. */
  const faults = new Map(refused), stood = new Set(), notes = [];
  const paths = [...tree.keys()].filter((p) => !isOriginals(p));
  /** @param {string} root @returns {string | null} */
  const manifest = (root) => {
    const own = paths.filter((p) => !root || p.startsWith(`${root}/`)), at = findSources(own)?.designspace ?? join(root, 'sources/none.designspace');
    if (!tree.has(at)) { const text = standIn(own, at); if (text == null) return null; tree.set(at, text); }
    return JSON.stringify({ format: FORMAT, formatVersion: FORMAT_VERSION, sources: { designspace: relative(root, at) } });
  };
  if (project && !tree.has('stemma.json')) {
    if (!faults.has('stemma.json')) faults.set('stemma.json', new Error('is missing, so the folder is no Stemma project'));
    const text = manifest('');
    if (text != null) tree.set('stemma.json', text);
  }
  if (!paths.some((p) => /(^|\/)stemma\.json$/.test(p)) && !tree.has('stemma.json') && !findSources(paths)) {
    const pkg = findPackage(paths) ?? [...new Set(paths.map((p) => /^(.*?\.glyphspackage)\//.exec(p)?.[1]))].find(Boolean);
    if (pkg != null) readGlyphFiles(tree, pkg, faults);
    return { faults, problems: [], notes, other: null };
  }
  for (;;) {
    const now = new Map(faults);
    try {
      const { report } = await loadProject(createMemoryFS(tree, { copies: false }), { faults: now });
      const root = findProjectRoot([...tree.keys()]) ?? '';
      return { faults: now, problems: stillTrue(report.problems, now, root), notes, other: null };
    } catch (err) {
      const { file } = /** @type {any} */ (err);
      if (!file) return { faults: now, problems: [], notes, other: err };
      if (!faults.has(file)) faults.set(file, tree.has(file) ? /** @type {Error} */ (err) : Object.assign(/** @type {Error} */ (err), { fix: FIX.designspace }));
      const isManifest = /(^|\/)stemma\.json$/.test(file), text = stood.has(file) ? null : isManifest ? manifest(dirname(file)) : standIn(paths, file);
      for (const [f, e] of now) if (!faults.has(f) && text == null) faults.set(f, e);
      if (text == null) return { faults, problems: [], notes: [...notes, `Nothing that ${file} leads to could be read without it, so there may be more.`], other: null };
      stood.add(file);
      tree = new Map(tree).set(file, text);
      if (isManifest && paths.filter((p) => p.endsWith('.designspace')).length > 1) notes.push(`${file} could not be used, and there is more than one designspace: ${JSON.parse(text).sources.designspace} was read. If that is not the font's, look again once ${file} is mended.`);
      if (!isManifest) notes.push(`${file} could not be used, so every UFO beside it was read, also one it does not list. What is in the designspace itself was not looked at.`);
    }
  }
}

/**
 * The files of a .glyphspackage that cannot be read, or not made into a font. Each glyph is made into one by itself, since the
 * whole stops at the first that cannot be, and says which glyph it is but not which file.
 * @param {Map<string, any>} tree @param {string} pkg the package's folder @param {FileFaults} faults gets them
 */
function readGlyphFiles(tree, pkg, faults) {
  const doc = readPackage(tree, pkg, faults), info = join(pkg, 'fontinfo.plist');
  if (faults.has(info)) return;
  try { readGlyphsData({ ...doc, glyphs: [] }, { fileName: info }); } catch (err) { faults.set(info, /** @type {Error} */ (err)); return; }
  for (const [p, data] of tree) if (p.startsWith(join(pkg, 'glyphs/')) && p.endsWith('.glyph') && !faults.has(p)) {
    try { readGlyphsData({ ...doc, glyphs: [parseOpenStep(toText(data))] }, { fileName: p }); } catch (err) { faults.set(p, /** @type {Error} */ (err)); }
  }
}

/** The problems that hold whatever is in the files that could not be read. @param {OpeningProblem[]} problems @param {FileFaults} faults @param {string} root the project's */
function stillTrue(problems, faults, root) {
  const blind = [...faults.keys()].some((f) => /\.(designspace|json)$|(^|\/)lib\.plist$/.test(f)); // which is the default master is in these
  const files = new Set(faults.keys()), folders = unreadFolders(faults);
  const isGone = (/** @type {string} */ p) => files.has(p) || folders.some((f) => isFolderOf(p, f));
  return problems.filter(({ places = [] }) => places.every(({ kind, file, at }) => {
    const path = join(root, file);
    return OF_ONE_FILE.has(kind) && !isGone(path) && !(kind === 'unlisted' && files.has(join(dirname(path), 'contents.plist'))) && !(blind && at?.includes('defaultMaster'));
  }));
}

/** What the open leaves out or misreads without a word. @param {Found} found @param {Set<string | null>} said the files named already @returns {Unsaid[]} */
function unsaidOf({ tree, notRead }, said) {
  const out = [...notRead].filter(([file]) => !said.has(file)).map(([file, kind]) => ({ file, problem: `${entryText(kind)}, so it is not read` }));
  const strict = new TextDecoder('utf-8', { fatal: true });
  for (const [file, data] of tree) if (TEXT.test(file) && !said.has(file) && !isOriginals(file)) {
    try { strict.decode(data); } catch { out.push({ file, problem: 'is not all UTF-8, so some of its letters are read as \ufffd. Save it as UTF-8' }); }
  }
  return out;
}

/**
 * Look at a font that may not open. path: what the binary takes as its folder or after --from. Throws when there is
 * nothing there or it is no font at all.
 * @param {string} path @returns {Promise<Triage>}
 */
export async function triage(path) {
  const at = resolve(path), name = basename(at);
  const s = await stat(at).catch((err) => { throw new Error(`triage: ${path}: ${err.code === 'ENOENT' ? 'no such file or folder' : err.message}`); });
  if (!s.isDirectory()) return triageFile(path, at, name);
  const project = name.endsWith('.stemma');
  const read = await readPastFaults(at, project ? '' : name);
  /** @type {Found} */
  const found = { tree: new Map(/** @type {[string, any][]} */ (read.files)), faults: read.faults, notRead: read.notRead, disk: { at, name: project ? '' : name } };
  for (const p of found.tree.keys()) { const folder = AS_FOLDER.exec(p)?.[1]; if (folder) found.notRead.set(folder, 'folder'); }
  if (!found.faults.size && !isFont(name, [...found.tree.keys()])) throw new Error(`triage: ${path} holds no font: no stemma.json, designspace, UFO or .glyphspackage`);
  const open = async () => {
    const { files, session } = filesInMemory(at), { problems } = await files.openFiles({ files: [...found.tree], handle: project ? createNodeFS(at) : null, name });
    // The project in memory has a folder of its own, and a copy of a font's sources in it; a person looks for a file where it is.
    const from = findSources([...found.tree.keys()]), own = `${session.font.project.dir}/`, copied = `${own}sources/`, isCopy = findProjectRoot([...found.tree.keys()]) === null;
    const there = (/** @type {string} */ file) => (isCopy && file.startsWith(copied) ? join(dirname(from?.designspace ?? from?.ufos?.[0] ?? ''), file.slice(copied.length)) : file.startsWith(own) ? file.slice(own.length) : file);
    return problems.map((/** @type {OpeningProblem} */ p) => (p.file ? { ...p, file: there(p.file) } : p));
  };
  return answer(path, found, project, found.faults.size || (project && !found.tree.has('stemma.json')) ? null : open);
}

/** @param {string} path @param {Found} found @param {boolean} project @param {(() => Promise<OpeningProblem[]>) | null} open what the open reports; null when the disk has already refused it @returns {Promise<Triage>} */
async function answer(path, found, project, open) {
  /** @type {any} */
  let error = null;
  if (open) try {
    return { path, opens: true, stops: [], problems: await open(), unsaid: unsaidOf(found, new Set()), notes: [] };
  } catch (err) { error = err; }
  const { faults, problems, notes, other } = await readAll(found, { project });
  const folders = unreadFolders(faults);
  const stops = [];
  for (const [p, err] of faults) if (!folders.some((f) => f !== p && isFolderOf(p, f))) {
    const entry = found.notRead.get(p);
    const stop = (entry || /** @type {any} */ (err).missingUFO !== p ? null : await thereAfterAll(p, found)) ?? stopOf(p, err, found.tree.get(p), entry);
    if (!stops.some((x) => x.file === stop.file)) stops.push(stop); // one link can keep several UFOs from being read
  }
  if (!stops.length || other) {
    const why = other ?? error;
    stops.push({ file: null, problem: String(why.message), fix: 'Mend what the message names.' });
    notes.push('The open does not say which file this is in, and nothing after it was read, so there may be more.');
  }
  if (stops.some((x) => x.fix === FIX.text)) notes.push('A file is read up to its first fault, so one that is mended can show another.');
  if (project) notes.push('Skills, proposals, samples and references are read once the font opens, and were not looked at.');
  hidePlaces(problems);
  return { path, opens: false, stops, problems, unsaid: unsaidOf(found, new Set(stops.map((x) => x.file))), notes };
}

/** A font that is one file. @param {string} path @param {string} at @param {string} name @returns {Promise<Triage>} */
async function triageFile(path, at, name) {
  if (extname(name) === '.designspace') throw new Error(`triage: ${path}: give the folder it is in, which has its UFOs too: ${dirname(path) || '.'}`);
  /** @type {any} */
  let error;
  try {
    const { problems } = await openSource(filesInMemory(at).files, at);
    return { path, opens: true, stops: [], problems, unsaid: unsaidOf({ tree: new Map([[name, await readFile(at)]]), faults: new Map(), notRead: new Map() }, new Set()), notes: [] };
  } catch (err) { error = err; }
  if (error.notAFont) throw new Error(error.message.replace('--from ', 'triage: '));
  const data = await readFile(at).catch(() => null); // the error in hand says why
  if (extname(name) === '.zip' && data) {
    const tree = await unzipTree(data).catch((err) => { error = err; return null; });
    if (tree && !isFont('', [...tree.keys()])) throw new Error(`triage: ${path} holds no font: no stemma.json, designspace, UFO or .glyphspackage`);
    if (tree) return answer(path, { tree, faults: new Map(), notRead: new Map() }, false, async () => { throw error; });
  }
  const stop = stopOf(name, error, data ?? undefined, undefined);
  if (extname(name) !== '.glyphs' && stop.fix === FIX.text) Object.assign(stop, { fix: FIX.font, problem: stop.problem.replace(/^could not be opened: /, '') });
  return { path, opens: false, stops: [stop], problems: [], unsaid: [], notes: [`${name} is one file, and it is read up to its first fault. When that is mended, it can show another.`] };
}

const many = (/** @type {number} */ n, /** @type {string} */ one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The answer for a person: what stops the open, by what to do about it, and apart from that what does not. @param {Triage} found @returns {string} */
export function triageText({ path, opens, stops, problems, unsaid, notes }) {
  const files = stops.filter((s) => s.file !== null).length, out = [opens ? `${shortLine(path)} opens.` : `${shortLine(path)} does not open.${files ? ` ${many(files, 'file')} to mend:` : ''}`];
  for (const fix of new Set(stops.map((s) => s.fix))) {
    out.push('', fix);
    for (const { file, line, column, problem } of stops.filter((s) => s.fix === fix)) {
      const place = [line && `line ${line}`, column && `column ${column}`].filter(Boolean).join(', ');
      out.push(`  ${shortLine(`${file ?? ''}${place && !/\bline \d/.test(problem) ? `, ${place}` : ''}${file ? ': ' : ''}${problem}`)}`);
    }
  }
  if (problems.length) out.push('', `${opens ? 'Opening it reports' : 'Opening it would also report, without stopping,'} ${many(problems.length, 'problem')}:`, ...problemLines(problems).map((l) => `  ${l}`));
  if (unsaid.length) out.push('', `${many(unsaid.length, 'thing')} an open does not say:`, ...unsaid.map((u) => `  ${shortLine(`${u.file} ${u.problem}`)}`));
  if (notes.length) out.push('', ...notes.map(shortLine));
  return out.join('\n');
}
