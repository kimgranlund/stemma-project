// Reference images: measure a picture, trace it in font units, and compare an outline with it
// (docs/design/reference-images.md, issue #270). Pure functions over decoded pixels and the
// layer's background image placement, which is the calibration: they run in the page, a worker
// or Node. Nothing here changes the font; the session turns a trace into addPath steps.
//
//   const ref = readReference(await decodeImage(bytes));
//   const cal = calibrate(ref, { topUnits: 700 });            // a placement for addImage / setImage
//   const t = traceReference(ref, cal.placement, { mode: 'curves' });  // addPath points, landmarks
//   const c = await compareReference(ref, cal.placement, layer.paths); // IoU, edge gap, diff PNG
//   const b = briefReference(ref, cal.placement, { capHeight: 700 });  // style measurements
//   const k = strokesReference(ref, cal.placement);                 // addStroke skeletons and width rules
//   const rec = ingestSpecimen(await decodeImage(bytes), { id, source }); // a specimen page's record

import { decodePNG, isPNG } from './png.js';
import { toGrey, inkOf, maskOf, maskBounds, partsOf } from './bitmap.js';
import { traceLoops, orient, cornersOf, extremesOf, polygonOf, curvesOf, depths } from './contours.js';
import { transformOf, detectLines, placementFor } from './calibrate.js';
import { polygonsOf, fillPolygons } from './raster.js';
import { compareMasks, diffImage, DIFF_LEGEND, PASS_IOU } from './compare.js';
import { styleBrief } from './brief.js';
import { lineFillOf } from './linefill.js';
import { inlineOf } from './inline.js';
import { readStrokes } from './strokes.js';
import { scoringMatrix } from './matrix.js';
import { splitPanels, panelInk, readPanelGlyphs } from './specimen.js';
import { measureGlyph, outliersOf } from './traits.js';
import { panelKind } from './kinds.js';
import { scoreSet, fullHeight, hairlinesOf } from './rubric.js';
import { traitsOf, checkRecord, RECORD_SCHEMA } from './record.js';
import { measureLetter, letterFacets, scoreLetter, facetTolerance } from './letter.js';
import { polygonArea, bboxOf, strokeWidthOf } from '../core/geometry.js';
import { flattenPath } from '../core/model.js';
/** @import { RGBAImage } from './png.js' */
/** @import { PixelBox } from './bitmap.js' */
/** @import { Placement } from './calibrate.js' */
/** @import { Vec } from '../core/types.js' */
/** @typedef {{ width: number, height: number, ink: Uint8Array, threshold: number, inverted: boolean, mask: Uint8Array }} Reference */

export { PASS_IOU, DIFF_LEGEND, transformOf, letterFacets, scoreLetter, facetTolerance };
export { MATRIX_FACETS } from './matrix.js';
export { poolLetter, median, pieceSlant } from './pool.js';
export { encodePalettePNG, encodeRGBPNG } from './png.js';
export { toBase64, fromBase64 } from './base64.js';
export { renderOutlines, PICTURE_SIZE, PICTURE_LONG_EDGE, CHANGE_LEGEND } from './picture.js';
export { RUBRIC, GRADE_ANCHORS } from './rubric.js';
export { COLLECTION_LIMITS, buildCollection, validateCollection } from './collection.js';
export { checkRecord, RECORD_SCHEMA };
export { extractNumerals } from './numerals.js';
export { OBSERVATION_SCHEMA, specimenLocators, checkObservations, confirmedDetail, observable } from './observation.js';
export { checkReferenceSubject } from './subjects.js';
export { checkReferencePhrase, checkReferenceRequest } from './referenceRequest.js';
export { checkReferenceAnswer, checkReferenceCursor } from './referenceAnswer.js';
export { PANEL_KINDS } from './kinds.js';

/**
 * Decode image bytes to RGBA: PNG in plain JS anywhere; JPEG, GIF and WebP through the
 * platform's image decoder where there is one (createImageBitmap and OffscreenCanvas: pages and workers).
 * @param {Uint8Array} bytes
 * @returns {Promise<RGBAImage>}
 */
export async function decodeImage(bytes) {
  if (isPNG(bytes)) return decodePNG(bytes);
  const g = /** @type {any} */ (globalThis);
  if (typeof g.createImageBitmap !== 'function' || typeof g.OffscreenCanvas !== 'function') throw new Error('only PNG images can be read here; JPEG, GIF and WebP need the page');
  const bmp = await g.createImageBitmap(new Blob([/** @type {BlobPart} */ (bytes)]));
  const c = new g.OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
  return { width: d.width, height: d.height, rgba: d.data };
}

/**
 * The reference's ink, ready to measure.
 * @param {RGBAImage} img @param {{ invert?: boolean | null, threshold?: number | null }} [opts]
 * @returns {Reference}
 */
export function readReference(img, opts = {}) {
  const ink = inkOf(toGrey(img), opts);
  return { ...ink, mask: maskOf(ink) };
}

const whole = (/** @type {Reference} */ r) => ({ x0: 0, y0: 0, x1: r.width, y1: r.height });

/** A region as a pixel box: [x0, y0, x1, y1] in font units with a placement, or in pixels (y down) without. */
function regionBox(/** @type {Reference} */ r, /** @type {number[] | null | undefined} */ region, /** @type {Placement | null} */ place) {
  if (!region) return whole(r);
  if (region.length !== 4 || !region.every(Number.isFinite)) throw new Error('region is [x0, y0, x1, y1]');
  const box = place ? transformOf(place, r).boxToPixels(region)
    : { x0: Math.max(0, Math.floor(Math.min(region[0], region[2]))), y0: Math.max(0, Math.floor(Math.min(region[1], region[3]))), x1: Math.min(r.width, Math.ceil(Math.max(region[0], region[2]))), y1: Math.min(r.height, Math.ceil(Math.max(region[1], region[3]))) };
  if (box.x1 - box.x0 < 2 || box.y1 - box.y0 < 2) throw new Error(`region ${JSON.stringify(region)} holds no part of the image`);
  return box;
}

/** Silhouettes already read, per reference and box, so a fix-and-compare loop detects once. @type {WeakMap<object, Map<string, { mask: Uint8Array, fill?: any, inline?: any } | null>>} */
const silhouettes = new WeakMap();

/** A line-fill's envelope has at most this many sizeable parts; text or a page of shapes has more. */
const ENVELOPE_PARTS = 3;

/**
 * The reference as its silhouette where its ink is a line-fill (issue #299): the lines closed
 * into the envelope they fill, so a figure drawn in hairlines measures, traces and compares as
 * the letterform, not as a monoline sans of strands. Detection runs on the ink's own bounds
 * inside the box, and only one glyph-like shape counts: when the closed ink falls into more than
 * three sizeable parts (a line of text, a sheet of sketches), the ink is read as drawn. Elsewhere
 * the ink is as read. fill: the lines in font units (weight, gap, pitch), how many cross a stroke
 * and which way they run; null when the ink is solid. asDrawn keeps the strands.
 *
 * A letter with an inline (issue #461), a thin channel of paper down each stroke, reads the same way:
 * the channels filled, so the walls either side are not read as strokes of their own, and inline
 * gives the channel in font units. inline: false reads such ink as drawn; lineFill: false does the
 * same for a line-fill (the stroke reader, whose monoline strokes look like one).
 * @param {Reference} r @param {PixelBox} box @param {number} scale font units per pixel
 * @param {{ asDrawn?: boolean, lineFill?: boolean, inline?: boolean }} [opts]
 * @returns {{ ref: Reference, fill: Record<string, any> | null, inline: Record<string, any> | null }}
 */
export function silhouetteOf(r, box, scale, { asDrawn = false, lineFill = true, inline = true } = {}) {
  if (asDrawn || (!lineFill && !inline)) return { ref: r, fill: null, inline: null };
  const ink = maskBounds(r.mask, r.width, box);
  if (!ink || ink.x1 - ink.x0 < 8 || ink.y1 - ink.y0 < 8) return { ref: r, fill: null, inline: null };
  const key = `${ink.x0},${ink.y0},${ink.x1},${ink.y1}`;
  let byBox = silhouettes.get(r);
  if (!byBox) silhouettes.set(r, (byBox = new Map()));
  if (!byBox.has(key)) byBox.set(key, readSilhouette(r, ink));
  const hit = byBox.get(key);
  if (!hit || (hit.fill && !lineFill) || (hit.inline && !inline)) return { ref: r, fill: null, inline: null };
  const u = (/** @type {number | null} */ v) => (v == null ? null : Math.round(v * scale * 10) / 10);
  const ref = { ...r, mask: hit.mask, ink: hit.mask.map((v) => (v ? 255 : 0)), threshold: 127.5, inverted: false };
  if (hit.inline) {
    const k = hit.inline;
    return {
      ref, fill: null,
      inline: { width: u(k.width), stroke: u(k.stroke), share: k.share, channels: k.channels, end: 'stop', note: 'looks like an inline: the letter is read with its channels filled; the channel is apply inline\'s width' },
    };
  }
  // Parallel lines are measured across them (#499): the angle refined, the pitch and the weight at
  // right angles to the lines, where the first reading took them along rows and columns.
  // Lines that follow the form are counted across the strokes (#549), and measured there too.
  const across = hit.fill.across ?? null, along = hit.fill.along ?? null, read = across ?? along;
  const weight = read ? read.weight : hit.fill.weight, pitch = read ? read.pitch : hit.fill.pitch;
  return {
    ref, inline: null,
    fill: {
      weight: u(weight), gap: u(read ? pitch - weight : hit.fill.gap), pitch: u(pitch), strands: hit.fill.strands,
      direction: hit.fill.direction?.mode ?? null, angle: across ? across.angle : hit.fill.direction?.angle ?? null,
      ...(across ? { fontAngle: across.fontAngle } : {}),
      ...(along ? { lines: along.count } : {}),
      regularity: hit.fill.regularity ?? null,
      note: 'looks like line-fill: measured on the envelope the lines fill',
    },
  };
}

/** The whole-image mask with the ink in box closed to its envelope, and the fill or the inline; null when it is neither. */
function readSilhouette(/** @type {Reference} */ r, /** @type {PixelBox} */ box) {
  // Paper round the ink, since the envelope of lines that follow the form reaches past the outer ones
  // (#549): more than half a gap, and a whole number of directionOf's 12 px tiles, so those stay put.
  const wide = box.x1 - box.x0, pad = 12 * Math.ceil(Math.max(wide, box.y1 - box.y0) / 120);
  const x0 = box.x0 - pad, y0 = box.y0 - pad, w = wide + 2 * pad, h = box.y1 - box.y0 + 2 * pad;
  const crop = new Uint8Array(w * h);
  for (let y = box.y0; y < box.y1; y++) crop.set(r.mask.subarray(y * r.width + box.x0, y * r.width + box.x1), (y - y0) * w + pad);
  /** The whole image's mask with the box read as this envelope; what lies outside the box is only added to. @param {Uint8Array} envelope */
  const placed = (envelope) => {
    const mask = r.mask.slice();
    for (let y = Math.max(0, y0); y < Math.min(r.height, y0 + h); y++) for (let x = Math.max(0, x0); x < Math.min(r.width, x0 + w); x++) {
      const v = envelope[(y - y0) * w + x - x0], within = x >= box.x0 && x < box.x1 && y >= box.y0 && y < box.y1;
      if (v || within) mask[y * r.width + x] = v;
    }
    return mask;
  };
  const lf = lineFillOf(crop, w, h);
  if (!lf.lineFill || !lf.envelope) {
    const k = inlineOf(crop, w, h);
    if (!k.inline || !k.envelope) return null;
    return { mask: placed(k.envelope), inline: k };
  }
  const { parts } = partsOf(lf.envelope, w, h);
  const total = parts.reduce((n, p) => n + p.pixels, 0);
  if (parts.filter((p) => p.pixels >= 0.02 * total).length > ENVELOPE_PARTS) return null;
  return { mask: placed(lf.envelope), fill: lf };
}

/**
 * Calibrate: the placement that maps the reference's pixels to font units. Rows default to the
 * ink in the region: its lowest row is the baseline and its highest the top, which stands for
 * topUnits (the cap height for capitals). left puts the ink's left edge at that x.
 * @param {Reference} r
 * @param {{ region?: number[] | null, baseline?: number | null, top?: number | null, topUnits: number, left?: number }} c
 *   region, baseline and top in pixels (y down), as the image is seen before it is placed
 */
export function calibrate(r, { region = null, baseline = null, top = null, topUnits, left = 50 }) {
  const box = regionBox(r, region, null);
  const ink = maskBounds(r.mask, r.width, box);
  if (!ink) throw new Error('no ink in the region; check the region, or pass invert when the marks are light on dark');
  const lines = detectLines(r.mask, r.width, ink);
  const assumed = [];
  if (baseline === null) assumed.push(`baseline at the lowest ink, pixel row ${lines.bottom}; a round letter overshoots it, so give baseline for O, S or a line of mixed letters`);
  if (top === null) assumed.push(`top at the highest ink, pixel row ${lines.top}, taken as ${topUnits} units`);
  const placement = placementFor(r, { baseline: baseline ?? lines.bottom, top: top ?? lines.top, topUnits, inkLeft: ink.x0, left });
  const tf = transformOf(placement, r);
  return {
    placement: { x: placement.x, y: placement.y, height: placement.height },
    unitsPerPixel: Math.round(placement.scale * 1000) / 1000,
    ink: tf.boxToUnits(ink),
    lines: { baseline: baseline ?? lines.bottom, top: top ?? lines.top, xHeightCandidate: lines.shoulder === null ? null : Math.round(tf.toUnits({ x: 0, y: lines.shoulder }).y) },
    inverted: r.inverted,
    assumed,
  };
}

/** Loops of the ink in a box, in font units, outer counterclockwise. */
function loopsIn(/** @type {Reference} */ r, /** @type {PixelBox} */ box, /** @type {ReturnType<typeof transformOf>} */ tf, /** @type {number} */ minArea) {
  return orient(traceLoops(r, box, { minArea }).map((l) => l.map(tf.toUnits)));
}

/**
 * Trace the ink in a region to addPath points in font units, with its landmarks.
 * @param {Reference} r0 @param {Placement} place
 * @param {{ region?: number[] | null, mode?: 'curves' | 'polygon', tolerance?: number, maxPoints?: number, minArea?: number, minTurn?: number, asDrawn?: boolean }} [opts]
 *   region in font units; tolerance in font units; maxPoints per contour (polygon); minArea in square units
 */
export function traceReference(r0, place, { region = null, mode = 'curves', tolerance, maxPoints = Infinity, minArea, minTurn = 40, asDrawn = false } = {}) {
  const tf = transformOf(place, r0);
  const box = regionBox(r0, region, place);
  const s = tf.scale;
  // A line-fill traces as its silhouette unless asDrawn, so the strands never become hundreds of paths.
  const { ref: r, fill, inline } = silhouetteOf(r0, box, s, { asDrawn });
  const loops = loopsIn(r, box, tf, (minArea ?? 400) / (s * s));
  if (!loops.length) throw new Error('no ink to trace in the region; check the region, the placement, or invert');
  const reach = Math.max(3 * s, 8);
  const tol = tolerance ?? Math.max(2, s);
  const d = depths(loops);
  const paths = loops.map((l) => ({ closed: true, points: mode === 'polygon' ? polygonOf(l, { tolerance: tol, maxPoints, reach, minTurn }) : curvesOf(l, { tolerance: tol, reach, minTurn }) }));
  const landmarks = loops.map((l, i) => {
    const b = bboxOf(l);
    const e = extremesOf(l);
    const pt = (/** @type {number} */ k) => [Math.round(l[k].x), Math.round(l[k].y)];
    return {
      role: d[i] % 2 ? 'counter' : 'outer',
      bounds: [Math.round(b.xMin), Math.round(b.yMin), Math.round(b.xMax), Math.round(b.yMax)],
      area: Math.round(Math.abs(polygonArea(l))),
      corners: cornersOf(l, { reach, minTurn }).map((c) => ({ at: pt(c.index), turn: c.turn })),
      extremes: { top: pt(e.top), bottom: pt(e.bottom), left: pt(e.left), right: pt(e.right) },
      nodes: paths[i].points.filter((p) => p[2] !== 'o').length,
    };
  });
  // A line-fill's stem is read from the very paths the trace adds, flattened as fill with lines
  // flattens them, so the hatch the rebuild attaches resolves its lengths in stems to the same number.
  const lineFill = fill ? { ...fill, stem: stemOf(paths) } : null;
  return { paths, landmarks, window: tf.boxToUnits(box), tolerance: tol, mode, ...(lineFill ? { silhouette: true, lineFill } : {}), ...(inline ? { silhouette: true, inline } : {}) };
}

/** Line pieces per curve when fill with lines flattens an outline (STEPS in src/treatments/fillLines.js). */
const FILL_STEPS = 12;

/**
 * The stem of addPath points ([x, y, type], 'o' a handle) in font units: strokeWidthOf over the
 * paths flattened the way fill with lines flattens them (#499), to a tenth of a unit.
 * @param {{ points: any[][] }[]} paths
 */
function stemOf(paths) {
  const polys = paths.map((p) => flattenPath(/** @type {any} */ ({ closed: true, points: p.points.map(([x, y, k], i) => ({ id: `n${i}`, x, y, kind: k === 'o' ? 'handle' : 'node' })) }), FILL_STEPS));
  return Math.round(strokeWidthOf(polys) * 10) / 10;
}

/**
 * The strokes a letterer drew, read from the ink (src/reference/strokes.js, issue #339): one
 * addStroke skeleton per stroke in font units, with nodes at its ends, corners and extremes and the
 * width of its rule, plus the rules (the widths that repeat). The ink is read as drawn for a
 * line-fill unless asDrawn is false: lettering of parallel monoline strokes looks like one to
 * lineFillOf. An inline (#461) is read whatever asDrawn says, its channels filled and reported as
 * inline, since its walls are never strokes a letterer drew; inline: false reads it as drawn (a
 * tight monoline loop can look like one). Nothing is drawn; the session turns the strokes into
 * addStroke steps.
 * @param {Reference} r0 @param {Placement} place
 * @param {{ region?: number[] | null, maxHole?: number, minInk?: number, asDrawn?: boolean, inline?: boolean, reach?: [boolean, boolean] }} [opts]
 *   maxHole and minInk in font units squared: paper holes filled, ink specks dropped; reach carries
 *   a free start or end out to the ink's edge (for a cap cut at its node; round and square caps reach past it)
 */
export function strokesReference(r0, place, { region = null, maxHole, minInk, asDrawn = true, inline: readInline = true, reach = [false, false] } = {}) {
  const tf = transformOf(place, r0);
  const box = regionBox(r0, region, place);
  const s = tf.scale;
  const { ref: r, fill, inline } = silhouetteOf(r0, box, s, { lineFill: !asDrawn, inline: readInline });
  const area = (/** @type {number | undefined} */ v, /** @type {number} */ px) => (v == null ? px : Math.max(1, Math.round(v / (s * s))));
  const read = readStrokes(r.mask, r.width, r.height, box, tf, { maxHole: area(maxHole, 60), minInk: area(minInk, 80), reach });
  if (!read.strokes.length) throw new Error('no strokes in the region; check the region, the placement, or invert');
  // The strokes draw the envelope, and fill with lines measures their ink outline; the stem is read
  // from the envelope traced as trace would add it, so it is close to the treatment's, not exact (#499).
  const lineFill = fill ? { ...fill, stem: stemOf(loopsIn(r, box, tf, 400 / (s * s)).map((l) => ({ points: curvesOf(l, { tolerance: Math.max(2, s), reach: Math.max(3 * s, 8), minTurn: 40 }) }))) } : null;
  return { window: tf.boxToUnits(box), ...read, ...(lineFill ? { silhouette: true, lineFill } : {}), ...(inline ? { silhouette: true, inline } : {}) };
}

/**
 * Measure how an outline (a layer's paths, in font units) matches the reference's ink, with no
 * image, so the evals grade it synchronously. The window is the region, else the outline's bounds
 * widened to every part of the reference ink it touches.
 * @param {Reference} r0 @param {Placement} place @param {Parameters<typeof polygonsOf>[0]} paths
 * @param {{ region?: number[] | null, asDrawn?: boolean }} [opts]
 */
export function matchReference(r0, place, paths, { region = null, asDrawn = false } = {}) {
  const tf = transformOf(place, r0);
  const polys = polygonsOf(paths).map((p) => p.map(tf.toPixels));
  const drawn = fillPolygons(polys, r0.width, r0.height);
  // A line-fill reference is compared as its silhouette: the outline draws the letterform the lines
  // fill. The silhouette is read first, on the region or on the whole image's ink, so the window
  // below grows by the envelope's parts and a strand the drawing misses still counts.
  // An inline reference is compared as drawn, channel and all: the drawing carries the channel as a live treatment.
  // What was read of the channel goes with the result, so a solid drawing's miss can be explained (#537).
  const sil = silhouetteOf(r0, region ? regionBox(r0, region, place) : whole(r0), tf.scale, { asDrawn });
  const inline = sil.inline && { ...sil.inline, note: 'looks like an inline: compared as drawn, channel and all' };
  const r = inline ? r0 : sil.ref;
  let win;
  if (region) win = regionBox(r, region, place);
  else {
    const db = maskBounds(drawn, r.width, whole(r));
    if (!db) throw new Error('the outline is empty, or lies outside the image; draw first, or check the placement');
    win = { ...db };
    const { labels, parts } = partsOf(r.mask, r.width, r.height);
    const touched = new Set();
    for (let y = db.y0; y < db.y1; y++) for (let x = db.x0; x < db.x1; x++) { const p = y * r.width + x; if (drawn[p] && labels[p]) touched.add(labels[p]); }
    for (const p of parts) if (touched.has(p.label)) win = { x0: Math.min(win.x0, p.box.x0), y0: Math.min(win.y0, p.box.y0), x1: Math.max(win.x1, p.box.x1), y1: Math.max(win.y1, p.box.y1) };
    const pad = Math.round(0.04 * Math.max(win.x1 - win.x0, win.y1 - win.y0)) + 2;
    win = { x0: Math.max(0, win.x0 - pad), y0: Math.max(0, win.y0 - pad), x1: Math.min(r.width, win.x1 + pad), y1: Math.min(r.height, win.y1 + pad) };
  }
  return { result: { ...compareMasks(r.mask, drawn, r.width, r.height, win, tf), passAt: PASS_IOU, ...(sil.fill ? { lineFill: sil.fill } : {}), ...(inline ? { inline } : {}) }, drawn, win, tf, ref: r };
}

/**
 * Compare an outline with the reference's ink: the numbers of matchReference and, by default,
 * the diff image the agent reads.
 * @param {Reference} r0 @param {Placement} place @param {Parameters<typeof polygonsOf>[0]} paths
 * @param {{ region?: number[] | null, image?: boolean, asDrawn?: boolean }} [opts]
 */
export async function compareReference(r0, place, paths, { region = null, image = true, asDrawn = false } = {}) {
  const { result, drawn, win, tf, ref: r } = matchReference(r0, place, paths, { region, asDrawn });
  const baselineRow = Math.round(tf.toPixels({ x: 0, y: 0 }).y);
  const diff = image ? await diffImage(r.mask, drawn, r.width, win, { baselineRow }) : null;
  return { ...result, diff };
}

/**
 * The scoring matrix: the reference's style brief beside the drawing's, over the window compare
 * uses, one row per measurable facet (matrix.js).
 * @param {Reference} r0 @param {Placement} place @param {Parameters<typeof polygonsOf>[0]} paths
 * @param {{ region?: number[] | null, capHeight?: number, asDrawn?: boolean }} [opts]
 */
export function scoreReference(r0, place, paths, { region = null, capHeight, asDrawn = false } = {}) {
  const { win, drawn, tf, ref: r, result } = matchReference(r0, place, paths, { region, asDrawn });
  const window = tf.boxToUnits(win);
  /** @type {Reference} */
  const outline = { ...r, mask: drawn, ink: drawn.map((v) => (v ? 255 : 0)), threshold: 127.5, inverted: false };
  // Both sides are measured over the same window, so a heavier drawing's extra ink counts, and the
  // drawing's corners and slant come from its own vector outline, resampled at about one pixel, not
  // from a re-trace of its binary raster, whose staircase would add corners on curves and diagonals.
  const minArea = 400 * tf.scale * tf.scale;
  // Flattened finely: at 16 steps a quarter circle's near-vertical chords lean about 3°, which would read as slant.
  const loops = orient(polygonsOf(paths, 64).filter((p) => Math.abs(polygonArea(p)) >= minArea).map((p) => resample(p, tf.scale)));
  // r is already the silhouette where the reference is a line-fill, so both briefs read solid shapes.
  const reference = briefReference(r, place, { region: window, capHeight, fixed: true, side: 'the reference', asDrawn: true });
  const drawing = briefReference(outline, place, { region: window, capHeight, fixed: true, loops, side: 'the outline', asDrawn: true });
  return { window, ...scoringMatrix(reference, drawing), ...(result.lineFill ? { lineFill: result.lineFill } : {}), ...(result.inline ? { inline: result.inline } : {}) };
}

/** A closed polygon with a point at least every step units along it, its corners kept. */
function resample(/** @type {Vec[]} */ poly, /** @type {number} */ step) {
  /** @type {Vec[]} */
  const out = [];
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  });
  return out;
}

/**
 * The style brief of the ink in a region: stroke widths, contrast, slant, corners, weight, letters and spacing.
 * @param {Reference} r0 @param {Placement} place
 * @param {{ region?: number[] | null, capHeight?: number, fixed?: boolean, loops?: Vec[][] | null, side?: string | null, asDrawn?: boolean }} [opts]
 *   asDrawn measures a line-fill's lines as strokes rather than its envelope; fixed measures over the region, not the ink's bounds; loops (font units) replace the traced ones; side names the ink in errors
 */
export function briefReference(r0, place, { region = null, capHeight, fixed = false, loops: given = null, side = null, asDrawn = false } = {}) {
  const tf = transformOf(place, r0);
  const box0 = regionBox(r0, region, place);
  // A line-fill is measured as its envelope, with the lines reported beside it (#299).
  const { ref: r, fill, inline } = silhouetteOf(r0, box0, tf.scale, { asDrawn: asDrawn || given != null });
  const inked = maskBounds(r.mask, r.width, box0);
  if (!inked) throw new Error(`no ink in the region${side ? ` for ${side}` : ''}`);
  // fixed: measure over the region itself rather than the ink's own bounds, so two briefs compare.
  const box = fixed ? box0 : inked;
  const loops = given ?? loopsIn(r, box0, tf, 400 / (tf.scale * tf.scale));
  return { window: tf.boxToUnits(box), ...styleBrief({ mask: r.mask, width: r.width, height: r.height, box, scale: tf.scale, loops, capHeight }), ...(fill ? { lineFill: fill } : {}), ...(inline ? { inline } : {}) };
}

/** A panel with more glyphs than this is running text, and its glyphs are not measured one by one. */
const TEXT_GLYPHS = 150;
const boxOf = (/** @type {PixelBox} */ b, /** @type {PixelBox} */ at) => [b.x0 + at.x0, b.y0 + at.y0, b.x1 + at.x0, b.y1 + at.y0];

/**
 * Ingest a specimen page (docs/design/specimen-ingestion.md): split it into panels, isolate each
 * example glyph, measure its traits, name each panel's kind and score each character set on the
 * rubric. The result is a specimen-record/1 with every measured value filled in and the judged
 * ones (character labels, genre, family) left for the model to fill from the crops.
 * @param {RGBAImage} img the decoded page
 * @param {{ id: string, source: import('./record.js').RecordSource, family?: object | null, hash?: string | null }} o
 *   id: kebab-case; source: where the page came from and its licence notes; hash: the attachment's, if stored
 * @returns {import('./record.js').SpecimenRecord}
 */
export function ingestSpecimen(img, { id, source, family = null, hash = null }) {
  const { page, panels } = splitPanels(img);
  /** @type {import('./record.js').RecordPanel[]} */
  const outPanels = [];
  /** @type {import('./record.js').RecordGlyph[]} */
  const outGlyphs = [];
  /** @type {import('./rubric.js').Score[]} */
  const scores = [];
  /** @type {import('./traits.js').GlyphMeasures[]} */
  const all = [];
  /** @type {import('./traits.js').GlyphMeasures[]} */
  const sets = [];
  /** @type {{ id: string, measure: string, value: number, median: number }[]} */
  const outliers = [];
  for (const p of panels) {
    const ink = panelInk(img, p.box, p.background);
    const { glyphs, labels, lettering } = readPanelGlyphs(ink.mask, ink.width, ink.height, { faint: ink.faint, classes: ink.classes, prefix: `${p.id}/g` });
    const base = { id: p.id, image: 0, box: boxOf({ x0: 0, y0: 0, x1: ink.width, y1: ink.height }, p.box), background: p.background };
    if (glyphs.length > TEXT_GLYPHS) {
      outPanels.push({ ...base, kind: 'textPanel', rule: `over ${TEXT_GLYPHS} glyphs: running text`, tags: [], glyphs: [], basis: 'measured' });
      continue;
    }
    const ms = glyphs.map((g) => measureGlyph(ink.mask, ink.width, g, { labels }));
    const k = panelKind({ width: ink.width, height: ink.height, glyphs, measures: ms, mask: ink.mask, lettering });
    const spec = new Set(k.specimen);
    outPanels.push({ ...base, kind: k.kind, rule: k.rule, tags: k.tags, glyphs: k.specimen, captions: k.captions, rules: k.rules, basis: 'measured' });
    const m = new Map(ms.map((x) => [x.id, x]));
    for (const g of glyphs) {
      if (!spec.has(g.id)) continue;
      const { id: gid, ...measures } = /** @type {import('./traits.js').GlyphMeasures} */ (m.get(g.id));
      outGlyphs.push({ id: g.id, panel: p.id, line: g.line, box: boxOf(g.box, p.box), parts: g.parts.map((q, i) => ({ box: boxOf(q.box, p.box), pixels: q.pixels, role: i ? 'detached' : 'main' })), character: null, style: null, judged: ['character', 'style'], measures, basis: 'measured', ...(g.fused ? { fused: true } : {}) });
    }
    const sms = ms.filter((x) => spec.has(x.id));
    all.push(...sms);
    if (k.kind === 'characterSetPanel') {
      // A fused glyph is several letters as one shape: it stays out of the set's statistics.
      const set = glyphs.filter((g) => spec.has(g.id) && !g.fused);
      const one = new Set(set.map((g) => g.id));
      const solo = sms.filter((x) => one.has(x.id));
      scores.push(...scoreSet(p.id, set, solo));
      sets.push(...solo);
      // Contrast only (a 1 is narrow and a % wide in any face), over the glyphs at the set's main
      // height that have a hairline (one with none is the design), and not at the resolution floor,
      // where the rubric withholds the contrast grade for the same reason.
      const isFull = fullHeight(set);
      const full = new Set(set.filter(isFull).map((g) => g.id));
      const h = hairlinesOf(solo.filter((x) => full.has(x.id)));
      if (h.lined && !h.floor) outliers.push(...outliersOf(h.glyphs).filter((o) => o.measure === 'contrast'));
    }
  }
  /** @type {import('./record.js').SpecimenRecord} */
  const rec = {
    schema: RECORD_SCHEMA, id, source,
    images: [{ hash, width: img.width, height: img.height, background: page, basis: 'measured' }],
    family, panels: outPanels, glyphs: outGlyphs, traits: traitsOf(all, { outliers, sets }), scores,
  };
  const bad = checkRecord(rec);
  if (bad.length) throw new Error(`the record is not sound: ${bad.join('; ')}`);
  return rec;
}

/**
 * One letter of the reference, measured as a designer reads it (letter.js): pen, stems, counters,
 * bars with their spurs, round or not. region is a pixel box [x0, y0, x1, y1] (y down) as the image
 * is seen, or font units when place is given.
 * pen is the piece's pen in pixels, pooled over its letters, so each letter is read in the same unit.
 * slant is the piece's lean in degrees, right lean positive: the letter is sheared upright first
 * (uprightBox), since stems are read only upright.
 * @param {Reference} r @param {number[]} region @param {Placement | null} [place] @param {number | null} [pen] @param {number} [slant]
 */
export function referenceLetter(r, region, place = null, pen = null, slant = 0) {
  const box = regionBox(r, region, place);
  const scale = place ? transformOf(place, r).scale : null;
  if (!slant) return measureLetter(r.mask, r.width, r.height, box, scale, pen);
  const up = uprightBox(r.mask, r.width, box, slant);
  return { ...measureLetter(up.mask, up.width, up.height, { x0: 0, y0: 0, x1: up.width, y1: up.height }, scale, pen), deslanted: slant };
}

/**
 * A box of a mask sheared upright: a stroke leaning `slant` degrees to the right (top to the right)
 * stands up, each row moved left by its height above the box's bottom times tan(slant). A shear
 * keeps every row's runs, so a stem's width across is its width across in the piece, as when an
 * oblique is made by shearing an upright letter.
 * @param {Uint8Array} mask @param {number} width @param {{ x0: number, y0: number, x1: number, y1: number }} box @param {number} slant degrees, right lean positive
 */
export function uprightBox(mask, width, box, slant) {
  const t = Math.tan((slant * Math.PI) / 180), H = box.y1 - box.y0, W = box.x1 - box.x0;
  const reach = Math.ceil(Math.abs(t) * H), pad = 2, w = W + reach + 2 * pad, h = H + 2 * pad;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < H; y++) {
    // Rows sampled at their centres: the shift of row y is its centre's height above the bottom.
    const shift = (H - y - 0.5) * t, base = t > 0 ? pad + reach : pad;
    for (let x = 0; x < w; x++) {
      const sx = Math.round(x - base + shift);
      if (sx >= 0 && sx < W && mask[(box.y0 + y) * width + box.x0 + sx]) out[(y + pad) * w + x] = 1;
    }
  }
  return { mask: out, width: w, height: h };
}

/**
 * A drawn letter measured the same way: its outline filled on a grid of about 400 pixels to the
 * height, so its facets compare with a reference letter's.
 * penUnits, when given, is the pen in font units (the system's stem), so the drawing is read in the
 * unit it was built in, as a reference read in its piece's pooled pen is; by default the drawing's
 * own stems give the pen.
 * @param {Parameters<typeof polygonsOf>[0]} paths @param {number} height the letter's height in units, the grid's scale
 * @param {number | null} [penUnits]
 */
export function outlineLetter(paths, height, penUnits = null) {
  const polys = polygonsOf(paths, 32);
  const all = polys.flat();
  if (!all.length) throw new Error('the outline is empty; draw the letter first');
  const k = 400 / height, x0 = Math.min(...all.map((p) => p.x)), y1 = Math.max(...all.map((p) => p.y)), y0 = Math.min(...all.map((p) => p.y)), x1 = Math.max(...all.map((p) => p.x));
  const pad = 4, W = Math.ceil((x1 - x0) * k) + 2 * pad, H = Math.ceil((y1 - y0) * k) + 2 * pad;
  const mask = fillPolygons(polys.map((p) => p.map((q) => ({ x: (q.x - x0) * k + pad, y: (y1 - q.y) * k + pad }))), W, H);
  return measureLetter(mask, W, H, { x0: 0, y0: 0, x1: W, y1: H }, 1 / k, penUnits ? penUnits * k : null);
}

/**
 * How much of a copy's ink a drawn letter covers, set over it as a guide: the drawing scaled to the
 * copy's ink height and put on its baseline at its left edge, then intersection over union, pixel
 * by pixel, inside the box both cover. A guide only: at a 6 px pen one pixel of drift moves it more
 * than any design decision does, so the facets are what a fit is judged on. With a slant, the copy is
 * sheared upright first, as its facets are.
 * @param {Reference} r @param {number[]} region @param {Parameters<typeof polygonsOf>[0]} paths @param {number} [slant]
 * @returns {number | null} null when the region has no ink or the drawing is empty
 */
export function letterOverlap(r, region, paths, slant = 0) {
  let box = regionBox(r, region, null);
  let mask = r.mask, mw = r.width;
  if (slant) { const up = uprightBox(r.mask, r.width, box, slant); mask = up.mask; mw = up.width; box = { x0: 0, y0: 0, x1: up.width, y1: up.height }; }
  const ink = maskBounds(mask, mw, box);
  const polys = polygonsOf(paths, 32);
  const all = polys.flat();
  if (!ink || !all.length) return null;
  const x0 = Math.min(...all.map((p) => p.x)), y0 = Math.min(...all.map((p) => p.y)), y1 = Math.max(...all.map((p) => p.y)), x1 = Math.max(...all.map((p) => p.x));
  const k = (ink.y1 - ink.y0) / (y1 - y0 || 1);
  const W = Math.max(ink.x1 - ink.x0, Math.ceil((x1 - x0) * k)) + 2, H = ink.y1 - ink.y0 + 2;
  const drawn = fillPolygons(polys.map((p) => p.map((q) => ({ x: (q.x - x0) * k, y: (y1 - q.y) * k }))), W, H);
  let both = 0, either = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const px = ink.x0 + x, py = ink.y0 + y;
    const a = px < ink.x1 && py < ink.y1 ? mask[py * mw + px] === 1 : false, b = drawn[y * W + x] === 1;
    if (a && b) both++;
    if (a || b) either++;
  }
  return either ? Math.round((both / either) * 1000) / 1000 : null;
}

export { compileReferencePredicates } from './bindPredicates.js';
export { searchObservations, searchBoundObservations } from './search.js';
