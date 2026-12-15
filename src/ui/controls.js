// The behaviour of the chrome's controls (docs/design/ui-components.md), as light-DOM custom elements: their children
// stay the app's own native buttons and details, styled by the recipes in src/app.css, and the element adds only the
// keyboard the WAI-ARIA Authoring Practices give the pattern (APG, https://www.w3.org/WAI/ARIA/apg/patterns/, checked
// 2026-12-15). Exports `nextIndex` (where an arrow key, Home or End moves focus) and defines `<ui-segmented>` (a group
// of toggle buttons, the APG toolbar's keyboard, one tab stop) and `<ui-menu-button>` (a details menu with the APG menu
// button's keyboard).
// Tabs keep their own APG keyboard in src/ui/layout.js, which uses `nextIndex` too. A group's arrows apply only when it
// was reached by the keyboard: a designer who clicks a tool keeps the arrows for nudging on the canvas.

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
    if (at < 0 || all[at].dataset.focusBy === 'pointer') return;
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

/**
 * A group of toggle buttons, one of them pressed (a scene, a tool, a master): `<ui-segmented role="group" aria-label="Tool">`
 * holding `<button aria-pressed>`s. Left and Right move focus, Home and End go to the ends, Space and Enter press, and
 * the pressed button is the group's one tab stop. The app may replace the buttons at any time; the element follows.
 */
// A page has HTMLElement; Node, which imports this file for `nextIndex` in tests, gets a stand-in it never constructs.
const Base = /** @type {typeof HTMLElement} */ (globalThis.HTMLElement ?? class {});

class UISegmented extends Base {
  /** @type {AbortController | null} */
  #ac = null;
  connectedCallback() {
    this.#ac = new AbortController();
    const roving = rovingFocus(this, { items: 'button', current: (b) => b.getAttribute('aria-pressed') === 'true', signal: this.#ac.signal });
    const observer = new MutationObserver(() => { if (!this.contains(document.activeElement)) roving.sync(); });
    observer.observe(this, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'disabled'] });
    this.#ac.signal.addEventListener('abort', () => observer.disconnect());
  }
  disconnectedCallback() { this.#ac?.abort(); }
}

/**
 * A menu button over a `<details>` whose `<summary>` opens a `[role="menu"]` of `[role="menuitem"]` buttons
 * (APG menu button): Enter, Space or Down on the trigger opens the menu on its first item, Up on its last; in the menu
 * Up and Down move and wrap, Home and End go to the ends, Escape closes and returns focus to the trigger, Tab closes,
 * and choosing an item closes. A field inside the menu (a name to save under) keeps its own keys.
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
    const items = () => /** @type {HTMLElement[]} */ ([...details.querySelectorAll('[role="menuitem"]')]).filter((el) => !el.matches(':disabled') && el.offsetParent !== null);
    const close = (/** @type {boolean} */ refocus) => { details.open = false; if (refocus) summary.focus(); };
    summary.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && details.open) { e.preventDefault(); close(true); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      details.open = true;
      const all = items();
      all[e.key === 'ArrowUp' ? all.length - 1 : 0]?.focus();
    }, { signal });
    // Enter and Space toggle a summary natively; when that opens the menu from the keyboard, focus its first item.
    let byKey = false;
    summary.addEventListener('keydown', (e) => { byKey = e.key === 'Enter' || e.key === ' '; }, { signal });
    details.addEventListener('toggle', () => { if (details.open && byKey) items()[0]?.focus(); byKey = false; }, { signal });
    details.addEventListener('keydown', (e) => {
      if (e.target === summary || !details.open) return;
      if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
      if (e.key === 'Tab') { close(false); return; }
      const all = items();
      const at = all.indexOf(/** @type {HTMLElement} */ (e.target));
      if (at < 0) return; // a field in the menu keeps its own keys
      const to = nextIndex(e.key, at, all.length, 'vertical');
      if (to === null) return;
      e.preventDefault();
      all[to].focus();
    }, { signal });
    details.addEventListener('click', (e) => {
      const item = /** @type {HTMLElement} */ (e.target).closest?.('[role="menuitem"]');
      if (item && item.getAttribute('type') !== 'submit') close(true);
    }, { signal });
  }
  disconnectedCallback() { this.#ac?.abort(); }
}

// How each control got focus, as `data-focus-by` ("pointer" or "keyboard") on the focused element: a press within the
// moment before focus arrives means the pointer. Chromium matches :focus-visible on any key press, so it can't tell a
// clicked tool from a tabbed-to one once a key is down; the canvas reads this attribute to keep Space for panning after
// a click (src/canvas/selectTool.js).
const POINTER_MS = 500;
let pressedAt = -Infinity;

// Defined once, in a page; Node imports this file for `nextIndex` only.
if (globalThis.customElements && !customElements.get('ui-segmented')) {
  // These two watch the whole page for as long as it lives; the controller is the page's, never aborted.
  const { signal } = new AbortController();
  document.addEventListener('pointerdown', (e) => {
    pressedAt = performance.now();
    // A click on the control that already has focus moves no focus, so mark it here too.
    const el = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest?.('button, summary, [tabindex]'));
    if (el && el === document.activeElement) el.dataset.focusBy = 'pointer';
  }, { capture: true, signal });
  document.addEventListener('focusin', (e) => {
    const el = /** @type {HTMLElement} */ (e.target);
    if (el?.dataset) el.dataset.focusBy = performance.now() - pressedAt < POINTER_MS ? 'pointer' : 'keyboard';
  }, { capture: true, signal });
  customElements.define('ui-segmented', UISegmented);
  customElements.define('ui-menu-button', UIMenuButton);
}
