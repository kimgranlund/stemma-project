// Samples in the Proof bar (docs/design/screen-layout.md, 2026-12-18): saved proof texts, recalled
// into the Proof scene and compared against a build, opened from the bar's Samples button rather
// than from the rail, since a sample is only ever used while proofing. The content is the Samples
// pane's own component (src/ui/panels/samples.js), mounted while the popover is open and stopped
// when it closes, so a closed popover costs nothing, as a closed pane does.
//
// The popover lives outside the scene views: the Proof scene redraws its markup from scratch, so
// a popover inside it would be torn down by every keystroke. The bar's button names it by id
// (popovertarget), and the browser's popover handles light dismiss and the top layer (HTML Living
// Standard, "The popover attribute", read 18 December 2026). Escape is the popover's own listener, so
// that the canvas's Escape does not run as well.

import samples from './panels/samples.js';

/** The popover's id, which the Proof bar's Samples button targets. */
export const SAMPLES_POPOVER = 'samples-popover';

/**
 * Where the popover goes: under the button that opened it, kept inside the window.
 * Pure, so a test can check it without a DOM.
 * @param {{ left: number, bottom: number, right: number }} button the button's rectangle
 * @param {number} width the popover's width
 * @param {number} windowWidth
 * @param {number} margin the space kept to the window's edge
 * @returns {{ left: number, top: number }}
 */
export function popoverPlace(button, width, windowWidth, margin) {
  const left = Math.max(margin, Math.min(button.left, windowWidth - width - margin));
  return { left: Math.round(left), top: Math.round(button.bottom + margin) };
}

/**
 * Add the Samples popover to the page and mount its content while it is open.
 * @param {{ session: any, ui: any, root?: Document }} options
 * @returns {{ dispose: () => void }}
 */
export function mountSamplesPopover({ session, ui, root = document }) {
  const ac = new AbortController(); // P7: the popover's listeners go with it
  const { signal } = ac;
  const pop = root.createElement('div');
  pop.id = SAMPLES_POPOVER;
  pop.className = 'samples-popover';
  pop.setAttribute('popover', 'auto');
  pop.setAttribute('role', 'dialog');
  pop.tabIndex = -1;
  pop.setAttribute('aria-label', samples.label);
  const head = root.createElement('h2'); head.textContent = samples.label;
  const body = root.createElement('div'); body.className = 'panel-body';
  pop.append(head, body);
  root.body.append(pop);
  /** @type {null | (() => void)} */
  let stop = null;
  // The button that opened it and the half it is in (#scene-view or #split-view): the click that toggles it comes first.
  /** @type {HTMLElement | null} */
  let anchor = null;
  let half = '';
  // Escape closed it, so focus goes back to the button; a click outside leaves focus where the person put it.
  let byEscape = false;
  /** @param {Element} el */
  const rendered = (el) => el.getClientRects().length > 0;
  /** The Samples button now in the page: the one that opened it, or, when a Recall redrew that half's bar, the new one
   * in the same half. A half that left Proof keeps its markup hidden, so a hidden button is never the answer. */
  const button = () => {
    if (anchor?.isConnected && rendered(anchor)) return anchor;
    const sel = `[popovertarget="${SAMPLES_POPOVER}"]`;
    const inHalf = half ? [...root.querySelectorAll(`#${half} ${sel}`)] : [];
    return /** @type {HTMLElement | undefined} */ ([...inHalf, ...root.querySelectorAll(sel)].find(rendered)) ?? null;
  };
  const close = () => {
    // Focus goes back to the button (WAI-ARIA APG dialog pattern), even when a Recall redrew the bar and replaced it.
    const back = byEscape || pop.contains(root.activeElement);
    byEscape = false;
    try { stop?.(); } catch (err) { console.error('samples: stop failed', err); }
    stop = null;
    body.textContent = '';
    if (back) button()?.focus();
  };
  // Focus moves into the dialog (WAI-ARIA APG dialog pattern): its first control, or the popover itself.
  const focusFirst = () => (/** @type {HTMLElement | null} */ (body.querySelector('input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled])')) ?? pop).focus();
  root.addEventListener('click', (e) => {
    const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.(`[popovertarget="${SAMPLES_POPOVER}"]`));
    if (!b) return;
    const was = half;
    anchor = b;
    half = b.closest('.scene-view')?.id ?? '';
    pop.dataset.half = half;
    // Open under the other half's button: the browser's toggle would close it, so this click moves it instead.
    if (was !== half && pop.matches(':popover-open')) { e.preventDefault(); place(); focusFirst(); }
  }, { signal, capture: true });
  // Escape closes the popover and nothing else: taken before the canvas's own Escape (src/canvas/selectTool.js),
  // which would clear the selection or leave cut editing, as a menu's Escape is (src/ui/controls.js). The Pen's
  // Escape (src/canvas/penTool.js) leaves an open popover's Escape to it. An Escape that ends an IME composition
  // belongs to the composition.
  const view = root.defaultView ?? globalThis;
  view.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    if (e.key !== 'Escape' || e.isComposing || !pop.matches(':popover-open')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    byEscape = true;
    pop.hidePopover();
  }, { signal, capture: true });
  // Placed before it shows, so it never flashes at the default place, and again when the window is resized while
  // it is open; its width is the --popover-w token.
  const place = () => {
    const at = button();
    if (!at) return;
    const css = getComputedStyle(pop);
    const margin = parseFloat(css.getPropertyValue('--inset')) || 0;
    const width = parseFloat(css.getPropertyValue('--popover-w')) || 0;
    const { left, top } = popoverPlace(at.getBoundingClientRect(), width, root.documentElement.clientWidth, margin);
    pop.style.setProperty('--popover-x', `${left}px`);
    pop.style.setProperty('--popover-y', `${top}px`);
  };
  pop.addEventListener('beforetoggle', (/** @type {any} */ e) => { if (e.newState === 'open') place(); }, { signal });
  view.addEventListener('resize', () => { if (pop.matches(':popover-open')) place(); }, { signal });
  pop.addEventListener('toggle', (/** @type {any} */ e) => {
    if (e.newState !== 'open') { close(); return; }
    if (stop) return; // already mounted
    try {
      const stops = samples.mount(body, { session, ui, openPane() {}, selectTab() {} });
      stop = typeof stops === 'function' ? stops : null;
      focusFirst();
    } catch (err) {
      console.error('samples: mount failed', err);
      body.textContent = 'Samples failed to open. The error is in the console.';
    }
  }, { signal });
  // Samples belong to the Proof scene: when no half shows Proof any more (the agent's view, the CLI's scene, a key),
  // the popover closes with it, as a click elsewhere would close it.
  // It also closes when the half that opened it leaves Proof while the other half keeps it, rather than float over
  // that half's new scene with no button under it.
  const stopFollow = ui.effect(() => [ui.scene(), ui.split()], ([scene, split]) => {
    const shown = half === 'split-view' ? split === 'proof' : half === 'scene-view' ? scene === 'proof' : scene === 'proof' || split === 'proof';
    if (!shown && pop.matches(':popover-open')) pop.hidePopover();
  });
  return { dispose: () => { ac.abort(); stopFollow(); close(); pop.remove(); } };
}
