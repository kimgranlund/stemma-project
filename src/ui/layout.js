// The screen layout's chrome: the rail and its left pane, the two pane
// resizers, and the right pane's tabs (docs/design/screen-layout.md). No
// geometry lives here; it only shows, hides and sizes parts of the page.
//
// The pure helpers (clampWidth, readLayout, writeLayout) run in Node tests.

export const PANES = {
  left: { min: 160, max: 360, start: 240 },
  right: { min: 280, max: 480, start: 360 },
};
export const RAIL_ITEMS = ['glyphs', 'layers', 'selection', 'find'];
export const TABS = ['chat', 'decisions', 'changes', 'problems'];
const KEY = 'stemma.layout.v1';

/** A pane width kept inside its range; anything not a number gives the start width. */
export function clampWidth(side, px) {
  const p = PANES[side];
  if (!Number.isFinite(px)) return p.start;
  return Math.round(Math.min(p.max, Math.max(p.min, px)));
}

/** The saved layout, with every field checked: a bad or old value falls back to the default. */
export function readLayout(storage) {
  let raw = null;
  try { raw = JSON.parse(storage?.getItem(KEY) ?? 'null'); } catch { raw = null; }
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    left: clampWidth('left', r.left),
    right: clampWidth('right', r.right),
    rail: RAIL_ITEMS.includes(r.rail) ? r.rail : r.rail === null ? null : 'glyphs',
    tab: TABS.includes(r.tab) ? r.tab : 'chat',
  };
}

export function writeLayout(storage, layout) {
  try { storage?.setItem(KEY, JSON.stringify(layout)); } catch { /* storage full or blocked: the layout just isn't kept */ }
}

/**
 * Wire the chrome. onPane(name|null) and onTab(name) let the app render a
 * pane only while it shows; onResize() runs after a width changes.
 */
export function mountLayout({ root = document, storage = globalThis.localStorage, onPane = () => {}, onTab = () => {}, onResize = () => {} } = {}) {
  const $ = (sel) => root.querySelector(sel);
  const layout = $('#layout');
  const left = $('#left-pane');
  const state = readLayout(storage);
  const save = () => writeLayout(storage, state);

  // ---------------------------------------------------------------- widths
  function setWidth(side, px) {
    state[side] = clampWidth(side, px);
    layout.style.setProperty(`--${side}-pane`, `${state[side]}px`);
    const sep = $(`[data-resize="${side}"]`);
    sep.setAttribute('aria-valuenow', state[side]);
    sep.setAttribute('aria-valuemin', PANES[side].min);
    sep.setAttribute('aria-valuemax', PANES[side].max);
    sep.setAttribute('aria-valuetext', `${state[side]} pixels wide`);
  }
  for (const side of ['left', 'right']) {
    setWidth(side, state[side]);
    const sep = $(`[data-resize="${side}"]`);
    // The left pane grows to the right; the right pane grows to the left.
    const sign = side === 'left' ? 1 : -1;
    sep.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      sep.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = state[side];
      layout.classList.add('resizing');
      const move = (ev) => { setWidth(side, w0 + sign * (ev.clientX - x0)); onResize(); };
      const up = () => {
        sep.removeEventListener('pointermove', move);
        layout.classList.remove('resizing');
        save();
      };
      sep.addEventListener('pointermove', move);
      sep.addEventListener('pointerup', up, { once: true });
      sep.addEventListener('pointercancel', up, { once: true });
    });
    sep.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 40 : 8;
      let w = null;
      if (e.key === 'ArrowRight') w = state[side] + sign * step;
      else if (e.key === 'ArrowLeft') w = state[side] - sign * step;
      else if (e.key === 'Home') w = PANES[side].min;
      else if (e.key === 'End') w = PANES[side].max;
      if (w == null) return;
      e.preventDefault();
      setWidth(side, w); save(); onResize();
    });
  }

  // ---------------------------------------------------------------- rail
  function openPane(name) {
    state.rail = name;
    for (const b of root.querySelectorAll('[data-rail]')) b.setAttribute('aria-expanded', String(b.dataset.rail === name));
    for (const p of root.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== name;
    left.hidden = !name;
    layout.classList.toggle('rail-open', Boolean(name));
    save();
    onPane(name);
    onResize();
  }
  for (const b of root.querySelectorAll('[data-rail]')) {
    // Clicking an item opens its pane; clicking it again closes the pane.
    b.addEventListener('click', () => openPane(state.rail === b.dataset.rail ? null : b.dataset.rail));
  }

  // ---------------------------------------------------------------- tabs
  const tabs = [...root.querySelectorAll('.tabs [role="tab"]')];
  function selectTab(name, { focus = false } = {}) {
    state.tab = name;
    for (const t of tabs) {
      const on = t.dataset.tab === name;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(`#${t.getAttribute('aria-controls')}`).hidden = !on;
      if (on && focus) t.focus();
    }
    if (name === 'chat') badge('chat', null);
    save();
    onTab(name);
  }
  for (const t of tabs) {
    t.addEventListener('click', () => selectTab(t.dataset.tab));
    // Arrow keys move between tabs (WAI-ARIA tabs pattern, automatic activation).
    t.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(t);
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next == null) return;
      e.preventDefault();
      selectTab(tabs[(next + tabs.length) % tabs.length].dataset.tab, { focus: true });
    });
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
    new MutationObserver(() => { if (state.tab !== 'chat') badge('chat', true); }).observe(log, { childList: true });
  }

  openPane(state.rail);
  selectTab(state.tab);
  return { state, openPane, selectTab, badge, setWidth };
}
