// A synthetic specimen page, built to look like the Behance page of issue #299 without any of
// its pixels (Kim's decision, 2026-12-14: the real screenshot stays local). Five panels on a
// grey page, each a flat colour: a hero cropped by the edge, a character set with captions and
// i-like glyphs whose dots are round, square and diamond plus glyphs with ball terminals, a style
// grid divided by rules, two hatched (line-fill) figures, and a setting between rules. Drawn
// with 3 × 3 supersampling, so edges are anti-aliased the way a screenshot's are.

const S = 3; // samples per pixel, each way

/** @typedef {(x: number, y: number) => boolean} Inside */
/** @typedef {{ box: [number, number, number, number], inside: Inside }} Shape */

export const disc = (/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ r) => /** @type {Shape} */ ({ box: [cx - r, cy - r, cx + r, cy + r], inside: (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r });
export const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => /** @type {Shape} */ ({ box: [x0, y0, x1, y1], inside: (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1 });
export const diamond = (/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ r) => /** @type {Shape} */ ({ box: [cx - r, cy - r, cx + r, cy + r], inside: (x, y) => Math.abs(x - cx) + Math.abs(y - cy) <= r });
/** An oval ring with thick sides and thin top and bottom: a 0 with contrast. */
export const zero = (/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ h, stem = 0.17, hair = 0.08) => {
  const b = h / 2, a = 0.4 * h;
  const ai = a - stem * h, bi = b - hair * h;
  return /** @type {Shape} */ ({ box: [cx - a, cy - b, cx + a, cy + b], inside: (x, y) => ((x - cx) / a) ** 2 + ((y - cy) / b) ** 2 <= 1 && ((x - cx) / ai) ** 2 + ((y - cy) / bi) ** 2 > 1 });
};
/** A shape drawn as horizontal lines filling an envelope: weight pixels of ink every pitch pixels. */
export const hatched = (/** @type {Shape} */ env, pitch = 7, weight = 3) => /** @type {Shape} */ ({ box: env.box, inside: (x, y) => env.inside(x, y) && ((y - env.box[1]) % pitch) < weight });

/**
 * A shape drawn as straight parallel lines at an angle filling an envelope (#499): weight pixels of
 * ink every pitch pixels, measured at right angles to the lines. angle is the lines' direction in
 * image degrees (y down), so lines that run up to the right on screen at 30° are at 150.
 */
export const hatchedAt = (/** @type {Shape} */ env, /** @type {number} */ angle, pitch = 8, weight = 3) => {
  const t = (angle * Math.PI) / 180, nx = -Math.sin(t), ny = Math.cos(t);
  return /** @type {Shape} */ ({ box: env.box, inside: (x, y) => env.inside(x, y) && ((((x * nx + y * ny) % pitch) + pitch) % pitch) < weight });
};
/** An O: an oval ring, its sides stem × h thick and its top and bottom hair × h. */
export const oval = (/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ h, stem = 0.2, hair = 0.16) => {
  const b = h / 2, a = 0.42 * h, ai = a - stem * h, bi = b - hair * h;
  return /** @type {Shape} */ ({ box: [cx - a, cy - b, cx + a, cy + b], inside: (x, y) => ((x - cx) / a) ** 2 + ((y - cy) / b) ** 2 <= 1 && ((x - cx) / ai) ** 2 + ((y - cy) / bi) ** 2 > 1 });
};
/** An H: two stems and a bar, stem × h thick, w wide, its top left at (x, y). */
export const letterH = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ h, w = 0.8 * h, stem = 0.2) => {
  const s = stem * h, bar = y + h / 2 - s / 2;
  return /** @type {Shape} */ ({ box: [x, y, x + w, y + h], inside: (px, py) => py >= y && py < y + h && px >= x && px < x + w && (px < x + s || px >= x + w - s || (py >= bar && py < bar + s)) });
};

/** An i-like glyph: a stem and a detached dot above it, of the given shape. */
function iGlyph(/** @type {number} */ x, /** @type {number} */ top, /** @type {number} */ h, /** @type {'round' | 'square' | 'diamond'} */ dot) {
  const w = Math.round(0.17 * h), cx = x + w / 2, r = 0.13 * h;
  const d = dot === 'round' ? disc(cx, top + r, r) : dot === 'square' ? rect(cx - r, top, cx + r, top + 2 * r) : diamond(cx, top + 1.3 * r, 1.3 * r);
  return [rect(x, top + 0.36 * h, x + w, top + h), d];
}
/** A glyph with a ball terminal: a stem, an arm across its top and a ball at the arm's end. */
function ballGlyph(/** @type {number} */ x, /** @type {number} */ top, /** @type {number} */ h) {
  const w = Math.round(0.13 * h), r = 0.17 * h;
  return [rect(x, top + r - w / 2, x + w, top + h), rect(x, top + r - w / 2, x + 0.55 * h, top + r + w / 2), disc(x + 0.55 * h, top + r, r)];
}

/** The page's panels: each a box, a background, an ink colour and the shapes drawn in it. */
export function specimenPanels() {
  const W = 640, H = 50; // H: the main glyph height in the small panels
  /** @type {{ name: string, box: [number, number, number, number], bg: number[], ink: number[], shapes: Shape[] }[]} */
  const panels = [];
  let y = 20;
  const add = (/** @type {string} */ name, /** @type {number} */ h, /** @type {number[]} */ bg, /** @type {number[]} */ ink, /** @type {(t: number) => Shape[]} */ draw) => {
    panels.push({ name, box: [20, y, W - 20, y + h], bg, ink, shapes: draw(y) });
    y += h + 24;
  };
  // Hero: two huge 0s on dark, the second cut by the right edge.
  add('hero', 230, [24, 24, 28], [240, 236, 228], (t) => [zero(260, t + 115, 200), zero(560, t + 115, 200)]);
  // Character set: three lines of six glyphs, a caption under each.
  add('charset', 300, [255, 255, 255], [10, 10, 10], (t) => {
    /** @type {Shape[]} */
    const out = [];
    const kinds = ['zero', 'round', 'square', 'diamond', 'ball', 'zero'];
    for (let line = 0; line < 3; line++) {
      const top = t + 24 + line * 92;
      kinds.forEach((k, i) => {
        const x = 60 + i * 90;
        if (k === 'zero') out.push(zero(x + 20, top + H / 2, H));
        else if (k === 'ball') out.push(...ballGlyph(x, top, H));
        else out.push(...iGlyph(x + 10, top, H, /** @type {'round' | 'square' | 'diamond'} */ (k)));
        out.push(rect(x + 8, top + H + 12, x + 30, top + H + 16)); // its caption
      });
    }
    return out;
  });
  // Style grid: the same 0 in four weights and once hatched, between rules.
  add('grid', 250, [236, 233, 226], [20, 20, 20], (t) => {
    /** @type {Shape[]} */
    const out = [rect(40, t + 30, W - 40, t + 31), rect(40, t + 125, W - 40, t + 126), rect(40, t + 220, W - 40, t + 221)];
    const stems = [0.08, 0.13, 0.2, 0.3];
    stems.forEach((s, i) => { out.push(zero(110 + i * 110, t + 78, 70, s, s / 2)); out.push(zero(110 + i * 110, t + 173, 70, s, s / 2)); });
    out.push(hatched(zero(550, t + 78, 70, 0.4, 0.2)), hatched(zero(550, t + 173, 70, 0.4, 0.2)));
    return out;
  });
  // Line-fill: two hatched figures, large.
  add('linefill', 260, [242, 238, 230], [15, 15, 15], (t) => [hatched(zero(200, t + 130, 210, 0.3, 0.15)), hatched(rect(380, t + 25, 520, t + 235))]);
  // Setting: lines of glyphs between rules.
  add('setting', 230, [255, 255, 255], [10, 10, 10], (t) => {
    /** @type {Shape[]} */
    const out = [];
    for (let r = 0; r < 4; r++) out.push(rect(40, t + 20 + r * 64, W - 40, t + 21 + r * 64));
    for (let line = 0; line < 3; line++) for (let i = 0; i < 9; i++) out.push(zero(70 + i * 58, t + 52 + line * 64, 40));
    return out;
  });
  return { width: W, height: y, page: [249, 249, 249], panels };
}

/**
 * Render the synthetic page to RGBA.
 * @returns {{ width: number, height: number, rgba: Uint8ClampedArray }}
 */
export function specimenPage() {
  const { width, height, page, panels } = specimenPanels();
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([page[0], page[1], page[2], 255], i * 4);
  for (const p of panels) {
    const [x0, y0, x1, y1] = p.box;
    const pw = x1 - x0, ph = y1 - y0;
    const cover = new Uint8Array(pw * ph);
    const hit = new Uint8Array(pw * S * ph * S);
    for (const s of p.shapes) {
      const bx0 = Math.max(x0, Math.floor(s.box[0])), by0 = Math.max(y0, Math.floor(s.box[1]));
      const bx1 = Math.min(x1, Math.ceil(s.box[2]) + 1), by1 = Math.min(y1, Math.ceil(s.box[3]) + 1);
      for (let sy = (by0 - y0) * S; sy < (by1 - y0) * S; sy++) for (let sx = (bx0 - x0) * S; sx < (bx1 - x0) * S; sx++) {
        if (s.inside(x0 + (sx + 0.5) / S, y0 + (sy + 0.5) / S)) hit[sy * pw * S + sx] = 1;
      }
    }
    for (let sy = 0; sy < ph * S; sy++) for (let sx = 0; sx < pw * S; sx++) if (hit[sy * pw * S + sx]) cover[Math.floor(sy / S) * pw + Math.floor(sx / S)]++;
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const a = cover[y * pw + x] / (S * S), o = ((y + y0) * width + x + x0) * 4;
      for (let c = 0; c < 3; c++) rgba[o + c] = Math.round(p.bg[c] * (1 - a) + p.ink[c] * a);
      rgba[o + 3] = 255;
    }
  }
  return { width, height, rgba };
}
