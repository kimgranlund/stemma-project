// The Masters scene's inspector on the stage (GitHub issue #65): what to draw
// over the masters already laid out side by side, as plain data the renderer
// turns into SVG. Per source (the reference and the comparison master), each
// path's first node and the way it runs from there, with its place in the path
// order; segments by type, and the points whose landmark sits elsewhere, each
// behind its own switch; then the actual midpoint as one more silhouette after
// the masters, with any path it leaves out drawn dashed and named. Guides are
// drawn, never hit: a click on one lands on the canvas beneath, so it never
// moves a point. Pure, so tests read it without a DOM.
//
//   inspectGuides(report, { inspect, master, entries, width, metrics }) -> { guides, context, labels, box }

import { MASTER_GAP } from '../core/scenes.js';

/**
 * @param {any} report  inspection() or inspectionInView() from src/core/inspection.js
 * @param {{ inspect: { segments: boolean, landmarks: boolean }, master: string, entries: { master: string, offset: number, width: number }[], width: number, metrics?: any, widths: Record<string, number> }} view
 */
export function inspectGuides(report, { inspect, master, entries, width, metrics = {}, widths }) {
  const guides = [];
  const offsetOf = (id) => (id === master ? 0 : entries.find((e) => e.master === id)?.offset ?? null);
  const sources = [report.reference, report.compare].filter(Boolean);
  for (const src of sources) {
    const dx = offsetOf(src.id);
    if (dx == null) continue;
    for (const p of report.sources[src.id] ?? []) {
      if (inspect.segments) {
        for (const sg of p.segments) {
          guides.push({ shape: 'path', d: segmentD(sg, dx), cls: `insp-seg insp-${sg.type}` });
        }
      }
      if (!p.first) continue;
      guides.push({ shape: 'ring', x: p.first.x + dx, y: p.first.y, r: 7, cls: 'insp-first', title: `${src.name} ${p.path} starts at ${p.first.id}` });
      if (p.heading) guides.push({ shape: 'arrow', x: p.first.x + dx, y: p.first.y, dx: p.heading.dx, dy: p.heading.dy, cls: 'insp-arrow' });
      guides.push({ shape: 'text', x: p.first.x + dx, y: p.first.y, text: String(p.order + 1), cls: 'insp-order' });
    }
  }
  if (inspect.landmarks && report.compare) {
    const dx = offsetOf(report.compare.id);
    const nodes = new Map((report.sources[report.compare.id] ?? []).flatMap((p) => p.nodes.map((q) => [q.id, q])));
    if (dx != null) {
      for (const [id, d] of Object.entries(report.displaced)) {
        const at = nodes.get(id);
        if (at) guides.push({ shape: 'ring', x: at.x + dx, y: at.y, r: 10, cls: 'insp-displaced', title: `${id} pairs with ${report.reference.name}'s ${d.now}; its shape fits ${d.fits}` });
      }
    }
  }
  // The midpoint: one more silhouette after the last master, never one of the entries a click switches to.
  const end = Math.max(width, ...entries.map((e) => e.offset + e.width));
  const offset = end + MASTER_GAP;
  const context = [], labels = [];
  let box = null;
  if (report.compare) {
    const mw = ((widths[report.reference.id] ?? 0) + (widths[report.compare.id] ?? 0)) / 2;
    const layer = { paths: report.midpoint.paths.map((p) => ({ id: p.path, closed: p.closed, points: p.points })) };
    const collapsed = report.midpoint.paths.some((p) => p.collapsed);
    context.push({ layer, offset, cls: `solid midpoint${collapsed ? ' collapsed' : ''}` });
    // An omitted path is drawn dashed in the midpoint's place: the reference's, or the comparison's when only it draws one.
    const sourceOf = (o) => (o.master === report.compare.name ? report.sources[report.compare.id] : report.sources[report.reference.id]) ?? [];
    for (const o of report.midpoint.omitted) {
      const p = sourceOf(o).find((x) => x.path === o.path);
      if (!p) continue;
      for (const sg of p.segments) guides.push({ shape: 'path', d: segmentD(sg, offset), cls: 'insp-omitted', title: `${o.path} left out: ${o.reason}` });
    }
    const base = metrics.descender ?? -250;
    labels.push({ x: offset + mw / 2, y: base - 90, text: `Midpoint ${report.reference.name}–${report.compare.name}` });
    if (report.midpoint.omitted.length) labels.push({ x: offset + mw / 2, y: base - 130, text: `${report.midpoint.omitted.length} path${report.midpoint.omitted.length === 1 ? '' : 's'} left out` });
    else if (collapsed) labels.push({ x: offset + mw / 2, y: base - 130, text: 'collapses here' });
    box = { xMin: offset, xMax: offset + mw };
  }
  return { guides, context, labels, box };
}

/**
 * A segment's SVG path data, moved right by dx: a line as L, a cubic as C, and a quadratic run as
 * Q pieces with the implied on-curve point halfway between each two handles (TrueType's rule).
 */
function segmentD(sg, dx) {
  const [a, ...rest] = sg.points;
  const xy = (q) => `${q.x + dx} ${q.y}`;
  if (sg.type === 'line') return `M${xy(a)}L${xy(rest[0])}`;
  if (sg.type === 'cubic') return `M${xy(a)}C${rest.map(xy).join(' ')}`;
  const handles = rest.slice(0, -1), end = rest[rest.length - 1];
  let d = `M${xy(a)}`;
  handles.forEach((h, i) => {
    const next = handles[i + 1];
    const to = next ? { x: (h.x + next.x) / 2, y: (h.y + next.y) / 2 } : end;
    d += `Q${xy(h)} ${xy(to)}`;
  });
  return d;
}

/** One guide as SVG in font units; z is the zoom, so rings, arrows and numbers keep their screen size. */
export function guideToSVG(gd, z, esc) {
  const f1 = (n) => (Math.round(n * 10) / 10).toString();
  const px = (n) => f1(n / z);
  const title = gd.title ? `<title>${esc(gd.title)}</title>` : '';
  if (gd.shape === 'ring') return `<circle class="${gd.cls}" cx="${f1(gd.x)}" cy="${f1(gd.y)}" r="${px(gd.r)}" vector-effect="non-scaling-stroke">${title}</circle>`;
  if (gd.shape === 'path') return `<path class="${gd.cls}" d="${gd.d}" vector-effect="non-scaling-stroke">${title}</path>`;
  if (gd.shape === 'arrow') {
    // A 22 px shaft from the node along the way the path leaves it, with a head.
    const L = 22 / z, H = 7 / z;
    const ex = gd.x + gd.dx * L, ey = gd.y + gd.dy * L;
    const nx = -gd.dy, ny = gd.dx;
    const head = `M${f1(ex - gd.dx * H + nx * H * 0.6)} ${f1(ey - gd.dy * H + ny * H * 0.6)}L${f1(ex)} ${f1(ey)}L${f1(ex - gd.dx * H - nx * H * 0.6)} ${f1(ey - gd.dy * H - ny * H * 0.6)}`;
    return `<path class="${gd.cls}" d="M${f1(gd.x)} ${f1(gd.y)}L${f1(ex)} ${f1(ey)}${head}" vector-effect="non-scaling-stroke"/>`;
  }
  if (gd.shape === 'text') return `<text class="${gd.cls}" transform="translate(${f1(gd.x)} ${f1(gd.y)}) scale(${(1 / z).toFixed(4)} ${(-1 / z).toFixed(4)})" dx="-14" dy="-8">${esc(gd.text)}</text>`;
  return '';
}
