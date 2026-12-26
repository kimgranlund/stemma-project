// The screen layout's chrome: the rail and its left pane, the two pane
// resizers, and the right pane's tabs (docs/design/screen-layout.md). No
// geometry lives here; it only shows, hides and sizes parts of the page.
//
// The pure helpers (clampWidth, readLayout, writeLayout, paneFit, shownWidth, widestBeside, coveringPane) run in Node
// tests.

import { childController } from './redraw.js';
import { nextIndex, modified } from './controls.js';
import { pageStorage } from '../core/pageStorage.js';

/** Each pane's range, start width and slim width (the width an undragged pane takes in a slim fit, paneFit). */
export const PANES = {
  left: { min: 160, max: 360, start: 240, slim: 208 },
  right: { min: 280, max: 480, start: 360, slim: 320 },
};
/** The rail items written into index.html; panels from src/ui/panels/ join them, each in its rail group. */
export const RAIL_ITEMS = ['glyphs', 'selection', 'find'];
/** What the rail items in index.html show, for the UI manifest the agent reads (src/ui/uiManifest.js); titles match index.html (test/uiContext.test.js). */
export const RAIL_INFO = {
  glyphs: { label: 'Glyphs', title: 'Glyphs' },
  selection: { label: 'Selection', title: "Selection: the selected points' values" },
  find: { label: 'Find', title: 'Find: selectors and commands' },
};
export const TABS = ['chat', 'decisions', 'changes', 'problems'];
/** What each right-pane tab shows, for the UI manifest. */
export const TAB_INFO = {
  chat: { label: 'Chat', title: 'The conversation with the agent and the command line' },
  decisions: { label: 'Decisions', title: 'Open edit, export and skill proposals, each with Accept and Reject' },
  changes: { label: 'Changes', title: 'The undo history, newest first, and the chat\'s tool calls as a script' },
  problems: { label: 'Problems', title: 'Errors the app and the chat recorded, and the problem report' },
};
/** The rail's width (--rail-w) and the narrowest canvas between the panes, round 3's floor for a letter (screen-layout.md). */
const RAIL_W = 48;
const CANVAS_MIN = 400;
/** How far the pointer moves sideways on a pane's edge, in px, before the press is a drag. */
const DRAG_MIN = 3;
/** The widest window whose panes may slim or float: 48 + 240 + 360 + 400 px of canvas is 1048. */
export const NARROW_MAX = RAIL_W + PANES.left.start + PANES.right.start + CANVAS_MIN - 1;
/** The rail's groups, top to bottom, by data-rail-group in index.html; a panel names its group (railGroup). */
export const RAIL_GROUPS = ['glyph', 'font', 'find'];
const KEY = 'stemma.layout.v1';

/** A pane width kept inside its range; anything not a number gives the start width. */
export function clampWidth(side, px) {
  const p = PANES[side];
  if (!Number.isFinite(px)) return p.start;
  return Math.round(Math.min(p.max, Math.max(p.min, px)));
}

/** The saved layout, with every field checked: a bad or old value falls back to the default. items: every rail id. */
export function readLayout(storage, items = RAIL_ITEMS) {
  let raw = null;
  try { raw = JSON.parse(storage?.getItem(KEY) ?? 'null'); } catch { raw = null; }
  const r = raw && typeof raw === 'object' ? raw : {};
  const left = clampWidth('left', r.left), right = clampWidth('right', r.right);
  // sized: the widths the person dragged. A layout saved before it was kept counts a width off its start as dragged.
  const sized = (side, px) => (typeof r.sized?.[side] === 'boolean' ? r.sized[side] : px !== PANES[side].start);
  return {
    left,
    right,
    sized: { left: sized('left', left), right: sized('right', right) },
    rail: items.includes(r.rail) ? r.rail : r.rail === null ? null : 'glyphs',
    tab: TABS.includes(r.tab) ? r.tab : 'chat',
    glyphList: r.glyphList === true, // the Glyphs pane shows a list, not cells
  };
}

/**
 * How a window holds the two panes (the pane fit; docs/design/screen-layout.md, 21 December 2026): 'full', beside
 * the canvas at their widths; 'slim', beside it with each pane the person has not dragged at its slim width; 'float',
 * over the canvas. A window wider than NARROW_MAX is always full. Below it the panes stand beside the canvas as long
 * as 400 px of canvas stays between them, counting the left pane whether it is open or not, so opening the rail
 * never moves the right pane; a width the person dragged is never changed to make room.
 * Modelled on paneFit in noise ui/views/shell-model.mjs at 255a03ea, with Stemma's own widths and floor.
 * @param {number} width  the window's width in px
 * @param {{ left: number, right: number, sized?: { left?: boolean, right?: boolean } }} panes
 * @returns {'full' | 'slim' | 'float'}
 */
export function paneFit(width, { left, right, sized = {} }) {
  if (width > NARROW_MAX) return 'full';
  const room = width - RAIL_W - CANVAS_MIN;
  if (left + right <= room) return 'full';
  return shownWidth('left', left, 'slim', sized.left) + shownWidth('right', right, 'slim', sized.right) <= room ? 'slim' : 'float';
}

/**
 * The width a pane is drawn at in a fit: its slim width in a slim fit unless the person dragged it, else its own.
 * @param {'left' | 'right'} side
 * @param {number} px  the pane's kept width
 * @param {'full' | 'slim' | 'float' | undefined} fit
 * @param {boolean} [sized]  whether the person dragged it
 * @returns {number}
 */
export function shownWidth(side, px, fit, sized = false) {
  return fit === 'slim' && !sized ? Math.min(px, PANES[side].slim) : px;
}

/**
 * The widest the person can make a pane by dragging or keys. Beside the canvas in a window that may slim or float, it
 * stops where the canvas reaches its floor with the other pane as narrow as a slim fit makes it: a wider one would
 * float the panes, and the right pane would vanish while it was being resized.
 * @param {'left' | 'right'} side
 * @param {number} width  the window's width in px
 * @param {{ left: number, right: number, sized?: { left?: boolean, right?: boolean } }} panes
 * @returns {number}
 */
export function widestBeside(side, width, panes) {
  const { max } = PANES[side];
  if (width > NARROW_MAX || paneFit(width, panes) === 'float') return max;
  const other = side === 'left' ? 'right' : 'left';
  return Math.min(max, width - RAIL_W - CANVAS_MIN - shownWidth(other, panes[other], 'slim', panes.sized?.[other]));
}

/**
 * The pane that hides a whole control from sight, or null while any of it shows. It asks the page what is in front at
 * the control's ends, its middle and the gap between the two panes, so a menu or a dialog in front of a pane is not
 * taken for hidden, and a wide field that shows only in that gap is seen. Nothing else can show: a pane is as tall as
 * the canvas. The strip a pane is resized by counts as the pane, though it reaches a few px past its edge. Where two
 * panes hide the control between them, it is the one over its middle. A point outside the window says nothing.
 * @param {Element} control
 * @param {ReadonlyArray<Element>} panes
 * @returns {Element | null}
 */
export function coveringPane(control, panes) {
  const r = control.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const boxes = panes.map((p) => p.getBoundingClientRect());
  const from = Math.max(r.left, Math.min(...boxes.map((b) => b.right))), to = Math.min(r.right, Math.max(...boxes.map((b) => b.left)));
  const gap = from < to ? [(from + to) / 2] : [];
  const points = [r.left + 1, r.right - 1, ...gap, (r.left + r.right) / 2].flatMap((x) => [r.top + 1, r.bottom - 1, (r.top + r.bottom) / 2].map((y) => [x, y]));
  let over = null;
  for (const [x, y] of points) {
    const front = control.ownerDocument.elementFromPoint(x, y);
    if (!front) continue;
    const pane = panes.find((p) => p.contains(front));
    if (!pane || pane.contains(control)) return null;
    over = pane;
  }
  return over;
}

/**
 * Each subpane's group, by subpane id: a subpane id (zones, kerning) is a pane id that opens its
 * group, so the agent, a saved layout and a panel's openPane keep working with the old names.
 * @param {ReadonlyArray<{ id: string, subpanes?: ReadonlyArray<{ id: string }> }>} panels
 * @returns {Map<string, string>}
 */
export function paneHomes(panels) {
  return new Map(panels.flatMap((p) => (p.subpanes ?? []).map((s) => /** @type {[string, string]} */ ([s.id, p.id]))));
}

export function writeLayout(storage, layout) {
  try { storage?.setItem(KEY, JSON.stringify(layout)); } catch { /* storage full or blocked: the layout just isn't kept */ }
}

/**
 * Add a rail button and a pane section for each panel (src/ui/panels/): the button in the panel's rail group, the
 * section after Selection's.
 * Returns each panel's body element and its header's count and actions by id. The panels' own code mounts into these.
 */
function addPanels(root, panels) {
  const rail = root.querySelector('.rail');
  const body = root.querySelector('#left-pane .pane-body');
  const doc = root.ownerDocument ?? root;
  const glyphWork = rail.querySelector('[data-rail-group="glyph"]');
  let afterPane = body.querySelector('[data-pane="selection"]');
  const bodies = {};
  /** @type {Record<string, { count: HTMLElement, actions: HTMLElement }>} */
  const heads = {};
  for (const p of panels) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.dataset.rail = p.id;
    b.setAttribute('aria-controls', 'left-pane');
    b.setAttribute('aria-expanded', 'false');
    b.title = p.title;
    const icon = doc.createElement('span'); icon.setAttribute('aria-hidden', 'true'); icon.className = `icon icon-${p.icon}`;
    const label = doc.createElement('span'); label.className = 'visually-hidden'; label.textContent = p.label;
    b.append(icon, label);
    // A panel joins its rail group, after the items already there (glyph work, after Selection, by default).
    (rail.querySelector(`[data-rail-group="${p.railGroup ?? 'glyph'}"]`) ?? glyphWork).append(b);
    const sec = doc.createElement('section');
    sec.className = 'pane'; sec.dataset.pane = p.id; sec.setAttribute('aria-label', p.label); sec.hidden = true;
    // The pane's header (docs/design/ui-components.md, "Pane anatomy"): its title, then a count and actions the panel
    // sets through ctx.head while it is mounted.
    const head = doc.createElement('header'); head.className = 'pane-head';
    const h = doc.createElement('h2'); h.textContent = p.label;
    const count = doc.createElement('span'); count.className = 'pane-count';
    const actions = doc.createElement('span'); actions.className = 'pane-head-actions';
    head.append(h, count, actions);
    const div = doc.createElement('div'); div.className = 'panel-body';
    sec.append(head, div);
    heads[p.id] = { count, actions };
    afterPane.after(sec); afterPane = sec;
    bodies[p.id] = div;
  }
  return { bodies, heads };
}

/**
 * Wire the chrome. onPane(name|null) and onTab(name) let the app render a
 * pane only while it shows; onResize() runs after a width changes. panels
 * (src/ui/panels/) get a rail button and a pane each, mounted while open.
 * @param {{ root?: Document | HTMLElement, storage?: Storage | null, panels?: any[], panelContext?: object, onPane?: (name: string | null) => void, onTab?: (name: string) => void, onResize?: () => void }} [options]
 */
export function mountLayout({ root = document, storage = pageStorage(), panels = [], panelContext = {}, onPane = () => {}, onTab = () => {}, onResize = () => {} } = {}) {
  const ac = new AbortController(); // P7: dispose() takes every listener and subscription with it
  const { signal } = ac;
  /** @param {string} sel */
  const $ = (sel) => /** @type {HTMLElement} */ (root.querySelector(sel));
  /** @param {string} sel */
  const $$ = (sel) => /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll(sel));
  const layout = $('#layout');
  const left = $('#left-pane');
  const { bodies, heads } = addPanels(root, panels);
  const homes = paneHomes(panels);
  const state = readLayout(storage, [...RAIL_ITEMS, ...panels.map((p) => p.id), ...homes.keys()]);
  /** What the left pane shows for the agent: the pane, or a group's subpane in view (a group reports it). */
  let inView = /** @type {string | null} */ (null);
  let opening = false;
  const onSubpane = (/** @type {string} */ id) => { inView = id; if (!opening) onPane(id); };
  // A panel draws only while its pane is open: mounted on open, stopped on close.
  let stopPanel = null;
  let mounted = null;
  /** Stop the mounted panel and empty its body; a dispose that throws is reported, not raised. */
  function stopMounted() {
    try { stopPanel?.(); } catch (err) { console.error(`panel ${mounted}: stop failed`, err); }
    if (mounted && bodies[mounted]) bodies[mounted].textContent = '';
    if (mounted && heads[mounted]) { heads[mounted].count.textContent = ''; heads[mounted].actions.textContent = ''; }
    stopPanel = null;
    mounted = null;
  }
  /** @param {string | null} name @param {string | null} [subpane] the subpane a group shows first */
  function mountPanel(name, subpane = null) {
    if (name === mounted) return; // already showing: keep its scroll, focus and input
    stopMounted();
    const p = panels.find((x) => x.id === name);
    if (!p) return;
    mounted = name;
    let stop = null;
    try {
      const { count, actions } = heads[name];
      // ctx.head: the header's count (text, '' for none) and its actions (an element the panel appends buttons to);
      // the host empties both when the panel stops.
      const head = { setCount: (/** @type {string} */ text) => { count.textContent = text; }, actions };
      stop = p.mount(bodies[name], { ...panelContext, storage, subpane, onSubpane, head, openPane: (n) => openPane(n), selectTab: (n) => selectTab(n) }) ?? null;
    } catch (err) {
      // One broken panel must not stop the app or every reload that restores it.
      console.error(`panel ${name}: mount failed`, err);
      bodies[name].textContent = 'This panel failed to open. The error is in the console.';
      heads[name].count.textContent = ''; heads[name].actions.textContent = '';
      return;
    }
    // The panel opened another pane while mounting: this one is no longer shown.
    if (mounted !== name) { try { stop?.(); } catch (err) { console.error(`panel ${name}: stop failed`, err); } return; }
    stopPanel = stop;
  }
  // The fit is the window's, not the person's: it is worked out again on every load, never kept.
  const save = () => { const { fit, narrow, ...kept } = state; writeLayout(storage, { ...kept, rail: waiting ?? state.rail }); };
  /**
   * The saved pane that a floating start left closed. It stays the saved choice, and opens if the window grows until the
   * panes stand beside the canvas, unless a pane was opened or closed before that.
   */
  let waiting = /** @type {string | null} */ (null);

  // ---------------------------------------------------------------- widths
  /** The width a pane is drawn at: its own, or its slim width in a slim fit. The kept width never changes for a fit. */
  const shown = (side) => shownWidth(side, state[side], state.fit, state.sized[side]);
  const view = layout.ownerDocument?.defaultView ?? null;
  const widest = (side) => (view ? widestBeside(side, view.innerWidth, state) : PANES[side].max);
  function showWidth(side) {
    const px = shown(side);
    layout.style.setProperty(`--${side}-pane`, `${px}px`);
    const sep = $(`[data-resize="${side}"]`);
    sep.setAttribute('aria-valuenow', String(px));
    sep.setAttribute('aria-valuemin', PANES[side].min);
    sep.setAttribute('aria-valuemax', widest(side));
    sep.setAttribute('aria-valuetext', `${px} pixels wide`);
  }
  /** Set a pane's width: from then on no fit changes it. */
  function setWidth(side, px) {
    state[side] = clampWidth(side, px);
    state.sized[side] = true;
    showWidth(side);
  }
  /**
   * Set a pane's width back to automatic: its start width, which a slim fit may narrow again. Where the panes stood
   * beside the canvas and no longer fit there, both float, and the right one is left open, so the pane whose edge was
   * used never goes away.
   */
  function setAutomatic(side) {
    const beside = !state.narrow;
    state[side] = PANES[side].start;
    state.sized[side] = false;
    showWidth(side);
    refit();
    if (beside && state.narrow) setAgentOpen(true);
    save(); onResize();
  }
  /** Resize a pane by a drag or a key, as far as it can stand beside the canvas. The width it already has sets nothing. */
  function resizeTo(side, px) {
    const to = clampWidth(side, Math.min(px, widest(side)));
    if (to !== shown(side)) setWidth(side, to);
  }
  for (const side of ['left', 'right']) {
    showWidth(side);
    const sep = $(`[data-resize="${side}"]`);
    // The left pane grows to the right; the right pane grows to the left.
    const sign = side === 'left' ? 1 : -1;
    sep.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      sep.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = shown(side);
      layout.classList.add('resizing');
      // One drag's listeners share a signal: whichever of up and cancel comes first removes all three.
      const drag = childController(signal);
      let dragging = false; // a press that slips a pixel or two is not a drag, and must not count the width as set
      const move = (ev) => {
        const dx = ev.clientX - x0;
        if (!dragging && Math.abs(dx) < DRAG_MIN) return;
        dragging = true;
        resizeTo(side, w0 + sign * dx); onResize();
      };
      const up = () => {
        drag.abort();
        layout.classList.remove('resizing');
        refit(); // after the drag, not during it: a pane never jumps from beside the canvas to over it under the pointer
        save();
      };
      sep.addEventListener('pointermove', move, { signal: drag.signal });
      sep.addEventListener('pointerup', up, { signal: drag.signal });
      sep.addEventListener('pointercancel', up, { signal: drag.signal });
    }, { signal });
    sep.addEventListener('dblclick', () => setAutomatic(side), { signal });
    sep.addEventListener('keydown', (e) => {
      // Told in the edge's aria-description and not in its tooltip: a click gives the edge no focus, so that the keys stay
      // the canvas's, and there Delete deletes the selected points. A Mac's Delete key is Backspace. Enter would be the
      // splitter's own key for closing its pane (WAI-ARIA APG, Window Splitter, read 22 December 2026), so it is left free.
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); setAutomatic(side); return; }
      const step = e.shiftKey ? 40 : 8;
      let w = null;
      if (e.key === 'ArrowRight') w = shown(side) + sign * step;
      else if (e.key === 'ArrowLeft') w = shown(side) - sign * step;
      else if (e.key === 'Home') w = PANES[side].min;
      else if (e.key === 'End') w = PANES[side].max;
      if (w == null) return;
      e.preventDefault();
      resizeTo(side, w); refit(); save(); onResize();
    }, { signal });
  }

  // ---------------------------------------------------------------- rail
  /**
   * Open a pane by its id or a subpane's (which opens its group there); null closes the left pane.
   * @param {string | null} target
   * @param {string | null} [wait] the saved pane to keep for a docked window (waiting)
   */
  function openPane(target, wait = null) {
    waiting = wait;
    const sub = target != null && homes.has(target) ? target : null;
    const name = sub ? /** @type {string} */ (homes.get(sub)) : target;
    state.rail = name;
    for (const b of $$('[data-rail]')) b.setAttribute('aria-expanded', String(b.dataset.rail === name));
    for (const p of $$('[data-pane]')) p.hidden = p.dataset.pane !== name;
    left.hidden = !name;
    layout.classList.toggle('rail-open', Boolean(name));
    save();
    opening = true;
    try {
      if (name !== mounted) { inView = name; mountPanel(name, sub); }
      else if (sub) panels.find((x) => x.id === name)?.show?.(sub);
    } finally { opening = false; }
    // Reported once, at the end: a group's open tab, a stack's id, or the pane itself.
    onPane(name ? inView : null);
    onResize();
  }
  for (const b of $$('[data-rail]')) {
    // Clicking an item opens its pane; clicking it again closes the pane.
    b.addEventListener('click', () => openPane(state.rail === b.dataset.rail ? null : b.dataset.rail), { signal });
  }

  // ---------------------------------------------------------------- tabs
  const tabs = [...$$('.tabs [role="tab"]')];
  let agentOpen = false;
  function syncTabs(focus = false) {
    const visible = !state.narrow || agentOpen;
    for (const t of tabs) {
      const on = t.dataset.tab === state.tab;
      t.setAttribute('aria-selected', String(on && visible));
      t.tabIndex = on ? 0 : -1;
      $(`#${t.getAttribute('aria-controls')}`).hidden = !on || !visible;
      if (on && focus) t.focus();
    }
    if (visible && state.tab === 'chat') badge('chat', null);
  }
  function selectTab(name, { focus = false } = {}) {
    state.tab = name;
    if (state.narrow && !agentOpen) setAgentOpen(true);
    syncTabs(focus);
    save();
    onTab(name);
  }
  for (const t of tabs) {
    t.addEventListener('click', () => {
      if (state.narrow && agentOpen && state.tab === t.dataset.tab) setAgentOpen(false);
      else selectTab(t.dataset.tab);
    }, { signal });
    // Arrow keys move between tabs (WAI-ARIA tabs pattern, automatic activation), on a tab reached by the keyboard, as
    // in every group of src/ui/controls.js: after a click the arrows stay the canvas's, and a modified arrow is never a move.
    t.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (t.dataset.focusBy === 'pointer' || modified(e)) return;
      const next = nextIndex(e.key, tabs.indexOf(t), tabs.length, 'vertical');
      if (next === null) return;
      e.preventDefault();
      selectTab(tabs[next].dataset.tab, { focus: true });
    }, { signal });
  }

  /** Show a count (a number) or a dot (true) on a tab; null hides it. */
  function badge(tab, value) {
    const el = $(`[data-badge="${tab}"]`);
    if (!el) return;
    el.hidden = value == null || value === 0 || value === false;
    if (typeof value === 'number') { el.textContent = String(value); el.setAttribute('aria-label', `${value} waiting`); }
    else if (value === true) el.setAttribute('aria-label', 'new messages');
  }

  // While another tab shows, new chat lines would be read by no one: mark the Chat tab instead.
  const log = $('[data-chat-log]');
  if (log && typeof MutationObserver === 'function') {
    const lines = new MutationObserver(() => {
      if (state.tab !== 'chat' || (state.narrow && !agentOpen)) badge('chat', true);
    });
    lines.observe(log, { childList: true });
    signal.addEventListener('abort', () => lines.disconnect(), { once: true });
  }

  // Only the panel folds. Its rail keeps the last tab as a keyboard entry point.
  const right = $('#right-pane');
  function setAgentOpen(on) {
    agentOpen = Boolean(on);
    layout.classList.toggle('agent-open', agentOpen);
    const focused = right?.querySelector('.tab-panel:focus-within');
    syncTabs();
    if (focused && state.narrow && !agentOpen) tabs.find(t => t.tabIndex === 0)?.focus();
    onResize();
  }
  function setNarrow(on) {
    const folded = state.narrow && !agentOpen;
    state.narrow = Boolean(on);
    layout.classList.toggle('narrow', state.narrow);
    setAgentOpen(false);
    if (folded && !on) onTab(state.tab);
  }
  right?.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || !state.narrow || !agentOpen) return;
    e.preventDefault();
    setAgentOpen(false);
    tabs.find(t => t.tabIndex === 0)?.focus();
  }, { signal });
  // Escape on a control that a floating pane hides folds the pane and leaves focus on the control (WCAG 2.2, 2.4.11,
  // docs/design/screen-layout.md, 22 December 2026). Heard as the key leaves the layout: after a menu or a field that
  // used it, and before the canvas's own Escape on the window, which would deselect as well. Two panes that hide it
  // between them fold until some of it shows, a turn for each and no more: a pane that took time to close would still be
  // in front.
  layout.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !state.narrow) return;
    const control = /** @type {Element} */ (e.target);
    const panes = [left, right];
    for (let turn = 0; turn < panes.length; turn++) {
      const pane = coveringPane(control, panes);
      if (!pane) return;
      e.preventDefault();
      if (pane === left) openPane(null); else setAgentOpen(false);
    }
  }, { signal });
  /** Fit the panes to the window: on mounting, when the window resizes and when a pane's width is set. */
  function refit() {
    if (!view) return;
    const fit = paneFit(view.innerWidth, state);
    if (fit === state.fit) { showWidth('left'); showWidth('right'); return; } // the widest each can go follows the window
    const wasFloat = state.fit === 'float';
    state.fit = fit;
    layout.dataset.paneFit = fit;
    showWidth('left'); showWidth('right');
    if (state.narrow === undefined || wasFloat !== (fit === 'float')) setNarrow(fit === 'float');
    if (waiting && !state.narrow) openPane(waiting);
    onResize();
  }
  refit();
  view?.addEventListener('resize', refit, { signal });

  // Where the panes float, the left one starts closed whatever was saved: it would hide the canvas's controls before
  // the person asked for it.
  if (state.narrow) openPane(null, state.rail); else openPane(state.rail);
  syncTabs();
  onTab(state.tab);
  /** Show the right pane on a narrow window (a no-op when it is docked). */
  function showAgent() { if (state.narrow) setAgentOpen(true); }
  // Asking for a tab from elsewhere (a decision's link, the bell) shows the right pane on a narrow window.
  return { state, openPane, selectTab, badge, setWidth: (side, px) => { setWidth(side, px); refit(); }, showAgent, setAgentOpen, setGlyphList: (/** @type {boolean} */ on) => { state.glyphList = on; save(); }, dispose: () => { ac.abort(); stopMounted(); } };
}
