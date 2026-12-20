// What the Masters scene's inspector shows for one glyph (GitHub issue #65): two
// sources side by side as interpolation pairs them, read-only. The reference
// master (the default unless named) and a comparison master; per source, the
// paths in order with each path's first node and the direction it runs; the
// points whose landmark sits elsewhere (they pair by position with one corner
// and fit another); the actual midpoint, blended point by point as
// interpolation pairs them, with its area beside both sources'; and, for a
// selected point, the point it pairs with in the other source, by address and
// coordinates. Paths that cannot be blended are kept in the list with the
// reason. Nothing here changes the font: picking another comparison source is
// a view change.
//
//   inspection(font, glyph, { reference, compare, current, select }) ->
//     { glyph, reference, compare, others, findings, sources, displaced, midpoint, node }

import { correspondence } from './correspondence.js';
import { defaultMasterOf, formatAddress, pathArea, segmentsOf, findPoint, masterOfTarget, glyphNamed } from './model.js';
/** @import { Layer, Master, Font, Point, Path } from './types.js' */
/** Where a point sits, by address. @typedef {{ address: string, x: number, y: number }} PlacedPoint */
/** A displaced point: the reference point it pairs with now, and the one its shape fits. @typedef {{ now: string | null, fits: string }} Displaced */

/** Below this share of the smaller source's area, the midpoint contour has collapsed. */
const COLLAPSE = 0.01;

/** @param {Font} font @param {string | null | undefined} ref @returns {Master | null} */
const masterOf = (font, ref) => (ref == null ? null : font.masters.find((m) => m.id === ref || m.name === ref) ?? null);
/** @param {number} v */
const r2 = (v) => Math.round(v * 100) / 100;

/** One source's paths as the inspector draws them: order, first node, direction of travel, segments by type.
 * @param {Layer} layer
 */
function sourcePaths(layer) {
  return layer.paths.map((p, order) => {
    const first = p.points.find((q) => q.kind === 'node') ?? p.points[0] ?? null;
    const i = first ? p.points.indexOf(first) : -1;
    const next = i >= 0 && p.points.length > 1 ? p.points[(i + 1) % p.points.length] : null;
    const len = next && first ? Math.hypot(next.x - first.x, next.y - first.y) : 0;
    return {
      path: p.id,
      order,
      closed: p.closed,
      first: first ? { id: first.id, x: first.x, y: first.y } : null,
      nodes: p.points.filter((q) => q.kind === 'node').map((q) => ({ id: q.id, x: q.x, y: q.y })),
      // The way the path leaves its first node: a unit vector (null for a one-point path).
      heading: len && next && first ? { dx: (next.x - first.x) / len, dy: (next.y - first.y) / len } : null,
      segments: segmentsOf(p).map((sg) => ({
        id: sg.id,
        type: sg.type,
        points: [sg.start, ...sg.handles, sg.end].map((k) => ({ x: p.points[k].x, y: p.points[k].y })),
      })),
    };
  });
}

/** The midpoint of two sources, path by path as interpolation pairs them (by position), or why a path is left out.
 * @param {Layer} refLayer
 * @param {Layer} cmpLayer
 * @param {string} refName
 * @param {string} cmpName
 */
function midpointOf(refLayer, cmpLayer, refName, cmpName) {
  /** @type {{ path: string, with: string, closed: boolean, points: Point[], area: number | null, areas: number[] | null, collapsed: boolean }[]} */
  const paths = [];
  /** @type {{ path: string, master: string, with?: string, reason: string }[]} */
  const omitted = [];
  if (refLayer.paths.length !== cmpLayer.paths.length) {
    const why = `${refLayer.paths.length} path${refLayer.paths.length === 1 ? '' : 's'} in ${refName}, ${cmpLayer.paths.length} in ${cmpName}: paths pair by position, so none can be blended`;
    // Both sources' paths, so a path only one master draws is named too.
    for (const p of refLayer.paths) omitted.push({ path: p.id, master: refName, reason: why });
    for (const p of cmpLayer.paths) omitted.push({ path: p.id, master: cmpName, reason: why });
    return { paths, omitted };
  }
  refLayer.paths.forEach((rp, i) => {
    const cp = cmpLayer.paths[i];
    if (rp.closed !== cp.closed) { omitted.push({ path: rp.id, master: refName, with: cp.id, reason: `${rp.id} is ${rp.closed ? 'closed' : 'open'} in ${refName} and ${cp.id} is ${cp.closed ? 'closed' : 'open'} in ${cmpName}` }); return; }
    if (rp.points.length !== cp.points.length) { omitted.push({ path: rp.id, master: refName, with: cp.id, reason: `${rp.points.length} points in ${refName}, ${cp.points.length} in ${cmpName}` }); return; }
    const k = rp.points.findIndex((q, j) => q.kind !== cp.points[j].kind);
    if (k >= 0) { omitted.push({ path: rp.id, master: refName, with: cp.id, reason: `point ${k + 1} is a ${rp.points[k].kind} in ${refName} and a ${cp.points[k].kind} in ${cmpName}, so the segment types differ` }); return; }
    const mid = { ...rp, points: rp.points.map((q, j) => ({ ...q, x: (q.x + cp.points[j].x) / 2, y: (q.y + cp.points[j].y) / 2 })) };
    const area = rp.closed ? pathArea(mid) : null;
    const areas = rp.closed ? [pathArea(rp), pathArea(cp)] : null;
    const least = areas ? Math.min(Math.abs(areas[0]), Math.abs(areas[1])) : 0;
    paths.push({
      path: rp.id, with: cp.id, closed: rp.closed, points: mid.points,
      area: area == null ? null : r2(Math.abs(area)),
      areas: areas && areas.map((a) => r2(Math.abs(a))),
      collapsed: area != null && least > 0 && Math.abs(area) < COLLAPSE * least,
    });
  });
  return { paths, omitted };
}

/**
 * The inspector's content for `glyph`. `reference` and `compare` name masters by id or name; with no
 * `compare`, the master in view (`current`) when it is not the reference, else the first master with
 * a landmark finding, else the next master. `select` is a point id in the master in view.
 * @param {Font} font
 * @param {string} glyph
 * @param {{ reference?: string | null, compare?: string | null, current?: string | null, select?: string | null }} [options]
 */
export function inspection(font, glyph, { reference = /** @type {string | null} */ (null), compare = /** @type {string | null} */ (null), current = /** @type {string | null} */ (null), select = /** @type {string | null} */ (null) } = {}) {
  const g = glyphNamed(font, glyph);
  if (!g) throw new Error(`No glyph ${glyph}.`);
  const ref = masterOf(font, reference) ?? defaultMasterOf(font);
  if (reference != null && !masterOf(font, reference)) throw new Error(`No master ${reference}. Masters: ${font.masters.map((m) => m.name).join(', ')}`);
  if (!g.layers[ref.id]) throw new Error(`${glyph} has no layer in ${ref.name}.`);
  const report = correspondence(font, glyph, { reference: ref.id });
  const comparing = compare != null ? masterOf(font, compare) : null;
  const others = font.masters.filter((m) => m.id !== ref.id && g.layers[m.id]).map((m) => ({
    id: m.id, name: m.name, findings: report.masters.find((x) => x.master === m.name)?.findings.length ?? 0,
  }));
  if (compare != null && !comparing) throw new Error(`No master ${compare}. Masters: ${font.masters.map((m) => m.name).join(', ')}`);
  if (comparing && comparing.id === ref.id) throw new Error(`${ref.name} is the reference; compare it with another master.`);
  const cur = masterOf(font, current);
  const picked = comparing != null ? comparing
    : cur && cur.id !== ref.id && g.layers[cur.id] ? cur
      : masterOf(font, (others.find((o) => o.findings) ?? others[0])?.id);
  if (picked && !g.layers[picked.id]) throw new Error(`${glyph} has no layer in ${picked.name}.`);
  const refLayer = g.layers[ref.id];
  const base = {
    glyph,
    reference: { id: ref.id, name: ref.name },
    others,
    sources: { [ref.id]: sourcePaths(refLayer) },
  };
  if (!picked) return { ...base, compare: null, findings: [], displaced: {}, midpoint: { paths: [], omitted: [] }, node: null };
  const cmpLayer = g.layers[picked.id];
  const entry = report.masters.find((x) => x.master === picked.name);
  const findings = entry?.findings ?? [];
  // A point whose landmark sits elsewhere: interpolation pairs it with one reference point and its shape fits another.
  const displaced = /** @type {Record<string, Displaced>} */ ({});
  const pairs = entry?.pairs ?? {};
  for (const f of findings) {
    for (const [id, fits] of Object.entries(f.pairsAfter ?? {})) {
      if (pairs[id] !== fits) displaced[id] = { now: pairs[id] ?? null, fits };
    }
  }
  return {
    ...base,
    compare: { id: picked.id, name: picked.name },
    sources: { ...base.sources, [picked.id]: sourcePaths(cmpLayer) },
    findings,
    displaced,
    midpoint: midpointOf(refLayer, cmpLayer, ref.name, picked.name),
    node: select ? nodeInfo(font, glyph, ref, picked, pairs, displaced, cur ?? picked, select) : null,
  };
}

/** A selected point and the point interpolation pairs it with in the other source: both addresses and coordinates.
 * @param {Font} font
 * @param {string} glyph
 * @param {Master} ref
 * @param {Master} cmp
 * @param {Record<string, string>} pairs
 * @param {Record<string, Displaced>} displaced
 * @param {Master} inView
 * @param {string} id
 */
function nodeInfo(font, glyph, ref, cmp, pairs, displaced, inView, id) {
  const g = font.glyphs[glyph];
  const side = inView.id === ref.id ? ref : inView.id === cmp.id ? cmp : null;
  if (!side) return { id, note: `${inView.name} is neither source; switch to ${ref.name} or ${cmp.name} to see a pair` };
  const here = findPoint(g.layers[side.id], id);
  if (!here) return null;
  const other = side.id === ref.id ? cmp : ref;
  /** @param {Master} master @param {{ path: Path, point: Point } | null} hit @returns {PlacedPoint | null} */
  const at = (master, hit) => hit && { address: formatAddress(glyph, master.name, hit.path.id, hit.point.id), x: hit.point.x, y: hit.point.y };
  // Pairs are by position: the point at the same path and point index in the other source.
  const there = g.layers[other.id].paths[here.pathIndex]?.points[here.index];
  const pairedId = there?.id ?? null;
  /** @type {{ id: string, point: PlacedPoint | null, pairsWith: PlacedPoint | null, fits: PlacedPoint | null }} */
  const out = {
    id,
    point: at(side, here),
    pairsWith: there ? at(other, findPoint(g.layers[other.id], there.id)) : null,
    fits: null,
  };
  // Where the shape says the landmark is, when that is another point.
  const cmpId = side.id === cmp.id ? id : pairedId;
  const d = cmpId && displaced[cmpId];
  if (d && pairs[cmpId] !== d.fits) {
    out.fits = side.id === cmp.id
      ? at(ref, findPoint(g.layers[ref.id], d.fits))
      : at(cmp, findPoint(g.layers[cmp.id], Object.keys(displaced).find((k) => displaced[k].fits === id) ?? ''));
  }
  return out;
}

/**
 * The inspection the canvas and the Masters pane show for the session's view state. A comparison
 * source that no longer fits (deleted, made the default, or missing this glyph) falls back to auto,
 * so a later edit never leaves the view unable to draw.
 * @param {Font} font
 * @param {{ glyph: string, master: string, selection: Set<string> | string[], inspect: { compare: string | null } | null }} st
 */
export function inspectionInView(font, st) {
  const c = st.inspect?.compare ?? null;
  const fits = c != null && c !== defaultMasterOf(font).id && !!glyphNamed(font, st.glyph)?.layers[c] && font.masters.some((m) => m.id === c);
  const [select = null] = [...st.selection];
  return inspection(font, st.glyph, { compare: fits ? c : null, current: masterOfTarget(st.master), select });
}
