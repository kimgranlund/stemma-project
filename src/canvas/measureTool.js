// The Measure tool (L): a slice across the ink at the pointer, horizontal by
// default and vertical with Option held. It shows the runs of ink and the gaps
// between them, in font units along the slice. A click pins the slice where it
// is, so it reads again after every edit, undo or master switch; another click
// unpins it. A slice is not a thickness: across an oblique stroke it reads
// wider, and the labels say which slice they are.

import { inkSlice } from '../measure/ink.js';

const fmt = (n) => String(Math.round(n * 10) / 10);

/**
 * @param {{ session: any, view: any, input: SVGElement, requestRender: () => void, onStatus?: (s: any) => void, isActive: () => boolean, signal?: AbortSignal }} o
 */
export function createMeasureTool(o) {
  const { session, view, input, requestRender, onStatus, isActive } = o;
  // P7: dispose(), or the owner's signal when one is passed, removes the listeners.
  const ac = new AbortController();
  o.signal?.addEventListener('abort', () => ac.abort(), { once: true, signal: ac.signal });
  const { signal } = ac;
  let line = null; // { x } or { y }
  let pinned = false;


  function slice() {
    if (!line) return null;
    const live = session.live(session.layer).layer;
    return inkSlice(live, line, session.font);
  }

  function describe(sl) {
    const name = sl.axis === 'y' ? `Horizontal slice at y ${fmt(sl.at)}` : `Vertical slice at x ${fmt(sl.at)}`;
    if (!sl.runs.length) return `${name}: no ink`;
    const parts = [];
    sl.runs.forEach((r, i) => { if (i) parts.push(`gap ${fmt(sl.gaps[i - 1].width)}`); parts.push(`ink ${fmt(r.width)}`); });
    return `${name}: ${parts.join(', ')}${pinned ? ' (pinned; click to unpin)' : ''}`;
  }

  function onPointerMove(e) {
    if (!isActive() || pinned) return;
    const p = view.eventToModel(e, input);
    line = e.altKey ? { x: Math.round(p.x) } : { y: Math.round(p.y) };
    const sl = slice();
    if (sl) onStatus?.({ error: describe(sl) });
    requestRender();
  }

  function onPointerDown(e) {
    if (!isActive() || e.button !== 0) return;
    pinned = !pinned;
    if (!pinned) onPointerMove(e);
    else { const sl = slice(); if (sl) onStatus?.({ error: describe(sl) }); }
  }

  input.addEventListener('pointermove', onPointerMove, { signal });
  input.addEventListener('pointerdown', onPointerDown, { signal });

  return {
    dispose: () => ac.abort(),
    /** The slice drawn as overlay items: the line, each run and gap with its width. */
    overlay() {
      const sl = slice();
      if (!sl) return null;
      const at = sl.at;
      const P = (v) => (sl.axis === 'y' ? { x: v, y: at } : { x: at, y: v });
      const w = session.layer.width;
      const far = sl.axis === 'y' ? [-200, w + 200] : [-400, 1200];
      /** @type {any[]} */
      const items = [{ kind: 'line', a: P(far[0]), b: P(far[1]), cls: 'probe-line' }];
      const off = sl.axis === 'y' ? { dx: 0, dy: -8 } : { dx: 22, dy: 4 };
      for (const r of sl.runs) {
        items.push({ kind: 'line', a: P(r.from), b: P(r.to), cls: 'probe-run' }, { kind: 'dot', p: P(r.from), r: 2.5, cls: 'probe-end' }, { kind: 'dot', p: P(r.to), r: 2.5, cls: 'probe-end' });
        items.push({ kind: 'label', p: P((r.from + r.to) / 2), text: fmt(r.width), cls: 'probe-label', ...off });
      }
      for (const g of sl.gaps) items.push({ kind: 'label', p: P((g.from + g.to) / 2), text: fmt(g.width), cls: 'probe-label gap', ...off });
      return items;
    },
    /** Re-read the pinned slice after an edit, for the status line. */
    status() { const sl = slice(); return sl ? describe(sl) : ''; },
    reset() { line = null; pinned = false; requestRender(); },
  };
}
