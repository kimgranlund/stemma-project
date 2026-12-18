// Inline: a thin channel of paper down the middle of each stroke (inline lettering), measured as
// an envelope plus the channel (docs/design/reference-images.md, issue #461, slice 3). Read as it
// stands, each wall of a stroke reads as a stroke of its own and the channel as a counter; filling
// the channel gives back the letter, and the channel is reported beside it for the inline treatment.
//
// A channel here is a hole in the ink (paper with ink all round it) that is thin next to the
// strokes beside it and long for its width. A channel that stops short of the stroke's ends is
// such a hole; one that runs out through a terminal is not, and is not read yet (#519).

import { partsOf, distanceTo } from './bitmap.js';
import { strokeWidths, quantile } from './brief.js';

const THIN = 1.5; // a channel is at most this many times the ink's own stroke (each wall) wide
const LONG = 6; // and at least this many times as long as it is wide
const SHARE = 0.5; // an inline has channels along at least half the length of the strokes
const MIDDLE = 0.35; // a channel's paper lies at least this share of the letter's stroke from its edge
const MAX_SHARE = 0.6; // a channel takes at most this share of the letter's stroke
const BLOB = 0.7; // filled, the letter's stroke is under this share of its narrower side: it still has strokes

/**
 * An inline reading: whether the ink carries one, the envelope (the ink with its channels filled)
 * and the channel's measures in pixels; the caller scales them.
 * @typedef {{ inline: boolean, envelope: Uint8Array | null, channels: number, width: number | null,
 *   stroke: number | null, share: number | null, along: number | null, middle: number | null }} Inline
 */

/**
 * Is this ink a letter with an inline, and if so its envelope and the channel.
 * @param {Uint8Array} mask @param {number} width @param {number} height
 * @returns {Inline}
 */
export function inlineOf(mask, width, height) {
  /** @type {Inline} */
  const no = { inline: false, envelope: null, channels: 0, width: null, stroke: null, share: null, along: null, middle: null };
  const whole = { x0: 0, y0: 0, x1: width, y1: height };
  const wall = quantile(strokeWidths(mask, width, height, whole, 1), 0.5);
  if (!(wall > 0)) return no;
  // Paper padded by a pixel all round, so the paper outside the letter is one part and every hole
  // is a part that does not touch the pad.
  const PW = width + 2, PH = height + 2;
  const paper = new Uint8Array(PW * PH).fill(1);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) paper[(y + 1) * PW + x + 1] = mask[y * width + x] ? 0 : 1;
  const { labels, parts } = partsOf(paper, PW, PH);
  const toInk = distanceTo(paper.map((v) => 1 - v), PW, PH);
  // Each part's deepest point (twice it is the widest the part gets) and its edge pixels (paper
  // with ink beside it); a long thin part's edge runs down both its sides, so its width is about
  // its area over half its edge, which a junction where channels meet does not inflate.
  /** @type {Map<number, number>} */
  const deepest = new Map();
  /** @type {Map<number, number>} */
  const edge = new Map();
  for (let p = 0; p < paper.length; p++) {
    const l = labels[p];
    if (!l) continue;
    deepest.set(l, Math.max(deepest.get(l) ?? 0, toInk[p]));
    if (!paper[p - 1] || !paper[p + 1] || !paper[p - PW] || !paper[p + PW]) edge.set(l, (edge.get(l) ?? 0) + 1);
  }
  const acrossOf = (/** @type {{ label: number, pixels: number }} */ h) => h.pixels / Math.max(1, (edge.get(h.label) ?? 0) / 2);
  const holes = parts.filter((h) => h.box.x0 > 0 && h.box.y0 > 0 && h.box.x1 < PW && h.box.y1 < PH);
  const thin = holes.filter((h) => {
    const across = acrossOf(h);
    return 2 * (deepest.get(h.label) ?? 0) <= 2 * THIN * wall && across <= THIN * wall && h.pixels >= LONG * across * across;
  });
  if (!thin.length) return no;
  const take = new Set(thin.map((h) => h.label));
  const envelope = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = (y + 1) * PW + x + 1;
    envelope[y * width + x] = !paper[p] || take.has(labels[p]) ? 1 : 0;
  }
  // The letter's stroke, and how far in from its edge the channel lies.
  const stroke = quantile(strokeWidths(envelope, width, height, whole, 1), 0.5);
  const toEdge = distanceTo(envelope.map((v) => 1 - v), width, height);
  /** @type {number[]} */
  const depth = [];
  let chPixels = 0, chLength = 0;
  /** @type {number[]} */
  const across = [];
  for (const h of thin) {
    const w = acrossOf(h);
    across.push(w);
    chPixels += h.pixels;
    chLength += h.pixels / Math.max(1, w);
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (take.has(labels[(y + 1) * PW + x + 1])) depth.push(toEdge[y * width + x]);
  let inEnv = 0;
  for (const v of envelope) inEnv += v;
  // The strokes' length: the letter's area over its stroke.
  const strokesLength = stroke > 0 ? inEnv / stroke : 0;
  const channelWidth = quantile(across, 0.5);
  const along = strokesLength ? chLength / strokesLength : 0;
  const middle = stroke > 0 ? quantile(depth, 0.5) / stroke : 0;
  const share = stroke > 0 ? channelWidth / stroke : 0;
  const r2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
  const read = { channels: thin.length, width: channelWidth, stroke, share: r2(share), along: r2(along), middle: r2(middle) };
  // A heavy condensed O, 0 or D has a counter that is thin, long and centred too. Filled, such a
  // letter is one blob whose stroke is about as wide as the letter; an H, or an O with an inline,
  // keeps strokes much narrower than itself, so it is read as an inline and the blob is not.
  // Judged on the largest part, so a line of letters is judged on one of them.
  const big = partsOf(envelope, width, height).parts[0].box;
  const strokes = stroke < BLOB * Math.min(big.x1 - big.x0, big.y1 - big.y0);
  const inline = along >= SHARE && middle >= MIDDLE && share <= MAX_SHARE && strokes && chPixels > 0;
  return inline ? { inline, envelope, ...read } : { ...no, ...read };
}
