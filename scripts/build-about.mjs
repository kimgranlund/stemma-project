#!/usr/bin/env node
// Draws the plates of about.html from Stemma itself: the sample font's outlines, letters its `draw` command makes, the
// caller policy, the module manifests, a real edit and a real find. The words in about.html are written by hand; what
// stands between `<!-- plate:NAME -->` and `<!-- /plate:NAME -->` is written here, so a drawing cannot say what the code does not.
//
//   node scripts/build-about.mjs          write the plates
//   node scripts/build-about.mjs --check  fail when one is stale (test/about.test.js)
//
// Exports `plates` (the drawings by name) and `fill` (a page with its plates written in).

import { readFileSync, readdirSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { blendLayers } from '../src/core/interpolate.js';
import { layerToD, pathToD } from '../src/core/svgpath.js';
import { inkOutline } from '../src/pathops/index.js';
import { encodeLayers } from '../src/workers/snapshot.js';
import { runOverLayers } from '../src/workers/jobs.js';
import { handleTask } from '../src/workers/tasks.js';
import { parseSelector } from '../src/select/selector.js';
import { LAYERS, SCREEN } from '../src/canvas/render.js';
import { LAYER_RANK } from './lint/checks.mjs';
import { CALLER_KINDS, POLICY } from '../src/core/policy.js';
import { escapeHtml as esc } from '../src/core/html.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIGHT = 'm-light', BOLD = 'm-bold';
/** @typedef {(x: number, y: number) => [number, number]} Map2 from font units to the page */

const r1 = (/** @type {number} */ v) => Math.round(v * 10) / 10;
/** Font units to the page: a scale, the origin's x and the baseline's y. @returns {Map2} */
const at = (/** @type {number} */ s, /** @type {number} */ x0, /** @type {number} */ y0) => (x, y) => [r1(x0 + s * x), r1(y0 - s * y)];
const mapped = (/** @type {any} */ layer, /** @type {Map2} */ f) => ({ ...layer, paths: layer.paths.map((/** @type {any} */ p) => ({ ...p, points: p.points.map((/** @type {any} */ q) => { const [x, y] = f(q.x, q.y); return { ...q, x, y }; }) })) });
const d = (/** @type {any} */ layer, /** @type {Map2} */ f) => layerToD(mapped(layer, f));
const path = (/** @type {string} */ data, /** @type {string} */ cls) => `<path class="${cls}" d="${data}"/>`;
const line = (/** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ x2, /** @type {number} */ y2, cls = 'metric') => `<path class="${cls}" d="M${r1(x1)} ${r1(y1)}L${r1(x2)} ${r1(y2)}"/>`;
const text = (/** @type {number} */ x, /** @type {number} */ y, /** @type {string} */ s, cls = 't', anchor = '') => `<text class="${cls}" x="${r1(x)}" y="${r1(y)}"${anchor ? ` text-anchor="${anchor}"` : ''}>${esc(s)}</text>`;
const svg = (/** @type {number} */ w, /** @type {number} */ h, /** @type {string} */ label, /** @type {string} */ art) => `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${art}</svg>`;

/** One point as the canvas draws it: a corner is a square, a smooth node a ring, a tangent a ring half filled, a handle a small ring. */
function point(/** @type {{ kind: string, nodeType?: string }} */ p, /** @type {number} */ x, /** @type {number} */ y, cls = 'node', k = 1) {
  if (p.kind === 'handle') return `<circle class="offcurve" cx="${x}" cy="${y}" r="${3.2 * k}"/>`;
  if (p.nodeType === 'corner') return `<rect class="${cls}" x="${r1(x - 4.5 * k)}" y="${r1(y - 4.5 * k)}" width="${9 * k}" height="${9 * k}"/>`;
  const ring = `<circle class="${cls}" cx="${x}" cy="${y}" r="${5 * k}"/>`;
  return p.nodeType === 'tangent' ? `${ring}<path class="half" d="M${r1(x - 5 * k)} ${y}a${5 * k} ${5 * k} 0 0 0 ${10 * k} 0Z"/>` : ring;
}

/** The lines from each handle to the node it belongs to. @param {any} layer already on the page */
function handleLines(layer) {
  let out = '';
  for (const { points: P } of layer.paths) P.forEach((/** @type {any} */ p, /** @type {number} */ i) => {
    if (p.kind !== 'handle') return;
    const before = P[(i + P.length - 1) % P.length], node = before.kind === 'node' ? before : P[(i + 1) % P.length];
    if (node.kind === 'node') out += `M${node.x} ${node.y}L${p.x} ${p.y}`;
  });
  return path(out, 'arm');
}
const points = (/** @type {any} */ layer, k = 1, picked = new Set()) => layer.paths.flatMap((/** @type {any} */ p) => p.points).map((/** @type {any} */ p) => point(p, p.x, p.y, picked.has(p.id) ? 'node picked' : 'node', k)).join('');
/** An outline under construction: fill, contour, handles and nodes. */
const construction = (/** @type {any} */ layer, /** @type {Map2} */ f, k = 1, picked = new Set()) => {
  const m = mapped(layer, f);
  return path(layerToD(m), 'glyph') + handleLines(m) + points(m, k, picked);
};

const font = createSampleFont();
const layerOf = (/** @type {any} */ f, /** @type {string} */ g, /** @type {string} */ m) => f.glyphs[g].layers[m];

/** The sample font with the letters `draw` adds to it. */
const drawn = createSession({ font: createSampleFont(), registry });
for (const g of ['m', 'i', 'u', 'h', 'l', 'k', 'r']) await runCommand(drawn, `draw ${g}`);

/** nov between its two masters, with both masters behind it; the page's slider moves it. */
function hero() {
  const s = 0.64, base = 418, word = ['n', 'o', 'v'], wght = 440, t = (wght - 300) / 400;
  const place = (/** @type {number} */ k) => {
    const widths = word.map((g) => (1 - k) * layerOf(font, g, LIGHT).width + k * layerOf(font, g, BOLD).width);
    let x = 600 - (s * widths.reduce((a, b) => a + b, 0)) / 2;
    return widths.map((w) => { const at0 = x; x += s * w; return at0; });
  };
  const xs = place(t);
  let art = [500, 0].map((y) => line(0, base - s * y, 1200, base - s * y, y ? 'metric' : 'baseline')).join('')
    + text(8, base - s * 500 - 8, 'x-height 500', 's') + text(8, base + 18, 'baseline 0', 's');
  const live = word.map((g, i) => {
    const mix = blendLayers([layerOf(font, g, LIGHT), layerOf(font, g, BOLD)], [1 - t, t], g).layer;
    const f = at(s, xs[i], base);
    return `<g data-glyph="${g}">${path(d(layerOf(font, g, LIGHT), f), 'ghost')}${path(d(layerOf(font, g, BOLD), f), 'ghost')}${construction(mix, f)}</g>`;
  });
  art += live.join('');
  const data = Object.fromEntries(word.map((g) => [g, [LIGHT, BOLD].map((m) => { const l = layerOf(font, g, m); return { w: l.width, p: l.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => [q.x, q.y, q.kind === 'handle' ? 'o' : q.nodeType])) }; })]));
  return svg(1200, 480, 'The letters n, o and v of Stemma’s sample font as a working drawing, between the Light and the Bold master, with nodes, handles, x-height and baseline.', art)
    + `<script type="application/json" id="nov">${JSON.stringify(data)}</script>`;
}

const EDIT = { op: 'moveNodes', args: { ids: ['n7', 'n16'], dx: 0, dy: 36 } };
/** Six callers as handles on one node, and what comes out of it. */
function kernel() {
  const cx = 556, cy = 306;
  const callers = [['The canvas', 'a drag, a key, a pen stroke'], ['A pane', 'a number typed in a field'], ['The chat', 'the agent’s tool calls'], ['The shell', 'the stemma command'], ['An MCP client', 'Claude Code, for one'], ['A web page', 'an agent in the browser']];
  let art = '';
  callers.forEach(([name, how], i) => {
    const y = 56 + i * 100, x = 300 - 46 * Math.cos(((i - 2.5) / 2.5) * 1.1);
    art += line(x, y, cx, cy, 'arm') + `<circle class="offcurve big" cx="${r1(x)}" cy="${y}" r="7"/>` + text(x - 20, y - 2, name, 't strong', 'end') + text(x - 20, y + 18, how, 's', 'end');
  });
  const before = layerOf(font, 'n', LIGHT), after = registry.apply(before, EDIT).layer;
  const f = at(0.82, 706, 520), picked = new Set(['n7', 'n16']);
  art += line(660, 520, 1200, 520, 'baseline') + line(660, 110, 1200, 110);
  // One smooth curve runs through the node and on into the drawing.
  const m = mapped(after, f), to = m.paths[0].points.find((/** @type {any} */ p) => p.id === 'n16');
  art += path(`M${cx} ${cy}C${cx + 70} ${cy} ${to.x - 190} ${to.y} ${to.x} ${to.y}`, 'flow');
  art += path(layerToD(m), 'glyph') + path(d(before, f), 'ghost dash') + handleLines(m) + points(m, 1, picked);
  const mid = f(before.width / 2, 0)[0];
  art += `<rect class="node big" x="${cx - 11}" y="${cy - 11}" width="22" height="22"/>` + text(cx + 18, cy + 38, 'one registry', 't strong') + text(cx + 18, cy + 60, '{ op, args }', 'c');
  art += text(mid, 556, 'a new layer, an undo record, warnings', 's', 'middle');
  return svg(1200, 600, 'Six callers drawn as handles that all meet in one node, the registry. A curve leaves it and raises the arch of an n.', art);
}

/** The same edit as each caller spells it. */
function spellings() {
  const input = { steps: [{ ...EDIT, glyph: 'n' }], why: 'Raise the arch' };
  const tools = createModelTools(registry), problem = tools.checkInput('edit', input);
  if (problem) throw new Error(`about: the edit tool refuses the example: ${problem}`);
  const rows = [
    ['On the canvas', 'Select the two nodes at the top of the arch and drag them up 36 units.', false],
    ['In the shell', tools.cliLine('edit', input), true],
    ['By the agent', JSON.stringify({ name: 'edit', input }), true],
    ['In the registry', JSON.stringify(EDIT), true],
  ];
  return `<dl class="spellings">${rows.map(([who, what, code]) => `<div><dt>${who}</dt><dd>${code ? `<code>${esc(String(what))}</code>` : what}</dd></div>`).join('')}</dl>`;
}

const MARKS = {
  direct: '<svg class="mark" viewBox="0 0 20 20" aria-hidden="true"><rect class="node solid" x="5" y="5" width="10" height="10"/></svg>',
  propose: '<svg class="mark" viewBox="0 0 20 20" aria-hidden="true"><circle class="proposal" cx="10" cy="10" r="5.5"/></svg>',
  refuse: '<svg class="mark" viewBox="0 0 20 20" aria-hidden="true"><path class="no" d="M6 10H14"/></svg>',
};
const VERDICTS = { direct: 'runs', propose: 'proposes', refuse: 'refused' };
/** The caller policy, as the code holds it. */
function policy() {
  const who = { person: 'The designer', agent: 'The chat’s agent', shell: 'The shell', mcp: 'An MCP client', web: 'A web page', ci: 'A font’s CI run' };
  const columns = { read: 'Read', edit: 'Edit a few glyphs', large: 'Edit many', listed: 'Remove overlap', export: 'Export a font', unseen: 'Write over an unseen change' };
  if (Object.keys(columns).join() !== Object.keys(POLICY.person).join() || Object.keys(who).join() !== CALLER_KINDS.join()) throw new Error('about: the caller policy has other rows or columns than the plate names');
  return `<table><thead><tr><th scope="col">Caller</th>${Object.values(columns).map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${CALLER_KINDS.map((k) => `<tr><th scope="row">${who[k]}</th>${Object.keys(columns).map((c) => { const v = POLICY[k][/** @type {keyof typeof columns} */ (c)]; return `<td class="${v}">${MARKS[v]}<span>${VERDICTS[v]}</span></td>`; }).join('')}</tr>`).join('')}</tbody></table>`;
}

/** The two loops as the two contours of an o. */
function contours() {
  const layer = layerOf(font, 'o', BOLD), f = at(1.12, 264, 662), m = mapped(layer, f);
  const [outer, inner] = m.paths;
  let art = path(layerToD(m), 'glyph solid') + handleLines(m) + points(m, 1.5);
  const nodes = (/** @type {any} */ p) => p.points.filter((/** @type {any} */ q) => q.kind === 'node');
  // Which way each contour runs.
  const arrow = (/** @type {any} */ n, /** @type {number} */ way) => { const y = n.y - way * 30, x = n.x + way * 34; return path(`M${n.x - way * 34} ${y}H${x}M${x - way * 11} ${y - 7}L${x} ${y}L${x - way * 11} ${y + 7}`, 'way paper'); };
  const O = nodes(outer), I = nodes(inner);
  art += arrow(O[0], 1) + arrow(I[0], -1);
  const say = (/** @type {number} */ x, /** @type {number} */ y, /** @type {string} */ a, /** @type {string} */ b, anchor = 'middle') => text(x, y, a, 't strong', anchor) + text(x, y + 20, b, 's', anchor);
  art += say(O[0].x, O[0].y + 34, 'Ask', 'a request in the designer’s words') + say(O[1].x + 24, O[1].y - 4, 'Read', 'find, inspect, measure', 'start')
    + say(O[2].x, O[2].y - 40, 'Edit', 'one undo step, or a proposal') + say(O[3].x - 24, O[3].y - 4, 'Check', 'then answer, or go round again', 'end');
  art += say(I[0].x, I[0].y - 42, 'Brief', 'an issue') + say(I[1].x + 18, I[1].y - 4, 'Build', 'one branch', 'start') + say(I[2].x, I[2].y + 32, 'Check', 'tests and evals') + say(I[3].x - 18, I[3].y - 4, 'Review', 'by another', 'end');
  return svg(1200, 760, 'A bold o. Its outer contour is the agent’s loop in the editor: ask, read, edit, check. Its inner contour runs the other way and is how Stemma is built: brief, build, check, review.', art);
}

/** The tiers as vertical metrics: a folder imports from its own line or below. */
function tiers() {
  const says = [['foundation', 'the model, words and file syntax'], ['L0', 'operations, the only code that changes an outline'], ['L1', 'measures and selectors, which only read'], ['L2', 'treatments that stay live, and the kernel'], ['L3', 'work across the whole font'], ['io', 'opening, saving and exporting'], ['L4', 'the session, its tools and the agent'], ['ui', 'the canvas and the panes'], ['app', 'the outside doors and the sample font']];
  /** @type {Record<string, string[]>} */
  const folders = {};
  for (const name of readdirSync(join(root, 'src')).sort()) {
    const file = join(root, 'src', name, 'module.json');
    if (existsSync(file)) { const { id, layer } = JSON.parse(readFileSync(file, 'utf8')); (folders[layer] ??= []).push(id); }
  }
  // One line for each rank that the lint check holds imports to, bottom first; vendor/ shares the foundation's.
  const ranks = Object.entries(LAYER_RANK).reduce((/** @type {string[][]} */ out, [tier, rank]) => { (out[rank] ??= []).push(tier); return out; }, []);
  if (ranks.length !== says.length || says.some(([tier], i) => !ranks[i]?.includes(tier))) throw new Error('about: the ranks of the folders are not the ones the plate names');
  const order = says.map(([tier, what], i) => /** @type {[string, string, string[]]} */ ([tier, what, ranks[i].flatMap((t) => folders[t] ?? []).sort()]));
  const step = 66, bottom = 566, y = (/** @type {number} */ i) => bottom - i * step, base = y(1), s = (7 * step) / 750;
  const h = layerOf(drawn.font, 'h', BOLD), f = at(s, 158, base);
  let art = path(d(inkOutline(h).layer, f), 'glyph pale');
  order.forEach(([tier, what, has], i) => {
    art += line(0, y(i), 1200, y(i), i === 1 ? 'baseline' : 'metric') + text(0, y(i) - 10, tier, 't strong') + text(520, y(i) - 10, has.join('   '), 'c') + text(1200, y(i) - 10, what, 's', 'end');
  });
  art += line(132, y(8) + 6, 132, y(0) - 8, 'down') + path(`M125 ${y(0) - 20}L132 ${y(0) - 6}L139 ${y(0) - 20}`, 'way');
  return svg(1200, 580, `The folders of src on horizontal lines, with a bold h standing on the line of the operations. From the top: ${[...order].reverse().map(([tier, , has]) => `${tier}: ${has.join(', ')}`).join('; ')}.`, art);
}

/** The canvas pulled apart: one sheet per render layer. */
function sheets() {
  const n = layerOf(font, 'n', LIGHT), next = layerOf(font, 'o', LIGHT), prev = layerOf(font, 'v', LIGHT), after = registry.apply(n, EDIT).layer;
  const flat = (/** @type {number} */ i) => /** @type {Map2} */ ((x, y) => [r1(34 + i * 145.7 + 0.2 * x), r1(372 - 0.54 * y + 0.09 * x)]);
  const box = { x0: -170, x1: 730, y0: -90, y1: 640 };
  const frame = (/** @type {Map2} */ f) => `M${[[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]].map(([x, y]) => f(x, y).join(' ')).join('L')}Z`;
  const rule = (/** @type {Map2} */ f, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ x2, /** @type {number} */ y2, cls = 'metric') => line(...f(x1, y1), ...f(x2, y2), cls);
  const shift = (/** @type {Map2} */ f, /** @type {number} */ dx) => /** @type {Map2} */ ((x, y) => f(x + dx, y));
  const layers = /** @type {[string, (f: Map2) => string][]} */ ([
    // A sketch laid under the glyph to trace over.
    ['background', (f) => path(`M${[[-20, -30], [n.width + 20, -30], [n.width + 20, 560], [-20, 560]].map(([x, y]) => f(x, y).join(' ')).join('L')}Z`, 'ghost') + path(d(layerOf(font, 'n', BOLD), f), 'glyph near')],
    ['metrics', (f) => rule(f, box.x0, 0, box.x1, 0, 'baseline') + rule(f, box.x0, 500, box.x1, 500) + rule(f, 0, box.y0, 0, box.y1) + rule(f, n.width, box.y0, n.width, box.y1)],
    ['context', (f) => `<clipPath id="ctx"><path d="${frame(f)}"/></clipPath><g clip-path="url(#ctx)">${path(d(prev, shift(f, -prev.width)), 'glyph near')}${path(d(next, shift(f, n.width)), 'glyph near')}</g>`],
    ['outline', (f) => path(d(n, f), 'glyph')],
    ['handles', (f) => { const m = mapped(n, f); return handleLines(m); }],
    ['nodes', (f) => points(mapped(n, f), 0.8)],
    ['selection', (f) => mapped(n, f).paths[0].points.filter((/** @type {any} */ p) => EDIT.args.ids.includes(p.id)).map((/** @type {any} */ p) => point(p, p.x, p.y, 'node picked', 1.3)).join('')],
    ['agent', (f) => path(d(after, f), 'agent')],
  ]);
  const names = [...LAYERS, ...SCREEN];
  if (names.join() !== layers.map(([name]) => name).join()) throw new Error(`about: the canvas has the layers ${names.join(', ')}, and the plate draws others`);
  const art = layers.map(([name, draw], i) => { const f = flat(i), [x] = f(280, 0); return `<g>${path(frame(f), 'sheet')}${i > 3 ? path(d(n, f), 'ghost') : ''}${draw(f)}${text(x, 520, name, 't', 'middle')}</g>`; }).join('');
  return svg(1200, 530, 'The canvas as eight sheets of glass, one behind the other: a sketch to trace, metrics, neighbouring letters, the outline of an n, the lines to its handles, its nodes and handles, the selection, and the agent’s proposal.', art);
}

/** A frame's time as an advance width. */
function frame() {
  const X = 60, W = 1080, ms = W / (1000 / 60), top = 40, h = 74;
  const art = line(X, 14, X, 150) + line(X + W, 14, X + W, 150) + line(0, top + h, 1200, top + h, 'baseline') + `<rect class="ink" x="${X}" y="${top}" width="${r1(4 * ms)}" height="${h}"/>`
    + text(X + 10, 142, 'at most 4 ms: a frame of a drag on the test glyph of 500 nodes', 't') + text(X + W - 12, 142, '16.7 ms: one frame at 60 a second', 't', 'end') + text(X + 4 * ms + 16, top + h - 14, 'left for the browser', 's');
  return svg(1200, 160, 'One frame of 16.7 milliseconds drawn as an advance width, with a stem of 4 milliseconds in it.', art);
}

/** A real find, dealt out by the app's own job runner to four stand-ins for workers, which run the workers' own code. */
async function workers() {
  const asked = await runCommand(drawn, 'find "all / Bold >> corner[concave]"');
  const names = Object.keys(drawn.font.glyphs), selector = parseSelector('all / Bold >> corner[concave]');
  /** @type {string[][]} what each worker was sent, by glyph */
  const dealt = [];
  const pool = { size: 4, run: async (/** @type {any} */ task) => { dealt.push(task.layers.map((/** @type {any} */ l) => l.glyph)); return handleTask(task); } };
  const { results } = await runOverLayers(pool, drawn.font, names.map((g) => ({ glyph: g, master: BOLD, layer: layerOf(drawn.font, g, BOLD) })), { type: 'find', selector });
  const hits = new Map(results.map((/** @type {any} */ r) => [r.glyph, [...r.ids, ...r.junctions]]));
  const x = (/** @type {number} */ i) => 76 + i * 116, lanes = dealt.length, laneX = (/** @type {number} */ w) => 24 + w * 294;
  let art = text(0, 22, 'The page', 't strong'), total = 0;
  const cell = names.map((g, i) => { const l = inkOutline(layerOf(drawn.font, g, BOLD)).layer; art += path(d(l, at(0.11, x(i) - 0.055 * l.width, 128)), 'glyph solid'); return l; });
  art += line(0, 128, 1200, 128, 'baseline');
  names.forEach((g, i) => { const w = dealt.findIndex((list) => list.includes(g)), row = dealt[w].indexOf(g), tx = laneX(w) + 48 + row * 90; art += path(`M${x(i)} 140C${x(i)} 200 ${tx} 200 ${tx} 262`, 'arm'); });
  for (let w = 0; w < lanes; w++) {
    art += `<rect class="sheet" x="${laneX(w)}" y="262" width="270" height="214"/>` + text(laneX(w) + 14, 288, `Worker ${w + 1}`, 't strong');
    const mine = dealt[w].map((g) => ({ g, i: names.indexOf(g) }));
    let found = 0, pen = laneX(w) + 135 - 0.065 * mine.reduce((sum, { i }) => sum + cell[i].width, 0);
    mine.forEach(({ g, i }) => {
      const l = cell[i], f = at(0.13, pen, 430), ids = hits.get(g) ?? [];
      pen += 0.13 * l.width;
      found += ids.length;
      art += path(d(l, f), 'glyph');
      const by = new Map(l.paths.flatMap((/** @type {any} */ p) => p.points).map((/** @type {any} */ p) => [p.id, p]));
      art += ids.map((/** @type {string} */ id) => { const p = by.get(id), [px, py] = f(p.x, p.y); return `<circle class="hit" cx="${px}" cy="${py}" r="4.5"/>`; }).join('');
    });
    total += found;
    art += text(laneX(w) + 14, 460, `${found} ${found === 1 ? 'corner' : 'corners'}`, 's') + path(`M${laneX(w) + 135} 476C${laneX(w) + 135} 530 600 510 600 560`, 'arm');
  }
  if (total !== asked.count) throw new Error(`about: the plate counts ${total} inside corners and find ${asked.count}`);
  art += `<rect class="node big" x="589" y="560" width="22" height="22"/>` + text(600, 610, `${total} inside corners in ${names.length} glyphs`, 't strong', 'middle') + text(600, 630, 'ids and numbers come back, never a drawing', 's', 'middle');
  return svg(1200, 646, `Ten bold letters on the page are dealt out to four workers. Each marks the inside corners it finds, and the answers meet again in one node: ${total} corners.`, art);
}

/** What travels to a worker: the first numbers of the n, as they are sent. */
function buffer() {
  const { data } = encodeLayers([{ glyph: 'n', master: LIGHT, layer: layerOf(font, 'n', LIGHT) }]);
  const [n] = data, row = (/** @type {string} */ name, /** @type {ArrayLike<any>} */ list, /** @type {number} */ take) => `<div><dt>${name}</dt><dd><code>${esc([...Array.from(list).slice(0, take)].join('  '))}  …</code></dd></div>`;
  return `<dl class="spellings">${row('ids', n.ids, 9)}${row('coords, Float64Array', n.coords, 18)}${row('kinds, Uint8Array', n.kinds, 18)}</dl>`;
}

/** Three overlapping strokes, their crossings, and the one outline they make. */
function union() {
  const k = layerOf(drawn.font, 'k', BOLD), ink = inkOutline(k), s = 0.56;
  const f = at(s, 60, 450), g = at(s, 560, 450);
  const crossings = ink.layer.paths.flatMap((/** @type {any} */ p) => p.points).filter((/** @type {any} */ p) => ink.source.get(p.id)?.junction);
  let art = line(0, 450, 1200, 450, 'baseline');
  art += k.paths.map((/** @type {any} */ p) => path(pathToD(mapped({ paths: [p] }, f).paths[0]), 'glyph lap')).join('');
  const raw = mapped(k, f);
  art += points(raw, 0.9);
  const m = mapped(ink.layer, g);
  art += path(layerToD(m), 'glyph') + handleLines(m) + m.paths.flatMap((/** @type {any} */ p) => p.points).map((/** @type {any} */ p) => point(p, p.x, p.y, ink.source.get(p.id)?.junction ? 'node picked' : 'node', 0.9)).join('');
  const rows = crossings.map((/** @type {any} */ p) => { const j = ink.source.get(p.id).junction; return [p.id, `${j.a} at ${Math.round(j.ta * 100)}%, ${j.b} at ${Math.round(j.tb * 100)}%`]; });
  art += text(88, 486, `${k.paths.length} strokes, drawn over each other`, 't') + text(588, 486, 'one outline', 't') + text(920, 84, 'Each new node knows its source', 't strong');
  rows.forEach((/** @type {string[]} */ [id, from], /** @type {number} */ i) => { art += text(920, 114 + i * 24, id, 'c small') + text(992, 114 + i * 24, from, 'c small'); });
  return svg(1200, 500, `A bold k drawn as ${k.paths.length} overlapping strokes, and beside it the single outline they make. The ${crossings.length} new nodes are listed with the two segments each came from.`, art);
}

/** The benchmark of 16 December 2026 in docs/design/bezier-editor-spec.md, as horizontal stems: two runs of each. */
function benchmark() {
  const rows = /** @type {[string, string, number[][], number[]][]} */ ([
    ['JavaScript', 'what Stemma runs', [[111], [95]], [111, 95]],
    ['Skia, PathKit', 'WebAssembly, 317 KB', [[19, 9, 62], [19, 9, 56]], [92, 87]],
    ['Skia, CanvasKit', 'WebAssembly, 7.1 MB', [[16, 9, 57], [17, 10, 65]], [81, 92]],
  ]);
  const X = 230, ms = 7.6;
  let art = [0, 50, 100].map((v) => line(X + v * ms, 34, X + v * ms, 312) + text(X + v * ms, 24, v ? String(v) : '0 ms', 's', 'middle')).join('');
  rows.forEach(([name, what, runs, whole], i) => {
    const y = 52 + i * 92;
    art += text(0, y + 20, name, 't strong') + text(0, y + 40, what, 's');
    runs.forEach((run, k) => {
      let x = X;
      run.forEach((v, j) => { art += `<rect class="${run.length === 1 ? 'ink' : ['wasm', 'mid', 'back'][j]}" x="${r1(x)}" y="${y + k * 28}" width="${r1(v * ms)}" height="22"/>`; x += v * ms; });
      art += text(x + 10, y + k * 28 + 16, String(whole[k]), 't');
      if (!k && i === 1) art += text(X, y - 8, 'merging', 's') + text(X + 19 * ms, y - 8, 'handover', 's') + text(X + 28 * ms, y - 8, 'finding each node’s source again', 's halo');
    });
  });
  return svg(1200, 316, 'Time to merge 400 layers, two runs each. JavaScript: 111 and 95 milliseconds. PathKit: 92 and 87. CanvasKit: 81 and 92, most of it spent finding each node’s source again.', art);
}

/** The drawings by name. @type {Record<string, () => string | Promise<string>>} */
export const plates = { hero, kernel, spellings, policy, contours, tiers, sheets, frame, workers, buffer, union, benchmark };

/** The page with every plate written in. @param {string} page */
export async function fill(page) {
  let out = page;
  for (const [name, draw] of Object.entries(plates)) {
    const [open, close] = [`<!-- plate:${name} -->`, `<!-- /plate:${name} -->`], a = out.indexOf(open), b = out.indexOf(close);
    if (a < 0 || b < a) throw new Error(`about.html has no place for the plate ${name}: put ${open} and ${close} in it`);
    out = `${out.slice(0, a + open.length)}\n${await draw()}\n${out.slice(b)}`;
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const file = join(root, 'about.html'), now = readFileSync(file, 'utf8'), next = await fill(now);
  if (process.argv.includes('--check')) { if (now !== next) { console.error('stale about.html: run node scripts/build-about.mjs'); process.exit(1); } console.log('about.html: every plate is current'); }
  else if (now !== next) { writeFileSync(file, next); console.log('about.html: plates written'); }
  else console.log('about.html: every plate is current');
}
