// Tool overlays: what a tool draws over the glyph while it works (the Pen's
// draft, the Measure tool's slice). Items are in font units; overlayMarkup
// writes them in the screen layer's coordinates, so lines and labels keep their
// size at any zoom. Nothing here reads or writes the font.
//
//   item: { kind: 'path', rows: [[x, y, type]], closed?, cls }
//       | { kind: 'line', a, b, cls } | { kind: 'dot', p, r?, cls } | { kind: 'label', p, text, cls, dx?, dy? }

import { segmentsOf, segmentCubic } from '../core/model.js';
import { escapeHtml } from '../core/html.js';

const f1 = (n) => Math.round(n * 10) / 10;

/** Path data for [x, y, type] rows, in screen coordinates. */
function rowsToD(rows, closed, local) {
  const path = { id: 'draft', closed, points: rows.map(([x, y, t], i) => (t === 'o' ? { id: `h${i}`, x, y, kind: 'handle' } : { id: `n${i}`, x, y, kind: 'node', nodeType: t })) };
  const segs = segmentsOf(path);
  if (!segs.length) return '';
  const s = (p) => { const q = local(p.x, p.y); return `${f1(q.x)} ${f1(q.y)}`; };
  let d = '';
  for (const seg of segs) {
    const c = segmentCubic(path, seg);
    if (!d) d = `M${s(c[0])}`;
    d += seg.type === 'line' ? `L${s(c[3])}` : `C${s(c[1])} ${s(c[2])} ${s(c[3])}`;
  }
  return closed ? `${d}Z` : d;
}

/**
 * @param {any[]} items
 * @param {(x: number, y: number) => { x: number, y: number }} local  font units to the screen layer
 * @returns {string}
 */
export function overlayMarkup(items, local) {
  const out = [];
  for (const it of items) {
    if (it.kind === 'path') {
      const d = rowsToD(it.rows, !!it.closed, local);
      if (d) out.push(`<path class="${it.cls}" d="${d}"/>`);
    } else if (it.kind === 'line') {
      const a = local(it.a.x, it.a.y), b = local(it.b.x, it.b.y);
      out.push(`<line class="${it.cls}" x1="${f1(a.x)}" y1="${f1(a.y)}" x2="${f1(b.x)}" y2="${f1(b.y)}"/>`);
    } else if (it.kind === 'dot') {
      const p = local(it.p.x, it.p.y);
      out.push(`<circle class="${it.cls}" cx="${f1(p.x)}" cy="${f1(p.y)}" r="${it.r ?? 4}"/>`);
    } else if (it.kind === 'label') {
      const p = local(it.p.x, it.p.y);
      out.push(`<text class="${it.cls}" x="${f1(p.x + (it.dx ?? 0))}" y="${f1(p.y + (it.dy ?? 0))}" text-anchor="middle">${escapeHtml(it.text)}</text>`);
    }
  }
  return out.join('');
}
