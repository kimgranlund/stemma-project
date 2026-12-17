// CFF stem hints for a static OTF, found from the final outlines (issue #87). Kim chose, on
// 15 December 2026, a hinter of Stemma's own in plain JavaScript with afdko's otfautohint
// (Apache License 2.0; afdko 4.x, otfautohint 3.0.0, read 15 December 2026) as the algorithm
// reference, so hinting works offline with no runtime dependency.
//
//   autohintTarget(font, target, resolved, glyphs, cff, upm) -> { bytes, notes }   the export's one entry:
//     one target's CFF table with hints, or an error that says why not (src/export/compile.js)
//   inside: glyphStems (one glyph's stems) and hintCffTable (every charstring and the Private DICT)
//
// What it does, as otfautohint does in outline: it finds edges (straight runs and curve extremes
// that run horizontally, or vertically), pairs an edge with ink on one side with the nearest
// facing edge that has ink on the other side, values a pair by its overlap over its width (long,
// thin pairs first), and keeps the best pairs that do not overlap. An edge inside a blue zone that
// no stem covers gets a ghost hint. Font-wide values (BlueValues, OtherBlues, StdHW, StdVW,
// StemSnapH, StemSnapV) go in the Private DICT.
//
// Not done yet: hint replacement (hintmask), counter hints and flex. Without hintmask the stems
// of one direction must not overlap (Type 2 Charstring Format, TN 5177, 16 March 2000, section
// 4.1), so where two stems would overlap the lower-valued one is dropped and the glyph is named.
//
// Ghost hints (TN 5177 section 4.1, and otfautohint's own output, checked 15 December 2026): a top
// edge at y is the stem (y, -20); a bottom edge at y is (y + 21, -21).

import { readCff, writeCff, decodeCharString, encodeCharString, withHints, dictEntry, PRIV } from './cff.js';
import { zonesToBlues, BLUE_METRICS } from '../core/checks.js';

/** @typedef {{ lo: number, hi: number, ghost?: 'top' | 'bottom', value: number }} Stem */
/** @typedef {{ type: string, pts: { x: number, y: number }[] }} Segment */

const STEPS = 24;

/** Points along a segment, start included, end left out. */
function flatten(seg) {
  const [p0, p1, p2, p3] = seg.pts;
  if (seg.type === 'line') return [p0];
  const out = [];
  for (let i = 0; i < STEPS; i++) {
    const t = i / STEPS, u = 1 - t;
    out.push({ x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x, y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y });
  }
  return out;
}

/** Nonzero winding number of a point against flattened contours. */
function inside(polys, x, y) {
  let w = 0;
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (a.y <= y) { if (b.y > y && (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y) > 0) w++; }
      else if (b.y <= y && (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y) < 0) w--;
    }
  }
  return w !== 0;
}

/** Where a cubic's coordinate `k` has a zero derivative, for t in (0, 1). */
function extremaT(a, b, c, d) {
  // B'(t)/3 = (b - a)(1-t)^2 + 2(c - b)(1-t)t + (d - c)t^2, as A t^2 + B t + C.
  const A = (b - a) - 2 * (c - b) + (d - c), B = 2 * ((c - b) - (b - a)), C = b - a;
  if (Math.abs(A) < 1e-9) return Math.abs(B) < 1e-9 ? [] : [-C / B];
  const disc = B * B - 4 * A * C;
  if (disc < 0) return [];
  const r = Math.sqrt(disc);
  return [(-B - r) / (2 * A), (-B + r) / (2 * A)];
}

/**
 * Edges that run along `along` ('x' for horizontal edges, which hstems pair), at a fixed `across`
 * coordinate: straight runs within half a unit, and curve extremes, each with its extent.
 * @param {Segment[][]} contours
 * @param {'x' | 'y'} along
 * @param {number} band how far a curve may leave the extreme's line and still count as the edge
 */
function edgesOf(contours, along, band) {
  const across = along === 'x' ? 'y' : 'x';
  const edges = [];
  for (const contour of contours) {
    for (const seg of contour) {
      const p = seg.pts, a = p[0], z = p[p.length - 1];
      if (seg.type === 'line') {
        if (Math.abs(a[across] - z[across]) <= 0.5 && Math.abs(a[along] - z[along]) > 0.5) edges.push({ at: (a[across] + z[across]) / 2, from: Math.min(a[along], z[along]), to: Math.max(a[along], z[along]) });
        continue;
      }
      const ts = extremaT(p[0][across], p[1][across], p[2][across], p[3][across]).filter((t) => t > 1e-6 && t < 1 - 1e-6);
      // An end with a handle along the edge is an extreme too (a node at the top of a bowl).
      if (Math.abs(p[1][across] - p[0][across]) < 0.5) ts.push(0);
      if (Math.abs(p[3][across] - p[2][across]) < 0.5) ts.push(1);
      const pts = [...flatten(seg), z];
      for (const t of ts) {
        const u = 1 - t;
        const at = u * u * u * p[0][across] + 3 * u * u * t * p[1][across] + 3 * u * t * t * p[2][across] + t * t * t * p[3][across];
        const near = pts.filter((q) => Math.abs(q[across] - at) <= band).map((q) => q[along]);
        if (near.length) edges.push({ at: Math.round(at), from: Math.min(...near), to: Math.max(...near) });
      }
    }
  }
  return edges;
}

/** Edges with the side their ink is on: `low` (ink below, or left) or `high` (ink above, or right). */
function sidedEdges(edges, polys, along) {
  const probe = (e, d) => {
    const m = (e.from + e.to) / 2;
    return along === 'x' ? inside(polys, m, e.at + d) : inside(polys, e.at + d, m);
  };
  const out = [];
  for (const e of edges) {
    const hi = probe(e, 1), lo = probe(e, -1);
    if (hi !== lo) out.push({ ...e, ink: hi ? 'high' : 'low' });
  }
  // One edge per line and side: pieces that touch are merged.
  out.sort((p, q) => p.at - q.at || p.from - q.from);
  const merged = [];
  for (const e of out) {
    const last = merged.find((m) => m.ink === e.ink && Math.abs(m.at - e.at) <= 0.5 && e.from <= m.to + 1 && e.to >= m.from - 1);
    if (last) { last.from = Math.min(last.from, e.from); last.to = Math.max(last.to, e.to); } else merged.push({ ...e });
  }
  return merged;
}

const overlaps = (a, b) => a.lo <= b.hi && b.lo <= a.hi;

/**
 * Stems of one direction: candidate pairs valued and chosen greedily, never two that overlap.
 * @returns {{ stems: Stem[], dropped: number }}
 */
function chooseStems(edges, polys, along, { minW, maxW, zones }) {
  const cands = [];
  for (const a of edges) {
    if (a.ink !== 'high') continue;
    for (const b of edges) {
      if (b.ink !== 'low' || b.at <= a.at) continue;
      const w = b.at - a.at;
      if (w < minW || w > maxW) continue;
      const from = Math.max(a.from, b.from), to = Math.min(a.to, b.to);
      // Edges that only touch at a corner (a bar's end against a stem) are no stem.
      if (to - from < 1) continue;
      const mid = (from + to) / 2, c = (a.at + b.at) / 2;
      if (!(along === 'x' ? inside(polys, mid, c) : inside(polys, c, mid))) continue;
      cands.push({ lo: a.at, hi: b.at, value: (to - from + 1) / w });
    }
  }
  if (zones) {
    for (const e of edges) {
      const z = zones.find((q) => e.at >= q.lo && e.at <= q.hi);
      if (!z) continue;
      // Ink below a top edge, above a bottom edge: the edge faces the zone's own side.
      if (z.top && e.ink === 'low') cands.push({ lo: e.at - 20, hi: e.at, ghost: 'top', value: 0 });
      if (!z.top && e.ink === 'high') cands.push({ lo: e.at, hi: e.at + 21, ghost: 'bottom', value: 0 });
    }
  }
  cands.sort((p, q) => q.value - p.value || p.lo - q.lo || p.hi - q.hi);
  const stems = [];
  let dropped = 0;
  for (const c of cands) {
    if (stems.some((s) => s.lo === c.lo && s.hi === c.hi)) continue;
    // A ghost is only wanted where no stem already holds the edge.
    if (c.ghost && stems.some((s) => (c.ghost === 'top' ? s.hi === c.hi : s.lo === c.lo))) continue;
    if (stems.some((s) => overlaps(s, c))) { if (!c.ghost) dropped++; continue; }
    stems.push(c);
  }
  stems.sort((p, q) => p.lo - q.lo);
  return { stems, dropped };
}

/**
 * One glyph's hints from its final cubic contours.
 * @param {Segment[][]} contours
 * @param {{ zones: { lo: number, hi: number, top: boolean }[], upm: number }} options
 * @returns {{ h: Stem[], v: Stem[], dropped: number }}
 */
function glyphStems(contours, { zones, upm }) {
  const closed = contours.filter((c) => c.length);
  if (!closed.length) return { h: [], v: [], dropped: 0 };
  const polys = closed.map((c) => c.flatMap(flatten));
  const band = Math.max(1, upm / 250), minW = Math.max(1, upm / 200), maxW = upm / 3;
  const hs = chooseStems(sidedEdges(edgesOf(closed, 'x', band), polys, 'x'), polys, 'x', { minW, maxW, zones });
  const vs = chooseStems(sidedEdges(edgesOf(closed, 'y', band), polys, 'y'), polys, 'y', { minW, maxW, zones: null });
  return { h: hs.stems, v: vs.stems, dropped: hs.dropped + vs.dropped };
}

/** Type 2 stem operands: each stem's start relative to the previous stem's end, then its width. */
function stemOperands(stems) {
  const out = [];
  let end = 0;
  for (const s of stems) {
    const [pos, width] = s.ghost === 'top' ? [s.hi, -20] : s.ghost === 'bottom' ? [s.lo + 21, -21] : [s.lo, s.hi - s.lo];
    out.push(pos - end, width);
    end = pos + width;
  }
  return out;
}

/** A Type 2 / CFF delta list: the first value, then each value less the one before it. */
const deltas = (vals) => vals.map((v, i) => (i ? v - vals[i - 1] : v));

/** The most frequent widths of non-ghost stems, weighted by how often they occur, most frequent first. */
function commonWidths(stems) {
  const count = new Map();
  for (const s of stems) if (!s.ghost) count.set(s.hi - s.lo, (count.get(s.hi - s.lo) ?? 0) + 1);
  return [...count].sort((p, q) => q[1] - p[1] || p[0] - q[0]).map(([w]) => w);
}

/** At most 23 stems a direction, so the width and all operands stay within the 48-operand stack. */
const MAX_STEMS = 23;

/**
 * The CFF table with stem hints in every charstring that has stems, and the font's hint values
 * in its Private DICT. Stem values the font gives in its info (postscriptStdHW, postscriptStdVW,
 * postscriptStemSnapH and V, postscriptBlueScale, Shift and Fuzz) win over measured ones; the blue
 * zones come from the caller (src/export/compile.js).
 * @param {Uint8Array} bytes the unhinted CFF table src/export/cffWrite.js wrote
 * @param {{ name: string, cubic?: Segment[][] }[]} glyphs in glyph id order
 * @param {{ blues: number[], otherBlues: number[], upm: number, info?: Record<string, any> }} options
 */
function hintCffTable(bytes, glyphs, { blues, otherBlues, upm, info = {} }) {
  const cff = readCff(bytes);
  if (cff.charStrings.length !== glyphs.length) throw new Error(`autohint: the CFF table has ${cff.charStrings.length} glyphs, the font ${glyphs.length}`);
  const zones = [];
  for (let i = 0; i + 1 < blues.length; i += 2) zones.push({ lo: blues[i], hi: blues[i + 1], top: i > 0 });
  for (let i = 0; i + 1 < otherBlues.length; i += 2) zones.push({ lo: otherBlues[i], hi: otherBlues[i + 1], top: false });
  const all = { h: [], v: [] }, hinted = [], unhinted = [], crowded = [];
  cff.charStrings = cff.charStrings.map((cs, gid) => {
    const g = glyphs[gid];
    const r = glyphStems(g.cubic ?? [], { zones, upm });
    // Past the stack's room, the best-valued stems stay (in position order, as Type 2 wants).
    const best = (stems) => stems.slice().sort((p, q) => q.value - p.value).slice(0, MAX_STEMS).sort((p, q) => p.lo - q.lo);
    if (r.h.length > MAX_STEMS || r.v.length > MAX_STEMS) { crowded.push(g.name); r.h = best(r.h); r.v = best(r.v); }
    if (r.dropped) crowded.push(g.name);
    if (!r.h.length && !r.v.length) { if (g.cubic?.length) unhinted.push(g.name); return cs; }
    hinted.push(g.name);
    // .notdef's box is no stem of the design, so it is left out of StdHW and StdVW.
    if (g.name !== '.notdef') { all.h.push(...r.h); all.v.push(...r.v); }
    return encodeCharString(withHints(decodeCharString(cs), stemOperands(r.h), stemOperands(r.v)));
  });
  const given = (k) => { const v = Array.isArray(info[k]) ? info[k] : info[k] != null ? [info[k]] : null; const n = v?.map(Number).filter(Number.isFinite); return n?.length ? n : null; };
  const hw = commonWidths(all.h), vw = commonWidths(all.v);
  const priv = new Map(cff.privateDict.map((e) => [e.op, e]));
  const set = (op, vals) => { if (vals?.length) priv.set(op, { op, operands: vals, raw: dictEntry(op, vals) }); };
  set(PRIV.BlueValues, deltas(blues));
  set(PRIV.OtherBlues, deltas(otherBlues));
  set(PRIV.StdHW, given('postscriptStdHW') ?? hw.slice(0, 1));
  set(PRIV.StdVW, given('postscriptStdVW') ?? vw.slice(0, 1));
  set(PRIV.StemSnapH, deltas((given('postscriptStemSnapH') ?? hw.slice(0, 12)).slice().sort((p, q) => p - q)));
  set(PRIV.StemSnapV, deltas((given('postscriptStemSnapV') ?? vw.slice(0, 12)).slice().sort((p, q) => p - q)));
  // BlueScale: overshoot is held flat below 1 / BlueScale pixels per unit, so the tallest zone
  // times BlueScale must stay under 1 (TN 5176 / Type 1 spec, BlueScale). Lowered only if needed.
  const tallest = Math.max(0, ...zones.map((z) => z.hi - z.lo));
  const scale = given('postscriptBlueScale')?.[0] ?? (tallest * 0.039625 >= 1 ? Math.floor(0.99 / tallest * 1e6) / 1e6 : null);
  if (scale != null) set(PRIV.BlueScale, [scale]);
  set(PRIV.BlueShift, given('postscriptBlueShift'));
  set(PRIV.BlueFuzz, given('postscriptBlueFuzz'));
  // A DICT's operators may come in any order, but ascending reads best and matches makeotf.
  cff.privateDict = [...priv.values()].sort((p, q) => (p.op % 1200) + (p.op >= 1200 ? 100 : 0) - ((q.op % 1200) + (q.op >= 1200 ? 100 : 0)));
  return { bytes: writeCff(cff), report: { hinted, unhinted, crowded, stdHW: given('postscriptStdHW')?.[0] ?? hw[0] ?? null, stdVW: given('postscriptStdVW')?.[0] ?? vw[0] ?? null, blues, otherBlues } };
}

// ---------------------------------------------------------------- one export target

/** Glyph lib keys that hold hints drawn by hand (UFO 3 public.postscript.hints; Adobe's autohint data). */
const MANUAL_HINT_KEYS = ['public.postscript.hints', 'com.adobe.type.autohint'];

/** Exported glyphs whose layers carry hints drawn by hand: the autohinter would replace them. */
function manualHintGlyphs(font, names) {
  return names.filter((n) => Object.values(font.glyphs[n]?.layers ?? {}).some((l) => MANUAL_HINT_KEYS.some((k) => l?.lib?.[k] != null)) || MANUAL_HINT_KEYS.some((k) => font.glyphs[n]?.lib?.[k] != null));
}

/**
 * The masters a target is drawn from, with weights: the master itself, or an instance's masters
 * (a derived italic is read through its source; shearing moves no zone).
 */
function targetMasters(font, target, resolved) {
  const t = target.kind === 'derived' ? target.source : target;
  if (t.kind === 'master') return [{ m: font.masters.find((x) => x.id === t.id), w: 1 }];
  return Object.entries(resolved.weights ?? {}).map(([name, w]) => ({ m: font.masters.find((x) => x.name === name), w })).filter((x) => x.m);
}

/**
 * BlueValues and OtherBlues for one target: the zones of its masters, blended with the target's
 * weights at its own metrics; else the postscriptBlueValues its master's fontinfo kept as written
 * (zones that do not sit on a metric line). The first BlueValues pair is the baseline zone (Type 1
 * Font Format, BlueValues), so a font with no baseline zone gets a flat one at its baseline.
 */
function targetBlues(font, target, resolved) {
  const used = targetMasters(font, target, resolved);
  const keys = ['baseline', ...BLUE_METRICS.filter((k) => k !== 'baseline'), 'descender'].filter((k) => used.length && used.every(({ m }) => Number.isFinite(m.zones?.[k])));
  if (keys.length) {
    const zones = Object.fromEntries(keys.map((k) => [k, Math.round(used.reduce((s, { m, w }) => s + w * m.zones[k], 0))]));
    const { postscriptBlueValues: blues, postscriptOtherBlues: otherBlues } = zonesToBlues({ metrics: resolved.metrics, zones });
    const base = resolved.metrics?.baseline ?? 0;
    return checkedBlues(zones.baseline != null ? blues : [base, base, ...blues], otherBlues);
  }
  const raw = used[0]?.m.ufo?.fontinfo ?? {};
  const list = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : []);
  const blues = list(raw.postscriptBlueValues);
  if (blues.length) return checkedBlues(blues, list(raw.postscriptOtherBlues));
  return null;
}

/**
 * Blue zones as the Private DICT may hold them (Type 1 Font Format, chapter 5: BlueValues at most
 * 7 pairs, OtherBlues at most 5, each pair bottom then top, zones in ascending order and at least
 * 2 * BlueFuzz + 1 = 3 units apart). Two lines with the same zone (an ascender at the cap height)
 * become one zone, and zones that overlap are joined; anything else that breaks a rule is a problem.
 * @returns {{ blues: number[], otherBlues: number[] } | { problem: string }}
 */
function checkedBlues(blues, otherBlues) {
  const pairs = (list) => Array.from({ length: list.length / 2 }, (_, i) => [list[2 * i], list[2 * i + 1]]);
  if (blues.length % 2 || otherBlues.length % 2) return { problem: 'its postscriptBlueValues or postscriptOtherBlues has an odd number of values; each zone is a bottom and a top' };
  const join = (list) => {
    const out = [];
    for (const [lo, hi] of pairs(list)) {
      if (hi < lo) return null;
      const last = out[out.length - 1];
      if (last && lo <= last[1] + 2) last[1] = Math.max(last[1], hi);
      else out.push([lo, hi]);
    }
    return out;
  };
  // The baseline pair stays first; the other zones are sorted after it.
  const [base, ...rest] = pairs(blues);
  const sorted = [base, ...rest.sort((p, q) => p[0] - q[0])].flat();
  const b = join(sorted), o = join(pairs(otherBlues).sort((p, q) => p[0] - q[0]).flat());
  if (!b || !o) return { problem: 'a blue zone has its top below its bottom' };
  if (b.length > 7 || o.length > 5) return { problem: `${b.length} blue zones and ${o.length} other blues; CFF holds at most 7 and 5` };
  return { blues: b.flat(), otherBlues: o.flat() };
}

/**
 * The hinted CFF table for one target, or a reason it cannot be hinted. The reason says what to
 * do next, and that an export without autohint builds the same font unhinted.
 * @param {any} font
 * @param {any} target
 * @param {any} resolved what resolveExportTarget gave for the target
 * @param {{ name: string, cubic?: Segment[][] }[]} glyphs the built glyphs, in glyph id order
 * @param {Uint8Array} cff the unhinted CFF table
 * @param {number} upm
 * @returns {{ bytes: Uint8Array, notes: string[] }}
 */
export function autohintTarget(font, target, resolved, glyphs, cff, upm) {
  const unhinted = 'Export without autohint for an unhinted font.';
  const manual = manualHintGlyphs(font, glyphs.map((g) => g.name));
  if (manual.length) throw new Error(`autohint: ${manual.length} glyph${manual.length === 1 ? ' has' : 's have'} hints drawn by hand (${manual.slice(0, 8).join(', ')}${manual.length > 8 ? ' ...' : ''}), which autohinting would replace. ${unhinted}`);
  const blues = targetBlues(font, target, resolved);
  if (!blues) throw new Error(`autohint: ${target.styleName} has no overshoot zones, which the hints align to. Set the master's zones in the Zones pane, or with edit setMaster and zones. ${unhinted}`);
  if ('problem' in blues) throw new Error(`autohint: ${target.styleName}: ${blues.problem}. ${unhinted}`);
  // A master's own stem values (postscriptStdVW and the rest) are used for that master only; an
  // instance between masters gets measured values, which follow its own stems.
  const own = targetMasters(font, target, resolved);
  const raw = own.length === 1 && own[0].w === 1 ? own[0].m.ufo?.fontinfo ?? {} : {};
  const { bytes, report } = hintCffTable(cff, glyphs, { blues: blues.blues, otherBlues: blues.otherBlues, upm, info: raw });
  if (!report.hinted.length) throw new Error(`autohint: no stems were found in ${target.styleName}, so nothing would be hinted. ${unhinted}`);
  const list = (names) => `${names.slice(0, 8).join(', ')}${names.length > 8 ? ` and ${names.length - 8} more` : ''}`;
  const notes = [`${target.styleName}: CFF hints by Stemma's autohinter in ${report.hinted.length} of ${report.hinted.length + report.unhinted.length} glyphs; BlueValues ${report.blues.join(' ')}${report.otherBlues.length ? `, OtherBlues ${report.otherBlues.join(' ')}` : ''}; StdHW ${report.stdHW ?? 'none'}, StdVW ${report.stdVW ?? 'none (no vertical stems, as in a slanted italic)'}. No hint replacement yet.`];
  if (report.unhinted.length) notes.push(`${target.styleName}: no stems found, left unhinted: ${list(report.unhinted)}.`);
  if (report.crowded.length) notes.push(`${target.styleName}: overlapping stems, one of each pair hinted (hint replacement would keep both): ${list(report.crowded)}.`);
  return { bytes, notes };
}
