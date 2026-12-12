// The selection's two boxes and a resize. With two or more points selected the
// canvas draws the box of the control points (handles included) and the box of
// the curves themselves, and this control reads both and resizes the selection
// around a pivot: typing a width or height runs one transformPoints step, the
// op the agent and the CLI use. A side whose points line up cannot be scaled to
// another size, and the control says so instead of editing.

import { selectionBounds, resizeStep, PIVOT_NAMES } from './selectionActions.js';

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

  function resize(axis) {
    const v = Number(axis === 'width' ? w.value : h.value);
    const step = resizeStep(session.layer, session.state.selection, { [axis]: v, pivot: pivot.value });
    if ('error' in step) { onStatus?.({ error: `Resize: ${step.error}` }); update(); return; }
    const r = session.canvas.commitSteps([step], axis === 'width' ? 'Set width of selection' : 'Set height of selection');
    onStatus?.({ warnings: r.warnings });
  }
  w.addEventListener('change', () => resize('width'), { signal });
  h.addEventListener('change', () => resize('height'), { signal });
  for (const el of [w, h]) el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); update(); el.blur(); } }, { signal });

  function update() {
    const s = session.state;
    const b = s.scene === 'letter' || s.scene === 'line' || s.scene === 'masters' ? selectionBounds(session.layer, s.selection) : null;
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
