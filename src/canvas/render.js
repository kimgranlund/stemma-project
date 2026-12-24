// One SVG document draws the editor. The model is rendered into it on every
// change and SVG is never read back. Each frame writes only the elements
// whose attributes changed (see keyed.js). Render layers, bottom to top:
//
//   #background  font units  the layer's background image to trace over (src/core/backgroundImage.js), faded
//   #metrics     font units  baseline, x-height, cap height, ascender, descender, sidebearings, overshoot zone bands
//   #context     font units  neighbouring glyphs in the line
//   #outline     font units  the active layer: one compound <path> fills every closed contour (nonzero, so a
//                            wrong direction shows), one stroke <path> per contour; with live treatments,
//                            the treated outline filled under the source line
//   #handles     screen*     node-to-handle lines, handle triangle while dragging
//   #nodes       screen*     node glyphs by type, start arrows
//   #selection   screen*     selected points, find highlights, marquee, treatment targets (cuts), anchors, tool overlays,
//                            nodes inside (dot) or outside (ring) an overshoot zone
//   #agent       screen*     proposal ghost outline (dashed) and moved-point markers
//
// * Screen layers draw at zoom scale under one translate(tx ty) for the pan.
//
// Colours come from CSS custom properties, so themes need no re-render.
// Node shapes differ by type as well as colour.

import { pathToD } from '../core/svgpath.js';
import { segmentsOf, segmentCubic } from '../core/model.js';
import { sub, norm, lineIntersection } from '../core/geometry.js';
import { activeHandles } from './hittest.js';
import { createKeyed } from './keyed.js';
import { escapeHtml } from '../core/html.js';
import { overlayMarkup } from './overlay.js';
import { guideToSVG } from './inspectGuides.js';
import { zoneHits, zonesOf } from '../core/checks.js';

const NS = 'http://www.w3.org/2000/svg';
export const LAYERS = ['background', 'metrics', 'context', 'outline'];
export const SCREEN = ['handles', 'nodes', 'selection', 'agent'];

/**
 * Build the stage's groups in an empty SVG. idPrefix keeps ids unique when the page holds a
 * second stage (the split half's, docs/design/screen-layout.md): the main stage keeps the bare
 * ids, and every group also carries data-layer, which the stylesheet styles by.
 * @param {SVGSVGElement} svg @param {{ idPrefix?: string }} [opts]
 */
export function createStage(svg, { idPrefix = '' } = {}) {
  svg.innerHTML = '';
  const fontSpace = document.createElementNS(NS, 'g');
  fontSpace.setAttribute('id', `${idPrefix}font-space`);
  svg.appendChild(fontSpace);
  const groups = {};
  for (const id of LAYERS) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('id', `${idPrefix}${id}`);
    g.dataset.layer = id;
    fontSpace.appendChild(g);
    groups[id] = g;
  }
  for (const id of SCREEN) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('id', `${idPrefix}${id}`);
    g.dataset.layer = id;
    g.setAttribute('pointer-events', 'none');
    svg.appendChild(g);
    groups[id] = g;
  }
  fontSpace.setAttribute('pointer-events', 'none');
  const input = document.createElementNS(NS, 'rect');
  input.setAttribute('id', `${idPrefix}input`);
  input.dataset.layer = 'input';
  input.setAttribute('width', '100%');
  input.setAttribute('height', '100%');
  input.setAttribute('fill', 'transparent');
  svg.appendChild(input);
  // The fill (the treated outline when treatments are live) has its own group, first in #outline,
  // so it always paints under the strokes.
  const liveGroup = document.createElementNS(NS, 'g');
  groups.outline.appendChild(liveGroup);
  const keyed = { live: createKeyed(liveGroup), outline: createKeyed(groups.outline), handles: createKeyed(groups.handles), nodes: createKeyed(groups.nodes) };
  return { svg, fontSpace, groups, input, keyed, cache: {}, writes: 0 };
}

const f1 = (n) => Math.round(n * 10) / 10;

/** Write a node glyph by type into the keyed #nodes pool. Shapes differ by type as well as colour. */
function nodeGlyph(K, p, s, cls) {
  const x = f1(s.x), y = f1(s.y);
  switch (p.nodeType) {
    case 'smooth':
    case 'tangent': {
      const r = K.get(p.id, 'circle');
      K.set(r, 'class', `${cls} ${p.nodeType}`);
      K.set(r, 'cx', x); K.set(r, 'cy', y); K.set(r, 'r', 3.6);
      if (p.nodeType === 'tangent') {
        const h = K.get(p.id + ':half', 'path');
        K.set(h, 'class', `${cls} tangent-half`);
        K.set(h, 'd', `M${f1(x - 3.6)} ${y}A3.6 3.6 0 0 0 ${f1(x + 3.6)} ${y}Z`);
      }
      return;
    }
    case 'g2': {
      const r = 5, q = 1.8;
      const e = K.get(p.id, 'path');
      K.set(e, 'class', `${cls} g2`);
      K.set(e, 'd', `M${x} ${f1(y - r)}L${f1(x + q)} ${f1(y - q)}L${f1(x + r)} ${y}L${f1(x + q)} ${f1(y + q)}L${x} ${f1(y + r)}L${f1(x - q)} ${f1(y + q)}L${f1(x - r)} ${y}L${f1(x - q)} ${f1(y - q)}Z`);
      return;
    }
    default: {
      const e = K.get(p.id, 'rect');
      K.set(e, 'class', `${cls} corner`);
      K.set(e, 'x', f1(x - 3.5)); K.set(e, 'y', f1(y - 3.5)); K.set(e, 'width', 7); K.set(e, 'height', 7);
    }
  }
}

/** The keyed #nodes elements one point draws, as [key, tag]. */
function keysOf(p) {
  if (p.kind === 'handle') return [[p.id, 'circle']];
  if (p.nodeType === 'smooth') return [[p.id, 'circle']];
  if (p.nodeType === 'tangent') return [[p.id, 'circle'], [p.id + ':half', 'path']];
  if (p.nodeType === 'g2') return [[p.id, 'path']];
  return [[p.id, 'rect']];
}

/** Set innerHTML only when the markup changed. */
function setHTML(stage, id, html) {
  if (stage.cache[id] === html) return;
  stage.cache[id] = html;
  stage.groups[id].innerHTML = html;
  stage.writes++;
}

/**
 * Render one frame. Only elements whose attributes changed are written:
 * #outline, #handles and #nodes keep one element per path, handle line or
 * point, keyed by id, and the other layers are rewritten only when their
 * markup changes.
 *
 * Screen layers draw in zoom-scaled coordinates under one translate(tx ty),
 * so a pan rewrites four transforms and nothing else.
 *
 * st: { view, layer, live: treated layer|null, metrics, selection:Set, agentSelection, highlight:Set, ghost: layer|null, notes: [{ question, n, x, y }] (numbered marks),
 *       ghostMoved: [{ x, y }] (markers), context: [{ layer, offset }], drag: { segment points for the triangle } | null,
 *       marquee: { a, b } | { poly } | null, overlay: tool overlay items (overlay.js) | null, width, anchors: false hides the layer's anchors,
 *       zones: the master in view ({ zones, metrics }) to draw its overshoot zones and mark nodes against them | null,
 *       guides: the Masters scene inspector's guides (inspectGuides.js), drawn with #context, never hit,
 *       background: the layer's background image to trace over (backgroundMarkup) | null }
 * Returns the time spent in ms; stage.writes holds the DOM writes of the frame.
 */
export function renderFrame(stage, st) {
  const t0 = performance.now();
  const { view, layer } = st;
  const g = stage.groups;
  stage.writes = 0;
  const z = view.zoom;
  // Model point to screen offset from the pan origin.
  const local = (x, y) => ({ x: x * z, y: -y * z });

  const matrix = view.matrix;
  if (stage.cache.matrix !== matrix) {
    stage.cache.matrix = matrix;
    stage.fontSpace.setAttribute('transform', matrix);
    const pan = `translate(${view.tx} ${view.ty})`;
    for (const id of SCREEN) g[id].setAttribute('transform', pan);
    stage.writes += 1 + SCREEN.length;
  }

  // #background: written only when the image or its placement changes.
  setHTML(stage, 'background', backgroundMarkup(st.background));

  // #metrics and #context change only with the glyph, master or width, not during a drag.
  const m = st.metrics ?? {};
  const w = layer.width;
  // Labels and linked marks (the Masters scene) keep their screen size, so they redraw with the zoom.
  const sized = (st.labels?.length || st.marks?.length || st.guides?.length) ? `|${z}` : '';
  const span = st.span ?? [-2000, w + 2000];
  const zoneBands = st.zones ? zonesOf(st.zones) : [];
  const staticKey = `${w}|${JSON.stringify(m)}|${JSON.stringify(zoneBands)}|${(st.context ?? []).map((c) => c.offset).join()}|${st.contextKey ?? ''}|${span}${sized}`;
  if (stage.staticKey !== staticKey) {
    stage.staticKey = staticKey;
    const lines = [['baseline', m.baseline ?? 0], ['x-height', m.xHeight], ['cap height', m.capHeight], ['ascender', m.ascender], ['descender', m.descender]]
      .filter(([, y]) => y != null);
    g.metrics.innerHTML =
      // Zone bands first, so the metric lines draw over them.
      zoneBands.map((b) => `<rect class="zone-band" x="${span[0]}" width="${span[1] - span[0]}" y="${Math.min(b.line, b.line + b.zone)}" height="${Math.abs(b.zone)}"><title>${b.metric} zone, ${b.zone > 0 ? '+' : ''}${b.zone}</title></rect>`).join('') +
      lines.map(([name, y]) => `<line class="metric${name === 'baseline' ? ' baseline' : ''}" x1="${span[0]}" x2="${span[1]}" y1="${y}" y2="${y}" vector-effect="non-scaling-stroke"><title>${name}</title></line>`).join('') +
      `<line class="sidebearing" x1="0" x2="0" y1="${m.descender ?? -250}" y2="${m.ascender ?? 750}" vector-effect="non-scaling-stroke"/>` +
      `<line class="sidebearing" x1="${w}" x2="${w}" y1="${m.descender ?? -250}" y2="${m.ascender ?? 750}" vector-effect="non-scaling-stroke"/>`;

    // #context
    // Each entry: { layer, offset, dy?, cls? }. cls "solid" draws a glyph of the text line at full ink; "cloud" a mark on a selected anchor.
    const px = (n) => f1(n / z);
    g.context.innerHTML = (st.context ?? [])
      .map(({ layer: l, offset, dy, cls }) => `<path class="context${cls ? ` ${cls}` : ''}" transform="translate(${offset} ${dy ?? 0})" d="${l.paths.map(pathToD).join('')}"/>`).join('') +
      // Linked marks: the selected points' twins in the other masters, as rings of a constant screen size.
      (st.marks ?? []).map((k) => `<circle class="linked-mark" cx="${f1(k.x)}" cy="${f1(k.y)}" r="${px(5)}" vector-effect="non-scaling-stroke"/>`).join('') +
      // Labels under the baseline (the Masters scene's master names), flipped upright.
      (st.labels ?? []).map((t) => `<text class="scene-label${t.active ? ' active' : ''}" transform="translate(${f1(t.x)} ${f1(t.y)}) scale(${(1 / z).toFixed(4)} ${(-1 / z).toFixed(4)})" text-anchor="middle">${escapeHtml(t.text)}</text>`).join('') +
      // The Masters scene's inspector (#65): first nodes, direction, order, segment types, displaced landmarks.
      (st.guides?.length ? `<g class="insp-guides">${st.guides.map((gd) => guideToSVG(gd, z, escapeHtml)).join('')}</g>` : '');
    stage.writes += 2;
  }

  // #outline: strokes are one <path> per contour, keyed by path id. With live
  // treatments, the treated outline is filled and the editable source outline is
  // drawn over it as a thin line.
  const live = st.live && st.live !== layer ? st.live : null;
  // Shared by every stage: two editing halves draw the same path objects, so each d is built once a frame.
  const dOf = (stage.dOf ??= sharedPathData);
  // The fill is one compound path of every closed contour, nonzero, so a contour
  // running the wrong way shows (no hole where a counter should be) and an
  // unfinished open path never fills. Strokes stay one element per contour.
  stage.writes += drawOutline(stage.keyed.live, stage.keyed.outline, layer, live, dOf, { selection: st.selection, highlight: st.highlight });

  // #handles and #nodes, keyed by point id.
  const KH = stage.keyed.handles, KN = stage.keyed.nodes;
  const sel = st.selection ?? new Set();
  // A pan or a panel update with the same layer, selection and zoom changes no
  // point: leave #handles and #nodes as they are. The selection Set is replaced,
  // never mutated, when it changes.
  const pointsKey = [layer, sel, sel.size, z, st.agentSelection, st.drag?.triangle];
  const samePoints = stage.pointsKey?.every((v, i) => v === pointsKey[i]);
  stage.pointsKey = pointsKey;
  if (!samePoints) {
    KH.begin(); KN.begin();
    const active = activeHandles(layer, sel);
    for (const path of layer.paths) {
      const P = path.points;
      for (const seg of segmentsOf(path)) {
        if (seg.type !== 'cubic') continue;
        for (let k = 0; k < 2; k++) {
          const n = P[k === 0 ? seg.start : seg.end], h = P[seg.handles[k]];
          const r = KH.get(`${n.id}>${h.id}`, 'line');
          const cls = active.has(h.id) ? 'handle-line' : 'handle-line faint';
          // Most points do not move in a drag frame: skip the formatting when nothing changed.
          if (r.m && r.m.z === z && r.m.cls === cls && r.m.x1 === n.x && r.m.y1 === n.y && r.m.x2 === h.x && r.m.y2 === h.y) continue;
          r.m = { z, cls, x1: n.x, y1: n.y, x2: h.x, y2: h.y };
          const s1 = local(n.x, n.y), s2 = local(h.x, h.y);
          KH.set(r, 'class', cls);
          KH.set(r, 'x1', f1(s1.x)); KH.set(r, 'y1', f1(s1.y));
          KH.set(r, 'x2', f1(s2.x)); KH.set(r, 'y2', f1(s2.y));
        }
      }
      const memo = (stage.pointMemo ??= new Map());
      for (let i = 0; i < P.length; i++) {
        const p = P[i];
        const selCls = sel.has(p.id) ? (st.agentSelection ? ' selected agent' : ' selected') : '';
        const act = p.kind === 'handle' && active.has(p.id);
        // Unchanged since the last frame: keep its elements and skip the formatting.
        const last = memo.get(p.id);
        const start = i === 0 && path.closed && p.kind === 'node';
        if (last && !start && last.z === z && last.x === p.x && last.y === p.y && last.kind === p.kind && last.type === p.nodeType && last.sel === selCls && last.act === act
          && last.keys.every(([k, tag]) => KN.keep(k, tag))) continue;
        const s = local(p.x, p.y);
        memo.set(p.id, { z, x: p.x, y: p.y, kind: p.kind, type: p.nodeType, sel: selCls, act, keys: keysOf(p) });
        if (p.kind === 'handle') {
          const r = KN.get(p.id, 'circle');
          KN.set(r, 'class', `handle${active.has(p.id) ? '' : ' faint'}${selCls}`);
          KN.set(r, 'cx', f1(s.x)); KN.set(r, 'cy', f1(s.y)); KN.set(r, 'r', 2.8);
        } else {
          nodeGlyph(KN, p, s, `node${selCls}`);
          if (i === 0 && path.closed) {
            const d = startArrow(path, local);
            if (d) {
              const r = KN.get(path.id + ':start', 'path');
              KN.set(r, 'class', 'start-arrow');
              KN.set(r, 'd', d);
            }
          }
        }
      }
    }
    // Handle triangle while dragging a handle: warning colour when a handle leaves it.
    if (st.drag?.triangle) {
      const [p0, a, b, p3] = st.drag.triangle;
      const hit = lineIntersection(p0, sub(a, p0), p3, sub(b, p3));
      if (hit && hit.s > 0 && hit.u > 0) {
        const pts = [p0, hit.point, p3].map((p) => local(p.x, p.y));
        const bad = hit.s < 1 || hit.u < 1;
        const r = KH.get(':triangle', 'path');
        KH.set(r, 'class', bad ? 'triangle warn' : 'triangle');
        KH.set(r, 'd', `M${pts.map((p) => `${f1(p.x)} ${f1(p.y)}`).join('L')}Z`);
      }
    }
    stage.writes += KH.end() + KN.end();
  }

  // #selection: find highlights and the marquee
  const sl = [];
  if (st.highlight?.size) {
    for (const path of layer.paths) for (const p of path.points) {
      if (!st.highlight.has(p.id)) continue;
      const s = local(p.x, p.y);
      sl.push(`<circle class="highlight" cx="${f1(s.x)}" cy="${f1(s.y)}" r="10"/>`);
    }
  }
  // Treatment editing mode: eligible targets as rings, placed treatments as dots, the pick ringed twice.
  if (st.cuts) {
    // By target, not position: a pick made in the Cuts pane carries rounded coordinates.
    const picked = new Set((st.cuts.pick?.hit ? [st.cuts.pick.hit] : st.cuts.pick?.ambiguous ?? []).map((c) => JSON.stringify(c.target)));
    for (const t of st.cuts.targets) {
      if (t.x == null) continue;
      const s = local(t.x, t.y);
      const cls = `cut${t.placed.length ? ' placed' : ''}${picked.has(JSON.stringify(t.target)) ? (st.cuts.pick?.ambiguous ? ' ambiguous' : ' picked') : ''}`;
      sl.push(`<circle class="${cls}" cx="${f1(s.x)}" cy="${f1(s.y)}" r="7"/>`);
    }
  }
  // The active tool's overlay: the Pen's draft, the Measure tool's slice.
  if (st.overlay?.length) sl.push(overlayMarkup(st.overlay, local));
  if (st.marquee?.poly) {
    // The Lasso's outline, closed back to where it started.
    sl.push(`<polygon class="marquee" points="${st.marquee.poly.map((q) => { const v = local(q.x, q.y); return `${f1(v.x)},${f1(v.y)}`; }).join(' ')}"/>`);
  } else if (st.marquee) {
    const a = local(st.marquee.a.x, st.marquee.a.y), b = local(st.marquee.b.x, st.marquee.b.y);
    sl.push(`<rect class="marquee" x="${f1(Math.min(a.x, b.x))}" y="${f1(Math.min(a.y, b.y))}" width="${f1(Math.abs(a.x - b.x))}" height="${f1(Math.abs(a.y - b.y))}"/>`);
  }
  // Overshoot zones: a dot on a node inside a zone, a ring on one just outside it; a node on the line has no mark.
  // The hits are worked out once per layer and master, not per frame.
  if (!st.zones) stage.zoneCache = null;
  else {
    const zc = stage.zoneCache;
    const hits = zc && zc.layer === layer && zc.master === st.zones ? zc.hits : zoneMarks(layer, st.zones);
    stage.zoneCache = { layer, master: st.zones, hits };
    for (const h of hits) {
      const p = local(h.x, h.y);
      sl.push(h.place === 'outside'
        ? `<circle class="zone-miss" cx="${f1(p.x)}" cy="${f1(p.y)}" r="9"><title>${h.id} is ${h.off} ${(h.y - h.line) * Math.sign(h.zone) > 0 ? 'past the edge of' : 'on the other side of the line from'} the ${h.metric} zone</title></circle>`
        : `<circle class="zone-in" cx="${f1(p.x)}" cy="${f1(p.y)}" r="2.5"/>`);
    }
  }
  if (st.anchors !== false) sl.push(anchorMarks(layer.anchors, local, st.selection ?? undefined));
  setHTML(stage, 'selection', sl.join(''));

  // #agent: proposal ghost and moved points
  const al = [];
  if (st.ghost) {
    al.push(`<path class="ghost" transform="matrix(${z}, 0, 0, ${-z}, 0, 0)" vector-effect="non-scaling-stroke" d="${st.ghost.paths.map(pathToD).join('')}"/>`);
    for (const p of st.ghostMoved ?? []) {
      const s = local(p.x, p.y);
      al.push(`<circle class="ghost-point" cx="${f1(s.x)}" cy="${f1(s.y)}" r="4"/>`);
    }
  }
  // Agent annotations: numbered marks at the points an open question asks about.
  for (const m of st.notes ?? []) {
    const s = local(m.x, m.y);
    al.push(`<g class="note-mark" data-question="${m.question}"><circle cx="${f1(s.x + 12)}" cy="${f1(s.y - 12)}" r="8"/><text x="${f1(s.x + 12)}" y="${f1(s.y - 12)}" dy="0.35em">${m.n}</text></g>`);
  }
  setHTML(stage, 'agent', al.join(''));
  return performance.now() - t0;
}

/**
 * #outline for one frame: the compound fill in the live pool KL (the first child of
 * #outline) and one stroke per path in KO. Returns the DOM writes.
 * @param {any} KL @param {any} KO @param {any} layer @param {any} live
 * @param {(p: any) => string} dOf
 */
/**
 * The background image as SVG in font units: { href, x, y, height, opacity } with href an object URL,
 * or null while the image is not in the chat or the project, which draws a dashed square in its place.
 * The image keeps its proportions: it is fitted to its height and set from its left edge.
 */
export function backgroundMarkup(bg) {
  if (!bg) return '';
  // Numbers only: nothing but a number reaches the markup, whatever the layer holds.
  const x = Number(bg.x) || 0, y = Number(bg.y) || 0, h = Number(bg.height) || 1000;
  const opacity = Math.min(1, Math.max(0.05, Number(bg.opacity) || 0.5));
  // Font space runs y up; flipping back here draws the picture (and the note) upright.
  const at = `translate(${f1(x)} ${f1(y + h)}) scale(1 -1)`;
  if (!bg.href) {
    return `<g class="bg-image missing" transform="${at}"><rect width="${f1(h)}" height="${f1(h)}" vector-effect="non-scaling-stroke"/>` +
      `<text x="${f1(h / 2)}" y="${f1(h / 2)}" font-size="${f1(h / 16)}" text-anchor="middle">image not found</text></g>`;
  }
  return `<image class="bg-image" transform="${at}" href="${escapeHtml(bg.href)}" width="${f1(h * 20)}" height="${f1(h)}" preserveAspectRatio="xMinYMin meet" opacity="${opacity}"/>`;
}

export function drawOutline(KL, KO, layer, live, dOf, { selection = new Set(), highlight = new Set() } = {}) {
  // The fill lives in the live pool, the first child of #outline, whether or not
  // treatments are live, so it always paints under the strokes and keeps one
  // element across the switch; every child of #outline itself is a stroke.
  KL.begin();
  const filled = live ? live.paths : layer.paths;
  const f = KL.get(':fill', 'path');
  KL.set(f, 'class', live ? 'outline live' : 'outline-fill');
  KL.set(f, 'fill-rule', 'nonzero');
  if (!sameRefs(f.src, filled)) {
    f.src = filled;
    let d = fillData.get(filled);
    if (d === undefined) { d = compoundFillD(filled, dOf); fillData.set(filled, d); }
    KL.set(f, 'd', d);
  }
  let writes = KL.end();
  KO.begin();
  for (const p of layer.paths) {
    const r = KO.get(p.id, 'path');
    KO.set(r, 'class', live ? 'outline source' : p.closed ? 'outline' : 'outline open');
    KO.set(r, 'data-path', p.id);
    KO.set(r, 'vector-effect', 'non-scaling-stroke');
    // The model never mutates a path in place, so the same path object has the same outline.
    if (r.src !== p) { r.src = p; KO.set(r, 'd', dOf(p)); }
  }
  // Components: a thin line along each drawn component path (ids c3:p1), so a placement reads as one thing and a
  // selected one (or one a find matched) shows which. They are filled with the rest of the ink above.
  for (const p of live?.paths ?? []) {
    const i = p.id.indexOf(':');
    if (i < 0) continue;
    const top = p.id.slice(0, i);
    const r = KO.get(p.id, 'path');
    KO.set(r, 'class', `outline component${selection.has(top) ? ' selected' : highlight.has(top) ? ' found' : ''}`);
    KO.set(r, 'data-component', top);
    KO.set(r, 'vector-effect', 'non-scaling-stroke');
    if (r.src !== p) { r.src = p; KO.set(r, 'd', dOf(p)); }
  }
  return writes + KO.end();
}

/** Path data per path object, computed once: the model never mutates a path in place. */
function pathDataCache() {
  const cache = new WeakMap();
  return (p) => { let d = cache.get(p); if (d === undefined) { d = pathToD(p); cache.set(p, d); } return d; };
}
const sharedPathData = pathDataCache();
/** The compound fill's d per paths array, so the second stage of a split reuses the first's. */
const fillData = new WeakMap();

/** Whether two arrays hold the same items in the same order (a layer's paths between frames). */
const sameRefs = (a, b) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The d of one compound path holding every closed contour, for a nonzero fill.
 * Open paths are left out: an unfinished path is a line, never a filled shape.
 * @param {any[]} paths
 * @param {(p: any) => string} [dOf]
 * @returns {string}
 */
export function compoundFillD(paths, dOf = pathToD) {
  return paths.filter((p) => p.closed).map(dOf).join('');
}

function startArrow(path, local) {
  const segs = segmentsOf(path);
  const first = segs.find((s) => s.start === 0);
  if (!first) return '';
  const c = segmentCubic(path, first);
  const d = norm(sub(c[1].x === c[0].x && c[1].y === c[0].y ? c[3] : c[1], c[0]));
  const s = local(c[0].x, c[0].y);
  const dx = d.x, dy = -d.y; // screen y is down
  const tip = { x: s.x + dx * 16, y: s.y + dy * 16 };
  const l = { x: s.x + dx * 9 - dy * 4, y: s.y + dy * 9 + dx * 4 };
  const r = { x: s.x + dx * 9 + dy * 4, y: s.y + dy * 9 - dx * 4 };
  return `M${f1(l.x)} ${f1(l.y)}L${f1(tip.x)} ${f1(tip.y)}L${f1(r.x)} ${f1(r.y)}`;
}

/**
 * The ghost's markers: points of the proposal's stored outline that moved or are new, compared
 * by id with the stored layer before. Both sides are the source outline, not the live one, so
 * the strands of a live line-fill (#295), whose ids are fresh on every redraw, never count, and
 * a source point moved under a live treatment does. A path that keeps neither its id nor any
 * point of the layer before (a baked strand, a drawn path) is shown by the ghost's outline alone,
 * so a preview that writes hundreds of new paths is not buried under markers; a contour rebuilt
 * under its old path id (remove overlap) is marked point by point. Each marker sits where the
 * live ghost draws that point, and at its stored place when the live outline has no such point.
 * @param {{ paths: { id?: string, points: { id: string, x: number, y: number }[] }[] }} before
 * @param {{ paths: { id?: string, points: { id: string, x: number, y: number }[] }[] }} after
 * @param {{ paths: { points: { id: string, x: number, y: number }[] }[] }} [live] the ghost as drawn
 * @returns {{ x: number, y: number }[]}
 */
export function movedPoints(before, after, live = after) {
  const pos = new Map();
  const pathIds = new Set();
  for (const path of before.paths) {
    if (path.id) pathIds.add(path.id);
    for (const p of path.points) pos.set(p.id, p);
  }
  const drawn = new Map();
  for (const path of live.paths) for (const p of path.points) drawn.set(p.id, p);
  const out = [];
  for (const path of after.paths) {
    if (!(path.id && pathIds.has(path.id)) && !path.points.some((p) => pos.has(p.id))) continue;
    for (const p of path.points) {
      const q = pos.get(p.id);
      if (q && Math.abs(q.x - p.x) <= 0.01 && Math.abs(q.y - p.y) <= 0.01) continue;
      const at = drawn.get(p.id) ?? p;
      out.push({ x: at.x, y: at.y });
    }
  }
  return out;
}

/**
 * A layer's anchors as screen markup: a small diamond with the name beside it,
 * as Glyphs draws them. Attaching anchors (_top) are hollow, so a mark's own
 * anchor reads apart from the ones marks attach to. Pure: model anchors in,
 * markup out, so it is tested without a DOM.
 */
export function anchorMarks(anchors, local, selection = new Set()) {
  let out = '';
  for (const a of anchors ?? []) {
    const s = local(a.x, a.y), x = f1(s.x), y = f1(s.y), r = 4.5;
    const cls = `anchor${String(a.name ?? '').startsWith('_') ? ' attach' : ''}${selection.has(a.id) ? ' selected' : ''}`;
    out += `<g class="${cls}" data-id="${escapeHtml(a.id)}"><path d="M${x} ${f1(y - r)}L${f1(x + r)} ${y}L${x} ${f1(y + r)}L${f1(x - r)} ${y}Z"/>` +
      `<text x="${f1(s.x + 7)}" y="${f1(s.y - 7)}">${escapeHtml(a.name ?? '')}</text></g>`;
  }
  return out;
}

/** The nodes inside or outside a zone, with their x (zone hits carry y and ids only). */
export function zoneMarks(layer, master) {
  const x = new Map();
  for (const path of layer.paths) for (const q of path.points) x.set(q.id, q.x);
  return zoneHits(layer, master).filter((h) => h.place !== 'on').map((h) => ({ ...h, x: x.get(h.id) ?? 0 }));
}
