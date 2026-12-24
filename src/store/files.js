// The files service: save, open and export, shared by the header, the CLI and
// the agent. It owns the save state (which undo steps are already in
// history/index.jsonl, the session id, the revision last saved, the linked
// folder), so a CLI "save" and a header Save never write the same history twice.
//
//   const files = createFileService({ store, session, download });
//   await files.save();                          save to this browser (and the linked folder)
//   await files.list();                          projects saved in this browser
//   await files.open({ project: 'Atlas' });      by name or id; refuses unsaved changes unless discard: true
//   await files.remove({ project: 'Atlas' });    delete a saved project (to the trash, or permanently: true)
//   await files.storage();  await files.freeStorage();   what takes room; empty the trash and unfinished copies
//   await files.export({ format: 'glyphs', caller: 'person' })   the file; the agent's (the default caller) is a proposal while alwaysPropose lists export
//   await files.export({ format: 'variable' });  one variable TrueType font from every master
//   await files.accept('$p3');                   the person accepts an export (the file is written) or a skill (saved to skills/)
//   await files.checkpoint({ name: 'before serifs' });   save, and snapshot every glyph
//   await files.checkpoints();  await files.restore({ checkpoint: 'before serifs', caller: 'person' });
//   files.sample({ action: 'save', name: 'EVE', text: 'EVE', occurrence: 'last E' });   saved proof samples (view state)
//   await files.compare({ sample: 'EVE' });      the sample in the source against the exact bytes of the last build
//
// Open edit and export proposals are saved in proposals/ and rebuilt on open (savedProposals.js).
// derive is in derivedStyles.js and checkpoint, checkpoints and restore in checkpointFiles.js; this
// file composes them over its store, session and save.
//
// `store` is a project store (createProjectStore) or the page's store client;
// both take and return plain data. `download(bytes, fileName)` hands a file to
// the person: a browser download in the page, a callback in tests.

import { keepProposals } from './savedProposals.js';
import { keepReferences } from './savedReferences.js';
import { createDerive } from './derivedStyles.js';
import { checkpointTools } from './checkpointFiles.js';
import { saveState } from './fileSave.js';
import { proofSamples } from './proofSamples.js';
import { keepView } from './savedView.js';
import { openingTools } from './fileOpen.js';
import { exportTools } from './fileExport.js';

export { plannedExportFiles } from './fileExport.js';

/**
 * attachments: files the chat holds for the project, written by each save until they are on disk:
 * pending(hashes) maps a path in the project folder (attachments/<sha256>.<ext>) to its bytes, for
 * the images sent while this project was open and those its layers trace over (hashes); saved(paths)
 * is told which were written, opened() that another project was opened, and loaded([[path, bytes]])
 * gets the images the opened project's layers trace over and returns the hashes it took. The chat's
 * images use it (src/agent/images.js, createImageShelf).
 * tell(message): a page shows it where the person can read it whole, whoever asked for the save or the export: what a save kept
 * in originals/, and that a zip holds originals. The caller gets the same words in its result.
 * tell(''): another project was opened, so what was told is over.
 * @param {{ store: any, session: any, download?: (bytes: Uint8Array, fileName: string) => unknown, now?: () => number, newSessionId?: () => string, attachments?: any, collectionContext?: (pin: { id: string, version: string, digest: string }) => any, tell?: (message: string) => void }} services
 */
export function createFileService({ store, session, download = () => {}, now = () => Date.now(), newSessionId = () => globalThis.crypto.randomUUID().slice(0, 8), attachments = null, collectionContext, tell = () => {} }) {
  const hooks = { beforeSave: [], afterSave: [], beforeOpen: [], afterOpen: [], openEnded: [], dirty: [] }; // the parts below extend save, open and dirty, in this order
  const projectId = () => session.font.project?.manifest?.id ?? null;
  const saved = saveState({ store, session, now, newSessionId, attachments, hooks, tell });
  const { save, dirty, unstored } = saved;
  const proof = proofSamples({ session, store, projectId, dirty: unstored });
  // Hook order matters: saved proposals, then feature code and traced images, then proof samples.
  // A saved export proposal is rebuilt by asking for the export again (exporting is made below, and called only on open).
  const kept = keepProposals({ session, store, now, hooks, exportFont: (req) => exporting.exportFont(req) });
  session.numerals?.connect(store, collectionContext);
  keepReferences({ session, store, hooks });
  keepView({ session, store, hooks });
  const opening = openingTools({ store, session, now, newSessionId, attachments, hooks, saved, proof, projectId, tell });
  proof.register(hooks);
  const exporting = exportTools({ store, session, download, now, saved, proof, projectId, tell });
  const derive = createDerive(session);
  const { checkpoint, checkpoints, restore } = checkpointTools({ session, store, now, save, projectId, forceFull: saved.forceFull });

  const api = {
    ...opening, save, link: saved.link, checkpoint, checkpoints, restore,
    export: exporting.exportFont, accept: exporting.accept, formats: exporting.formats,
    dirty, pendingHistory: saved.pendingHistory, hooks, sample: proof.sample, compare: proof.compare, derive,
    get samples() { return proof.book; },
    get linked() { return saved.linked; },
    get projectId() { return projectId(); },
    /** Rebuild proposals from their saved records, [path, text] pairs (savedProposals.js). @param {Array<[string, string]>} entries */
    async reopenProposals(entries) { return kept.reopen(entries); },
    /** Mark the current revision as saved (a font loaded from elsewhere). */
    markSaved: saved.markSaved,
  };
  // Each method that does a model tool's work asks the surface what that tool needs before it runs, so a
  // pane, the File menu and the command line reach the same refusal as the tool (src/surfaces/).
  for (const [method, tool] of Object.entries(TOOL_OF_METHOD)) {
    const fn = /** @type {any} */ (api)[method];
    // An asynchronous method answers a refusal as a rejected promise, as it answers any other failure.
    const async = fn.constructor?.name === 'AsyncFunction';
    /** @type {any} */ (api)[method] = (/** @type {any[]} */ ...args) => {
      const no = session.toolRefusal?.(tool);
      if (no) { if (async) return Promise.reject(no); throw no; }
      return fn(...args);
    };
  }
  session.files = api;
  return api;
}

/**
 * The model tool whose work each method of the file service does, for the surface's refusal. The other
 * methods (dirty, pendingHistory, markSaved) only read or mark the session's own state; a test checks
 * that every method is in one list or the other.
 */
export const TOOL_OF_METHOD = /** @type {const} */ ({
  saveAs: 'project', list: 'project', remove: 'project', storage: 'project', freeStorage: 'project', open: 'project',
  openFiles: 'project', openGlyphs: 'project', openFont: 'project', openZip: 'project', newFamily: 'project', save: 'project', link: 'project',
  checkpoint: 'project', checkpoints: 'project', restore: 'project', export: 'project', accept: 'project', reopenProposals: 'project',
  sample: 'sample', compare: 'sample', derive: 'derive',
});

/** The file service's methods that do no tool's work. */
export const UNGATED_METHODS = /** @type {const} */ (['dirty', 'pendingHistory', 'markSaved']);
