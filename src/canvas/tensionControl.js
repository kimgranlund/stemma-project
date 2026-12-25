// The tension slider: when the selection is one curve (one of its handles, or
// its two nodes), a slider over the canvas sets both handle tensions of that
// segment. Moving it previews setTension (the same op the agent and the CLI
// use) with nothing in history; releasing commits once; Escape puts the curve
// back. Nodes and handle directions never move. A curve without a Tunni point
// (parallel handles) shows why and offers no slider.

import { runOnGlyph } from '../core/compose.js';
import { tensionTarget } from './selectionActions.js';
import { editingInView } from '../core/scenes.js';
import { editPlace, samePlace } from '../core/editPlace.js';
import { commitAt, onStepBack } from './editPlace.js';

const fmt = (n) => (Math.round(n * 100) / 100).toFixed(2);

/**
 * @param {{ session: any, root: HTMLElement, onStatus?: (s: any) => void, signal?: AbortSignal }} o
 */
export function mountTensionControl({ session, root, onStatus, signal }) {
  root.innerHTML = '<label><span data-label></span> <input type="range" min="0.3" max="1" step="0.01" aria-label="Handle tension"></label><output></output>';
  const input = /** @type {HTMLInputElement} */ (root.querySelector('input'));
  const label = /** @type {HTMLElement} */ (root.querySelector('[data-label]'));
  const out = /** @type {HTMLOutputElement} */ (root.querySelector('output'));
  /** @type {{ segment: string, tensions: number[] } | null} */
  let target = null;
  /**
   * The slider pressed, or moved without a press (a key, or an assistive tool): where that began, the slider's right edge and
   * value then, and the last value it gave with the glyph that showed. Once left, a press has ended for good, as a drag on the
   * canvas does (issues #958, #963, #968): it keeps that value, and letting go writes it where it began. pointer: none without
   * a press; away: another glyph or master is in view.
   * @type {{ at: import('../core/editPlace.js').EditPlace, segment: string, pointer: number | undefined, right: number, start: number, value: number, shown: any, left: boolean, away: boolean } | null}
   */
  let drag = null;
  /** The value the slider was last filled with. */
  let filled = 0;

  const step = (/** @type {string} */ segment, /** @type {number} */ v) => ({ op: 'setTension', args: { segments: [segment], tension: v } });
  // The root is held to the right edge, so its own text growing or shrinking leaves this where it is.
  const right = () => root.getBoundingClientRect().right;
  const targetNow = () => (editingInView(session.state) && session.layer ? tensionTarget(session.layer, session.state.selection) : null);

  /** @param {number} [pointer] none for a key or an assistive tool */
  function begin(pointer) {
    if (target && !drag) drag = { at: editPlace(session), segment: target.segment, pointer, right: right(), start: filled, value: filled, shown: null, left: false, away: false };
  }

  /** Heard as it happens: the slider's curve, glyph, master or canvas left it. */
  function follow() {
    if (!drag) return;
    const away = !samePlace(drag.at, editPlace(session));
    const t = away ? null : targetNow();
    if (!t || t.segment !== drag.segment) {
      if (drag.pointer === undefined) { cancel(); return; } // no release will come
      drag.left = true;
      // The browser lets go of the thumb. Else WebKit goes on moving it with the pointer after the button is let go (seen 23 December 2026).
      input.disabled = true;
      input.disabled = false;
    }
    if (away === drag.away) return;
    drag.away = away;
    if (drag.shown) session.canvas.preview(away ? null : drag.shown);
  }

  function preview() {
    if (!drag) begin();
    if (!drag) return;
    // Split or a narrower window moved the slider from under the pointer: its thumb says where the pointer is on the new track.
    if (Math.abs(right() - drag.right) >= 1) drag.left = true;
    if (drag.left) { update(); return; }
    const v = Number(input.value);
    out.value = fmt(v);
    try {
      const r = runOnGlyph(session.registry, session.glyph, session.state.master, step(drag.segment, v), { allMasters: session.state.allMasters || undefined });
      drag.value = v;
      drag.shown = r.glyph;
      session.canvas.preview(r.glyph);
    } catch (err) { onStatus?.({ error: err.message }); }
  }

  /** End the gesture: commit when the value moved, else drop the preview. Focus goes back to the canvas. */
  function commit() {
    const d = drag;
    drag = null;
    if (!d?.shown) { if (d?.left) input.blur(); return; } // the keys go back to the canvas, a redo's too
    try {
      if (Math.abs(d.value - d.start) < 1e-9) { if (!d.away) session.canvas.preview(null); }
      else {
        const r = commitAt(session, d.at, [step(d.segment, d.value)], 'Set tension');
        if (r) onStatus?.({ warnings: r.warnings });
        if (!d.left) filled = d.value; // the next change may come before update does
      }
    } catch (err) { if (!d.away) session.canvas.preview(null); onStatus?.({ error: err.message }); }
    input.blur();
  }

  /** Drop what the drag had. A press still held has ended: a finger goes on moving the slider (Chromium, 23 December 2026). */
  function cancel(held = false) {
    if (!drag) return;
    const { shown, away } = drag;
    if (held && drag.pointer !== undefined) Object.assign(drag, { shown: null, left: true });
    else drag = null;
    if (shown && !away) session.canvas.preview(null);
    update();
  }

  const deaf = session.subscribe(follow);
  signal?.addEventListener('abort', deaf, { once: true });
  // An undo or a redo drops the drag, as it does the canvas's own: written later, it would leave nothing to redo.
  onStepBack(session, () => cancel(true), signal);
  input.addEventListener('pointerdown', (e) => begin(e.pointerId), { signal });
  input.addEventListener('input', preview, { signal });
  // A key or an assistive tool is done with its change, or as the key comes up: WebKit sends no change for the value of the
  // last one. A press is done when its own pointer lets go, which the page hears, since a slider that has gone does not (both
  // seen 23 December 2026).
  for (const done of ['change', 'keyup']) input.addEventListener(done, () => { if (drag && drag.pointer === undefined) commit(); }, { signal });
  const released = (/** @type {PointerEvent} */ e) => { if (drag && e.pointerId === drag.pointer) commit(); };
  window.addEventListener('pointerup', released, { signal });
  window.addEventListener('pointercancel', released, { signal });
  // A new press drops what was never let go: a press whose release went unheard, or a value with no change after it.
  window.addEventListener('pointerdown', (e) => { if (drag && (drag.pointer ?? e.pointerId) === e.pointerId) cancel(); }, { capture: true, signal });
  // The page hears Escape too, before the canvas does: WebKit gives a slider pressed with the mouse no focus (seen the same day).
  // Once the slider has been left, the canvas hears it as well: another finger may be dragging there.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !(drag || e.target === input)) return;
    if (!drag?.left) e.stopPropagation();
    cancel(true); input.blur();
  }, { capture: true, signal });

  /** Follow the selection: show, refill or hide the slider. Never during its own preview. */
  function update() {
    if (drag?.shown && !drag.left) return;
    const t = targetNow();
    if (!t) { target = null; root.hidden = true; return; }
    root.hidden = false;
    if ('error' in t) {
      target = null;
      label.textContent = t.error;
      input.hidden = true; out.value = '';
      return;
    }
    target = t;
    input.hidden = false;
    label.textContent = `Tension ${t.segment}`;
    const [a, b] = t.tensions; // as previewed, so the slider of an ended drag stays at what it had
    input.value = String((a + b) / 2);
    out.value = `${fmt(a)} / ${fmt(b)}`;
    filled = Number(input.value);
  }

  return { update };
}
