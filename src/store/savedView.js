// The master in view, kept with the project so a reopen starts where the designer left off
// (docs/design/masters-and-axes.md, decision of 16 December 2026). View state: never an undo step,
// never a reason to save, and written by a save only when the master changed since the file was last
// read or written. It lives in cache/view.json, which is local to this copy of the project: cache/ is
// never zipped, linked or committed (docs/design/stemma-project-folder.md), so a git checkout or
// another designer starts on the default master. Split from files.js, whose save and open hooks it extends.

import { splitTarget, masterById, defaultMasterOf } from '../core/model.js';

export const VIEW_FILE = 'cache/view.json';

/** @typedef {{ beforeSave: Array<(extra: any) => Promise<void>>, afterSave: Array<(extra: any) => void>, afterOpen: Array<(out: any, opened: any) => Promise<void>> }} ViewHooks */

/**
 * Register the save and open hooks that keep the master in view. Only the master is kept: an
 * intermediate layer in view saves its master, since the glyph in view is not kept and the next
 * glyph opened may not have that layer.
 * @param {{ session: any, store: any, hooks: ViewHooks }} parts
 */
export function keepView({ session, store, hooks }) {
  /** The master id the file holds, as far as this session knows; null when unknown. @type {string | null} */
  let onDisk = null;
  const projectOf = () => session.font.project?.manifest?.id ?? null;

  hooks.beforeSave.push(async (extra) => {
    const [master] = splitTarget(session.state.master);
    if (master === onDisk) return;
    extra.extraFiles[VIEW_FILE] = `${JSON.stringify({ master })}\n`;
    extra.viewMaster = master;
    extra.viewProject = projectOf();
  });
  hooks.afterSave.push((extra) => {
    // A save that lands after another project opened marks nothing in the new one.
    if (extra.viewMaster != null && extra.viewProject === projectOf()) onDisk = extra.viewMaster;
  });

  hooks.afterOpen.push(async (out, { projectId: id }) => {
    onDisk = null;
    if (!id || !store.readFiles) return;
    const [[, text] = []] = await store.readFiles({ projectId: id, paths: [VIEW_FILE] });
    if (projectOf() !== id) return; // another project opened meanwhile
    // With no file, or one naming a master that is gone, the open shows the default master; a save
    // then writes the file only once the master in view differs from it.
    onDisk = defaultMasterOf(session.font).id;
    if (text == null) return;
    let master = null;
    try { master = JSON.parse(text)?.master ?? null; } catch { /* reported below */ }
    const m = typeof master === 'string' ? masterById(session.font, master) : null;
    if (!m) {
      onDisk = null; // the file names a master that is gone: the next save puts it right
      out.notes.push(`the master last in view (${typeof master === 'string' ? master : 'unreadable'}) is not in this font; showing the default master`);
      return;
    }
    onDisk = m.id;
    // View state, as a click on the master bar: no undo step; the script names it before the next act.
    if (session.state.master !== m.id) session.canvas.setMaster(m.id);
  });
}
