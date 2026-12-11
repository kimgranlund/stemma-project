// File controls in the top bar: Save, Open and Export. Everything here calls
// the files service (src/store/files.js), the same one the CLI and the agent
// use, so a header Save and a typed "save" share their history.
//
//   Save            to this browser (OPFS); also syncs the linked folder. Cmd-S.
//   Open ▾          projects saved in this browser, a folder, a .stemma.zip, (Chromium) link a folder
//   Export ▾        .stemma.zip, UFO zip, .glyphs; a click here is the person's own act, so it downloads now
//
// The markup is three plain controls with data-act hooks and no layout of its
// own, so the header can be restyled or moved without touching this file.

import { createStoreClient, readDirectoryHandle, readFileList } from './client.js';
import { createFileService } from './files.js';

export function mountFileControls({ session, el, onStatus = () => {}, onOpened = () => {} }) {
  const store = createStoreClient();
  const canLink = typeof window.showDirectoryPicker === 'function';
  const files = createFileService({ store, session, download });

  el.innerHTML = `
    <button type="button" data-act="save" title="Save to this browser (Cmd-S); also writes to the linked folder">Save</button>
    <details class="menu" data-menu="open">
      <summary title="Open a project">Open</summary>
      <div class="menu-items" role="menu">
        <div class="menu-label muted small">Saved in this browser</div>
        <div data-act="projects" class="menu-group"></div>
        <hr>
        <button type="button" role="menuitem" data-act="open-folder" title="Open a .stemma folder, a designspace folder or UFOs">Folder…</button>
        <button type="button" role="menuitem" data-act="open-zip" title="Open a .stemma.zip">.stemma.zip…</button>
        ${canLink ? '<button type="button" role="menuitem" data-act="link" title="Keep a copy of the project in a folder on disk; every save updates it">Link a folder for saving…</button>' : ''}
      </div>
    </details>
    <details class="menu" data-menu="export">
      <summary title="Download the font as a file">Export</summary>
      <div class="menu-items" role="menu" data-act="formats"></div>
    </details>
    <input type="file" data-act="zip-input" accept=".zip,application/zip" hidden>
    <input type="file" data-act="dir-input" webkitdirectory multiple hidden>`;
  const q = (act) => el.querySelector(`[data-act="${act}"]`);
  const closeMenus = () => { for (const d of el.querySelectorAll('details.menu')) d.open = false; };
  const status = (msg) => onStatus(msg);

  function download(bytes, fileName) {
    const url = URL.createObjectURL(new Blob([bytes], { type: fileName.endsWith('.zip') ? 'application/zip' : 'application/octet-stream' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function fillFormats() {
    q('formats').innerHTML = Object.entries(files.formats).map(([k, f]) => `<button type="button" role="menuitem" data-format="${k}" title="${esc(f.summary)}">${esc(f.label)}</button>`).join('');
    for (const b of q('formats').querySelectorAll('[data-format]')) b.onclick = () => run(() => files.export({ format: b.dataset.format, direct: true }), (r) => `Exported ${r.exported}${r.notes.length ? ` · ${r.notes.join(' ')}` : ''}`);
  }

  async function refreshProjects() {
    try {
      const list = await files.list();
      q('projects').innerHTML = list.length
        ? list.map((p) => `<button type="button" role="menuitem" data-project="${p.id}"${p.current ? ' aria-current="true"' : ''}>${esc(p.name)}${p.current ? ' (open)' : ''}</button>`).join('')
        : '<span class="muted small">None yet</span>';
      for (const b of q('projects').querySelectorAll('[data-project]')) b.onclick = () => { if (b.dataset.project !== files.projectId && confirmDiscard()) run(() => files.open({ project: b.dataset.project, discard: true }), openedMsg); };
    } catch (err) { status(`Browser storage is unavailable: ${err.message}`); }
  }

  /** Run a file action: close the menus, report the result or the error. */
  async function run(fn, msg) {
    closeMenus();
    try {
      const r = await fn();
      if (r) status(msg(r));
      if (r?.opened) onOpened(session.font);
      refreshProjects();
      return r;
    } catch (err) {
      if (err.name !== 'AbortError') status(err.message);
      return null;
    }
  }

  const savedMsg = (r) => [
    `Saved ${r.saved} in this browser (${r.filesChanged} file${r.filesChanged === 1 ? '' : 's'} changed)`,
    r.linked && (r.conflicts ? `${r.conflicts.length} file(s) changed on disk were not overwritten: ${r.conflicts.slice(0, 3).join(', ')}` : `synced to ${r.linked}`),
    r.notice,
  ].filter(Boolean).join(' · ');
  const openedMsg = (r) => {
    const notes = [...r.notes, ...r.problems.map((p) => `${p.glyph ?? p.file ?? ''} ${p.problem}`.trim())];
    console.info('[stemma] open report', r);
    return `Opened ${r.opened} from ${r.from}${notes.length ? ` · ${notes.join(' · ')}` : ''}`;
  };

  const save = () => run(() => files.save(), savedMsg);
  q('save').onclick = save;
  el.querySelector('[data-menu="open"]').addEventListener('toggle', (e) => { if (e.target.open) refreshProjects(); });
  q('open-folder').onclick = async () => {
    if (!confirmDiscard()) return;
    if (!canLink) { closeMenus(); q('dir-input').click(); return; }
    await run(async () => {
      const handle = await window.showDirectoryPicker({ id: 'stemma', mode: 'readwrite' });
      // A .stemma folder stays linked: saves go back to it. A plain UFO folder is copied, never written.
      return files.openFiles({ files: await readDirectoryHandle(handle), handle, discard: true });
    }, openedMsg);
  };
  q('dir-input').onchange = async (e) => {
    await run(async () => files.openFiles({ files: await readFileList(e.target.files), discard: true }), openedMsg);
    e.target.value = '';
  };
  q('open-zip').onclick = () => { closeMenus(); if (confirmDiscard()) q('zip-input').click(); };
  q('zip-input').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) await run(async () => files.openZip({ bytes: new Uint8Array(await f.arrayBuffer()), name: f.name, discard: true }), openedMsg);
    e.target.value = '';
  };
  if (canLink) q('link').onclick = () => run(async () => files.link(await window.showDirectoryPicker({ id: 'stemma', mode: 'readwrite' })), savedMsg);

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  }, { capture: true });
  document.addEventListener('click', (e) => { if (!el.contains(e.target)) closeMenus(); });

  function confirmDiscard() {
    return !files.dirty() || window.confirm('Open another font? Changes since the last save will be lost.');
  }

  fillFormats();
  refreshProjects();
  return { store, files, save, refreshFormats: fillFormats, get linked() { return files.linked; } };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
