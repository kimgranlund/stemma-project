// One editing half of the scene area (docs/design/screen-layout.md, "Split"):
// its own SVG stage, viewport, Select (and Lasso), Pen, Measure, Hand and Zoom tools, and the zoom it
// keeps per scene. Both halves edit through the one session, so they share the
// font, the history, the glyph, the master and the selection; what differs is
// the scene each shows and how close it is. createStageHalf builds one;
// drawHalf renders it from a frame's shared parts, so the work both halves
// need (the live outline, the ghost) is done once per frame.

import { createView, inHand } from './view.js';
import { editPlace, samePlace } from '../core/editPlace.js';
import { createStage, renderFrame } from './render.js';
import { createSelectTool } from './selectTool.js';
import { createPenTool } from './penTool.js';
import { createMeasureTool } from './measureTool.js';
import { createNavTool, ZOOM_STEP } from './navTool.js';
import { boundsOverlay } from './boundsControl.js';
import { sceneContext, sceneFitBox } from './sceneContext.js';
import { markCloud } from '../core/markCloud.js';
import { masterOfTarget } from '../core/model.js';

/** @typedef {{ zoom: number, tx: number, ty: number, width: number, height: number }} FittedView the view a fit set, and the size of the half it was for */

/**
 * @typedef {object} StageHalf
 * @property {'main' | 'split'} name which half of the scene area
 * @property {SVGSVGElement} svg
 * @property {ReturnType<typeof createView>} view
 * @property {ReturnType<typeof createStage>} stage
 * @property {ReturnType<typeof createSelectTool>} select
 * @property {ReturnType<typeof createPenTool>} pen
 * @property {ReturnType<typeof createMeasureTool>} measure
 * @property {ReturnType<typeof createNavTool>} nav the Hand and Zoom tools
 * @property {() => string | null} scene the editing scene this half shows, or null when it shows Proof, Grid, Table or nothing
 * @property {Map<string, { zoom: number, tx: number, ty: number, glyph: string, master: string, fitted: FittedView | null }>} kept each scene's own zoom and pan
 * @property {FittedView | null} fitted what the last fit set; the view is still fitted while it equals this (stillFitted)
 * @property {boolean} held a pointer pressed on this stage is still down, so a gesture of one of its tools may be going on
 * @property {string | null} lastScene the scene the view was last set for
 * @property {number} frameMs the last frame's render time
 * @property {() => void} dispose
 * @property {boolean} [waited] it waited out the last frame of a drag for the budget (app.js), so it draws in this one
 */

/**
 * @param {{ name: 'main' | 'split', svg: SVGSVGElement, session: any, scene: () => string | null, focused: () => boolean,
 *   tool: () => string, clipboard: { copied: any }, requestRender: () => void, onStatus: (s: any) => void, tell?: (text: string, o: { ms: number }) => void, onEmptyClick: (half: StageHalf, p: { x: number, y: number }) => void,
 *   onFit: (half: StageHalf) => void, onRelease: (half: StageHalf) => void }} o  onRelease: the last pointer pressed on the stage was let go or cancelled
 * @returns {StageHalf}
 */
export function createStageHalf({ name, svg, session, scene, focused, tool, clipboard, requestRender, onStatus, tell, onEmptyClick, onFit, onRelease }) {
  const ac = new AbortController(); // P7: dispose() takes the half's listeners and its tools' with it
  const stage = createStage(svg, { idPrefix: name === 'main' ? '' : `${name}-` });
  const input = stage.input;
  const place = pressPlace({ input, svg, session, scene, held: () => presses.held, signal: ac.signal });
  // The half's own view is what a fit, the agent and a pane change; the tools and the zoom keys have it in hand (issue #968).
  const shown = createView({ away: place.away, turned: place.turned });
  const view = inHand(shown);
  // Pointer presses reach only the half they land in; a key press goes to the focused half's tools alone.
  const select = createSelectTool({
    session, view, input, requestRender, onStatus, tell,
    onEmptyClick: (p) => onEmptyClick(half, p),
    isActive: () => focused() && (tool() === 'select' || tool() === 'lasso'),
    hasKeys: focused,
    shown: () => Boolean(scene()),
    held: () => presses.held,
    keepsText: () => tool() === 'hand' || tool() === 'zoom',
    clipboard,
    lasso: () => tool() === 'lasso',
    onZoom: (to) => zoomKey(to),
  });
  const pen = createPenTool({ session, view, input, requestRender, onStatus, isActive: () => focused() && tool() === 'pen' && (!select.panning || pen.pressing), signal: ac.signal });
  const measure = createMeasureTool({ session, view, input, requestRender, onStatus, isActive: () => focused() && tool() === 'measure' && !select.panning });
  const nav = createNavTool({ view, input, requestRender, tool, isActive: () => focused() && !select.panning });
  // The zoom keys (Glyphs 4 Handbook, "Zooming", read 2026-12-13): in and out by a step about the
  // middle of the half, Cmd-0 the whole scene (Zoom to Active Layer), Cmd-Option-0 one unit to one pixel.
  function zoomKey(/** @type {string} */ to) {
    if (to === 'fit') { shown.byHand(() => onFit(half)); requestRender(); return; }
    const r = svg.getBoundingClientRect();
    const factor = to === 'in' ? ZOOM_STEP : to === 'out' ? 1 / ZOOM_STEP : 1 / view.zoom;
    view.zoomAt(factor, r.width / 2, r.height / 2);
    requestRender();
  }
  // Text selected across the page takes the canvas in with it, and a press on a selection is the browser's drag and drop,
  // which cancels the pointer in the middle of a gesture unless its dragstart is (HTML, 6.11.5,
  // https://html.spec.whatwg.org/multipage/dnd.html, read 22 December 2026).
  svg.addEventListener('dragstart', (e) => e.preventDefault(), { signal: ac.signal });
  const presses = holdPresses(input, window, () => onRelease(half), ac.signal);
  /** @type {StageHalf} */
  const half = { name, svg, view: shown, stage, select, pen, measure, nav, scene, kept: new Map(), fitted: null, get held() { return presses.held; }, lastScene: null, frameMs: 0, dispose: () => { ac.abort(); for (const t of [select, measure, nav]) t.dispose(); } };
  return half;
}

/**
 * Where the last press on the stage began: the scene its half showed, whether Split was on, the glyph and master being
 * edited, and where the stage was on the page. Once any of them changes while the press is held, what is under the drag has
 * gone or moved, and a point read against it would be somewhere else: a hidden stage says it is at (0, 0) (issue #958), and
 * another glyph is not the one the press was on (issue #963). So it is once anything but the person's own hand zooms or pans
 * the view, such as the agent or the fit after a rename (turned, issue #968). The drag has then ended for good,
 * whatever comes back. A stage that only grows or shrinks keeps its drawing in place, since a fit waits for the release
 * (refitHalf); turning Split on or off fits at once.
 *
 * Every press starts it afresh, a second finger's too, since the tools keep one drag and the last press has it: so a press
 * is always read where it lands. Made before the tools, to hear a press before they read it.
 * @param {{ input: EventTarget, svg: Element, session: any, scene: () => string | null, held: () => boolean, signal: AbortSignal }} o
 */
export function pressPlace({ input, svg, session, scene, held, signal }) {
  const shows = () => `${scene()}|${Boolean(session.state.split)}`;
  let at = { shows: '', edits: editPlace(session), left: 0, top: 0, gone: false };
  input.addEventListener('pointerdown', () => {
    const { left, top } = svg.getBoundingClientRect();
    at = { shows: shows(), edits: editPlace(session), left, top, gone: false };
  }, { signal });
  // Heard as it happens, so that a scene, glyph or master which comes and goes between two moves of the pointer counts.
  signal.addEventListener('abort', session.subscribe(() => { if (shows() !== at.shows || !samePlace(editPlace(session), at.edits)) at.gone = true; }), { once: true });
  return {
    away(/** @type {{ left: number, top: number }} */ r) {
      // Under a pixel is no move: a layout may put the stage on a fraction of one.
      if (Math.abs(r.left - at.left) >= 1 || Math.abs(r.top - at.top) >= 1) at.gone = true;
      return held() && at.gone;
    },
    /** The view changed, and not by the person's hand (createView). */
    turned() { at.gone = true; },
  };
}

/**
 * Whether a pointer pressed on `input` is still down. Every canvas gesture is a press held on the stage, whichever tool
 * has it, so this is asked instead of each tool. The end is heard on the page, so that it comes after the tool's own
 * listener, which has committed or dropped the gesture by then, and wherever the pointer is.
 *
 * A browser can keep a release to itself (a system menu opened by the press, another window in front). The press is over
 * once the same kind of pointer moves with no button down, or a first pointer of that kind is pressed: only one is primary
 * at a time (Pointer Events 3, 4.1.1 and 4.1.2, https://www.w3.org/TR/pointerevents3/, read 22 December 2026). That new
 * press takes over the hold, wherever it is, so that nothing moves under it before it is let go. A contextmenu or a blur
 * proves neither, since both can come in the middle of a drag that goes on.
 *
 * The tools never hear such a release, so they are told here, with a pointercancel: every tool then ends its drag as it does
 * when the browser cancels the pointer, before it hears the event that proved it (issue #754). A capture lost with no button
 * down ends the drag too, but not the hold, since WebKit may say 0 with one down (it does as the capture begins). With one
 * down the drag goes on: Chromium drops the capture when a second button comes up (both seen 23 December 2026). Its release
 * may then land on a pane, where only the page hears it. Only the last pointer pressed has a drag to end.
 * @param {EventTarget} input
 * @param {EventTarget} page
 * @param {() => void} onRelease
 * @param {AbortSignal} signal
 */
export function holdPresses(input, page, onRelease, signal) {
  /** The pointers down, by id, each with its kind (mouse, pen or touch). @type {Map<number, string>} */
  const down = new Map();
  /** The pointer whose release the stage heard itself, and so the tools. @type {number | null} */
  let heard = null;
  const press = (/** @type {any} */ e) => { heard = null; down.set(e.pointerId, e.pointerType); };
  const release = (/** @type {any} */ e) => {
    const drags = lastDown() === e.pointerId && heard !== e.pointerId;
    if (!down.delete(e.pointerId)) return;
    if (drags) endDrag(e.pointerId);
    if (!down.size) onRelease();
  };
  const lastDown = () => [...down.keys()].at(-1);
  // No bubbling: the page's own listeners are for what the browser cancels.
  const endDrag = (/** @type {number | undefined} */ pointerId) => { input.dispatchEvent(Object.assign(new Event('pointercancel'), { pointerId })); };
  const lost = (/** @type {any} */ e) => {
    if (!down.size || (e.type === 'pointerdown' ? !e.isPrimary : e.buttons !== 0)) return;
    const before = down.size, last = lastDown(), drags = down.get(/** @type {number} */ (last)) === e.pointerType;
    for (const [id, kind] of down) if (kind === e.pointerType) down.delete(id);
    if (e.type === 'pointerdown' && down.size < before) press(e);
    if (drags) endDrag(last);
    if (!down.size) onRelease();
  };
  // Captured, so that a listener that stops the event hides nothing.
  page.addEventListener('pointerdown', lost, { capture: true, signal });
  page.addEventListener('pointermove', lost, { capture: true, signal });
  input.addEventListener('pointerdown', press, { signal });
  for (const type of ['pointerup', 'pointercancel']) input.addEventListener(type, (/** @type {any} */ e) => { heard = e.pointerId; }, { signal });
  // It follows every release too, when the pointer is no longer down.
  input.addEventListener('lostpointercapture', (/** @type {any} */ e) => { if (!e.buttons && down.size && lastDown() === e.pointerId) endDrag(e.pointerId); }, { signal });
  page.addEventListener('pointerup', release, { signal });
  page.addEventListener('pointercancel', release, { signal });
  return { get held() { return down.size > 0; } };
}

/**
 * Render one half from the parts every half shares this frame. Returns what the scene said
 * (an inspector error, the fitted box), or null when the half shows no editing scene.
 * @param {StageHalf} half
 * @param {any} session
 * @param {{ layer: any, live: any, metrics: any, selection: Set<string>, agentSelection: boolean, highlight: Set<string>, ghost: any, ghostMoved: any,
 *   notes: any[], cuts: any, zones: any, background: any, tool: string, contextKey: string }} shared
 */
export function drawHalf(half, session, shared) {
  const scene = half.scene();
  if (!scene) return null;
  const { context, labels, marks, guides, span, inspectError } = sceneContext(session, scene);
  const { select, pen, measure } = half;
  // The mark cloud (src/core/markCloud.js): the marks that attach to a selected anchor, drawn on it as the canvas
  // draws them. Not in the Masters scene, which draws each master apart.
  const mid = masterOfTarget(session.state.master);
  const cloud = scene === 'masters' ? [] : markCloud(session.font, session.state.glyph, shared.layer, mid, shared.selection);
  const clouded = cloud.length ? [...context, ...cloud.map((c) => ({ layer: session.live(c.layer, mid).layer, offset: c.dx, dy: c.dy, cls: 'cloud' }))] : context;
  // The parts the View menu hides (src/core/scenes.js VIEW_PARTS): the stage's groups hide by app.css, anchors here.
  const hidden = session.state.hidden ?? [];
  const hide = hidden.join(' ');
  if (half.svg && (half.svg.dataset.hide ?? '') !== hide) half.svg.dataset.hide = hide;
  half.frameMs = renderFrame(half.stage, {
    view: half.view,
    layer: shared.layer, live: shared.live, metrics: shared.metrics,
    selection: shared.selection, agentSelection: shared.agentSelection, highlight: shared.highlight,
    ghost: shared.ghost, ghostMoved: shared.ghostMoved, notes: shared.notes,
    context: clouded, labels, marks, guides, span,
    contextKey: `${scene}|${shared.contextKey}|${cloud.map((c) => `${c.mark}@${c.dx},${c.dy}`).join(' ')}`,
    drag: select.ui.triangle ? { triangle: select.ui.triangle } : null,
    marquee: select.ui.marquee ?? half.nav?.ui.marquee ?? null,
    // A tool's working overlay shows where it works; the bounds of the selection show in both.
    overlay: shared.tool === 'pen' ? pen.overlay() : shared.tool === 'measure' ? measure.overlay() : boundsOverlay(shared.layer, shared.selection),
    cuts: shared.cuts, zones: shared.zones, background: shared.background,
    anchors: !hidden.includes('anchors'),
  });
  return { inspectError: inspectError ?? null };
}

/**
 * Whether a view that a panel kept can be put back as it was: it was not left fitted, its half shows the scene it was
 * taken in (a half that shows no editing scene has none), and Split has not opened or closed since.
 * @param {{ fitted: boolean, scene: string | null, split: boolean }} kept @param {string | null} scene what its half shows now @param {boolean} split
 */
export const keptViewHolds = (kept, scene, split) => !kept.fitted && !!kept.scene && kept.scene === scene && kept.split === split;

/**
 * Fit the half's scene into its own box, above the floating bar when the bar sits in this half.
 * @param {StageHalf} half @param {any} session @param {number} below pixels the bar covers at the foot
 */
export function fitHalf(half, session, below = 0) {
  const scene = half.scene();
  if (!scene) return;
  const r = half.svg.getBoundingClientRect();
  if (!r.width || !r.height) return;
  half.view.fit(sceneFitBox(session, scene), r.width, r.height - below);
  const { zoom, tx, ty } = half.view;
  half.fitted = { zoom, tx, ty, width: r.width, height: r.height };
}

/**
 * Whether the half still shows what its last fit set. Every zoom and pan writes the view, so one the person (or the
 * agent) moved differs from it, whichever tool or key moved it.
 * @param {Pick<StageHalf, 'view' | 'fitted'>} half
 */
export function stillFitted({ view, fitted }) {
  return !!fitted && view.zoom === fitted.zoom && view.tx === fitted.tx && view.ty === fitted.ty;
}

/**
 * Fit the half again if its size changed since its last fit and nobody has zoomed or panned it since. While a pointer is
 * held on it the view stays, or the drawing would move away from under the drag: ask again when it is let go (onRelease).
 * @param {StageHalf} half @param {any} session @param {number} below pixels the bar covers at the foot
 */
export function refitHalf(half, session, below = 0) {
  if (half.held || !half.fitted || !stillFitted(half)) return;
  const r = half.svg.getBoundingClientRect();
  if (r.width !== half.fitted.width || r.height !== half.fitted.height) fitHalf(half, session, below);
}

/**
 * Move the view with the scene's origin, when another glyph or master of the scene becomes the one edited: what shows
 * stays where it is, so a fitted view stays a fitted one.
 * @param {StageHalf} half @param {number} dx in screen pixels
 */
export function followOrigin(half, dx) {
  const fitted = stillFitted(half) ? half.fitted : null;
  half.view.pan(dx, 0);
  if (fitted) half.fitted = { ...fitted, tx: half.view.tx };
}
