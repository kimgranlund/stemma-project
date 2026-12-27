// The behaviour of the chrome's controls (docs/design/ui-components.md), as light-DOM custom elements: their children
// stay the app's own native buttons and details, styled by the recipes in src/app.css, and the element adds only the
// keyboard the WAI-ARIA Authoring Practices give the pattern (APG, https://www.w3.org/WAI/ARIA/apg/patterns/, checked
// 2026-12-15). Exports `nextIndex` (where an arrow key, Home or End moves focus), `modified` (a key with Alt, Ctrl
// or Meta, which no pattern here moves focus on), `restoresMark` (whether a focus keeps the mark it left with) and
// `menuShift` (how far a menu moves to stay inside the canvas), and defines `<ui-segmented>` (a group
// of toggle buttons, the APG toolbar's keyboard, one tab stop) and `<ui-menu-button>` (a details menu with the APG menu
// button's keyboard).
// Tabs keep their own APG keyboard in src/ui/layout.js, which uses `nextIndex` too. A group's arrows apply only when it
// was reached by the keyboard: a designer who clicks a tool keeps the arrows for nudging on the canvas.

import { childController } from './redraw.js';

/** The keys that move focus, and where to: an index into the enabled items, or null for a key that does not move. */
const MOVES = {
  horizontal: { ArrowRight: 1, ArrowLeft: -1 },
  vertical: { ArrowDown: 1, ArrowUp: -1 },
};

/**
 * The index focus moves to from `at` among `count` items for a key, wrapping at the ends; null when the key does not move.
 * @param {string} key
 * @param {number} at
 * @param {number} count
 * @param {'horizontal' | 'vertical'} [orientation]
 * @returns {number | null}
 */
export function nextIndex(key, at, count, orientation = 'horizontal') {
  if (count === 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const step = /** @type {Record<string, number>} */ (MOVES[orientation])[key];
  if (step === undefined) return null;
  return ((at < 0 ? (step > 0 ? -1 : 0) : at) + step + count) % count;
}

/**
 * A key pressed with Alt, Ctrl or Meta: never a move between items (the APG patterns define no modified arrows), so it
 * passes on to the canvas or the browser (Cmd-Arrow nudges by 100, Ctrl-Option-Arrow keeps the curvature). Shift is
 * not counted: Shift-Tab and Shift-Arrow are no moves here either, and nextIndex already ignores them.
 * @param {{ altKey?: boolean, ctrlKey?: boolean, metaKey?: boolean }} e
 */
export const modified = (e) => Boolean(e.altKey || e.ctrlKey || e.metaKey);

/** Keys that choose where focus goes: a focus that follows one is the keyboard's, whatever mark the control had. */
const MOVES_FOCUS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

/**
 * Whether a control taking focus keeps the mark it had when it lost focus, instead of being stamped by the last input:
 * only when focus comes back to the control that last lost focus with a pointer mark (a dialog or a menu closing and
 * returning focus to its opener), after a key that does not choose where focus goes (Escape, Enter, ⌘K). A Tab, an
 * arrow or a press of the pointer always stamps afresh, so a mark from an old click never outlives them.
 * @param {{ returning: boolean, lastInput: 'pointer' | 'keyboard', lastKey: string }} o
 */
export function restoresMark({ returning, lastInput, lastKey }) {
  return returning && lastInput === 'keyboard' && !MOVES_FOCUS.has(lastKey);
}

/**
 * Arrow keys, Home and End move focus among a container's items, and only one of them is a tab stop: the chosen one
 * (`current(item)`), else the one focused last, else the first. Disabled items are skipped.
 * @param {HTMLElement} container
 * @param {{ items: string, orientation?: 'horizontal' | 'vertical', current?: (item: HTMLElement) => boolean, signal: AbortSignal }} options
 * @returns {{ sync: () => void }} `sync` resets the tab stop after the items change
 */
function rovingFocus(container, { items, orientation = 'horizontal', current = () => false, signal }) {
  const list = () => /** @type {HTMLElement[]} */ ([...container.querySelectorAll(items)]).filter((el) => !el.matches(':disabled, [aria-disabled="true"]'));
  /** @type {HTMLElement | null} */
  let last = null;
  function sync() {
    const all = list();
    const stop = all.find(current) ?? (last && all.includes(last) ? last : all[0]);
    for (const el of container.querySelectorAll(items)) /** @type {HTMLElement} */ (el).tabIndex = el === stop ? 0 : -1;
  }
  container.addEventListener('keydown', (e) => {
    const all = list();
    const at = all.indexOf(/** @type {HTMLElement} */ (e.target));
    // Only a group reached by the keyboard takes the arrows: after a click on a tool, the arrows still nudge on the canvas.
    if (at < 0 || all[at].dataset.focusBy === 'pointer' || modified(e)) return;
    const to = nextIndex(e.key, at, all.length, orientation);
    if (to === null) return;
    e.preventDefault();
    all[to].focus();
  }, { signal });
  container.addEventListener('focusin', (e) => {
    const el = /** @type {HTMLElement} */ (e.target);
    if (!list().includes(el)) return;
    last = el;
    for (const other of container.querySelectorAll(items)) /** @type {HTMLElement} */ (other).tabIndex = other === el ? 0 : -1;
  }, { signal });
  // Leaving the group puts the tab stop back on the chosen item, so Tab returns to it.
  container.addEventListener('focusout', (e) => { if (!container.contains(/** @type {Node | null} */ (e.relatedTarget))) sync(); }, { signal });
  sync();
  return { sync };
}

/** Each group in the canvas bar scrolls independently. Move only this viewport, never the page.
 * Leave the frame around the entire focus ring even when the browser scrolled just a sliver into view.
 * @param {HTMLElement} group @param {AbortSignal} signal */
function followSegment(group, signal) {
  function edges() {
    group.toggleAttribute('data-before', group.scrollLeft > 1);
    group.toggleAttribute('data-after', group.scrollWidth - group.clientWidth - group.scrollLeft > 1);
  }
  function reveal() {
    const target = group.querySelector('button:focus') ?? group.querySelector('[aria-pressed="true"]');
    if (!target || !group.clientWidth) return;
    const frame = group.getBoundingClientRect(), button = target.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(group).getPropertyValue('--frame-pad'));
    const left = button.left - frame.left - pad, right = button.right - frame.right + pad;
    if (left < 0 || right > 0) group.scrollLeft += left < 0 ? Math.floor(left) : Math.ceil(right);
    edges();
  }
  group.addEventListener('focusin', reveal, { signal });
  group.addEventListener('focusout', () => queueMicrotask(() => { if (!signal.aborted) reveal(); }), { signal });
  group.addEventListener('scroll', edges, { signal });
  const sizes = new ResizeObserver(reveal);
  sizes.observe(group);
  signal.addEventListener('abort', () => sizes.disconnect(), { once: true });
  return reveal;
}

/**
 * A group of toggle buttons, one of them pressed (a scene, a tool, a master): `<ui-segmented role="group" aria-label="Tool">`
 * holding `<button aria-pressed>`s. Left and Right move focus, Home and End go to the ends, Space and Enter press, and
 * the pressed button is the group's one tab stop. The app may replace the buttons at any time; the element follows, and
 * when it replaced the one that had focus, focus goes to the pressed button so the keyboard is not dropped on the page.
 */
// A page has HTMLElement; Node, which imports this file for `nextIndex` in tests, gets a stand-in it never constructs.
const Base = /** @type {typeof HTMLElement} */ (globalThis.HTMLElement ?? class {});

class UISegmented extends Base {
  /** @type {AbortController | null} */
  #ac = null;
  connectedCallback() {
    this.#ac = new AbortController();
    const { signal } = this.#ac;
    const reveal = this.closest('.axis-bar') ? followSegment(this, signal) : null;
    const roving = rovingFocus(this, { items: 'button', current: (b) => b.getAttribute('aria-pressed') === 'true', signal });
    // Whether focus is in the group, kept across a redraw: a removed button takes focus with it and fires no focusout
    // that says where focus went, so a focusout to nowhere counts as leaving only when its button is still in the page.
    let inside = false;
    // How focus came into the group ("pointer" or "keyboard"), so a button that replaces the focused one keeps its
    // mark: the page's focusin would stamp the refocus by the last input, and after a click and an arrow that is the
    // keyboard, which would hand every later arrow to the group instead of the canvas.
    /** @type {string | undefined} */
    let mark;
    let refocusing = false;
    this.addEventListener('focusin', (e) => {
      inside = true;
      const el = /** @type {HTMLElement} */ (e.target);
      if (refocusing && mark) el.dataset.focusBy = mark;
      else mark = el.dataset?.focusBy;
    }, { signal });
    // A click on the button that already has focus re-marks it without a focusin.
    this.addEventListener('pointerdown', () => { mark = 'pointer'; }, { signal });
    this.addEventListener('focusout', (e) => {
      const from = /** @type {Element} */ (e.target);
      if (e.relatedTarget) inside = this.contains(/** @type {Node} */ (e.relatedTarget));
      else queueMicrotask(() => { if (from.isConnected) inside = false; });
    }, { signal });
    const observer = new MutationObserver(() => {
      reveal?.();
      if (this.contains(document.activeElement)) return;
      roving.sync();
      if (inside && (document.activeElement === document.body || !document.activeElement)) {
        refocusing = true;
        try { /** @type {HTMLElement | null} */ (this.querySelector('button[tabindex="0"]'))?.focus(); } finally { refocusing = false; }
      }
    });
    observer.observe(this, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
    signal.addEventListener('abort', () => observer.disconnect());
  }
  disconnectedCallback() { this.#ac?.abort(); }
}

/**
 * How far a menu moves sideways to stay inside the box that cuts it: 0 while it fits, and its start edge first when the
 * box is narrower than the menu.
 * @param {{ left: number, right: number }} menu
 * @param {{ left: number, right: number }} box
 * @returns {number}
 */
export function menuShift(menu, box) {
  const back = Math.min(0, box.right - menu.right);
  return Math.max(back, box.left - menu.left);
}

/**
 * Move an open menu that its box would cut back inside it, as `--menu-shift` (read by the axis bar's menus in
 * src/app.css).
 * @param {HTMLElement} menu
 * @param {Element} box
 */
function placeInside(menu, box) {
  menu.style.removeProperty('--menu-shift');
  const margin = parseFloat(getComputedStyle(menu).getPropertyValue('--inset')) || 0;
  const { left, right } = box.getBoundingClientRect();
  const by = menuShift(menu.getBoundingClientRect(), { left: left + margin, right: right - margin });
  if (by) menu.style.setProperty('--menu-shift', `${by}px`);
}

/**
 * Keep an open menu inside the box that cuts it, now and whenever that box changes size (the window, a pane), until the
 * signal aborts. A menu that nothing cuts, as the File menu, is left where it is and watches nothing.
 * @param {HTMLElement | null} menu
 * @param {AbortSignal} signal
 */
function keepInside(menu, signal) {
  let box = menu?.parentElement;
  while (box && getComputedStyle(box).overflowX === 'visible') box = box.parentElement;
  if (!menu || !box) return;
  const cuts = box;
  placeInside(menu, cuts);
  const sizes = new ResizeObserver(() => placeInside(menu, cuts));
  sizes.observe(cuts);
  signal.addEventListener('abort', () => sizes.disconnect(), { once: true });
}

/**
 * A menu button over a `<details>` whose `<summary>` opens a `[role="menu"]` of `[role="menuitem"]` buttons
 * (APG menu button): Enter, Space or Down on the trigger opens the menu on its first item, Up on its last; in the menu
 * Up and Down move and wrap, Home and End go to the ends, Escape closes and returns focus to the trigger, and choosing an
 * item closes. A checkbox or radio row (menuitemcheckbox, menuitemradio) is an item too: Space toggles or chooses it and
 * keeps the menu open, Enter does the same and closes, and Left and Right do nothing, since there is no menubar. Tab
 * and Shift-Tab move as they do anywhere, and the menu closes once focus leaves it. A menu holds rows alone: what needs a
 * field asks for it in a dialog (#1015).
 */
class UIMenuButton extends Base {
  /** @type {AbortController | null} */
  #ac = null;
  connectedCallback() {
    this.#ac = new AbortController();
    const { signal } = this.#ac;
    const details = /** @type {HTMLDetailsElement | null} */ (this.querySelector('details'));
    const summary = details?.querySelector('summary');
    if (!details || !summary) return;
    summary.setAttribute('aria-haspopup', 'menu');
    /** The rows in their order on the page, the ones that can take focus now. */
    const items = () => /** @type {HTMLElement[]} */ ([...details.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')])
      .filter((el) => !el.matches(':disabled, [aria-disabled="true"]') && /** @type {HTMLElement} */ (el).offsetParent !== null);
    // A checkbox row (role menuitemcheckbox, as the View menu's) or a radio row (menuitemradio, as the File menu's
    // theme) is an item the keyboard opens on, and it toggles without closing.
    const close = (/** @type {boolean} */ refocus) => { details.open = false; if (refocus) summary.focus(); };
    summary.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && details.open) { e.preventDefault(); close(true); return; }
      if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || modified(e)) return;
      e.preventDefault();
      details.open = true;
      const all = items();
      all[e.key === 'ArrowUp' ? all.length - 1 : 0]?.focus();
    }, { signal });
    // Enter and Space toggle a summary natively; when that opens the menu from the keyboard, focus its first item.
    let byKey = false;
    summary.addEventListener('keydown', (e) => { byKey = e.key === 'Enter' || e.key === ' '; }, { signal });
    summary.addEventListener('pointerdown', () => { byKey = false; }, { signal });
    // While the menu is open it is kept inside its box; closing it, or taking the control off the page, stops that.
    let opened = childController(signal);
    const follow = () => {
      opened.abort();
      if (!details.open) return;
      opened = childController(signal);
      keepInside(details.querySelector('.menu-items'), opened.signal);
    };
    // The tool bar can move to the other half with its menu open. A details queues its toggle event where its open attribute
    // changes, not where it is inserted (HTML, 4.11.1, https://html.spec.whatwg.org/multipage/interactive-elements.html,
    // read 22 December 2026).
    follow();
    details.addEventListener('toggle', () => {
      follow();
      if (details.open && byKey) items()[0]?.focus();
      byKey = false;
    }, { signal });
    details.addEventListener('keydown', (e) => {
      if (e.target === summary || !details.open) return;
      if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
      // A checkbox or radio row as APG's menu says (https://www.w3.org/WAI/ARIA/apg/patterns/menubar/, read
      // 21 December 2026): Enter chooses the row and closes the menu; Left and Right do nothing in a menu with no
      // menubar, so the browser's own move through a radio group, which would check the next row, is stopped.
      const row = /** @type {HTMLInputElement} */ (e.target);
      if (row.matches('[role="menu"] input[type="checkbox"], [role="menu"] input[type="radio"]') && !modified(e)) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); return; }
        if (e.key === 'Enter') {
          e.preventDefault();
          if (!(row.type === 'radio' && row.checked)) row.click();
          close(true);
          return;
        }
      }
      const all = items();
      const at = all.indexOf(/** @type {HTMLElement} */ (e.target));
      if (at < 0) return;
      // Up and Down move between radio rows without choosing one, as APG's menuitemradio does; Space chooses.
      if (modified(e)) return;
      const to = nextIndex(e.key, at, all.length, 'vertical');
      if (to === null) return;
      e.preventDefault();
      all[to].focus();
    }, { signal });
    // Focus leaving the menu (Tab past its end, a click elsewhere) closes it.
    details.addEventListener('focusout', (e) => {
      if (details.open && e.relatedTarget && !details.contains(/** @type {Node} */ (e.relatedTarget))) close(false);
    }, { signal });
    details.addEventListener('click', (e) => {
      const item = /** @type {HTMLElement} */ (e.target).closest?.('[role="menuitem"]');
      if (item) close(true);
    }, { signal });
  }
  disconnectedCallback() { this.#ac?.abort(); }
}

// How each control got focus, as `data-focus-by` ("pointer" or "keyboard") on the focused control, and where the last
// press landed, as `data-pointer-in` (`pressedIn`) on the page. The input that came last decides: a key press
// means the keyboard, a press of the pointer the pointer; Chromium matches :focus-visible on any key press, so it can't
// tell a clicked tool from a tabbed-to one once a key is down. Focus coming back with the window keeps its mark. The
// canvas reads both to keep the arrows, Space and Tab after a click (src/canvas/selectTool.js). Focus handed back by
// code after a key that moves no focus (Escape closing ⌘K or a menu) keeps the pointer mark its control left with
// (`restoresMark`, issue #396), so a clicked tool still nudges after ⌘K and Escape; ⌘K's field is no control, so
// typing in it forgets nothing.
let lastInput = /** @type {'pointer' | 'keyboard'} */ ('keyboard');
let lastKey = '';
/**
 * The control that last lost focus with a pointer mark, the one a dialog or menu may hand focus back to. Forgotten once
 * another control takes focus by the keyboard: whoever moved on by keys inside the menu or dialog keeps working by
 * keys, so the opener comes back marked keyboard. A pointer press or a Tab never restores a mark (`restoresMark`).
 */
/** @type {HTMLElement | null} */
let returnTo = null;
let away = false;
const CONTROLS = 'button, summary, a[href], [role="tab"], [role="menuitem"], [tabindex]';

/**
 * Where a press landed: `canvas`; `text`, on text of a pane or the chat that is no control's or field's, where Select all
 * is then the browser's (`inPageText`, src/canvas/keymap.js); or `chrome`, anywhere else. A scene view is `chrome`:
 * beside an outline it leaves every key with the outline.
 * @param {Element} target
 */
export function pressedIn(target) {
  if (target.closest?.('.stage')) return 'canvas';
  const words = [...target.childNodes ?? []].some((n) => n.nodeType === 3 && n.textContent?.trim());
  return words && target.closest('.left-pane, .right-pane') && !target.closest(`${CONTROLS}, label, input, select, textarea`) ? 'text' : 'chrome';
}

// Defined once, in a page; Node imports this file for `nextIndex` only.
if (globalThis.customElements && !customElements.get('ui-segmented')) {
  // These watch the whole page for as long as it lives; the controller is the page's, never aborted.
  const { signal } = new AbortController();
  document.addEventListener('keydown', (e) => {
    lastInput = 'keyboard';
    lastKey = e.key;
  }, { capture: true, signal });
  document.addEventListener('pointerdown', (e) => {
    lastInput = 'pointer';
    const target = /** @type {Element} */ (e.target);
    document.documentElement.dataset.pointerIn = pressedIn(target);
    // A click on the control that already has focus moves no focus, so mark it here too.
    const el = /** @type {HTMLElement | null} */ (target.closest?.(CONTROLS));
    if (el && el === document.activeElement) el.dataset.focusBy = 'pointer';
  }, { capture: true, signal });
  window.addEventListener('blur', () => { away = true; }, { signal });
  document.addEventListener('focusout', (e) => {
    const el = /** @type {HTMLElement} */ (e.target);
    if (el?.matches?.(CONTROLS) && el.dataset.focusBy === 'pointer') returnTo = el;
  }, { capture: true, signal });
  document.addEventListener('focusin', (e) => {
    const el = /** @type {HTMLElement} */ (e.target);
    if (away) { away = false; if (el?.dataset?.focusBy) return; }
    if (!el?.matches?.(CONTROLS)) return;
    if (restoresMark({ returning: el === returnTo, lastInput, lastKey })) return;
    el.dataset.focusBy = lastInput;
    if (lastInput === 'keyboard' && el !== returnTo) returnTo = null;
  }, { capture: true, signal });
  customElements.define('ui-segmented', UISegmented);
  customElements.define('ui-menu-button', UIMenuButton);
}
