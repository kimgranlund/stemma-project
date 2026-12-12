// Stemma prototype: boots the session, the worker pool and the SVG canvas,
// and wires the panels. Everything here calls the same session tools the
// agent uses; the canvas only maps input to registry operations.

import { createSampleFont } from './data/sampleFont.js';
import { createSession } from './agent/session.js';
import { runCommand } from './agent/cli.js';
import { mountChat } from './agent/chatPanel.js';
import { createWorkerPool } from './workers/pool.js';
import { createView } from './canvas/view.js';
import { createStage, renderFrame, movedIds } from './canvas/render.js';
import { createSelectTool } from './canvas/selectTool.js';
import { createPenTool } from './canvas/penTool.js';
import { createMeasureTool } from './canvas/measureTool.js';
import { mountTensionControl } from './canvas/tensionControl.js';
import { bboxOf } from './core/geometry.js';
import { findPoint, masterById } from './core/model.js';
import { isSmart, layerLocation } from './core/smart.js';
import { measureLayer } from './measure/index.js';
import { treatmentTargets } from './treatments/targets.js';
import { mountFileControls } from './ui/fileMenu.js';
import { replayTransport } from './agent/chat.js';
import { previewConfig, loadPreview } from './preview.js';
import { mountLayout } from './ui/layout.js';
import { mountDecisionCards } from './ui/decisionCards.js';
import { mountQuestionCards } from './ui/questionCards.js';
import { layerToSVG } from './core/svgpath.js';
import { createDiagnostics } from './diag/capture.js';
import { installGlobalCapture } from './diag/hooks.js';
import { mountProblems } from './ui/problems.js';
import { mountScenes } from './ui/sceneViews.js';
import { mountCmdk } from './ui/cmdk.js';
import { createViewState } from './ui/viewState.js';
import { mountProposals } from './ui/proposalsPanel.js';
import { SCENES, sceneById, lineEntries, masterEntries, entryAt, sceneBox } from './core/scenes.js';
import { escapeHtml } from './core/html.js';

const $ = (id) => document.getElementById(id);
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

const session = createSession({ font: createSampleFont(), pool, glyph: 'n' });
// The view state as Solid signals, set from the session one way (src/ui/viewState.js).
const ui = createViewState(session);
const view = createView();
const stage = createStage($('stage'));
const frames = []; // { ms, writes } of recent frames, for the benchmark
let frameMs = 0, statusMsg = '', pointer = null;
let layout = null; // the panes and tabs (src/ui/layout.js), mounted below
let scenes = null; // the scene buttons and the Proof, Grid and Table scenes (src/ui/sceneViews.js), mounted below
let lineIndex = -1; // which occurrence of the glyph in the text line is being edited ("nonvon" has three n)
let keepView = false; // set while a click in the Line scene switches glyph: the view stays put

function onStatus({ pointer: p, warnings, error }) {
  if (p) pointer = p;
  if (warnings?.length) statusMsg = warnings.map((w) => w.message).join(' · ');
  if (error) statusMsg = error;
  updateStatus();
}

// The tool palette: Select (V), Pen (P) and Measure (L). The tool in hand is canvas
// state, not font state; every tool edits through the same operations.
const TOOLS = [{ id: 'select', key: 'v', label: 'Select' }, { id: 'pen', key: 'p', label: 'Pen' }, { id: 'measure', key: 'l', label: 'Measure' }];
let activeTool = 'select';
const tool = createSelectTool({
  session, view, input: stage.input, requestRender, onStatus,
  onEmptyClick: (p) => switchInScene(p),
  isActive: () => activeTool === 'select',
});
const pen = createPenTool({ session, view, input: stage.input, requestRender, onStatus, isActive: () => activeTool === 'pen' && !tool.panning });
const measure = createMeasureTool({ session, view, input: stage.input, requestRender, onStatus, isActive: () => activeTool === 'measure' && !tool.panning });
const tension = mountTensionControl({ session, root: $('tension-control'), onStatus });

function setTool(id) {
  if (id === activeTool) return;
  if (activeTool === 'pen') pen.cancel();
  if (activeTool === 'measure') measure.reset();
  // Treatment editing mode belongs to the Select tool's clicks.
  if (id !== 'select' && session.state.cutMode) session.canvas.setCutMode(false);
  activeTool = id;
  $('canvas-wrap').dataset.tool = id;
  for (const b of $('tool-palette').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.tool === id));
  statusMsg = id === 'pen' ? pen.hint() : id === 'measure' ? 'Measure: move over the glyph for a horizontal slice, Option for vertical; click pins it' : '';
  updateStatus();
  requestRender();
}

$('tool-palette').innerHTML = TOOLS.map((t) => `<button type="button" data-tool="${t.id}" aria-pressed="${t.id === activeTool}" title="${t.label} (${t.key.toUpperCase()})">${t.label}</button>`).join('');
for (const b of $('tool-palette').querySelectorAll('button')) b.onclick = () => setTool(b.dataset.tool);
window.addEventListener('keydown', (e) => {
  const el = /** @type {HTMLElement | null} */ (e.target instanceof HTMLElement ? e.target : null);
  if (e.metaKey || e.ctrlKey || e.altKey || (el && (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable))) return;
  if (!sceneById(session.state.scene).canvas || pen.drawing) return;
  const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
  if (t) { e.preventDefault(); setTool(t.id); }
});

// ---------------------------------------------------------------- render loop

let scheduled = false;
function requestRender() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; draw(); });
}

/**
 * What the stage draws around the glyph being edited, by scene:
 *   letter   its neighbours in the text line (or font order) as ghosts
 *   line     the whole text line in full ink; a click on a glyph edits it
 *   masters  the glyph in every other master, labelled, the selection linked; a click edits that master
 * Entries are in font units from the edited glyph's origin.
 */
function sceneContext() {
  const s = session.state;
  const m = s.master;
  const font = session.font;
  // Neighbours draw what they draw: treatments and components included.
  const ink = (name, mid = m) => session.live(font.glyphs[name].layers[mid], mid).layer;
  const metrics = masterById(font, m).metrics;
  if (s.scene === 'masters') {
    const entries = masterEntries(font, s.glyph, m);
    const base = metrics.descender ?? -250;
    const labels = [{ x: session.layer.width / 2, y: base - 90, text: masterById(font, m).name, active: true },
      ...entries.map((e) => ({ x: e.offset + e.width / 2, y: base - 90, text: e.name }))];
    // Linked: the selected points' twins (ids are shared across masters).
    const marks = [];
    for (const e of entries) {
      const layer = font.glyphs[s.glyph].layers[e.master];
      for (const id of s.selection) {
        const p = findPoint(layer, id)?.point;
        if (p) marks.push({ x: p.x + e.offset, y: p.y });
      }
    }
    return { entries, context: entries.map((e) => ({ layer: ink(s.glyph, e.master), offset: e.offset, cls: 'solid' })), labels, marks, span: spanOf(entries) };
  }
  const names = session.glyphsInView();
  if (lineIndex < 0 || names[lineIndex] !== s.glyph) lineIndex = names.indexOf(s.glyph);
  const entries = lineEntries(font, names, lineIndex, m);
  const solid = s.scene === 'line' ? 'solid' : null;
  return { entries, context: entries.map((e) => ({ layer: ink(e.name), offset: e.offset, cls: solid })), span: spanOf(entries) };
}

function spanOf(entries) {
  const box = sceneBox(entries, session.layer.width);
  return [Math.round(box.xMin - 2000), Math.round(box.xMax + 2000)];
}

/** A click on empty canvas in the Line or Masters scene: edit the glyph or master under it, the view held still. */
function switchInScene(p) {
  const s = session.state;
  if (s.scene !== 'line' && s.scene !== 'masters') return;
  const { entries } = sceneContext();
  const hit = entryAt(entries, p, masterById(session.font, s.master).metrics);
  if (!hit) return;
  view.pan(hit.offset * view.zoom, 0);
  if (s.scene === 'masters') { session.canvas.setMaster(hit.master); return; }
  keepView = true;
  lineIndex = hit.index;
  session.canvas.setGlyph(hit.name);
}

// The variant a canvas thread shows as the ghost (questionCards.js), else the newest proposal.
let shownVariant = null;
/** @type {ReturnType<typeof mountQuestionCards> | null} */
let questions = null;

function currentProposal() {
  const shown = shownVariant && session.state.proposals.get(shownVariant);
  if (shown?.after[session.state.glyph]) return shown;
  const props = [...session.state.proposals.values()].filter((p) => p.after[session.state.glyph]);
  return props[props.length - 1] ?? null;
}

/** The canvas thread sits beside the first point its question asks about, kept inside the canvas. */
function placePin() {
  const pin = $('thread-pin');
  if (pin.hidden) return;
  const wrap = $('canvas-wrap');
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
    // A frame that throws may leave the stage half written: forget what it cached, so the next frame redraws it all.
    stage.cache = {}; stage.staticKey = null;
    diagnostics.record({ source: 'render', message: `${err?.name ?? 'Error'}: ${err?.message ?? err}`, stack: err?.stack, detail: `glyph ${session.state.glyph}, master ${masterById(session.font, session.state.master)?.name ?? session.state.master}` });
  }
}

function drawFrame() {
  const s = session.state;
  if (!sceneById(s.scene).canvas) return; // Proof, Grid and Table are HTML, not the stage
  const layer = session.layer;
  const proposal = currentProposal();
  // The ghost shows the proposal's live outline, so an attached treatment shows as its shape.
  const ghost = proposal ? session.live(proposal.after[s.glyph].layers[s.master]).layer : null;
  const base = session.font.glyphs[s.glyph].layers[s.master];
  const mName = masterById(session.font, s.master).name;
  const highlight = new Set((s.highlight ?? [])
    .filter((a) => a.startsWith(`${s.glyph}/${mName}/`))
    .map((a) => a.split('/').pop()));
  frameMs = renderFrame(stage, {
    view, layer,
    live: session.live(layer).layer,
    metrics: masterById(session.font, s.master).metrics,
    selection: s.selection,
    agentSelection: s.agentSelection,
    highlight,
    ghost,
    ghostMoved: ghost ? movedIds(base, ghost) : null,
    notes: session.questionMarks(),
    ...sceneParts(),
    contextKey: `${s.scene}|${s.glyph}|${s.master}|${lineIndex}|${session.font.rev}|${session.glyphsInView().join(',')}|${s.scene === 'masters' ? [...s.selection].join(',') : ''}`,
    drag: tool.ui.triangle ? { triangle: tool.ui.triangle } : null,
    marquee: tool.ui.marquee,
    overlay: activeTool === 'pen' ? pen.overlay() : activeTool === 'measure' ? measure.overlay() : null,
    cuts: s.cutMode ? { targets: treatmentTargets(layer), pick: s.cutPick } : null,
  });
  placePin();
  frames.push({ ms: frameMs, writes: stage.writes ?? 0 });
  if (frames.length > 120) frames.shift();
  updateStatus();
}

function sceneParts() {
  const { context, labels, marks, span } = sceneContext();
  return { context, labels, marks, span };
}

function updateStatus() {
  const p = pointer ? `x ${Math.round(pointer.x)}  y ${Math.round(pointer.y)}` : '';
  const el = $('status');
  el.textContent = [statusMsg, p, `zoom ${Math.round(view.zoom * 100)}%`, `render ${frameMs.toFixed(1)} ms`, pool ? `${pool.size} workers` : 'no workers'].filter(Boolean).join('   ');
  el.title = el.textContent;
}

function fit() {
  if (!sceneById(session.state.scene).canvas) return;
  const layer = session.layer;
  const m = masterById(session.font, session.state.master).metrics;
  let box;
  if (session.state.scene === 'letter') {
    const pts = layer.paths.flatMap((p) => p.points);
    box = bboxOf([...pts, { x: 0, y: m.descender }, { x: layer.width, y: m.ascender }]);
  } else {
    // Line and Masters fit everything in the scene, with room for the master names under the baseline.
    box = sceneBox(sceneContext().entries, layer.width, m);
    if (session.state.scene === 'masters') box.yMin -= 140;
  }
  const r = $('stage').getBoundingClientRect();
  // The floating master axis covers the bottom of the canvas: fit above it.
  const bar = document.querySelector('.axis-bar')?.getBoundingClientRect();
  const below = bar ? Math.max(0, r.bottom - bar.top) : 0;
  view.fit(box, r.width, r.height - below);
  requestRender();
}

// ---------------------------------------------------------------- panels

function fillPickers() {
  // The master axis: one button per master, Light to Bold.
  $('master-axis').innerHTML = session.font.masters.map((m) => `<button type="button" data-master="${escapeHtml(m.id)}" aria-pressed="${m.id === session.state.master}">${escapeHtml(m.name)}</button>`).join('');
  for (const b of $('master-axis').querySelectorAll('[data-master]')) b.onclick = () => session.canvas.setMaster(b.dataset.master);
  $('project-name').textContent = session.font.familyName ?? '';
  renderGlyphList();
  renderLayers();
}

// ---------------------------------------------------------------- left pane

// Panes draw only while they show, and never during a drag preview.
let glyphListKey = '';
function renderGlyphList() {
  if (layout?.state.rail !== 'glyphs') return;
  const s = session.state;
  const key = `${session.font.rev}|${s.master}|${s.glyph}|${Object.keys(session.font.glyphs).join(',')}`;
  if (key === glyphListKey) return;
  glyphListKey = key;
  const m = masterById(session.font, s.master);
  $('glyph-list').innerHTML = Object.entries(session.font.glyphs).map(([name, g]) => {
    const layer = g.layers[s.master];
    let svg = '';
    try { svg = layerToSVG(session.live(layer, s.master).layer, { metrics: m.metrics, pad: 40, fill: 'currentColor' }); } catch { svg = ''; }
    return `<button type="button" class="glyph-cell" data-glyph="${escapeHtml(name)}" aria-pressed="${name === s.glyph}" title="${escapeHtml(name)}">${svg}<span>${escapeHtml(name)}</span></button>`;
  }).join('');
  for (const b of $('glyph-list').querySelectorAll('[data-glyph]')) b.onclick = () => { session.canvas.setGlyph(b.dataset.glyph); fit(); };
}

function renderLayers() {
  if (layout?.state.rail !== 'layers') return;
  const s = session.state;
  const layer = session.font.glyphs[s.glyph].layers[s.master];
  const masters = session.font.masters.map((m) => `<li><button type="button" class="link-btn" data-master="${escapeHtml(m.id)}" aria-pressed="${m.id === s.master}">${escapeHtml(m.name)}</button></li>`).join('');
  const paths = layer.paths.map((p) => `<li><code>${escapeHtml(p.id)}</code> ${p.points.filter((q) => q.kind === 'node').length} nodes${p.closed ? '' : ', open'}</li>`).join('') || '<li class="muted">No paths</li>';
  const comps = (layer.components ?? []).map((c) => `<li><code>${escapeHtml(c.id)}</code> component of ${escapeHtml(c.base)}</li>`).join('');
  const live = (layer.treatments ?? []).map((tr) => `<li><code>${escapeHtml(tr.id ?? tr.type)}</code> ${escapeHtml(tr.type)} at ${escapeHtml(typeof tr.target === 'string' ? tr.target : JSON.stringify(tr.target))}</li>`).join('') || '<li class="muted">None</li>';
  // Ending tags are the designer's confirmed ones; until then the agent only infers endings.
  const tags = session.font.glyphs[s.glyph].anatomy?.endings;
  const endings = !tags ? '<li class="muted">Not confirmed yet</li>'
    : tags.map((e) => `<li><code>${escapeHtml(e.segment)}</code> ${escapeHtml(e.part)} (${escapeHtml((e.nodes ?? []).join(' to '))})</li>`).join('') || '<li class="muted">None (confirmed)</li>';
  $('layers').innerHTML = `
    <h3>Masters</h3><ul class="plain">${masters}</ul>
    <h3>Paths in ${escapeHtml(s.glyph)}</h3><ul class="plain small">${paths}${comps}</ul>
    <h3>Live treatments</h3><ul class="plain small">${live}</ul>
    <h3>Stroke endings</h3><ul class="plain small">${endings}</ul>`;
  for (const b of $('layers').querySelectorAll('[data-master]')) b.onclick = () => session.canvas.setMaster(b.dataset.master);
}

/** A slider per glyph axis for each smart component in this layer (docs/design/smart-components.md). */
function smartSliders(layer) {
  const rows = [];
  for (const c of layer.components ?? []) {
    const part = session.font.glyphs[c.base];
    if (!isSmart(part)) continue;
    const at = layerLocation(part, part.layers[session.state.master] ?? {});
    rows.push(`<h3 class="smart-head"><code>${escapeHtml(c.id)}</code> ${escapeHtml(c.base)}</h3><div class="info-grid smart-grid">${part.axes.map((a) => {
      const v = c.values?.[a.name] ?? at[a.name];
      return `<label class="muted" for="smart-${escapeHtml(c.id)}-${escapeHtml(a.name)}">${escapeHtml(a.name)}</label><span class="smart-slider"><input id="smart-${escapeHtml(c.id)}-${escapeHtml(a.name)}" type="range" data-comp="${escapeHtml(c.id)}" data-smart-axis="${escapeHtml(a.name)}" min="${a.min}" max="${a.max}" step="1" value="${v}"><output>${round(v)}</output></span>`;
    }).join('')}</div>`);
  }
  return rows.length ? `<h3>Smart components</h3>${rows.join('')}` : '';
}

function bindSmartSliders() {
  for (const input of $('info').querySelectorAll('input[data-smart-axis]')) {
    input.addEventListener('input', () => { input.nextElementSibling.value = input.value; });
    // Releasing the slider runs the same operation the agent and the CLI use, as one undo step.
    input.addEventListener('change', () => {
      session.canvas.commitSteps([{ op: 'setComponentValues', args: { id: input.dataset.comp, values: { [input.dataset.smartAxis]: Number(input.value) } } }], `Set ${input.dataset.smartAxis}`);
    });
  }
}

function renderInfo() {
  const s = session.state;
  const layer = session.layer;
  const ids = [...s.selection];
  if (!ids.length) {
    const m = measureLayer(layer);
    $('info').innerHTML = `<p class="muted">${layer.paths.length} paths, ${[...m.nodes.keys()].length} nodes. Click a node or handle, or drag a marquee.</p>${smartSliders(layer)}`;
    bindSmartSliders();
    return;
  }
  if (ids.length > 1) {
    $('info').innerHTML = `<p>${ids.length} points selected${s.agentSelection ? ' by the agent' : ''}.</p>`;
    return;
  }
  const hit = findPoint(layer, ids[0]);
  if (!hit) { $('info').innerHTML = ''; return; }
  const p = hit.point;
  const m = measureLayer(layer);
  const rec = p.kind === 'node' ? m.nodes.get(p.id) : m.handles.get(p.id);
  const rows = [
    ['id', escapeHtml(`${s.glyph}/${masterById(session.font, s.master).name}/${hit.path.id}/${p.id}`)],
    ['x', `<input data-axis="x" type="number" step="1" value="${round(p.x)}">`],
    ['y', `<input data-axis="y" type="number" step="1" value="${round(p.y)}">`],
  ];
  if (p.kind === 'node') {
    rows.push(['type', escapeHtml(p.nodeType)]);
    if (rec?.isCorner) rows.push(['turn', `${round(rec.turnAngle)}° (${rec.side})`], ['opening', `${round(rec.cornerAngle)}°`]);
    else rows.push(['continuity', rec?.continuity ?? '']);
  } else if (rec) {
    rows.push(['length', `${round(rec.length)} u`], ['tension', rec.tension == null ? '—' : round(rec.tension)]);
  }
  // The same point in the other masters (ids are shared across masters).
  for (const m of session.font.masters) {
    if (m.id === s.master) continue;
    const other = findPoint(session.font.glyphs[s.glyph].layers[m.id], p.id)?.point;
    rows.push([escapeHtml(m.name), other ? `${round(other.x)}, ${round(other.y)}` : '—']);
  }
  $('info').innerHTML = `<div class="info-grid">${rows.map(([k, v]) => `<span class="muted">${k}</span><span>${v}</span>`).join('')}</div>`;
  // The numeric twin of a drag: typing a coordinate runs the same operation.
  for (const input of $('info').querySelectorAll('input')) {
    input.addEventListener('change', () => {
      const v = Number(input.value);
      const d = input.dataset.axis === 'x' ? { dx: v - p.x, dy: 0 } : { dx: 0, dy: v - p.y };
      const step = p.kind === 'handle' ? { op: 'moveHandle', args: { id: p.id, ...d } } : { op: 'moveNodes', args: { ids: [p.id], ...d } };
      session.canvas.commitSteps([step], 'Set position');
    });
  }
}

// Accepting and rejecting, shared by the Decisions tab and the chat's cards.
function acceptDecision(id) {
  if (session.state.exports.has(id)) return acceptExport(id);
  // A click here is the person's own accept, which anatomy tags (tagEndings) need.
  try { session.tools.commit(id, { byPerson: true }); } catch (err) { statusMsg = err.message; updateStatus(); }
}
function rejectDecision(id) {
  try { session.tools.commit(id, { reject: true }); } catch (err) { statusMsg = err.message; updateStatus(); }
}
// Accepting an export writes a file: the click is the person's own, so the download is allowed.
async function acceptExport(id) {
  try {
    const r = await session.files.accept(id);
    statusMsg = r.skill ? `${r.action === 'delete' ? 'Deleted' : 'Saved'} skill ${r.skill}${r.note ? `. ${r.note}` : ''}` : `Exported ${r.exported}`;
  } catch (err) { statusMsg = err.message; }
  updateStatus();
}

function renderLog() {
  const lines = session.state.log.slice(-12).map((e) => {
    if (e.tool === 'gesture') return `gesture "${e.label}": ${JSON.stringify(e.steps)}`;
    if (e.tool === 'edit') return `agent ${e.direct ? 'edit' : e.proposal}: ${JSON.stringify(e.steps)}`;
    if (e.tool === 'find') return `find ${e.handle} (${e.count}): ${e.selector}`;
    if (e.tool === 'writeSkill') return `skill ${e.action} ${e.name} proposed as ${e.proposal}`;
    if (e.tool === 'export') return `export ${e.format}${e.proposal ? ` proposed as ${e.proposal}` : ` written to ${e.fileName}`}`;
    return `${e.tool} ${e.proposal ?? ''} ${e.rejected ? 'rejected' : e.accepted ? 'accepted ' + e.accepted.join(',') : ''}`;
  });
  $('log').textContent = lines.join('\n');
  $('log').scrollTop = $('log').scrollHeight;
  renderChanges();
}

/** The Changes tab: the session's undo steps, newest first, and the chat's tool calls as a script. */
function renderChanges() {
  if (layout?.state.tab !== 'changes') return;
  const { undo, redo } = session.tools.history();
  $('undo-list').innerHTML = [
    ...redo.map((l) => `<li class="muted" title="Undone; Redo brings it back">${escapeHtml(l)} (undone)</li>`),
    ...[...undo].reverse().map((l, i) => `<li${i === 0 ? ' aria-current="step"' : ''}>${escapeHtml(l)}</li>`),
  ].join('') || '<li class="muted">No changes yet</li>';
  $('script').textContent = window.stemma?.chat?.script() ?? '';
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

function setupCli() {
  $('examples').innerHTML = EXAMPLES.map((x) => `<button type="button" title="${escapeHtml(x)}">${escapeHtml(x.split(' ').slice(0, 3).join(' '))}…</button>`).join('');
  [...$('examples').children].forEach((b, i) => { b.onclick = () => { $('cli-input').value = EXAMPLES[i]; $('cli-input').focus(); }; });
  $('cli').addEventListener('submit', async (e) => {
    e.preventDefault();
    const line = $('cli-input').value;
    try {
      const r = await runCommand(session, line);
      $('cli-out').textContent = `> ${line}\n${typeof r === 'string' ? r : JSON.stringify(r, null, 2)}`;
    } catch (err) {
      $('cli-out').textContent = `> ${line}\n${err.message}`;
    }
  });
}

// ---------------------------------------------------------------- wiring

let problems = null; // mounted below; the saved tab can be Problems, so onTab may run before it exists
layout = mountLayout({
  onPane(name) { if (name === 'glyphs') { glyphListKey = ''; renderGlyphList(); } if (name === 'layers') renderLayers(); },
  onTab(name) { if (name === 'changes') renderChanges(); problems?.onTab(name); },
  onResize: requestRender,
});
// Each canvas scene keeps its own zoom and pan while the glyph and master stay the same.
const sceneViews = new Map();
let lastScene = session.state.scene;
scenes = mountScenes({
  session,
  onShow(id, { splitChanged = false } = {}) {
    const s = session.state;
    // Opening or closing the split changes the canvas's width: fit the scene to its new box.
    if (splitChanged && id === lastScene) { if (sceneById(id).canvas) requestAnimationFrame(fit); return; }
    sceneViews.set(lastScene, { zoom: view.zoom, tx: view.tx, ty: view.ty, glyph: s.glyph, master: s.master });
    lastScene = id;
    const kept = sceneViews.get(id);
    if (!sceneById(id).canvas) return;
    if (kept && kept.glyph === s.glyph && kept.master === s.master) { view.set(kept); requestRender(); }
    else requestAnimationFrame(fit);
  },
});
scenes.update();
// The canvas follows its own box: a pane resize or a window resize redraws it.
const resized = new ResizeObserver(() => { requestRender(); scenes?.render(); });
resized.observe($('canvas-wrap'));
resized.observe($('split-half'));

// Each panel redraws when the roots it reads change, and only then (.claude/rules/state.md).
// Effects run after Solid flushes, once per batch of session changes.
ui.effect(() => [ui.font(), ui.glyph(), ui.master()], () => { fillPickers(); renderLayers(); });
ui.effect(() => ui.glyph(), () => {
  // A glyph the agent created, renamed or deleted, or one picked in a pane, fits; a click in the line keeps the view.
  if (keepView) keepView = false; else requestAnimationFrame(fit);
});
ui.effect(() => [ui.glyph(), ui.scene(), ui.split(), ui.focus()], () => questions?.drawPin());
ui.effect(() => [ui.scene(), ui.split(), ui.focus(), ui.proofText()], () => scenes?.update());
ui.effect(() => [ui.font(), ui.glyph(), ui.master(), ui.line(), ui.selection(), ui.highlight()], () => scenes?.render());
ui.effect(() => ui.allMasters(), (on) => { $('all-masters').checked = on; });
// The Info pane follows a drag only when one point is selected (its coordinates move).
ui.effect(() => [ui.font(), ui.glyph(), ui.master(), ui.selection(), ui.allMasters(), ui.selection().length === 1 ? ui.preview() : null], () => renderInfo());
// The tension slider follows the selection (and a pinned Measure slice re-reads after an edit).
ui.effect(() => [ui.font(), ui.glyph(), ui.master(), ui.selection(), ui.scene()], () => { tension.update(); if (activeTool === 'measure') { const t = measure.status(); if (t) { statusMsg = t; updateStatus(); } } });
ui.effect(() => [ui.log(), ui.font()], () => renderLog());
// The canvas redraws on any change; the keyed pool writes only what moved.
ui.effect(() => Object.keys(ui).filter((k) => !['sync', 'dispose', 'effect'].includes(k)).map((k) => ui[k]()), () => requestRender());

$('fit').onclick = fit;
$('all-masters').onchange = (e) => session.canvas.setAllMasters(e.target.checked);
$('undo').onclick = () => session.tools.history('undo');
$('redo').onclick = () => session.tools.history('redo');
window.addEventListener('resize', requestRender);

const decisions = mountDecisionCards({
  session, chatRoot: $('chat'),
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

const files = mountFileControls({
  session, el: $('file-controls'), storageScope: preview?.scope ?? null,
  // Resolved on click: the Problems UI is mounted after the menu.
  extraItems: [
    { label: 'Report a problem…', act: 'report-problem', run: () => problems?.openForm({ from: document.querySelector('[data-menu="app"] summary') }) },
    { label: 'Export diagnostics…', act: 'export-diagnostics', run: () => problems?.exportAll() },
  ],
  onStatus(msg) { statusMsg = msg; updateStatus(); },
  onOpened() { decisions.seed(); requestAnimationFrame(fit); },
});

setupCli(); // the panels draw from their effects above
requestAnimationFrame(fit);

// Expose the agent surface for the console and for tests: stemma.tools.find(...), stemma.run('find ...').
const chatOptions = await previewChat();
const chat = mountChat({ session, root: $('chat'), onSubmit: () => decisions.userSent(), diagnostics, ...chatOptions });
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
    if (it.kind === 'run') {
      const r = await runCommand(session, it.value);
      return `> ${it.value}\n${typeof r === 'string' ? r : JSON.stringify(r, null, 2)}`;
    }
    // Ask: the question goes through the chat's own composer, as if typed there.
    sendToChat(it.value);
    return null;
  },
});
questions = mountQuestionCards({
  session, chatRoot: $('chat'), pin: $('thread-pin'),
  send: sendToChat,
  tag(id) {
    layout.selectTab('chat');
    const input = /** @type {HTMLTextAreaElement} */ ($('chat').querySelector('form.composer textarea'));
    input.value = `/${id} ${input.value.replace(/^\/\$?q\d+\s*/i, '')}`;
    input.focus();
  },
  onShow(id) { shownVariant = id; requestRender(); },
});

/** Send a line through the chat's own composer, as if the person typed it. */
function sendToChat(text) {
  layout.selectTab('chat');
  const form = /** @type {HTMLFormElement} */ ($('chat').querySelector('form.composer'));
  /** @type {HTMLTextAreaElement} */ (form.querySelector('textarea')).value = text;
  form.requestSubmit();
}
window.stemma = { ui, requestRender, cmdk, questions, session, tools: session.tools, run: (line) => runCommand(session, line), chat, view, pool, frames, files, layout, decisions, diagnostics, problems };

/** What a problem report needs from the page: the chat as seen, the script, the session log, where and what this is. */
function reportInputs(chatMode) {
  const s = session.state;
  const ua = navigator.userAgent;
  const browser = (ua.match(/(Edg|Chrome|Firefox|Version)\/(\d+)/) ?? []).slice(1, 3).join(' ').replace(/^Version/, 'Safari').replace(/^Edg/, 'Edge');
  const os = /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'other';
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  return {
    turns: diagnostics.chat.turns,
    script: chat.script(),
    log: s.log,
    app: { name: 'Stemma prototype', version: '0.1.0', page: location.origin + location.pathname },
    env: { browser: `${browser || 'unknown browser'}, ${os}`, theme: dark ? 'dark' : 'light', window: `${innerWidth}×${innerHeight}`, workers: pool?.size ?? 0, gateway: chatMode ?? $('chat').querySelector('[data-chat-mode]')?.textContent ?? 'unknown' },
    context: { project: session.font.familyName ?? '', scene: `${sceneById(s.scene)?.label ?? s.scene}${s.split ? ` + ${sceneById(s.split)?.label} (split, ${s.focus} half focused)` : ''}`, glyph: s.glyph, master: masterById(session.font, s.master)?.name ?? s.master },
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

function round(n) { return Math.round(n * 100) / 100; }
