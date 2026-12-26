// Stemma prototype: boots the session, the worker pool and the SVG canvas,
// and wires the panels. Everything here calls the same session tools the
// agent uses; the canvas only maps input to registry operations.

import { createSampleFont } from './data/sampleFont.js';
import { createSession } from './agent/session.js';
import { runCommand, findLine, commandEcho } from './agent/cli.js';
import { registerWebMcp } from './doors/webmcp.js';
import { createModelTools } from './tools/modelTools.js';
import { registry } from './kernel/index.js';
import { mountChat } from './agent/chatPanel.js';
import { createImageDraft, createImageShelf } from './agent/images.js';
import { mountChatImages } from './ui/chatImages.js';
import { createWorkerPool } from './workers/pool.js';
import { movedPoints } from './canvas/render.js';
import { createStageHalf, drawHalf, fitHalf, followOrigin, refitHalf, stillFitted, keptViewHolds } from './canvas/stageHalf.js';
import { sceneEntryAt } from './canvas/sceneContext.js';
import { mountTensionControl } from './canvas/tensionControl.js';
import { mountBoundsControl } from './canvas/boundsControl.js';
import { IS_MAC, harmsUnderModal, underModal } from './canvas/keymap.js';
import { masterById, layerInView, masterOfTarget, targetLabel, targetSpelling } from './core/model.js';
import { componentsAt, standIns } from './core/interpolate.js';
import { imageHash } from './core/backgroundImage.js';
import { measureLayer } from './measure/index.js';
import { treatmentTargets } from './treatments/targets.js';
import { mountCanvasNote } from './ui/canvasNote.js';
import { mountFileControls } from './ui/fileMenu.js';
import { mountAskBeforeLeaving } from './ui/askBeforeLeaving.js';
import { mountTheme } from './ui/theme.js';
import { mountLinkRoute } from './ui/linkRoute.js';
import { replayTransport } from './agent/chat.js';
import { previewConfig, loadPreview } from './preview.js';
import { mountLayout } from './ui/layout.js';
import { PANELS } from './ui/panels/index.js';
import { TOOLS, toolKey, uiManifest } from './ui/uiManifest.js';
import { mountDecisionCards } from './ui/decisionCards.js';
import { acceptStatus, agentProposal, decisionReply, hearsLater } from './ui/decisionCards.js';
import { mountQuestionCards } from './ui/questionCards.js';
import { createDiagnostics, fileFailureEntry } from './diag/capture.js';
import { EXPORT_FORMATS } from './export/formats.js';
import { installGlobalCapture } from './diag/hooks.js';
import { mountProblems } from './ui/problems.js';
import { mountScenes } from './ui/sceneViews.js';
import { mountSamplesPopover } from './ui/samplesPopover.js';
import { mountCmdk } from './ui/cmdk.js';
import { keepFocusOnMove } from './ui/rowFocus.js';
import { createViewState } from './ui/viewState.js';
import { mountProposals } from './ui/proposalsPanel.js';
import { mountInfo } from './ui/infoPanel.js';
import { mountInspector } from './ui/inspector.js';
import { mountShortcuts } from './ui/shortcuts.js';
import { keyText, labelKeys } from './ui/keyLabels.js';
import { mountLog } from './ui/logPanel.js';
import { mountGlyphCells, cellCounts, glyphCategories } from './ui/glyphCells.js';
import { mountFindMatches } from './ui/findMatches.js';
import { mountRecentFinds } from './ui/recentFinds.js';
import { SCENES, sceneById, VIEW_PARTS } from './core/scenes.js';
import { escapeHtml } from './core/html.js';
import { VERSION } from './core/version.js';

const $ = (id) => document.getElementById(id);
/** A form field by id. @param {string} id */
const $field = (id) => /** @type {HTMLInputElement} */ (document.getElementById(id));
/** The page's window, with the agent tools it exposes for the console and tests. */
const page = /** @type {Window & { stemma?: any }} */ (window);
const preview = previewConfig(document); // null unless this is a static preview

// The problems buffer comes first, so the worker pool and anything that fails while booting reports into it.
const diagnostics = createDiagnostics();
installGlobalCapture(diagnostics, window);

let pool = null;
try {
  pool = createWorkerPool({
    onError: (e) => diagnostics.record({ source: 'worker', message: `${e.name && e.name !== 'Error' ? `${e.name}: ` : ''}${e.message}`, stack: e.stack, detail: `worker ${e.worker}${e.task ? `, job ${e.task}` : ''}` }),
  });
} catch (err) { console.warn('Workers unavailable, font-wide jobs run on the main thread', err); }

keepFocusOnMove(Element.prototype); // before any list is drawn

// Before anything is mounted: labels name the key the canvas takes, Cmd or Ctrl.
document.documentElement.toggleAttribute('data-ctrl-keys', !IS_MAC);
labelKeys(document);
const session = createSession({ font: createSampleFont(), pool, glyph: 'n' });
// The chat's images, and the images the open project's layers trace over (src/agent/images.js).
const chatImages = { draft: createImageDraft(), shelf: createImageShelf() };
session.useImages(chatImages.shelf);
// The view state as Solid signals, set from the session one way (src/ui/viewState.js).
const ui = createViewState(session);
const frames = []; // { ms, writes, halves } of recent frames, for the benchmark
let frameMs = 0, statusMsg = '', pointer = null;
let shownInspectError = null;
let layout = null; // the panes and tabs (src/ui/layout.js), mounted below
let logPanel = null; // the Log and Changes tabs (src/ui/logPanel.js), mounted below; onTab may run first
let scenes = null; // the scene buttons and the Proof, Grid and Table scenes (src/ui/sceneViews.js), mounted below
/** @type {import('./canvas/stageHalf.js').StageHalf | null} */
let keepView = null; // the half whose Line click switches glyph: its view stays put

function onStatus({ pointer: p, warnings, error }) {
  if (p) pointer = p;
  if (warnings?.length) statusMsg = warnings.map((w) => w.message).join(' · ');
  if (error) statusMsg = error;
  updateStatus();
}

// The tool palette (TOOLS in src/ui/uiManifest.js): Select V, Lasso Shift-V, Pen P, Measure L, Hand H, Zoom Z. The tool in hand is canvas
// state, not font state; every tool edits through the same operations.
let activeTool = 'select';

// Two editing halves (docs/design/screen-layout.md, "Split"): the main half shows session.state.scene,
// the split half session.state.split, each on its own stage with its own zoom and tools. Both read and
// edit the one session, so they share the font, the history, the glyph, the master and the selection.
const editingScene = (id) => (sceneById(id)?.canvas ? sceneById(id).id : null);
const halfOptions = { session, tool: () => activeTool, clipboard: { copied: null }, requestRender, onStatus, tell: (text, o) => canvasNote.show(text, o), onEmptyClick: switchInScene, onFit: (half) => fit(half), onRelease: released };
const halves = {
  main: createStageHalf({ ...halfOptions, name: 'main', svg: /** @type {SVGSVGElement} */ (/** @type {unknown} */ ($('stage'))), scene: () => editingScene(session.state.scene), focused: () => workHalf() === halves.main }),
  split: createStageHalf({ ...halfOptions, name: 'split', svg: /** @type {SVGSVGElement} */ (/** @type {unknown} */ ($('stage-split'))), scene: () => editingScene(session.state.split), focused: () => workHalf() === halves.split }),
};
const HALF_EL = { main: 'canvas-wrap', split: 'split-half' };
const editingHalves = () => [halves.main, halves.split].filter((h) => h.scene());
/**
 * The half the tools, keys and the floating bar work in: the focused half when it edits, else the
 * other half when that one does (a press in a split proof keeps the keys on the glyph beside it).
 */
function workHalf() {
  const f = session.state.split && session.state.focus === 'split' ? halves.split : halves.main;
  if (f.scene()) return f;
  const other = f === halves.main ? halves.split : halves.main;
  return other.scene() ? other : halves.main;
}
const tension = mountTensionControl({ session, root: $('tension-control'), onStatus });
const bounds = mountBoundsControl({ session, root: $('bounds-control'), onStatus });

const TOOL_HINTS = {
  measure: 'Measure: move over the glyph for a horizontal slice, Option for vertical; click pins it',
  lasso: 'Lasso: drag around points to select them (Shift adds, Option takes nodes only); Shift-V goes back to Select',
  hand: 'Hand: drag to move the view',
  zoom: 'Zoom: click to zoom in, Option-click to zoom out, drag a rectangle to fill the view',
};
function setTool(id) {
  // A shortcut while navigating the palette must not leave focus on a different, now hidden tool.
  const tools = $('tool-palette');
  if (tools.contains(document.activeElement)) {
    for (const button of tools.querySelectorAll('button')) if (button.dataset.tool === id) button.focus();
  }
  if (id === activeTool) return;
  for (const h of [halves.main, halves.split]) {
    if (activeTool === 'pen') h.pen.cancel();
    if (activeTool === 'measure') h.measure.reset();
  }
  // Treatment editing mode belongs to the Select tool's clicks (the Lasso is the Select tool with another drag).
  if (id !== 'select' && id !== 'lasso' && session.state.cutMode) session.canvas.setCutMode(false);
  activeTool = id;
  session.canvas.setUi({ tool: id });
  $('scene-area').dataset.tool = id;
  for (const b of $('tool-palette').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.tool === id));
  statusMsg = id === 'pen' ? halves.main.pen.hint() : keyText(TOOL_HINTS[id] ?? '');
  updateStatus();
  requestRender();
}

// The agent reads the screen from the same lists that build it (src/ui/uiManifest.js); the pane and tab follow below.
session.canvas.setUi({ manifest: uiManifest(PANELS), tool: activeTool });
$('tool-palette').innerHTML = TOOLS.map((t) => `<button type="button" data-tool="${t.id}" aria-pressed="${t.id === activeTool}" title="${t.label} (${toolKey(t)})">${t.label}</button>`).join('');
for (const b of $('tool-palette').querySelectorAll('button')) b.onclick = () => setTool(b.dataset.tool);
// Heard first, since a dialog may keep its keys to itself (src/ui/shortcuts.js, src/ui/fileMenu.js).
/** The fields typed in, until the dialog they are in closes; weak, so a field taken off the page is not kept. @type {WeakSet<EventTarget>} */
const typedIn = new WeakSet();
window.addEventListener('input', (e) => { if (e.target) typedIn.add(e.target); }, { capture: true });
window.addEventListener('close', (e) => { for (const field of /** @type {Element} */ (e.target).querySelectorAll('input, textarea')) typedIn.delete(field); }, { capture: true });
window.addEventListener('keydown', (e) => { if (underModal(document) && harmsUnderModal(e, (field) => typedIn.has(field))) e.preventDefault(); }, { capture: true });
window.addEventListener('keydown', (e) => {
  const el = /** @type {HTMLElement | null} */ (e.target instanceof HTMLElement ? e.target : null);
  if (underModal(document) || e.metaKey || e.ctrlKey || e.altKey || (el && (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable))) return;
  if (!workHalf().scene() || halves.main.pen.drawing || halves.split.pen.drawing) return;
  // A tool key with Shift picks the Shift tool when there is one (Shift-V, the Lasso), else the plain tool.
  const letter = e.key.toLowerCase();
  const t = (e.shiftKey && TOOLS.find((x) => x.key === letter && x.shift)) || TOOLS.find((x) => x.key === letter && !x.shift);
  // Shift-V again goes back from the Lasso to Select, as Glyphs cycles the two (Glyphs 4 Handbook, "Free-form Selections", read 2026-12-13).
  if (t) { e.preventDefault(); setTool(t.id === 'lasso' && activeTool === 'lasso' ? 'select' : t.id); }
});

// ---------------------------------------------------------------- render loop

let scheduled = false;
function requestRender() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; draw(); });
}
// An image that arrives (sent in the chat, or read from the opened project) may be one a layer traces over.
chatImages.shelf.subscribe(requestRender);

/** A click on empty canvas in the Line or Masters scene: edit the glyph or master under it, that half's view held still. */
function switchInScene(half, p) {
  const scene = half.scene();
  const hit = sceneEntryAt(session, scene, p);
  if (!hit) return;
  followOrigin(half, hit.offset * half.view.zoom);
  if (scene === 'masters') { session.canvas.setMaster(hit.master); return; }
  keepView = half;
  session.canvas.setOccurrence(hit.index);
}

// The variant a canvas thread shows as the ghost (questionCards.js), else the newest proposal.
let shownVariant = null;
/** @type {ReturnType<typeof mountQuestionCards> | null} */
let questions = null;

function currentProposal() {
  const shown = shownVariant && session.state.proposals.get(shownVariant);
  const touches = (/** @type {any} */ p) => !!p && Object.hasOwn(p.after, session.state.glyph) && !!p.after[session.state.glyph];
  if (touches(shown)) return shown;
  const props = [...session.state.proposals.values()].filter(touches);
  return props[props.length - 1] ?? null;
}

/** The canvas thread sits beside the first point its question asks about, kept inside the canvas. */
function placePin() {
  const pin = $('thread-pin');
  if (pin.hidden) return;
  const wrap = $('canvas-wrap');
  const view = halves.main.view; // the thread sits in the main half
  const mark = session.questionMarks().find((m) => m.question === pin.dataset.question);
  const w = pin.offsetWidth, h = pin.offsetHeight;
  let x = wrap.clientWidth - w - 12, y = 12;
  if (mark) {
    // Level with the point, just clear of the glyph's advance (or of its left side if there is no room).
    const p = view.toScreen(mark.x, mark.y), right = view.toScreen(session.layer.width, 0).x, left = view.toScreen(0, 0).x;
    x = Math.max(p.x + 32, right + 16); y = p.y - 40;
    if (x + w > wrap.clientWidth - 8) x = Math.min(p.x - 32, left - 16) - w;
    // No room on either side: beside the point itself, so the thread never covers its mark.
    if (x < 8) x = p.x + 32;
  }
  pin.style.left = `${Math.round(Math.max(8, Math.min(x, wrap.clientWidth - w - 8)))}px`;
  pin.style.top = `${Math.round(Math.max(8, Math.min(y, wrap.clientHeight - h - 48)))}px`;
}

function draw() {
  try { drawFrame(); } catch (err) {
    // A frame that throws may leave a stage half written: forget what they cached, so the next frame redraws it all.
    for (const h of [halves.main, halves.split]) { h.stage.cache = {}; h.stage.staticKey = null; }
    diagnostics.record({ source: 'render', message: `${err?.name ?? 'Error'}: ${err?.message ?? err}`, stack: err?.stack, detail: `glyph ${session.state.glyph}, master ${targetLabel(session.font, session.state.master)}` });
  }
}

// Of the 4 ms frame budget, what the render may take; the pointermove handler (the op and the preview) takes the rest.
const RENDER_BUDGET_MS = 3;

/**
 * One frame draws every editing half. What they share (the live outline, the ghost, the highlight) is
 * worked out once; each half adds its own scene, view and tool overlays. The half you work in draws
 * first. During a drag, the other half draws in the same frame only when its last render fits what is
 * left of the budget; otherwise it waits for the next frame (one frame at most), so a heavy glyph in two
 * halves does not push every frame over budget, and the waiting half is never more than a frame behind.
 * frameMs is the whole frame's render.
 */
function drawFrame() {
  const s = session.state;
  const shown = editingHalves();
  if (!shown.length) return; // Proof, Grid and Table are HTML, not a stage
  const t0 = performance.now();
  const layer = session.layer;
  const proposal = currentProposal();
  // The ghost shows the proposal's live outline, so an attached treatment shows as its shape.
  // A proposal that takes out the layer in view (or the glyph) has no ghost for it.
  const ghostLayer = proposal ? layerInView(proposal.after[s.glyph], s.master) : undefined;
  const ghost = ghostLayer ? session.live(ghostLayer).layer : null;
  const base = layerInView(session.font.glyphs[s.glyph], s.master);
  const master = masterById(session.font, masterOfTarget(s.master)); // metrics and zones stay the master's on an intermediate layer
  const mName = targetSpelling(session.font, s.master);
  const highlight = new Set((s.highlight ?? [])
    .filter((a) => a.startsWith(`${s.glyph}/${mName}/`))
    .map((a) => a.split('/').pop()));
  const shared = {
    layer,
    live: session.live(layer).layer,
    metrics: master.metrics,
    selection: s.selection,
    agentSelection: s.agentSelection,
    highlight,
    ghost,
    ghostMoved: ghost && ghostLayer ? movedPoints(base ?? { paths: [] }, ghostLayer, ghost) : null,
    notes: session.questionMarks(),
    contextKey: `${s.glyph}|${s.master}|${session.occurrence()?.index ?? -1}|${session.font.rev}|${session.glyphsInView().join(',')}|${shown.some((h) => h.scene() === 'masters') ? `${[...s.selection].join(',')}|${JSON.stringify(s.inspect)}` : ''}`,
    tool: activeTool,
    cuts: s.cutMode ? { targets: treatmentTargets(layer), pick: s.cutPick } : null,
    zones: s.showZones ? master : null,
    background: backgroundOf(layer),
  };
  let inspectError = null, drawn = 0, waiting = false;
  const first = workHalf();
  for (const h of [first, ...shown.filter((x) => x !== first)]) {
    if (!h.scene()) continue;
    // A half waits one frame at most, so it never falls more than a frame behind.
    if (drawn && s.preview && !h.waited && performance.now() - t0 + h.frameMs > RENDER_BUDGET_MS) { h.waited = waiting = true; continue; }
    h.waited = false;
    inspectError = drawHalf(h, session, shared)?.inspectError ?? inspectError;
    drawn++;
  }
  if (waiting) requestRender();
  // Said once, when it first appears, so it does not overwrite other status text every frame.
  if (inspectError && inspectError !== shownInspectError) statusMsg = inspectError;
  shownInspectError = inspectError;
  frameMs = performance.now() - t0;
  placePin();
  frames.push({ ms: frameMs, writes: shown.reduce((n, h) => n + (h.stage.writes ?? 0), 0), halves: drawn, waiting });
  if (frames.length > 120) frames.shift();
  updateStatus();
}

/** Object URLs of the images layers trace over, by hash; an image's bytes never change, so its URL is kept. */
const imageUrls = new Map();

/** The layer's background image for the stage, with an object URL once its bytes are here. */
function backgroundOf(layer) {
  const bg = layer.backgroundImage;
  if (!bg) return null;
  const hash = imageHash(bg.image);
  // Only an image the chat or the open project holds is drawn: one cached from a project opened before is let go.
  const att = hash ? chatImages.shelf.get(hash) : null;
  let href = imageUrls.get(hash) ?? null;
  if (!att && href) { URL.revokeObjectURL(href); imageUrls.delete(hash); href = null; }
  if (att && !href) { href = URL.createObjectURL(new Blob([att.bytes], { type: att.mediaType })); imageUrls.set(hash, href); }
  return { href, x: bg.x, y: bg.y, height: bg.height, opacity: bg.opacity };
}

function updateStatus() {
  const p = pointer ? `x ${Math.round(pointer.x)}  y ${Math.round(pointer.y)}` : '';
  const el = $('status');
  el.textContent = [statusMsg, p, `zoom ${Math.round(workHalf().view.zoom * 100)}%`, `render ${frameMs.toFixed(1)} ms`, pool ? `${pool.size} workers` : 'no workers'].filter(Boolean).join('   ');
  el.title = el.textContent;
}

/** How many px of a half's foot the floating bar covers: none in the half it does not sit in. */
function barCovers(half) {
  // A deferred pane can open at pointer release, before the resize observer delivers the new size.
  placeBar(chromeHost());
  const bar = $('axis-bar');
  if (bar.parentElement !== $('scene-area') && bar.parentElement !== $(HALF_EL[half.name])) return 0;
  return bar.offsetHeight ? Math.max(0, half.svg.getBoundingClientRect().bottom - bar.getBoundingClientRect().top) : 0;
}

/** The view of the half in work for a panel to keep, with where it was: a zoom means nothing in another half or scene. @returns {import('./ui/panels/index.js').KeptView} */
function keptView() {
  const half = workHalf(), { zoom, tx, ty } = half.view;
  return { zoom, tx, ty, fitted: stillFitted(half), half: half.name, scene: half.scene(), split: !!session.state.split };
}
/**
 * Put back a view a panel kept, in its own half and scene. One left fitted is fitted to the half as it is now, and so is
 * one whose place is gone, or where Split has opened or closed since, which fits a zoomed view anyway. Another is
 * held through the glyph effect's own fit.
 */
function restoreView(/** @type {import('./ui/panels/index.js').KeptView} */ v) {
  const half = halves[v.half];
  if (!keptViewHolds(v, half.scene(), !!session.state.split)) { fit(); return; }
  half.view.set(v);
  keepView = half;
  requestAnimationFrame(() => { keepView = null; }); // the effect reads it before the next frame; with the same glyph in view it never runs
  requestRender();
}

/** Fit one half's scene to its box, above the floating bar. */
function fit(half = workHalf()) {
  if (!half.scene()) return;
  fitHalf(half, session, barCovers(half));
  requestRender();
}

/** Fit a half's scene again where its box changed size; a view the person zoomed or panned stays, and one with a pointer held on it waits (refitHalf). */
function refit(half) {
  if (!half.scene()) return;
  refitHalf(half, session, barCovers(half));
  requestRender();
}

/**
 * The pane the agent asked for while a pointer was held on a stage (null closes), undefined for none. A docked pane moves
 * the canvas's left edge, and with it the drawing from under the pointer, so the pane waits for the release as the fit does.
 * @type {string | null | undefined}
 */
let latePane;
function openAgentPane(/** @type {string | null} */ name) {
  if (halves.main.held || halves.split.held) latePane = name;
  else layout.openPane(name);
}
/** The last pointer pressed on a half was let go: the pane that waited opens, then the scene is fitted to what is left. */
function released(half) {
  if (latePane !== undefined && !halves.main.held && !halves.split.held) layout.openPane(latePane);
  refit(half);
}

/** Fit every editing half but one (the half whose own click changed what it shows). */
function fitAll(except = null) {
  for (const h of editingHalves()) if (h !== except) fit(h);
}

function chromeHost() { return $(HALF_EL[halves.main.scene() || !halves.split.scene() ? 'main' : 'split']); }

/** Below ten control widths even the short labels leave no room for a whole tool and master.
 * Share the foot of both scenes there. Keep the focus when a resize changes the host.
 * @param {HTMLElement} work */
function placeBar(work) {
  const bar = $('axis-bar'), area = $('scene-area');
  const unit = parseFloat(getComputedStyle(bar).getPropertyValue('--control-h'));
  const shared = session.state.split && (halves.main.scene() || halves.split.scene()) && work.clientWidth < 10 * unit;
  const host = shared ? area : work;
  bar.toggleAttribute('data-compact', host.clientWidth < 15 * unit);
  if (bar.parentElement === host) return;
  const focus = document.activeElement;
  host.appendChild(bar);
  if (focus instanceof HTMLElement && bar.contains(focus)) focus.focus({ preventScroll: true });
}

/**
 * The editing chrome (the tool and master bar, the status line, the tension and size controls) stays in
 * the main half while it edits, since the split half is narrower than the bar; it moves to the split half
 * only when the main half shows Proof, Grid or Table. The Line scene's text sits in a half that shows Line,
 * the focused one first.
 */
function placeChrome() {
  const work = chromeHost();
  for (const el of [$('status'), document.querySelector('.canvas-controls')]) {
    if (el && el.parentElement !== work) work.appendChild(el);
  }
  placeBar(work);
  const lines = [workHalf(), halves.main, halves.split].filter((h) => h.scene() === 'line');
  const lineHome = $(HALF_EL[(lines[0] ?? halves.main).name]);
  if ($('line-bar').parentElement !== lineHome) lineHome.appendChild($('line-bar'));
}

// ---------------------------------------------------------------- panels

function fillPickers() {
  // The master axis: one button per master, Light to Bold.
  // With an intermediate layer in view, its master's button stays pressed and says which layer (#251);
  // a click on it goes back to the master layer.
  const inView = session.state.master, parent = masterOfTarget(inView);
  $('master-axis').innerHTML = session.font.masters.map((m) => {
    const sub = m.id === parent && inView !== parent ? targetLabel(session.font, inView).slice(m.name.length + 1) : '';
    const title = sub ? `${m.name} ${sub} in view; click for ${m.name}` : m.name;
    return `<button type="button" data-master="${escapeHtml(m.id)}" aria-pressed="${m.id === parent}" title="${escapeHtml(title)}">${escapeHtml(m.name)}${sub ? ` <small data-intermediate>${escapeHtml(sub)}</small>` : ''}</button>`;
  }).join('');
  for (const b of /** @type {NodeListOf<HTMLElement>} */ ($('master-axis').querySelectorAll('[data-master]'))) b.onclick = () => session.canvas.setMaster(b.dataset.master);
  $('project-name').textContent = $('project-name').title = session.font.familyName ?? ''; // a long name is cut, and whole in its tooltip
  renderGlyphList();
}

// ---------------------------------------------------------------- left pane

// Panes draw only while they show. The list draws only the cells in view (src/ui/glyphCells.js): an edit redraws the
// cells whose drawing changed, so the list keys on nothing of its own.
/** @type {{ draw: () => number, dispose: () => void } | null} */
let glyphCells = null;
function renderGlyphList() {
  if (layout?.state.rail !== 'glyphs') return;
  const host = $('glyph-list');
  glyphCells ??= mountGlyphCells({
    session, host, scroller: /** @type {HTMLElement} */ (host.closest('.pane-body')), kind: 'pane',
    label: () => `Glyphs in ${masterById(session.font, masterOfTarget(session.state.master))?.name ?? ''}`,
    select: (name) => { session.canvas.setGlyph(name); fitAll(); },
    filter: () => $field('glyph-filter').value,
    category: () => $field('glyph-category').value,
    asList: () => layout.state.glyphList,
    signal: new AbortController().signal, // the page's own: the list lives as long as the page
  });
  $('glyph-as-list').setAttribute('aria-pressed', String(layout.state.glyphList));
  drawCategories();
  // The header counts the glyphs, or the ones the filter and the category leave of them.
  const shown = glyphCells.draw(), total = Object.keys(session.font.glyphs).length;
  const count = /** @type {HTMLElement} */ (document.querySelector('[data-pane="glyphs"] .pane-count'));
  count.textContent = shown === total ? String(total) : `${shown} of ${total}`;
  count.title = count.textContent; // a narrow pane cuts a long one
  /** @type {HTMLElement} */ (document.querySelector('.glyph-filter-empty')).hidden = shown > 0;
}

/** The category menu: the categories the glyphs have, written only when they change. One whose last glyph went falls back to all of them. */
let categoriesOf = null, categoriesKey = '';
function drawCategories() {
  const glyphs = session.font.glyphs;
  if (glyphs === categoriesOf) return;
  categoriesOf = glyphs;
  const list = glyphCategories(glyphs), key = JSON.stringify(list);
  if (key === categoriesKey) return;
  categoriesKey = key;
  const menu = /** @type {HTMLSelectElement} */ (/** @type {unknown} */ ($('glyph-category'))), was = menu.value;
  menu.replaceChildren(new Option('All categories', ''), ...list.map(([value, label, n]) => new Option(`${label} (${n})`, value)));
  menu.value = list.some(([value]) => value === was) ? was : '';
}

// Accepting and rejecting, shared by the Decisions tab and the chat's cards.
// A decision taken on the agent's own proposal, from a card or the Decisions tab, goes to the
// agent as the person's next message, so it carries on at once (decisionReply in src/ui/decisions.js);
// a rejected export goes with the next message the person sends.
function tellAgent(asked, action, result, error) {
  if (asked) chat.deliver(decisionReply(asked, action, result, error), { later: hearsLater(asked, action, error) });
}
let acceptSaid = ''; // what the last accept left on the status line
function acceptDecision(id) {
  if (session.state.exports.has(id)) return acceptExport(id);
  const asked = agentProposal(session, id);
  // A click here is the person's own accept, which anatomy tags (tagEndings) need.
  try {
    const r = session.recorded(`accept ${id}`, () => session.tools.commit(id, { byPerson: true }));
    // An accept with nothing to say takes away the last one's message, and no other.
    const said = acceptStatus(r);
    if (said || statusMsg === acceptSaid) statusMsg = said;
    acceptSaid = said;
    updateStatus();
    tellAgent(asked, 'accept', r);
  }
  catch (err) { statusMsg = err.message; updateStatus(); tellAgent(asked, 'accept', null, err.message); }
}
function rejectDecision(id) {
  const asked = agentProposal(session, id);
  try { tellAgent(asked, 'reject', session.recorded(`reject ${id}`, () => session.tools.commit(id, { reject: true }))); }
  catch (err) { statusMsg = err.message; updateStatus(); tellAgent(asked, 'reject', null, err.message); }
}
// Accepting an export writes a file: the click is the person's own, so the download is allowed.
const exporting = new Set(); // a second click while the file is written neither writes it again nor tells the agent twice
async function acceptExport(id) {
  if (exporting.has(id)) return;
  exporting.add(id);
  const asked = agentProposal(session, id), held = session.state.exports.get(id);
  try {
    const r = await session.tools.project({ action: 'accept', id }, { by: 'person' });
    // Writing a file is never replayed: the script keeps a comment that says it happened.
    session.noteLine(`# accepted ${id}: ${r.skill ? `skill ${r.skill}` : `exported ${r.exported}`} (not replayed)`);
    statusMsg = r.skill ? `${r.action === 'delete' ? 'Deleted' : 'Saved'} skill ${r.skill}${r.note ? `. ${r.note}` : ''}` : `Exported ${r.exported}`;
    tellAgent(asked, 'accept', r);
  } catch (err) {
    statusMsg = err.message; tellAgent(asked, 'accept', null, err.message);
    // The status line is soon written over, so it stays in Problems too (#1090).
    recordFailedFileAction(held?.kind === 'skill' ? { action: 'save', file: `The change to skill ${held.name}`, error: err } : { action: 'export', file: EXPORT_FORMATS[/** @type {keyof typeof EXPORT_FORMATS} */ (held?.format)]?.label ?? 'The font', error: err });
  }
  finally { exporting.delete(id); }
  updateStatus();
}

const EXAMPLES = [
  'find all / all >> corner[concave][turnAngle>=80]',
  'select inside corners',
  'find o / all >> handle[tension<0.55]',
  'edit insertNode segment=s7 at.arc=0.5 -- Add a point in the middle of the shoulder',
  'edit setNodeType ids=n19 type=smooth',
  'propose nudge ids=n2 dx=10 dy=0 -- Widen the stem',
  'find all / all >> corner[sharp]',
  'define ink-bleed well',
  'help moveHandle',
  'check',
];

// The Glyphs pane's filter narrows the cells as it is typed; Escape clears it.
$field('glyph-filter').addEventListener('input', () => renderGlyphList());
$('glyph-category').addEventListener('change', () => renderGlyphList());
$('glyph-as-list').addEventListener('click', () => { layout.setGlyphList(!layout.state.glyphList); renderGlyphList(); });
$field('glyph-filter').addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing && $field('glyph-filter').value) { e.stopPropagation(); $field('glyph-filter').value = ''; renderGlyphList(); } });

const findMatches = mountFindMatches({ session, box: $('find-matches'), signal: new AbortController().signal }); // the page's own signal

/** Put a line in Find's field, ready to run or change. @param {string} line */
function fillCli(line) { $field('cli-input').value = line; $field('cli-input').focus(); }

function setupCli() {
  // Examples are rows that fill the field; each shows its whole line, cut at the end, and the full line on hover.
  $('examples').innerHTML = EXAMPLES.map((x) => `<li class="pane-row"><button type="button" class="row-pick" title="${escapeHtml(x)}"><code class="row-name">${escapeHtml(x)}</code></button></li>`).join('');
  [...$('examples').querySelectorAll('button')].forEach((b, i) => { b.onclick = () => fillCli(EXAMPLES[i]); });
  mountRecentFinds({ ui, box: $('recent-finds'), fill: fillCli, signal: new AbortController().signal }); // the page's own signal
  $('cli').addEventListener('submit', async (e) => {
    e.preventDefault();
    const line = $field('cli-input').value;
    const at = session.state.sets.opened();
    let result = null;
    try {
      result = await runCommand(session, line);
      $('cli-out').textContent = `> ${commandEcho(line)}\n${typeof result === 'string' ? result : JSON.stringify(result, null, 2)}`;
      const found = findLine(line);
      if (found && session.state.sets.opened() === at) session.canvas.addRecentFinds([found]); // not another project's, opened while it ran
    } catch (err) {
      $('cli-out').textContent = `> ${commandEcho(line)}\n${err.message}`;
    }
    findMatches.show(result);
  });
}

// ---------------------------------------------------------------- wiring

/** @type {null | (() => void)} */
let stopInspector = null;
let problems = null; // mounted below; the saved tab can be Problems, so onTab may run before it exists
layout = mountLayout({
  panels: PANELS,
  // A panel that navigates (Components' Back) puts the viewport back as the designer left it.
  panelContext: { session, ui, viewport: { get: keptView, set: restoreView, fit: () => fit() } },
  onPane(name) {
    latePane = undefined; // the last pane asked for wins, whoever asked
    session.canvas.setUi({ pane: name });
    if (name === 'glyphs') renderGlyphList();
    if (name === 'find') findMatches.draw();
    // The inspector is mounted only while the Selection pane shows, as a rail panel is.
    if (name === 'selection') stopInspector ??= mountInspector({ ui, session, root: $('inspector'), measure: measureLayer });
    else if (stopInspector) { stopInspector(); stopInspector = null; $('inspector').textContent = ''; }
  },
  onTab(name) { session.canvas.setUi({ tab: name }); logPanel?.show(name === 'changes'); problems?.onTab(name); },
  onResize: requestRender,
});
// The view tool asks the page for what only the page holds (src/agent/canvasSide.js requestUi): the
// open pane, the right tab, the canvas tool and the zoom. Each goes through the same call a click makes.
session.canvas.handleUiRequests((req) => {
  if (req.pane !== undefined) openAgentPane(req.pane);
  if (req.tab !== undefined) layout.selectTab(req.tab);
  if (req.tool !== undefined) setTool(req.tool);
  if (req.run) pageAction(req.run);
  // The button runs inside the person's click, so a file picker may open.
  if (req.offer) chat.offer({ label: req.offer.label, why: req.offer.why, run: () => pageAction(req.offer.id) });
  // A drafted ticket: its button opens the Report form filled in, as often as the person likes; only the form sends anything.
  const draft = req.draft;
  if (draft) chat.offer({ label: 'Review and file…', why: `${draft.kindLabel} ${draft.id}: ${draft.title}`, again: true, run: () => problems?.openForm({ draft }) });
  if (req.zoom === 'fit') fit();
  else if (typeof req.zoom === 'number') {
    const half = workHalf();
    const r = half.svg.getBoundingClientRect();
    half.view.zoomAt(req.zoom / half.view.zoom, r.width / 2, r.height / 2);
    requestRender();
  }
});
/** A step in the browser (PAGE_ACTIONS): a File menu item, or the Problems form or bundle. */
function pageAction(id) {
  if (id === 'report-problem') problems?.openForm({});
  else if (id === 'export-diagnostics') problems?.exportAll();
  else /** @type {HTMLElement | null} */ (document.querySelector(`[data-act="${id === 'link-folder' ? 'link' : id}"]`))?.click();
}
// Each half keeps each editing scene's own zoom and pan while the glyph and master stay the same.
// Samples open from the Proof bar, in a popover kept outside the scene views they redraw (src/ui/samplesPopover.js).
mountSamplesPopover({ session, ui });
scenes = mountScenes({
  session,
  onShow(name, { resized = false } = {}) {
    const s = session.state;
    const half = halves[name];
    const id = half.scene();
    placeChrome();
    // Opening or closing the split changes the main half's width: fit its scene to its new box.
    if (resized && id === half.lastScene) { if (id) requestAnimationFrame(() => fit(half)); return; }
    if (half.lastScene) half.kept.set(half.lastScene, { zoom: half.view.zoom, tx: half.view.tx, ty: half.view.ty, glyph: s.glyph, master: s.master, fitted: stillFitted(half) ? half.fitted : null });
    half.lastScene = id;
    if (!id) return;
    const kept = half.kept.get(id);
    if (kept && kept.glyph === s.glyph && kept.master === s.master) {
      half.view.set(kept);
      half.fitted = kept.fitted;
      requestRender();
      requestAnimationFrame(() => refit(half)); // the window may have changed while another scene showed
    }
    else requestAnimationFrame(() => fit(half));
  },
});
scenes.update();
// The canvas follows its own box: a pane resize, a rail toggle or a window resize fits a view that is still the fitted
// one again (#749), and redraws.
const resized = new ResizeObserver(() => {
  for (const h of editingHalves()) refit(h);
  requestRender(); scenes?.render();
});
resized.observe($('canvas-wrap'));
resized.observe($('split-half'));

// Each panel redraws when the roots it reads change, and only then (.claude/rules/state.md).
// Effects run after Solid flushes, once per batch of session changes.
ui.effect(() => [ui.font(), ui.glyph(), ui.master()], () => { fillPickers(); });
// The presence marks (src/ui/presence.js), wherever a glyph's cell or row shows. An effect of its own, so a switch of scene, which draws in scenes.update(), does not draw twice.
ui.effect(() => ui.agentTurn(), () => { renderGlyphList(); if (layout.state.rail === 'find') findMatches.draw(); scenes?.answerChanged(); });
ui.effect(() => [ui.font(), ui.master()], () => { if (layout.state.rail === 'find') findMatches.draw(); });
// The view fell back from an intermediate layer the glyph has no drawing for: say so once, on the status line (#251).
// A component base that cannot be blended at the intermediate layer in view is drawn as in its master: say that too.
ui.effect(() => [ui.font(), ui.glyph(), ui.master()], () => {
  const s = session.state;
  const layer = layerInView(s.font.glyphs[s.glyph], s.master);
  const blend = standIns(componentsAt(s.font, s.master, layer).problems);
  const notes = [s.viewNote, blend ? `${blend}.` : null].filter(Boolean);
  if (notes.length) { statusMsg = notes.join(' '); s.viewNote = null; updateStatus(); }
});
// Turning the inspector on, or picking another comparison source, adds or moves the midpoint: fit it in view.
ui.effect(() => { const i = ui.inspect(); return i ? `on|${i.compare ?? ''}` : 'off'; }, () => requestAnimationFrame(() => { for (const h of editingHalves()) if (h.scene() === 'masters') fit(h); }));
ui.effect(() => ui.glyph(), () => {
  // A glyph the agent created, renamed or deleted, or one picked in a pane, fits; a click in a line keeps that half's view.
  const keep = keepView;
  keepView = null;
  requestAnimationFrame(() => fitAll(keep));
});
// The tools and the bar follow the half you work in.
ui.effect(() => [ui.scene(), ui.split(), ui.focus()], () => placeChrome());
ui.effect(() => [ui.glyph(), ui.scene(), ui.split(), ui.focus()], () => questions?.drawPin());
ui.effect(() => [ui.scene(), ui.split(), ui.focus(), ui.proofText(), ui.proofGap(), ui.proofKerning(), ui.proofFeatures(), ui.proofOccurrence()], () => scenes?.update());
ui.effect(() => [ui.font(), ui.glyph(), ui.master(), ui.line(), ui.selection(), ui.highlight()], () => scenes?.render());
ui.effect(() => ui.allMasters(), (on) => { $field('all-masters').checked = on; });
// The Info pane follows a drag only when one point is selected (its coordinates move).
mountInfo({ ui, session, root: $('info'), measure: measureLayer });
mountShortcuts();
logPanel = mountLog({ ui, session, logRoot: $('log'), undoRoot: $('undo-list'), scriptRoot: $('script'), script: () => page.stemma?.chat?.script() ?? '' });
logPanel.show(layout?.state.tab === 'changes');
// The tension slider follows the selection (and a pinned Measure slice re-reads after an edit).
ui.effect(() => [ui.font(), ui.glyph(), ui.master(), ui.selection(), ui.scene(), ui.split(), ui.preview()], () => { tension.update(); bounds.update(); if (activeTool === 'measure') { const t = workHalf().measure.status(); if (t) { statusMsg = t; updateStatus(); } } });
// The canvas redraws on any change; the keyed pool writes only what moved.
ui.effect(() => Object.keys(ui).filter((k) => !['sync', 'dispose', 'effect'].includes(k)).map((k) => ui[k]()), () => requestRender());

$('fit').onclick = () => fit();
// The View menu: one checkbox row per part the canvas can hide (VIEW_PARTS), each the CLI's scene show PART on|off.
for (const part of VIEW_PARTS) {
  const row = document.createElement('label');
  row.className = 'menu-check';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.setAttribute('role', 'menuitemcheckbox');
  box.dataset.viewPart = part.id;
  box.onchange = () => session.canvas.setShown(part.id, box.checked);
  row.append(box, ` ${part.label}`);
  $('view-parts').append(row);
}
ui.effect(() => ui.hidden(), (hidden) => {
  const off = new Set(hidden.split(' '));
  for (const box of /** @type {NodeListOf<HTMLInputElement>} */ ($('view-parts').querySelectorAll('input[data-view-part]'))) box.checked = !off.has(box.dataset.viewPart ?? '');
});
$field('all-masters').onchange = (e) => session.canvas.setAllMasters(/** @type {HTMLInputElement} */ (e.target).checked);
$('undo').onclick = () => session.recorded('undo', () => session.tools.history('undo'));
$('redo').onclick = () => session.recorded('redo', () => session.tools.history('redo'));
window.addEventListener('resize', requestRender);

const decisions = mountDecisionCards({
  session, ui, chatRoot: $('chat'),
  accept: acceptDecision, reject: rejectDecision,
  showInDecisions(id) {
    layout.selectTab('decisions');
    const el = document.querySelector(`#proposals [data-proposal="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
    el?.querySelector('button')?.focus();
  },
});

mountProposals({
  ui, session, root: $('proposals'),
  accept: acceptDecision, acceptExport, reject: rejectDecision,
  badge: (n) => layout?.badge('decisions', n),
});

/**
 * An open, a save, Save as, a link or an export that failed stays in the Problems UI (notice, bell, tab row), where the status
 * line's message would be replaced by the next one (docs/design/problems-and-diagnostics.md, decisions of 16 and
 * 18 December 2026). The source says which side refused: the store worker (client.js marks its refusals) or the page.
 * @param {{ action: 'open' | 'save' | 'save as' | 'link' | 'export', file: string, error: any }} failure
 */
function recordFailedFileAction(failure) {
  diagnostics.record(fileFailureEntry(failure));
}

// Images in the chat: the composer's draft, and the shelf of those sent, which each save writes to attachments/.
// The theme chosen in the File menu (src/ui/theme.js); index.html has already put it on the root before the first paint.
// onChange keeps the menu's rows in step when the theme changes elsewhere (another tab, forced colours).
let showTheme = () => {};
const theme = mountTheme({ onChange: () => showTheme() });
const canvasNote = mountCanvasNote();
const files = mountFileControls({
  session, el: $('file-controls'), storageScope: preview?.scope ?? null, attachments: chatImages.shelf, theme,
  // Resolved on click: the Problems UI is mounted after the menu.
  extraItems: [
    { label: 'Report a problem…', act: 'report-problem', run: () => problems?.openForm({ from: document.querySelector('[data-menu="app"] summary') }) },
    { label: 'Export diagnostics…', act: 'export-diagnostics', run: () => problems?.exportAll() },
  ],
  onStatus(msg) { statusMsg = msg; updateStatus(); },
  onOpened() { decisions.seed(); requestAnimationFrame(() => fitAll()); },
  onFailed: recordFailedFileAction,
  tell: canvasNote.show,
});
showTheme = files.showTheme;
mountAskBeforeLeaving({ session, dirty: files.files.dirty });

setupCli(); // the panels draw from their effects above
// A show link (#show?project=ID&glyphs=n,o,v&master=Bold) opens its project and glyphs, now and on each hash change.
mountLinkRoute({ session, onStatus(msg) { statusMsg = msg; updateStatus(); }, onOpened() { decisions.seed(); requestAnimationFrame(() => fitAll()); }, onFailed: recordFailedFileAction });
requestAnimationFrame(() => fitAll());

// Expose the agent tools for the console and for tests: stemma.tools.find(...), stemma.run('find ...').
const chatOptions = await previewChat();
const chat = mountChat({ session, root: $('chat'), onSubmit: () => decisions.userSent(), diagnostics, images: chatImages, ...chatOptions });
mountChatImages({
  session, draft: chatImages.draft, row: $('chat').querySelector('[data-chat-images]'), input: $('chat').querySelector('textarea'),
  form: $('chat').querySelector('form'), pick: $('chat').querySelector('[data-chat-image]'),
  onError(msg) { statusMsg = msg; updateStatus(); },
});
problems = mountProblems({
  diagnostics, layout,
  download: files.download,
  status(msg) { statusMsg = msg; updateStatus(); },
  isDragging: () => Boolean(session.state.preview),
  inputs: () => reportInputs(chatOptions.status?.mode),
});
const cmdk = mountCmdk({
  font: () => session.font,
  scenes: SCENES,
  async run(it) {
    if (it.kind === 'glyph') { session.canvas.setGlyph(it.value); return null; }
    if (it.kind === 'scene') { session.canvas.setScene(it.value); return null; }
    if (it.kind === 'action') {
      if (!workHalf().scene()) return 'Open a glyph in an editing view first; canvas actions work on the glyph in view.';
      workHalf().select.action(it.value); requestRender(); return null;
    }
    if (it.kind === 'run') {
      const r = await runCommand(session, it.value);
      return `> ${commandEcho(it.value)}\n${typeof r === 'string' ? r : JSON.stringify(r, null, 2)}`;
    }
    // Ask: the question goes through the chat's own composer, as if typed there.
    sendToChat(it.value, { typed: true });
    return null;
  },
});
questions = mountQuestionCards({
  session, ui, chatRoot: $('chat'), pin: $('thread-pin'),
  send: (text) => sendToChat(text),
  tag(id, words) {
    layout.selectTab('chat');
    const input = /** @type {HTMLTextAreaElement} */ ($('chat').querySelector('form.composer textarea'));
    // The words typed in the card come along, ahead of any draft already in the composer.
    const rest = input.value.replace(/^\/\$?q\d+\s*/i, '');
    input.value = `/${id} ${[rest.includes(words) ? '' : words, rest].filter(Boolean).join(' ')}`;
    input.focus();
  },
  onShow(id) { shownVariant = id; requestRender(); },
});

// An answer from a card, or a request typed in ⌘K, goes straight to the agent (queued while a turn runs), leaving the composer's draft alone.
/** @param {string} text @param {{ typed?: boolean }} [opts] typed: the person typed it as a request, in ⌘K */
function sendToChat(text, opts) {
  layout.selectTab('chat');
  chat.deliver(text, opts);
}
page.stemma = { ui, requestRender, cmdk, questions, session, tools: session.tools, run: (line) => runCommand(session, line), chat, view: halves.main.view, halves, pool, frames, files, theme, layout, decisions, diagnostics, problems, debug: { cells: cellCounts } };

// WebMCP: offer the model tools to an agent in the browser, where the browser has the API (secure contexts only):
// window.toolManager (Chrome's WebMCPv2), else document.modelContext (Chrome's WebMCP, the one
// chrome://flags/#enable-webmcp-testing turns on; sources in src/doors/webmcp.js). Its calls run
// as the web caller, so its edits are proposals on the canvas and its exports are refused (src/doors/webmcp.js).
const webMcpManager = /** @type {any} */ (window).toolManager ?? /** @type {any} */ (document).modelContext ?? null;
if (webMcpManager && isSecureContext) {
  registerWebMcp({ manager: webMcpManager, session, tools: createModelTools(registry) })
    .then((names) => { page.stemma.webmcp = names; })
    .catch((err) => console.warn(`WebMCP: the tools were not offered: ${err.message}`));
}

/** What a problem report needs from the page: the chat as seen, the script, the session log, where and what this is. */
// env.theme is the scheme on screen: the theme chosen in the File menu, else the OS's (src/ui/theme.js).
function reportInputs(chatMode) {
  const s = session.state;
  const ua = navigator.userAgent;
  const browser = (ua.match(/(Edg|Chrome|Firefox|Version)\/(\d+)/) ?? []).slice(1, 3).join(' ').replace(/^Version/, 'Safari').replace(/^Edg/, 'Edge');
  const os = /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'other';
  return {
    turns: diagnostics.chat.turns,
    chatImages: () => chatImages.shelf.all(),
    script: chat.script(),
    log: s.log,
    app: { name: 'Stemma prototype', version: VERSION, page: location.origin + location.pathname },
    env: { browser: `${browser || 'unknown browser'}, ${os}`, theme: theme.shown(), window: `${innerWidth}×${innerHeight}`, workers: pool?.size ?? 0, gateway: chatMode ?? $('chat').querySelector('[data-chat-mode]')?.textContent ?? 'unknown' },
    context: { project: session.font.familyName ?? '', scene: `${sceneById(s.scene)?.label ?? s.scene}${s.split ? ` + ${sceneById(s.split)?.label} (split, ${s.focus} half focused)` : ''}`, glyph: s.glyph, master: targetLabel(session.font, s.master) },
  };
}

/** In a static preview the chat replays the recorded run from the preview's own files: no gateway, no key. */
async function previewChat() {
  if (!preview) return {};
  try {
    const m = await loadPreview(preview);
    if (m.label) document.title = `${m.label} · ${document.title}`;
    return { transport: replayTransport(m.turns), status: { mode: 'replay', model: m.model ?? 'recorded', label: m.label } };
  } catch (err) {
    console.warn(err);
    return { transport: replayTransport([]), status: { mode: 'preview: recording unavailable, commands only' } };
  }
}

