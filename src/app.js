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
import { bboxOf } from './core/geometry.js';
import { findPoint, masterById } from './core/model.js';
import { measureLayer } from './measure/index.js';
import { mountFileControls } from './store/ui.js';
import { replayTransport } from './agent/chat.js';
import { previewConfig, loadPreview } from './preview.js';

const $ = (id) => document.getElementById(id);
const preview = previewConfig(document); // null unless this is a static preview

let pool = null;
try { pool = createWorkerPool(); } catch (err) { console.warn('Workers unavailable, font-wide jobs run on the main thread', err); }

const session = createSession({ font: createSampleFont(), pool, glyph: 'n' });
const view = createView();
const stage = createStage($('stage'));
const frames = []; // { ms, writes } of recent frames, for the benchmark
let frameMs = 0, statusMsg = '', pointer = null;

const tool = createSelectTool({
  session, view, input: stage.input, requestRender,
  onStatus({ pointer: p, warnings, error }) {
    if (p) pointer = p;
    if (warnings?.length) statusMsg = warnings.map((w) => w.message).join(' · ');
    if (error) statusMsg = error;
    updateStatus();
  },
});

// ---------------------------------------------------------------- render loop

let scheduled = false;
function requestRender() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; draw(); });
}

function neighbours() {
  const names = Object.keys(session.font.glyphs);
  const i = names.indexOf(session.state.glyph);
  const out = [];
  const prev = names[(i - 1 + names.length) % names.length];
  const next = names[(i + 1) % names.length];
  const m = session.state.master;
  // Neighbours draw what they draw: treatments and components included.
  const ink = (name) => session.live(session.font.glyphs[name].layers[m], m).layer;
  if (prev !== session.state.glyph) out.push({ layer: ink(prev), offset: -session.font.glyphs[prev].layers[m].width });
  if (next !== session.state.glyph && next !== prev) out.push({ layer: ink(next), offset: session.layer.width });
  return out;
}

function currentProposal() {
  const props = [...session.state.proposals.values()].filter((p) => p.after[session.state.glyph]);
  return props[props.length - 1] ?? null;
}

function draw() {
  const s = session.state;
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
    context: neighbours(),
    contextKey: `${s.glyph}|${s.master}|${session.font.rev}`,
    drag: tool.ui.triangle ? { triangle: tool.ui.triangle } : null,
    marquee: tool.ui.marquee,
  });
  frames.push({ ms: frameMs, writes: stage.writes ?? 0 });
  if (frames.length > 120) frames.shift();
  updateStatus();
}

function updateStatus() {
  const p = pointer ? `x ${Math.round(pointer.x)}  y ${Math.round(pointer.y)}` : '';
  const el = $('status');
  el.textContent = [statusMsg, p, `zoom ${Math.round(view.zoom * 100)}%`, `render ${frameMs.toFixed(1)} ms`, pool ? `${pool.size} workers` : 'no workers'].filter(Boolean).join('   ');
  el.title = el.textContent;
}

function fit() {
  const layer = session.layer;
  const m = masterById(session.font, session.state.master).metrics;
  const pts = layer.paths.flatMap((p) => p.points);
  const box = bboxOf([...pts, { x: 0, y: m.descender }, { x: layer.width, y: m.ascender }]);
  const r = $('stage').getBoundingClientRect();
  view.fit(box, r.width, r.height);
  requestRender();
}

// ---------------------------------------------------------------- panels

function fillPickers() {
  $('glyph-picker').innerHTML = Object.keys(session.font.glyphs).map((g) => `<option${g === session.state.glyph ? ' selected' : ''}>${g}</option>`).join('');
  $('master-picker').innerHTML = session.font.masters.map((m) => `<option value="${m.id}"${m.id === session.state.master ? ' selected' : ''}>${m.name}</option>`).join('');
}

function renderInfo() {
  const s = session.state;
  const layer = session.layer;
  const ids = [...s.selection];
  if (!ids.length) {
    const m = measureLayer(layer);
    $('info').innerHTML = `<p class="muted">${layer.paths.length} paths, ${[...m.nodes.keys()].length} nodes. Click a node or handle, or drag a marquee.</p>`;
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
    ['id', `${s.glyph}/${masterById(session.font, s.master).name}/${hit.path.id}/${p.id}`],
    ['x', `<input data-axis="x" type="number" step="1" value="${round(p.x)}">`],
    ['y', `<input data-axis="y" type="number" step="1" value="${round(p.y)}">`],
  ];
  if (p.kind === 'node') {
    rows.push(['type', p.nodeType]);
    if (rec?.isCorner) rows.push(['turn', `${round(rec.turnAngle)}° (${rec.side})`], ['opening', `${round(rec.cornerAngle)}°`]);
    else rows.push(['continuity', rec?.continuity ?? '']);
  } else if (rec) {
    rows.push(['length', `${round(rec.length)} u`], ['tension', rec.tension == null ? '—' : round(rec.tension)]);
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

function renderProposals() {
  const props = [...session.state.proposals.values()];
  const exportsHtml = [...session.state.exports.values()].map((p) => `
    <div class="proposal">
      <div class="why">${esc(p.why)}</div>
      <div class="muted small">${p.id} · ${esc(p.summary.contents)} · ${p.summary.glyphs} glyphs, ${p.summary.masters.length} master(s)</div>
      ${p.summary.notes.map((n) => `<div class="warn small">${esc(n)}</div>`).join('')}
      <div class="actions"><button class="primary" data-accept-export="${p.id}">Accept and download</button><button data-reject="${p.id}">Reject</button></div>
    </div>`).join('');
  if (!props.length && !exportsHtml) {
    $('proposals').innerHTML = '<p class="muted">None open. Edits apply directly with undo; edits over 20 glyphs, or with --propose, wait here for Accept.</p>';
    return;
  }
  $('proposals').innerHTML = exportsHtml + props.map((p) => `
    <div class="proposal">
      <div class="why">${esc(p.why)}</div>
      <div class="muted small">${p.id} · ${Object.keys(p.after).join(', ')} · ${p.steps.length} step(s)</div>
      ${p.warnings.map((w) => `<div class="warn small">${esc(w.code)}: ${esc(w.message)}</div>`).join('')}
      <div class="actions"><button class="primary" data-accept="${p.id}">Accept</button><button data-reject="${p.id}">Reject</button></div>
    </div>`).join('');
  for (const b of $('proposals').querySelectorAll('[data-accept]')) b.onclick = () => { session.tools.commit(b.dataset.accept); };
  // Accepting an export writes a file: the click is the person's own, so the download is allowed.
  for (const b of $('proposals').querySelectorAll('[data-accept-export]')) b.onclick = async () => {
    try { const r = await session.files.accept(b.dataset.acceptExport); statusMsg = `Exported ${r.exported}`; } catch (err) { statusMsg = err.message; }
    updateStatus();
  };
  for (const b of $('proposals').querySelectorAll('[data-reject]')) b.onclick = () => { session.tools.commit(b.dataset.reject, { reject: true }); };
}

function renderLog() {
  const lines = session.state.log.slice(-12).map((e) => {
    if (e.tool === 'gesture') return `gesture "${e.label}": ${JSON.stringify(e.steps)}`;
    if (e.tool === 'edit') return `agent ${e.direct ? 'edit' : e.proposal}: ${JSON.stringify(e.steps)}`;
    if (e.tool === 'find') return `find ${e.handle} (${e.count}): ${e.selector}`;
    if (e.tool === 'export') return `export ${e.format}${e.proposal ? ` proposed as ${e.proposal}` : ` written to ${e.fileName}`}`;
    return `${e.tool} ${e.proposal ?? ''} ${e.rejected ? 'rejected' : e.accepted ? 'accepted ' + e.accepted.join(',') : ''}`;
  });
  $('log').textContent = lines.join('\n');
  $('log').scrollTop = $('log').scrollHeight;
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
  $('examples').innerHTML = EXAMPLES.map((x) => `<button type="button" title="${esc(x)}">${esc(x.split(' ').slice(0, 3).join(' '))}…</button>`).join('');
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

session.subscribe((why) => {
  if (why === 'glyph' || why === 'master') fillPickers();
  if (why === 'glyph') requestAnimationFrame(fit); // a glyph the agent created, renamed or deleted
  if (why === 'mode') $('all-masters').checked = session.state.allMasters;
  if (why !== 'preview') { renderInfo(); renderProposals(); renderLog(); }
  if (why === 'preview' && session.state.selection.size === 1) renderInfo();
  requestRender();
});

$('glyph-picker').onchange = (e) => { session.canvas.setGlyph(e.target.value); fit(); };
$('master-picker').onchange = (e) => session.canvas.setMaster(e.target.value);
$('fit').onclick = fit;
$('all-masters').onchange = (e) => session.canvas.setAllMasters(e.target.checked);
$('undo').onclick = () => session.tools.history('undo');
$('redo').onclick = () => session.tools.history('redo');
window.addEventListener('resize', requestRender);

const files = mountFileControls({
  session, el: $('file-controls'), storageScope: preview?.scope ?? null,
  onStatus(msg) { statusMsg = msg; updateStatus(); },
  onOpened() { fillPickers(); renderInfo(); renderProposals(); renderLog(); requestAnimationFrame(fit); },
});

fillPickers();
setupCli();
renderInfo();
renderLog();
requestAnimationFrame(fit);

// Expose the agent surface for the console and for tests: stemma.tools.find(...), stemma.run('find ...').
const chat = mountChat({ session, root: $('chat'), ...(await previewChat()) });
window.stemma = { session, tools: session.tools, run: (line) => runCommand(session, line), chat, view, pool, frames, files };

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
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
