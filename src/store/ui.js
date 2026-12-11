// File controls in the top bar: Save, the projects saved in this browser,
// Open folder, Open zip, Download zip, and (Chromium only) a linked folder on
// disk that each save syncs to.
//
// Every project is kept in the browser (OPFS) first, so saving works offline
// in every browser. A linked folder is a mirror; a .stemma.zip covers browsers
// that cannot write a folder.

import { createStoreClient, readDirectoryHandle, readFileList } from './client.js';
import { ensureGlyphIds } from './project.js';

export function mountFileControls({ session, el, onStatus = () => {}, onOpened = () => {} }) {
  const store = createStoreClient();
  const canLink = typeof window.showDirectoryPicker === 'function';
  const savedEntries = new WeakSet(); // undo entries already written to history
  let linked = null; // { handle, name }
  let sessionId = null;
  let dirtyRev = null;

  ensureGlyphIds(session.font);

  el.innerHTML = `
    <button type="button" data-act="save" title="Save to this browser (Cmd-S); also writes to the linked folder">Save</button>
    <select data-act="projects" title="Projects saved in this browser"><option value="">Projects…</option></select>
    <button type="button" data-act="open-folder" title="Open a .stemma folder, a designspace folder or UFOs">Open folder…</button>
    <button type="button" data-act="open-zip" title="Open a .stemma.zip">Open zip…</button>
    <button type="button" data-act="download" title="Download the project as a .stemma.zip">Download zip</button>
    ${canLink ? '<button type="button" data-act="link" title="Keep a copy of the project in a folder on disk; every save updates it">Link folder…</button>' : ''}
    <input type="file" data-act="zip-input" accept=".zip,application/zip" hidden>
    <input type="file" data-act="dir-input" webkitdirectory multiple hidden>`;
  const q = (act) => el.querySelector(`[data-act="${act}"]`);

  const projectId = () => session.font.project?.manifest?.id ?? null;
  const status = (msg) => onStatus(msg);

  async function refreshProjects() {
    try {
      const list = await store.list();
      q('projects').innerHTML = '<option value="">Projects…</option>' + list.map((p) => `<option value="${p.id}"${p.id === projectId() ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    } catch (err) { status(`Browser storage is unavailable: ${err.message}`); }
  }

  /** Undo entries not yet in history/index.jsonl, as history lines. */
  function pendingHistory() {
    const out = [];
    for (const e of session.state.undoStack) {
      if (savedEntries.has(e)) continue;
      const masters = new Set();
      for (const { before, after } of Object.values(e.glyphs)) for (const m of Object.keys(after.layers)) if (before.layers[m] !== after.layers[m]) masters.add(m);
      out.push({ entry: e, line: { why: e.label, glyphs: Object.keys(e.glyphs), masters: [...masters], outcome: 'applied' } });
    }
    return out;
  }

  async function save() {
    const pending = pendingHistory();
    sessionId ??= crypto.randomUUID().slice(0, 8);
    status('Saving…');
    try {
      const r = await store.save({ font: session.font, history: pending.map((p) => p.line), sessionId, unknownWords: session.words.toJSON(), unknownWordsBase: session.words.base() });
      session.words.markSaved(r.unknownWords);
      for (const p of pending) savedEntries.add(p.entry);
      session.setProject({ ...(session.font.project ?? {}), dir: r.root, manifest: r.manifest });
      dirtyRev = session.font.rev;
      let msg = `Saved ${r.root} in this browser (${r.written.length} file${r.written.length === 1 ? '' : 's'} changed)`;
      if (linked) {
        const s = await store.syncLinked({ projectId: r.projectId, handle: linked.handle });
        msg += s.conflicts.length ? ` · ${s.conflicts.length} file(s) changed on disk were not overwritten: ${s.conflicts.slice(0, 3).join(', ')}` : ` · synced to ${linked.name}`;
      }
      if (!(await store.persisted())) msg += ' · the browser has not agreed to keep this data; download a zip to be safe';
      status(msg);
      refreshProjects();
    } catch (err) { status(`Save failed: ${err.message}`); }
  }

  function opened({ font, report, unknownWords = null, projectId: id }, how) {
    ensureGlyphIds(font);
    session.loadFont(font, { unknownWords });
    dirtyRev = font.rev;
    const notes = [];
    if (report.recovered) notes.push(`an interrupted save was ${report.recovered}`);
    if (report.assignedIds) notes.push(`${report.assignedIds} point ids assigned`);
    if (report.problems.length) notes.push(report.problems.map((p) => `${p.glyph ?? p.file ?? ''} ${p.problem}`.trim()).join('; '));
    if (report.readOnly) notes.push('read-only');
    status(`Opened ${font.familyName}${how ? ` from ${how}` : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}`);
    console.info('[stemma] open report', id, report);
    onOpened(font);
    refreshProjects();
  }

  q('save').onclick = save;
  q('projects').onchange = async (e) => {
    const id = e.target.value;
    if (!id || id === projectId()) return;
    if (!confirmDiscard()) { e.target.value = projectId() ?? ''; return; }
    try { linked = null; opened(await store.load({ projectId: id }), 'this browser'); } catch (err) { status(`Open failed: ${err.message}`); }
  };
  q('open-folder').onclick = async () => {
    if (!confirmDiscard()) return;
    if (!canLink) { q('dir-input').click(); return; }
    try {
      const handle = await window.showDirectoryPicker({ id: 'stemma', mode: 'readwrite' });
      const files = await readDirectoryHandle(handle);
      // A .stemma folder stays linked: saves go back to it. A plain UFO folder is copied, never written.
      const isProject = files.some(([p]) => p === 'stemma.json');
      const r = await store.importFiles({ files, linked: isProject });
      linked = isProject ? { handle, name: handle.name } : null;
      opened(r, handle.name + (linked ? ' (linked)' : ' (copied into a new project)'));
    } catch (err) { if (err.name !== 'AbortError') status(`Open failed: ${err.message}`); }
  };
  q('dir-input').onchange = async (e) => {
    try { opened(await store.importFiles({ files: await readFileList(e.target.files) }), 'a folder (copy)'); } catch (err) { status(`Open failed: ${err.message}`); }
    e.target.value = '';
  };
  q('open-zip').onclick = () => { if (confirmDiscard()) q('zip-input').click(); };
  q('zip-input').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { linked = null; opened(await store.importZip({ bytes: new Uint8Array(await f.arrayBuffer()) }), f.name); } catch (err) { status(`Open failed: ${err.message}`); }
    e.target.value = '';
  };
  q('download').onclick = async () => {
    if (!projectId() || session.font.rev !== dirtyRev) await save();
    try {
      const { bytes, fileName } = await store.exportZip({ projectId: projectId() });
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) { status(`Download failed: ${err.message}`); }
  };
  if (canLink) q('link').onclick = async () => {
    try {
      const handle = await window.showDirectoryPicker({ id: 'stemma', mode: 'readwrite' });
      linked = { handle, name: handle.name };
      await save();
    } catch (err) { if (err.name !== 'AbortError') status(`Link failed: ${err.message}`); }
  };

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  }, { capture: true });

  function confirmDiscard() {
    const unsaved = dirtyRev === null ? session.state.undoStack.length > 0 : session.font.rev !== dirtyRev;
    return !unsaved || window.confirm('Open another font? Changes since the last save will be lost.');
  }

  refreshProjects();
  return { store, save, get linked() { return linked; } };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
