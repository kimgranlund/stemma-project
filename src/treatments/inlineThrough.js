// The inline's open ends (end through, GitHub #519): the channel run out of each terminal, so the
// paper opens into it and the letter comes apart along it.
//
//     ┌───┬──┬───┐  ← the arc between the two   Each end steps in to where the channel has room,
//     │   │  │   │    crossings is dropped      then both its edges run straight out to their first
//     │   │  │   │                              crossing of the outline. The outline's other arcs
//     │   │ ↑start                              and the channel's edges are then joined into
//     │   │  │   │  ← outline, edge, outline    contours, each with the ink on its left, so a
//                                               piece comes out as ink or as a hole by construction.
//
// A contour starts at its outline node with the lowest index, and contours are ordered by that
// node, so masters whose openings match (openingsKey) give contours that pair point for point.

import { segmentsOf } from '../core/model.js';
import { polygonArea, pointInPolygon, round2 as round } from '../core/geometry.js';

/** @import { Vec, Path, Point, Segment } from '../core/types.js' */

const BEHIND = 3; // at a cut end, the stroke's direction at a start is read from this many samples behind it
const BEND = 20; // degrees a round end's stroke may turn over half its width; more, and it bends too sharply to follow out
const WIDENING = 0.8; // a round end is nearly full width half a width in: under this share of the width further in, it is a corner's point
const REACH = 0.5; // an end starts within this many of the stroke's median widths of its tip
const CLEAR = 1; // units an edge's first point lies inside the ink
const LEAST_INK = 0.25; // ink beside a running edge, as a share of the channel's width
const STRIP = 1; // units the dropped arc may go outside the channel's strip
const ON_NODE = 0.01; // a crossing this near an outline node would double it

/**
 * @typedef {{ x: number, y: number }} P
 * @typedef {{ points: P[], cum: number[], closed: boolean, ends: string[], median: number, usable: number[], events: { s: number, kind: string }[] }} Line the parts of a stroke an opening reads
 * @typedef {{ source: Path, segs: Segment[], flat: P[], from: { seg: number, t: number }[] }} Outline one path, flattened, with the segment and place each flat point came from
 * @typedef {{ path: number, seg: number, t: number, flat: number, pt: P }} Crossing where an edge leaves the ink: flat is the place along the flattened path
 * @typedef {{ k: number, e: 0 | 1, at: number, arrive: Crossing, leave: Crossing }} Opening one open end: the outline, ink on its left, arrives at one crossing and leaves at the other
 * @typedef {{ keep: Point } | { id?: string, x: number, y: number, kind: 'node' | 'handle' }} Spot a contour's point: an outline point kept, or a new one
 */

/** A path flattened as flattenPath does, remembering where each point came from. @param {Path} path @param {number} steps @returns {Outline} */
export function outlineOf(path, steps) {
  const segs = segmentsOf(path);
  /** @type {P[]} */
  const flat = [];
  /** @type {{ seg: number, t: number }[]} */
  const from = [];
  for (const [seg, s] of segs.entries()) {
    const c = controlsOf(path, s), n = c.length === 2 ? 1 : steps;
    for (let i = 0; i < n; i++) { flat.push(i ? blossomPoint(c, i / n) : { x: c[0].x, y: c[0].y }); from.push({ seg, t: i / n }); }
  }
  return { source: path, segs, flat, from };
}

/**
 * The open ends of one part: where each stroke's channel stops being cut (its start, as a place
 * along the stroke) and where its two edges cross the outline; or why an end cannot open.
 * @param {Line[]} strokes @param {Outline[]} outlines the part's outer path, then its counters
 * @param {{ w: number, off: number, need: number, shift: number[] }} o shift: each stroke's offset, to its left
 * @returns {{ openings: Opening[] } | { refused: 'room' | 'thin' | 'bent' | 'direction' | 'split' | 'node' | 'loose', at: P }}
 */
export function openEnds(strokes, outlines, { w, off, need, shift }) {
  const loops = outlines.map((o) => o.flat);
  /** @type {Opening[]} */
  const openings = [];
  for (const [k, st] of strokes.entries()) {
    if (st.closed) continue;
    for (const e of /** @type {const} */ ([0, 1])) {
      if (st.ends[e] === 'meet') continue;
      const tip = st.points[e ? st.points.length - 1 : 0];
      const start = startOf(st, e, loops, { w, need, shift: shift[k] });
      if (!start) return { refused: 'room', at: tip };
      if ('bent' in start) return { refused: 'bent', at: tip };
      const { u, edges } = start;
      const hits = edges.map((p) => firstCrossing(loops, p, u));
      const [right, left] = hits;
      if (!right || !left) return { refused: 'thin', at: tip };
      for (const [i, h] of /** @type {[number, { run: number }][]} */ ([[0, right], [1, left]])) if (leastInk(loops, edges[i], u, h.run, i ? 1 : -1, w) < LEAST_INK * w) return { refused: 'thin', at: tip };
      if (right.path !== left.path) return { refused: 'split', at: tip };
      const area = polygonArea(loops[right.path]);
      if (right.path ? area > 0 : area < 0) return { refused: 'direction', at: tip };
      const [arrive, leave] = [right, left].map((h, i) => solve(outlines[h.path], h, edges[i], u));
      for (const x of [arrive, leave]) if (onNode(outlines[x.path], x)) return { refused: 'node', at: x.pt };
      const middle = { x: (edges[0].x + edges[1].x) / 2, y: (edges[0].y + edges[1].y) / 2 };
      // An end that flares past the channel, as a dovetail does, would lose its points with the arc.
      if (outside(loops[arrive.path], arrive.flat, leave.flat, middle, u) > w / 2 + STRIP) return { refused: 'loose', at: tip };
      openings.push({ k, e, at: st.cum[start.i], arrive, leave });
    }
  }
  return { openings };
}

/**
 * Where an end's edges start: the first sample from the end whose usable width holds the channel
 * and its walls and whose two edge points lie in the ink, clear of the outline. The skeleton of a
 * round end drifts near its tip, so there the search begins half a stroke width in.
 * @param {Line} st @param {0 | 1} e @param {P[][]} loops @param {{ w: number, need: number, shift: number }} o
 * @returns {{ i: number, u: Vec, edges: [P, P] } | { bent: true } | null} u points out of the stroke; edges are the right and left one, looking along it
 */
function startOf(st, e, loops, { w, need, shift }) {
  const n = st.points.length, step = e ? -1 : 1, tip = e ? n - 1 : 0, half = REACH * st.median;
  const round = st.ends[e] === 'round', far = (/** @type {number} */ i) => Math.abs(st.cum[i] - st.cum[tip]);
  for (let i = tip; i >= 0 && i < n && far(i) <= (round ? 2 : 1) * half; i += step) {
    if (st.usable[i] < need || (round && far(i) < half)) continue;
    const p = st.points[i], u = round ? wayOut(st, i, step, half) : direction(p, st.points[Math.max(0, Math.min(n - 1, i + BEHIND * step))]);
    if (!u) continue;
    if ('bent' in u) return u;
    // The shift is to the stroke's own left, which is the right looking out of its first end.
    const c = e ? shift : -shift;
    const edges = /** @type {[P, P]} */ ([c - w / 2, c + w / 2].map((d) => ({ x: p.x - u.y * d, y: p.y + u.x * d })));
    if (edges.every((q) => inInk(loops, q) && clearance(loops, q) >= CLEAR)) return { i, u, edges };
  }
  return null;
}

/** The unit vector to a point from another, or null when they are one. @param {P} to @param {P} from @returns {Vec | null} */
function direction(to, from) {
  const l = Math.hypot(to.x - from.x, to.y - from.y);
  return l ? { x: (to.x - from.x) / l, y: (to.y - from.y) / l } : null;
}

/**
 * The way out of a round end from a sample: the stroke's direction over the half width behind it,
 * turned on by half as much as it turned from the half width before, which is a curved stroke's tangent there.
 * A steep cut's centre line runs into its sharp corner, which its widening width or a corner of its own tells.
 * @param {Line} st @param {number} i @param {number} step @param {number} half
 * @returns {Vec | { bent: true } | null}
 */
function wayOut(st, i, step, half) {
  const back = (/** @type {number} */ from) => { let k = from; while (k + step >= 0 && k + step < st.points.length && Math.abs(st.cum[k] - st.cum[from]) < half) k += step; return k; };
  const j = back(i), a = direction(st.points[i], st.points[j]), b = direction(st.points[j], st.points[back(j)]);
  if (!a || !b) return a;
  const cos = a.x * b.x + a.y * b.y, sin = b.x * a.y - b.y * a.x;
  const [lo, hi] = step > 0 ? [i, j] : [j, i], tip = step > 0 ? 0 : st.points.length - 1;
  const widest = Math.max(...st.usable.slice(lo, hi + 1)), cornered = st.events.some((x) => x.kind === 'corner' && Math.abs(x.s - st.cum[tip]) < 3 * half);
  if (cos < Math.cos((BEND * Math.PI) / 180) || st.usable[i] < WIDENING * widest || cornered) return { bent: true };
  return direction({ x: a.x * (1 + cos) - a.y * sin, y: a.x * sin + a.y * (1 + cos) }, { x: 0, y: 0 });
}

/** @param {P[][]} loops @param {P} p */
const inInk = (loops, p) => loops.filter((l) => pointInPolygon(p, l)).length % 2 === 1;

/** A point's distance to the nearest edge of any loop. @param {P[][]} loops @param {P} p */
function clearance(loops, p) {
  let best = Infinity;
  for (const l of loops) for (let i = 0; i < l.length; i++) {
    const a = l[i], b = l[i + 1 === l.length ? 0 : i + 1], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    best = Math.min(best, (a.x + t * dx - p.x) ** 2 + (a.y + t * dy - p.y) ** 2);
  }
  return Math.sqrt(best);
}

/**
 * The first edge of any loop a ray meets: the loop, the edge and the place on it, and how far along.
 * @param {P[][]} loops @param {P} p @param {Vec} u @returns {{ path: number, i: number, v: number, run: number } | null}
 */
function firstCrossing(loops, p, u) {
  let best = null;
  for (const [path, l] of loops.entries()) for (let i = 0; i < l.length; i++) {
    const a = l[i], b = l[i + 1 === l.length ? 0 : i + 1];
    const sa = u.x * (a.y - p.y) - u.y * (a.x - p.x), sb = u.x * (b.y - p.y) - u.y * (b.x - p.x);
    // A vertex on the ray belongs to the edge that leaves it, so it is met once.
    if (sa >= 0 === sb >= 0) continue;
    const v = sa / (sa - sb), run = u.x * (a.x + (b.x - a.x) * v - p.x) + u.y * (a.y + (b.y - a.y) * v - p.y);
    if (run > 0 && (!best || run < best.run)) best = { path, i, v, run };
  }
  return best;
}

/**
 * The least ink beside an edge, square to it and away from the channel, from its start to half a
 * width behind its crossing (or only there, when that lies behind the start).
 * @param {P[][]} loops @param {P} p @param {Vec} u @param {number} run @param {1 | -1} side 1 for the left edge @param {number} w
 */
function leastInk(loops, p, u, run, side, w) {
  const end = run - w / 2, from = Math.min(0, end), n = Math.max(1, Math.ceil((end - from) / (w / 4))), out = { x: -u.y * side, y: u.x * side };
  let least = Infinity;
  for (let a = 0; a <= n; a++) {
    const s = from + ((end - from) * a) / n;
    least = Math.min(least, firstCrossing(loops, { x: p.x + u.x * s, y: p.y + u.y * s }, out)?.run ?? 0);
  }
  return least;
}

/** A crossing found on the flattened outline, solved on its own segment. @param {Outline} o @param {{ path: number, i: number, v: number }} hit @param {P} p @param {Vec} u @returns {Crossing} */
function solve(o, { path, i, v }, p, u) {
  const { seg, t } = o.from[i], c = controlsOf(o.source, o.segs[seg]), next = o.from[i + 1], end = next?.seg === seg ? next.t : 1;
  const side = (/** @type {number} */ s) => { const q = blossomPoint(c, s); return u.x * (q.y - p.y) - u.y * (q.x - p.x); };
  let lo = t, hi = end;
  if (c.length === 2) lo = hi = v;
  else for (let k = 0, first = side(lo) >= 0; k < 40; k++) { const m = (lo + hi) / 2; if (side(m) >= 0 === first) lo = m; else hi = m; }
  const at = (lo + hi) / 2, q = blossomPoint(c, at);
  return { path, seg, t: at, flat: i + (at - t) / (end - t), pt: { x: round(q.x), y: round(q.y) } };
}

/** Whether a crossing falls on a node of its segment. @param {Outline} o @param {Crossing} x */
function onNode(o, x) {
  const s = o.segs[x.seg], near = (/** @type {Point} */ n) => Math.abs(round(n.x) - x.pt.x) <= ON_NODE && Math.abs(round(n.y) - x.pt.y) <= ON_NODE;
  return near(o.source.points[s.start]) || near(o.source.points[s.end]);
}

/** How far the flattened path from one place to another goes from a line. @param {P[]} l @param {number} from @param {number} to @param {P} p @param {Vec} u */
export function outside(l, from, to, p, u) {
  let most = 0;
  const span = (to - from + l.length) % l.length;
  for (let i = Math.floor(from) + 1; i - from < span; i++) { const q = l[i % l.length]; most = Math.max(most, Math.abs(u.x * (q.y - p.y) - u.y * (q.x - p.x))); }
  return most;
}

/**
 * What every master must share for its contours to pair: along each path, the crossings in order,
 * each with its stroke, end and segment.
 * @param {Opening[]} openings
 */
export function openingsKey(openings) {
  return eventsOf(openings).map((x) => `${x.at.path}:${x.o.k}.${x.o.e}${x.arrives ? 'a' : 'l'}${x.at.seg}`).join(' ');
}

/** Every crossing in order along its path. @param {Opening[]} openings */
function eventsOf(openings) {
  return openings.flatMap((o) => [{ at: o.arrive, o, arrives: true }, { at: o.leave, o, arrives: false }]).sort((a, b) => a.at.path - b.at.path || a.at.seg - b.at.seg || a.at.t - b.at.t);
}

/**
 * The outline the wall check measures to: without each dropped arc and up to half a stroke width of
 * outline either side of it, as two-point loops.
 * @param {Outline[]} outlines @param {Opening[]} openings @param {Line[]} strokes
 * @returns {P[][]}
 */
export function wallsBeside(outlines, openings, strokes) {
  return outlines.flatMap((o, path) => {
    const own = openings.filter((x) => x.arrive.path === path), l = o.flat, n = l.length;
    if (!own.length) return [l];
    const gaps = own.flatMap((x) => {
      const from = along(l, x.arrive.flat, -REACH * strokes[x.k].median), to = along(l, x.leave.flat, REACH * strokes[x.k].median), b = from + ((to - from + n) % n);
      return [[from, b], [from - n, b - n], [from + n, b + n]];
    }).sort((a, b) => a[0] - b[0]);
    /** @type {P[][]} */
    const kept = [];
    const point = (/** @type {number} */ i, /** @type {number} */ v) => { const a = l[i], b = l[(i + 1) % n]; return { x: a.x + (b.x - a.x) * v, y: a.y + (b.y - a.y) * v }; };
    for (let i = 0; i < n; i++) {
      let v = 0;
      // The gaps are in order of where they start, so none after one that starts past this edge reaches it (#737).
      for (let g = 0; g < gaps.length; g++) {
        const a = gaps[g][0], b = gaps[g][1];
        if (a >= i + 1) break;
        if (b <= i + v) continue;
        if (a > i + v) kept.push([point(i, v), point(i, a - i)]);
        v = Math.min(1, b - i);
        if (v >= 1) break;
      }
      if (v < 1) kept.push([point(i, v), point(i, 1)]);
    }
    return kept;
  });
}

/** The place a distance along a flattened path from another. @param {P[]} l @param {number} from @param {number} d */
function along(l, from, d) {
  const n = l.length, way = d < 0 ? -1 : 1;
  const length = (/** @type {number} */ i) => { const a = l[((i % n) + n) % n], b = l[(((i + 1) % n) + n) % n]; return Math.hypot(b.x - a.x, b.y - a.y); };
  let left = Math.abs(d), i = Math.floor(from), v = from - i;
  for (let count = 0; count < n; count++) {
    const len = length(i), room = (way < 0 ? v : 1 - v) * len;
    if (room >= left) return i + v + (way * left) / (len || 1);
    left -= room;
    i += way;
    v = way < 0 ? 1 : 0;
  }
  return i + v;
}

/**
 * The finished contours of the opened paths, by the path they stand in for. Each chain is the
 * channel's edge from one crossing a path leaves by to one it arrives at, with the channel on its
 * left, so it is walked backwards here.
 * @param {Outline[]} outlines @param {Opening[]} openings @param {P[][]} chains
 * @returns {{ opened: { source: Path, contours: Spot[][] }[] } | { fold: P }}
 */
export function joinArcs(outlines, openings, chains) {
  const events = eventsOf(openings);
  /** Each chain by the crossing it ends at, which is where the outline arrives. */
  const chainAt = new Map(chains.map((c) => [c[c.length - 1], c])), leaveAt = new Map(events.filter((x) => !x.arrives).map((x) => [x.at.pt, x]));
  // Round each path, an arrival is followed by its own departure, or two ends open on the same ink.
  /** @type {Map<typeof events[number], Crossing>} */
  const nextArrival = new Map();
  for (const path of new Set(events.map((x) => x.at.path))) {
    const own = events.filter((x) => x.at.path === path);
    for (const [i, x] of own.entries()) {
      const next = own[(i + 1) % own.length];
      if (x.arrives === next.arrives || (x.arrives && x.o !== next.o)) return { fold: x.at.pt };
      if (!x.arrives) nextArrival.set(x, next.at);
    }
  }
  /** @type {{ path: number, key: number, spots: Spot[] }[]} */
  const contours = [];
  const used = new Set();
  for (const first of nextArrival.keys()) {
    if (used.has(first)) continue;
    /** @type {{ path: number, key: number, spot: Spot, rank: number }[]} rank 0: an outline node, 1: a crossing, 2: neither */
    const spots = [];
    for (let x = first; !used.has(x);) {
      used.add(x);
      const arrive = /** @type {Crossing} */ (nextArrival.get(x));
      spots.push(...arcSpots(outlines[x.at.path], x.at, arrive));
      const chain = chainAt.get(arrive.pt), next = chain && leaveAt.get(chain[0]);
      if (!chain || !next) return { fold: arrive.pt };
      for (let i = chain.length - 2; i > 0; i--) spots.push({ path: 0, key: 0, rank: 2, spot: { x: chain[i].x, y: chain[i].y, kind: 'node' } });
      x = next;
    }
    // The start: the lowest path's lowest node there, else its lowest crossing.
    const path = Math.min(...spots.filter((s) => s.rank < 2).map((s) => s.path));
    const rank = Math.min(...spots.filter((s) => s.path === path).map((s) => s.rank));
    let start = -1;
    for (const [i, s] of spots.entries()) if (s.rank === rank && s.path === path && (start < 0 || s.key < spots[start].key)) start = i;
    contours.push({ path, key: spots[start].key, spots: [...spots.slice(start), ...spots.slice(0, start)].map((s) => s.spot) });
  }
  contours.sort((a, b) => a.path - b.path || a.key - b.key);
  return { opened: [...new Set(events.map((x) => x.at.path))].map((path) => ({ source: outlines[path].source, contours: contours.filter((c) => c.path === path).map((c) => c.spots) })) };
}

/**
 * The outline from one crossing to the next: its nodes and handles kept, the two segments at its
 * ends cut. A cut segment's handle beside a kept node keeps its id.
 * @param {Outline} o @param {Crossing} a @param {Crossing} b
 * @returns {{ path: number, key: number, spot: Spot, rank: number }[]}
 */
function arcSpots(o, a, b) {
  const { source, segs } = o, pts = source.points, n = segs.length;
  /** @type {{ path: number, key: number, spot: Spot, rank: number }[]} */
  const out = [];
  const put = (/** @type {Spot} */ spot, /** @type {number} */ rank, key = 0) => out.push({ path: a.path, key, spot, rank });
  const handle = (/** @type {P} */ p, /** @type {Point | undefined} */ was) => put({ ...(was ? { id: was.id } : {}), x: round(p.x), y: round(p.y), kind: 'handle' }, 2);
  put({ x: a.pt.x, y: a.pt.y, kind: 'node' }, 1, a.seg + a.t);
  const single = a.seg === b.seg && b.t > a.t, count = single ? 1 : ((b.seg - a.seg + n) % n || n) + 1;
  for (let i = 0; i < count; i++) {
    const s = segs[(a.seg + i) % n], first = i === 0, last = i === count - 1;
    if (!first && !last) for (const h of s.handles) put({ keep: pts[h] }, 2);
    else {
      const c = controlsOf(source, s), inner = blossomPiece(c, first ? a.t : 0, last ? b.t : 1).slice(1, -1);
      for (const [j, p] of inner.entries()) handle(p, !last && inner.length === 2 && j === 1 ? pts[s.handles[1]] : !first && j === 0 ? pts[s.handles[0]] : undefined);
    }
    if (!last) put({ keep: pts[s.end] }, 0, (a.seg + i) % n + 1 === n ? 0 : (a.seg + i) % n + 1);
  }
  put({ x: b.pt.x, y: b.pt.y, kind: 'node' }, 1, b.seg + b.t);
  return out;
}

// ------------------------------------------------------------------ curves of any degree

/** A segment's control points: two for a line, three or four for a curve. @param {Path} path @param {Segment} s @returns {P[]} */
function controlsOf(path, s) {
  const P = path.points;
  return [P[s.start], ...(s.handles.length <= 2 ? s.handles.map((h) => P[h]) : []), P[s.end]];
}

/** A curve's blossom: de Casteljau with its own place at each level. @param {P[]} c @param {number[]} ts @returns {P} */
function blossom(c, ts) {
  let p = c;
  for (const t of ts) p = p.slice(1).map((q, i) => ({ x: p[i].x + (q.x - p[i].x) * t, y: p[i].y + (q.y - p[i].y) * t }));
  return { x: p[0].x, y: p[0].y };
}
/** @param {P[]} c @param {number} t */
const blossomPoint = (c, t) => blossom(c, c.slice(1).map(() => t));
/** The control points of a curve between two places on it. @param {P[]} c @param {number} t0 @param {number} t1 */
const blossomPiece = (c, t0, t1) => c.map((_, i) => blossom(c, c.slice(1).map((__, j) => (j < i ? t1 : t0))));
