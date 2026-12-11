// One SVG document draws the editor. The model is rendered into it on every
// change and SVG is never read back. Render layers, bottom to top:
//
//   #metrics     font units  baseline, x-height, cap height, ascender, descender, sidebearings
//   #context     font units  neighbouring glyphs in the line
//   #outline     font units  the active layer, one <path> per contour, fill-rule nonzero;
//                            with live treatments, the treated outline filled under the source line
//   #handles     screen      node-to-handle lines, handle triangle while dragging
//   #nodes       screen      node glyphs by type, start arrows
//   #selection   screen      selected points, find highlights, marquee
//   #agent       mixed       proposal ghost outline (dashed) and moved-point markers
//
// Colours come from CSS custom properties, so themes need no re-render.
// Node shapes differ by type as well as colour.

import { pathToD } from '../core/svgpath.js';
import { segmentsOf, segmentCubic } from '../core/model.js';
import { sub, norm, lineIntersection } from '../core/geometry.js';
import { activeHandles } from './hittest.js';

const NS = 'http://www.w3.org/2000/svg';
const LAYERS = ['metrics', 'context', 'outline'];
const SCREEN = ['handles', 'nodes', 'selection', 'agent'];

export function createStage(svg) {
  svg.innerHTML = '';
  const fontSpace = document.createElementNS(NS, 'g');
  fontSpace.setAttribute('id', 'font-space');
  svg.appendChild(fontSpace);
  const groups = {};
  for (const id of LAYERS) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('id', id);
    fontSpace.appendChild(g);
    groups[id] = g;
  }
  for (const id of SCREEN) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('id', id);
    g.setAttribute('pointer-events', 'none');
    svg.appendChild(g);
    groups[id] = g;
  }
  fontSpace.setAttribute('pointer-events', 'none');
  const input = document.createElementNS(NS, 'rect');
  input.setAttribute('id', 'input');
  input.setAttribute('width', '100%');
  input.setAttribute('height', '100%');
  input.setAttribute('fill', 'transparent');
  svg.appendChild(input);
  return { svg, fontSpace, groups, input };
}

const f1 = (n) => Math.round(n * 10) / 10;

function nodeGlyph(p, s, cls) {
  const x = f1(s.x), y = f1(s.y);
  switch (p.nodeType) {
    case 'smooth':
      return `<circle class="${cls} smooth" cx="${x}" cy="${y}" r="3.6"/>`;
    case 'tangent':
      return `<circle class="${cls} tangent" cx="${x}" cy="${y}" r="3.6"/><path class="${cls} tangent-half" d="M${x - 3.6} ${y}A3.6 3.6 0 0 0 ${x + 3.6} ${y}Z"/>`;
    case 'g2': {
      const r = 5, q = 1.8;
      return `<path class="${cls} g2" d="M${x} ${y - r}L${x + q} ${y - q}L${x + r} ${y}L${x + q} ${y + q}L${x} ${y + r}L${x - q} ${y + q}L${x - r} ${y}L${x - q} ${y - q}Z"/>`;
    }
    default:
      return `<rect class="${cls} corner" x="${x - 3.5}" y="${y - 3.5}" width="7" height="7"/>`;
  }
}

/**
 * Render one frame.
 * st: { view, layer, live: treated layer|null, metrics, selection:Set, agentSelection, highlight:Set, ghost: layer|null,
 *       ghostMoved:Set, context: [{ layer, offset }], drag: { segment points for the triangle } | null,
 *       marquee: { a, b } | null, width }
 */
export function renderFrame(stage, st) {
  const t0 = performance.now();
  const { view, layer } = st;
  stage.fontSpace.setAttribute('transform', view.matrix);
  const g = stage.groups;

  // #metrics and #context change only with the glyph, master or width, not during a drag.
  const m = st.metrics ?? {};
  const w = layer.width;
  const staticKey = `${w}|${JSON.stringify(m)}|${(st.context ?? []).map((c) => c.offset).join()}|${st.contextKey ?? ''}`;
  if (stage.staticKey !== staticKey) {
    stage.staticKey = staticKey;
    const lines = [['baseline', m.baseline ?? 0], ['x-height', m.xHeight], ['cap height', m.capHeight], ['ascender', m.ascender], ['descender', m.descender]]
      .filter(([, y]) => y != null);
    g.metrics.innerHTML =
      lines.map(([name, y]) => `<line class="metric${name === 'baseline' ? ' baseline' : ''}" x1="-2000" x2="${w + 2000}" y1="${y}" y2="${y}" vector-effect="non-scaling-stroke"><title>${name}</title></line>`).join('') +
      `<line class="sidebearing" x1="0" x2="0" y1="${m.descender ?? -250}" y2="${m.ascender ?? 750}" vector-effect="non-scaling-stroke"/>` +
      `<line class="sidebearing" x1="${w}" x2="${w}" y1="${m.descender ?? -250}" y2="${m.ascender ?? 750}" vector-effect="non-scaling-stroke"/>`;

    // #context
    g.context.innerHTML = (st.context ?? [])
      .map(({ layer: l, offset }) => `<path class="context" transform="translate(${offset} 0)" d="${l.paths.map(pathToD).join('')}"/>`).join('');
  }

  // #outline: with live treatments, the treated outline is filled and the
  // editable source outline is drawn over it as a thin line.
  const live = st.live && st.live !== layer ? st.live : null;
  g.outline.innerHTML = live
    ? live.paths.map((p) => `<path class="outline live${p.closed ? '' : ' open'}" fill-rule="nonzero" vector-effect="non-scaling-stroke" d="${pathToD(p)}"/>`).join('') +
      layer.paths.map((p) => `<path class="outline source" data-path="${p.id}" vector-effect="non-scaling-stroke" d="${pathToD(p)}"/>`).join('')
    : layer.paths.map((p) => `<path class="outline${p.closed ? '' : ' open'}" data-path="${p.id}" fill-rule="nonzero" vector-effect="non-scaling-stroke" d="${pathToD(p)}"/>`).join('');

  // #handles and #nodes
  const sel = st.selection ?? new Set();
  const active = activeHandles(layer, sel);
  const hl = [], nl = [];
  for (const path of layer.paths) {
    const P = path.points;
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const [p0, a, b, p3] = segmentCubic(path, seg);
      for (const [n, h] of [[p0, a], [p3, b]]) {
        const s1 = view.toScreen(n.x, n.y), s2 = view.toScreen(h.x, h.y);
        hl.push(`<line class="handle-line${active.has(h.id) ? '' : ' faint'}" x1="${f1(s1.x)}" y1="${f1(s1.y)}" x2="${f1(s2.x)}" y2="${f1(s2.y)}"/>`);
      }
    }
    P.forEach((p, i) => {
      const s = view.toScreen(p.x, p.y);
      const selCls = sel.has(p.id) ? (st.agentSelection ? ' selected agent' : ' selected') : '';
      if (p.kind === 'handle') {
        nl.push(`<circle class="handle${active.has(p.id) ? '' : ' faint'}${selCls}" cx="${f1(s.x)}" cy="${f1(s.y)}" r="2.8"/>`);
      } else {
        nl.push(nodeGlyph(p, s, `node${selCls}`));
        if (i === 0 && path.closed) nl.push(startArrow(path, view));
      }
    });
  }
  // Handle triangle while dragging a handle: warning colour when a handle leaves it.
  if (st.drag?.triangle) {
    const [p0, a, b, p3] = st.drag.triangle;
    const hit = lineIntersection(p0, sub(a, p0), p3, sub(b, p3));
    if (hit && hit.s > 0 && hit.u > 0) {
      const pts = [p0, hit.point, p3].map((p) => view.toScreen(p.x, p.y));
      const bad = hit.s < 1 || hit.u < 1;
      hl.push(`<path class="triangle${bad ? ' warn' : ''}" d="M${pts.map((p) => `${f1(p.x)} ${f1(p.y)}`).join('L')}Z"/>`);
    }
  }
  g.handles.innerHTML = hl.join('');
  g.nodes.innerHTML = nl.join('');

  // #selection: find highlights and the marquee
  const sl = [];
  if (st.highlight?.size) {
    for (const path of layer.paths) for (const p of path.points) {
      if (!st.highlight.has(p.id)) continue;
      const s = view.toScreen(p.x, p.y);
      sl.push(`<circle class="highlight" cx="${f1(s.x)}" cy="${f1(s.y)}" r="10"/>`);
    }
  }
  if (st.marquee) {
    const a = view.toScreen(st.marquee.a.x, st.marquee.a.y), b = view.toScreen(st.marquee.b.x, st.marquee.b.y);
    sl.push(`<rect class="marquee" x="${f1(Math.min(a.x, b.x))}" y="${f1(Math.min(a.y, b.y))}" width="${f1(Math.abs(a.x - b.x))}" height="${f1(Math.abs(a.y - b.y))}"/>`);
  }
  g.selection.innerHTML = sl.join('');

  // #agent: proposal ghost and moved points
  const al = [];
  if (st.ghost) {
    al.push(`<path class="ghost" transform="${view.matrix}" vector-effect="non-scaling-stroke" d="${st.ghost.paths.map(pathToD).join('')}"/>`);
    for (const path of st.ghost.paths) for (const p of path.points) {
      if (!st.ghostMoved?.has(p.id)) continue;
      const s = view.toScreen(p.x, p.y);
      al.push(`<circle class="ghost-point" cx="${f1(s.x)}" cy="${f1(s.y)}" r="4"/>`);
    }
  }
  g.agent.innerHTML = al.join('');
  return performance.now() - t0;
}

function startArrow(path, view) {
  const segs = segmentsOf(path);
  const first = segs.find((s) => s.start === 0);
  if (!first) return '';
  const c = segmentCubic(path, first);
  const d = norm(sub(c[1].x === c[0].x && c[1].y === c[0].y ? c[3] : c[1], c[0]));
  const s = view.toScreen(c[0].x, c[0].y);
  const dx = d.x, dy = -d.y; // screen y is down
  const tip = { x: s.x + dx * 16, y: s.y + dy * 16 };
  const l = { x: s.x + dx * 9 - dy * 4, y: s.y + dy * 9 + dx * 4 };
  const r = { x: s.x + dx * 9 + dy * 4, y: s.y + dy * 9 - dx * 4 };
  return `<path class="start-arrow" d="M${f1(l.x)} ${f1(l.y)}L${f1(tip.x)} ${f1(tip.y)}L${f1(r.x)} ${f1(r.y)}"/>`;
}

/** Ids whose position differs between two layers (for ghost markers). */
export function movedIds(before, after) {
  const pos = new Map();
  for (const path of before.paths) for (const p of path.points) pos.set(p.id, p);
  const out = new Set();
  for (const path of after.paths) for (const p of path.points) {
    const q = pos.get(p.id);
    if (!q || Math.abs(q.x - p.x) > 0.01 || Math.abs(q.y - p.y) > 0.01) out.add(p.id);
  }
  return out;
}
