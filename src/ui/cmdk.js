// ⌘K, "Go, do or ask" (docs/design/screen-layout.md): one field that goes to
// a glyph or a scene, runs a command, or asks the agent. The header keeps it
// small; ⌘K (Ctrl-K off the Mac) opens it as a dialog. Everything it does
// goes through calls that already exist: session.canvas, runCommand and the
// chat's own composer, so nothing here edits the font itself.
//
// cmdkItems is pure and runs in Node tests.

import { COMMANDS } from '../tools/commands.js';
import { escapeHtml as esc } from '../core/html.js';

const MAX_GLYPHS = 8;

/**
 * Canvas actions with no key of their own, so they are one ⌘K choice away. Their Glyphs keys mean something else
 * (Kim, 13 December 2026): Cmd-Option-P opens the Palette and Cmd-Option-Shift-O is Remove Overlap in all masters.
 */
const CANVAS_ACTIONS = [
  { id: 'balanceHandles', label: 'Balance handles' },
  { id: 'unionThisMaster', label: 'Union in this master only' },
];

/**
 * The choices for a query, best first: [{ kind, label, hint, value }].
 * kind is glyph, scene, action (a canvas action on the selection), run or ask. A query that starts with a command name
 * runs first; an exact glyph name or character goes first otherwise; asking
 * the agent is always there for anything that is not a bare name.
 * scenes is the list from src/core/scenes.js, passed in.
 * @param {string} query
 * @param {{ font?: any, scenes?: Array<{ id: string, label: string }>, commands?: string[] }} [o]
 */
export function cmdkItems(query, { font, scenes = [], commands = COMMANDS } = {}) {
  const q = String(query ?? '').trim();
  const out = [];
  const lower = q.toLowerCase();
  const first = lower.replace(/^[/>]\s*/, '').split(/\s+/)[0];
  const isCommand = q.length > 0 && commands.includes(first);
  if (isCommand) out.push({ kind: 'run', label: `Run ${q.replace(/^[/>]\s*/, '')}`, hint: 'command', value: q.replace(/^[/>]\s*/, '') });

  if (q && !isCommand) {
    const glyphs = Object.entries(font?.glyphs ?? {});
    const exact = [], starts = [], inside = [];
    for (const [name, g] of glyphs) {
      const char = (g.unicodes ?? []).map((u) => String.fromCodePoint(u));
      const n = name.toLowerCase();
      if (name === q || char.includes(q)) exact.push(name);
      else if (n.startsWith(lower)) starts.push(name);
      else if (lower.length > 1 && n.includes(lower)) inside.push(name);
    }
    for (const name of [...exact, ...starts, ...inside].slice(0, MAX_GLYPHS)) {
      const u = font.glyphs[name].unicodes?.[0];
      out.push({ kind: 'glyph', label: `Go to ${name}`, hint: u != null ? `U+${u.toString(16).toUpperCase().padStart(4, '0')}` : 'glyph', value: name });
    }
    for (const a of CANVAS_ACTIONS) {
      const words = a.label.toLowerCase().split(' ');
      // Three letters at least, so a one-letter glyph name such as o is not taken for "only".
      if (lower.length >= 3 && lower.split(/\s+/).every((w) => words.some((x) => x.startsWith(w)))) out.push({ kind: 'action', label: a.label, hint: 'canvas', value: a.id });
    }
    for (const s of scenes) {
      if (s.label.toLowerCase().startsWith(lower) || `scene ${s.label.toLowerCase()}`.startsWith(lower)) out.push({ kind: 'scene', label: `Show ${s.label}`, hint: 'scene', value: s.id });
    }
  }
  if (!q) {
    for (const s of scenes) out.push({ kind: 'scene', label: `Show ${s.label}`, hint: 'scene', value: s.id });
  }
  if (q && !isCommand) {
    // A single word that names a glyph or scene is a place to go; anything longer is probably a question.
    const ask = { kind: 'ask', label: `Ask the agent: ${q}`, hint: 'chat', value: q };
    // A canvas action it matches word by word goes first, before asking.
    if (out.length && (!/\s/.test(q) || out.some((i) => i.kind === 'action'))) out.push(ask); else out.unshift(ask);
  }
  return out;
}

/**
 * Wire the dialog. run(item) carries a choice out and returns text to show
 * (a command's result) or null to close.
 */
export function mountCmdk({ root = document, font, scenes, run, onOpen = () => {} }) {
  const ac = new AbortController(); // P7: dispose() takes every listener and subscription with it
  const { signal } = ac;
  const $ = (id) => root.getElementById(id);
  const dialog = /** @type {HTMLDialogElement} */ ($('cmdk'));
  const input = /** @type {HTMLInputElement} */ ($('cmdk-input'));
  const list = $('cmdk-list');
  const out = $('cmdk-out');
  let items = [];
  let active = 0;

  function show() {
    items = cmdkItems(input.value, { font: font(), scenes });
    active = Math.min(active, Math.max(0, items.length - 1));
    list.innerHTML = items.map((it, i) => `<li role="option" id="cmdk-opt-${i}" data-i="${i}" aria-selected="${i === active}"><span class="cmdk-kind cmdk-${it.kind}">${esc(it.hint)}</span><span class="cmdk-label">${esc(it.label)}</span></li>`).join('');
    input.setAttribute('aria-activedescendant', items.length ? `cmdk-opt-${active}` : '');
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  async function choose(i) {
    const it = items[i];
    if (!it) return;
    try {
      const text = await run(it);
      if (text == null) close();
      else { out.hidden = false; out.textContent = text; input.select(); }
    } catch (err) {
      out.hidden = false; out.textContent = err.message;
    }
  }

  function open(prefill = '') {
    input.value = prefill;
    out.hidden = true; out.textContent = '';
    active = 0;
    show();
    if (!dialog.open) dialog.showModal();
    input.focus();
    onOpen();
  }
  function close() { if (dialog.open) dialog.close(); }

  input.addEventListener('input', () => { active = 0; show(); }, { signal });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      show();
    } else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
  }, { signal });
  list.addEventListener('click', (e) => { const li = /** @type {HTMLElement} */ (/** @type {Element} */ (e.target).closest('[data-i]')); if (li) choose(Number(li.dataset.i)); }, { signal });
  // A click on the backdrop (the dialog element itself, outside its box) closes it.
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); }, { signal });
  $('cmdk-open').addEventListener('click', () => open(), { signal });
  root.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (dialog.open) close(); else open();
    }
  }, { signal });
  return { open, close, items: () => items, dispose: () => ac.abort() };
}

