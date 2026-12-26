// The Problems UI (docs/design/problems-and-diagnostics.md): the bell in the
// header, the notice at the foot of the canvas, the Problems tab, the report
// form (a modal dialog with a live preview) and Export all. Everything reads
// the one problems buffer (src/diag/capture.js) and builds reports with
// src/diag/report.js; nothing here holds data of its own.

import { buildReport, issueText, issueUrl, exportFileName, noticeText, GROUPS } from '../diag/report.js';
import { TICKET_KINDS, ticketKind } from '../diag/tickets.js';
/** @import { TicketCard } from '../diag/tickets.js' */
import { escapeHtml } from '../core/html.js';
import { prepareImage, toBase64 } from '../agent/images.js';
import { imageFiles } from './chatImages.js';
import { redrawScope } from './redraw.js';

const NOTICE_MS = 6000;

/**
 * diagnostics: the buffer. layout: from mountLayout (selectTab, state). inputs(): what a report needs that the
 * page knows ({ turns, script, log, env, context, app, chatImages }); chatImages() lists the images the chat
 * sent (src/agent/images.js attachments). download(bytes, name), status(msg).
 * @param {{ diagnostics: ReturnType<typeof import('../diag/capture.js').createDiagnostics>, layout: any, inputs: () => any,
 *   download: (bytes: Uint8Array, name: string) => void, status?: (msg: string) => void, root?: Document, isDragging?: () => boolean }} opts
 */
export function mountProblems({ diagnostics, layout, inputs, download, status = () => {}, root = document, isDragging = () => false }) {
  const ac = new AbortController(); // P7: dispose() takes every listener and subscription with it
  const { signal } = ac;
  const $ = (sel) => root.querySelector(sel);
  const bell = $('#problems-bell');
  const bellBadge = bell.querySelector('.badge');
  const tabBadge = $('[data-badge="problems"]');
  const list = $('#problems-list');
  const hiddenNote = $('#problems-hidden');
  const notice = $('#problem-notice');
  const dialog = $('#report-dialog');
  const form = dialog.querySelector('form');
  const preview = dialog.querySelector('[data-preview]');
  const seg = [...dialog.querySelectorAll('[data-view]')];
  const issueLink = dialog.querySelector('[data-act="issue"]');
  const open = new Set(); // entry ids whose trace is unfolded
  let opener = null, only = null, view = 'json', lastErrorCount = 0, noticeRun = { count: 0, since: 0 }, noticeTimer = 0, pendingRender = false;

  const tabShowing = () => layout.state.tab === 'problems' && !$('#panel-problems')?.hidden;
  const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

  // ---------------------------------------------------------------- bell and tab count
  function counts() {
    const n = diagnostics.unseen();
    bellBadge.hidden = !n;
    bellBadge.textContent = n > 99 ? '99+' : String(n);
    bell.setAttribute('aria-label', n ? `Problems, ${n} new` : 'Problems');
    if (tabBadge) { tabBadge.hidden = !n; tabBadge.textContent = bellBadge.textContent; }
  }

  // ---------------------------------------------------------------- list
  function renderList() {
    if (!tabShowing()) return;
    const entries = diagnostics.view().slice().reverse(); // newest first
    list.innerHTML = entries.length ? entries.map((e) => {
      const unfolded = open.has(e.id);
      const trace = [e.cli && `call: ${e.cli}`, e.turn != null && `chat turn ${e.turn}, call ${e.call}`, e.detail, ...(e.stack ?? [])].filter(Boolean);
      return `<li class="problem ${e.level}" data-entry="${e.id}">
        <button type="button" class="problem-row" data-act="toggle" aria-expanded="${unfolded}"${trace.length ? '' : ' disabled'}>
          <span class="when">${time(e.last)}</span><span class="source">${e.source}</span>
          <span class="message">${escapeHtml(e.message.split('\n')[0])}</span>
          <span class="repeats">${e.count > 1 ? `×${e.count}` : e.level === 'warn' ? 'warning' : ''}</span>
        </button>
        ${unfolded ? `<pre class="trace">${escapeHtml(trace.join('\n'))}</pre>` : ''}
        <button type="button" class="link-btn small" data-act="report-one">Report just this</button>
      </li>`;
    }).join('') : '<li class="muted empty">No problems. Errors from the page, the workers, the chat and the canvas collect here.</li>';
    const h = diagnostics.hidden();
    hiddenNote.textContent = h ? `${h} cleared from the list, still in Export all.` : '';
  }
  list.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const id = b.closest('[data-entry]').dataset.entry;
    if (b.dataset.act === 'toggle') { open.has(id) ? open.delete(id) : open.add(id); renderList(); list.querySelector(`[data-entry="${id}"] [data-act="toggle"]`)?.focus(); }
    else openForm({ only: [id], from: b });
  }, { signal });

  // ---------------------------------------------------------------- notice
  function showNotice(newErrors, latest) {
    const t = Date.now();
    if (notice.hidden || t - noticeRun.since > 10_000) noticeRun = { count: 0, since: t };
    noticeRun.count += newErrors;
    const secs = Math.max(1, Math.round((t - noticeRun.since) / 1000));
    notice.querySelector('[data-text]').textContent = noticeText(noticeRun.count, { latest, seconds: noticeRun.count > 1 ? secs : 0 });
    notice.hidden = false;
    armNotice();
  }
  function armNotice() {
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { if (!notice.matches(':hover, :focus-within')) hideNotice(); else armNotice(); }, NOTICE_MS);
  }
  function hideNotice() { clearTimeout(noticeTimer); notice.hidden = true; noticeRun = { count: 0, since: 0 }; }
  notice.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'view') { hideNotice(); showTab(); }
    else if (act === 'report') { hideNotice(); openForm({ from: bell }); }
    else if (act === 'dismiss') hideNotice();
  }, { signal });

  // ---------------------------------------------------------------- updates
  let retryTimer = 0; // the redraw held while a drag preview runs
  const unsubscribe = diagnostics.subscribe(() => {
    const errs = diagnostics.unseen();
    const grew = errs - lastErrorCount;
    lastErrorCount = errs;
    if (tabShowing()) { diagnostics.markSeen(); lastErrorCount = 0; }
    else if (grew > 0) { const v = diagnostics.view(); showNotice(grew, [...v].reverse().find((e) => e.level === 'error')?.message); }
    counts();
    // No list redraw during a drag preview: the frame budget comes first.
    if (isDragging()) {
      if (!pendingRender) {
        pendingRender = true;
        retryTimer = setTimeout(function again() {
          if (signal.aborted) return;
          if (isDragging()) { retryTimer = setTimeout(again, 100); return; }
          pendingRender = false; renderList();
        }, 100);
      }
    }
    else renderList();
    if (dialog.open) renderPreview();
  });

  function showTab() { layout.selectTab('problems', { focus: true }); }
  /** Called by the app's onTab: the tab became visible. */
  function onTab(name) {
    if (name !== 'problems' || !tabShowing()) return;
    diagnostics.markSeen(); lastErrorCount = 0; counts(); renderList(); hideNotice();
  }
  bell.addEventListener('click', showTab, { signal });

  // ---------------------------------------------------------------- report form
  function included() { return Object.fromEntries(GROUPS.map((g) => [g, form.elements[`inc-${g}`].checked])); }
  // Screenshots pasted or dropped into the form, for this report only.
  let shots = [];
  const asImage = (att, source) => ({ ref: att.ref, type: att.mediaType, width: att.width, height: att.height, source, data: toBase64(att.bytes) });
  /** @type {boolean[] | null} */
  let personBoxes = null; // the chat, ops and errors boxes as the person left them, while a draft has set them
  let draftImages = []; // the chat images a drafted ticket names (sha256 refs): they go in whether or not the box is ticked
  function reportImages(kind, chatImages) {
    // Export all is the whole session, so it carries the chat's images; a report carries them when ticked, or those its draft names.
    const all = kind === 'export' || form.elements['inc-images'].checked;
    const fromChat = chatImages.filter((a) => all || draftImages.includes(a.ref)).map((a) => asImage(a, 'chat'));
    return kind === 'export' ? fromChat : [...fromChat, ...shots.map((a) => asImage(a, 'report'))];
  }
  const labelList = () => form.elements.labels.value.split(',').map((/** @type {string} */ l) => l.trim()).filter(Boolean);
  function currentReport(kind = 'report') {
    const { chatImages = () => [], ...i } = inputs();
    const ticket = kind === 'export' ? {} : { type: form.elements.type.value, details: form.elements.details.value.trim(), labels: labelList() };
    const notBug = ticket.type !== undefined && ticket.type !== 'bug';
    return buildReport({ ...i, ...ticket, entries: kind === 'export' ? diagnostics.all() : diagnostics.view(), include: kind === 'export' ? {} : included(),
      only: kind === 'export' ? null : only, title: kind === 'export' ? 'Diagnostics export: the whole session' : form.elements.title.value.trim(),
      expected: kind === 'export' || notBug ? '' : form.elements.expected.value.trim(), kind,
      outlines: form.elements['inc-outlines'].checked, images: reportImages(kind, chatImages()) });
  }
  // The Type menu lists the ticket kinds (src/diag/ticketKinds.json), so a new kind needs no change here.
  form.elements.type.replaceChildren(...TICKET_KINDS.map((k) => Object.assign(document.createElement('option'), { value: k.id, textContent: k.label })));
  /** The form as its kind reads: only a bug asks what was expected; the heading and default labels are the kind's. */
  function showType() {
    const k = ticketKind(form.elements.type.value) ?? TICKET_KINDS[0];
    dialog.querySelector('[data-expected]').hidden = k.id !== 'bug';
    dialog.querySelector('[data-report-heading]').textContent = k.id === 'bug' ? 'Report a problem' : k.label;
    form.elements.labels.placeholder = k.labels.join(', ');
  }
  form.elements.type.addEventListener('change', showType, { signal });
  const shotRow = dialog.querySelector('[data-report-shots]');
  // The chips are drawn from scratch: each drawing's listeners go with it.
  const shotSignal = redrawScope(signal);
  function renderShots() {
    const signal = shotSignal(shotRow);
    shotRow.replaceChildren(...shots.map((att) => {
      const chip = document.createElement('span');
      chip.className = 'context-chip image-chip';
      chip.innerHTML = `<span class="context-label">${escapeHtml(`${att.name || 'Screenshot'} · ${att.width}×${att.height}`)}</span><button type="button" class="context-remove" aria-label="Remove this screenshot"><span class="icon icon-x" aria-hidden="true"></span></button>`;
      chip.querySelector('button').addEventListener('click', () => { shots = shots.filter((a) => a !== att); renderShots(); renderPreview(); }, { signal });
      return chip;
    }));
    shotRow.hidden = !shots.length;
  }
  const MAX_SHOTS = 4;
  async function addShots(files) {
    if (shots.length + files.length > MAX_SHOTS) status(`A report takes ${MAX_SHOTS} screenshots; the rest were left out.`);
    for (const f of files.slice(0, Math.max(0, MAX_SHOTS - shots.length))) {
      try {
        const att = await prepareImage(f);
        if (!shots.some((a) => a.hash === att.hash)) shots = [...shots, att];
      } catch (err) { status(String(err?.message ?? err)); }
    }
    renderShots();
    renderPreview();
  }
  form.addEventListener('paste', (e) => {
    const files = imageFiles(e.clipboardData);
    if (!files.length) return;
    e.preventDefault();
    addShots(files);
  }, { signal });
  form.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault(); }, { signal });
  form.addEventListener('drop', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    // Any file dropped on the form is ours: left to the browser, it would open the file and leave the page.
    e.preventDefault();
    const files = imageFiles(e.dataTransfer);
    if (files.length) addShots(files); else status('Only images can go in a report: JPEG, PNG, GIF or WebP.');
  }, { signal });
  const shotChooser = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', multiple: true, hidden: true });
  shotRow.after(shotChooser);
  shotChooser.addEventListener('change', () => { addShots([...(shotChooser.files ?? [])]); shotChooser.value = ''; }, { signal });
  /** The preview shows each image's size, not its base64: the bytes are in what is copied. */
  const shortData = (k, v) => (k === 'data' && typeof v === 'string' && v.length > 80 ? `[${Math.round(v.length * 3 / 4).toLocaleString('en')} bytes of base64, in the copied JSON]` : v);
  let previewTimer = 0;
  function renderPreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      const r = currentReport();
      preview.textContent = view === 'issue' ? issueText(r) : JSON.stringify(r, shortData, 2);
      const sent = inputs().chatImages?.().length ?? 0;
      dialog.querySelector('[data-images-count]').textContent = `(${sent})`;
      issueLink.dataset.url = issueUrl(r);
      const n = r.errors?.length ?? 0;
      dialog.querySelector('[data-errors-count]').textContent = only ? `${n} picked` : `${n}`;
    }, 60);
  }
  /**
   * Open the form. only: the problem ids to report (Report just this). draft: a ticket the agent
   * drafted (session tools.ticket), which fills the type, title, details and labels; a draft that
   * is not a bug leaves out the chat, the operations and the errors, which the person can tick back.
   * @param {{ only?: string[] | null, from?: Element | null, draft?: TicketCard | null }} [opts]
   */
  function openForm({ only: ids = null, from = null, draft = null } = {}) {
    only = ids;
    opener = from ?? root.activeElement;
    const entries = ids ? diagnostics.all().filter((e) => ids.includes(e.id)) : diagnostics.view();
    form.elements.title.value = draft ? draft.title : buildReport({ entries, include: { chat: false, ops: false, env: false } }).title;
    form.elements.type.value = draft?.kind ?? 'bug';
    form.elements.details.value = draft?.body ?? '';
    form.elements.labels.value = draft?.labels.join(', ') ?? '';
    draftImages = draft?.images ?? [];
    // The boxes stay as the person left them. A draft sets three by its kind, and the next form without a
    // draft gets the person's back, since the draft changed them, not the person.
    const boxes = ['chat', 'ops', 'errors'].map((g) => form.elements[`inc-${g}`]);
    if (draft) {
      personBoxes ??= boxes.map((b) => b.checked);
      form.elements.expected.value = '';
      for (const b of boxes) b.checked = draft.kind === 'bug';
    } else if (personBoxes) {
      boxes.forEach((b, i) => { b.checked = /** @type {boolean[]} */ (personBoxes)[i]; });
      personBoxes = null;
    }
    showType();
    shots = [];
    renderShots();
    dialog.querySelector('[data-only-note]').hidden = !ids;
    dialog.showModal();
    renderPreview();
    // A draft is there to review, so focus starts on its title, never on Open GitHub issue: a held Enter
    // from the card's button would otherwise file it unread. A blank report starts with what was expected.
    (draft ? form.elements.title : form.elements.expected).focus();
  }
  function setView(v) {
    view = v;
    for (const b of seg) b.setAttribute('aria-pressed', String(b.dataset.view === v));
    renderPreview();
  }
  seg.forEach((b) => b.addEventListener('click', () => setView(b.dataset.view), { signal }));
  form.addEventListener('input', renderPreview, { signal });
  form.addEventListener('submit', (e) => e.preventDefault(), { signal });
  dialog.addEventListener('close', () => {
    // Focus goes back to what opened the form; if that is gone (a closed menu, a hidden notice, a redrawn row), to the bell.
    const visible = opener?.isConnected && !opener.closest('[hidden]') && (opener.matches('summary') || !opener.closest('details:not([open])'));
    const back = visible ? opener : bell;
    back.focus();
    opener = null;
  }, { signal });
  dialog.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'close') dialog.close();
    else if (act === 'pick-shot') shotChooser.click();
    else if (act === 'copy-json') copy(JSON.stringify(currentReport(), null, 2), b);
    else if (act === 'copy-issue') copy(issueText(currentReport()), b);
    else if (act === 'issue') {
      clearTimeout(previewTimer);
      const r = currentReport();
      // The full JSON goes to the clipboard first, to paste into the issue's details block.
      await copy(JSON.stringify(r, null, 2), null);
      window.open(issueUrl(r), '_blank', 'noopener');
      status('Opened a GitHub issue; the full report JSON is on the clipboard to paste in.');
    }
  }, { signal });

  async function copy(text, button) {
    try {
      await navigator.clipboard.writeText(text);
      if (button) flash(button, 'Copied');
      return true;
    } catch {
      // Clipboard refused (no permission, or not a secure context): select the preview so it can be copied by hand.
      const sel = root.getSelection?.() ?? window.getSelection();
      const range = document.createRange(); range.selectNodeContents(preview); sel.removeAllRanges(); sel.addRange(range);
      if (button) flash(button, 'Select and copy');
      return false;
    }
  }
  function flash(button, text) {
    const was = button.dataset.label ?? button.textContent;
    button.dataset.label = was;
    button.textContent = text;
    setTimeout(() => { button.textContent = was; }, 1500);
  }

  // ---------------------------------------------------------------- export all, clear
  async function exportAll() {
    const r = currentReport('export');
    const json = JSON.stringify(r, null, 2);
    const name = exportFileName(new Date());
    download(new TextEncoder().encode(json), name);
    const copied = await navigator.clipboard?.writeText(json).then(() => true, () => false);
    status(`Saved ${name}${copied ? ' and copied it' : ''}: ${r.errors.length} problems, ${r.chat.turns.length} chat turns.`);
    return { name, report: r };
  }
  $('#panel-problems').addEventListener('click', (e) => {
    const act = e.target.closest('.problems-foot [data-act]')?.dataset.act;
    if (act === 'report') openForm({ from: e.target.closest('button') });
    else if (act === 'export') exportAll();
    else if (act === 'clear') { diagnostics.clearView(); open.clear(); renderList(); }
  }, { signal });

  counts();
  if (tabShowing()) onTab('problems');
  signal.addEventListener('abort', () => { unsubscribe(); clearTimeout(noticeTimer); clearTimeout(previewTimer); clearTimeout(retryTimer); });
  return { dispose: () => ac.abort(), openForm, exportAll, showTab, onTab, renderList, menuItems: [
    { label: 'Report a problem…', act: 'report-problem', run: () => openForm({ from: bell }) },
    { label: 'Export diagnostics…', act: 'export-diagnostics', run: () => exportAll() },
  ] };
}
