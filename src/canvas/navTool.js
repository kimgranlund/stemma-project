// The Hand tool (H) and the Zoom tool (Z), as in Glyphs (Glyphs 4 Handbook,
// "Panning" and "Zooming", read 2026-12-13): with the Hand, a drag moves the
// view; with the Zoom tool, a click zooms in, an Option-click zooms out, and a
// drag draws a rectangle that the view then fills. Neither changes the font, so
// both work on the viewport alone. The view keeps the zoom within 0.05 to 20. Space held with any tool already pans
// (selectTool.js), which is the Hand tool held for a moment.

/** One click of the Zoom tool doubles or halves the zoom. */
export const ZOOM_STEP = 2;

/**
 * The view box a Zoom-tool drag asks for, in font units, or null for a click
 * (a drag shorter than `minUnits` in both directions).
 * @param {{ x: number, y: number }} a
 * @param {{ x: number, y: number }} b
 * @param {number} minUnits
 */
export function zoomBox(a, b, minUnits) {
  const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
  if (w < minUnits && h < minUnits) return null;
  // A thin drag still gives a box with area, so the fit has something to fill.
  const pad = (n) => Math.max(n, minUnits);
  const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
  return { xMin: cx - pad(w) / 2, xMax: cx + pad(w) / 2, yMin: cy - pad(h) / 2, yMax: cy + pad(h) / 2 };
}

/**
 * @param {{ view: any, input: SVGElement, requestRender: () => void, tool: () => string, isActive: () => boolean, signal?: AbortSignal }} o
 * tool: 'hand' or 'zoom' while one of them is in hand; isActive: the press landed in this half and no Space pan is running.
 */
export function createNavTool(o) {
  const { view, input, requestRender, tool, isActive } = o;
  // P7: dispose(), or the owner's signal when one is passed, removes the listeners.
  const ac = new AbortController();
  o.signal?.addEventListener('abort', () => ac.abort(), { once: true, signal: ac.signal });
  const { signal } = ac;
  /** @type {{ kind: 'hand', last: { x: number, y: number } } | { kind: 'zoom', start: { x: number, y: number }, out: boolean } | null} */
  let drag = null;
  const ui = { marquee: /** @type {{ a: any, b: any } | null} */ (null) };
  const rect = () => (input.ownerSVGElement ?? input).getBoundingClientRect();

  function onPointerDown(e) {
    const t = tool();
    if (e.button !== 0 || !isActive() || (t !== 'hand' && t !== 'zoom')) return;
    e.preventDefault();
    input.setPointerCapture?.(e.pointerId);
    drag = t === 'hand' ? { kind: 'hand', last: { x: e.clientX, y: e.clientY } } : { kind: 'zoom', start: view.eventToModel(e, input), out: e.altKey };
  }

  function onPointerMove(e) {
    if (!drag) return;
    if (drag.kind === 'hand') {
      view.pan(e.clientX - drag.last.x, e.clientY - drag.last.y);
      drag.last = { x: e.clientX, y: e.clientY };
    } else {
      const p = view.eventToModel(e, input);
      ui.marquee = zoomBox(drag.start, p, view.units(4)) ? { a: drag.start, b: p } : null;
    }
    requestRender();
  }

  function onPointerUp(e) {
    const d = drag;
    drag = null;
    ui.marquee = null;
    if (!d) return;
    if (d.kind === 'zoom') {
      const r = rect();
      const box = zoomBox(d.start, view.eventToModel(e, input), view.units(4));
      if (box && !d.out) view.fit(box, r.width, r.height, 0);
      else view.zoomAt(d.out ? 1 / ZOOM_STEP : ZOOM_STEP, e.clientX - r.left, e.clientY - r.top);
    }
    requestRender();
  }

  input.addEventListener('pointerdown', onPointerDown, { signal });
  input.addEventListener('pointermove', onPointerMove, { signal });
  input.addEventListener('pointerup', onPointerUp, { signal });
  // A cancelled press (the browser took the pointer) only drops the drag: no zoom at an arbitrary point.
  input.addEventListener('pointercancel', () => { drag = null; ui.marquee = null; requestRender(); }, { signal });

  return { ui, dispose: () => ac.abort(), get dragging() { return !!drag; } };
}
