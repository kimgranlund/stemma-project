// One editing half of the scene area (docs/design/screen-layout.md, "Split"):
// its own SVG stage, viewport, Select (and Lasso), Pen, Measure, Hand and Zoom tools, and the zoom it
// keeps per scene. Both halves edit through the one session, so they share the
// font, the history, the glyph, the master and the selection; what differs is
// the scene each shows and how close it is. createStageHalf builds one;
// drawHalf renders it from a frame's shared parts, so the work both halves
// need (the live outline, the ghost) is done once per frame.

import { createView } from './view.js';
import { createStage, renderFrame } from './render.js';
import { createSelectTool } from './selectTool.js';
import { createPenTool } from './penTool.js';
import { createMeasureTool } from './measureTool.js';
import { createNavTool, ZOOM_STEP } from './navTool.js';
import { boundsOverlay } from './boundsControl.js';
import { sceneContext, sceneFitBox } from './sceneContext.js';
import { markCloud } from '../core/markCloud.js';
import { masterOfTarget } from '../core/model.js';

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
 * @property {Map<string, { zoom: number, tx: number, ty: number, glyph: string, master: string }>} kept each scene's own zoom and pan
 * @property {string | null} lastScene the scene the view was last set for
 * @property {number} frameMs the last frame's render time
 * @property {boolean} [waited] it waited out the last frame of a drag for the budget (app.js), so it draws in this one
 */

/**
 * @param {{ name: 'main' | 'split', svg: SVGSVGElement, session: any, scene: () => string | null, focused: () => boolean,
 *   tool: () => string, requestRender: () => void, onStatus: (s: any) => void, onEmptyClick: (half: StageHalf, p: { x: number, y: number }) => void,
 *   onFit: (half: StageHalf) => void }} o
 * @returns {StageHalf}
 */
export function createStageHalf({ name, svg, session, scene, focused, tool, requestRender, onStatus, onEmptyClick, onFit }) {
  const view = createView();
  const stage = createStage(svg, { idPrefix: name === 'main' ? '' : `${name}-` });
  const input = stage.input;
  // Pointer presses reach only the half they land in; a key press goes to the focused half's tools alone.
  const select = createSelectTool({
    session, view, input, requestRender, onStatus,
    onEmptyClick: (p) => onEmptyClick(half, p),
    isActive: () => focused() && (tool() === 'select' || tool() === 'lasso'),
    hasKeys: focused,
    lasso: () => tool() === 'lasso',
    onZoom: (to) => zoomKey(to),
  });
  const pen = createPenTool({ session, view, input, requestRender, onStatus, isActive: () => focused() && tool() === 'pen' && (!select.panning || pen.pressing) });
  const measure = createMeasureTool({ session, view, input, requestRender, onStatus, isActive: () => focused() && tool() === 'measure' && !select.panning });
  const nav = createNavTool({ view, input, requestRender, tool, isActive: () => focused() && !select.panning });
  // The zoom keys (Glyphs 4 Handbook, "Zooming", read 2026-12-13): in and out by a step about the
  // middle of the half, Cmd-0 the whole scene (Zoom to Active Layer), Cmd-Option-0 one unit to one pixel.
  function zoomKey(/** @type {string} */ to) {
    if (to === 'fit') { onFit(half); requestRender(); return; }
    const r = svg.getBoundingClientRect();
    const factor = to === 'in' ? ZOOM_STEP : to === 'out' ? 1 / ZOOM_STEP : 1 / view.zoom;
    view.zoomAt(factor, r.width / 2, r.height / 2);
    requestRender();
  }
  /** @type {StageHalf} */
  const half = { name, svg, view, stage, select, pen, measure, nav, scene, kept: new Map(), lastScene: null, frameMs: 0 };
  return half;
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
 * Fit the half's scene into its own box, above the floating bar when the bar sits in this half.
 * @param {StageHalf} half @param {any} session @param {number} below pixels the bar covers at the foot
 */
export function fitHalf(half, session, below = 0) {
  const scene = half.scene();
  if (!scene) return;
  const r = half.svg.getBoundingClientRect();
  if (!r.width || !r.height) return;
  half.view.fit(sceneFitBox(session, scene), r.width, r.height - below);
}
