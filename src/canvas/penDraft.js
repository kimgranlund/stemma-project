// The Pen's draft: the path being drawn, in font units, before it exists. It
// is plain data the Pen tool changes on each pointer event and the stage draws
// as an overlay; nothing reaches the font until toStep() turns it into one
// addPath step (a new path) or one addPathPoints step (resuming an open path
// from one of its ends), committed as one undo step.
//
//   startDraft({ glyph, master, at, resume })  a new draft; resume: { id, x, y, other: { x, y } }
//   addNode(d, p)    a click: a corner node
//   dragNode(d, p, mods)  a drag after a click: symmetric handles, a smooth node; mods as in Glyphs'
//                    Draw tool: alt moves only the outgoing handle, cmd changes only its length,
//                    move { dx, dy } (Space held) moves the node with its handles
//   toStep(d, { closed })  -> { op, args } | { error }

import { round2 } from '../core/geometry.js';

/** @typedef {{ x: number, y: number }} Pt */
/** @typedef {{ x: number, y: number, in: Pt | null, out: Pt | null, smooth: boolean }} DraftNode */
/**
 * @typedef {{ glyph: string, master: string, nodes: DraftNode[], resume: { id: string, other: Pt } | null,
 *   closing: boolean, closeIn: Pt | null, cursor: Pt | null }} Draft
 */

const pt = (p) => ({ x: round2(p.x), y: round2(p.y) });
const node = (p) => ({ ...pt(p), in: null, out: null, smooth: false });
const mirror = (n, p) => ({ x: round2(2 * n.x - p.x), y: round2(2 * n.y - p.y) });

/**
 * @param {{ glyph: string, master: string, at: Pt, resume?: { id: string, x: number, y: number, other: Pt } | null }} o
 * @returns {Draft}
 */
export function startDraft({ glyph, master, at, resume = null }) {
  const first = resume ? node(resume) : node(at);
  return { glyph, master, nodes: [first], resume: resume ? { id: resume.id, other: pt(resume.other) } : null, closing: false, closeIn: null, cursor: null };
}

/** @param {Draft} d @param {Pt} p */
export function addNode(d, p) { d.nodes.push(node(p)); }

/**
 * The pointer is down and moving: the node just placed (or the closing node) gets handles toward p and mirrored behind.
 * The modifiers follow the Glyphs Handbook's Draw tool (read 10 December 2026, see docs/design/bezier-editor-spec.md).
 * @param {Draft} d @param {Pt} p
 * @param {{ alt?: boolean, cmd?: boolean, move?: { dx: number, dy: number } | null }} [mods]
 */
export function dragNode(d, p, { alt = false, cmd = false, move = null } = {}) {
  if (d.closing) {
    const target = d.resume ? d.resume.other : d.nodes[0];
    d.closeIn = mirror(target, p);
    return;
  }
  const n = d.nodes[d.nodes.length - 1];
  if (move) {
    // Space: the node moves and its handles come along.
    const shift = (q) => (q ? pt({ x: q.x + move.dx, y: q.y + move.dy }) : null);
    Object.assign(n, pt({ x: n.x + move.dx, y: n.y + move.dy }), { in: shift(n.in), out: shift(n.out) });
    return;
  }
  if (cmd && n.out) {
    // Command: only the outgoing handle's length, at the angle it has.
    const ux = n.out.x - n.x, uy = n.out.y - n.y, len = Math.hypot(ux, uy);
    if (len > 0) {
      const t = Math.max(0, ((p.x - n.x) * ux + (p.y - n.y) * uy) / len);
      n.out = pt({ x: n.x + (ux / len) * t, y: n.y + (uy / len) * t });
      return;
    }
  }
  n.out = pt(p);
  if (alt) {
    // Option: only the outgoing handle; the node becomes a corner, since its handles no longer line up.
    n.smooth = false;
    return;
  }
  n.in = mirror(n, p);
  n.smooth = true;
}

/** Where a click closes the draft: the first node, or the resumed path's other end. @param {Draft} d @returns {Pt | null} */
export function closeTarget(d) {
  if (d.resume) return d.resume.other;
  return d.nodes.length >= 2 ? d.nodes[0] : null;
}

/** The node the next segment starts from. @param {Draft} d */
export const lastNode = (d) => d.nodes[d.nodes.length - 1];

/** [x, y, type] rows for the segment from a to b: handles when either side has one. */
function segmentRows(a, aOut, b, bIn) {
  if (!aOut && !bIn) return [];
  const h1 = aOut ?? a, h2 = bIn ?? b;
  return [[h1.x, h1.y, 'o'], [h2.x, h2.y, 'o']];
}

const typeOf = (n) => (n.smooth ? 'smooth' : 'corner');

/** Whether handles a and b leave node n in opposite directions (collinear through n). */
function opposite(n, a, b) {
  const u = { x: a.x - n.x, y: a.y - n.y }, v = { x: b.x - n.x, y: b.y - n.y };
  const lu = Math.hypot(u.x, u.y), lv = Math.hypot(v.x, v.y);
  if (!lu || !lv) return false;
  return Math.abs(u.x * v.y - u.y * v.x) / (lu * lv) < 1e-3 && u.x * v.x + u.y * v.y < 0;
}

/**
 * The draft as one step. A draft whose first node is dragged has an incoming
 * handle too; it only counts when the path closes (the closing curve).
 * @param {Draft} d
 * @param {{ closed?: boolean }} [o]
 * @returns {{ op: string, args: Record<string, any> } | { error: string }}
 */
export function toStep(d, { closed = false } = {}) {
  const N = d.nodes;
  const rows = [];
  for (let i = 1; i < N.length; i++) {
    rows.push(...segmentRows(N[i - 1], N[i - 1].out, N[i], N[i].in));
    rows.push([N[i].x, N[i].y, typeOf(N[i])]);
  }
  if (d.resume) {
    const last = N[N.length - 1];
    if (closed) rows.push(...segmentRows(last, last.out, d.resume.other, d.closeIn));
    if (!rows.length && !closed) return { error: 'nothing drawn yet: click to place a node' };
    const args = { id: d.resume.id, points: rows };
    if (closed) args.closed = true;
    return { op: 'addPathPoints', args };
  }
  const first = N[0];
  // A dragged first node stays smooth on closing only when the closing curve arrives along its own handle.
  const firstIn = d.closeIn ?? (first.smooth ? first.in : null);
  const smoothFirst = first.smooth && (!d.closeIn || opposite(first, first.out, d.closeIn));
  const all = [[first.x, first.y, closed && smoothFirst ? 'smooth' : 'corner'], ...rows];
  if (closed) {
    const last = N[N.length - 1];
    all.push(...segmentRows(last, last.out, first, firstIn));
    const curved = all.some((r) => r[2] === 'o');
    if (N.length < 3 && !curved) return { error: 'a closed path needs three nodes, or a curve: place another node first' };
  } else {
    if (N.length < 2) return { error: 'a path needs two nodes: click again, or press Escape to cancel' };
    all[all.length - 1][2] = 'corner';
  }
  return { op: 'addPath', args: { points: all, closed } };
}

/**
 * The draft as rows to draw (with the rubber band to the cursor), so the overlay
 * draws exactly what toStep would add.
 * @param {Draft} d
 */
export function previewRows(d) {
  const N = d.nodes;
  const rows = [[N[0].x, N[0].y, 'corner']];
  for (let i = 1; i < N.length; i++) {
    rows.push(...segmentRows(N[i - 1], N[i - 1].out, N[i], N[i].in));
    rows.push([N[i].x, N[i].y, typeOf(N[i])]);
  }
  const last = N[N.length - 1];
  const target = d.closing ? (d.resume ? d.resume.other : N[0]) : d.cursor;
  if (target) {
    rows.push(...segmentRows(last, last.out, target, d.closing ? d.closeIn : null));
    rows.push([target.x, target.y, 'corner']);
  }
  return rows;
}
