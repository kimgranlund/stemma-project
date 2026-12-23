// The selection's two boxes and a resize. With two or more points selected the
// canvas draws the box of the control points (handles included) and the box of
// the curves themselves, and this control reads both and resizes the selection
// around a pivot: typing a width or height runs one transformPoints step, the
// op the agent and the CLI use. A side whose points line up cannot be scaled to
// another size, and the control says so instead of editing.

import { selectionBounds, resizeSteps, PIVOT_NAMES } from './selectionActions.js';
import { editingInView } from '../core/scenes.js';
import { findPoint, layerInView, sourceTargets } from '../core/model.js';
import { glyphIdOf, glyphNameOf } from '../core/ids.js';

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
  // What was in view when each field was last filled or typed in: its value is for those points, in that glyph, master and
  // font, though others are selected by the time the field is left (#951).
  /** @type {Record<string, { text: string, history: any[], glyphId: string | null, master: string, ids: string[] }>} */
  const from = {};
  const spanOf = (/** @type {any} */ b, /** @type {string} */ axis) => fmt(axis === 'width' ? b.points.xMax - b.points.xMin : b.points.yMax - b.points.yMin);
  /** @param {string} axis @param {any} b the selection's boxes */
  const keep = (axis, b) => {
    const s = session.state;
    from[axis] = { text: spanOf(b, axis), history: s.undoStack, glyphId: glyphIdOf(session.font, s.glyph), master: s.master, ids: [...s.selection].filter((id) => findPoint(session.layer, id)) };
  };
  function resize(axis) {
    const el = axis === 'width' ? w : h;
    const v = Number(el.value), at = from[axis], s = session.state;
    // Escape or a blank: nothing to do.
    if (cancelled || !at || el.value.trim() === '') { cancelled = false; update(); return; }
    const name = at.history === s.undoStack ? glyphNameOf(session.font, at.glyphId) : null;
    const glyph = name ? session.font.glyphs[name] : null, layer = layerInView(glyph, at.master);
    if (!name || !layer || !at.ids.every((id) => findPoint(layer, id))) { update(); return; } // gone: written nowhere
    const b = selectionBounds(layer, new Set(at.ids));
    if (!b || fmt(v) === spanOf(b, axis)) { update(); return; } // the size they have
    // All masters means every source of the glyph, its intermediate layers too, the layer in view first (#251).
    const masters = s.allMasters ? [at.master, ...sourceTargets(glyph).filter((id) => id !== at.master)] : [at.master];
    const r = resizeSteps(session.font, glyph, new Set(at.ids), { [axis]: v, pivot: pivot.value }, masters);
    if ('error' in r) { onStatus?.({ error: `Resize: ${r.error}` }); update(); return; }
    try {
      const label = `Set ${axis} of selection`;
      // A gesture runs on the glyph in view; once the view has left, the steps name their own through edit.
      const done = name === s.glyph && at.master === s.master ? session.canvas.commitSteps(r.steps, label)
        : session.act('edit', { steps: r.steps.map(({ op, args, master }) => ({ op, args, master, glyph: name })), why: `${label}${s.allMasters ? ' (all masters)' : ''}` });
      onStatus?.({ warnings: done.warnings });
    } catch (err) { onStatus?.({ error: `Resize: ${err.message.split('\n')[0]}` }); update(); }
  }
  // Enter or leaving the field resizes once; arrow steps in the field only change the number.
  for (const [el, axis] of /** @type {[HTMLInputElement, string][]} */ ([[w, 'width'], [h, 'height']])) {
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); el.blur(); }
      else if (e.key === 'Escape') { e.stopPropagation(); cancelled = true; el.blur(); }
    }, { signal });
    el.addEventListener('input', () => { const b = selectionBounds(session.layer, session.state.selection); if (b) keep(axis, b); }, { signal });
    el.addEventListener('blur', () => resize(axis), { signal });
  }

  function update() {
    const s = session.state;
    const b = editingInView(s) ? selectionBounds(session.layer, s.selection) : null;
    if (!b) { root.hidden = true; return; }
    root.hidden = false;
    for (const [el, axis] of /** @type {[HTMLInputElement, string][]} */ ([[w, 'width'], [h, 'height']])) {
      if (document.activeElement === el && el.value !== from[axis]?.text) continue; // being typed in
      keep(axis, b);
      el.value = from[axis].text;
    }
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
