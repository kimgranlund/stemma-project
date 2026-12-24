// The viewport: zoom and pan. Font units (y up) <-> screen pixels (y down).
// Font-unit render layers sit in one group with transform matrix(z, 0, 0, -z, tx, ty);
// screen layers place each control at toScreen(x, y).

/**
 * @param {{ zoom?: number, tx?: number, ty?: number, away?: (stage: { left: number, top: number }) => boolean, turned?: () => void }} [o]
 *   away: the canvas a held press began on has gone or moved, given where the stage is now (pressPlace, stageHalf.js);
 *   turned: told as something other than the person's own hand (byHand) changes the zoom or the pan
 */
export function createView({ zoom = 0.6, tx = 100, ty = 600, away = () => false, turned = () => {} } = {}) {
  const v = { zoom, tx, ty };
  let hand = false;
  /** Every change goes through here. One that leaves the view as it was, such as a fit of a fitted view, is none. */
  const turn = (/** @type {Partial<typeof v>} */ next) => {
    const was = { ...v };
    Object.assign(v, next);
    if (!hand && (v.zoom !== was.zoom || v.tx !== was.tx || v.ty !== was.ty)) turned();
  };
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
     * A pointer event on the stage in font units: the one conversion every tool uses. Once the canvas a press began
     * on has gone or moved, the point stays the last one read there, for a move and for the release (issue #958).
     */
    eventToModel(e, el) {
      const r = (el.ownerSVGElement ?? el).getBoundingClientRect();
      holding = !!last && away(r);
      if (!holding) last = { x: (e.clientX - r.left - v.tx) / v.zoom, y: -(e.clientY - r.top - v.ty) / v.zoom };
      return { ...last };
    },
    /** Whether the last event came after that canvas went, so that its point is a held one. */
    get holding() { return holding; },
    /** Screen pixels to font units at the current zoom. */
    units(px) { return px / v.zoom; },
    pan(dx, dy) { turn({ tx: v.tx + dx, ty: v.ty + dy }); },
    /** Run a change the person makes with a wheel, a key or a tool, which a drag goes on through (issue #968). @param {() => void} change */
    byHand(change) {
      const outer = hand;
      hand = true;
      try { change(); } finally { hand = outer; }
    },
    /** Put back a zoom and pan kept earlier (a scene's own view). */
    set({ zoom: z, tx, ty }) { if ([z, tx, ty].every(Number.isFinite) && z > 0) turn({ zoom: z, tx, ty }); },
    zoomAt(factor, sx, sy) {
      const z = Math.min(20, Math.max(0.05, v.zoom * factor));
      const f = z / v.zoom;
      turn({ zoom: z, tx: sx - (sx - v.tx) * f, ty: sy - (sy - v.ty) * f });
    },
    /** Fit a box in font units into a w x h screen area. */
    fit(box, w, h, margin = 60) {
      const bw = box.xMax - box.xMin, bh = box.yMax - box.yMin;
      // The same 0.05 to 20 range as zoomAt, so a tiny box (a short Zoom-tool drag) cannot zoom past it.
      const z = Math.min(20, Math.max(0.05, Math.min((w - 2 * margin) / bw, (h - 2 * margin) / bh)));
      turn({ zoom: z, tx: (w - bw * z) / 2 - box.xMin * z, ty: (h + bh * z) / 2 + box.yMin * z });
    },
  };
}

/** The same view as the tools hold it: what they do to it is the person's own hand. @param {ReturnType<typeof createView>} view @returns {typeof view} */
export const inHand = (view) => Object.assign(Object.create(view), {
  pan: (/** @type {number} */ dx, /** @type {number} */ dy) => view.byHand(() => view.pan(dx, dy)),
  zoomAt: (/** @type {number} */ factor, /** @type {number} */ sx, /** @type {number} */ sy) => view.byHand(() => view.zoomAt(factor, sx, sy)),
  fit: (/** @type {any} */ box, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ margin) => view.byHand(() => view.fit(box, w, h, margin)),
});
