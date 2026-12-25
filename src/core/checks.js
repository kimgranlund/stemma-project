// Checks are rules that return warnings. They never change the model.
// Each warning: { code, message, ids }. Codes are concept ids in the 'check' scheme.

import {
  segmentsOf, segmentCubic, pathDirection, pathRoles, findPoint,
} from './model.js';
import { dist, sub, lineIntersection, interiorExtrema, reversedPoints } from './geometry.js';
import { costFromEveryStart, matchesFromEveryStart } from './correlate.js';
/** @import { Layer, Glyph, Path } from './types.js' */

/** A check's warning; master says which master's layer it is about. @typedef {{ code: string, message: string, ids: string[], master?: string }} CheckWarning */
/** What the zone checks read of a master. @typedef {{ metrics?: Record<string, number>, zones?: Record<string, number> }} ZoneMaster */
/** @typedef {{ id: string, path: string, y: number, metric: string, line: number, zone: number, place: 'on' | 'inside' | 'outside', off: number }} ZoneHit */
/** What the layer checks read of a layer. @typedef {{ paths: Path[], components?: { id: string, base: string }[] }} CheckedLayer */

/** A path's points, moved to their centre and scaled to unit spread (root mean square): their places, and whether each is
 * a handle (0), a corner (1) or another node (2). @typedef {{ x: Float64Array, y: Float64Array, types: Uint8Array }} Ring */
/** @param {Path['points']} pts @returns {Ring} */
function centred(pts) {
  const n = pts.length, x = new Float64Array(n), y = new Float64Array(n), types = new Uint8Array(n);
  let mx = 0, my = 0, s = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  for (const p of pts) s += (p.x - mx) ** 2 + (p.y - my) ** 2;
  s = Math.sqrt(s / n) || 1;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    x[i] = (p.x - mx) / s; y[i] = (p.y - my) / s;
    types[i] = p.kind !== 'node' ? 0 : p.nodeType === 'corner' ? 1 : 2;
  }
  return { x, y, types };
}
/** The summed squared distance between two rings paired by index. @param {Ring} a @param {Ring} b */
function squaresApart(a, b) {
  let s = 0;
  for (let i = 0; i < a.x.length; i++) s += (a.x[i] - b.x[i]) ** 2 + (a.y[i] - b.y[i]) ** 2;
  return s;
}
/** How many points bestInTurn compares before it gives up, for each point of the path. Paths of 3,000 points in step need about 22 when one is a fifth wider (#525). */
const TURN_WORK = 32;
/**
 * pairingMismatch's answer by trying each start in turn, giving a start up once it passes the best so far: the quicker way
 * for a small path or one in step. Any part of a start's sum can pass the best, and neighbouring starts differ most at
 * about the same place, so each is compared round the point where the last one given up on its sum differed most. Undefined when that takes more than TURN_WORK comparisons a point.
 * @param {Ring} A @param {Ring} B @param {Ring} back
 * @param {number} bar @param {number} tie
 * @returns {'reversed' | 'start' | null | undefined}
 */
function bestInTurn(A, B, back, bar, tie) {
  const n = A.x.length;
  let best = bar, left = TURN_WORK * n;
  /** @type {'reversed' | 'start' | null} */
  let found = null;
  for (const family of /** @type {const} */ (['start', 'reversed'])) {
    const { x, y, types } = family === 'start' ? B : back;
    let from = 0;
    for (let k = family === 'start' ? 1 : 0; k < n; k++) {
      let sum = 0, count = 0, most = -1, worst = from;
      for (let i = from, j = (from + k) % n; count < n && sum < best && types[j] === A.types[i]; count++) {
        const d = (A.x[i] - x[j]) ** 2 + (A.y[i] - y[j]) ** 2;
        sum += d;
        if (d > most) { most = d; worst = i; }
        if (++i === n) i = 0;
        if (++j === n) j = 0;
      }
      if (count === n && sum < best) { best = sum; found = family; }
      left -= count + 1;
      // One given up on its types says nothing about distance, and the same place may stop the next at once.
      if (sum >= best) from = (worst - (count >> 1) + n) % n;
      if (left < 0) return undefined;
    }
    if (found) best -= tie;
  }
  return found;
}

/** A pairing other than by index must be at least this many times closer for a path to count as reversed or started
 * elsewhere (issue #492, measured 18 December 2026 in docs/design/masters-and-axes.md). */
export const PAIRING_MARGIN = 2;
/**
 * Whether a path's points pair with the reference's far better from another start or run backwards than as stored:
 * 'reversed' when the best pairing runs backwards, 'start' when it runs forwards from another start node, null when
 * pairing by index is best or nothing beats it by PAIRING_MARGIN. Both paths are moved to their centre and scaled to
 * unit spread, and every point counts, handles too (a two-node contour reads the same reversed by its nodes alone).
 * Closed paths are tried from every start whose point types still pair, forwards and backwards; open paths only end to
 * end. Paths with the same point count, closure and types (the caller checks them).
 * @param {Path} ref @param {Path} path
 * @returns {'reversed' | 'start' | null}
 */
export function pairingMismatch(ref, path) {
  const n = path.points.length;
  if (n < 2) return null;
  const A = centred(ref.points), B = centred(path.points);
  const asIs = squaresApart(A, B);
  // The same shape but for its place, its size and rounding (the bar would then lie under the error of the sums below),
  // or a coordinate that is not a number (an outline other checks report): nothing to compare.
  if (!(asIs > 1e-10 * n) || !Number.isFinite(asIs)) return null;
  const back = centred(reversedPoints(path.points, path.closed));
  const bar = asIs / PAIRING_MARGIN ** 2;
  if (!path.closed) return back.types.every((t, i) => t === A.types[i]) && squaresApart(A, back) < bar ? 'reversed' : null;
  // A shape that reads the same both ways ties, within rounding: that is a start.
  const tie = bar * 1e-6 + n * 1e-12;
  const inTurn = bestInTurn(A, B, back, bar, tie);
  if (inTurn !== undefined) return inTurn;
  const costs = costFromEveryStart(A, B, back);
  const [forward, reverse] = [B, back].map((ring, family) => {
    const pairs = matchesFromEveryStart(A.types, ring.types);
    // The first start forwards is the pairing by index, which is never under the bar.
    return costs[family].reduce((best, c, k) => (pairs[k] && c < best ? c : best), Infinity);
  });
  if (forward < bar && forward <= reverse + tie) return 'start';
  return reverse < bar ? 'reversed' : null;
}

/** Compatibility across masters: the same components, path count, point count and closure, point types index by index,
 * and each path paired by index rather than from another start or reversed (pairingMismatch).
 * @param {Record<string, CheckedLayer>} layers
 * @returns {CheckWarning[]}
 */
export function checkCompatibility(layers) {
  /** @type {CheckWarning[]} */
  const warnings = [];
  const entries = Object.entries(layers);
  if (entries.length < 2) return warnings;
  const [refId, ref] = entries[0];
  for (const [mid, layer] of entries.slice(1)) {
    /** @param {CheckedLayer} l */
    const bases = (l) => (l.components ?? []).map((c) => c.base).join(',');
    if (bases(layer) !== bases(ref)) {
      warnings.push({ code: 'incompatible', message: `Master ${mid} has components [${bases(layer)}], ${refId} has [${bases(ref)}]`, ids: (layer.components ?? []).map((c) => c.id) });
    }
    if (layer.paths.length !== ref.paths.length) {
      warnings.push({ code: 'incompatible', message: `Master ${mid} has ${layer.paths.length} paths, ${refId} has ${ref.paths.length}`, ids: [] });
      continue;
    }
    layer.paths.forEach((path, pi) => {
      const rp = ref.paths[pi];
      if (path.points.length !== rp.points.length || path.closed !== rp.closed) {
        warnings.push({ code: 'incompatible', message: `Path ${pi} differs in point count or closure between ${refId} and ${mid}`, ids: [path.id] });
        return;
      }
      let typesAgree = true;
      path.points.forEach((p, i) => {
        const q = rp.points[i];
        const typeA = p.kind === 'node' ? (p.nodeType === 'corner' ? 'corner' : 'smooth') : 'handle';
        const typeB = q.kind === 'node' ? (q.nodeType === 'corner' ? 'corner' : 'smooth') : 'handle';
        if (typeA !== typeB) { typesAgree = false; warnings.push({ code: 'incompatible', message: `Point ${i} of path ${pi} is ${typeB} in ${refId} but ${typeA} in ${mid}`, ids: [p.id] }); }
      });
      const mismatch = typesAgree ? pairingMismatch(rp, path) : null;
      if (mismatch === 'reversed') warnings.push({ code: 'incompatible', message: `Path ${pi} runs the other way in ${mid} than in ${refId}: its points pair up in reverse`, ids: [path.id] });
      else if (mismatch === 'start') warnings.push({ code: 'incompatible', message: `Path ${pi} starts at another node in ${mid} than in ${refId}: its points pair up from another start`, ids: [path.id] });
    });
  }
  return warnings;
}

/**
 * Outer contours counterclockwise, counters clockwise.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkDirection(layer) {
  const roles = pathRoles(layer);
  /** @type {CheckWarning[]} */
  const out = [];
  layer.paths.forEach((path, i) => {
    if (!path.closed) return;
    const dir = pathDirection(path);
    const want = roles[i] === 'outer' ? 'counterclockwise' : 'clockwise';
    if (dir === 'undefined') out.push({ code: 'zeroArea', message: `${path.id} is closed but encloses no area`, ids: [path.id] });
    else if (dir !== want) out.push({ code: 'wrongDirection', message: `${path.id} is ${roles[i]} but runs ${dir}`, ids: [path.id] });
  });
  return out;
}

/**
 * Open paths.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkOpenPaths(layer) {
  return layer.paths.filter((p) => !p.closed).map((p) => ({ code: 'openPath', message: `${p.id} is open`, ids: [p.id] }));
}

/** Smooth nodes with zero-length handles, and handles sitting on their node.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkZeroHandles(layer) {
  /** @type {CheckWarning[]} */
  const out = [];
  for (const path of layer.paths) {
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const [p0, p1, p2, p3] = segmentCubic(path, seg);
      if (dist(p0, p1) < 0.01) out.push({ code: 'zeroHandle', message: `Handle ${p1.id} sits on its node`, ids: [p1.id] });
      if (dist(p3, p2) < 0.01) out.push({ code: 'zeroHandle', message: `Handle ${p2.id} sits on its node`, ids: [p2.id] });
    }
  }
  return out;
}

/**
 * Handle triangle rule: both handles should stay inside the triangle formed by
 * the two nodes and the point where the handle extensions cross.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkHandleTriangle(layer) {
  /** @type {CheckWarning[]} */
  const out = [];
  for (const path of layer.paths) {
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const [p0, p1, p2, p3] = segmentCubic(path, seg);
      const hit = lineIntersection(p0, sub(p1, p0), p3, sub(p2, p3));
      // s and u count handle lengths from each node to the crossing. Negative means an S-curve, which has
      // no triangle; between 0 and 1 means the handle tip reaches past the crossing.
      if (!hit || hit.s <= 0 || hit.u <= 0) continue;
      if (hit.s < 1 - 1e-6 || hit.u < 1 - 1e-6) {
        out.push({ code: 'handleTriangle', message: `A handle of segment ${seg.id} leaves its triangle`, ids: [p1.id, p2.id] });
      }
    }
  }
  return out;
}

/** Missing extremes: a curve segment with an interior horizontal or vertical extremum.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkExtremes(layer) {
  /** @type {CheckWarning[]} */
  const out = [];
  for (const path of layer.paths) {
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const c = segmentCubic(path, seg);
      const ts = interiorExtrema(c);
      if (ts.length) out.push({ code: 'missingExtremum', message: `Segment ${seg.id} has an extremum inside it`, ids: [path.points[seg.end].id] });
    }
  }
  return out;
}

/**
 * All single-layer checks.
 * @param {CheckedLayer} layer
 */
function checkLayer(layer) {
  return [
    ...checkDirection(layer),
    ...checkOpenPaths(layer),
    ...checkZeroHandles(layer),
    ...checkHandleTriangle(layer),
    ...checkExtremes(layer),
  ];
}

/**
 * What more a counter's wrongDirection says where the masters are compatible and it runs as it should in another one. A
 * stroke too heavy for it turns it inside out, and a thin one that was reversed leaves the same outline, so both are named.
 * @param {Record<string, CheckedLayer>} layers a compatible glyph's @param {string} mid @param {string} pathId
 */
function closedCounterNote(layers, mid, pathId) {
  const pi = layers[mid].paths.findIndex((p) => p.id === pathId);
  const open = pathRoles(layers[mid])[pi] === 'counter' && Object.keys(layers).find((id) => pathDirection(layers[id].paths[pi]) === 'clockwise');
  return open ? `. It runs clockwise in ${open}. If a heavy stroke closed it here, make the stroke thinner or the letter wider: reversing it would cut a hole in the ink. Reverse it only if it was turned round by mistake` : '';
}

/**
 * Every check on a glyph: compatibility, then each master's layer checks.
 * @param {Glyph} glyph
 * @returns {CheckWarning[]}
 */
export function checkGlyph(glyph) {
  const out = checkCompatibility(glyph.layers);
  const compatible = !out.length;
  for (const [mid, layer] of Object.entries(glyph.layers)) {
    for (const w of checkLayer(layer)) {
      const note = w.code === 'wrongDirection' && compatible ? closedCounterNote(glyph.layers, mid, w.ids[0]) : '';
      out.push({ ...w, message: w.message + note, master: mid });
    }
  }
  return out;
}

/** The vertical metrics a master can give an overshoot zone (src/ops/master.js setMaster), top down. */
const ZONE_METRICS = ['ascender', 'capHeight', 'xHeight', 'baseline', 'descender'];

/**
 * A master's overshoot zones that hang on a line it has: [{ metric, line, zone }].
 * @param {ZoneMaster} master
 */
export function zonesOf(master) {
  return Object.entries(master.zones ?? {})
    .filter(([k, z]) => ZONE_METRICS.includes(k) && Number.isFinite(z) && z !== 0)
    // A master's baseline is 0 unless it says otherwise (src/store/ufo.js reads it the same way).
    .map(([k, z]) => ({ metric: k, line: master.metrics?.[k] ?? (k === 'baseline' ? 0 : NaN), zone: z }))
    .filter((z) => Number.isFinite(z.line));
}

/** The metrics whose zones are BlueValues; the descender's zone is an OtherBlues pair. */
export const BLUE_METRICS = ['baseline', 'xHeight', 'capHeight', 'ascender'];

/**
 * A master's zones as postscriptBlueValues and postscriptOtherBlues, each a flat list of
 * bottom, top pairs from low to high (the UFO 3 fontinfo.plist keys; the store writes them, and
 * the CFF autohinter puts them in the Private DICT).
 * @param {ZoneMaster} m
 * @returns {{ postscriptBlueValues: number[], postscriptOtherBlues: number[] }}
 */
export function zonesToBlues(m) {
  /** @param {string} k */
  const pair = (k) => { const at = k === 'baseline' ? (m.metrics?.baseline ?? 0) : m.metrics?.[k]; const z = m.zones?.[k]; return at == null || z == null ? null : [Math.min(at, at + z), Math.max(at, at + z)]; };
  /** @param {string[]} ks */
  const flat = (ks) => ks.map(pair).filter((p) => p !== null).sort((p, q) => p[0] - q[0]).flat();
  return { postscriptBlueValues: flat(BLUE_METRICS), postscriptOtherBlues: flat(['descender']) };
}

/**
 * Where each node of a layer sits against its master's overshoot zones (issue #78): `on` the
 * metric line, `inside` the zone (from the line to the zone's edge, both ends included), or
 * `outside` it. A zone is signed: +16 at the cap height reaches from 700 to 716, -16 at the
 * baseline from 0 to -16. Only nodes near a zone are listed, so the list is short: within the
 * zone's own depth beyond its edge, or the same depth on the other side of the line. Handles
 * are not listed; smoothness plays no part. The drawn outline is read (not components or live
 * treatments), so every listed id can be selected. Read-only.
 * @param {{ paths?: { id: string, points: { id: string, kind: string, x: number, y: number }[] }[] }} layer
 * @param {ZoneMaster} master
 * @returns {ZoneHit[]}
 */
export function zoneHits(layer, master) {
  const zones = zonesOf(master);
  /** @type {ZoneHit[]} */
  const out = [];
  if (!zones.length) return out;
  // One tolerance for every class, so a node is never "0 units outside" (offsets print to 0.01).
  const eps = 0.005;
  /** @type {Record<ZoneHit['place'], number>} */
  const rank = { on: 0, inside: 1, outside: 2 };
  for (const path of layer.paths ?? []) {
    for (const p of path.points) {
      if (p.kind !== 'node') continue;
      /** @type {ZoneHit | null} */
      let best = null;
      for (const z of zones) {
        // d: how far the node is from the line, measured toward the zone (positive inside the zone's side).
        const d = (p.y - z.line) * Math.sign(z.zone), depth = Math.abs(z.zone);
        if (d < -depth - eps || d > 2 * depth + eps) continue;
        /** @type {ZoneHit['place']} */
        const place = Math.abs(d) <= eps ? 'on' : d > 0 && d <= depth + eps ? 'inside' : 'outside';
        const off = place === 'outside' ? Math.round((d > 0 ? d - depth : -d) * 100) / 100 : 0;
        const hit = { id: p.id, path: path.id, y: p.y, metric: z.metric, line: z.line, zone: z.zone, place, off };
        // Between two close zones a node belongs to the one it is in, then to the nearer line.
        if (!best || rank[place] < rank[best.place] || (rank[place] === rank[best.place] && Math.abs(p.y - z.line) < Math.abs(best.y - best.line))) best = hit;
      }
      if (best) out.push(best);
    }
  }
  return out;
}

/**
 * Nodes that overshoot past a zone's edge, as check warnings (code outsideZone). A node on the
 * other side of the line is left to the Zones pane: serifs and brackets sit there on purpose.
 * @param {{ paths?: Path[] }} layer
 * @param {ZoneMaster} master
 * @returns {CheckWarning[]}
 */
export function checkZones(layer, master) {
  return zoneHits(layer, master).filter((h) => h.place === 'outside' && (h.y - h.line) * Math.sign(h.zone) > 0).map((h) => {
    const edge = h.line + h.zone;
    return { code: 'outsideZone', message: `${h.id} at y ${h.y} is ${h.off} unit${h.off === 1 ? '' : 's'} outside the ${h.metric} zone (${Math.min(h.line, edge)} to ${Math.max(h.line, edge)})`, ids: [h.id] };
  });
}

export { findPoint };
