// The master in view and the Find pane's recent lines, kept with the project so a reopen starts where the
// designer left off (docs/design/masters-and-axes.md, 16 December 2026; screen-layout.md, 18 December 2026).
// View state: never an undo step, never a reason to save, and written by a save only when it changed since the file was last
// read or written. It lives in cache/view.json, which is local to this copy of the project: cache/ is
// never zipped, linked or committed (docs/design/stemma-project-folder.md), so a git checkout or
// another designer starts on the default master. Split from files.js, whose save and open hooks it extends.

import { splitTarget, masterById, defaultMasterOf } from '../core/model.js';

export const VIEW_FILE = 'cache/view.json';

/** @typedef {{ beforeSave: Array<(extra: any) => Promise<void>>, afterSave: Array<(extra: any) => void>, beforeOpen: Array<(opening: object) => void>, openEnded: Array<(opening: object) => void>, afterOpen: Array<(out: any, opened: any) => Promise<void>> }} ViewHooks */

/**
 * Register the save and open hooks that keep the view. Of the layer in view only the master is kept: an
 * intermediate layer in view saves its master, since the glyph in view is not kept and the next
 * glyph opened may not have that layer.
 * @param {{ session: any, store: any, hooks: ViewHooks }} parts
 */
export function keepView({ session, store, hooks }) {
  /** What the file holds, or what an open with no file shows; null when the next save must write it. @type {string | null} */
  let onDisk = null;
  /** The open whose view file is not read yet, or null: a save then would write over a view not yet shown. @type {object | null} */
  let reading = null;
  /** The file's text. @param {string} master @param {string[]} finds */
  const textOf = (master, finds) => `${JSON.stringify({ master, ...(finds.length ? { finds } : {}) })}\n`;
  const projectOf = () => session.font.project?.manifest?.id ?? null;

  hooks.beforeSave.push(async (extra) => {
    const [master] = splitTarget(session.state.master);
    const text = textOf(master, session.state.recentFinds);
    // A new project (save --as) starts without the file, whatever the original's holds.
    if (!extra.newProject && (reading || text === onDisk)) return;
    extra.extraFiles[VIEW_FILE] = text;
    extra.viewText = text;
    extra.viewProject = projectOf();
  });
  hooks.afterSave.push((extra) => {
    // A save that lands after another project opened marks nothing in the new one.
    if (extra.viewText != null && extra.viewProject === projectOf()) onDisk = extra.viewText;
  });

  hooks.beforeOpen.push((opening) => { reading = opening; onDisk = null; });
  // An open that failed before its file was read: the next save writes the view once it differs from what shows now.
  hooks.openEnded.push((opening) => {
    if (reading !== opening) return; // read, or another open has begun
    reading = null;
    onDisk = textOf(splitTarget(session.state.master)[0], session.state.recentFinds);
  });
  hooks.afterOpen.push(async (out, { projectId: id }) => {
    if (!id || !store.readFiles) { reading = null; return; }
    const [[, text] = []] = await store.readFiles({ projectId: id, paths: [VIEW_FILE] });
    if (projectOf() !== id) return; // another project opened meanwhile
    reading = null;
    // With no file, or one naming a master that is gone, the open shows the default master; a save
    // then writes the file only once the master in view differs from it.
    onDisk = textOf(defaultMasterOf(session.font).id, []);
    if (text == null) return;
    let master = null, finds = [];
    try {
      const view = JSON.parse(text);
      master = view?.master ?? null;
      finds = Array.isArray(view?.finds) ? view.finds.filter((/** @type {unknown} */ f) => typeof f === 'string') : [];
    } catch { /* reported below */ }
    if (finds.length) session.canvas.addRecentFinds(finds, { after: true });
    const m = typeof master === 'string' ? masterById(session.font, master) : null;
    if (!m) {
      onDisk = null; // the file names a master that is gone: the next save puts it right
      out.notes.push(`the master last in view (${typeof master === 'string' ? master : 'unreadable'}) is not in this font; showing the default master`);
      return;
    }
    onDisk = textOf(m.id, finds);
    // View state, as a click on the master bar: no undo step; the script names it before the next act.
    if (session.state.master !== m.id) session.canvas.setMaster(m.id);
  });
}
