// Specimen pages: split a page (a Behance or foundry specimen, a long screenshot or a single
// sheet) into its panels, read each panel's ink against its own background, and isolate every
// example glyph in it, with the parts that make it up (the dot of an i belongs to its stem).
// Pure functions over decoded pixels (docs/design/specimen-ingestion.md); nothing here names a
// character: which character a glyph is, the model judges from its crop, and the record says so.

import { otsu, partsOf } from './bitmap.js';
import { closeMask } from './linefill.js';
/** @import { RGBAImage } from './png.js' */
/** @import { PixelBox } from './bitmap.js' */

/** @typedef {[number, number, number]} RGB */
/**
 * A part of a glyph: a connected piece of ink, in the panel's pixels.
 * label: its label in the partition it was read from; members: the labels of the strands a
 * hatched glyph's part joins.
 * @typedef {{ box: PixelBox, pixels: number, label?: number, members?: number[] }} Part
 */
/**
 * An isolated glyph: its parts, the largest first, and its box.
 * @typedef {{ id: string, line: number, box: PixelBox, parts: Part[], pixels: number, rule?: boolean, fused?: boolean }} SpecimenGlyph
 */

const q = (/** @type {number} */ v) => v >> 2; // 64 levels per channel for colour modes

/**
 * The commonest colour of the pixels in a box (sampled on a grid of about 40,000 points), as RGB.
 * @param {RGBAImage} img @param {PixelBox} box
 * @param {{ border?: boolean }} [o] border: only the box's top and bottom two rows. Not its sides:
 *   cards often run the full width of a column, so a column's sides are mostly card.
 * @returns {RGB}
 */
function modeColour({ width, rgba }, box, { border = false } = {}) {
  const counts = new Map();
  const W = box.x1 - box.x0, H = box.y1 - box.y0;
  const step = border ? 1 : Math.max(1, Math.floor(Math.sqrt((W * H) / 40000)));
  const add = (/** @type {number} */ x, /** @type {number} */ y) => {
    const i = (y * width + x) * 4;
    const a = rgba[i + 3] / 255;
    const c = [0, 1, 2].map((k) => Math.round(rgba[i + k] * a + 255 * (1 - a)));
    const key = (q(c[0]) << 12) | (q(c[1]) << 6) | q(c[2]);
    const e = counts.get(key);
    if (e) { e.n++; e.sum[0] += c[0]; e.sum[1] += c[1]; e.sum[2] += c[2]; } else counts.set(key, { n: 1, sum: c });
  };
  if (border) {
    for (let x = box.x0; x < box.x1; x++) for (const y of new Set([box.y0, box.y0 + 1, box.y1 - 2, box.y1 - 1])) if (y >= box.y0 && y < box.y1) add(x, y);
  } else {
    for (let y = box.y0; y < box.y1; y += step) for (let x = box.x0; x < box.x1; x += step) add(x, y);
  }
  let best = null;
  for (const e of counts.values()) if (!best || e.n > best.n) best = e;
  if (!best) return [255, 255, 255];
  return /** @type {RGB} */ (best.sum.map((/** @type {number} */ s) => Math.round(s / best.n)));
}

const differs = (/** @type {RGB} */ a, /** @type {RGB} */ b, /** @type {number} */ tol) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) > tol;
const area = (/** @type {PixelBox} */ b) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
/** Intersection over union of two boxes. @param {PixelBox} a @param {PixelBox} b */
const iou = (a, b) => {
  const i = area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
  return i / (area(a) + area(b) - i || 1);
};
const grey = (/** @type {RGB} */ c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

const overlap = (/** @type {number} */ a0, /** @type {number} */ a1, /** @type {number} */ b0, /** @type {number} */ b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
const union = (/** @type {PixelBox} */ a, /** @type {PixelBox} */ b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

/** @typedef {{ id: string, box: PixelBox, background: RGB }} Panel */

/** @typedef {{ u: number, v0: number, v1: number, last: number, seen: number, c: RGB }} Edge */

/**
 * Long straight edges across lines of pixels: where a flat run of one colour starts (a leading
 * edge) or ends (a trailing edge) at the same position u in line after line v. An edge hidden
 * for up to bridge lines (glyphs running over it) continues, and an edge must be seen along
 * at least 40% of its length.
 * @param {number} U positions along a line @param {number} V lines
 * @param {(u: number, v: number) => number} at the pixel index of (u, v)
 * @param {(p: number, q: number) => boolean} same @param {(p: number) => RGB} colourAt
 * @param {{ tolerance: number, minLength: number, bridge: number }} o
 * @returns {[Edge[], Edge[]]} the leading and the trailing edges
 */
function edgesOf(U, V, at, same, colourAt, { tolerance, minLength, bridge }) {
  const FLAT = 4;
  /** @type {Edge[]} */
  const leading = [];
  /** @type {Edge[]} */
  const trailing = [];
  /** @type {Map<number, Edge>} */
  const openL = new Map(), openT = new Map();
  const close = (/** @type {Map<number, Edge>} */ open, /** @type {Edge[]} */ done, /** @type {number} */ v, /** @type {boolean} */ all) => {
    for (const [u, e] of open) if (all || v - e.last > bridge) { open.delete(u); if (e.v1 - e.v0 >= minLength && e.seen >= 0.4 * (e.v1 - e.v0)) done.push(e); }
  };
  const extend = (/** @type {Map<number, Edge>} */ open, /** @type {number} */ u, /** @type {number} */ v, /** @type {number} */ p) => {
    const e = open.get(u);
    if (e && differs(e.c, colourAt(p), tolerance)) return;
    if (e) { e.v1 = v + 1; e.last = v; e.seen++; } else open.set(u, { u, v0: v, v1: v + 1, last: v, seen: 1, c: colourAt(p) });
  };
  for (let v = 0; v < V; v++) {
    for (let u = 0; u <= U - FLAT; u++) {
      const p = at(u, v);
      let flat = true;
      for (let k = 1; k < FLAT && flat; k++) flat = same(p, at(u + k, v));
      if (!flat) continue;
      if (u === 0 || !same(at(u - 1, v), p)) extend(openL, u, v, p);
      const end = u + FLAT;
      if (end === U || !same(at(end - 1, v), at(end, v))) extend(openT, end, v, at(end - 1, v));
    }
    close(openL, leading, v, false); close(openT, trailing, v, false);
  }
  close(openL, leading, V, true); close(openT, trailing, V, true);
  return [leading, trailing];
}

/**
 * Split a page into panels: the rectangles of one flat colour that stand apart from what
 * surrounds them (the cards of a Behance page, the sheets of a PDF specimen, a dark footer).
 * A panel shows as two long vertical edges, a left one where the colour changes to the panel's
 * and stays flat for a few pixels, and a right one where it changes back, at the same rows;
 * a few rows where glyphs run over an edge are bridged. A pair of edges is a panel when its top
 * and bottom rows are mostly the panel's colour too, which two glyph stems that happen to face
 * each other are not. A panel holding others (a white column holding cards) is a container and
 * is dropped. A sheet with no panels in it is one panel.
 * @param {RGBAImage} img
 * @param {{ tolerance?: number, minWidth?: number, minHeight?: number, bridge?: number }} [o]
 *   tolerance: channel difference still read as one colour; minWidth: narrowest panel, as a
 *   share of the image's width; minHeight: shortest panel in pixels; bridge: the most rows an
 *   edge may be hidden for
 * @returns {{ page: RGB, panels: Panel[] }}
 */
export function splitPanels(img, { tolerance = 3, minWidth = 0.15, minHeight = 32, bridge = 12 } = {}) {
  const { width, height, rgba } = img;
  const page = modeColour(img, { x0: 0, y0: 0, x1: width, y1: height }, { border: true });
  // Flattened over white, one byte per channel.
  const rgb = new Uint8Array(width * height * 3);
  for (let p = 0; p < width * height; p++) {
    const a = rgba[p * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) rgb[p * 3 + k] = Math.round(rgba[p * 4 + k] * a + 255 * (1 - a));
  }
  const same = (/** @type {number} */ p, /** @type {number} */ q) => Math.abs(rgb[p * 3] - rgb[q * 3]) <= tolerance && Math.abs(rgb[p * 3 + 1] - rgb[q * 3 + 1]) <= tolerance && Math.abs(rgb[p * 3 + 2] - rgb[q * 3 + 2]) <= tolerance;
  const colourAt = (/** @type {number} */ p) => /** @type {RGB} */ ([rgb[p * 3], rgb[p * 3 + 1], rgb[p * 3 + 2]]);
  const minW = Math.max(8, Math.round(minWidth * width));
  /** @param {PixelBox} b @param {RGB} c the share of the box's sides in colour c (top and bottom, or left and right) */
  const sideShare = (b, c, /** @type {boolean} */ rows) => {
    let n = 0, all = 0;
    if (rows) for (const y of [b.y0, b.y1 - 1]) for (let x = b.x0; x < b.x1; x++) { all++; if (!differs(colourAt(y * width + x), c, tolerance)) n++; }
    else for (const x of [b.x0, b.x1 - 1]) for (let y = b.y0; y < b.y1; y++) { all++; if (!differs(colourAt(y * width + x), c, tolerance)) n++; }
    return n / (all || 1);
  };
  /** @type {{ c: RGB, box: PixelBox }[]} */
  const rects = [];
  // Twice: vertical edges paired left to right, then horizontal edges paired top to bottom, so a
  // panel whose glyphs bleed off its sides is still found by its top and bottom, and the reverse.
  for (const across of [true, false]) {
    const U = across ? width : height, V = across ? height : width;
    const at = (/** @type {number} */ u, /** @type {number} */ v) => (across ? v * width + u : u * width + v);
    const [lefts, rights] = edgesOf(U, V, at, same, colourAt, { tolerance, minLength: minHeight, bridge });
    // Across the edges the panel must be minW wide (or minHeight tall); along them, the reverse.
    const minSpan = across ? minW : minHeight, minAlong = across ? minHeight : minW;
    for (const l of lefts) {
      // The nearest trailing edge of the same colour that runs along at least half the stretch
      // closes it, and must be far enough and run along about the same stretch: so the left side
      // of a stem pairs with its right side (too narrow to be a panel) and never with a stem
      // farther on, while a card's left side skips the short sides of the glyphs inside it.
      let best = null;
      for (const r of rights) {
        if (r.u <= l.u || differs(l.c, r.c, tolerance)) continue;
        if (Math.min(l.v1, r.v1) - Math.max(l.v0, r.v0) < 0.5 * (l.v1 - l.v0)) continue;
        if (!best || r.u < best.u) best = r;
      }
      if (best) {
        const r = best;
        const v0 = Math.max(l.v0, r.v0), v1 = Math.min(l.v1, r.v1);
        if (r.u - l.u < minSpan || v1 - v0 < minAlong || v1 - v0 < 0.9 * Math.max(l.v1 - l.v0, r.v1 - r.v0)) continue;
        const box = across ? { x0: l.u, y0: v0, x1: r.u, y1: v1 } : { x0: v0, y0: l.u, x1: v1, y1: r.u };
        if (sideShare(box, l.c, across) < 0.3) continue;
        // The two passes find most panels twice, a few pixels apart where an edge was hidden: keep the larger.
        const dup = rects.find((o) => !differs(o.c, l.c, tolerance) && iou(o.box, box) >= 0.8);
        if (!dup) rects.push({ c: l.c, box });
        else if (area(box) > area(dup.box)) dup.box = box;
      }
    }
  }
  // Inside: most of a lies within b. Not all: the two passes can place one edge a few pixels apart.
  const inside = (/** @type {PixelBox} */ a, /** @type {PixelBox} */ b) => a !== b && area(a) <= area(b) && area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) }) >= 0.8 * area(a);
  // Largest first: a rectangle whose rectangles cover half of it or more is a container (a
  // column holding cards) and gives way to them; otherwise it is a panel, and what lies inside it
  // (a frame round one glyph, two stems facing each other) is part of the panel, not a panel.
  rects.sort((a, b) => area(b.box) - area(a.box));
  /** @type {{ c: RGB, box: PixelBox }[]} */
  let kept = [];
  for (const r of rects) {
    if (kept.some((k) => inside(r.box, k.box))) continue;
    const children = rects.filter((o) => inside(o.box, r.box) && !rects.some((m) => m !== r && inside(o.box, m.box) && inside(m.box, r.box)));
    // Bands of the panel's own colour split only by thin lines are a panel ruled across, not
    // cards: rules divide a setting or a style grid, and the bands between them are its parts.
    const bands = [...children].sort((a, b) => a.box.y0 - b.box.y0);
    const ruled = bands.length >= 2 && bands.every((o, i) => !differs(o.c, r.c, tolerance) && (i === 0 || o.box.y0 - bands[i - 1].box.y1 <= 4));
    if (!ruled && children.reduce((s, o) => s + area(o.box), 0) >= 0.5 * area(r.box)) continue;
    kept.push(r);
  }
  // A panel with no ink in it is a gutter or a blank band.
  kept = kept.filter((r) => {
    let n = 0;
    const step = Math.max(1, Math.floor(Math.sqrt(area(r.box) / 20000)));
    for (let y = r.box.y0; y < r.box.y1; y += step) for (let x = r.box.x0; x < r.box.x1; x += step) if (differs(colourAt(y * width + x), r.c, 24)) n++;
    return n >= 8;
  });
  if (!kept.length) kept = [{ c: page, box: { x0: 0, y0: 0, x1: width, y1: height } }];
  kept.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
  return { page, panels: kept.map((r, i) => ({ id: `panel-${i + 1}`, box: r.box, background: r.c })) };
}

/**
 * The ink of a panel against its own background: darkness is the distance of each pixel's grey
 * from the background's, split by Otsu's threshold, so dark glyphs on a light card and light
 * glyphs on a dark one read the same. Colour: the share of ink pixels with a chroma over 48,
 * and their hues in 30° bins.
 * @param {RGBAImage} img @param {PixelBox} box @param {RGB} background
 */
export function panelInk(img, box, background) {
  const { width, rgba } = img;
  const W = box.x1 - box.x0, H = box.y1 - box.y0;
  const bg = grey(background);
  const dark = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = ((y + box.y0) * width + x + box.x0) * 4;
      const a = rgba[i + 3] / 255;
      const c = /** @type {RGB} */ ([0, 1, 2].map((k) => rgba[i + k] * a + 255 * (1 - a)));
      // Colour counts as ink too: the larger of the grey distance and the channel distance.
      const d = Math.max(Math.abs(grey(c) - bg), 0.6 * Math.max(Math.abs(c[0] - background[0]), Math.abs(c[1] - background[1]), Math.abs(c[2] - background[2])));
      dark[y * W + x] = Math.min(255, Math.round(d));
    }
  }
  const t = Math.max(24, otsu(dark));
  const mask = new Uint8Array(W * H);
  let ink = 0, chromatic = 0;
  const hues = new Float64Array(12);
  for (let p = 0; p < mask.length; p++) {
    if (dark[p] < t) continue;
    mask[p] = 1; ink++;
    const x = p % W, y = (p - x) / W;
    const i = ((y + box.y0) * width + x + box.x0) * 4;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx - mn > 48) {
      chromatic++;
      let h = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4;
      h = (h * 60 + 360) % 360;
      hues[Math.floor(h / 30) % 12]++;
    }
  }
  const hueBins = [...hues.entries()].filter(([, n]) => chromatic && n >= 0.1 * chromatic).map(([k]) => k * 30 + 15);
  // Inks of several colours (a lettering piece with a colour per word, ribbons that cross): each
  // ink pixel's colour class, 1 for grey and 2 on for the panel's hues, so parts of different
  // colours stay apart where they touch. Only when the panel has two inks or more. A hue is
  // the mean of its 30° bin's pixels, and hues under 20° apart are one (a red either side of
  // 0°, a blue across a bin edge); a pixel takes the nearest. A word's pale anti-aliased rim
  // reads as grey: grey pixels next to a coloured one take its class, twice over, so the rim
  // stays with its word.
  let classes = null;
  const greyShare = ink ? 1 - chromatic / ink : 0;
  if (hueBins.length + (greyShare >= 0.1 ? 1 : 0) >= 2 && chromatic >= 0.1 * ink) {
    const hueAt = new Float32Array(W * H).fill(-1);
    const sums = Array.from({ length: 12 }, () => ({ c: 0, s: 0 }));
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) continue;
      const x = p % W, y = (p - x) / W;
      const i = ((y + box.y0) * width + x + box.x0) * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx - mn <= 48) continue;
      let h = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4;
      h = (h * 60 + 360) % 360;
      hueAt[p] = h;
      const k = Math.floor(h / 30) % 12;
      sums[k].c += Math.cos((h * Math.PI) / 180); sums[k].s += Math.sin((h * Math.PI) / 180);
    }
    const gap = (/** @type {number} */ a, /** @type {number} */ b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
    /** @type {{ c: number, s: number, h: number }[]} */
    let seeds = hueBins.map((centre) => { const k = Math.floor(centre / 30) % 12; return { ...sums[k], h: ((Math.atan2(sums[k].s, sums[k].c) * 180) / Math.PI + 360) % 360 }; });
    for (let merged = true; merged;) {
      merged = false;
      for (let a = 0; a < seeds.length && !merged; a++) for (let b = a + 1; b < seeds.length; b++) {
        if (gap(seeds[a].h, seeds[b].h) >= 20) continue;
        const c = seeds[a].c + seeds[b].c, s = seeds[a].s + seeds[b].s;
        seeds = [...seeds.filter((_, k) => k !== a && k !== b), { c, s, h: ((Math.atan2(s, c) * 180) / Math.PI + 360) % 360 }];
        merged = true; break;
      }
    }
    classes = new Uint8Array(W * H);
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) continue;
      const h = hueAt[p];
      if (h < 0) { classes[p] = 1; continue; }
      let best = 0, far = Infinity;
      seeds.forEach((sd, k) => { const d = gap(h, sd.h); if (d < far) { far = d; best = k; } });
      classes[p] = 2 + best;
    }
    for (let pass = 0; pass < 2; pass++) {
      const before = classes.slice();
      for (let p = 0; p < before.length; p++) {
        if (before[p] !== 1) continue;
        const x = p % W, y = (p - x) / W;
        let take = 0;
        for (let dy = -1; dy <= 1 && !take; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          if (before[yy * W + xx] >= 2) { take = before[yy * W + xx]; break; }
        }
        if (take) classes[p] = take;
      }
    }
  }
  // Rules between cells are often hairlines in a light grey that Otsu's threshold, set between
  // the card and the glyphs' black, reads as paper: a faint mask at a quarter of it keeps them.
  const faint = new Uint8Array(W * H);
  for (let p = 0; p < faint.length; p++) faint[p] = dark[p] >= Math.max(16, t / 4) ? 1 : 0;
  return { width: W, height: H, mask, faint, classes, threshold: t, inkShare: ink / (W * H || 1), colour: { chromaticShare: ink ? chromatic / ink : 0, hues: hueBins } };
}


/**
 * Join the strands of a hatched glyph into one part: line-fill drawn as separate straight lines
 * (horizontal or vertical: thin, three times as long as thick, a parallel neighbour within a
 * few thicknesses) is one glyph, found by closing the gaps between its strands only. Other
 * parts are left as they are, so letters set close together are never joined.
 * @param {Uint8Array} mask @param {number} width @param {number} height
 * @param {Int32Array | Uint32Array | number[]} labels @param {{ label: number, box: PixelBox, pixels: number }[]} parts
 * @returns {Part[]}
 */
function hatchedTogether(mask, width, height, labels, parts) {
  const thin = (/** @type {PixelBox} */ b) => { const w = b.x1 - b.x0, h = b.y1 - b.y0; return Math.min(w, h) <= 5 && Math.max(w, h) >= 3 * Math.min(w, h); };
  const flat = (/** @type {PixelBox} */ b) => b.x1 - b.x0 >= b.y1 - b.y0;
  const near = (/** @type {PixelBox} */ a, /** @type {PixelBox} */ b) => {
    if (flat(a) !== flat(b)) return false;
    const t = flat(a) ? Math.max(a.y1 - a.y0, b.y1 - b.y0) : Math.max(a.x1 - a.x0, b.x1 - b.x0);
    return flat(a) ? overlap(a.x0, a.x1, b.x0, b.x1) > 0 && Math.abs(a.y0 - b.y0) <= 4 * t + 4 && a.y0 !== b.y0
      : overlap(a.y0, a.y1, b.y0, b.y1) > 0 && Math.abs(a.x0 - b.x0) <= 4 * t + 4 && a.x0 !== b.x0;
  };
  const strands = parts.filter((p) => thin(p.box));
  const inHatch = new Set(strands.filter((p) => strands.filter((o) => o !== p && near(p.box, o.box)).length >= 2).map((p) => p.label));
  const plain = parts.filter((p) => !inHatch.has(p.label)).map((p) => ({ box: p.box, pixels: p.pixels, label: p.label }));
  if (inHatch.size < 6) return parts.map((p) => ({ box: p.box, pixels: p.pixels, label: p.label }));
  const only = new Uint8Array(width * height);
  for (let i = 0; i < only.length; i++) if (labels[i] && inHatch.has(labels[i])) only[i] = 1;
  const thickest = Math.max(...strands.filter((p) => inHatch.has(p.label)).map((p) => Math.min(p.box.x1 - p.box.x0, p.box.y1 - p.box.y0)));
  // Strands lie at most 4 thicknesses + 4 apart (near), so closing by the thickness + 2 joins one glyph's strands.
  const joined = partsOf(closeMask(only, width, height, thickest + 2), width, height);
  /** @type {Map<number, Part>} */
  const groups = new Map();
  for (const p of parts) {
    if (!inHatch.has(p.label)) continue;
    let g = 0;
    for (let y = p.box.y0; y < p.box.y1 && !g; y++) for (let x = p.box.x0; x < p.box.x1; x++) if (labels[y * width + x] === p.label) { g = joined.labels[y * width + x]; break; }
    const had = groups.get(g);
    const label = /** @type {number} */ (p.label);
    groups.set(g, had ? { box: { x0: Math.min(had.box.x0, p.box.x0), y0: Math.min(had.box.y0, p.box.y0), x1: Math.max(had.box.x1, p.box.x1), y1: Math.max(had.box.y1, p.box.y1) }, pixels: had.pixels + p.pixels, members: [...(had.members ?? []), label] } : { box: p.box, pixels: p.pixels, members: [label] });
  }
  return [...plain, ...groups.values()].sort((a, b) => b.pixels - a.pixels);
}

/**
 * Whether a part swashes round lines of other parts (issue #313): over 2.5 times as tall as the
 * median part, on a panel of 6 parts or more, with 3 or more other parts enclosed by its ink in
 * two or more rows (rows: parts whose heights overlap by half). Enclosed: going out from a
 * part's centre to the left, right, up and down, the spanning part's own ink is met on at least
 * three of the four sides, as letters inside a swash are. A box alone is not enough: the two
 * circles of a % sign lie in its slash's box, but the slash is on one side of each.
 * @param {Part} p @param {Part[]} all @param {number} median the median part height
 * @param {Int32Array | Uint32Array | number[]} labels @param {number} width
 */
function isSpanning(p, all, median, labels, width) {
  if (all.length < 6 || p.label === undefined) return false;
  if (p.box.y1 - p.box.y0 < 2.5 * median) return false;
  const { x0, y0, x1, y1 } = p.box;
  const own = (/** @type {number} */ x, /** @type {number} */ y) => labels[y * width + x] === p.label;
  const enclosed = (/** @type {Part} */ q) => {
    const cx = Math.round((q.box.x0 + q.box.x1) / 2), cy = Math.round((q.box.y0 + q.box.y1) / 2);
    if (cx <= x0 || cx >= x1 - 1 || cy <= y0 || cy >= y1 - 1) return false;
    let sides = 0;
    for (let x = cx; x >= x0; x--) if (own(x, cy)) { sides++; break; }
    for (let x = cx; x < x1; x++) if (own(x, cy)) { sides++; break; }
    for (let y = cy; y >= y0; y--) if (own(cx, y)) { sides++; break; }
    for (let y = cy; y < y1; y++) if (own(cx, y)) { sides++; break; }
    return sides >= 3;
  };
  const inside = all.filter((q) => q !== p && enclosed(q));
  if (inside.length < 3) return false;
  /** @type {{ y0: number, y1: number }[]} */
  const rows = [];
  for (const q of inside) {
    const qh = q.box.y1 - q.box.y0;
    const row = rows.find((r) => overlap(q.box.y0, q.box.y1, r.y0, r.y1) >= 0.5 * Math.min(qh, r.y1 - r.y0));
    if (row) { row.y0 = Math.min(row.y0, q.box.y0); row.y1 = Math.max(row.y1, q.box.y1); } else rows.push({ y0: q.box.y0, y1: q.box.y1 });
  }
  return rows.length >= 2;
}

/** The labels of a part's ink: its own, or a hatched part's strands'. */
const membersOf = (/** @type {Part} */ p) => p.members ?? (p.label ? [p.label] : []);

/**
 * Whether a part is a straight strand: the spread of its pixels across their main axis is
 * under a tenth of their spread along it (second moments of the pixels of its label).
 * @param {Part} p @param {Int32Array | Uint32Array | number[]} labels @param {number} width
 */
function isStrand(p, labels, width) {
  const own = new Set(membersOf(p));
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let y = p.box.y0; y < p.box.y1; y++) for (let x = p.box.x0; x < p.box.x1; x++) {
    if (!own.has(labels[y * width + x])) continue;
    n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
  }
  if (n < 2) return false;
  const cxx = sxx / n - (sx / n) ** 2, cyy = syy / n - (sy / n) ** 2, cxy = sxy / n - (sx / n) * (sy / n);
  const mid = (cxx + cyy) / 2, d = Math.sqrt(((cxx - cyy) / 2) ** 2 + cxy * cxy);
  return Math.sqrt(Math.max(0, mid - d)) < 0.1 * Math.sqrt(mid + d);
}

/**
 * A lettering composition (a hand-lettered quote, a poster): words drawn as connected shapes
 * that interlock, overlap in height and do not sit on lines. Gathered by lines, nearly every
 * shape is merged with another, and the page comes back as one glyph. When 60% or more of the
 * substantial parts (5% of the largest's pixels or more, 6 of them at least, straight strands
 * not counted) were merged with another, each substantial part stands as a glyph of its own, marked fused (a shape that may
 * hold several letters, labelled with all of them), and measured on its own ink. A smaller part
 * joins the substantial part with the most ink within 4 pixels of its own ink (a flourish's broken end, a
 * speck on a brush stroke's edge); one that touches none stands alone when it has 1% of the
 * largest's pixels or more (a quote mark, a dot, a piece of a letter cut by a shadow), and a
 * speck smaller than that joins the substantial part whose box holds its centre (the smallest
 * such box), or stands alone outside every box (a caption's letter). Rows group shapes whose heights overlap by half. Returns null when the
 * lines read the page well, which is the case for specimen sheets.
 * @param {Part[]} kept @param {SpecimenGlyph[]} glyphs as gathered by lines
 * @param {Int32Array | Uint32Array | number[]} labels @param {number} width @param {number} height
 * @returns {SpecimenGlyph[] | null}
 */
function composition(kept, glyphs, labels, width, height) {
  const most = Math.max(0, ...kept.map((p) => p.pixels));
  const big = kept.filter((p) => p.pixels >= 0.05 * most);
  // Straight strands (the diagonal hatching of one letter, which hatchedTogether, reading only
  // rows and columns, leaves apart) are merged by the lines as they should be: they are not
  // shapes that interlock. A strand's ink lies along one line: across it, its spread is under a
  // tenth of its spread along it.
  const shapes = big.filter((p) => !isStrand(p, labels, width));
  if (shapes.length < 6) return null;
  const set = new Set(shapes);
  const holding = glyphs.filter((g) => g.parts.some((p) => set.has(p))).length;
  if (1 - holding / shapes.length < 0.6) return null;
  /** @type {{ box: PixelBox, parts: Part[], fused: boolean }[]} */
  const units = shapes.map((p) => ({ box: { ...p.box }, parts: [p], fused: true }));
  const inside = (/** @type {PixelBox} */ b, /** @type {number} */ x, /** @type {number} */ y) => x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1;
  /** @type {Map<number, typeof units[number]>} */
  const unitOf = new Map();
  shapes.forEach((p, i) => { for (const l of membersOf(p)) unitOf.set(l, units[i]); });
  /**
   * The substantial part with the most ink within 4 pixels of p's own ink, if any: a window of
   * 9 × 9 pixels round each of p's pixels.
   */
  const touching = (/** @type {Part} */ p) => {
    const own = new Set(membersOf(p));
    if (!own.size) return null;
    /** @type {Map<any, number>} */
    const hits = new Map();
      const { x0, y0, x1, y1 } = p.box;
    const X0 = Math.max(0, x0 - 4), Y0 = Math.max(0, y0 - 4), X1 = Math.min(width, x1 + 4), Y1 = Math.min(height, y1 + 4);
    const near = new Uint8Array((X1 - X0) * (Y1 - Y0));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (!own.has(labels[y * width + x])) continue;
      for (let yy = Math.max(Y0, y - 4); yy < Math.min(Y1, y + 5); yy++) for (let xx = Math.max(X0, x - 4); xx < Math.min(X1, x + 5); xx++) near[(yy - Y0) * (X1 - X0) + xx - X0] = 1;
    }
    for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) {
      if (!near[(y - Y0) * (X1 - X0) + x - X0]) continue;
      const u = unitOf.get(labels[y * width + x]);
      if (u) hits.set(u, (hits.get(u) ?? 0) + 1);
    }
    return [...hits].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  // Strands that touch no shape (a letter hatched with diagonal strands, beside the lettering)
  // keep the glyph the lines gathered them into.
  /** @type {Map<SpecimenGlyph, typeof units[number]>} */
  const strandGlyph = new Map();
  for (const p of kept) {
    if (set.has(p)) continue;
    const cx = (p.box.x0 + p.box.x1) / 2, cy = (p.box.y0 + p.box.y1) / 2;
    const near = touching(p);
    const lined = near ? null : big.includes(p) ? glyphs.find((g) => g.parts.includes(p)) : null;
    const holder = near ?? (lined ? strandGlyph.get(lined) : null) ?? (p.pixels >= 0.01 * most || lined ? null : units.filter((u) => u.fused && inside(u.parts[0].box, cx, cy)).sort((a, b) => area(a.parts[0].box) - area(b.parts[0].box))[0]);
    if (holder) { holder.parts.push(p); holder.box = union(holder.box, p.box); continue; }
    const unit = { box: { ...p.box }, parts: [p], fused: false };
    units.push(unit);
    if (lined) strandGlyph.set(lined, unit);
  }
  /** @type {{ y0: number, y1: number }[]} */
  const rows = [];
  const rowOf = (/** @type {PixelBox} */ b) => {
    const h = b.y1 - b.y0;
    let r = rows.findIndex((r) => overlap(b.y0, b.y1, r.y0, r.y1) >= 0.5 * Math.min(h, r.y1 - r.y0));
    if (r < 0) { rows.push({ y0: b.y0, y1: b.y1 }); r = rows.length - 1; }
    return r;
  };
  const ordered = [...units].sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
  const rowIdx = ordered.map((u) => rowOf(u.box));
  const byTop = rows.map((r, i) => [r.y0, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  return ordered.map((u, k) => ({ id: '', line: byTop.indexOf(rowIdx[k]) + 1, box: u.box, parts: [...u.parts].sort((a, b) => b.pixels - a.pixels), pixels: u.parts.reduce((s, p) => s + p.pixels, 0), ...(u.fused ? { fused: true } : {}) }));
}

/**
 * Isolate the glyphs in a mask: connected parts, less specks, gathered into lines by how their
 * heights overlap, then into glyphs: within a line, parts whose spans overlap by half the
 * narrower one's width are one glyph (a dot over its stem, an accent over its letter, the
 * pieces of a stencil or a broken ball terminal). Glyphs run left to right in lines top to bottom;
 * rules follow them, marked rule, in line 0.
 * @param {Uint8Array} mask @param {number} width @param {number} height
 * @param {{ minPart?: number, prefix?: string, faint?: Uint8Array | null, classes?: Uint8Array | null }} [o] minPart: the smallest part kept, as a share of
 *   the largest's pixels; faint: a lighter mask (panelInk's) in which to look for hairline rules;
 *   classes: panelInk's colour classes, so inks of different colours are separate parts
 * @returns {SpecimenGlyph[]}
 */
export function glyphsOf(mask, width, height, o = {}) {
  return readPanelGlyphs(mask, width, height, o).glyphs;
}

/**
 * glyphsOf with what the reading rests on: the part labels the glyphs' parts refer to (so a
 * glyph can be measured on its own ink), and whether the panel was read as a lettering
 * composition.
 * @param {Uint8Array} mask @param {number} width @param {number} height
 * @param {{ minPart?: number, prefix?: string, faint?: Uint8Array | null, classes?: Uint8Array | null }} [o]
 * @returns {{ glyphs: SpecimenGlyph[], labels: Int32Array, lettering: boolean }}
 */
export function readPanelGlyphs(mask, width, height, { minPart = 0.002, prefix = 'g', faint = null, classes = null } = {}) {
  const plain = gather(mask, width, height, { minPart, prefix, faint }, mask);
  // Colour keeps touching inks apart only in a lettering composition (a colour per word,
  // ribbons that cross); elsewhere a letter's own shading or a gradient would cut it in slivers.
  if (!classes || !plain.lettering) return plain;
  const coloured = gather(mask, width, height, { minPart, prefix, faint }, classes);
  return coloured.lettering ? coloured : plain;
}

/**
 * glyphsOf over the parts of one partition of the ink: the mask itself, or its colour classes.
 * @param {Uint8Array} mask @param {number} width @param {number} height
 * @param {{ minPart: number, prefix: string, faint: Uint8Array | null }} o @param {Uint8Array} partition
 * @returns {{ glyphs: SpecimenGlyph[], labels: Int32Array, lettering: boolean }}
 */
function gather(mask, width, height, { minPart, prefix, faint }, partition) {
  const { parts, labels } = partsOf(partition, width, height);
  if (!parts.length) return { glyphs: [], labels, lettering: false };
  const floor = Math.max(4, parts[0].pixels * minPart);
  const all = hatchedTogether(mask, width, height, labels, parts).filter((p) => p.pixels >= floor);
  // Rules (thin straight lines that divide a panel) are no glyph's part and set no line: at
  // most 4 pixels thick, over 12 times as long, and longer by half than the tall glyphs around
  // them (the 75th percentile of part heights), which keeps a bar or a dash in the set.
  const hs = all.map((p) => p.box.y1 - p.box.y0).sort((a, b) => a - b);
  const tall = hs[Math.floor(0.75 * (hs.length - 1))] ?? 0;
  const isRule = (/** @type {Part} */ p) => { const w = p.box.x1 - p.box.x0, h = p.box.y1 - p.box.y0; return Math.min(w, h) <= 4 && Math.max(w, h) >= 12 * Math.max(1, Math.min(w, h)) && Math.max(w, h) >= 1.5 * tall; };
  const lined = all.filter(isRule);
  // Hatching is not rules: three or more parallel lines a few thicknesses apart fill a shape
  // (a line-fill glyph), where rules dividing a panel stand well apart.
  const close = (/** @type {Part} */ a, /** @type {Part} */ b) => {
    const t = Math.max(a.box.y1 - a.box.y0, b.box.y1 - b.box.y0);
    return a !== b && overlap(a.box.x0, a.box.x1, b.box.x0, b.box.x1) > 0 && Math.abs(a.box.y0 - b.box.y0) <= 4 * t + 4;
  };
  const hatch = new Set(lined.filter((r) => lined.filter((o) => close(r, o)).length >= 2));
  for (const r of [...hatch]) for (const o of lined) if (close(r, o)) hatch.add(o);
  const rules = lined.filter((r) => !hatch.has(r));
  const kept = all.filter((p) => !rules.includes(p));
  if (faint) {
    for (const p of partsOf(faint, width, height).parts) {
      if (!isRule(p) || rules.some((r) => r.box.x0 === p.box.x0 && r.box.y0 === p.box.y0)) continue;
      // A faint rule must not be a glyph's edge: it holds no ink of the main mask.
      let inked = false;
      for (let y = p.box.y0; y < p.box.y1 && !inked; y++) for (let x = p.box.x0; x < p.box.x1; x++) if (mask[y * width + x]) { inked = true; break; }
      if (!inked) rules.push({ box: p.box, pixels: p.pixels });
    }
  }
  // Fused parts: swashes can join several letters into one connected part (a lettered lockup,
  // issue #313). Such a part is far taller than the parts around it and holds whole lines of
  // other parts inside its box; left to seed a line, it takes every part in reach and the page
  // comes back as one glyph. It stands as a glyph of its own, marked fused, and the rest are
  // isolated as usual. A big figure beside its small captions holds none of them, so it stays.
  const heights = kept.map((q) => q.box.y1 - q.box.y0).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)] ?? 0;
  const spanning = new Set(kept.filter((p) => isSpanning(p, kept, median, labels, width)));
  // Lines: seed with the tallest parts, so a dot or a comma joins the line of the letters it sits among.
  const byHeight = [...kept].filter((p) => !spanning.has(p)).sort((a, b) => (b.box.y1 - b.box.y0) - (a.box.y1 - a.box.y0));
  /** @type {{ y0: number, y1: number, parts: Part[] }[]} */
  const lines = [];
  for (const p of byHeight) {
    const h = p.box.y1 - p.box.y0;
    let best = null, bestO = 0;
    for (const l of lines) {
      const o = overlap(p.box.y0, p.box.y1, l.y0, l.y1);
      // A small part above the line (a dot, an accent) joins it when it sits within half the
      // line's height; below it, only when it nearly touches (a comma's tail), because what sits
      // a little way under a specimen glyph is its caption.
      const lh = l.y1 - l.y0;
      const near = o > 0 ? o / Math.min(h, lh) : (h < 0.5 * lh && (l.y0 - p.box.y1 < 0.5 * lh) && (p.box.y0 - l.y1 < 0.15 * lh) ? 0.01 : 0);
      if (near > bestO) { bestO = near; best = l; }
    }
    if (best && (bestO >= 0.5 || bestO === 0.01 || h < 0.5 * (best.y1 - best.y0))) best.parts.push(p);
    else lines.push({ y0: p.box.y0, y1: p.box.y1, parts: [p] });
  }
  for (const p of spanning) lines.push({ y0: p.box.y0, y1: p.box.y1, parts: [p] });
  lines.sort((a, b) => a.y0 - b.y0);
  /** @type {SpecimenGlyph[]} */
  const glyphs = [];
  lines.forEach((l, li) => {
    /** @type {{ box: PixelBox, parts: Part[] }[]} */
    const gs = [];
    for (const p of [...l.parts].sort((a, b) => b.pixels - a.pixels)) {
      const w = p.box.x1 - p.box.x0;
      const g = gs.find((g) => overlap(p.box.x0, p.box.x1, g.box.x0, g.box.x1) >= 0.5 * Math.min(w, g.box.x1 - g.box.x0));
      if (g) { g.parts.push(p); g.box = union(g.box, p.box); } else gs.push({ box: { ...p.box }, parts: [p] });
    }
    gs.sort((a, b) => a.box.x0 - b.box.x0);
    for (const g of gs) glyphs.push({ id: `${prefix}${glyphs.length + 1}`, line: li + 1, box: g.box, parts: g.parts, pixels: g.parts.reduce((s, p) => s + p.pixels, 0), ...(spanning.has(g.parts[0]) ? { fused: true } : {}) });
  });
  // A glyph cut into pieces that fell into different lines (a ball broken off a tall figure)
  // comes back together: glyphs whose boxes share a third of the smaller one are one glyph.
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < glyphs.length && !merged; i++) {
      for (let j = i + 1; j < glyphs.length; j++) {
        // A fused glyph's box holds other letters, which are not its pieces.
        if (glyphs[i].fused || glyphs[j].fused) continue;
        const a = glyphs[i].box, b = glyphs[j].box;
        const shared = area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
        if (shared < 0.33 * Math.min(area(a), area(b))) continue;
        const [big, small] = glyphs[i].pixels >= glyphs[j].pixels ? [glyphs[i], glyphs[j]] : [glyphs[j], glyphs[i]];
        big.box = union(a, b); big.parts = [...big.parts, ...small.parts].sort((p, q) => q.pixels - p.pixels); big.pixels += small.pixels;
        glyphs.splice(glyphs.indexOf(small), 1);
        merged = true; break;
      }
    }
  }
  const read = composition(kept, glyphs, labels, width, height);
  if (read) glyphs.splice(0, glyphs.length, ...read);
  glyphs.sort((a, b) => a.line - b.line || a.box.x0 - b.box.x0);
  glyphs.forEach((g, i) => { g.id = `${prefix}${i + 1}`; });
  for (const r of rules.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0)) glyphs.push({ id: `${prefix}${glyphs.length + 1}`, line: 0, box: r.box, parts: [r], pixels: r.pixels, rule: true });
  return { glyphs, labels, lettering: !!read };
}
