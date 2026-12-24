// Opening in the files service: the projects saved in this browser (list, open, delete, storage),
// picked folders, .glyphs files and zips, a new family, save as, and loading an opened font into the
// session. Split from files.js. The open hooks here read each master's feature code and the images
// the layers trace over.

import { defaultMasterOf } from '../core/model.js';
import { feaDefinesCalt } from '../core/alternates.js';
import { ensureGlyphIds } from './project.js';
import { hidePlaces } from './places.js';
import { donorDir, ownUfoDir, writeSources } from './ufo.js';
import { runStepsOnFont } from '../core/compose.js';
import { join, dirname } from '../formats/filePaths.js';
import { backgroundImageHashes, attachmentCandidates } from '../core/backgroundImage.js';

/**
 * The open and project-list tools over a file service's store, session, save state and samples.
 * @param {{ store: any, session: any, now: () => number, newSessionId: () => string, attachments: any, tell: (message: string) => void, hooks: { beforeSave: Array<(extra: any) => Promise<void>>, beforeOpen: Array<(opening: object) => void>, openEnded: Array<(opening: object) => void>, afterOpen: Array<(out: any, opened: any) => Promise<void>> }, saved: ReturnType<typeof import('./fileSave.js').saveState>, proof: ReturnType<typeof import('./proofSamples.js').proofSamples>, projectId: () => string | null }} parts
 */
export function openingTools({ store, session, now, newSessionId, attachments, hooks, saved, proof, projectId, tell }) {
  const { dirty, pendingHistory } = saved;
  let requested = 0;
  function requireLatest(ticket) {
    if (ticket !== requested) throw new Error('Another project open superseded this one');
  }

  /**
   * Save as a new project (#88: a Height experiment made from a Width family). The open font, with
   * any unsaved changes, is written as a copy with its own id, family name and folder, and the copy
   * is then opened as if from the project list (a fresh undo history, no linked folder). The
   * original stays exactly as it was last saved, with its link. Nothing in the session changes
   * until the copy is saved; if anything fails, the half-made copy is removed and the session is
   * left on the original as it was.
   * @param {{ familyName?: string }} [req]
   */
  async function saveAs({ familyName } = {}) {
    const name = String(familyName ?? '').trim();
    if (!name) throw new Error('save --as: give the copy a family name, such as save --as "Brisa Height"');
    if (name === session.font.familyName) throw new Error(`save --as: the copy needs a name other than ${name}, so its folder and exports are its own`);
    if (session.font.project?.readOnly) throw new Error('save --as: this project is open read-only.');
    const ticket = ++requested;
    const taken = (await store.list()).find((p) => p.name === name);
    requireLatest(ticket);
    if (taken) throw new Error(`save --as: a project called ${name} is already saved here (${taken.id}); pick another name, or open that one`);
    const from = projectId();
    ensureGlyphIds(session.font);
    // The copy keeps the source file names the original uses, so its sources folder holds one set:
    // a font never reloaded from disk has no file names yet and would get new ones from the new family.
    const { designspace, ufoDirs } = writeSources(session.font, '');
    // Its folders are in the copy too; a master not saved yet has none.
    const own = Object.fromEntries(session.font.masters.filter((/** @type {any} */ m) => ownUfoDir(session.font, m)).map((/** @type {any} */ m) => { const dir = /** @type {string} */ (ufoDirs.get(m.id)); return [m.id, { [dir.toLowerCase()]: dir }]; }));
    const pinned = {
      ...session.font,
      masters: session.font.masters.map((m) => ({ ...m, ufo: { ...(m.ufo ?? {}), dir: ufoDirs.get(m.id), ...(m.ufo?.copyFrom ? { copyFrom: donorDir(session.font, m, ufoDirs) } : {}) } })),
      designspace: { ...(session.font.designspace ?? {}), file: designspace },
    };
    // The rename runs on the copy only, outside the undo history and never as a proposal.
    const renamed = runStepsOnFont(session.registry, pinned, defaultMasterOf(pinned).id, [{ op: 'setFamilyName', args: { familyName: name } }]).font;
    const pending = pendingHistory();
    let copy = null;
    try {
      if (from) copy = await store.copy({ projectId: from, familyName: name, now: now() });
      requireLatest(ticket);
      const font = { ...renamed, project: copy ? { dir: copy.root, manifest: copy.manifest, ufoDirs: own } : null };
      const extra = { extraFiles: {}, removeFiles: [], newProject: true };
      for (const fn of hooks.beforeSave) await fn(extra);
      requireLatest(ticket);
      // Images not yet on disk go with the copy: those sent while this project was open, and those its layers trace over.
      Object.assign(extra.extraFiles, attachments?.pending(backgroundImageHashes(font)) ?? {});
      const words = session.words;
      const r = await store.save({ font, history: [...pending.map((x) => x.line), { why: `Save as ${name}`, glyphs: [], masters: [], fields: ['familyName'], outcome: 'applied' }], sessionId: newSessionId(), now: now(), ...extra, ...(words ? { unknownWords: words.toJSON(), unknownWordsBase: words.base() } : {}), ...saved.openForOriginals(/** @type {any} */ (extra).unread) });
      const notice = saved.copyNotice(r.originals);
      copy = null; // durable now, never trash a completed copy if a later open supersedes it
      const loaded = await store.load({ projectId: r.projectId });
      requireLatest(ticket);
      const out = await opened(loaded, from ? `a copy of ${session.font.familyName}` : 'a new project');
      if (notice) tell(notice);
      return { ...out, saved: r.root, copiedFrom: from, familyName: name, note: from ? 'The copy is open now; the original is unchanged.' : 'Saved as a new project.', ...(notice ? { notice, kept: r.originals.files } : {}) };
    } catch (err) {
      const id = copy?.projectId;
      if (id) {
        try { await store.remove({ projectId: id }); } catch (e) { err.message += ` (the half-made copy ${id} could not be removed: ${e.message}; delete it from the project list)`; }
      }
      throw err;
    }
  }

  /** Projects saved in this browser: [{ id, name, current }]. */
  async function list() {
    return (await store.list()).map((p) => ({ id: p.id, name: p.name, current: p.id === projectId() }));
  }

  /**
   * A saved project by id or name: exactly one, or an error that lists what is saved.
   * @param {string | undefined} project
   * @param {string} verb
   */
  async function findProject(project, verb) {
    const all = await store.list();
    if (!project) throw new Error(`${verb}: name a project. Saved here: ${all.map((p) => `${p.name} (${p.id})`).join(', ') || 'none'}`);
    let hits = all.filter((p) => p.id === project);
    if (!hits.length) hits = all.filter((p) => p.name.toLowerCase() === String(project).toLowerCase());
    if (!hits.length) throw new Error(`${verb}: no project "${project}" in this browser. Saved here: ${all.map((p) => `${p.name} (${p.id})`).join(', ') || 'none'}`);
    if (hits.length > 1) throw new Error(`${verb}: ${hits.length} projects are called "${project}"; give the id: ${hits.map((p) => p.id).join(', ')}`);
    return hits[0];
  }

  /**
   * Delete a saved project, by id or name: to the trash, or permanently, which frees its room at once.
   * The open project is refused: its next save would write it again. Runs while a failed copy of an
   * opened font still fails, so the person can make room.
   * @param {{ project?: string, permanently?: boolean }} [opts]
   */
  async function remove({ project, permanently = false } = {}) {
    const p = await findProject(project, 'delete');
    if (p.id === projectId()) throw new Error(`delete: ${p.name} is the open project; open another one first.`);
    await store.remove({ projectId: p.id, permanently });
    return { deleted: p.name, projectId: p.id, permanently, ...(permanently ? {} : { note: 'In the trash until you free storage (storage free).' }) };
  }

  /** What takes room in this browser's storage (store.storage()). */
  async function storage() { return store.storage(); }

  /** Empty the trash and remove unfinished copies no tab is writing (store.freeStorage()). */
  async function freeStorage() { return store.freeStorage(); }

  function refuseUnsaved(discard, what) {
    if (dirty() && !discard) throw new Error(`There are unsaved changes. Save first (save), or ${what} with --discard to drop them.`);
  }

  /** Asks the store worker for the digest of the font last opened, once however often it is called; null when it is not the worker's to take. @type {(() => Promise<string | null>) | null} */
  let askDigest = null;
  // Before a save: the save gives the worker another base, and the digest is of the font as it was opened.
  // The client also asks before it posts one, as a save of the project before can still be under way.
  const askFirst = () => { askDigest?.().catch(() => {}); };
  hooks.beforeSave.push(async () => askFirst());
  store.onSave?.(askFirst);

  /** Load an opened project into the session. Returns a summary with the open report. */
  async function opened({ font, report, unknownWords = null, skills = [], projectId: id, base = null }, how, { linkedTo = null, fresh = false, keepHandles = false, closedProposals = [] } = {}) {
    // The script's digest of the font is taken by the store worker, which holds the same font as base,
    // unless an id is filled here, which changes the font from the one the worker holds. It hashes the whole
    // font, and the worker answers in turn, so it is asked for after what the opening reads, or sooner by a save.
    requested++;
    const sameAsHeld = !!base && !!store.digest && Object.values(font.glyphs).every((g) => g.id);
    ensureGlyphIds(font);
    /** @type {Promise<string | null> | null} */
    let asked = null;
    const digest = sameAsHeld ? () => (asked ??= store.digest({ projectId: id, base }).then((/** @type {{ digest: string | null }} */ d) => d.digest)) : null;
    askDigest = digest;
    // The old project's samples go before the new font shows: a pane that redraws on the new font
    // must not read them back (the hook below reads the new project's samples).
    proof.clear();
    // Set before the font loads, so what redraws on the load (the save state) reads it.
    saved.startOpen(fresh);
    const opening = {}; // this open, so one that ends late does not end another's
    for (const fn of hooks.beforeOpen) fn(opening);
    try {
      // Images the chat sent before this open belong to the project that was open then.
      attachments?.opened?.();
      session.loadFont(font, { unknownWords, skills, keepHandles, digest });
      saved.finishOpen(linkedTo);
      const notes = [];
      if (report.recovered) notes.push(`an interrupted save was ${report.recovered}`);
      if (report.cameBack) notes.push(`${report.cameBack === 1 ? '1 file' : `${report.cameBack} files`} in originals/ came back from the trash, with a copy of this project that had been deleted`);
      if (report.cameOver) {
        const { files, from, goesThere } = report.cameOver;
        notes.push(`${files === 1 ? '1 file' : `${files} files`} in originals/ came from the copy of this project that this browser had${from ? `, opened from ${JSON.stringify(from)}` : ''}${goesThere ? `; the next save puts ${files === 1 ? 'it' : 'them'} in this folder too` : ''}`);
      }
      if (report.assignedIds) notes.push(`${report.assignedIds} point ids assigned`);
      if (report.readOnly) notes.push('read-only');
      if (report.migratedFrom) notes.push(`saved in format ${report.migratedFrom}; the next save upgrades it, and an older Stemma then opens it read-only`);
      const set = session.skills;
      const own = set?.list().filter((k) => k.source === 'project').map((k) => k.name) ?? [];
      if (own.length) notes.push(`${own.length} project skill${own.length === 1 ? '' : 's'}: ${own.join(', ')}`);
      // A message about the whole set, such as too many skills, names no file.
      const ofSkills = (set ? [...set.problems, ...set.warnings] : []).map((problem) => {
        const place = set.placeOf?.(problem);
        return { ...(place ? { file: place.file } : {}), problem, places: [place ? { ...place } : { kind: /** @type {const} */ ('refused'), file: 'skills', at: [] }] };
      });
      const problems = [...report.problems, ...ofSkills];
      const out = { opened: font.familyName, projectId: id, from: how, glyphs: Object.keys(font.glyphs).length, masters: font.masters.map((m) => m.name), notes, problems };
      saved.openFound(problems);
      const generation = session.numerals?.project;
      const references = session.state.references;
      // Only a committed project switch supersedes the remaining reads. An attempt that
      // fails before loadFont must leave the current session fully usable.
      const stillOpen = () => {
        if (generation !== session.numerals?.project) throw new Error('Another project open superseded this one');
      };
      for (const fn of hooks.afterOpen) {
        stillOpen();
        await fn(out, { font, report, projectId: id, closedProposals, generation, references });
      }
      stillOpen();
      hidePlaces(problems);
      return out;
    } finally {
      for (const fn of hooks.openEnded) fn(opening); // also when a step above failed
      digest?.().catch(() => {}); // a failure leaves the digest to the first saved file (script.js restart)
    }
  }

  /**
   * Load what an import gave, then have the store write the import's record (originals.js): after all that the open reads, and
   * not waited for. The project is there also when another open has overtaken this one, or loading it failed, so its record is too.
   * @param {number} ticket @param {any} r @param {string} how @param {Parameters<typeof opened>[2]} [opts]
   */
  async function broughtIn(ticket, r, how, opts) {
    try {
      requireLatest(ticket);
      return await opened(r, how, opts);
    } finally {
      store.recordImport?.({ projectId: r.projectId }).catch(() => {}); // the next save tries again
    }
  }

  /**
   * Open a project saved in this browser, by id or name.
   * @param {{ project?: string, discard?: boolean }} [options]
   */
  async function open({ project, discard = false } = {}) {
    const ticket = ++requested;
    const hit = await findProject(project, 'open');
    requireLatest(ticket);
    refuseUnsaved(discard, `open ${project}`);
    const loaded = await store.load({ projectId: hit.id });
    requireLatest(ticket);
    return opened(loaded, 'this browser');
  }

  /**
   * Files from a picked folder. A picked .stemma folder with a handle stays linked. keepHandles: the same
   * folder read again (the Node host, after it changed on disk), so $p handles go on counting; then
   * closedProposals names the proposal files this session closed that are still in the folder, which are
   * not rebuilt and go with the next save.
   */
  async function openFiles({ files, handle = null, name = null, discard = false, keepHandles = false, closedProposals = [] }) {
    refuseUnsaved(discard, 'open');
    const isProject = !!handle && files.some(([p]) => p === 'stemma.json');
    const ticket = ++requested;
    const r = await store.importFiles({ files, linked: isProject, name: name ?? handle?.name ?? null });
    const linkedTo = isProject ? { handle, name: name ?? handle.name } : null;
    return broughtIn(ticket, r, `${name ?? 'a folder'}${linkedTo ? ' (linked)' : ' (copied into a new project)'}`, { linkedTo, keepHandles, closedProposals });
  }

  /** A Glyphs 2 or 3 .glyphs file, converted into a new project. A .glyphspackage comes in as a folder (openFiles) or a zip (openZip). */
  async function openGlyphs({ bytes, name = 'Font.glyphs', discard = false }) {
    refuseUnsaved(discard, 'open');
    const ticket = ++requested;
    const imported = await store.importGlyphs({ bytes, fileName: name });
    return broughtIn(ticket, imported, name);
  }

  /** A compiled font (.otf), read into a new project (docs/design/opening-compiled-fonts.md). */
  async function openFont({ bytes, name = 'Font.otf', discard = false }) {
    refuseUnsaved(discard, 'open');
    const ticket = ++requested;
    const imported = await store.importFont({ bytes, fileName: name });
    return broughtIn(ticket, imported, name);
  }

  async function openZip({ bytes, name = null, discard = false }) {
    refuseUnsaved(discard, 'open');
    const ticket = ++requested;
    const imported = await store.importZip({ bytes, name });
    return broughtIn(ticket, imported, name ?? 'a zip');
  }

  /**
   * Start a new family (#78): one master, a units-per-em, and the glyphs of a character set such as
   * "A-Z", empty and encoded. Refused over unsaved work unless discard; a refusal or an error leaves
   * the session as it was. The new family is not saved until it is (save), like any opened one.
   * @param {{ familyName?: string, master?: string, unitsPerEm?: number | string, chars?: string, discard?: boolean }} [opts]
   */
  async function newFamily({ familyName, master = 'Regular', unitsPerEm = 1000, chars = 'A-Z', discard = false } = {}) {
    const name = String(familyName ?? '').trim();
    if (!name) throw new Error('new: give the family a name, such as new "Brisa"');
    const mName = String(master).trim() || 'Regular';
    if (mName.includes('/')) throw new Error(`new: a master name can't hold "/", since addresses use it (${mName})`);
    const upm = Number(unitsPerEm);
    if (!Number.isInteger(upm) || upm < 16 || upm > 16384) throw new Error(`new: units per em must be a whole number from 16 to 16384, not ${unitsPerEm}`);
    if (!String(chars).trim()) throw new Error('new: give the characters to start with, such as A-Z (a font keeps at least one glyph)');
    refuseUnsaved(discard, 'start a new family');
    const id = mName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'm1';
    // Vertical metrics in proportion to the em, so 2048 units per em gets the same proportions as 1000.
    const at = (f) => Math.round(upm * f);
    const blank = {
      familyName: name, unitsPerEm: upm, rev: 0, glyphs: {},
      masters: [{ id, name: mName, location: {}, metrics: { ascender: at(0.75), capHeight: at(0.7), xHeight: at(0.5), baseline: 0, descender: -at(0.25) }, ufo: { sourceName: mName } }],
    };
    // The same op that prepares a set in an open family, so the names, code points and refusals match.
    const r = runStepsOnFont(session.registry, blank, id, [{ op: 'createGlyphs', args: { chars: String(chars) } }]);
    const font = { ...r.font, rev: 0 };
    const out = await opened({ font, report: { problems: [] }, projectId: null }, 'a new family', { fresh: true });
    return { ...out, created: r.created.length, note: 'Not saved yet: save keeps it in this browser.' };
  }

  // Each master's features.fea is kept as written and never compiled. Export reads the default
  // master's, and refuses a calt block there beside a Stemma rule, so the Alternates pane needs to
  // know which files define calt. All masters are read, so a later change of default master shows.
  hooks.afterOpen.push(async (out, { font, projectId: id }) => {
    const ds = font.project?.manifest?.sources?.designspace;
    let files = null;
    if (id && store.readFiles && ds) {
      const wanted = [...new Set(Object.values(font.masters ?? {}).map((m) => m.ufo?.dir).filter(Boolean))].map((ufo) => ({ ufo, path: join(dirname(ds), ufo, 'features.fea') }));
      const hits = new Map(await store.readFiles({ projectId: id, paths: wanted.map((w) => w.path) }));
      if (projectId() !== id) return; // another project opened meanwhile
      files = wanted.filter((w) => hits.has(w.path)).map((w) => ({ ...w, definesCalt: feaDefinesCalt(hits.get(w.path)) }));
    }
    session.canvas.setFeatureCode(files);
  });

  // The images the opened project's layers trace over, from its attachments/ folder.
  hooks.afterOpen.push(async (out, { font, projectId: id }) => {
    const hashes = backgroundImageHashes(font);
    if (!hashes.length || !attachments?.loaded) return;
    const files = id && store.readFiles ? await store.readFiles({ projectId: id, paths: hashes.flatMap(attachmentCandidates), bytes: true }) : [];
    const found = await attachments.loaded(files);
    const missing = hashes.filter((h) => !found.includes(h));
    if (missing.length) out.notes.push(`${missing.length} background image${missing.length === 1 ? ' is not in the project\'s attachments folder, or does not match its name' : 's are not in the project\'s attachments folder, or do not match their names'}: ${missing.map((h) => `sha256:${h.slice(0, 12)}…`).join(', ')}`);
  });

  return { saveAs, list, remove, storage, freeStorage, open, openFiles, openGlyphs, openFont, openZip, newFamily };
}
