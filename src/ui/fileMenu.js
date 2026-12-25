// File controls in the top bar: one menu under the Stemma icon (Kim's pick in
// the round 3 screens exploration) holding Save, Open and Export, and the save
// state beside it. Everything here calls
// the files service (src/store/files.js), the same one the CLI and the agent
// use, so a header Save and a typed "save" share their history.
//
//   Save            to this browser (OPFS); also syncs the linked folder. Cmd-S.
//   Save as a copy  the open font as a new project under another family name (#88); the copy stays open.
//   Open            projects saved in this browser (one that does not open can then be downloaded as it is, #1093), a folder (also a .glyphspackage), a .stemma.zip, a Glyphs file
//                   (.glyphs, Glyphs 2 or 3, or a zipped .glyphspackage), a compiled .otf font, (Chromium) link a folder
//   Storage         delete a saved project (to the trash, or permanently with Shift), and Free storage:
//                   empty the trash and unfinished copies; both work while a failed copy still fails
//   Export          .stemma.zip, UFO zip, .glyphs, .glyphspackage, .otf, .ttf, variable .ttf; a click here is the person's own act, so it downloads now
//   Theme           System, Light or Dark (src/ui/theme.js): a view setting of this browser, never an undo step
//
// The markup hangs off data-act hooks, so the header can be restyled or moved
// without changing the behaviour here.

import { browserCollections } from './browserCollections.js';
import { createStoreClient, readDirectoryHandle, readFileList } from '../store/client.js';
import { createFileService } from '../store/files.js';
import { openedMessage } from '../store/openingReport.js';
import { escapeHtml } from '../core/html.js';
import { masterById, masterOfTarget } from '../core/model.js';
import { quoteWord } from '../core/words.js';
import { glyphDrawings, glyphImagesFile } from '../store/glyphImages.js';
import { keyText } from './keyLabels.js';
import { THEMES, THEME_LABELS } from './theme.js';
import './controls.js'; // <ui-menu-button>, around the app menu

/** @param {import('./theme.js').Theme} t */
const themeTitle = (t) => (t === 'system' ? 'Follow the light or dark setting of your computer' : `Always ${THEME_LABELS[t].toLowerCase()}, whatever your computer is set to`);

/**
 * extraItems: [{ label, act, run }] added at the foot of the menu (the Problems commands); run is called on click.
 * attachments: files the chat holds for the project (createFileService's attachments; the chat's images).
 * theme: the page's theme (src/ui/theme.js mountTheme); with none the menu has no Theme rows.
 * @param {{ session: any, el: HTMLElement, storageScope?: string | null, onStatus?: (message: string) => void, tell?: (message: string) => void, onOpened?: (font: any) => void, onFailed?: (failure: { action: 'open' | 'save' | 'save as' | 'link' | 'export', file: string, error: any }) => void, extraItems?: Array<{ label: string, act: string, run: () => unknown }>, attachments?: any, theme?: { get: () => import('./theme.js').Theme, set: (theme: import('./theme.js').Theme) => void, forced?: () => boolean } | null }} options
 */
export function mountFileControls({ session, el, storageScope = null, onStatus = () => {}, onOpened = () => {}, onFailed = () => {}, extraItems = [], attachments = null, theme = null, tell = () => {} }) {
  const ac = new AbortController(); // P7: dispose() takes every listener and subscription with it
  const { signal } = ac;
  const store = createStoreClient({ scope: storageScope });
  /** The File System Access folder picker, where the browser has one (Chromium). */
  const picker = /** @type {Window & { showDirectoryPicker?: (options: { id: string, mode: string }) => Promise<FileSystemDirectoryHandle> }} */ (window);
  const canLink = typeof picker.showDirectoryPicker === 'function';
  const { collectionContext } = browserCollections(storageScope);
  const files = createFileService({ store, session, download, attachments, collectionContext, tell });
  // Every menu item that has a CLI spelling goes through the one file method the CLI and the agent use
  // (session.tools.project, rubric S4), as the person. The file pickers (open a folder, a zip or a
  // .glyphs file, link a folder) carry bytes only a click can give, so they call the service.
  /** @param {any} req */
  const project = (req) => session.tools.project(req, { by: 'person' });
  /** What a failed open reads, for the Problems entry. @param {string | (() => string)} file */
  const opening = (file) => ({ action: /** @type {const} */ ('open'), file });
  /** What a failed export was to write, for the same. @param {string} file */
  const exportOf = (file) => ({ action: /** @type {const} */ ('export'), file });
  /** The font a save writes, by the name the person knows it by. */
  const fontName = () => session.font?.familyName || files.projectId || 'The font';

  el.innerHTML = `
    <ui-menu-button><details class="menu app-menu" data-menu="app">
      <summary class="brand" title="${keyText('File: save, open and export (Cmd-S saves)')}"><img src="src/ui/stemma.svg" alt="Stemma"></summary>
      <div class="menu-items" role="menu">
        <button type="button" role="menuitem" data-act="save" title="Save to this browser; also writes to the linked folder">Save <kbd>${keyText('⌘S')}</kbd></button>
        <button type="button" role="menuitem" data-act="save-as" title="Save the open font as a new project with its own family name and folder; the copy stays open and the original is unchanged">Save as a copy…</button>
        <hr>
        <div class="menu-label muted small">Saved in this browser</div>
        <div data-act="projects" class="menu-group"></div>
        <hr>
        <div class="menu-label muted small">Files on this computer</div>
        <button type="button" role="menuitem" data-act="open-folder" title="Open a .stemma folder, a designspace folder, UFOs or a .glyphspackage folder">Open folder…</button>
        <button type="button" role="menuitem" data-act="open-zip" title="Open a .stemma.zip">Open .stemma.zip…</button>
        <button type="button" role="menuitem" data-act="open-glyphs" title="Import a Glyphs 2 or 3 .glyphs file, or a zipped .glyphspackage, as a new project">Import Glyphs file…</button>
        <button type="button" role="menuitem" data-act="open-font" title="Open a compiled .otf font as a new project: outlines, glyph names, code points and metrics; kerning, features and hints are not read yet">Open a font file (.otf)…</button>
        ${canLink ? '<button type="button" role="menuitem" data-act="link" title="Keep a copy of the project in a folder on disk; every save updates it">Link a folder for saving…</button>' : ''}
        <hr>
        <div class="menu-label muted small">Browser storage</div>
        <div data-act="delete-projects" class="menu-group"></div>
        <button type="button" role="menuitem" data-act="free-storage" title="Empty the trash and remove unfinished copies of opened files that no tab is still writing">Free storage</button>
        <hr>
        <div class="menu-label muted small">Export</div>
        <div data-act="formats" class="menu-group"></div>
        <button type="button" role="menuitem" data-act="svg-one" title="The glyph in view as an SVG image, in the layer in view, live treatments and components drawn in">SVG of the glyph in view</button>
        <button type="button" role="menuitem" data-act="svg-all" title="Every glyph as an SVG image, one file each in a zip, as the Grid shows them: the glyph in view in the layer in view, the others in its master">SVG of every glyph (zip)</button>
        ${theme ? `<hr>
        <div class="menu-label muted small" id="theme-label">Theme</div>
        <div data-act="theme" class="menu-group" role="group" aria-labelledby="theme-label">${THEMES.map((t) => `<label class="menu-check" data-title="${themeTitle(t)}" title="${themeTitle(t)}"><input type="radio" name="stemma-theme" role="menuitemradio" value="${t}"> ${THEME_LABELS[t]}</label>`).join('')}</div>` : ''}
        ${extraItems.length ? `<hr>${extraItems.map((it) => `<button type="button" role="menuitem" data-extra="${escapeHtml(it.act)}">${escapeHtml(it.label)}</button>`).join('')}` : ''}
      </div>
    </details></ui-menu-button>
    <dialog class="report-dialog name-dialog" data-act="copy-dialog" aria-labelledby="copy-title">
      <form data-act="copy-form">
        <header><h2 id="copy-title">Save as a copy</h2></header>
        <div class="report-fields">
          <label>Family name of the copy <input name="family" autocomplete="off" required pattern=".*\\S.*" title="A name with at least one letter or digit" autofocus></label>
          <p class="muted small">The copy stays open. The original is unchanged.</p>
        </div>
        <footer><button type="button" data-act="copy-cancel">Cancel</button><button type="submit" class="primary">Save copy</button></footer>
      </form>
    </dialog>
    <span class="save-state muted small" data-act="save-state" aria-live="polite"></span>
    <input type="file" data-act="zip-input" accept=".zip,application/zip" hidden>
    <input type="file" data-act="glyphs-input" accept=".glyphs,.zip" hidden>
    <input type="file" data-act="font-input" accept=".otf,font/otf" hidden>
    <input type="file" data-act="dir-input" webkitdirectory multiple hidden>`;
  /**
   * A control in the menu by its data-act: a button, an input, a form or a list.
   * @param {string} act
   * @returns {any}
   */
  const q = (act) => el.querySelector(`[data-act="${act}"]`);
  const closeMenus = () => { for (const d of /** @type {NodeListOf<HTMLDetailsElement>} */ (el.querySelectorAll('details.menu'))) d.open = false; };
  const status = (msg) => onStatus(msg);

  function download(bytes, fileName) {
    const url = URL.createObjectURL(new Blob([bytes], { type: fileName.endsWith('.zip') ? 'application/zip' : fileName.endsWith('.json') ? 'application/json' : fileName.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function fillFormats() {
    q('formats').innerHTML = Object.entries(files.formats).map(([k, f]) => `<button type="button" role="menuitem" data-format="${k}" title="${escapeHtml(f.summary)}">${escapeHtml(f.label)}</button>`).join('');
    for (const b of q('formats').querySelectorAll('[data-format]')) b.onclick = () => run(() => noted(project({ action: 'export', format: b.dataset.format, direct: true }), (r) => `# exported ${/** @type {any} */ (r).exported} from the File menu (not replayed)`), (r) => `Exported ${r.exported}${[...r.notes, ...(r.format === 'zip' ? r.written ?? [] : [])].map((n) => ` · ${n}`).join('')}`, exportOf(files.formats[b.dataset.format].label));
  }

  /**
   * Hand over glyphs as SVG images (src/store/glyphImages.js): the glyph in view in the layer in view, or every glyph
   * as the Grid shows them (glyphDrawings: the glyph in view in the layer in view, the others in its master; a glyph
   * with no drawing there is left out), each drawn as the canvas draws it. A view of the font, as Glyphs' image export
   * is: nothing is saved and nothing is replayed.
   * @param {boolean} every
   */
  async function exportImages(every) {
    const s = session.state, font = session.font;
    const m = masterById(font, masterOfTarget(s.master));
    // Drawing every glyph takes a moment: say so, and let the status bar paint before the work starts.
    if (every) { status('Exporting…'); await new Promise((done) => requestAnimationFrame(() => setTimeout(done))); }
    const drawings = glyphDrawings(font, every ? Object.keys(font.glyphs) : [s.glyph], { target: s.master, glyph: s.glyph, live: session.live });
    const file = await glyphImagesFile(drawings, { metrics: m.metrics, zipName: `${font.familyName ?? 'Font'} ${m.name} SVG.zip` });
    if (!file) { status('No drawing to export in this master.'); return; }
    download(file.bytes, file.fileName);
    session.noteLine(`# exported ${file.fileName} as SVG images from the File menu (not replayed)`);
    const notes = drawings.flatMap((d) => (d.note ? [`${d.note}.`] : []));
    status([`Exported ${file.count === 1 ? file.fileName : `${file.count} glyphs as SVG in ${file.fileName}`}${notes.length ? '.' : ''}`, ...notes].join(' '));
  }

  /** Saved projects that did not open in this session: each has a row under its own that downloads its files as they are. @type {Set<string>} */
  const refused = new Set();

  /** Open a saved project. One that does not open can still be got out of this browser. @param {string} id @param {string} name */
  async function openSaved(id, name) {
    try { const r = await project({ action: 'open', project: id, discard: true }); refused.delete(id); return r; } catch (err) {
      refused.add(id);
      refreshProjects();
      // A browser's own error has a message that cannot be set, so this is a new one with all that run and the Problems entry read.
      const { name: kind, side, stage, folder, stack } = err;
      throw Object.assign(new Error(`${String(err.message).replace(/\.$/, '')}. The Stemma menu now has Download ${name}, which hands over its files as they are`, { cause: err }), { name: kind, stack }, side && { side }, stage && { stage, folder });
    }
  }

  /** Hand over a saved project's files as they are, read by nobody, so also those of one that does not open. @param {string} id */
  async function downloadSaved(id) {
    const { bytes, fileName } = await store.exportZip({ projectId: id });
    download(bytes, fileName);
    session.noteLine(`# downloaded ${fileName} from the File menu (not replayed)`);
    return { fileName };
  }

  async function refreshProjects() {
    try {
      const list = await files.list();
      q('projects').innerHTML = list.length
        ? list.map((p) => `<button type="button" role="menuitem" data-project="${p.id}"${p.current ? ' aria-current="true"' : ''}>${escapeHtml(p.name)}${p.current ? ' (open)' : ''}</button>${refused.has(p.id) ? `<button type="button" role="menuitem" data-download="${p.id}" title="This project did not open. Its files as they are, in a .stemma.zip">Download ${escapeHtml(p.name)}</button>` : ''}`).join('')
        : '<button type="button" role="menuitem" disabled>None yet</button>';
      const savedName = (/** @type {HTMLElement} */ b) => String(b.textContent).replace(/ \(open\)$/, '');
      for (const b of q('projects').querySelectorAll('[data-project]')) b.onclick = () => { if (b.dataset.project !== files.projectId && confirmDiscard()) run(() => noted(openSaved(b.dataset.project, savedName(b)), () => `# open ${b.dataset.project} --discard (drops unsaved changes; not replayed)`), openedMsg, opening(savedName(b))); };
      for (const b of q('projects').querySelectorAll('[data-download]')) b.onclick = () => run(() => downloadSaved(b.dataset.download), (r) => `Downloaded ${r.fileName}`, exportOf(`${String(b.textContent).replace(/^Download /, '')} (.stemma.zip)`));
      // Every project but the open one can be deleted: a click moves it to the trash, Shift-click deletes it for good.
      const others = list.filter((p) => !p.current);
      q('delete-projects').innerHTML = others.map((p) => `<button type="button" role="menuitem" data-delete="${p.id}" data-name="${escapeHtml(p.name)}" title="Move to the trash; Shift-click deletes it for good and frees its room now">Delete ${escapeHtml(p.name)}…</button>`).join('');
      for (const b of q('delete-projects').querySelectorAll('[data-delete]')) b.onclick = (e) => {
        const permanently = e.shiftKey;
        if (!window.confirm(permanently ? `Delete ${b.dataset.name} for good? This cannot be undone.` : `Move ${b.dataset.name} to the trash? Free storage empties the trash.`)) return;
        run(() => noted(project({ action: 'delete', project: b.dataset.delete, permanently }), () => `# deleted project ${b.dataset.name}${permanently ? ' for good' : ''} (not replayed)`), deletedMsg);
      };
    } catch (err) { status(`Browser storage is unavailable: ${err.message}`); }
  }

  /** Run a file action: close the menus, report the result or the error. */
  /**
   * A file step that cannot replay (it reads or writes the disk, or deletes): once it succeeds, the
   * session script gets a comment that says it happened.
   * @template T @param {Promise<T> | T} done @param {(r: T) => string} line @returns {Promise<T>}
   */
  async function noted(done, line) {
    const r = await done;
    session.noteLine(line(r));
    return r;
  }

  /**
   * Run one action and show its result in the status line. `failure` names the action and what it reads or writes
   * (the file, folder or project an open reads, the font a save writes, the copy Save as makes, the folder a link
   * keeps): an action that throws is passed to onFailed, which keeps it where it stays (the Problems UI, #486 and
   * #491), and so is an export (#1090). A delete or freeing storage passes none, and a cancelled picker (AbortError) never is.
   * @param {() => Promise<any>} fn @param {(r: any) => string} msg
   * @param {{ action: 'open' | 'save' | 'save as' | 'link' | 'export', file: string | (() => string) }} [failure]
   */
  async function run(fn, msg, failure) {
    closeMenus();
    try {
      const r = await fn();
      if (r) status(msg(r));
      if (r?.opened) onOpened(session.font);
      refreshProjects();
      showState();
      return r;
    } catch (err) {
      // A cancelled picker is the page's AbortError; a worker's refusal named AbortError is still a failure.
      if (err.name !== 'AbortError' || err.side === 'worker') {
        status(err.message);
        if (failure) onFailed({ action: failure.action, file: typeof failure.file === 'function' ? failure.file() : failure.file, error: err });
      }
      // A save that wrote the browser copy but not the folder, or a link rolled back, changes the save state too.
      showState();
      return null;
    }
  }

  // The status line is cut at its end, so what a save kept comes first; tell shows the whole notice, so it is not said here again.
  const keptMsg = (r) => (r.kept ? `${r.kept === 1 ? '1 file kept as it was' : `${r.kept} files kept as they were`} in originals/` : '');
  const savedMsg = (r) => [
    keptMsg(r),
    `Saved ${r.saved} in this browser (${r.filesChanged} file${r.filesChanged === 1 ? '' : 's'} changed)`,
    r.linked && (r.conflicts ? `${r.conflicts.length} file(s) changed on disk were not overwritten: ${r.conflicts.slice(0, 3).join(', ')}` : `synced to ${r.linked}`),
    !r.kept && r.notice,
  ].filter(Boolean).join(' · ');
  const openedMsg = (r) => {
    console.info('[stemma] open report', r);
    return openedMessage(r);
  };

  const deletedMsg = (r) => `Deleted ${r.deleted}${r.permanently ? '' : ' (in the trash until Free storage)'}`;
  const freedMsg = (r) => [
    `Emptied the trash (${r.trashEmptied} item${r.trashEmptied === 1 ? '' : 's'})`,
    r.removed.length && `removed ${r.removed.length} unfinished cop${r.removed.length === 1 ? 'y' : 'ies'}`,
    r.kept.length && `kept ${r.kept.map((k) => `${k.id} (${k.why})`).join(', ')}`,
  ].filter(Boolean).join(' · ');
  q('free-storage').onclick = () => run(() => noted(project({ action: 'free' }), () => '# freed storage (not replayed)'), freedMsg);

  for (const it of extraItems) /** @type {HTMLElement} */ (el.querySelector(`[data-extra="${CSS.escape(it.act)}"]`)).onclick = () => { closeMenus(); it.run(); };

  const save = () => run(() => session.recorded('save', () => project({ action: 'save' })), savedMsg, { action: 'save', file: fontName });
  q('save').onclick = save;
  const copyDialog = q('copy-dialog');
  q('save-as').onclick = () => {
    // The dialog gives focus back to what had it, which has to be there still: the menu's button, not a row of the shut menu.
    closeMenus();
    /** @type {HTMLElement} */ (el.querySelector('[data-menu="app"] > summary')).focus();
    copyDialog.showModal();
  };
  q('copy-cancel').onclick = () => copyDialog.close();
  signal.addEventListener('abort', () => copyDialog.close());
  // The page's own shortcuts would act behind the dialog.
  copyDialog.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => e.stopPropagation(), { signal });
  q('copy-form').onsubmit = (/** @type {SubmitEvent} */ e) => {
    e.preventDefault();
    copyDialog.close();
    const input = q('copy-form').elements.family;
    const name = input.value;
    run(() => session.recorded(`save --as ${quoteWord(name)}`, () => project({ action: 'copy', name })), (r) => { input.value = ''; return `${r.kept ? `${keptMsg(r)} · ` : ''}Saved a copy as ${r.familyName} (${r.saved}); ${r.copiedFrom ? 'the original is unchanged' : 'it is a new project'}`; }, name.trim() ? { action: 'save as', file: name.trim() } : undefined);
  };
  el.querySelector('[data-menu="app"]').addEventListener('toggle', (e) => { if (/** @type {HTMLDetailsElement} */ (e.target).open) refreshProjects(); }, { signal });
  // The save state stays on show beside the menu.
  // It is derived from the files' state, which no view-state root carries, so it runs on every emit and
  // touches the DOM only when the text or the dot changes (P2).
  const showState = () => {
    const where = files.linked ? ` · linked to ${files.linked.name}` : '';
    const dirty = files.dirty();
    const text = files.projectId ? (dirty ? `Unsaved changes${where}` : `Saved${where}`) : (dirty ? 'Not saved yet' : '');
    // The dot beside the word: saved, unsaved or never saved (styled in app.css).
    const state = files.projectId ? (dirty ? 'unsaved' : 'saved') : (dirty ? 'new' : 'none');
    const node = q('save-state');
    if (node.textContent !== text) node.textContent = text;
    if (node.dataset.state !== state) node.dataset.state = state;
  };
  const unsubscribe = session.subscribe(() => showState());
  signal.addEventListener('abort', unsubscribe);
  q('open-folder').onclick = async () => {
    if (!confirmDiscard()) return;
    if (!canLink) { closeMenus(); q('dir-input').click(); return; }
    let folder = 'the folder';
    await run(async () => {
      const handle = await picker.showDirectoryPicker({ id: 'stemma', mode: 'readwrite' });
      folder = handle.name;
      // A .stemma folder stays linked: saves go back to it. A plain UFO folder is copied, never written.
      return noted(files.openFiles({ files: await readDirectoryHandle(handle), handle, discard: true }), () => `# opened the folder ${handle.name} from disk (not replayed)`);
    }, openedMsg, opening(() => folder));
  };
  q('dir-input').onchange = async (e) => {
    await run(async () => noted(files.openFiles({ files: await readFileList(e.target.files), discard: true }), () => '# opened a folder from disk (not replayed)'), openedMsg, opening(() => e.target.files[0]?.webkitRelativePath?.split('/')[0] || 'the folder'));
    e.target.value = '';
  };
  const imagesFailed = (/** @type {string} */ file) => (/** @type {any} */ error) => { status(`Image export failed: ${error.message}`); onFailed({ ...exportOf(file), error }); };
  q('svg-one').onclick = () => { closeMenus(); exportImages(false).catch(imagesFailed('SVG of the glyph in view')); };
  q('svg-all').onclick = () => { closeMenus(); exportImages(true).catch(imagesFailed('SVG of every glyph')); };
  // The theme rows are radios (APG menuitemradio, as the View menu's rows are checkboxes): the one checked is the theme
  // in force, read again each time the menu opens, and a choice applies at once and leaves the menu open.
  /** Check the row of the theme chosen; the page calls it when the theme changes elsewhere (another tab). */
  let showTheme = () => {};
  if (theme) {
    const radios = () => /** @type {HTMLInputElement[]} */ ([...q('theme').querySelectorAll('input[name="stemma-theme"]')]);
    // In forced colours the choice is set aside (src/ui/theme.js inEffect), and each row's title says so.
    showTheme = () => {
      const forced = Boolean(theme.forced?.());
      for (const r of radios()) {
        r.checked = r.value === theme.get();
        const row = /** @type {HTMLElement} */ (r.closest('label'));
        row.title = forced ? `${row.dataset.title}. Forced colours are on, so the colours of your computer show until they end` : `${row.dataset.title}`;
      }
    };
    showTheme();
    el.querySelector('details.app-menu')?.addEventListener('toggle', showTheme, { signal });
    for (const r of radios()) r.addEventListener('change', () => { if (r.checked) theme.set(/** @type {import('./theme.js').Theme} */ (r.value)); }, { signal });
  }
  q('open-zip').onclick = () => { closeMenus(); if (confirmDiscard()) q('zip-input').click(); };
  q('zip-input').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) await run(async () => noted(files.openZip({ bytes: new Uint8Array(await f.arrayBuffer()), name: f.name, discard: true }), () => `# opened ${f.name} from disk (not replayed)`), openedMsg, opening(f.name));
    e.target.value = '';
  };
  q('open-glyphs').onclick = () => { closeMenus(); if (confirmDiscard()) q('glyphs-input').click(); };
  q('glyphs-input').onchange = async (e) => {
    const f = e.target.files[0];
    // A zipped .glyphspackage opens like any zip: the store finds the package in it.
    const open = f && /\.zip$/i.test(f.name) ? files.openZip : files.openGlyphs;
    if (f) await run(async () => noted(open({ bytes: new Uint8Array(await f.arrayBuffer()), name: f.name, discard: true }), () => `# opened ${f.name} from disk (not replayed)`), openedMsg, opening(f.name));
    e.target.value = '';
  };
  q('open-font').onclick = () => { closeMenus(); if (confirmDiscard()) q('font-input').click(); };
  q('font-input').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) await run(async () => noted(files.openFont({ bytes: new Uint8Array(await f.arrayBuffer()), name: f.name, discard: true }), () => `# opened ${f.name} from disk (not replayed)`), openedMsg, opening(f.name));
    e.target.value = '';
  };
  if (canLink) q('link').onclick = () => {
    let folder = 'The folder';
    return run(async () => {
      const handle = await picker.showDirectoryPicker({ id: 'stemma', mode: 'readwrite' });
      folder = handle.name;
      return noted(files.link(handle), () => '# linked a folder on disk (not replayed)');
    }, savedMsg, { action: 'link', file: () => folder });
  };

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); if (!copyDialog.open) save(); }
  }, { capture: true, signal });
  document.addEventListener('click', (e) => { if (!el.contains(/** @type {Node} */ (e.target))) closeMenus(); }, { signal });

  function confirmDiscard() {
    return !files.dirty() || window.confirm('Open another font? Changes since the last save will be lost.');
  }

  fillFormats();
  refreshProjects();
  showState();
  return { store, files, save, download, refreshFormats: fillFormats, showTheme: () => showTheme(), get linked() { return files.linked; }, dispose: () => ac.abort() };
}

