// The keyboard shortcuts sheet (docs/design/screen-layout.md, 2026-12-19): every canvas shortcut in one dialog,
// opened with Cmd-/ (Ctrl-/) or the ⌘/ button in the Selection pane's header. The shortcuts used to fill the Selection pane, which
// is now the inspector; a sheet keeps them one key away without taking the pane, as Figma's own shortcut panel does.

import { keyText } from './keyLabels.js';

/** @typedef {{ title: string, rows: [string, string][] }} ShortcutGroup */

/** The shortcuts by what they act on. Keys first, by their Mac names (keyText gives the others), then what they do. @type {ShortcutGroup[]} */
export const SHORTCUTS = [
  { title: 'Tools', rows: [
    ['V', 'Select'], ['Shift-V', 'Lasso (again: back to Select)'], ['P', 'Pen'], ['L', 'Measure'], ['H', 'Hand'], ['Z', 'Zoom'],
  ] },
  { title: 'Nodes and handles', rows: [
    ['Drag a node', 'Move it with its handles; Option: handles stay; Shift: 0, 45 or 90°'],
    ['Drag a handle', 'Smooth nodes keep the opposite handle collinear; Option: length only; Ctrl-Option: mirror'],
    ['Double-click a node', 'Corner or smooth; Shift: super-smooth (G2)'],
    ['Option-J', 'Split a selected inside corner, or rejoin the two nodes of a split one'],
    ['Delete', 'Delete and refit'],
  ] },
  { title: 'Curves', rows: [
    ['Option-drag a curve', 'Change its fullness'],
    ['Option-click a line', 'Make it a curve'],
    ['One handle, or the two nodes of a curve', 'A slider sets both tensions; Escape puts it back'],
    ['Cmd-K, then balance', 'Balance handles'],
    ['Cmd-Shift-R', 'Correct path direction'],
  ] },
  { title: 'Move and select', rows: [
    ['Arrows', 'Nudge 1; Shift 10; Cmd 100'],
    ['Tab', 'Next node'],
    ['Two or more points', 'A dashed box for the points, a solid box for the curves; type W or H to resize around the pivot'],
    ['Drag an anchor', 'Move it in this master; arrows nudge a selected anchor'],
  ] },
  { title: 'Pen', rows: [
    ['Click', 'A corner'], ['Drag', 'A curve'], ['Click the first node', 'Close the path'],
    ['Enter', 'End an open path'], ['Escape', 'Cancel the draft'], ['Click an open end', 'Continue it'],
  ] },
  { title: 'Measure', rows: [
    ['Move', 'A slice at the pointer'], ['Option', 'A vertical slice'], ['Click', 'Pin the slice'],
  ] },
  { title: 'Paths and clipboard', rows: [
    ['Cmd-C', 'Copy selected segments and anchors (whole paths stay closed)'],
    ['Cmd-V', 'Paste them in every master'],
    ['Cmd-Shift-O', 'Propose a union of the selected whole paths'],
    ['Cmd-Z', 'Undo'],
  ] },
  { title: 'View', rows: [
    ['Cmd- or Ctrl-scroll', 'Zoom'], ['Scroll', 'Pan'], ['Space-drag', 'Pan'],
    ['Cmd-K', 'Go to a glyph or scene, run a command, or ask the agent'],
    ['Cmd-/', 'This sheet'],
  ] },
];

/**
 * Whether a key press opens the sheet: Cmd-/ on a Mac, Ctrl-/ elsewhere, with no Option. Shift counts only as part of
 * typing the slash, on a layout where it is needed (German has it on Shift-7), so not on a key that is a slash without it.
 * @param {KeyboardEvent} e
 */
export const opensSheet = (e) => e.key === '/' && Boolean(e.metaKey || e.ctrlKey) && !e.altKey && !(e.shiftKey && e.code === 'Slash');

/**
 * Add the sheet to the page: a modal dialog, opened by Cmd-/ (Ctrl-/) and by any `[data-open-shortcuts]` button.
 * Escape and its Close button shut it, and the browser returns focus to what had it (HTML's dialog focusing steps).
 * @param {{ root?: Document }} [options]
 * @returns {{ open: () => void, dispose: () => void }}
 */
export function mountShortcuts({ root = document } = {}) {
  const ac = new AbortController(); // P7: the sheet's listeners go with it
  const { signal } = ac;
  const dialog = root.createElement('dialog');
  dialog.id = 'shortcuts-sheet';
  dialog.className = 'shortcuts-sheet';
  dialog.setAttribute('aria-labelledby', 'shortcuts-title');
  const head = root.createElement('header');
  const title = root.createElement('h2'); title.id = 'shortcuts-title'; title.textContent = 'Keyboard shortcuts';
  const close = root.createElement('button');
  close.type = 'button'; close.className = 'icon-btn'; close.setAttribute('aria-label', 'Close');
  close.innerHTML = '<span class="icon icon-x" aria-hidden="true"></span>';
  head.append(title, close);
  const body = root.createElement('div'); body.className = 'shortcuts-groups';
  for (const g of SHORTCUTS) {
    const sec = root.createElement('section');
    const h = root.createElement('h3'); h.textContent = g.title;
    const dl = root.createElement('dl');
    for (const [keys, what] of g.rows) {
      const dt = root.createElement('dt'); dt.textContent = keyText(keys);
      const dd = root.createElement('dd'); dd.textContent = keyText(what);
      dl.append(dt, dd);
    }
    sec.append(h, dl);
    body.append(sec);
  }
  dialog.append(head, body);
  root.body.append(dialog);
  const open = () => { if (!dialog.open) dialog.showModal(); };
  close.addEventListener('click', () => dialog.close(), { signal });
  // Keys pressed in the sheet stay in it: the canvas's keys (tools, Delete, arrows, Escape) listen on the window and
  // would act behind the modal. Escape still closes it, which is the dialog's own default.
  dialog.addEventListener('keydown', (e) => { if (!opensSheet(e)) e.stopPropagation(); }, { signal });
  root.addEventListener('click', (e) => {
    if (/** @type {HTMLElement} */ (e.target).closest?.('[data-open-shortcuts]')) open();
  }, { signal });
  // Taken before the canvas and the tool keys see it, so Cmd-/ never also reaches them.
  // Not while typing (Cmd-/ toggles a comment in many editors) or while another modal is open (⌘K).
  (root.defaultView ?? globalThis).addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    if (!opensSheet(e)) return;
    const el = /** @type {HTMLElement | null} */ (e.target instanceof HTMLElement ? e.target : null);
    if (el && (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable)) return;
    if (!dialog.open && root.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (dialog.open) dialog.close(); else open();
  }, { signal, capture: true });
  return { open, dispose: () => { ac.abort(); if (dialog.open) dialog.close(); dialog.remove(); } };
}
