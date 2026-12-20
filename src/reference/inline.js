// Inline: a thin channel of paper down the middle of each stroke (inline lettering), measured as
// an envelope plus the channel (docs/design/reference-images.md, issue #461, slice 3). Read as it
// stands, each wall of a stroke reads as a stroke of its own and the channel as a counter; filling
// the channel gives back the letter, and the channel is reported beside it for the inline treatment.
//
// A channel here is a hole in the ink (paper with ink all round it) that is no wider than
// about one and a half of the walls beside it and long for its width. A channel that stops short of the stroke's ends is
// such a hole; one that runs out through a terminal is not, and is not read yet (#519).

import { partsOf, distanceTo } from './bitmap.js';
import { strokeWidths, quantile } from './brief.js';

const THIN = 0.8; // a thin channel is narrower than the walls beside it: at most this share of the ink's own stroke (each wall)
// A wider channel (#537) could be the eye of a pen loop, so it must also keep its width and leave no stroke bare once filled.
const WIDE = 1.5; // at most this share of a wall
const BARE = 1.5; // bare: under this many walls across once filled, as a loop's tails are
const STUB = 0.25; // bare ridge this many walls long says no: a spur about 0.7 of a wall long, as a spur's first pixels are not bare
const DUST = 4; // a detached part under this many walls squared; an inline's stroke is over two walls across
const EVEN = 0.8; // its width at the narrowest tenth is at least this share of its width at the widest
const LONG = 6; // a channel is at least this many times as long as it is wide
const SHARE = 0.5; // an inline has channels along at least half the length of the strokes
const MIDDLE = 0.35; // a channel's paper lies at least this share of the letter's stroke from its edge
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
  const upTo = (/** @type {number} */ most) => holes.filter((h) => {
    const across = acrossOf(h);
    return 2 * (deepest.get(h.label) ?? 0) <= 2 * most * wall && across <= most * wall && h.pixels >= LONG * across * across;
  });
  const thin = upTo(THIN), wide = upTo(WIDE);
  const first = thin.length ? reading(thin) : no;
  if (first.inline || wide.length === thin.length) return first;
  const second = reading(wide, true);
  return second.inline ? second : first;

  /**
   * The reading with these holes filled. careful: some are wide, so the tests for a pen loop apply.
   * @param {typeof holes} filled @param {boolean} [careful] @returns {Inline}
   */
  function reading(filled, careful = false) {
    const take = new Set(filled.map((h) => h.label));
    const envelope = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const p = (y + 1) * PW + x + 1;
      envelope[y * width + x] = !paper[p] || take.has(labels[p]) ? 1 : 0;
    }
    // The letter's stroke, and how far in from its edge the channel lies.
    const widths = strokeWidths(envelope, width, height, whole, 1);
    const stroke = quantile(widths, 0.5);
    if (careful) {
      // Bare stroke, a ridge pixel being about a pixel of it. A detached part too small to be a stroke is dust.
      const ink = partsOf(envelope, width, height), dust = new Set(ink.parts.filter((p) => p.pixels < DUST * wall * wall).map((p) => p.label));
      const clean = dust.size ? envelope.map((v, i) => (dust.has(ink.labels[i]) ? 0 : v)) : envelope;
      const bare = (dust.size ? strokeWidths(clean, width, height, whole, 1) : widths).filter((w) => w < BARE * wall).length;
      const channel = new Uint8Array(width * height);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) channel[y * width + x] = take.has(labels[(y + 1) * PW + x + 1]) ? 1 : 0;
      const ch = strokeWidths(channel, width, height, whole, 1);
      if (bare > STUB * wall || quantile(ch, 0.1) < EVEN * quantile(ch, 0.9)) return no;
    }
    const toEdge = distanceTo(envelope.map((v) => 1 - v), width, height);
    /** @type {number[]} */
    const depth = [];
    let chPixels = 0, chLength = 0;
    /** @type {number[]} */
    const across = [];
    for (const h of filled) {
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
    const read = { channels: filled.length, width: channelWidth, stroke, share: r2(share), along: r2(along), middle: r2(middle) };
    // A heavy condensed O, 0 or D has a counter that is thin, long and centred too. Filled, such a
    // letter is one blob whose stroke is about as wide as the letter; an H, or an O with an inline,
    // keeps strokes much narrower than itself, so it is read as an inline and the blob is not.
    // Judged on the largest part, so a line of letters is judged on one of them.
    const big = partsOf(envelope, width, height).parts[0].box;
    const strokes = stroke < BLOB * Math.min(big.x1 - big.x0, big.y1 - big.y0);
    const inline = along >= SHARE && middle >= MIDDLE && strokes && chPixels > 0;
    return inline ? { inline, envelope, ...read } : { ...no, ...read };
  }
}
