// Runs of a selection: the pieces of outline that copy and paste carry.
//
//   runsAsSteps(font, glyph, selection, { dx, dy }) -> { steps: [{ op: 'addPath', args }] } | { error }
//
// (extractRuns reads one layer; runsAsSteps reads every master with it.)
//
// A segment is selected when both its nodes are (its handles come with it). A
// closed path with every node selected is one closed run; otherwise each chain
// of selected segments is an open run, walked across the start seam of a closed
// path, and separate chains stay separate. A selected handle whose segment is
// not selected, or a node with no selected segment, is refused with a reason:
// copy never guesses what was meant.

import { segmentsOf, nodeIndices } from './model.js';
/** @import { Point, Layer, Glyph, Font, Master } from './types.js' */

/** A point as addPath takes it: x, y and its type ('o' for a handle). @typedef {[number, number, string]} RunPoint */
/** @typedef {{ path: string, closed: boolean, points: RunPoint[] }} Run */

/** @param {Point} p */
const typeOf = (p) => (p.kind === 'handle' ? 'o' : p.nodeType ?? 'corner');
/** @param {Point} p @returns {RunPoint} */
const row = (p) => [p.x, p.y, typeOf(p)];

/**
 * The runs one layer's selection makes, in traversal order.
 * @param {Layer} layer
 * @param {Set<string> | string[]} selection
 * @returns {{ runs: Run[], error?: undefined } | { error: string, runs?: undefined }}
 */
function extractRuns(layer, selection) {
  const sel = selection instanceof Set ? selection : new Set(selection);
  /** @type {Run[]} */
  const runs = [];
  const covered = new Set();
  for (const path of layer.paths) {
    const P = path.points;
    const segs = segmentsOf(path);
    const picked = segs.map((s) => sel.has(P[s.start].id) && sel.has(P[s.end].id));
    for (let k = 0; k < segs.length; k++) if (picked[k]) for (const i of [segs[k].start, ...segs[k].handles, segs[k].end]) covered.add(P[i].id);
    const nodes = nodeIndices(path);
    if (path.closed && nodes.length && nodes.every((i) => sel.has(P[i].id))) {
      runs.push({ path: path.id, closed: true, points: P.map(row) });
      continue;
    }
    if (!picked.some(Boolean)) continue;
    // Start each chain at a picked segment whose predecessor is not picked (on a closed path the predecessor wraps).
    const n = segs.length;
    for (let k = 0; k < n; k++) {
      if (!picked[k]) continue;
      const before = k > 0 ? k - 1 : path.closed ? n - 1 : -1;
      if (before >= 0 && picked[before]) continue;
      const pts = [row(P[segs[k].start])];
      for (let j = k; picked[j]; j = (j + 1) % n) {
        const s = segs[j];
        for (const h of s.handles) pts.push(row(P[h]));
        pts.push(row(P[s.end]));
        if (!path.closed && j === n - 1) break;
        if ((j + 1) % n === k) break;
      }
      // An open run ends in corners, as Glyphs' end nodes do; inner nodes keep their type.
      pts[0][2] = 'corner';
      pts[pts.length - 1][2] = 'corner';
      runs.push({ path: path.id, closed: false, points: pts });
    }
  }
  for (const path of layer.paths) for (const p of path.points) {
    if (!sel.has(p.id) || covered.has(p.id)) continue;
    if (runs.some((r) => r.closed && r.path === path.id)) continue;
    return { error: p.kind === 'handle'
      ? `${p.id} is a handle without its segment; select both nodes of a segment to copy it`
      : `${p.id} is a node with no selected segment next to it; select a neighbouring node too, or the whole path` };
  }
  if (!runs.length) return { error: 'nothing to copy: select whole paths, or two or more neighbouring nodes' };
  return { runs };
}

/**
 * The selection as addPath steps that paste it into any glyph of the same font:
 * the same runs read in every master, x and y given per master (by master id, so a rename between copy and paste is harmless), so the paste
 * keeps the masters compatible. dx and dy move the paste (font units).
 * @param {Font} font
 * @param {Glyph} glyph
 * @param {Set<string> | string[]} selection
 * @param {{ dx?: number, dy?: number }} [offset]
 */
export function runsAsSteps(font, glyph, selection, { dx = 0, dy = 0 } = {}) {
  const masters = font.masters.filter((m) => glyph.layers[m.id]);
  /** @type {{ m: Master, runs: Run[] }[]} */
  const per = [];
  for (const m of masters) {
    const r = extractRuns(glyph.layers[m.id], selection);
    if (r.error !== undefined) return { error: `${r.error} (in ${m.name})` };
    per.push({ m, runs: r.runs });
  }
  const [first] = per;
  if (!first) return { error: `${glyph.name} has no layers` };
  for (const { m, runs } of per) {
    const same = runs.length === first.runs.length && runs.every((r, i) => r.closed === first.runs[i].closed && r.points.length === first.runs[i].points.length && r.points.every((p, j) => p[2] === first.runs[i].points[j][2]));
    if (!same) return { error: `the selection has a different structure in ${m.name} than in ${first.m.name}; make the masters compatible first` };
  }
  const steps = first.runs.map((run, i) => ({
    op: 'addPath',
    args: {
      closed: run.closed,
      points: run.points.map((p, j) => {
        /** @type {Record<string, number>} */
        const xs = {};
        /** @type {Record<string, number>} */
        const ys = {};
        for (const { m, runs } of per) { xs[m.id] = runs[i].points[j][0] + dx; ys[m.id] = runs[i].points[j][1] + dy; }
        /** @param {Record<string, number>} v @returns {number | Record<string, number>} */
        const one = (v) => { const vals = Object.values(v); return vals.every((x) => x === vals[0]) ? vals[0] : v; };
        return [one(xs), one(ys), p[2]];
      }),
    },
  }));
  return { steps };
}

