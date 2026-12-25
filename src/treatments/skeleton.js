// The skeleton of a shape, for the flow pattern of fill with lines (GitHub #295, slice 3) and,
// joined through its junctions, for an inline (#461): the shape read as branches (strokes) between
// terminals and junctions, each with the lines across it from one wall to the other, which the
// strands are spread along; joinedSkeleton carries their centre lines through each junction.
//
//      terminal ┌─┐                    The outline is sampled densely. From each sample a ball
//               │ │  ┌────┐            grows inward until it touches the outline again (the
//               │ │╱      ╲           shrinking ball of Ma, Bae and Choi, 2012), so each sample
//               │ ●  junction│         gets a partner on the opposite wall. Along a stroke the
//               │ │        │ │         partners move steadily along the other wall; where they
//               │ │        │ │         jump, the outline has passed a junction or turned round
//               └─┘        └─┘         a terminal. A stretch of samples with steady partners is
//            terminal    terminal      a run; two runs that are each other's partners are the
//                                      two walls of one branch.
//
// A pair whose contacts lie close together along the outline (fewer than LOCAL radii apart) is a
// corner or a cap, not two walls: such samples belong to no wall, which prunes the spurs a
// skeleton grows into every convex corner. A terminal is the stretch between a branch's two
// walls: the walls run on to its two corners (a cut end) or to its tip (a round end). A junction
// is where several branches' walls end; the lines across each branch stop at the edge of the
// junction's widest inscribed circle, leaving a small open joint. A branch whose walls run all
// the way round two loops (an o) is a closed ring.
//
// Every master reads its own skeleton. Branches are ordered by where their walls sit along the
// paths (segment and fraction, the same in every compatible master) and run from that wall
// forward, so masters with the same skeleton give the same strands in the same order;
// signature() says what to compare.
//
// Source: J. Ma, S. W. Bae, S. Choi, "3D medial axis point approximation using nearest neighbors
// and the normal field", The Visual Computer 28 (2012), checked 14 December 2026; here in 2D, on
// outline samples.

import { segmentsOf, segmentCubic, flattenPath } from '../core/model.js';
import { cubicAt, polygonArea, EPS, JOIN_TURN } from '../core/geometry.js';

/** @import { Vec } from '../core/types.js' */

/**
 * A branch: its lines across, from wall a to wall b, in order from one end to the other, and
 * what each end is. A closed branch (a ring) has no ends and its first line is not repeated.
 * @typedef {{ a: Vec[], b: Vec[], closed: boolean, ends: [EndKind, EndKind], walls: [number, number] }} Branch
 * @typedef {'cut' | 'round' | 'junction' | 'none'} EndKind
 * @typedef {{ at: Vec, r: number, ends: { branch: number, side: 0 | 1 }[] }} Junction
 */

const STEPS = 12; // line pieces per curve when flattening
const SHARP = 30; // degrees: a flattened point that turns more is a corner, sampled on its own
const FAN = 10; // degrees between the samples fanned round a concave corner
const LOCAL = 4; // a pair whose contacts are fewer than this many radii apart along the outline is a corner or a cap
const FACING = Math.cos((145 * Math.PI) / 180); // contacts less than 145° apart round the ball are a corner, not two walls
const JUMP = 4; // wall samples a partner may move between neighbours and still be the same wall
const MIN_RUN = 2; // a run of fewer wall samples is noise at a junction
const SOFT = 10; // degrees: a sample this much under CORNER may have a corner beside it
const SHOULDER = 0.85; // of half the width: a blunter corner pairs with a sharp one when both lie at least this far to their own side of the axis
const STRAY = { times: 4, most: 3 }; // a point has strayed this many times as far from the middle as most lie, with no more than this many so far out: a node and its handles
const MOST = 12500; // samples along an outline, 100 times the units per em: 1.5 times the longest of 6 million glyphs in 1,351 faces
const FAR = 1e9; // units from 0, 0 along x or y, a million em: out to here n, o and v draw as they do beside 0, 0, and at 1e10 along both not all do
const CORNER = 40; // degrees: a cap's corners turn this much, measured over reach (as flowLines.js does)

/**
 * Why live lines cannot follow an outline, or null: a point with no place, or paths that take more than MOST samples, all
 * together. The work of a frame grows with that length, for a disc with its square, and one far point is enough to make
 * it endless; so it is measured first (#737, Kim's decision of 22 December 2026). Concentric lines, flow strands and the
 * inline ask this of the paths they cover, and the last two of those paths in the first master, each time all together
 * and before a part is read. skeletonOf asks it again of one part, for a reader that has not.
 * The length is measured round the nodes and handles. A curve is no longer than that, but for rounding, which grows with
 * the distance from 0, 0 until the curve is noise without end; so an outline that stands beyond FAR is refused as well.
 * @param {any[]} paths @param {number} spacing the length between two samples @param {string} [where]
 */
export function tooLarge(paths, spacing, where) {
  const all = paths.flatMap((path) => path.points.flatMap((/** @type {Vec} */ p) => [p.x, p.y]));
  const bad = all.some((v) => Math.abs(v) === Infinity) ? 'an infinite coordinate' : all.some((v) => !Number.isFinite(v)) ? 'a coordinate that is not a number' : null;
  if (bad) return `a node or handle has ${bad}, so there is no stroke to follow${where ? ` in ${where}` : ''}`;
  let length = 0;
  for (const { points: P } of paths) for (let i = 0; i < P.length; i++) { const q = P[(i + 1) % P.length]; length += Math.hypot(q.x - P[i].x, q.y - P[i].y); }
  const beyond = (/** @type {Vec} */ p) => Math.abs(p.x) > FAR || Math.abs(p.y) > FAR, outline = `the outline${where ? ` of ${where}` : ''}`;
  // The length of a path that stands out there, all or most of it, says little: its place is what to mend.
  const out = paths.find((path) => path.points.filter(beyond).length * 2 > path.points.length);
  if (length > MOST * spacing && !out) return `${outline} is too large to draw lines in: its paths together are ${Number.isFinite(length) ? `${say(length)} units long` : 'too long to measure'}, and lines can follow ${Math.round(MOST * spacing)} at most; ${mendOf(paths.flatMap((path) => path.points))}`;
  const far = (out ? [out] : paths).flatMap((path) => path.points).find(beyond);
  return far ? `${outline} stands too far from 0, 0 to draw lines in, near ${say(far.x)}, ${say(far.y)}; move it back` : null;
}

/** A length or a place in whole units, short where it is huge. @param {number} v */
const say = (v) => (Math.abs(v) < 1e15 ? Math.round(v) : v.toPrecision(3));

/** What to do about an outline that is too long: bring back the point that strayed, if one stands out. @param {Vec[]} points */
function mendOf(points) {
  const middle = (/** @type {number[]} */ list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  const x = middle(points.map((p) => p.x)), y = middle(points.map((p) => p.y)), away = points.map((p) => Math.hypot(p.x - x, p.y - y));
  const most = middle(away), strayed = away.filter((d) => d > STRAY.times * most).length, far = points[away.reduce((a, d, i) => (d > away[a] ? i : a), 0)];
  return strayed && strayed <= STRAY.most ? `bring back the node or handle near ${say(far.x)}, ${say(far.y)}, far from the others, or draw a smaller shape` : 'draw a smaller shape';
}

/**
 * The skeleton of one part: an outer path and the counters inside it.
 * @param {any[]} paths the outer path first, then its counters
 * @param {{ spacing: number, reach: number, blunt?: boolean }} o sample spacing, the length a corner's turn is measured over, and
 *   whether a blunter corner may pair with a clear one at a cap: for an inline, which follows the middle of the ends; strands
 *   run into a cap's corners, and one cut more steeply than its stem holds no room for them
 * @returns {{ branches: Branch[], junctions: Junction[], balls: Balls } | { reason: string }} balls: the inscribed ball at
 *   every outline sample (centres cx, cy and radii r), whose union is the ink, for a caller that checks what its strokes cover
 */
export function skeletonOf(paths, { spacing, reach, blunt = false }) {
  const beyond = tooLarge(paths, spacing);
  if (beyond) return { reason: beyond };
  const S = sampleLoops(paths, spacing);
  if (S.n < 8) return { reason: 'the shape is too small to follow' };
  const B = balls(S);
  const local = localPairs(S, B);
  const runs = joinSplit(S, B, runsOf(S, B, local));
  if (!runs.length) return { reason: 'the shape has no two walls to run strands between' };
  const { runOf, mate } = matesOf(S, B, runs);
  /** @type {[number, number][]} */
  const pairs = [];
  for (let k = 0; k < runs.length; k++) {
    const m = mate[k];
    if (m > k && mate[m] === k) pairs.push([k, m]);
  }
  if (!pairs.length) return { reason: 'the shape has no two walls to run strands between' };
  const paired = new Set(pairs.flat());
  // Wall A is the run that comes first along the paths; the branch runs forward along it.
  const ordered = pairs.map(([p, q]) => (before(runs[p], runs[q]) ? [p, q] : [q, p])).sort((x, y) => (before(runs[x[0]], runs[y[0]]) ? -1 : 1));
  const raw = ordered.map(([p, q]) => branchOf(S, B, local, runs, runOf, paired, p, q, reach, blunt));
  // Ends that meet at a junction: their end lines lie within each other's balls.
  const ends = raw.flatMap((b, k) => b.endBalls.map((ball, side) => ({ k, side, ball }))).filter((e) => e.ball);
  /** @type {number[]} */
  const group = ends.map((_, i) => i);
  const find = (/** @type {number} */ i) => { while (group[i] !== i) i = group[i] = group[group[i]]; return i; };
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
    const a = /** @type {{ x: number, y: number, r: number }} */ (ends[i].ball), b = /** @type {{ x: number, y: number, r: number }} */ (ends[j].ball);
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1.5 * (a.r + b.r)) group[find(i)] = find(j);
  }
  /** @type {Map<number, { x: number, y: number, r: number }>} */
  const widest = new Map();
  for (const [i, e] of ends.entries()) {
    const g = find(i);
    // The junction's widest inscribed circle: the biggest ball centred near its ends.
    const near = /** @type {{ x: number, y: number, r: number }} */ (e.ball);
    let best = widest.get(g) ?? near;
    for (let s = 0; s < S.n; s++) {
      // The radius first: few balls are wider than the widest so far, so few distances are measured.
      if (B.r[s] > best.r && Math.hypot(B.cx[s] - near.x, B.cy[s] - near.y) < near.r) best = { x: B.cx[s], y: B.cy[s], r: B.r[s] };
    }
    widest.set(g, best);
  }
  /** @type {Branch[]} */
  const branches = [];
  /** Each branch kept, by its place among those read. @type {Map<number, number>} */
  const kept = new Map();
  for (const [k, b] of raw.entries()) {
    let { a, b: bb } = b.cross;
    // Lines whose middle is inside a junction's circle are dropped, from that end inward.
    for (const side of [0, 1]) {
      if (b.ends[side] !== 'junction') continue;
      const i = ends.findIndex((e) => e.k === k && e.side === side);
      const J = /** @type {{ x: number, y: number, r: number }} */ (widest.get(find(i)));
      const inside = (/** @type {number} */ m) => Math.hypot((a[m].x + bb[m].x) / 2 - J.x, (a[m].y + bb[m].y) / 2 - J.y) < J.r;
      if (side === 0) { let m = 0; while (m < a.length && inside(m)) m++; a = a.slice(m); bb = bb.slice(m); } else { let m = a.length; while (m > 0 && inside(m - 1)) m--; a = a.slice(0, m); bb = bb.slice(0, m); }
    }
    if (a.length < 2) {
      // A piece whose two ends lie in one junction (between the halves of an X's crossing) is part of it, not a stroke.
      const [e0, e1] = [0, 1].map((side) => ends.findIndex((e) => e.k === k && e.side === side));
      if (e0 >= 0 && e1 >= 0 && find(e0) === find(e1) && raw.length > 1) continue;
      return { reason: 'a stroke is shorter than the junction it meets is wide' };
    }
    kept.set(k, branches.length);
    branches.push({ a, b: bb, closed: b.closed, ends: b.ends, walls: [runs[ordered[k][0]].loop, runs[ordered[k][1]].loop] });
  }
  if (!branches.length) return { reason: 'a stroke is shorter than the junction it meets is wide' };
  // Each junction lists the branch ends that meet there, so a reader can carry centre lines through it (joinedSkeleton).
  return { branches, balls: B, junctions: [...new Set(ends.map((_, i) => find(i)))].map((g) => {
    const J = /** @type {{ x: number, y: number, r: number }} */ (widest.get(g));
    return { at: { x: J.x, y: J.y }, r: J.r, ends: ends.flatMap((e, i) => (find(i) === g && kept.has(e.k) ? [{ branch: /** @type {number} */ (kept.get(e.k)), side: /** @type {0 | 1} */ (e.side) }] : [])) };
  }) };
}

/**
 * What must match between masters for their strands to correspond: each branch's ends and the
 * loops its walls run along, in order.
 * @param {{ branches: Branch[] }} sk
 * @param {(end: string) => string} [kind] how an end is named; a reader that draws two kinds alike gives them one name
 */
export function signature(sk, kind = (end) => end) {
  return sk.branches.map((b) => (b.closed ? `ring ${b.walls.join('/')}` : `${b.ends.map(kind).join('-')} ${b.walls.join('/')}`)).join(', ');
}

/**
 * A stroke of a joined skeleton: its centre line and the width across it at each point, from one
 * end to the other (closed: round a ring, the first point not repeated). An end is a terminal of
 * the outline (cut, round) or meets another stroke's side inside a junction (meet).
 * @typedef {{ points: Vec[], widths: number[], closed: boolean, ends: [JoinedEnd, JoinedEnd], branches: number[] }} JoinedStroke
 * @typedef {'cut' | 'round' | 'none' | 'meet'} JoinedEnd
 * @typedef {{ at: Vec, r: number, through: number[], meet: number[] }} Join
 */

/**
 * The skeleton with its joins: the centre lines carried through every junction instead of stopping
 * at its widest inscribed circle, for a treatment that follows the ink's centre line (an inline,
 * issue #461). At each junction the ends that continue each other (turning under JOIN_TURN, each ahead
 * of the other, the straightest first and near ties to the nearer pair) become one stroke through
 * it: an H's stems and a plus's two strokes run unbroken. Each end left over meets a stroke through
 * the junction where its own line, carried on, crosses it (a T's stem, an H's bar), or the
 * junction's centre when nothing runs through. A chain of branches that comes back to where it
 * started is closed. Each join lists the strokes through it and the strokes that meet it there.
 * Every piece it adds (the bridge between two paired ends, the piece carried from a meeting end)
 * must stay in the ink of the paths the skeleton was read from: a pair whose bridge would cross a
 * counter is not paired, and a meeting end whose piece would leave the ink, turn back more than
 * 60° or run past three junction radii comes back as a reason, as skeletonOf's own refusals do, so
 * nothing is drawn by guess. A bridge over 20 units must also lean off each end's line by at most
 * half the turn plus 20°, a carried piece stay within half the stroke's width of its end's line,
 * and every added piece over 20 units carry on within 30° of the way its stroke runs into it.
 * @param {{ branches: Branch[], junctions: Junction[] }} sk skeletonOf's result
 * @param {any[]} paths the paths skeletonOf read (the outer path, then its counters)
 * @returns {{ strokes: JoinedStroke[], joins: Join[], added: [Vec, Vec][] } | { reason: string }} added: the pieces it
 *   added (bridges and carried ends), as pairs of the strokes' own point objects, so a caller can test exactly those
 */
export function joinedSkeleton(sk, paths) {
  const loops = paths.map((p) => flattenPath(p, STEPS));
  /**
   * A straight piece stays in the ink: sampled every 2 units, its ends excepted (they sit on the centre line). Each sample is
   * in the ink when an odd number of loops hold it, by pointInPolygon's rule, which only counts the edges the sample's level
   * meets: so the edges at the piece's own levels are picked out once, not all of them read for every sample (#737).
   */
  const staysIn = (/** @type {Vec} */ a, /** @type {Vec} */ b) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
    if (n < 2) return true;
    // A sample's level can pass the piece's ends by a rounding error.
    const slack = 1e-9 * (1 + Math.abs(a.y) + Math.abs(b.y)), low = Math.min(a.y, b.y) - slack, high = Math.max(a.y, b.y) + slack;
    const near = loops.map((l) => l.flatMap((p, i) => { const q = l[(i + 1) % l.length]; return Math.min(p.y, q.y) <= high && Math.max(p.y, q.y) >= low ? [p, q] : []; }));
    for (let i = 1; i < n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n, y = a.y + ((b.y - a.y) * i) / n;
      let held = 0;
      for (const edges of near) {
        let w = 0;
        for (let e = 0; e < edges.length; e += 2) {
          const p = edges[e], q = edges[e + 1];
          if (p.y <= y) { if (q.y > y && (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x) > 0) w++; } else if (q.y <= y && (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x) < 0) w--;
        }
        if (w !== 0) held++;
      }
      if (held % 2 !== 1) return false;
    }
    return true;
  };
  const centres = sk.branches.map((b) => b.a.map((p, i) => ({ x: (p.x + b.b[i].x) / 2, y: (p.y + b.b[i].y) / 2 })));
  const widths = sk.branches.map((b) => b.a.map((p, i) => Math.hypot(p.x - b.b[i].x, p.y - b.b[i].y)));
  const key = (/** @type {number} */ k, /** @type {number} */ side) => 2 * k + side;
  /** The end's point and the way it points, out of the branch, read over the junction's radius. */
  const endOf = (/** @type {number} */ k, /** @type {number} */ side, /** @type {number} */ r) => {
    const c = centres[k], n = c.length;
    const at = side ? c[n - 1] : c[0];
    let i = side ? n - 2 : 1;
    while (i > 0 && i < n - 1 && Math.hypot(c[i].x - at.x, c[i].y - at.y) < r) i += side ? -1 : 1;
    const from = c[Math.max(0, Math.min(n - 1, i))], l = Math.hypot(at.x - from.x, at.y - from.y) || 1;
    return { at, dir: { x: (at.x - from.x) / l, y: (at.y - from.y) / l } };
  };
  /** @type {Map<number, number>} */
  const partner = new Map();
  for (const J of sk.junctions) {
    const ends = J.ends.map((e) => ({ ...e, ...endOf(e.branch, e.side, J.r), w: e.side ? widths[e.branch][widths[e.branch].length - 1] : widths[e.branch][0] }));
    const pairs = [];
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
      const e = ends[i], f = ends[j], u = e.dir, v = f.dir;
      // Continuing each other: one end points out of the junction the way the other points in, and
      // each lies ahead of the other. A branch's own two ends face away from each other, so they must
      // lie strictly ahead. skeletonOf merges junctions whose balls overlap (an H with a narrow
      // counter is one junction); there the tie-break below keeps a left foot from joining a right top.
      const turn = (Math.acos(Math.max(-1, Math.min(1, -(u.x * v.x + u.y * v.y)))) * 180) / Math.PI;
      const d = { x: f.at.x - e.at.x, y: f.at.y - e.at.y }, slack = e.branch === f.branch ? 0 : Math.max(e.w, f.w) / 2;
      const ahead = d.x * u.x + d.y * u.y > -slack && -(d.x * v.x + d.y * v.y) > -slack;
      // The bridge between them runs along both ends' lines: over 20 units long, it may lean off each
      // end's direction by at most half the turn plus 20°. Otherwise, in a junction skeletonOf merged,
      // a tab's end pairs with a ring's far side across the block (Fable's sweeps of PR 502 find no
      // good join past this).
      const gap = Math.hypot(d.x, d.y), lean = Math.cos(((turn / 2 + 20) * Math.PI) / 180);
      const along = gap <= 20 || ((d.x * u.x + d.y * u.y) / gap >= lean && -(d.x * v.x + d.y * v.y) / gap >= lean);
      if (turn < JOIN_TURN && ahead && along && staysIn(e.at, f.at)) pairs.push({ i, j, turn, gap });
    }
    // Straightest first; turns within 10° of each other are a tie (three collinear pieces of a bar
    // through a merged junction, or a narrow H's four stem ends), broken by the nearer pair, so the
    // middle piece is never orphaned and each stem keeps to its own side.
    pairs.sort((p, q) => Math.round(p.turn / 10) - Math.round(q.turn / 10) || p.gap - q.gap);
    const used = new Set();
    for (const { i, j } of pairs) {
      if (used.has(i) || used.has(j)) continue;
      used.add(i); used.add(j);
      const [e, f] = [ends[i], ends[j]];
      partner.set(key(e.branch, e.side), key(f.branch, f.side));
      partner.set(key(f.branch, f.side), key(e.branch, e.side));
    }
  }
  // Chains of branches: start at a branch end with no partner, else (every end paired) round a loop.
  /** @type {JoinedStroke[]} */
  const strokes = [];
  /** The pieces the joiner adds, as pairs of point objects: bridges through junctions and carried ends. @type {[Vec, Vec][]} */
  const added = [];
  const strokeOf = new Int32Array(sk.branches.length).fill(-1);
  const walk = (/** @type {number} */ k0, /** @type {number} */ in0) => {
    /** @type {Vec[]} */ const points = [];
    /** @type {number[]} */ const ws = [];
    const branches = [];
    let k = k0, side = in0, closed = false;
    for (;;) {
      strokeOf[k] = strokes.length;
      branches.push(k);
      const c = side ? [...centres[k]].reverse() : centres[k], w = side ? [...widths[k]].reverse() : widths[k];
      if (points.length) added.push([points[points.length - 1], c[0]]); // the bridge through a junction
      points.push(...c); ws.push(...w);
      const next = partner.get(key(k, 1 - side));
      if (next == null) break;
      const k2 = next >> 1;
      if (k2 === k0 && (next & 1) === in0) { closed = true; added.push([points[points.length - 1], points[0]]); break; }
      if (strokeOf[k2] >= 0) break;
      k = k2; side = next & 1;
    }
    const kind = (/** @type {number} */ b, /** @type {number} */ s) => /** @type {JoinedEnd} */ (sk.branches[b].ends[s] === 'junction' ? 'meet' : sk.branches[b].ends[s]);
    /** @type {[JoinedEnd, JoinedEnd]} */
    const ends = closed ? ['none', 'none'] : [kind(k0, in0), kind(k, 1 - side)];
    strokes.push({ points, widths: ws, closed, ends, branches });
  };
  for (const [k, b] of sk.branches.entries()) {
    if (strokeOf[k] >= 0) continue;
    if (b.closed) { strokeOf[k] = strokes.length; strokes.push({ points: [...centres[k]], widths: [...widths[k]], closed: true, ends: ['none', 'none'], branches: [k] }); continue; }
    if (!partner.has(key(k, 0))) walk(k, 0);
    else if (!partner.has(key(k, 1))) walk(k, 1);
  }
  for (let k = 0; k < sk.branches.length; k++) if (strokeOf[k] < 0) walk(k, 0);

  // Each end left over meets a stroke through its junction, or the junction's centre.
  /** @type {Join[]} */
  const joins = [];
  for (const J of sk.junctions) {
    const through = [...new Set(J.ends.filter((e) => partner.has(key(e.branch, e.side))).map((e) => strokeOf[e.branch]))];
    const meet = [];
    for (const e of J.ends) {
      if (partner.has(key(e.branch, e.side))) continue;
      const s = strokes[strokeOf[e.branch]];
      const { at, dir } = endOf(e.branch, e.side, J.r);
      let to = { ...J.at }, best = Infinity;
      for (const t of through) {
        const hit = meetOn(strokes[t].points, strokes[t].closed, t === strokeOf[e.branch], at, dir, J);
        if (hit && hit.d < best) { best = hit.d; to = hit.p; }
      }
      // A carried piece that turns back, runs far or leaves the ink is a guess, not a join: say so rather than draw it.
      const cx = to.x - at.x, cy = to.y - at.y, cl = Math.hypot(cx, cy);
      // It must also stay on the end's own line, to within half the stroke's width (a tab's end in a
      // merged junction is otherwise carried sideways onto a ring's far side).
      const side = Math.abs(cx * dir.y - cy * dir.x), ew = (s.points[0] === at ? s.widths[0] : s.widths[s.widths.length - 1]) / 2;
      if (cl > 1 && ((cx * dir.x + cy * dir.y) / cl < Math.cos(Math.PI / 3) || cl > 3 * J.r || side > ew || !staysIn(at, to))) {
        return { reason: `a stroke ending near ${Math.round(at.x)}, ${Math.round(at.y)} has no clear stroke to meet in its junction` };
      }
      // The end is the stroke's first point or its last, whichever lies at this junction.
      const first = s.points[0] === at, w = first ? s.widths[0] : s.widths[s.widths.length - 1];
      // An end carried onto a point the stroke already ends at (an earlier end lengthened it there) adds nothing.
      if (cl > 1e-6) {
        if (first) { s.points.unshift(to); s.widths.unshift(w); } else { s.points.push(to); s.widths.push(w); }
        added.push([at, to]);
      }
      meet.push(strokeOf[e.branch]);
    }
    joins.push({ at: { ...J.at }, r: J.r, through, meet });
  }
  // Last, every piece over 20 units the joiner added (a bridge or a carried end) must carry on the way its stroke
  // runs into it, read over the 8 units before it, to within 30°. An end's direction read over a
  // junction's radius can be misread near a corner or on a tight curve (a tab on a ring); a piece
  // that bends is refused, as Kim chose on 17 December 2026 once a bounded round left such joins
  // (Fable's measure: no right join bends this way, almost every wrong one does).
  for (const [a, b] of added) {
    const st = strokes.find((x) => x.points.includes(a) && x.points.includes(b));
    if (!st) continue;
    const P = st.points, n = P.length;
    for (const [at, other] of [[a, b], [b, a]]) {
      const i = P.indexOf(at), o = P.indexOf(other);
      // Walk away from the piece: the neighbour of at that is not other.
      const step = (o === (i + 1) % n) ? -1 : 1;
      let k = i, run = 0;
      while (run < LEAD) {
        const next = k + step;
        if (!st.closed && (next < 0 || next >= n)) break;
        k = (next + n) % n;
        if (k === i || k === o) break;
        run = Math.hypot(P[k].x - at.x, P[k].y - at.y);
      }
      if (run < LEAD / 2) continue; // nothing runs into this side (a meeting end's far point)
      const q = P[k], ux = at.x - q.x, uy = at.y - q.y, vx = other.x - at.x, vy = other.y - at.y;
      const cos = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
      if (Math.hypot(vx, vy) > ADDED && cos < Math.cos((BEND * Math.PI) / 180)) return { reason: `a join near ${Math.round(at.x)}, ${Math.round(at.y)} bends more than ${BEND}° off its stroke; its junction cannot be read` };
    }
  }
  return { strokes, joins, added };
}

const ADDED = 20; // units: an added piece shorter than this is too short to read a bend from
const LEAD = 8; // units of stroke a piece's direction is read against (16 cuts a ring's corner near the end)
const BEND = 30; // degrees: an added piece may turn this much off its stroke

/**
 * Where a ray from an end crosses a stroke's centre line, within twice the junction's radius of
 * the end or of the junction's centre (an acute meeting, as at an A's apex, crosses far from the
 * end): the nearest crossing ahead, else the line's point nearest the end. A closed line includes
 * its closing segment. The segments that hold the end itself are skipped, and an end's own stroke
 * gives no nearest point, so an end that meets its own stroke (the bowl of a 6 meeting its stem)
 * is never met at or beside its own point.
 * @param {Vec[]} line @param {boolean} closed @param {boolean} own @param {Vec} at @param {Vec} dir @param {{ at: Vec, r: number }} J
 * @returns {{ p: Vec, d: number } | null}
 */
function meetOn(line, closed, own, at, dir, J) {
  /** @type {{ p: Vec, d: number } | null} */
  let hit = null, near = null;
  const n = closed ? line.length : line.length - 1, reach = 2 * J.r;
  // lineIntersection and lineNearest in plain numbers, since this reads every segment of a stroke for each end (#737).
  for (let i = 0; i < n; i++) {
    const a = line[i], b = line[(i + 1) % line.length];
    if (a === at || b === at) continue;
    const dx = b.x - a.x, dy = b.y - a.y, den = dir.x * dy - dir.y * dx;
    if (!(Math.abs(den) < EPS)) {
      const ox = a.x - at.x, oy = a.y - at.y, s = (ox * dy - oy * dx) / den, u = (ox * dir.y - oy * dir.x) / den;
      if (s > 1e-6 && u >= 0 && u <= 1 && (!hit || s < hit.d)) {
        const p = { x: at.x + dir.x * s, y: at.y + dir.y * s };
        if (s <= reach || Math.hypot(p.x - J.at.x, p.y - J.at.y) <= reach) hit = { p, d: s };
      }
    }
    if (own) continue;
    const l2 = dx * dx + dy * dy, t = l2 < EPS ? 0 : Math.min(1, Math.max(0, ((at.x - a.x) * dx + (at.y - a.y) * dy) / l2));
    const px = a.x + dx * t, py = a.y + dy * t, distance = Math.hypot(px - at.x, py - at.y);
    if (distance <= reach && (!near || distance < near.d)) near = { p: { x: px, y: py }, d: distance };
  }
  // A crossing ahead beats any nearest point, on this stroke or another through the junction.
  return hit ?? (near && { p: near.p, d: 1e6 + near.d });
}

/**
 * The outline sampled every spacing units, each sample with its inward normal: outer loop
 * counterclockwise and counters clockwise, so the inside is always on the left. A corner sharper
 * than SHARP° is a sample of its own; a concave one gets a fan of samples whose normals turn
 * from one side's to the other's, so the balls sweep round it. Sampling starts at each path's
 * first node.
 * @param {any[]} paths @param {number} spacing
 */
function sampleLoops(paths, spacing) {
  // The samples go straight into typed arrays, doubled as they fill (#737).
  let cap = 1024, n = 0;
  let x = new Float64Array(cap), y = new Float64Array(cap), nx = new Float64Array(cap), ny = new Float64Array(cap), loop = new Int32Array(cap), s = new Float64Array(cap), u = new Float64Array(cap);
  /** @template {Float64Array | Int32Array} T @param {T} a @returns {T} */
  const grown = (a) => { const b = /** @type {T} */ (a instanceof Int32Array ? new Int32Array(2 * cap) : new Float64Array(2 * cap)); b.set(a); return b; };
  const put = (/** @type {number} */ px, /** @type {number} */ py, /** @type {number} */ qx, /** @type {number} */ qy, /** @type {number} */ l, /** @type {number} */ sv, /** @type {number} */ uv) => {
    if (n === cap) { x = grown(x); y = grown(y); nx = grown(nx); ny = grown(ny); loop = grown(loop); s = grown(s); u = grown(u); cap *= 2; }
    x[n] = px; y[n] = py; nx[n] = qx; ny[n] = qy; loop[n] = l; s[n] = sv; u[n] = uv; n++;
  };
  /** @type {number[]} */ const first = [], count = [], total = [];
  /** @type {{ pts: Vec[], cum: number[] }[]} each loop's whole polyline, with its length to each point */ const flat = [];
  for (const [L, path] of paths.entries()) {
    /** @type {Vec[]} */ let pts = [];
    /** @type {number[]} */ let us = [];
    const segs = segmentsOf(path);
    for (const [k, seg] of segs.entries()) {
      const c = segmentCubic(path, seg);
      const steps = seg.type === 'line' ? 1 : STEPS;
      for (let i = 0; i < steps; i++) {
        const p = i ? cubicAt(c, i / steps) : { x: c[0].x, y: c[0].y };
        const last = pts[pts.length - 1];
        if (last && Math.hypot(p.x - last.x, p.y - last.y) < 1e-6) continue;
        pts.push(p); us.push(k + i / steps);
      }
    }
    while (pts.length > 1 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-6) { pts.pop(); us.pop(); }
    if (pts.length < 3) continue;
    const want = L === 0 ? 1 : -1;
    // Positions along the path run from 0 at its first node round to segs.length back at it;
    // reversed, they run down from segs.length, so they still change steadily along the loop.
    let wrap = segs.length;
    if (Math.sign(polygonArea(pts)) !== want) {
      pts = [pts[0], ...pts.slice(1).reverse()];
      us = [segs.length, ...us.slice(1).reverse()];
      wrap = 0;
    }
    const m = pts.length;
    const left = (/** @type {number} */ i) => {
      const a = pts[i], b = pts[(i + 1) % m], l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: -(b.y - a.y) / l, y: (b.x - a.x) / l };
    };
    const turn = pts.map((_, i) => {
      const a = pts[(i - 1 + m) % m], p = pts[i], b = pts[(i + 1) % m];
      const ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y;
      return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * (180 / Math.PI);
    });
    const anchors = pts.map((_, i) => i).filter((i) => i === 0 || Math.abs(turn[i]) > SHARP);
    first.push(n);
    let arc = 0;
    for (const [ai, i] of anchors.entries()) {
      const j = anchors[(ai + 1) % anchors.length] === 0 && ai === anchors.length - 1 ? m : anchors[ai + 1] ?? m;
      // The anchor itself: one sample, or a fan round a concave corner.
      const n1 = left((i - 1 + m) % m), n2 = left(i);
      if (turn[i] < -SHARP) {
        const k = Math.ceil(-turn[i] / FAN) + 1, a = (turn[i] * Math.PI) / 180;
        for (let f = 0; f < k; f++) {
          const t = (a * f) / (k - 1), c = Math.cos(t), sn = Math.sin(t);
          put(pts[i].x, pts[i].y, n1.x * c - n1.y * sn, n1.x * sn + n1.y * c, L, arc, us[i]);
        }
      } else {
        const bx = n1.x + n2.x, by = n1.y + n2.y, l = Math.hypot(bx, by) || 1;
        put(pts[i].x, pts[i].y, bx / l, by / l, L, arc, us[i]);
      }
      // Evenly along the polyline to the next anchor.
      /** @type {number[]} */ const cum = [0];
      for (let q = i; q < j; q++) { const a = pts[q % m], b = pts[(q + 1) % m]; cum.push(cum[cum.length - 1] + Math.hypot(b.x - a.x, b.y - a.y)); }
      const len = cum[cum.length - 1];
      const pieces = Math.max(1, Math.round(len / spacing));
      let q = 0;
      for (let k = 1; k < pieces; k++) {
        const d = (k / pieces) * len;
        while (q < cum.length - 2 && cum[q + 1] < d) q++;
        const a = pts[(i + q) % m], b = pts[(i + q + 1) % m], t = (d - cum[q]) / (cum[q + 1] - cum[q] || 1);
        // Each piece of the polyline is straight, so its samples share its normal.
        const na = left((i + q) % m);
        const ua = us[(i + q) % m], ub = (i + q + 1) % m === 0 ? wrap : us[(i + q + 1) % m];
        put(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, na.x, na.y, L, arc + d, ua + (ub - ua) * t);
      }
      arc += len;
    }
    count.push(n - first[first.length - 1]);
    total.push(arc);
    /** @type {number[]} */ const cum = [0];
    for (let i = 0; i < m; i++) { const a = pts[i], b = pts[(i + 1) % m]; cum.push(cum[i] + Math.hypot(b.x - a.x, b.y - a.y)); }
    flat.push({ pts, cum });
  }
  return { x: x.slice(0, n), y: y.slice(0, n), nx: nx.slice(0, n), ny: ny.slice(0, n), loop: loop.slice(0, n), s: s.slice(0, n), u: u.slice(0, n), first, count, total, flat, n };
}

/** @typedef {ReturnType<typeof sampleLoops>} Samples */
/** @typedef {ReturnType<typeof balls>} Balls */

/**
 * The shrinking ball at every sample: start with a ball bigger than the shape, tangent at the
 * sample; while another sample lies inside it, shrink it to the ball through that sample. The
 * last sample it shrank to is the partner. Nearest samples come from a grid over the shape.
 * @param {Samples} S
 */
function balls(S) {
  const { n, x, y, nx, ny } = S;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { if (x[i] < x0) x0 = x[i]; if (x[i] > x1) x1 = x[i]; if (y[i] < y0) y0 = y[i]; if (y[i] > y1) y1 = y[i]; }
  const size = Math.max(x1 - x0, y1 - y0, 1e-6) / 24;
  const W = Math.floor((x1 - x0) / size) + 1, H = Math.floor((y1 - y0) / size) + 1;
  const cx = (/** @type {number} */ v) => Math.min(W - 1, Math.max(0, Math.floor((v - x0) / size)));
  const cy = (/** @type {number} */ v) => Math.min(H - 1, Math.max(0, Math.floor((v - y0) / size)));
  // Each cell's samples side by side, latest first (#737): the order a list built by pushing each onto its cell's head
  // reads them in, so ties fall as they did.
  const cellOf = new Int32Array(n), start = new Int32Array(W * H + 1);
  for (let i = 0; i < n; i++) start[(cellOf[i] = cy(y[i]) * W + cx(x[i])) + 1]++;
  for (let c = 0; c < W * H; c++) start[c + 1] += start[c];
  const fill = start.slice(0, W * H), id = new Int32Array(n), gxs = new Float64Array(n), gys = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) { const e = fill[cellOf[i]]++; id[e] = i; gxs[e] = x[i]; gys[e] = y[i]; }
  // And the box round each cell's own samples, which lie along the outline and fill few cells' width: no sample in a
  // cell is nearer than that box, worked out from the same coordinates, so a cell whose box is no nearer than the
  // nearest so far holds nothing to find.
  const box = new Float64Array(4 * W * H);
  for (let c = 0; c < W * H; c++) {
    let lx = Infinity, hx = -Infinity, ly = Infinity, hy = -Infinity;
    for (let e = start[c]; e < start[c + 1]; e++) { lx = Math.min(lx, gxs[e]); hx = Math.max(hx, gxs[e]); ly = Math.min(ly, gys[e]); hy = Math.max(hy, gys[e]); }
    box[4 * c] = lx; box[4 * c + 1] = hx; box[4 * c + 2] = ly; box[4 * c + 3] = hy;
  }
  /** The sample the last search found, or -1. */
  let nearAt = -1;
  // A cell's edge is computed, so a sample can lie past it by a rounding error.
  const slack = size * 1e-9;
  /**
   * The sample nearest (qx, qy) and no farther than within, other than any at (px, py); at is -1
   * when there is none. A caller only asks whether a sample lies inside its ball, so cells wholly
   * outside the ball, or farther than the nearest sample so far, are not read (issue #529). Returns the distance, and
   * leaves the sample in nearAt.
   */
  const nearest = (/** @type {number} */ qx, /** @type {number} */ qy, /** @type {number} */ px, /** @type {number} */ py, /** @type {number} */ within) => {
    let best = within * within * (1 + 1e-9), at = -1;
    const gx = cx(qx), gy = cy(qy);
    // Cells r rings out are at least (r - 1) cells away, and as far again as the query lies inside its own cell from
    // its nearest edge (none when it lies outside the grid); stop once nothing there can be nearer.
    const inset = Math.max(0, Math.min(qx - x0 - gx * size, x0 + (gx + 1) * size - qx, qy - y0 - gy * size, y0 + (gy + 1) * size - qy) - slack);
    for (let r = 0; r < Math.max(W, H); r++) {
      if (r > 0 && best <= ((r - 1) * size + inset) ** 2) break;
      // Only the ring's own cells, in the same order as a scan of its square (so ties fall the same way).
      for (let i = Math.max(0, gx - r); i <= Math.min(W - 1, gx + r); i++) {
        const ax = Math.max(x0 + i * size - qx, qx - x0 - (i + 1) * size, 0) - slack;
        if (ax > 0 && ax * ax > best) continue;
        for (let j = gy - r, step = i === gx - r || i === gx + r ? 1 : 2 * r; j <= gy + r; j += step) {
          if (j < 0 || j >= H) continue;
          const ay = Math.max(y0 + j * size - qy, qy - y0 - (j + 1) * size, 0) - slack;
          if (ay > 0 && ay * ay > best) continue;
          const c = j * W + i, from = start[c], end = start[c + 1];
          if (from === end || Math.max(box[4 * c] - qx, qx - box[4 * c + 1], 0) ** 2 + Math.max(box[4 * c + 2] - qy, qy - box[4 * c + 3], 0) ** 2 >= best) continue;
          for (let e = from; e < end; e++) {
            const sx = gxs[e], sy = gys[e], d = (sx - qx) ** 2 + (sy - qy) ** 2;
            if (d < best && !(Math.abs(sx - px) < 1e-9 && Math.abs(sy - py) < 1e-9)) { best = d; at = id[e]; }
          }
        }
      }
    }
    nearAt = at;
    return Math.sqrt(best);
  };
  const R = new Float64Array(n), CX = new Float64Array(n), CY = new Float64Array(n), partner = new Int32Array(n).fill(-1);
  const TX = new Float64Array(n), TY = new Float64Array(n), TS = new Float64Array(n);
  const big = Math.hypot(x1 - x0, y1 - y0);
  let guess = big;
  for (let i = 0; i < n; i++) {
    // Start from a ball a little bigger than the last one, and double it while it is empty: a
    // ball that holds no sample cannot shrink, so it would stop too small.
    let r = Math.min(big, 2 * guess), mate = -1;
    /** The search that stopped the growing, kept for the first shrink, which asks the same. */
    let foundAt = -1, foundD = 0;
    while (r < big) {
      const d = nearest(x[i] + nx[i] * r, y[i] + ny[i] * r, x[i], y[i], r);
      if (nearAt >= 0 && d < r) { foundAt = nearAt; foundD = d; break; }
      r = Math.min(big, 2 * r);
    }
    for (let it = 0; it < 60; it++) {
      const qx = x[i] + nx[i] * r, qy = y[i] + ny[i] * r;
      let at, d;
      if (it === 0 && foundAt >= 0) { at = foundAt; d = foundD; } else { d = nearest(qx, qy, x[i], y[i], r); at = nearAt; }
      if (at < 0 || d >= r * (1 - 1e-9)) break;
      const dx = x[at] - x[i], dy = y[at] - y[i], dn = dx * nx[i] + dy * ny[i];
      if (!(dn > 1e-12)) break;
      const r2 = (dx * dx + dy * dy) / (2 * dn);
      if (!(r2 < r)) break;
      r = r2; mate = at;
    }
    // At a fanned corner every sample sits on one point: the partner is the one facing the ball.
    if (mate >= 0) {
      const ox = x[mate], oy = y[mate], bx = x[i] + nx[i] * r - ox, by = y[i] + ny[i] * r - oy;
      let lo = mate, hi = mate;
      while (lo > 0 && x[lo - 1] === ox && y[lo - 1] === oy) lo--;
      while (hi < n - 1 && x[hi + 1] === ox && y[hi + 1] === oy) hi++;
      for (let k = lo; k <= hi; k++) if (nx[k] * bx + ny[k] * by > nx[mate] * bx + ny[mate] * by) mate = k;
    }
    guess = Math.max(r, size / 4);
    R[i] = r; CX[i] = x[i] + nx[i] * r; CY[i] = y[i] + ny[i] * r; partner[i] = mate;
    // Where the ball touches the other wall: the nearest point to its centre on the outline
    // either side of the partner sample, not the sample itself, so lines across do not zigzag.
    if (mate >= 0) {
      const L = S.loop[mate], f = S.first[L], c = S.count[L], t = S.total[L];
      let best = Infinity;
      for (let step = -1; step <= 1; step += 2) {
        // The neighbour that side, past any samples on the same point (a fan).
        let k = mate;
        for (let g = 0; g < c && x[k] === x[mate] && y[k] === y[mate]; g++) k = f + ((k - f + step + c) % c);
        const ax = x[mate], ay = y[mate], dx = x[k] - ax, dy = y[k] - ay, l2 = dx * dx + dy * dy;
        const w = l2 ? Math.max(0, Math.min(1, ((CX[i] - ax) * dx + (CY[i] - ay) * dy) / l2)) : 0;
        const px = ax + dx * w, py = ay + dy * w, d = (px - CX[i]) ** 2 + (py - CY[i]) ** 2;
        if (d < best) { best = d; TX[i] = px; TY[i] = py; TS[i] = (((S.s[mate] + step * w * Math.sqrt(l2)) % t) + t) % t; }
      }
    }
  }
  return { r: R, cx: CX, cy: CY, partner, tx: TX, ty: TY, ts: TS };
}

/**
 * Which samples pair with a point near them along the same loop, or with one that does not face
 * them across the ball: a convex corner's spur or a cap. They belong to no wall.
 * @param {Samples} S @param {Balls} B
 */
function localPairs(S, B) {
  const out = new Uint8Array(S.n);
  for (let i = 0; i < S.n; i++) {
    const j = B.partner[i];
    if (j < 0) { out[i] = 1; continue; }
    // Two walls touch the ball on opposite sides; a corner's two sides touch it at an angle.
    const ax = S.x[i] - B.cx[i], ay = S.y[i] - B.cy[i], bx = S.x[j] - B.cx[i], by = S.y[j] - B.cy[i];
    if ((ax * bx + ay * by) / ((Math.hypot(ax, ay) * Math.hypot(bx, by)) || 1) > FACING) { out[i] = 1; continue; }
    if (S.loop[j] !== S.loop[i]) continue;
    const t = S.total[S.loop[i]], d = Math.abs(S.s[j] - S.s[i]);
    if (Math.min(d, t - d) < LOCAL * B.r[i]) out[i] = 1;
  }
  return out;
}

/**
 * A run: a stretch of one loop whose wall samples (core) have partners moving steadily along
 * another stretch. all holds every sample from its first wall sample to its last, cap and corner
 * samples between them included.
 * @typedef {{ loop: number, start: number, end: number, core: number[], all: number[], cyclic: boolean, key: number }} Run
 */

/**
 * The runs of every loop.
 * @param {Samples} S @param {Balls} B @param {Uint8Array} local
 * @returns {Run[]}
 */
function runsOf(S, B, local) {
  // Wall samples counted along each loop, so a partner's move skips corners and caps between.
  const wallIndex = new Int32Array(S.n), walls = S.first.map(() => 0);
  // The samples fanned round one corner count once.
  for (let i = 0; i < S.n; i++) {
    const same = i > 0 && S.loop[i - 1] === S.loop[i] && S.x[i - 1] === S.x[i] && S.y[i - 1] === S.y[i];
    if (!local[i] && !same) walls[S.loop[i]]++;
    wallIndex[i] = walls[S.loop[i]];
  }
  const offset = (/** @type {number} */ L, /** @type {number} */ a, /** @type {number} */ b) => (((b - a) % S.count[L]) + S.count[L]) % S.count[L];
  /** Whether sample i carries on the run from prev to start. */
  const carries = (/** @type {number} */ start, /** @type {number} */ prev, /** @type {number} */ i) => {
    const p = B.partner[prev], q = B.partner[i];
    if (p < 0 || q < 0 || S.loop[p] !== S.loop[q]) return false;
    const L = S.loop[q], d = Math.abs(wallIndex[p] - wallIndex[q]);
    if (Math.min(d, walls[L] - d) > JUMP) return false;
    // Turning round a terminal, the partners come back along the run itself.
    if (L === S.loop[i] && offset(L, start - S.first[L], q - S.first[L]) <= offset(L, start - S.first[L], i - S.first[L])) return false;
    return true;
  };
  /** @type {Run[]} */
  const runs = [];
  for (let L = 0; L < S.first.length; L++) {
    const f = S.first[L], c = S.count[L];
    /** @type {Run[]} */
    const mine = [];
    /** @type {Run | null} */
    let cur = null;
    for (let k = 0; k < c; k++) {
      const i = f + k;
      if (local[i]) continue;
      if (cur && carries(cur.start, cur.end, i)) { cur.end = i; cur.core.push(i); continue; }
      cur = { loop: L, start: i, end: i, core: [i], all: [], cyclic: false, key: 0 };
      mine.push(cur);
    }
    // The run that ends the loop may carry on into the one that starts it.
    if (mine.length > 1) {
      const last = /** @type {Run} */ (mine[mine.length - 1]), head = mine[0];
      if (carries(last.start, last.end, head.start)) {
        head.core = [...last.core, ...head.core]; head.start = last.start; mine.pop();
      }
    } else if (mine.length === 1) {
      const r = mine[0];
      if (r.core.length === S.count[L] - local.slice(f, f + c).reduce((a, b) => a + b, 0) && carries(r.start, r.end, r.start)) r.cyclic = true;
    }
    for (const r of mine) {
      if (r.core.length < MIN_RUN) continue;
      for (let k = 0, len = r.cyclic ? c : offset(L, r.start, r.end) + 1; k < len; k++) r.all.push(f + ((r.start - f + k) % c));
      r.key = L * 1e6 + S.u[r.core[r.core.length >> 1]];
      runs.push(r);
    }
  }
  return runs;
}

/**
 * Which run each sample lies in, and each run's partner run: the one most of its samples' partners fall in.
 * @param {Samples} S @param {Balls} B @param {Run[]} runs
 */
function matesOf(S, B, runs) {
  const runOf = new Int32Array(S.n).fill(-1);
  for (const [k, r] of runs.entries()) for (const i of r.all) runOf[i] = k;
  const mate = runs.map((r) => {
    const votes = new Map();
    for (const i of r.core) { const m = runOf[B.partner[i]]; if (m >= 0) votes.set(m, (votes.get(m) ?? 0) + 1); }
    let best = -1, most = 0;
    for (const [m, v] of votes) if (v > most) { most = v; best = m; }
    return best;
  });
  return { runOf, mate };
}

/**
 * The runs with every wall that was split put together again. Round a bend the partners of an inner wall can move by
 * more than JUMP from one sample to the next while the outer wall goes on: the outer wall then took the longest part alone,
 * and the stroke along the others was left out (#683). Two runs that follow each other on a loop within JUMP samples are one
 * wall when both face the same run. Where both facing walls are split, joining one lets the other join, so it goes on until none does.
 * @param {Samples} S @param {Balls} B @param {Run[]} runs in the order of their loops
 */
function joinSplit(S, B, runs) {
  for (;;) {
    const out = joinOnce(S, B, runs);
    if (out.length === runs.length) return out;
    runs = out;
  }
}

/** One pass of joinSplit, on the partners the runs have now. @param {Samples} S @param {Balls} B @param {Run[]} runs @returns {Run[]} */
function joinOnce(S, B, runs) {
  const { mate } = matesOf(S, B, runs);
  /** @type {Run[]} */
  const out = [];
  for (let L = 0; L < S.first.length; L++) {
    const f = S.first[L], c = S.count[L], ks = runs.flatMap((r, k) => (r.loop === L ? [k] : []));
    /** Whether the nth run goes on where the one before it on the loop stops. */
    const goesOn = (/** @type {number} */ n) => { const j = ks[(n - 1 + ks.length) % ks.length], k = ks[n % ks.length]; return (runs[k].start - runs[j].end + c) % c <= JUMP && mate[k] === mate[j]; };
    // Begin where a wall begins, so one split where its path starts is joined too; where none does, the runs, or the one run, go all the way round.
    const head = ks.findIndex((_, n) => !goesOn(n)), cyclic = ks.length > 0 && head < 0;
    /** @type {number[][]} */
    const walls = [];
    for (let n = 0; n < ks.length; n++) { const at = Math.max(head, 0) + n, k = ks[at % ks.length]; if (n && goesOn(at)) walls[walls.length - 1].push(k); else walls.push([k]); }
    for (const w of walls) {
      const r = runs[w[0]], end = runs[w[w.length - 1]].end;
      if (w.length === 1 && !cyclic) { out.push(r); continue; }
      const core = w.flatMap((k) => runs[k].core), all = [];
      for (let m = 0, len = cyclic ? c : ((end - r.start + c) % c) + 1; m < len; m++) all.push(f + ((r.start - f + m) % c));
      out.push({ ...r, end, core, all, cyclic, key: L * 1e6 + S.u[core[core.length >> 1]] });
    }
  }
  return out;
}

/** Whether run p comes before run q along the paths. @param {Run} p @param {Run} q */
const before = (p, q) => p.key < q.key;

/**
 * One branch from its two walls: the lines across it, the kind of each end, and the ball at each
 * end that is a junction.
 * @param {Samples} S @param {Balls} B @param {Uint8Array} local @param {Run[]} runs @param {Int32Array} runOf @param {Set<number>} paired
 * @param {number} pa @param {number} pb @param {number} reach @param {boolean} blunt
 */
function branchOf(S, B, local, runs, runOf, paired, pa, pb, reach, blunt) {
  const A = runs[pa], Bw = runs[pb];
  const pos = (/** @type {number} */ i) => ({ x: S.x[i], y: S.y[i] });
  const closed = A.cyclic && Bw.cyclic;
  // Fractions along each wall: A forward from its start, B backward from its end.
  const arc = (/** @type {number} */ L, /** @type {number} */ from, /** @type {number} */ to) => { const t = S.total[L], d = S.s[to] - S.s[from]; return ((d % t) + t) % t; };
  // A wall can run all the way round a counter from a corner back to the same corner (a P's bowl): a whole lap, not none.
  const lengthOf = (/** @type {Run} */ r) => arc(r.loop, r.start, r.end) || (r.all.length > S.count[r.loop] / 2 ? S.total[r.loop] : 0);
  const lenA = closed ? S.total[A.loop] : lengthOf(A), lenB = closed ? S.total[Bw.loop] : lengthOf(Bw);
  const originB = closed ? B.partner[A.start] : Bw.end;
  // The same, from a length along the loop (where a ball touches between samples).
  const along = (/** @type {number} */ L, /** @type {number} */ from, /** @type {number} */ to) => { const t = S.total[L], d = to - from; return ((d % t) + t) % t; };
  const tAs = (/** @type {number} */ sv) => along(A.loop, S.s[A.start], sv) / (lenA || 1);
  const tBs = (/** @type {number} */ sv) => along(Bw.loop, sv, S.s[originB]) / (lenB || 1);
  const tA = (/** @type {number} */ i) => tAs(S.s[i]);
  const tB = (/** @type {number} */ j) => tBs(S.s[j]);
  /** @type {{ a: Vec, b: Vec, ta: number, tb: number }[]} */
  let lines = [];
  // From each wall's samples to their partners on the other, filling corners and caps inside a
  // wall by interpolating the partners either side.
  const side = (/** @type {Run} */ own, /** @type {number} */ other, /** @type {boolean} */ isA) => {
    const ts = own.all.map((i) => (isA ? tA(i) : tB(i)));
    const line = (/** @type {number} */ k, /** @type {Vec} */ q, /** @type {number} */ t) => { const p = pos(own.all[k]); return isA ? { a: p, b: q, ta: ts[k], tb: t } : { a: q, b: p, ta: t, tb: ts[k] }; };
    const found = own.all.map((i, k) => {
      const j = B.partner[i];
      if (j < 0 || runOf[j] !== other || local[i]) return null; // a sample between a run's first and last is a wall sample of it, or local
      return line(k, { x: B.tx[i], y: B.ty[i] }, isA ? tBs(B.ts[i]) : tAs(B.ts[i]));
    });
    let prev = -1;
    for (let k = 0; k < found.length; k++) {
      const f1 = found[k], f0 = found[prev];
      if (!f1) continue;
      if (f0 && k - prev > 1) {
        // The partner's side of each, and how far along its wall.
        const [p0, t0, p1, t1] = isA ? [f0.b, f0.tb, f1.b, f1.tb] : [f0.a, f0.ta, f1.a, f1.ta];
        for (let m = prev + 1; m < k; m++) {
          const w = (ts[m] - ts[prev]) / (ts[k] - ts[prev] || 1);
          found[m] = line(m, { x: p0.x + (p1.x - p0.x) * w, y: p0.y + (p1.y - p0.y) * w }, t0 + (t1 - t0) * w);
        }
      }
      prev = k;
    }
    for (const f of found) if (f) lines.push(f);
  };
  side(A, pb, true);
  if (!closed) side(Bw, pa, false);
  if (closed) {
    // Round a ring, the partners' fractions wrap: keep each within half a turn of the last.
    let last = lines.length ? lines[0].tb : 0;
    for (const l of lines) { while (l.tb < last - 0.5) l.tb += 1; while (l.tb > last + 0.5) l.tb -= 1; last = l.tb; }
    lines.sort((p, q) => p.ta - q.ta);
  } else lines.sort((p, q) => p.ta + p.tb - (q.ta + q.tb));
  // Lines that run back along either wall would cross their neighbours: keep a steady chain.
  /** @type {typeof lines} */
  const steady = [];
  for (const l of lines) {
    const p = steady[steady.length - 1];
    if (p && (l.ta < p.ta - 1e-9 || l.tb < p.tb - 1e-9)) continue;
    if (p && Math.hypot(l.a.x - p.a.x, l.a.y - p.a.y) + Math.hypot(l.b.x - p.b.x, l.b.y - p.b.y) < 1e-6) continue;
    steady.push(l);
  }
  lines = steady;
  /** @type {[EndKind, EndKind]} */
  const ends = ['none', 'none'];
  /** @type {({ x: number, y: number, r: number } | null)[]} */
  const endBalls = [null, null];
  let a = lines.map((l) => l.a), b = lines.map((l) => l.b);
  if (!closed && lines.length) {
    // End 0 lies between B's end and A's start; end 1 between A's end and B's start.
    for (const e of /** @type {const} */ ([0, 1])) {
      const from = e === 0 ? Bw.end : A.end, to = e === 0 ? A.start : Bw.start;
      const terminal = S.loop[from] === S.loop[to] && between(S, from, to).every((i) => runOf[i] < 0 || !paired.has(runOf[i]));
      if (!terminal) {
        ends[e] = 'junction';
        const i = e === 0 ? A.start : A.end, j = e === 0 ? Bw.end : Bw.start;
        endBalls[e] = B.r[i] > B.r[j] ? { x: B.cx[i], y: B.cy[i], r: B.r[i] } : { x: B.cx[j], y: B.cy[j], r: B.r[j] };
        continue;
      }
      // A terminal: the walls run on through the cap to its corners, or to its tip.
      const cap = [from, ...between(S, from, to), to];
      const last = e === 0 ? 0 : a.length - 1, corners = shoulders(capCorners(S, cap, reach), a[last], b[last], blunt);
      /** @type {Place} */
      let ca, cb;
      if (corners.length >= 2) { ca = corners[0]; cb = corners[corners.length - 1]; ends[e] = 'cut'; } else {
        ca = cb = corners[0] ?? tipOf(cap.map(pos), a[last], b[last]); ends[e] = 'round';
      }
      // e = 1: A runs on from its end to ca, B back from its start to cb (cap order is A to B).
      const upTo = (/** @type {Place} */ c) => [...cap.slice(0, Math.ceil(c.k)).map(pos), c.p], after = (/** @type {Place} */ c) => [c.p, ...cap.slice(Math.floor(c.k) + 1).map(pos)];
      const wallA = upTo(ca), wallB = after(cb).reverse();
      const ext = pairUp(wallA, wallB, reach / 2);
      if (e === 1) { a = [...a, ...ext.a.slice(1)]; b = [...b, ...ext.b.slice(1)]; } else {
        // e = 0: the cap runs from B's end to A's start, so B's side comes first.
        // Both walls are walked from the cap's edge inward, so the lines come out in order.
        const x = pairUp(after(cb), upTo(ca).reverse(), reach / 2);
        a = [...x.a.slice(0, -1), ...a]; b = [...x.b.slice(0, -1), ...b];
      }
    }
  }
  return { cross: { a, b }, closed, ends, endBalls };
}

/** @typedef {{ k: number, p: Vec }} Place a place in a cap: between samples, as a fraction of their index, and its point */

/** The samples strictly between i and j going forward along their loop. @param {Samples} S @param {number} i @param {number} j */
function between(S, i, j) {
  const L = S.loop[i], f = S.first[L], c = S.count[L], out = [];
  for (let k = (i - f + 1) % c; (k + f) !== j && out.length < c; k = (k + 1) % c) out.push(f + k);
  return out;
}

/**
 * Places in a cap (a list of samples) where the outline turns CORNER - SOFT° or more outward over reach;
 * of corners closer than reach, the sharper one. A rounded corner is placed between the samples,
 * where it turns most, so two alike are read alike wherever the path starts.
 * @param {Samples} S @param {number[]} cap @param {number} reach
 * @returns {(Place & { turn: number })[]}
 */
function capCorners(S, cap, reach) {
  const L = S.loop[cap[0]], t = S.total[L], { pts, cum } = S.flat[L];
  // Read on the whole outline, not from sample to sample, which would depend on where they fall.
  const at = (/** @type {number} */ d) => {
    d = ((d % t) + t) % t;
    let lo = 0, hi = pts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cum[m] <= d) lo = m; else hi = m - 1; }
    const p = pts[lo], q = pts[(lo + 1) % pts.length], w = (d - cum[lo]) / (cum[lo + 1] - cum[lo] || 1);
    return { x: p.x + (q.x - p.x) * w, y: p.y + (q.y - p.y) * w };
  };
  const turnAt = (/** @type {number} */ d) => {
    const p = at(d), q = at(d - reach), r = at(d + reach);
    const ux = p.x - q.x, uy = p.y - q.y, vx = r.x - p.x, vy = r.y - p.y, l = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    // Only a convex turn (to the left, the inside) is a corner of the cap; a concave one is where the cap meets another stroke.
    return l < 1e-12 || ux * vy - uy * vx <= 0 ? 0 : Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / l))) * (180 / Math.PI);
  };
  // Lengths from the cap's first sample, so a cap over the loop's start still runs forward.
  const s0 = S.s[cap[0]], own = cap.map((i) => (((S.s[i] - s0) % t) + t) % t), turns = own.map((d) => turnAt(s0 + d));
  /** @type {{ k: number, p: Vec, d: number, turn: number }[]} */
  const peaks = [];
  for (let k = 0; k < cap.length; k++) {
    if (turns[k] < CORNER - SOFT || turns[k] < (turns[k - 1] ?? 0) || turns[k] < (turns[k + 1] ?? 0)) continue;
    let lo = own[Math.max(0, k - 1)], hi = own[Math.min(cap.length - 1, k + 1)], d = own[k], turn = turns[k];
    for (let n = 0; n < 12; n++) {
      const u = lo + (hi - lo) / 3, v = hi - (hi - lo) / 3;
      if (turnAt(s0 + u) < turnAt(s0 + v)) lo = u; else hi = v;
    }
    const mid = (lo + hi) / 2, best = turnAt(s0 + mid);
    // A sharp corner is a sample of its own and keeps its place.
    if (best > turn + 0.01) { d = mid; turn = best; }
    if (turn < CORNER - SOFT) continue;
    let at0 = k;
    if (d !== own[k]) { at0 = d < own[k] ? k - 1 : k; at0 += (d - own[at0]) / (own[at0 + 1] - own[at0]); }
    peaks.push({ k: at0, p: d === own[k] ? { x: S.x[cap[k]], y: S.y[cap[k]] } : at(s0 + d), d, turn });
  }
  return peaks.filter((c, i) => !peaks.some((o, j) => j !== i && Math.abs(o.d - c.d) <= reach && (o.turn > c.turn + 1e-9 || (Math.abs(o.turn - c.turn) <= 1e-9 && j < i))));
}

/**
 * A cap's corners of CORNER° or more. Where there is one, the sharpest of the blunter ones joins it if the two
 * lie at opposite walls: the softer shoulder of a lopsided cap, or the blunt corner of a steep cut, but not the cap's tip.
 * @param {(Place & { turn: number })[]} found @param {Vec} a @param {Vec} b the last line across
 * @param {boolean} blunt whether a blunter one may join
 * @returns {Place[]}
 */
function shoulders(found, a, b, blunt) {
  const sharp = found.filter((c) => c.turn >= CORNER);
  if (!blunt || sharp.length !== 1) return sharp;
  const ux = b.x - a.x, uy = b.y - a.y, half = (ux * ux + uy * uy) / 2;
  const side = (/** @type {Place} */ c) => ((c.p.x - (a.x + b.x) / 2) * ux + (c.p.y - (a.y + b.y) / 2) * uy) / (half || 1);
  const own = side(sharp[0]), other = found.filter((c) => c.turn < CORNER && side(c) * own < 0 && Math.min(Math.abs(side(c)), Math.abs(own)) >= SHOULDER).sort((c, d) => d.turn - c.turn)[0];
  return other ? [sharp[0], other].sort((c, d) => c.k - d.k) : sharp;
}

/**
 * The tip of a round cap: where the stroke's axis, square to its last line across, leaves the cap.
 * @param {Vec[]} cap @param {Vec} a @param {Vec} b the last line across
 * @returns {Place}
 */
function tipOf(cap, a, b) {
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, ux = b.x - a.x, uy = b.y - a.y;
  const side = cap.map((p) => (p.x - m.x) * ux + (p.y - m.y) * uy);
  let best = { k: cap.length >> 1, p: cap[cap.length >> 1] }, far = -1;
  for (let k = 0; k + 1 < cap.length; k++) {
    if (side[k] > 0 === side[k + 1] > 0) continue;
    const w = side[k] / (side[k] - side[k + 1]), p = { x: cap[k].x + (cap[k + 1].x - cap[k].x) * w, y: cap[k].y + (cap[k + 1].y - cap[k].y) * w };
    const d = Math.hypot(p.x - m.x, p.y - m.y);
    if (d > far) { far = d; best = { k: k + w, p }; }
  }
  return best;
}

/**
 * Lines across between two walls walked the same way, paired by the same fraction of each's
 * length, about every step units of the longer.
 * @param {Vec[]} wa @param {Vec[]} wb @param {number} step
 */
function pairUp(wa, wb, step) {
  const len = (/** @type {Vec[]} */ w) => w.reduce((s, p, i) => (i ? s + Math.hypot(p.x - w[i - 1].x, p.y - w[i - 1].y) : 0), 0);
  const n = Math.max(2, Math.ceil(Math.max(len(wa), len(wb)) / step) + 1);
  return { a: evenly(wa, n), b: evenly(wb, n) };
}

/**
 * n points evenly by length along an open polyline, its ends included.
 * @param {Vec[]} line @param {number} n
 */
function evenly(line, n) {
  if (line.length === 1) return Array.from({ length: n }, () => ({ ...line[0] }));
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y));
  const total = cum[cum.length - 1], out = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const d = (i / (n - 1)) * total;
    while (k < cum.length - 2 && cum[k + 1] < d) k++;
    const t = (d - cum[k]) / (cum[k + 1] - cum[k] || 1);
    out.push({ x: line[k].x + (line[k + 1].x - line[k].x) * t, y: line[k].y + (line[k + 1].y - line[k].y) * t });
  }
  return out;
}
