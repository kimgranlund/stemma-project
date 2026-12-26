// The Pen tool (P). Click places a corner node, drag pulls symmetric handles
// (Option: only the outgoing one; Cmd: only its length; Space: moves the node)
// and makes the node smooth, a click on the first node closes the path, Enter
// ends it open, Escape cancels. Clicking an end node of an open path first
// resumes that path from that end. The draft lives in penDraft.js, in font
// units, and reaches the font only on finishing, as one addPath or one
// addPathPoints step through session.canvas.commitSteps: one undo step per
// finished path. A change of glyph or master while drawing drops the draft.

import { findPoint } from '../core/model.js';
import { editingInView } from '../core/scenes.js';
import { startDraft, addNode, dragNode, closeTarget, lastNode, toStep, previewRows } from './penDraft.js';
import { cmdKey, onKeyboardControl, underModal } from './keymap.js';
import { onStepBack } from './editPlace.js';

/** Open-path end nodes, for resuming: [{ id, x, y, other }]. */
function openEnds(layer) {
  const out = [];
  for (const path of layer.paths) {
    if (path.closed || path.points.length < 2) continue;
    const a = path.points.at(0), b = path.points.at(-1);
    out.push({ id: a.id, x: a.x, y: a.y, other: { x: b.x, y: b.y } }, { id: b.id, x: b.x, y: b.y, other: { x: a.x, y: a.y } });
  }
  return out;
}

const DROPPED = 'The glyph, the master or the path being continued changed: the draft was dropped';

const near = (a, b, r) => Math.hypot(a.x - b.x, a.y - b.y) <= r;

/**
 * @param {{ session: any, view: any, input: SVGElement, requestRender: () => void, onStatus?: (s: any) => void, isActive: () => boolean, signal?: AbortSignal }} o
 */
export function createPenTool({ session, view, input, requestRender, onStatus, isActive, signal }) {
  /** @type {import('./penDraft.js').Draft | null} */
  let draft = null;
  let press = null; // { at, dragged, last } while the pointer is down
  let space = false; // Space held: a drag moves the node instead (Glyphs' Draw tool)

  const s = () => session.state;
  const masters = () => {
    const g = session.font.glyphs[s().glyph];
    const names = session.font.masters.filter((m) => g?.layers[m.id]).map((m) => m.name);
    return names.length > 1 ? `adds to ${names.join(' and ')}` : `adds to ${names[0] ?? 'this master'}`;
  };
  const hint = () => `Pen: click a corner, drag a curve, click the first node to close, Enter ends open, Escape cancels; ${masters()}`;
  // Another glyph or master, or (after an undo) the end being continued is gone.
  const stale = () => draft && (draft.glyph !== s().glyph || draft.master !== s().master || (draft.resume && !findPoint(session.layer, draft.resume.id)));

  function cancel(why) {
    if (!draft) return;
    draft = null; press = null;
    if (why) onStatus?.({ error: why });
    requestRender();
  }

  function finish(closed) {
    if (!draft) return;
    const step = toStep(draft, { closed });
    if ('error' in step) { draft.closing = false; draft.closeIn = null; onStatus?.({ error: step.error }); requestRender(); return; }
    const d = draft;
    draft = null; press = null;
    try {
      const r = session.canvas.commitSteps([step], d.resume ? 'Continue path' : 'Draw path');
      onStatus?.({ warnings: r.warnings, error: r.warnings?.length ? undefined : `${d.resume ? 'Continued' : 'Drew'} a${closed ? ' closed' : 'n open'} path` });
    } catch (err) {
      // Keep the draft: the person can fix it (another click, Escape) instead of losing it.
      draft = d; draft.closing = false; draft.closeIn = null;
      onStatus?.({ error: err.message });
    }
    requestRender();
  }

  function onPointerDown(e) {
    if (!isActive() || e.button !== 0) return;
    if (stale()) cancel(DROPPED);
    const p = view.eventToModel(e, input);
    const r = view.units(6);
    if (!draft) {
      const end = openEnds(session.layer).find((q) => near(q, p, r));
      draft = startDraft({ glyph: s().glyph, master: s().master, at: p, resume: end ?? null });
      press = { at: p, dragged: false, last: null };
      onStatus?.({ error: end ? `Pen: continuing from ${end.id}; ${masters()}` : hint() });
      requestRender();
      return;
    }
    const target = closeTarget(draft);
    if (target && near(target, p, r)) {
      draft.closing = true;
    } else if (near(lastNode(draft), p, r)) {
      // A second click on the node just placed: no zero-length segment.
      press = { at: p, dragged: false, repeat: true, last: null };
      return;
    } else {
      addNode(draft, p);
    }
    press = { at: p, dragged: false, last: null };
    requestRender();
  }

  function onPointerMove(e) {
    if (!isActive() || !draft) return;
    const p = view.eventToModel(e, input);
    if (press && !press.repeat && (press.dragged || !near(press.at, p, view.units(3)))) {
      const last = press.last ?? press.at;
      press.dragged = true;
      press.last = p;
      dragNode(draft, p, { alt: e.altKey, cmd: cmdKey(e), move: space ? { dx: p.x - last.x, dy: p.y - last.y } : null });
    }
    draft.cursor = { x: p.x, y: p.y };
    requestRender();
  }

  function onPointerUp() {
    // Let go is let go, even when the work has moved to the other half since: a press left behind pulls the handle after a free pointer.
    if (!draft || !press) return;
    press = null;
    // The glyph or master changed since the last frame, where overlay() drops the draft: it closes no path there (issue #963).
    if (stale()) { cancel(DROPPED); return; }
    if (draft.closing) finish(true);
  }

  function onSpace(e) {
    if (e.key === ' ') space = e.type === 'keydown';
  }

  function onKeyDown(e) {
    if (!isActive() || underModal(input.ownerDocument) || (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))) return;
    if (stale()) cancel(DROPPED);
    if (!draft) return;
    // The Pen answers first: Enter and Escape mean something else to the Select tool. A press held down since it closed
    // a dialog neither ends nor drops the path (issue #1128), and presses no control either.
    // An open popover (the Proof bar's Samples) takes this Escape for itself (src/ui/samplesPopover.js); the draft stays.
    if (e.key === 'Escape' && input.ownerDocument.querySelector(':popover-open')) return;
    if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); if (!e.repeat) cancel('Pen: draft cancelled'); }
    // Enter on a control reached by the keyboard presses the control (issue #396), and with no letter canvas in view it
    // draws nothing (canvasKey, issue #950; the Select tool keeps a refused one from the browser); the draft waits.
    else if (e.key === 'Enter' && !onKeyboardControl(e.target) && editingInView(s())) { e.stopImmediatePropagation(); e.preventDefault(); if (!e.repeat) finish(false); }
  }

  // An undo or a redo ends the press as Select's drag does, so a path it was closing is not written over what can be redone. The draft stays.
  onStepBack(session, () => { press = null; if (draft?.closing) { draft.closing = false; draft.closeIn = null; } }, signal);
  input.addEventListener('pointerdown', onPointerDown, { signal });
  input.addEventListener('pointermove', onPointerMove, { signal });
  input.addEventListener('pointerup', onPointerUp, { signal });
  // The nodes placed before are not the pointer's to take: a cancelled press, or one whose release was lost, ends as if let go (issue #754).
  input.addEventListener('pointercancel', onPointerUp, { signal });
  window.addEventListener('keydown', onKeyDown, { capture: true, signal });
  window.addEventListener('keydown', onSpace, { signal });
  window.addEventListener('keyup', onSpace, { signal });

  return {
    /** The pointer is down on a draft: Space then moves the node, so the Select tool's Space-pan must not take the pointer. */
    get pressing() { return !!(draft && press); },
    /** The overlay items for this frame (font units). */
    overlay() {
      if (stale()) { draft = null; press = null; return null; }
      if (!draft) return null;
      /** @type {any[]} */
      const items = [{ kind: 'path', rows: previewRows(draft), cls: 'pen-draft' }];
      for (const n of draft.nodes) {
        for (const h of [n.in, n.out]) if (h) { items.push({ kind: 'line', a: n, b: h, cls: 'pen-handle-line' }, { kind: 'dot', p: h, r: 2.8, cls: 'pen-handle' }); }
        items.push({ kind: 'dot', p: n, r: 3.5, cls: 'pen-node' });
      }
      const t = closeTarget(draft);
      if (t) items.push({ kind: 'dot', p: t, r: 7, cls: 'pen-close' });
      return items;
    },
    cancel,
    get drawing() { return !!draft; },
    hint,
  };
}
