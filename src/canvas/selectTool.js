// The Select tool. A tool only maps pointer and key events to operation calls:
// it holds drag state but never edits geometry itself. Every gesture becomes a
// step { op, args } from the registry, previewed each frame and committed as
// one undo step on release. Modifiers are read on every pointer move, so
// pressing or releasing one mid-drag switches the constraint without
// restarting the drag. On Windows and Linux, Cmd is Ctrl.

import { runStepsOnGlyph } from '../core/compose.js';
import { findPoint, segmentsOf, segmentById, segmentCubic, segIdFor, layerInView, targetSpelling, sourceTargets, targetLabel } from '../core/model.js';
import { handleOwner } from '../ops/util.js';
import { editPlace, samePlace } from '../core/editPlace.js';
import { commitAt, onStepBack } from './editPlace.js';
import { hitTest, pointsInRect, pointsInPolygon, hitTreatment, hitAnchor, hitComponent } from './hittest.js';
import { runsAsSteps, stepsInto } from '../core/runs.js';
import { editingInView } from '../core/scenes.js';
import { selectedClosedPaths, cornerAction, nextPoint, fitCurveSegments, fitCurveTension, invertSelection } from './selectionActions.js';
import { canvasKey, yieldsToControl, inPageText, underModal, onKeyboardControl, ALT_NAME } from './keymap.js';

/** How long a message over the canvas stays when it need not wait for the person, as the problem notice does. */
const TOLD_MS = 6000;

/**
 * shown: false while the half shows Proof, Grid or Table, where Select all is for their text and no key edits the outline;
 * held: a pointer pressed on this stage is still down;
 * keepsText: true while a press only moves the view (Hand, Zoom), so text selected elsewhere stays selected;
 * tell: a message over the canvas, for a scene that shows no status line;
 * clipboard: what Cmd-C copied, one for both halves of a split;
 * isActive: false while another tool (Pen, Measure) has the pointer; panning,
 * zooming and undo work whatever the tool. hasKeys: false while this stage's
 * half of a split is not the focused one, so one key press acts once, in the
 * focused half (two stages each hold a Select tool). lasso: true while the Lasso
 * (Shift-V) is in hand, so a drag on empty canvas draws a free-form outline. onZoom:
 * a zoom key (in, out, fit, actual) for the half this tool's stage is in.
 */
export function createSelectTool({ session, view, input, requestRender, onStatus, tell = (/** @type {string} */ _text, /** @type {{ ms: number }} */ _o) => {}, onEmptyClick, isActive = () => true, hasKeys = () => true, shown = () => true, held = () => false, keepsText = () => false, clipboard = { copied: null }, lasso = () => false, onZoom = (/** @type {string} */ _to) => {} }) {
  const ac = new AbortController(); // P7: dispose() takes every listener and subscription with it
  const { signal } = ac;
  let drag = null; // { kind, start, startGlyph, hit, step, moved, ... }
  let spaceDown = false;
  let lastClick = { time: 0, id: null };
  const ui = { marquee: null, triangle: null };
  /** What was being edited when the last press began. The drag writes there or nowhere. */
  let at = editPlace(session);

  const layer = () => session.layer;
  const sel = () => session.state.selection;

  const modelPoint = (e) => view.eventToModel(e, input);
  /** The pointer target in px, --target in src/tokens.css (WCAG 2.2, 2.5.8); 24 where no stylesheet is loaded (tests). */
  const pointerTarget = () => parseFloat(globalThis.getComputedStyle?.(input).getPropertyValue('--target') ?? '') || 24;

  /** The selected ids that are points on this layer: anchors move with their own op, and an id an undo removed is left out. */
  function selectedPoints() {
    const have = new Set();
    for (const path of layer().paths) for (const q of path.points) have.add(q.id);
    return [...sel()].filter((id) => have.has(id));
  }

  /** The selected ids that are components of this layer (c3): they move with moveComponent, as Glyphs moves them. */
  function selectedComponents() {
    const have = new Set((layer().components ?? []).map((c) => c.id));
    return [...sel()].filter((id) => have.has(id));
  }

  function constrain(dx, dy, e) {
    if (!e.shiftKey) return { dx, dy };
    // Shift: 0, 45 or 90 degrees.
    const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const l = Math.hypot(dx, dy);
    return { dx: Math.round(Math.cos(a) * l * 100) / 100, dy: Math.round(Math.sin(a) * l * 100) / 100 };
  }

  /** Build the steps for the current drag state and modifiers: one, or for selected components one per component plus the points. */
  function stepsFor(e, p) {
    // Drag frames keep two decimals; integer rounding is a commit-time setting.
    const r2 = (n) => Math.round(n * 100) / 100;
    const d = constrain(r2(p.x - drag.start.x), r2(p.y - drag.start.y), e);
    const alt = e.altKey, ctrlAlt = e.ctrlKey && e.altKey;
    if (drag.kind === 'anchor') {
      // Anchors move with the same op the agent and the CLI use, in this master (or all, with All masters on).
      return [{ op: 'moveAnchor', args: { id: drag.hit.id, dx: d.dx, dy: d.dy } }];
    }
    if (drag.kind === 'handle') {
      const h = drag.origin;
      return [{ op: 'moveHandle', args: { id: drag.hit.id, x: r2(h.x + d.dx), y: r2(h.y + d.dy), keepAngle: alt && !ctrlAlt, mirror: ctrlAlt, snap: e.shiftKey } }];
    }
    if (drag.kind === 'segment' && alt && drag.hit.segType === 'cubic') {
      return [{ op: 'reshapeSegment', args: { segment: drag.hit.id, dx: d.dx, dy: d.dy, keepAngles: true } }];
    }
    // Worked out once per drag: the selection does not change while the pointer is down.
    drag.ids ??= selectedPoints();
    drag.components ??= selectedComponents();
    // Selected components move with the points, each by moveComponent; no moveNodes when no point is selected.
    return [
      ...drag.components.map((id) => ({ op: 'moveComponent', args: { id, dx: d.dx, dy: d.dy } })),
      ...(drag.ids.length ? [{ op: 'moveNodes', args: { ids: drag.ids, dx: d.dx, dy: d.dy, keepHandles: !alt || ctrlAlt, preserveCurvature: ctrlAlt } }] : []),
    ];
  }

  function labelFor(steps) {
    if (steps.some((st) => st.op === 'moveComponent')) return steps.filter((st) => st.op === 'moveComponent').length > 1 ? 'Move components' : 'Move component';
    return { moveHandle: 'Move handle', moveNodes: 'Move', reshapeSegment: 'Reshape curve', moveAnchor: 'Move anchor' }[steps[0].op] ?? steps[0].op;
  }

  /**
   * Let go of text selected on the page, once the person selects, draws or drags on the canvas: Copy is then the
   * outline's. The stage takes no text (.stage in src/app.css), so a press on it leaves the page's selection where it is.
   */
  const dropPageText = () => window.getSelection?.()?.removeAllRanges();
  const pageText = () => String(window.getSelection?.() ?? '');

  /**
   * Once another glyph, master or font is in view, the drag has ended for good (issue #963): it keeps the steps it had,
   * for the release to write where it began, and only there are they shown. A marquee has none.
   */
  function follow() {
    if (!drag || drag.kind === 'pan') return;
    const away = !samePlace(at, editPlace(session));
    // Only when that changes: meanwhile the preview may be another half's, for a second finger there.
    if (away === !!drag.away) return;
    drag.away = away;
    drag.left = true;
    ui.marquee = null;
    ui.triangle = null;
    if (drag.shown) session.canvas.preview(away ? null : drag.shown);
  }

  /** Drop the drag, for good and with nothing written: Escape, an undo or a redo. A pan goes on. Whether there was one. */
  function dropDrag() {
    if (!drag || drag.kind === 'pan') return false;
    drag = null;
    ui.marquee = null;
    ui.triangle = null;
    session.canvas.preview(null);
    return true;
  }

  function onPointerDown(e) {
    input.setPointerCapture(e.pointerId);
    // One drag at a time: a second finger's press ends the first one's, and what it showed goes with it.
    if (drag) { drag = null; ui.marquee = null; ui.triangle = null; if (session.state.preview) session.canvas.preview(null); }
    at = editPlace(session);
    const p = modelPoint(e);
    if (spaceDown || e.button === 1) { drag = { kind: 'pan', last: { x: e.clientX, y: e.clientY } }; return; }
    if (!keepsText()) dropPageText();
    if (!isActive()) return;
    // Treatment editing mode: a click picks a junction or a placed treatment; the outline stays put.
    if (session.state.cutMode) { pickCut(p); return; }
    let hit = hitTest(layer(), p, { r: view.units(6), rs: view.units(4), selection: sel() });
    // Anchors come after nodes and handles, before segments: an anchor on a node leaves the node grabbable.
    // A point's wider pointer target (--target) comes after both, so it never takes an anchor under the pointer.
    if (!hit || hit.kind === 'segment') {
      const a = hitAnchor(layer(), p, view.units(6));
      if (a) {
        if (e.shiftKey) session.canvas.setSelection(toggle(sel(), [a.id]));
        else if (!sel().has(a.id)) session.canvas.setSelection([a.id]);
        drag = { kind: 'anchor', start: p, hit: a, origin: { x: a.x, y: a.y }, startGlyph: session.glyph, moved: false };
        lastClick = { time: performance.now(), id: a.id };
        return;
      }
    }
    // Inside a component's ink is not open space: the component comes before a point's wider pointer target.
    if (!hit) {
      const c = hitComponent(session.live(layer()).layer, p, view.units(4));
      if (c) { pickComponent(c, e, p); return; }
    }
    hit ??= hitTest(layer(), p, { r: view.units(6), rs: view.units(4), reach: view.units(pointerTarget() / 2), selection: sel() });
    const now = performance.now();
    const isDouble = hit && lastClick.id === hit.id && now - lastClick.time < 350;
    lastClick = { time: now, id: hit?.id ?? null };

    if (isDouble) return onDoubleClick(hit, e);

    if (!hit) {
      if (!e.shiftKey) session.canvas.setSelection([]);
      drag = { kind: 'marquee', start: p, base: e.shiftKey ? new Set(sel()) : new Set(), poly: lasso() ? [p] : null };
      ui.marquee = drag.poly ? { poly: drag.poly } : { a: p, b: p };
      return;
    }

    if (hit.kind === 'segment') {
      if (e.altKey && hit.segType === 'line') {
        session.canvas.commitSteps([{ op: 'lineToCurve', args: { segment: hit.id } }], 'Line to curve');
        return;
      }
      const ids = hit.nodes;
      if (e.shiftKey) session.canvas.setSelection(toggle(sel(), ids));
      else if (!ids.every((id) => sel().has(id))) session.canvas.setSelection(ids);
    } else if (e.shiftKey) {
      session.canvas.setSelection(toggle(sel(), [hit.id]));
    } else if (!sel().has(hit.id)) {
      session.canvas.setSelection([hit.id]);
    }

    const pt = hit.kind !== 'segment' ? findPoint(layer(), hit.id)?.point : null;
    const kind = hit.kind === 'handle' && sel().size === 1 ? 'handle' : hit.kind === 'segment' ? 'segment' : 'points';
    drag = { kind, start: p, hit, origin: pt ? { x: pt.x, y: pt.y } : null, startGlyph: session.glyph, moved: false };
    if (kind === 'handle') {
      const f = findPoint(layer(), hit.id);
      const own = handleOwner(f.path, f.index);
      drag.segId = own ? segIdFor(f.path.points[own.seg.end].id) : null;
    }
  }

  /**
   * A click on a component (Glyphs Handbook, Components, read 2026-12-16): "Click to select a component",
   * Shift toggles it, a drag moves the selection, and "Double-click a component to edit its glyph".
   * @param {{ id: string }} c @param {PointerEvent} e @param {{ x: number, y: number }} p
   */
  function pickComponent(c, e, p) {
    const now = performance.now();
    const isDouble = lastClick.id === c.id && now - lastClick.time < 350;
    lastClick = { time: now, id: c.id };
    const base = (layer().components ?? []).find((x) => x.id === c.id)?.base;
    if (isDouble && base && session.font.glyphs[base]) { session.canvas.setGlyph(base); return; }
    if (e.shiftKey) session.canvas.setSelection(toggle(sel(), [c.id]));
    else if (!sel().has(c.id)) session.canvas.setSelection([c.id]);
    if (!sel().has(c.id)) return; // Shift took it out: nothing to drag
    drag = { kind: 'points', start: p, hit: c, origin: null, startGlyph: session.glyph, moved: false };
  }

  function pickCut(p) {
    const r = hitTreatment(layer(), p, { r: view.units(8) });
    session.canvas.pickCut(r);
    const name = (c) => (c.treatment ? `${c.treatment} (${c.type})` : Object.values(c.target)[0]);
    if (!r) onStatus?.({ error: 'Treatment editing: click a marked corner or junction; J or Escape leaves' });
    else if (r.ambiguous) onStatus?.({ error: `${r.ambiguous.length} targets here: ${r.ambiguous.map(name).join(', ')}. Zoom in, or name one in the chat` });
    else onStatus?.({ error: `${name(r.hit)} at ${Object.values(r.hit.target)[0]}${r.hit.treatment ? `: tune ${r.hit.treatment} --depth ...` : ': apply inkTrap ' + Object.values(r.hit.target)[0]}` });
    requestRender();
  }

  function onPointerMove(e) {
    const p = modelPoint(e);
    onStatus?.({ pointer: p });
    if (!drag || drag.left) return;
    if (drag.kind === 'pan') {
      view.pan(e.clientX - drag.last.x, e.clientY - drag.last.y);
      drag.last = { x: e.clientX, y: e.clientY };
      requestRender();
      return;
    }
    if (drag.kind === 'marquee' && drag.poly) {
      // The Lasso: a point every 2 screen pixels is enough to follow the hand.
      const last = drag.poly[drag.poly.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) < view.units(2)) return;
      // The polygon is tested again only when it gains a point.
      drag.poly.push(p);
      ui.marquee = { poly: drag.poly };
      const ids = pointsInPolygon(layer(), drag.poly, { onlyNodes: e.altKey });
      session.canvas.setSelection([...new Set([...drag.base, ...ids])]);
      requestRender();
      return;
    }
    if (drag.kind === 'marquee') {
      ui.marquee = { a: drag.start, b: p };
      const ids = pointsInRect(layer(), drag.start, p, { onlyNodes: e.altKey });
      session.canvas.setSelection([...new Set([...drag.base, ...ids])]);
      return;
    }
    if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < view.units(2)) return;
    drag.moved = true;
    drag.steps = stepsFor(e, p);
    if (!drag.steps.length) return;
    try {
      const r = runStepsOnGlyph(session.registry, drag.startGlyph, session.state.master, drag.steps, { allMasters: session.state.allMasters || undefined, env: { font: session.font } });
      drag.shown = r.glyph;
      session.canvas.preview(r.glyph);
      if (drag.kind === 'handle' && drag.segId) {
        const s = segmentById(layerInView(r.glyph, session.state.master), drag.segId);
        ui.triangle = s && s.seg.type === 'cubic' ? segmentCubic(s.path, s.seg) : null;
      }
    } catch (err) {
      onStatus?.({ error: err.message });
    }
  }

  /** The drag ends: let go, cancelled, or its release was lost (a pointercancel from holdPresses, stageHalf.js). The last two are no click. */
  function onPointerUp(e) {
    const cancelled = e.type === 'pointercancel';
    if (cancelled) lastClick = { time: 0, id: null };
    if (!drag) return;
    const d = drag;
    drag = null;
    ui.marquee = null;
    ui.triangle = null;
    // A click on empty canvas (a marquee that never grew) may land on another glyph of the scene:
    // the Line and Masters scenes make that glyph or master the one being edited.
    if (d.kind === 'marquee' && onEmptyClick && !e.shiftKey && !cancelled) {
      const p = modelPoint(e);
      // Let go in another scene is no click: the point would be looked up among what stands there now.
      if (!view.holding && Math.hypot(p.x - d.start.x, p.y - d.start.y) < view.units(3)) onEmptyClick(d.start);
    }
    if (d.kind === 'pan' || d.kind === 'marquee') { requestRender(); return; }
    if (d.moved && d.steps?.length) {
      try {
        const r = commitAt(session, at, d.steps, labelFor(d.steps));
        if (r) onStatus?.({ warnings: r.warnings });
      } catch (err) { session.canvas.preview(null); onStatus?.({ error: err.message }); }
    } else {
      session.canvas.preview(null);
    }
    void e;
  }

  function onDoubleClick(hit, e) {
    if (hit.kind === 'segment') {
      // Double-click a segment: select the whole path.
      const path = layer().paths.find((p) => p.id === hit.path);
      session.canvas.setSelection(path.points.map((q) => q.id));
      return;
    }
    if (hit.kind === 'node') {
      const type = e.shiftKey ? 'g2' : 'toggle';
      session.canvas.commitSteps([{ op: 'setNodeType', args: { ids: [hit.id], type } }], e.shiftKey ? 'Make super-smooth' : 'Toggle smooth');
    }
  }

  function nudge(dx, dy, keepCurvature) {
    if (!sel().size) return;
    // Selected components nudge with moveComponent, in the same undo step as points and anchors (Glyphs: "Move a
    // selected component with the mouse or the arrow keys").
    const components = selectedComponents();
    if (components.length) {
      const anchorIds = new Set((layer().anchors ?? []).map((a) => a.id));
      const points = selectedPoints();
      /** @type {{ op: string, args: Record<string, any> }[]} */
      const steps = [
        ...components.map((id) => ({ op: 'moveComponent', args: { id, dx, dy } })),
        ...[...sel()].filter((id) => anchorIds.has(id)).map((id) => ({ op: 'moveAnchor', args: { id, dx, dy } })),
        ...(points.length ? [{ op: 'nudgeNodes', args: { ids: points, dx, dy, ...(keepCurvature ? { preserveCurvature: true } : {}) } }] : []),
      ];
      try { session.canvas.commitSteps(steps, 'Nudge'); } catch (err) { onStatus?.({ error: err.message }); }
      return;
    }
    // Selected anchors nudge with moveAnchor, points with nudgeNodes, as one undo step.
    const anchorIds = new Set((layer().anchors ?? []).map((a) => a.id));
    const anchors = [...sel()].filter((id) => anchorIds.has(id));
    if (anchors.length) {
      /** @type {{ op: string, args: Record<string, any> }[]} */
      const steps = anchors.map((id) => ({ op: 'moveAnchor', args: { id, dx, dy } }));
      const points = selectedPoints();
      if (points.length) steps.push({ op: 'nudgeNodes', args: { ids: points, dx, dy } });
      session.canvas.commitSteps(steps, 'Nudge');
      return;
    }
    const ids = selectedPoints();
    if (!ids.length) return;
    const step = keepCurvature
      ? { op: 'nudgeNodes', args: { ids, dx, dy, preserveCurvature: true } }
      : { op: 'nudgeNodes', args: { ids, dx, dy } };
    session.canvas.commitSteps([step], 'Nudge');
  }

  function onKeyDown(e) {
    if (underModal(input.ownerDocument)) return;
    if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    // Space is tracked in both halves, so Space-drag pans whichever half the press lands in. On a control reached by
    // the keyboard (data-focus-by, set by src/ui/controls.js) it presses the control instead (WAI-ARIA APG: Space
    // activates a button and selects a grid cell); a control focused by a click keeps Space for panning, as before.
    if (e.key === ' ' && e.target?.dataset?.focusBy === 'keyboard' && e.target.closest('button, summary, a[href], [role="tab"], [role="menuitem"], [role="gridcell"]')) return;
    if (e.key === ' ') { spaceDown = true; e.preventDefault(); return; }
    // A control that took the key (an arrow between segments, src/ui/controls.js) keeps it. Checked after Space, which
    // both halves track and the first half's preventDefault would otherwise hide from the second.
    if (e.defaultPrevented) return;
    // Tab steps through points once the person works on the canvas, as in Glyphs: after a press on the canvas, or on a
    // control focused by a click. Otherwise it moves focus, so a keyboard user reaches the controls (src/ui/controls.js
    // records data-focus-by on the control and data-pointer-in on the page).
    if (e.key === 'Tab') {
      const t = e.target;
      const onControl = t && t !== document.body && t !== document.documentElement && !t.closest?.('.stage');
      if (onControl ? t.dataset?.focusBy !== 'pointer' : document.documentElement.dataset.pointerIn !== 'canvas') return;
    }
    if (!hasKeys()) return;
    // The keys go to a half with a letter canvas where there is one (workHalf, src/app.js), so none shown here is none in view.
    const k = canvasKey(e, { inView: shown() });
    if (!k) return;
    // A control reached by the keyboard keeps Enter, Delete and the arrows (keymap.js, yieldsToControl; issue #396).
    if (onKeyboardControl(e.target) && yieldsToControl(k, e)) return;
    if (k.refused) { e.preventDefault(); return; } // whatever the tool: no scene without a letter canvas shows which is in hand
    // Undo and the master in view work whatever the tool.
    if (k.cmd === 'undo' || k.cmd === 'redo') { e.preventDefault(); dropDrag(); session.recorded(k.cmd, () => session.tools.history(k.cmd)); return; }
    // Zooming, like panning, works whatever the tool.
    if (k.cmd === 'zoom') { e.preventDefault(); onZoom(k.to); return; }
    if (k.cmd === 'master') {
      const m = session.font.masters[k.index];
      if (m) { e.preventDefault(); if (m.id !== session.state.master) session.canvas.setMaster(m.id); } // from an intermediate layer, its master's key goes back to the master
      return;
    }
    // Select all, Copy and Paste are commands of the Edit menu in Glyphs (Handbook, Anchors and Duplicating Paths, read
    // 22 December 2026), so they work on the outline with any tool in hand. A Pen draft is not in the glyph yet: it is not
    // copied, and a paste leaves it. While text on the page is selected (a caret is none), Copy is the browser's; Paste is the
    // outline's all the same, as a double click that opens a glyph selects its name. A press in progress keeps the glyph it
    // began on.
    if (k.cmd === 'copy') { if (!held() && sel().size && !pageText()) { e.preventDefault(); copy(); } return; }
    if (k.cmd === 'paste') { if (!held() && clipboard.copied) { e.preventDefault(); paste(); } return; }
    if (k.cmd === 'selectAll') {
      if (!shown() || inPageText(e.target)) return;
      e.preventDefault();
      dropPageText();
      session.canvas.setSelection(layer().paths.flatMap((p) => p.points.map((q) => q.id)));
      return;
    }
    if (!isActive()) return;
    const cutMode = session.state.cutMode;
    // Held down, these act once: the press that closed a dialog would go on into the canvas (issue #1128).
    if (e.repeat && (k.cmd === 'cutMode' || k.cmd === 'escape')) return;
    switch (k.cmd) {
      case 'union': e.preventDefault(); unionSelected(); return;
      case 'splitCorner': if (!cutMode) { e.preventDefault(); splitOrJoin(); } return;
      case 'cutMode':
        session.canvas.setCutMode(!cutMode);
        if (!cutMode) onStatus?.({ error: 'Treatment editing: click a marked corner or junction; J or Escape leaves' });
        requestRender();
        return;
      case 'escape':
        if (cutMode) { session.canvas.setCutMode(false); requestRender(); return; }
        if (dropDrag()) return;
        session.canvas.setSelection([]);
        session.canvas.clearHighlight();
        return;
      case 'nudge': e.preventDefault(); nudge(k.dx, k.dy, k.keepCurvature); return;
      case 'nextPoint': { e.preventDefault(); const id = nextPoint(layer(), sel(), k.dir); if (id) session.canvas.setSelection([id]); return; }
      case 'deselectAll': e.preventDefault(); session.canvas.setSelection([]); return;
      case 'invertSelection': e.preventDefault(); session.canvas.setSelection(invertSelection(layer(), sel())); return;
      case 'fitCurve': {
        e.preventDefault();
        const segments = fitCurveSegments(layer(), sel());
        const tension = fitCurveTension(k.index);
        if (!segments.length) { onStatus?.({ error: 'Fit Curve: select a handle of a curve, or both its nodes' }); return; }
        const r = session.canvas.commitSteps([{ op: 'setTension', args: { segments, tension } }], `Fit curve ${Math.round(tension * 100)}%`);
        onStatus?.({ warnings: r.warnings });
        return;
      }
      case 'correctDirection': e.preventDefault(); session.canvas.commitSteps([{ op: 'correctDirection', args: {} }], 'Correct path direction'); return;
      case 'tidyPaths': e.preventDefault(); session.canvas.commitSteps([{ op: 'tidyPaths', args: {} }], 'Tidy up paths'); return;
      case 'nodeType': {
        if (!sel().size) return;
        const ids = [...sel()].filter((id) => findPoint(layer(), id)?.point.kind === 'node');
        // On a control focused by a click, Enter is the canvas's alone: the control is not pressed as well, nor by the
        // same press held down, which changes the type no second time.
        if (ids.length) e.preventDefault();
        if (ids.length && !e.repeat) { session.canvas.commitSteps([{ op: 'setNodeType', args: { ids, type: k.type } }], k.type === 'g2' ? 'Make super-smooth' : 'Toggle smooth'); }
        return;
      }
      case 'delete': if (sel().size) { e.preventDefault(); deleteSelected(k.breakPath, k.handlesOnly); } return;
    }
  }

  /**
   * Delete and Backspace, as in Glyphs: nodes go and the path stays closed; Shift breaks the path at one node;
   * selected handles alone are retracted, which turns a curve into a line once both are gone (Cmd-Delete too).
   * @param {boolean} breakPath @param {boolean} handlesOnly
   */
  function deleteSelected(breakPath, handlesOnly) {
    // Glyphs: "Delete all selected components by pressing the Delete key." Points selected with them are left for
    // a second press, and the status line says so, so one key never deletes two kinds of thing at once.
    const components = selectedComponents();
    if (components.length) {
      try {
        const { warnings } = session.canvas.commitSteps(components.map((id) => ({ op: 'deleteComponent', args: { id } })), components.length > 1 ? 'Delete components' : 'Delete component');
        const kept = 'Deleted the selected components; the selected points were kept. Delete again removes them.';
        onStatus?.({ warnings, error: selectedPoints().length ? [kept, ...warnings.map((/** @type {{ message: string }} */ w) => w.message)].join(' · ') : undefined });
      } catch (err) { onStatus?.({ error: err.message }); }
      return;
    }
    const nodes = [...sel()].filter((id) => findPoint(layer(), id)?.point.kind === 'node');
    const handles = [...sel()].filter((id) => findPoint(layer(), id)?.point.kind === 'handle');
    if (breakPath && nodes.length === 1) session.canvas.commitSteps([{ op: 'openPathAtNode', args: { id: nodes[0] } }], 'Break path');
    else if (handles.length && (handlesOnly || !nodes.length)) session.canvas.commitSteps([{ op: 'deleteHandles', args: { ids: handles } }], 'Retract handles');
    else if (nodes.length) session.canvas.commitSteps([{ op: 'deleteNodes', args: { ids: nodes } }], 'Delete nodes');
  }

  /**
   * What Copy and Paste say: on the status line, or over the canvas where Proof, Grid and Table leave that line out (#920).
   * Over the canvas it names the glyph, which those scenes need not show.
   * @param {{ error: string }} status @param {string} [text] over the canvas, when it says more
   */
  function say(status, text = status.error) {
    if (editingInView(session.state)) onStatus?.(status); else tell(text, { ms: TOLD_MS });
  }

  /** The anchors among steps, as words: "the anchor top", "the anchors top and bottom"; '' for none. @param {{ op: string, args: any }[]} steps */
  function anchorWords(steps) {
    const names = steps.filter((st) => st.op === 'addAnchor').map((st) => st.args.name);
    return names.length ? `the anchor${names.length > 1 ? 's' : ''} ${names.join(' and ')}` : '';
  }

  /** Cmd-C: the selected runs and anchors, read in every master and intermediate layer, as steps. Nothing changes. What is selected and not copied is said. */
  function copy() {
    const r = runsAsSteps(session.font, session.glyph, sel(), { view: session.state.master });
    if ('error' in r) { say({ error: `Copy: ${r.error}` }, `Copy from ${session.state.glyph}: ${r.error}`); return; }
    clipboard.copied = { steps: r.steps, from: session.state.glyph };
    const runs = r.steps.filter((st) => st.op === 'addPath'), closed = runs.filter((st) => st.args.closed).length, components = selectedComponents().length;
    const what = [runs.length ? `${runs.length} ${runs.length > 1 ? 'runs' : 'run'}` : '', anchorWords(r.steps)].filter(Boolean).join(' and ');
    const not = [...r.left, ...(components ? [`the selected component${components > 1 ? 's were' : ' was'} not copied`] : [])];
    say({ error: [`Copied ${what} from ${session.state.glyph}${runs.length ? ` (${closed} closed, ${runs.length - closed} open)` : ''}`, ...not].join('; ') });
  }

  /** What an operation says without its example, which is for one who types it. @param {string} message */
  const brief = (message) => message.split('\n')[0];

  /** Cmd-V: the copied runs and anchors with fresh ids, in every master, as one undo step; the paste is selected. */
  function paste() {
    // Counted in every master: one added since the copy gets no path, though the others do.
    const counts = () => Object.values(session.glyph.layers).map((/** @type {any} */ l) => l.paths.length), had = counts();
    try {
      // A glyph can have no drawing in the master in view.
      if (!layer()) throw new Error(`${session.state.glyph} has no layer in ${targetLabel(session.font, session.state.master)}, so nothing was pasted; show a master that it is drawn in`);
      const before = new Set([...layer().paths, ...(layer().anchors ?? [])].map((x) => x.id));
      const { steps, left } = stepsInto(session.font, session.glyph, clipboard.copied.steps);
      if (!steps.length) throw new Error(`nothing was pasted: ${left.join('; ')}`);
      const r = session.canvas.commitSteps(steps, `Paste from ${clipboard.copied.from}`);
      const added = layer().paths.filter((p) => !before.has(p.id));
      session.canvas.setSelection([...added.flatMap((p) => p.points.map((q) => q.id)), ...(layer().anchors ?? []).flatMap((a) => (before.has(a.id) ? [] : [a.id]))]);
      const n = Math.max(added.length, ...counts().map((c, i) => c - had[i]));
      const what = [n ? `${n} ${n > 1 ? 'paths' : 'path'}` : '', anchorWords(steps)].filter(Boolean).join(' and ');
      const done = [`Pasted ${what} into ${session.state.glyph}`, ...left].join('; ');
      say({ error: [done, ...(r.warnings ?? []).map((/** @type {any} */ w) => brief(w.message))].join(' · ') });
    } catch (err) { say({ error: `Paste: ${brief(err.message)}` }, `Paste into ${session.state.glyph}: ${brief(err.message)}`); }
  }

  /**
   * Cmd-Shift-O: union only the whole closed paths selected, proposed for review like
   * every removeOverlap. A selection that does not resolve never becomes a whole-layer union.
   * scope "this" joins them in the master in view only (#76), which leaves the masters
   * incompatible until the others are joined too; the proposal says so.
   */
  function unionSelected(scope) {
    const r = selectedClosedPaths(layer(), sel());
    if ('error' in r) { onStatus?.({ error: `Union: ${r.error}` }); return; }
    const inView = targetSpelling(session.font, session.state.master);
    // Every source of the glyph: a join runs in its intermediate layers too (#251).
    const masters = scope === 'this' ? [inView] : sourceTargets(session.glyph).map((t) => targetLabel(session.font, t));
    try {
      const step = { op: 'removeOverlap', args: { paths: r.paths }, ...(scope ? { scope } : {}) };
      const p = session.act('edit', { steps: [step], why: `Join ${r.paths.join(', ')} (only these paths${scope === 'this' ? `, ${inView} only` : ''})`, propose: true });
      const counts = (p?.union?.[0] ? Object.entries(p.union[0].masters).filter(([, v]) => v.changed).map(([m, v]) => `${m} ${v.paths[0]}→${v.paths[1]} paths`) : []).join(', ');
      const incompatible = (p?.warnings ?? []).some((w) => w.startsWith('incompatible'));
      onStatus?.({ error: `Union of ${r.paths.join(', ')} proposed${p?.proposal ? ` as ${p.proposal}` : ''} in ${masters.join(' and ')}${counts ? ` (${counts})` : ''}${incompatible ? '; the masters will not be compatible' : ''}: accept or reject it under Decisions` });
    } catch (err) { onStatus?.({ error: `Union: ${err.message}` }); }
  }

  function splitOrJoin() {
    const step = cornerAction(layer(), sel());
    if (!step) { onStatus?.({ error: `${ALT_NAME}-J: select one inside corner node to split it, or the two nodes of a split corner to rejoin them` }); return; }
    if ('error' in step) { onStatus?.({ error: `${ALT_NAME}-J: ${step.error}` }); return; }
    const had = new Set(layer().paths.flatMap((p) => p.points.map((q) => q.id)));
    try {
      const r = session.canvas.commitSteps([step], step.op === 'splitCorner' ? 'Split corner' : 'Join corner');
      // After a split the crossover's two nodes stay selected, so Option-J again rejoins them.
      if (step.op === 'splitCorner') session.canvas.setSelection([step.args.id, ...layer().paths.flatMap((p) => p.points.map((q) => q.id)).filter((id) => !had.has(id))]);
      onStatus?.({ warnings: r.warnings, error: r.warnings?.length ? undefined : step.op === 'splitCorner' ? `Split ${step.args.id}: each edge now moves on its own; ${ALT_NAME}-J on its two nodes rejoins it` : `Rejoined ${step.args.ids.join(' and ')}` });
    } catch (err) { onStatus?.({ error: `${ALT_NAME}-J: ${err.message.split('\n')[0]}` }); }
  }

  function onKeyUp(e) {
    if (e.key === ' ') spaceDown = false;
  }

  function selectedCurveSegments() {
    const l = layer();
    const out = [];
    for (const path of l.paths) for (const seg of segmentsOf(path)) {
      if (seg.type === 'cubic' && sel().has(path.points[seg.start].id) && sel().has(path.points[seg.end].id)) out.push(segIdFor(path.points[seg.end].id));
    }
    return out;
  }

  function onWheel(e) {
    e.preventDefault();
    const r = input.ownerSVGElement.getBoundingClientRect();
    // Option with the scroll wheel zooms in Glyphs (Glyphs 4 Handbook, Zooming, read 2026-12-13); Ctrl is what a trackpad pinch sends.
    if (e.ctrlKey || e.metaKey || e.altKey) view.zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    // Shift with the wheel scrolls sideways (Handbook, Panning, read 2026-12-13); macOS turns it into deltaX itself.
    else if (e.shiftKey && !e.deltaX) view.pan(-e.deltaY, 0);
    else view.pan(-e.deltaX, -e.deltaY);
    requestRender();
  }

  onStepBack(session, dropDrag, signal);
  signal.addEventListener('abort', session.subscribe(follow), { once: true });
  input.addEventListener('pointerdown', onPointerDown, { signal });
  input.addEventListener('pointermove', onPointerMove, { signal });
  input.addEventListener('pointerup', onPointerUp, { signal });
  input.addEventListener('pointercancel', onPointerUp, { signal });
  input.addEventListener('wheel', onWheel, { passive: false, signal });
  window.addEventListener('keydown', (e) => {
    onKeyDown(e);
    // Once the canvas took a key, a press on a pane's text no longer says where Select all goes (inPageText, keymap.js).
    if (e.defaultPrevented && document.documentElement.dataset.pointerIn === 'text') document.documentElement.dataset.pointerIn = 'chrome';
  }, { signal });
  window.addEventListener('keyup', onKeyUp, { signal });

  /** Balance handles of the selected curves, as one undo step: ⌘K's "Balance handles". */
  function balanceSelected() {
    const segs = selectedCurveSegments();
    if (!segs.length) { onStatus?.({ error: 'Balance handles: select a curve, or both nodes of one' }); return; }
    session.canvas.commitSteps([{ op: 'balanceHandles', args: { segments: segs } }], 'Balance handles');
  }

  /** The canvas actions ⌘K lists, by id (src/ui/cmdk.js CANVAS_ACTIONS). @param {string} id */
  function action(id) {
    if (id === 'balanceHandles') balanceSelected();
    else if (id === 'unionThisMaster') unionSelected('this');
  }

  return { ui, action, dispose: () => ac.abort(), get dragging() { return !!drag; }, /** Space held or a pan under way: other tools leave the pointer alone. */ get panning() { return spaceDown || drag?.kind === 'pan'; } };
}

function toggle(set, ids) {
  const out = new Set(set);
  for (const id of ids) (out.has(id) ? out.delete(id) : out.add(id));
  return [...out];
}
