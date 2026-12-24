// The save state of the files service: which undo steps are already in history/index.jsonl, the
// session id, the revision last saved, the linked folder, and save itself. Split from files.js, so a
// CLI "save" and a header Save, which share one file service, never write the same history twice.

import { ensureGlyphIds } from './project.js';
import { addKept, isOriginals } from './originals.js';
import { ulid } from '../core/ids.js';
import { backgroundImageHashes } from '../core/backgroundImage.js';

/** Whether a write reached the project's sources: a designspace, or a file in a UFO. @param {{ written: string[], removed?: string[] }} r */
const touchesSources = ({ written, removed = [] }) => [...written, ...removed].some((p) => /\.ufo\/|\.designspace$/.test(p));

/** @typedef {import('./openingReport.js').OpeningProblem} OpeningProblem */
/** @typedef {import('./originals.js').Kept} Kept */

/** How many of the problems an open found are something it changed or left out. @param {OpeningProblem[]} problems */
const alteredIn = (problems) => problems.filter((p) => p.altered).length;

/** What the first save after such an open says. @param {number} n */
const savedThatWay = (n) => `${n} thing${n === 1 ? '' : 's'} changed or left out on opening ${n === 1 ? 'is' : 'are'} now saved that way.`;

/**
 * What a save says of the files it kept in originals/ (docs/design/originals.md, "What is told"). altered: how many things
 * the open changed or left out, when this is the first save to say so.
 * @param {number} altered @param {Kept | null} kept
 */
function saveNotice(altered, kept) {
  const said = altered ? [savedThatWay(altered)] : [];
  if (!kept) return said.join(' ');
  const { files: n, checked } = kept, files = n === 1 ? '1 file' : `${n} files`;
  if (!checked) said.push('Stemma could not tell all that this save left out.');
  else if (!altered) said.push(`This save left out parts of ${files} that Stemma does not keep, such as comments.`);
  said.push(`${files} ${n === 1 ? 'is kept as it was' : 'are kept as they were'} in originals/. Git ignores that folder; a cloud folder or an upload does not.`);
  for (const [name, now] of kept.renamed ?? []) said.push(`The project's own file called ${name} is now called ${now}, since that name is needed for the folder.`);
  return said.join(' ');
}

/**
 * save, link, dirty and pendingHistory over a file service's store and session. hooks.beforeSave
 * adds files to each save (saved proposals, proof samples); startOpen and finishOpen reset the
 * state around loading another font.
 * @param {{ store: any, session: any, now: () => number, newSessionId: () => string, attachments: any, tell: (message: string) => void, hooks: { beforeSave: Array<(extra: any) => Promise<void>>, afterSave?: Array<(extra: any) => void>, dirty?: Array<() => boolean> } }} parts
 */
export function saveState({ store, session, now, newSessionId, attachments, hooks, tell }) {
  const projectId = () => session.font.project?.manifest?.id ?? null;
  const savedEntries = new WeakSet(); // undo entries already written to history
  /** Each undo entry's id in history, given once: a save tried again writes no line twice (#886). @type {WeakMap<object, string>} */
  const lineIds = new WeakMap();
  let sessionId = null;
  let savedRev = null;
  // behind: the browser's copy holds something this folder does not have yet. Opening the folder again takes the folder's files
  // over that copy, so until a save has reached the folder the project counts as unsaved (#956).
  // stored: a save to it has written something new to the browser's copy.
  /** @type {{ handle: any, name: string, behind?: boolean, stored?: boolean } | null} */
  let linked = null;
  let freshFamily = false; // the open family was started with newFamily and has not been saved
  let fullNext = false; // the next save compares every file on disk (forceFull)
  // What the open found, and whether a save has written the sources since: the first that does says so (#737).
  // The list is the open's own, which its later steps still add to, so it is counted when a save says it.
  // landed: a save of it reached the store, so its places are recorded where they are to be; kept: what no save has said yet.
  /** @typedef {{ problems: OpeningProblem[], written: boolean, told: boolean, landed: boolean, kept: Kept | null }} Found */
  /** @type {Found} */
  let found = newFound();
  /** @returns {Found} */
  function newFound() { return { problems: [], written: false, told: false, landed: false, kept: null }; }
  /** What a quiet save wrote and no save has said yet. @type {Found[]} */
  let owed = [];
  /** Kept files that a sync put back and no save has said yet, and the spoiled ones a save of this open has said (storeLinked.js). */
  let putBack = 0, saidSpoiled = new Set();

  /** Changes to the font since the last save or open. */
  function fontDirty() {
    // A new family has nothing on disk yet: it counts as unsaved until its first save.
    if (freshFamily && !projectId()) return true;
    return savedRev === null ? session.state.undoStack.length > 0 : session.font.rev !== savedRev;
  }

  /** Changes the browser's copy does not have: to the font, or to what a part keeps beside it (reference records). */
  function unstored() {
    return fontDirty() || (hooks.dirty ?? []).some((fn) => fn());
  }

  /** Changes no save has finished with: ones the browser's copy does not have, or ones the linked folder does not. */
  function dirty() {
    return unstored() || !!linked?.behind;
  }

  /**
   * What the open found, for the store to keep what a save loses (originals.js): the places of what changed something, until
   * a save has landed, and the files of which nothing was taken. The places are hidden from the problems' JSON (places.js), so they are named here.
   * @param {Found} open @param {string[]} [unread] files this save writes over that were not read
   */
  function forOriginals({ problems, landed }, unread = []) {
    const places = (/** @type {OpeningProblem[]} */ some) => some.flatMap((p) => p.places ?? []);
    return {
      places: landed ? [] : places(problems.filter((p) => p.altered)),
      refused: [...new Set([...places(problems).filter((p) => p.kind === 'refused' || p.kind === 'not-json').map((p) => p.file), ...unread])],
    };
  }

  /** Undo entries not yet in history/index.jsonl, as history lines. */
  function pendingHistory() {
    const out = [];
    for (const e of session.state.undoStack) {
      if (savedEntries.has(e)) continue;
      const masters = new Set();
      for (const { before, after } of Object.values(e.glyphs)) {
        for (const m of Object.keys(after?.layers ?? before?.layers ?? {})) if (before?.layers[m] !== after?.layers[m]) masters.add(m);
      }
      if (!lineIds.has(e)) lineIds.set(e, ulid(now()));
      // A change to project fields lists the leaf keys, so the history says what changed when no glyph did.
      out.push({ entry: e, line: { id: lineIds.get(e), why: e.label, glyphs: Object.keys(e.glyphs), masters: [...masters], ...(e.fields ? { fields: e.fields.map((f) => f.key) } : {}), outcome: 'applied' } });
    }
    return out;
  }

  /**
   * Save to the browser store, then sync the linked folder. extra: { extraFiles, removeFiles } from parts B and C.
   * quiet: a save on the way to something else (a checkpoint, an export), whose result nobody reads as a save's; if
   * it writes the sources, the next save says what the open had found.
   */
  async function save({ extraFiles = {}, removeFiles = [], quiet = false } = {}) {
    // A save that changes the font (an edit, an undo) rewrites the script; a save with nothing new does not.
    const generation = session.numerals?.project;
    const checkProject = () => {
      if (session.numerals?.project !== generation) throw new Error('The project changed during save');
    };
    const opened = found, before = owed, backBefore = putBack;
    const changed = fontDirty();
    ensureGlyphIds(session.font);
    // The revision being written: an edit that lands while the save awaits stays unsaved.
    const rev = session.font.rev;
    const pending = pendingHistory();
    sessionId ??= newSessionId();
    /** @type {{ extraFiles: Record<string, any>, removeFiles: string[], unread?: string[] }} */
    const extra = { extraFiles: { ...extraFiles }, removeFiles: [...removeFiles] };
    for (const fn of hooks.beforeSave) await fn(extra);
    // The session script, saved whole with each save that changes the font: the copy git keeps, without
    // the designer's own request text, in history/scripts/, and the full one in vocab/scripts/, which
    // stays local (docs/design/foundation-gaps.md, "Saved, versioned scripts"). A save with nothing new
    // leaves it, so the lines read or typed since (the save itself) never make a save write.
    const script = pending.length || changed ? await session.scriptFile?.({ project: projectId() }) : null;
    if (script) {
      extra.extraFiles[`history/scripts/${sessionId}.stemma-script`] = script.committed;
      extra.extraFiles[`vocab/scripts/${sessionId}.stemma-script`] = script.text;
    }
    const attached = attachments?.pending(backgroundImageHashes(session.font)) ?? {};
    Object.assign(extra.extraFiles, attached);
    const words = session.words, sent = words?.toJSON();
    const full = fullNext;
    checkProject();
    const r = await store.save({ font: session.font, history: pending.map((p) => p.line), sessionId, now: now(), extraFiles: extra.extraFiles, removeFiles: extra.removeFiles, ...(full ? { full } : {}), ...(words ? { unknownWords: sent, unknownWordsBase: words.base() } : {}), ...forOriginals(opened, extra.unread) }).catch((/** @type {any} */ err) => {
      if (err?.landed) opened.landed = true;
      // What failed is on disk all the same, or will be: only words used since are still to be counted (#886).
      if (err?.landed && sent) words.countedTo(sent);
      throw err;
    });
    opened.landed = true;
    opened.kept = addKept(opened.kept, r.originals ?? null); // said below, or by the next save when this one fails later on
    checkProject();
    if (full) fullNext = false;
    words?.markSaved(r.unknownWords);
    for (const fn of hooks.afterSave ?? []) fn(extra);
    attachments?.saved(Object.keys(attached));
    for (const p of pending) savedEntries.add(p.entry);
    session.setProject({ ...(session.font.project ?? {}), dir: r.root, manifest: r.manifest, ufoDirs: r.ufoDirs });
    savedRev = rev;
    const folder = linked;
    if (folder && (r.written.length || r.removed?.length)) {
      folder.behind = folder.stored = true;
      session.notify?.('link'); // the project may have been clean until now, and a sync that fails never reaches the notify below
    }
    const out = { saved: r.root, projectId: r.projectId, filesChanged: r.written.length, history: pending.length };
    let wrote = touchesSources(r), keptThere = true, reloaded = false;
    /** @type {string[]} */
    let spoiled = [];
    if (folder) {
      // The browser copy is written by now: a sync that fails says so, so the Problems entry can tell the person
      // what was saved and what was not (#491).
      const s = await store.syncLinked({ projectId: r.projectId, handle: folder.handle }).catch((err) => { throw Object.assign(err instanceof Error ? err : new Error(String(err)), { stage: 'sync', folder: folder.name }); });
      folder.behind = false;
      wrote = touchesSources(s); // the folder is the source; the browser's is a copy
      keptThere = s.written.some(isOriginals);
      reloaded = !!s.reloaded;
      if (found === opened || reloaded) putBack = backBefore + (s.restored?.length ?? 0); // not when another project opened meanwhile
      spoiled = (s.spoiled ?? []).filter((/** @type {string} */ p) => !saidSpoiled.has(p));
      out.linked = folder.name;
      out.synced = s.written.length;
      if (s.conflicts.length) out.conflicts = s.conflicts;
      // The Node host read the folder again because it had changed on disk (bin/host.mjs): what changed, and the proposals as they are now.
      // The session is then on the project as read: its id and folder are the ones to report.
      if (s.reloaded) { out.reloaded = s.reloaded; out.projectId = projectId() ?? out.projectId; out.saved = session.font.project?.dir ?? out.saved; }
    }
    const due = [...before];
    // In a linked folder the originals are kept once they are there.
    if ((wrote && !opened.written) || (opened.kept && (wrote || keptThere))) { opened.written = true; if (!due.includes(opened)) due.push(opened); }
    if (!quiet) owed = owed.filter((f) => !due.includes(f));
    else if (found === opened || reloaded) owed = [...new Set([...owed, ...due])]; // not when another project opened meanwhile
    /** @type {Kept | null} */
    let kept = null;
    const notices = quiet ? [] : due.map((f) => { const n = f.told ? 0 : alteredIn(f.problems), its = f.kept; if (n) f.told = true; f.kept = null; kept = addKept(kept, its); return saveNotice(n, its); }).filter(Boolean);
    if (kept) out.kept = /** @type {Kept} */ (kept).files;
    const lost = notices.length;
    if (putBack && !quiet) {
      notices.push(`${putBack === 1 ? '1 file in originals/ had been changed in the folder and is' : `${putBack} files in originals/ had been changed in the folder and are`} there again as before.`);
      putBack = 0;
    }
    if (spoiled.length && !quiet) {
      notices.push(`${spoiled.length === 1 ? '1 file in originals/ is' : `${spoiled.length} files in originals/ are`} not as kept there, and no whole copy is left to put back.`);
      for (const p of spoiled) saidSpoiled.add(p);
    }
    if (store.persisted && !(await store.persisted())) notices.push('The browser has not agreed to keep this data; download a zip to be safe.');
    if (notices.length) out.notice = notices.join(' ');
    if (lost) tell(/** @type {string} */ (out.notice));
    session.notify?.('saved'); // whoever saved: the save state beside the File menu, and the question before leaving, read dirty again
    return out;
  }

  /** Keep a folder on disk in sync on every save (Chromium). quiet: as for save. */
  async function link(handle, name = handle.name, { quiet = false } = {}) {
    // A link whose first save or sync fails leaves the folder unlinked (or the one linked before), so the save
    // state does not claim a folder that was never written (#491).
    const before = linked;
    linked = { handle, name, behind: true };
    const mine = linked;
    session.notify?.('link');
    // Put back only the link this call made: an open that finished meanwhile has set its own.
    try { return await save({ quiet }); } catch (err) {
      if (linked === mine) {
        linked = before;
        // What this save wrote to the browser's copy, the folder linked before does not have.
        if (before && mine.stored) before.behind = true;
        session.notify?.('link'); // the mark and the question read dirty again
      }
      throw err;
    }
  }

  return {
    dirty, unstored, pendingHistory, save, link,
    /** For a save of a copy, which is not this one's (Save as): what the open found, and what to say of what it kept. */
    openForOriginals: (/** @type {string[] | undefined} */ unread) => forOriginals({ ...found, landed: false }, unread),
    /** @param {Kept | null} kept */
    copyNotice: (kept) => (kept ? saveNotice(found.told ? 0 : alteredIn(found.problems), kept) : ''),
    /** Before another font loads: a family started with newFamily counts as unsaved until its first save. @param {boolean} fresh */
    startOpen(fresh) { freshFamily = fresh; },
    /** After it loaded: its revision is the saved one, a new session id comes with the next save. @param {{ handle: any, name: string } | null} linkedTo */
    finishOpen(linkedTo) { savedRev = session.font.rev; linked = linkedTo; sessionId = null; found = newFound(); owed = []; putBack = 0; saidSpoiled = new Set(); tell(''); },
    /** What the open found, as its report lists it. @param {OpeningProblem[]} problems */
    openFound(problems) { found.problems = problems; },
    /** Mark the current revision as saved (a font loaded from elsewhere). */
    markSaved() { savedRev = session.font.rev; },
    /** The next save sends the whole font and compares every file on disk (after a checkpoint restore). */
    forceFull() { fullNext = true; },
    get linked() { return linked; },
  };
}
