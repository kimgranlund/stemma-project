// Runs of a selection: the pieces of outline that copy and paste carry, and the selected anchors with them.
//
//   runsAsSteps(font, glyph, selection, { dx, dy, view }) -> { steps: [{ op: 'addPath' | 'addAnchor', args }], left } | { error }
//   stepsInto(font, glyph, steps) -> { steps, left }   those that can go into this glyph, and why the others cannot
//
// (extractRuns reads one layer; runsAsSteps reads every master and intermediate layer with it.)
//
// A segment is selected when both its nodes are (its handles come with it). A
// closed path with every node selected is one closed run; otherwise each chain
// of selected segments is an open run, walked across the start seam of a closed
// path, and separate chains stay separate. A selected handle whose segment is
// not selected, or a node with no selected segment, is refused with a reason:
// copy never guesses what was meant.

import { segmentsOf, nodeIndices, masterOfTarget, targetLabel, layerInView, sourceTargets, masterById } from './model.js';
/** @import { Point, Layer, Glyph, Font } from './types.js' */

/** A point as addPath takes it: x, y and its type ('o' for a handle). @typedef {[number, number, string]} RunPoint */
/** @typedef {{ path: string, closed: boolean, points: RunPoint[] }} Run */

/** @param {Point} p */
const typeOf = (p) => (p.kind === 'handle' ? 'o' : p.nodeType ?? 'corner');
/** @param {Point} p @returns {RunPoint} */
const row = (p) => [p.x, p.y, typeOf(p)];

/**
 * The runs one layer's selection makes, in traversal order; none when it has no whole path or segment.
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
  return { runs };
}

/** @typedef {{ op: string, args: Record<string, any> }} CopyStep */

/**
 * The selection as steps that paste it into any glyph of the same font: addPath for each run and addAnchor for each
 * anchor, the same ones read in every master and intermediate layer. x and y are given per master (by master id, so a
 * rename between copy and paste is harmless), and an intermediate layer's own beside them, under its target ('m1~i1'),
 * so the paste keeps the sources compatible and each gets its own shape (#992). A smart layer is not read: its id
 * means something in its own glyph only. dx and dy move the paste (font units).
 *
 * An anchor is the one of its name in each layer, as interpolation pairs them: an id read from a file without them counts
 * in the file's order, so one id can be two anchors. view: the layer target the selection was made in, whose ids it holds;
 * the first master without it. left: why each selected anchor that is not copied is not.
 * @param {Font} font
 * @param {Glyph} glyph
 * @param {Set<string> | string[]} selection
 * @param {{ dx?: number, dy?: number, view?: string }} [at]
 * @returns {{ steps: CopyStep[], left: string[], error?: undefined } | { error: string, steps?: undefined }}
 */
export function runsAsSteps(font, glyph, selection, { dx = 0, dy = 0, view } = {}) {
  const sel = selection instanceof Set ? selection : new Set(selection);
  const targets = sourceTargets(glyph).filter((t) => masterById(font, masterOfTarget(t)));
  /** @type {{ target: string, label: string, layer: Layer, runs: Run[] }[]} */
  const per = [];
  for (const target of targets) {
    const layer = /** @type {Layer} */ (layerInView(glyph, target)), label = targetLabel(font, target), r = extractRuns(layer, sel);
    if (r.error !== undefined) return { error: `${r.error} (in ${label})` };
    per.push({ target, label, layer, runs: r.runs });
  }
  const [first] = per;
  if (!first) return { error: `${glyph.name} has no layers` };
  for (const { target, label, runs } of per) {
    const same = runs.length === first.runs.length && runs.every((r, i) => r.closed === first.runs[i].closed && r.points.length === first.runs[i].points.length && r.points.every((p, j) => p[2] === first.runs[i].points[j][2]));
    if (!same) return { error: `the selection has a different structure in ${label} than in ${first.label}; make ${target === masterOfTarget(target) ? 'the masters' : 'that layer'} compatible first` };
  }
  /**
   * One number where all agree, else one per master, and one for each intermediate layer that has another than its master.
   * @param {(at: typeof first) => number} read @returns {number | Record<string, number>}
   */
  const each = (read) => {
    const values = Object.fromEntries(per.map((at) => [at.target, read(at)])), own = Object.keys(values).filter((t) => t === masterOfTarget(t) || values[t] !== values[masterOfTarget(t)]);
    return own.every((t) => values[t] === values[own[0]]) ? values[own[0]] : Object.fromEntries(own.map((t) => [t, values[t]]));
  };
  /** @type {CopyStep[]} */
  const steps = first.runs.map((run, i) => ({
    op: 'addPath',
    args: { closed: run.closed, points: run.points.map((p, j) => [each((at) => at.runs[i].points[j][0] + dx), each((at) => at.runs[i].points[j][1] + dy), p[2]]) },
  }));
  /** @type {string[]} */
  const left = [];
  const seen = (view !== undefined && layerInView(glyph, view)) || first.layer;
  for (const name of new Set((seen.anchors ?? []).flatMap((a) => (a.id !== undefined && sel.has(a.id) ? [a.name] : [])))) {
    /** @param {typeof first} at */
    const all = (at) => (at.layer.anchors ?? []).filter((a) => a.name === name), own = (/** @type {typeof first} */ at) => all(at)[0];
    const odd = per.find((at) => all(at).length !== 1);
    if (!name) { left.push('an anchor with no name was not copied'); continue; }
    if (odd) { left.push(`the anchor ${name} was not copied, as ${odd.label} has ${all(odd).length ? 'more than one' : 'none'} of that name`); continue; }
    steps.push({ op: 'addAnchor', args: { name, x: each((at) => /** @type {{ x: number }} */ (own(at)).x + dx), y: each((at) => /** @type {{ y: number }} */ (own(at)).y + dy) } });
  }
  if (!steps.length) return { error: left.join('; ') || 'nothing to copy: select whole paths, two or more neighbouring nodes, or anchors' };
  return { steps, left };
}

/**
 * A copied x or y for the masters the font has now. Where those it was copied from agree, their number stands for every
 * other master too, as a plain number does, so one added since the copy is drawn as well. One deleted since has no say,
 * unless none of them is left.
 * @param {any} v @param {Font} font @returns {any}
 */
function forMasters(v, font) {
  if (typeof v !== 'object') return v;
  const from = Object.keys(v).filter((t) => t === masterOfTarget(t)), here = from.filter((t) => masterById(font, t)), vals = (here.length ? here : from).map((t) => v[t]);
  return vals.every((n) => n === vals[0]) ? { ...Object.fromEntries(font.masters.map((m) => [m.id, vals[0]])), ...v } : v;
}

/**
 * The copied steps that can go into a glyph. An anchor stays behind where its name is taken, as a glyph has one of a name,
 * and where a master added since the copy has no place for it: addAnchor would refuse, and the paths would not land either.
 * @param {Font} font @param {Glyph} glyph @param {CopyStep[]} steps
 * @returns {{ steps: CopyStep[], left: string[] }} left: why each other one stayed behind
 */
export function stepsInto(font, glyph, steps) {
  /** @type {string[]} */
  const left = [];
  const layers = [...Object.values(glyph.layers), ...Object.values(glyph.smartLayers ?? {}).flat(), ...Object.values(glyph.intermediates ?? {})];
  /** @type {CopyStep[]} */
  const whole = steps.map(({ op, args }) => ({
    op, args: op === 'addPath' ? { ...args, points: args.points.map((/** @type {any[]} */ [x, y, type]) => [forMasters(x, font), forMasters(y, font), type]) } : { ...args, x: forMasters(args.x, font), y: forMasters(args.y, font) },
  }));
  const fit = whole.filter(({ op, args }) => {
    if (op !== 'addAnchor') return true;
    const taken = layers.some((l) => l.anchors?.some((a) => a.name === args.name));
    const bare = font.masters.find((m) => glyph.layers[m.id] && [args.x, args.y].some((v) => typeof v === 'object' && v[m.id] === undefined));
    if (taken) left.push(`${glyph.name} already has an anchor named ${args.name}, so that one was left out`);
    else if (bare) left.push(`the anchor ${args.name} was left out: the copy has no place for it in ${bare.name}`);
    return !taken && !bare;
  });
  return { steps: fit, left };
}
