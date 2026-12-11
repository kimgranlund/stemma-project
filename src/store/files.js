// The files service: save, open and export, shared by the header, the CLI and
// the agent. It owns the save state (which undo steps are already in
// history/index.jsonl, the session id, the revision last saved, the linked
// folder), so a CLI "save" and a header Save never write the same history twice.
//
//   const files = createFileService({ store, session, download });
//   await files.save();                          save to this browser (and the linked folder)
//   await files.list();                          projects saved in this browser
//   await files.open({ project: 'Atlas' });      by name or id; refuses unsaved changes unless discard: true
//   await files.export({ format: 'glyphs' });    a proposal when alwaysPropose lists export, else the file
//   await files.accept('$p3');                   the person accepts an export: the file is written
//
// `store` is a project store (createProjectStore) or the page's store client;
// both take and return plain data. `download(bytes, fileName)` hands a file to
// the person: a browser download in the page, a callback in tests.

import { settingsOf } from '../core/model.js';
import { ensureGlyphIds } from './project.js';

export const EXPORT_FORMATS = Object.freeze({
  zip: { label: '.stemma.zip', summary: 'the whole project folder as one file (cache left out); opens in Stemma' },
  ufo: { label: 'UFO zip', summary: 'the designspace and one UFO 3 per master, for fontmake, RoboFont, FontLab or Glyphs (via glyphsLib)' },
});

export function createFileService({ store, session, download = () => {}, now = () => Date.now(), newSessionId = () => globalThis.crypto.randomUUID().slice(0, 8) }) {
  const savedEntries = new WeakSet(); // undo entries already written to history
  let sessionId = null;
  let savedRev = null;
  let linked = null; // { handle, name }
  const hooks = { beforeSave: [], afterOpen: [] }; // parts B and C extend save and open

  const projectId = () => session.font.project?.manifest?.id ?? null;

  /** Changes since the last save or open. */
  function dirty() {
    return savedRev === null ? session.state.undoStack.length > 0 : session.font.rev !== savedRev;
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
      out.push({ entry: e, line: { why: e.label, glyphs: Object.keys(e.glyphs), masters: [...masters], outcome: 'applied' } });
    }
    return out;
  }

  /** Save to the browser store, then sync the linked folder. extra: { extraFiles, removeFiles } from parts B and C. */
  async function save({ extraFiles = {}, removeFiles = [] } = {}) {
    ensureGlyphIds(session.font);
    const pending = pendingHistory();
    sessionId ??= newSessionId();
    const extra = { extraFiles: { ...extraFiles }, removeFiles: [...removeFiles] };
    for (const fn of hooks.beforeSave) await fn(extra);
    const r = await store.save({ font: session.font, history: pending.map((p) => p.line), sessionId, now: now(), ...extra });
    for (const p of pending) savedEntries.add(p.entry);
    session.setProject({ ...(session.font.project ?? {}), dir: r.root, manifest: r.manifest });
    savedRev = session.font.rev;
    const out = { saved: r.root, projectId: r.projectId, filesChanged: r.written.length, history: pending.length };
    if (linked) {
      const s = await store.syncLinked({ projectId: r.projectId, handle: linked.handle });
      out.linked = linked.name;
      out.synced = s.written.length;
      if (s.conflicts.length) out.conflicts = s.conflicts;
    }
    if (store.persisted && !(await store.persisted())) out.notice = 'The browser has not agreed to keep this data; download a zip to be safe.';
    return out;
  }

  /** Projects saved in this browser: [{ id, name, current }]. */
  async function list() {
    return (await store.list()).map((p) => ({ id: p.id, name: p.name, current: p.id === projectId() }));
  }

  function refuseUnsaved(discard, what) {
    if (dirty() && !discard) throw new Error(`There are unsaved changes. Save first (save), or ${what} with --discard to drop them.`);
  }

  /** Load an opened project into the session. Returns a summary with the open report. */
  async function opened({ font, report, projectId: id }, how, { linkedTo = null } = {}) {
    ensureGlyphIds(font);
    session.loadFont(font);
    savedRev = session.font.rev;
    linked = linkedTo;
    sessionId = null;
    const notes = [];
    if (report.recovered) notes.push(`an interrupted save was ${report.recovered}`);
    if (report.assignedIds) notes.push(`${report.assignedIds} point ids assigned`);
    if (report.readOnly) notes.push('read-only');
    const out = { opened: font.familyName, projectId: id, from: how, glyphs: Object.keys(font.glyphs).length, masters: font.masters.map((m) => m.name), notes, problems: report.problems };
    for (const fn of hooks.afterOpen) await fn(out, { font, report, projectId: id });
    return out;
  }

  /** Open a project saved in this browser, by id or name. */
  async function open({ project, discard = false } = {}) {
    const all = await store.list();
    if (!project) throw new Error(`open: name a project. Saved here: ${all.map((p) => `${p.name} (${p.id})`).join(', ') || 'none'}`);
    let hits = all.filter((p) => p.id === project);
    if (!hits.length) hits = all.filter((p) => p.name.toLowerCase() === String(project).toLowerCase());
    if (!hits.length) throw new Error(`open: no project "${project}" in this browser. Saved here: ${all.map((p) => `${p.name} (${p.id})`).join(', ') || 'none'}`);
    if (hits.length > 1) throw new Error(`open: ${hits.length} projects are called "${project}"; give the id: ${hits.map((p) => p.id).join(', ')}`);
    refuseUnsaved(discard, `open ${project}`);
    return opened(await store.load({ projectId: hits[0].id }), 'this browser');
  }

  /** Files from a picked folder. A picked .stemma folder with a handle stays linked. */
  async function openFiles({ files, handle = null, name = null, discard = false }) {
    refuseUnsaved(discard, 'open');
    const isProject = !!handle && files.some(([p]) => p === 'stemma.json');
    const r = await store.importFiles({ files, linked: isProject });
    const linkedTo = isProject ? { handle, name: name ?? handle.name } : null;
    return opened(r, `${name ?? 'a folder'}${linkedTo ? ' (linked)' : ' (copied into a new project)'}`, { linkedTo });
  }

  async function openZip({ bytes, name = 'a zip', discard = false }) {
    refuseUnsaved(discard, 'open');
    return opened(await store.importZip({ bytes }), name);
  }

  /** Keep a folder on disk in sync on every save (Chromium). */
  async function link(handle, name = handle.name) {
    linked = { handle, name };
    return save();
  }

  // ---------------------------------------------------------------- export

  const formats = { ...EXPORT_FORMATS };

  function exportSummary(format) {
    const f = formats[format];
    if (!f) throw new Error(`export: unknown format "${format}". Formats: ${Object.keys(formats).join(', ')}. Font binaries (OTF, TTF) are not built yet.`);
    const font = session.font;
    const notes = [];
    const live = Object.values(font.glyphs).filter((g) => Object.values(g.layers).some((l) => l.treatments?.length)).length;
    if (live && format === 'ufo') notes.push(`${live} glyph${live === 1 ? ' has' : 's have'} live treatments; the UFOs keep the base outline and the treatment stack in com.stemma.treatments, so other tools do not draw them. Bake them first to export the treated outline.`);
    if (f.notes) notes.push(...f.notes(font));
    return { format, label: f.label, contents: f.summary, glyphs: Object.keys(font.glyphs).length, masters: font.masters.map((m) => m.name), notes };
  }

  /** Save if needed, build the file, hand it to the person. */
  async function writeExport(format) {
    if (!projectId() || dirty()) await save();
    const { bytes, fileName, files } = await store.exportFile({ projectId: projectId(), format });
    await download(bytes, fileName);
    session.state.log.push({ tool: 'export', format, fileName });
    return { exported: fileName, format, bytes: bytes.length, ...(files != null ? { files } : {}) };
  }

  /**
   * Export the font. When the font's alwaysPropose lists export (the default),
   * or propose is set, nothing is written: an export proposal is held for the
   * person to accept. direct: true is the person's own click in the header.
   */
  async function exportFont({ format = 'zip', propose = false, direct = false } = {}) {
    const summary = exportSummary(format);
    const always = settingsOf(session.font).agent.alwaysPropose.includes('export');
    if (!direct && (propose || always)) {
      const id = session.holdExport({ format, summary, why: `Export ${summary.label}` });
      return { proposal: id, reason: always ? 'export always asks for review' : 'asked to propose', ...summary, accept: `The person accepts it: accept ${id}` };
    }
    return { ...summary, ...(await writeExport(format)) };
  }

  /** The person accepts an export proposal: the file is written. */
  async function accept(id) {
    const p = session.state.exports.get(id);
    if (!p) throw new Error(`No open export ${id}`);
    session.state.exports.delete(id);
    const r = await writeExport(p.format);
    session.state.log.push({ tool: 'commit', proposal: id, accepted: [r.exported] });
    session.notify('commit');
    return { accepted: id, ...r };
  }

  const api = {
    save, list, open, openFiles, openZip, link, export: exportFont, accept, dirty, pendingHistory, formats, hooks,
    get linked() { return linked; },
    get projectId() { return projectId(); },
    /** Mark the current revision as saved (a font loaded from elsewhere). */
    markSaved() { savedRev = session.font.rev; },
  };
  session.files = api;
  return api;
}
