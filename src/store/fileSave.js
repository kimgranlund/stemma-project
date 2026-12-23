// The save state of the files service: which undo steps are already in history/index.jsonl, the
// session id, the revision last saved, the linked folder, and save itself. Split from files.js, so a
// CLI "save" and a header Save, which share one file service, never write the same history twice.

import { ensureGlyphIds } from './project.js';
import { ulid } from '../core/ids.js';
import { backgroundImageHashes } from '../core/backgroundImage.js';

/** Whether a write reached the project's sources: a designspace, or a file in a UFO. @param {{ written: string[], removed?: string[] }} r */
const touchesSources = ({ written, removed = [] }) => [...written, ...removed].some((p) => /\.ufo\/|\.designspace$/.test(p));

/** @typedef {import('./openingReport.js').OpeningProblem} OpeningProblem */

/** How many of the problems an open found are something it changed or left out. @param {OpeningProblem[]} problems */
const alteredIn = (problems) => problems.filter((p) => p.altered).length;

/** What the first save after such an open says. @param {number} n */
const savedThatWay = (n) => `${n} thing${n === 1 ? '' : 's'} changed or left out on opening ${n === 1 ? 'is' : 'are'} now saved that way.`;

/**
 * save, link, dirty and pendingHistory over a file service's store and session. hooks.beforeSave
 * adds files to each save (saved proposals, proof samples); startOpen and finishOpen reset the
 * state around loading another font.
 * @param {{ store: any, session: any, now: () => number, newSessionId: () => string, attachments: any, hooks: { beforeSave: Array<(extra: any) => Promise<void>>, afterSave?: Array<(extra: any) => void>, dirty?: Array<() => boolean> } }} parts
 */
export function saveState({ store, session, now, newSessionId, attachments, hooks }) {
  const projectId = () => session.font.project?.manifest?.id ?? null;
  const savedEntries = new WeakSet(); // undo entries already written to history
  /** Each undo entry's id in history, given once: a save tried again writes no line twice (#886). @type {WeakMap<object, string>} */
  const lineIds = new WeakMap();
  let sessionId = null;
  let savedRev = null;
  /** @type {{ handle: any, name: string } | null} */
  let linked = null;
  let freshFamily = false; // the open family was started with newFamily and has not been saved
  let fullNext = false; // the next save compares every file on disk (forceFull)
  // What the open found, and whether a save has written the sources since: the first that does says so (#737).
  // The list is the open's own, which its later steps still add to, so it is counted when a save says it.
  /** @typedef {{ problems: OpeningProblem[], written: boolean, told: boolean }} Found */
  /** @type {Found} */
  let found = { problems: [], written: false, told: false };
  /** What a quiet save wrote and no save has said yet. @type {Found[]} */
  let owed = [];

  /** Changes to the font since the last save or open. */
  function fontDirty() {
    // A new family has nothing on disk yet: it counts as unsaved until its first save.
    if (freshFamily && !projectId()) return true;
    return savedRev === null ? session.state.undoStack.length > 0 : session.font.rev !== savedRev;
  }

  /** Changes since the last save or open: to the font, or to what a part keeps beside it (reference records). */
  function dirty() {
    return fontDirty() || (hooks.dirty ?? []).some((fn) => fn());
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
    const opened = found, before = owed;
    const changed = fontDirty();
    ensureGlyphIds(session.font);
    // The revision being written: an edit that lands while the save awaits stays unsaved.
    const rev = session.font.rev;
    const pending = pendingHistory();
    sessionId ??= newSessionId();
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
    const r = await store.save({ font: session.font, history: pending.map((p) => p.line), sessionId, now: now(), extraFiles: extra.extraFiles, removeFiles: extra.removeFiles, ...(full ? { full } : {}), ...(words ? { unknownWords: sent, unknownWordsBase: words.base() } : {}) }).catch((/** @type {any} */ err) => {
      // What failed is on disk all the same, or will be: only words used since are still to be counted (#886).
      if (err?.landed && sent) words.countedTo(sent);
      throw err;
    });
    checkProject();
    if (full) fullNext = false;
    words?.markSaved(r.unknownWords);
    for (const fn of hooks.afterSave ?? []) fn(extra);
    attachments?.saved(Object.keys(attached));
    for (const p of pending) savedEntries.add(p.entry);
    session.setProject({ ...(session.font.project ?? {}), dir: r.root, manifest: r.manifest, ufoDirs: r.ufoDirs });
    savedRev = rev;
    const out = { saved: r.root, projectId: r.projectId, filesChanged: r.written.length, history: pending.length };
    let wrote = touchesSources(r), reloaded = false;
    if (linked) {
      // The browser copy is written by now: a sync that fails says so, so the Problems entry can tell the person
      // what was saved and what was not (#491).
      const s = await store.syncLinked({ projectId: r.projectId, handle: linked.handle }).catch((err) => { throw Object.assign(err instanceof Error ? err : new Error(String(err)), { stage: 'sync', folder: linked?.name }); });
      wrote = touchesSources(s); // the folder is the source; the browser's is a copy
      reloaded = !!s.reloaded;
      out.linked = linked.name;
      out.synced = s.written.length;
      if (s.conflicts.length) out.conflicts = s.conflicts;
      // The Node host read the folder again because it had changed on disk (bin/host.mjs): what changed, and the proposals as they are now.
      // The session is then on the project as read: its id and folder are the ones to report.
      if (s.reloaded) { out.reloaded = s.reloaded; out.projectId = projectId() ?? out.projectId; out.saved = session.font.project?.dir ?? out.saved; }
    }
    const due = [...before];
    if (wrote && !opened.written) { opened.written = true; due.push(opened); }
    if (!quiet) owed = owed.filter((f) => !due.includes(f));
    else if (found === opened || reloaded) owed = [...new Set([...owed, ...due])]; // not when another project opened meanwhile
    const notices = quiet ? [] : due.filter((f) => alteredIn(f.problems) && !f.told).map((f) => { f.told = true; return savedThatWay(alteredIn(f.problems)); });
    if (store.persisted && !(await store.persisted())) notices.push('The browser has not agreed to keep this data; download a zip to be safe.');
    if (notices.length) out.notice = notices.join(' ');
    return out;
  }

  /** Keep a folder on disk in sync on every save (Chromium). quiet: as for save. */
  async function link(handle, name = handle.name, { quiet = false } = {}) {
    // A link whose first save or sync fails leaves the folder unlinked (or the one linked before), so the save
    // state does not claim a folder that was never written (#491).
    const before = linked;
    linked = { handle, name };
    const mine = linked;
    // Put back only the link this call made: an open that finished meanwhile has set its own.
    try { return await save({ quiet }); } catch (err) { if (linked === mine) linked = before; throw err; }
  }

  return {
    dirty, pendingHistory, save, link,
    /** Before another font loads: a family started with newFamily counts as unsaved until its first save. @param {boolean} fresh */
    startOpen(fresh) { freshFamily = fresh; },
    /** After it loaded: its revision is the saved one, a new session id comes with the next save. @param {{ handle: any, name: string } | null} linkedTo */
    finishOpen(linkedTo) { savedRev = session.font.rev; linked = linkedTo; sessionId = null; found = { problems: [], written: false, told: false }; owed = []; },
    /** What the open found, as its report lists it. @param {OpeningProblem[]} problems */
    openFound(problems) { found.problems = problems; },
    /** Mark the current revision as saved (a font loaded from elsewhere). */
    markSaved() { savedRev = session.font.rev; },
    /** The next save sends the whole font and compares every file on disk (after a checkpoint restore). */
    forceFull() { fullNext = true; },
    get linked() { return linked; },
  };
}
