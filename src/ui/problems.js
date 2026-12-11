// The Problems UI (docs/design/problems-and-diagnostics.md): the bell in the
// header, the notice at the foot of the canvas, the Problems tab, the report
// form (a modal dialog with a live preview) and Export all. Everything reads
// the one problems buffer (src/diag/capture.js) and builds reports with
// src/diag/report.js; nothing here holds data of its own.

import { buildReport, issueText, issueUrl, exportFileName, noticeText, GROUPS } from '../diag/report.js';

const NOTICE_MS = 6000;

/**
 * diagnostics: the buffer. layout: from mountLayout (selectTab, state). inputs(): what a report needs that the
 * page knows ({ turns, script, log, env, context, app }). download(bytes, name), status(msg).
 */
export function mountProblems({ diagnostics, layout, inputs, download, status = () => {}, root = document, isDragging = () => false }) {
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

  const tabShowing = () => layout.state.tab === 'problems';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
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
          <span class="message">${esc(e.message.split('\n')[0])}</span>
          <span class="repeats">${e.count > 1 ? `×${e.count}` : e.level === 'warn' ? 'warning' : ''}</span>
        </button>
        ${unfolded ? `<pre class="trace">${esc(trace.join('\n'))}</pre>` : ''}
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
  });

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
  });

  // ---------------------------------------------------------------- updates
  diagnostics.subscribe(() => {
    const errs = diagnostics.unseen();
    const grew = errs - lastErrorCount;
    lastErrorCount = errs;
    if (tabShowing()) { diagnostics.markSeen(); lastErrorCount = 0; }
    else if (grew > 0) { const v = diagnostics.view(); showNotice(grew, [...v].reverse().find((e) => e.level === 'error')?.message); }
    counts();
    // No list redraw during a drag preview: the frame budget comes first.
    if (isDragging()) { if (!pendingRender) { pendingRender = true; setTimeout(function again() { if (isDragging()) return setTimeout(again, 100); pendingRender = false; renderList(); }, 100); } }
    else renderList();
    if (dialog.open) renderPreview();
  });

  function showTab() { layout.selectTab('problems', { focus: true }); }
  /** Called by the app's onTab: the tab became visible. */
  function onTab(name) {
    if (name !== 'problems') return;
    diagnostics.markSeen(); lastErrorCount = 0; counts(); renderList(); hideNotice();
  }
  bell.addEventListener('click', showTab);

  // ---------------------------------------------------------------- report form
  function included() { return Object.fromEntries(GROUPS.map((g) => [g, form.elements[`inc-${g}`].checked])); }
  function currentReport(kind = 'report') {
    const i = inputs();
    return buildReport({ ...i, entries: kind === 'export' ? diagnostics.all() : diagnostics.view(), include: kind === 'export' ? {} : included(),
      only: kind === 'export' ? null : only, title: kind === 'export' ? 'Diagnostics export: the whole session' : form.elements.title.value.trim(),
      expected: kind === 'export' ? '' : form.elements.expected.value.trim(), kind,
      outlines: form.elements['inc-outlines'].checked });
  }
  let previewTimer = 0;
  function renderPreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      const r = currentReport();
      preview.textContent = view === 'issue' ? issueText(r) : JSON.stringify(r, null, 2);
      issueLink.dataset.url = issueUrl(r);
      const n = r.errors?.length ?? 0;
      dialog.querySelector('[data-errors-count]').textContent = only ? `${n} picked` : `${n}`;
    }, 60);
  }
  function openForm({ only: ids = null, from = null } = {}) {
    only = ids;
    opener = from ?? root.activeElement;
    const entries = ids ? diagnostics.all().filter((e) => ids.includes(e.id)) : diagnostics.view();
    form.elements.title.value = buildReport({ entries, include: { chat: false, ops: false, env: false } }).title;
    dialog.querySelector('[data-only-note]').hidden = !ids;
    dialog.showModal();
    renderPreview();
    form.elements.expected.focus();
  }
  function setView(v) {
    view = v;
    for (const b of seg) b.setAttribute('aria-pressed', String(b.dataset.view === v));
    renderPreview();
  }
  seg.forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  form.addEventListener('input', renderPreview);
  form.addEventListener('submit', (e) => e.preventDefault());
  dialog.addEventListener('close', () => {
    // Focus goes back to what opened the form; if that is gone (a closed menu, a hidden notice, a redrawn row), to the bell.
    const visible = opener?.isConnected && !opener.closest('[hidden]') && (opener.matches('summary') || !opener.closest('details:not([open])'));
    const back = visible ? opener : bell;
    back.focus();
    opener = null;
  });
  dialog.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'close') dialog.close();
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
  });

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
  });

  counts();
  if (tabShowing()) onTab('problems');
  return { openForm, exportAll, showTab, onTab, renderList, menuItems: [
    { label: 'Report a problem…', act: 'report-problem', run: () => openForm({ from: bell }) },
    { label: 'Export diagnostics…', act: 'export-diagnostics', run: () => exportAll() },
  ] };
}
