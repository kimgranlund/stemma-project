// The viewport: zoom and pan. Font units (y up) <-> screen pixels (y down).
// Font-unit render layers sit in one group with transform matrix(z, 0, 0, -z, tx, ty);
// screen layers place each control at toScreen(x, y).

/**
 * @param {{ zoom?: number, tx?: number, ty?: number, away?: (stage: { left: number, top: number }, view: string) => boolean }} [o]
 *   away: the canvas a held press began on is gone or has moved, given where the stage is now and its zoom and pan (pressPlace, stageHalf.js)
 */
export function createView({ zoom = 0.6, tx = 100, ty = 600, away = () => false } = {}) {
  const v = { zoom, tx, ty };
  /** The last point read on the canvas. @type {{ x: number, y: number } | null} */
  let last = null;
  let holding = false;
  return {
    get zoom() { return v.zoom; },
    get tx() { return v.tx; },
    get ty() { return v.ty; },
    get matrix() { return `matrix(${v.zoom}, 0, 0, ${-v.zoom}, ${v.tx}, ${v.ty})`; },
    toScreen(x, y) { return { x: x * v.zoom + v.tx, y: -y * v.zoom + v.ty }; },
    toModel(sx, sy) { return { x: (sx - v.tx) / v.zoom, y: -(sy - v.ty) / v.zoom }; },
    /**
     * A pointer event on the stage in font units: the one conversion every tool uses. While the canvas a press began on
     * is away, the point stays the last one read there, for a move and for the release (issue #958).
     */
    eventToModel(e, el) {
      const r = (el.ownerSVGElement ?? el).getBoundingClientRect();
      holding = !!last && away(r, `${v.zoom} ${v.tx} ${v.ty}`);
      if (!holding) last = { x: (e.clientX - r.left - v.tx) / v.zoom, y: -(e.clientY - r.top - v.ty) / v.zoom };
      return { ...last };
    },
    /** Whether the last event came while that canvas was away, so that its point is a held one. */
    get holding() { return holding; },
    /** Screen pixels to font units at the current zoom. */
    units(px) { return px / v.zoom; },
    pan(dx, dy) { v.tx += dx; v.ty += dy; },
    /** Put back a zoom and pan kept earlier (a scene's own view). */
    set({ zoom: z, tx, ty }) { if ([z, tx, ty].every(Number.isFinite) && z > 0) Object.assign(v, { zoom: z, tx, ty }); },
    zoomAt(factor, sx, sy) {
      const z = Math.min(20, Math.max(0.05, v.zoom * factor));
      const f = z / v.zoom;
      v.tx = sx - (sx - v.tx) * f;
      v.ty = sy - (sy - v.ty) * f;
      v.zoom = z;
    },
    /** Fit a box in font units into a w x h screen area. */
    fit(box, w, h, margin = 60) {
      const bw = box.xMax - box.xMin, bh = box.yMax - box.yMin;
      // The same 0.05 to 20 range as zoomAt, so a tiny box (a short Zoom-tool drag) cannot zoom past it.
      v.zoom = Math.min(20, Math.max(0.05, Math.min((w - 2 * margin) / bw, (h - 2 * margin) / bh)));
      v.tx = (w - bw * v.zoom) / 2 - box.xMin * v.zoom;
      v.ty = (h + bh * v.zoom) / 2 + box.yMin * v.zoom;
    },
  };
}
