// The selection's two boxes and a resize. With two or more points selected the
// canvas draws the box of the control points (handles included) and the box of
// the curves themselves, and this control reads both and resizes the selection
// around a pivot: typing a width or height runs one transformPoints step, the
// op the agent and the CLI use. A side whose points line up cannot be scaled to
// another size, and the control says so instead of editing.

import { selectionBounds, resizeSteps, PIVOT_NAMES } from './selectionActions.js';
import { editingInView } from '../core/scenes.js';
import { sourceTargets } from '../core/model.js';

const fmt = (n) => String(Math.round(n * 10) / 10);
const LABELS = { center: 'Center', bottomLeft: 'Bottom left', bottom: 'Bottom', bottomRight: 'Bottom right', left: 'Left', right: 'Right', topLeft: 'Top left', top: 'Top', topRight: 'Top right' };

/**
 * @param {{ session: any, root: HTMLElement, onStatus?: (s: any) => void, signal?: AbortSignal }} o
 */
export function mountBoundsControl({ session, root, onStatus, signal }) {
  root.innerHTML = `<span data-ink></span>
    <label>W <input data-axis="width" type="number" step="1" aria-label="Width of the selected points"></label>
    <label>H <input data-axis="height" type="number" step="1" aria-label="Height of the selected points"></label>
    <select aria-label="Resize around">${PIVOT_NAMES.map((p) => `<option value="${p}">${LABELS[p]}</option>`).join('')}</select>`;
  const ink = /** @type {HTMLElement} */ (root.querySelector('[data-ink]'));
  const w = /** @type {HTMLInputElement} */ (root.querySelector('[data-axis="width"]'));
  const h = /** @type {HTMLInputElement} */ (root.querySelector('[data-axis="height"]'));
  const pivot = /** @type {HTMLSelectElement} */ (root.querySelector('select'));

  let cancelled = false;
  function resize(axis) {
    const el = axis === 'width' ? w : h;
    if (cancelled || el.value.trim() === '') { cancelled = false; update(); return; }
    const v = Number(el.value);
    const b = selectionBounds(session.layer, session.state.selection);
    const span = b ? (axis === 'width' ? b.points.xMax - b.points.xMin : b.points.yMax - b.points.yMin) : null;
    if (span != null && fmt(span) === fmt(v)) return; // the shown value: nothing to do
    const s = session.state;
    // All masters means every source of the glyph, its intermediate layers too, the layer in view first (#251).
    const masters = s.allMasters ? [s.master, ...sourceTargets(session.glyph).filter((id) => id !== s.master)] : [s.master];
    const r = resizeSteps(session.font, session.glyph, s.selection, { [axis]: v, pivot: pivot.value }, masters);
    if ('error' in r) { onStatus?.({ error: `Resize: ${r.error}` }); update(); return; }
    try {
      const done = session.canvas.commitSteps(r.steps, axis === 'width' ? 'Set width of selection' : 'Set height of selection');
      onStatus?.({ warnings: done.warnings });
    } catch (err) { onStatus?.({ error: `Resize: ${err.message.split('\n')[0]}` }); update(); }
  }
  // Enter or leaving the field resizes once; arrow steps in the field only change the number.
  for (const [el, axis] of /** @type {[HTMLInputElement, string][]} */ ([[w, 'width'], [h, 'height']])) {
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); el.blur(); }
      else if (e.key === 'Escape') { e.stopPropagation(); cancelled = true; el.blur(); }
    }, { signal });
    el.addEventListener('blur', () => resize(axis), { signal });
  }

  function update() {
    const s = session.state;
    const b = editingInView(s) ? selectionBounds(session.layer, s.selection) : null;
    if (!b) { root.hidden = true; return; }
    root.hidden = false;
    const P = b.points;
    if (document.activeElement !== w) w.value = fmt(P.xMax - P.xMin);
    if (document.activeElement !== h) h.value = fmt(P.yMax - P.yMin);
    ink.textContent = b.ink ? `Ink ${fmt(b.ink.xMax - b.ink.xMin)} × ${fmt(b.ink.yMax - b.ink.yMin)} · Points` : 'Points';
  }
  return { update };
}

/**
 * Overlay items for the two boxes (font units): the points box dashed, the ink box solid.
 * @param {any} layer
 * @param {Set<string>} selection
 * @returns {any[] | null}
 */
export function boundsOverlay(layer, selection) {
  const b = selectionBounds(layer, selection);
  if (!b) return null;
  const box = (r, cls) => {
    const c = [{ x: r.xMin, y: r.yMin }, { x: r.xMax, y: r.yMin }, { x: r.xMax, y: r.yMax }, { x: r.xMin, y: r.yMax }];
    return c.map((a, i) => ({ kind: 'line', a, b: c[(i + 1) % 4], cls }));
  };
  return [...box(b.points, 'bounds-points'), ...(b.ink ? box(b.ink, 'bounds-ink') : [])];
}
