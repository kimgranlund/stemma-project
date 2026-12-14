// Panel kinds: what a specimen panel shows, named from a closed set by explicit rules over its
// measures, with unclassified as a real answer (docs/design/specimen-ingestion.md). The kinds
// are the specimen vocabulary's panel kinds; the model confirms or corrects the kind from the
// panel's crop, and the record keeps both.

import { cropMask } from './traits.js';
import { quantile } from './brief.js';
/** @import { PixelBox } from './bitmap.js' */
/** @import { SpecimenGlyph } from './specimen.js' */
/** @import { GlyphMeasures } from './traits.js' */

/** The panel kinds, as codes of the specimen scheme. */
export const PANEL_KINDS = /** @type {const} */ (['characterSetPanel', 'styleComparisonPanel', 'settingPanel', 'detailPanel', 'textPanel', 'unclassifiedPanel']);
/** @typedef {typeof PANEL_KINDS[number]} PanelKind */

/**
 * Split a panel's glyphs into rules (glyphsOf marks them), captions (lines of glyphs under 35% of the height of
 * the panel's tallest line, not counting fused glyphs) and the specimen glyphs themselves.
 * @param {SpecimenGlyph[]} glyphs @param {boolean} lettering whether glyphsOf read a lettering composition
 */
function sortGlyphs(glyphs, lettering) {
  /** @type {SpecimenGlyph[]} */
  const rules = [];
  /** @type {SpecimenGlyph[]} */
  const rest = [];
  for (const g of glyphs) (g.rule ? rules : rest).push(g);
  /** @type {Map<number, number[]>} */
  const byLine = new Map();
  for (const g of rest) byLine.set(g.line, [...(byLine.get(g.line) ?? []), g.box.y1 - g.box.y0]);
  const lineHeight = new Map([...byLine].map(([l, hs]) => [l, quantile(hs, 0.5)]));
  // A fused glyph (letters joined by swashes) stands on a line of its own and is as tall as the
  // lines it swashes round: it is a specimen glyph, and it does not make those lines captions.
  const fusedLines = new Set(rest.filter((g) => g.fused).map((g) => g.line));
  // A lettering composition (glyphsOf read the panel by its shapes): its shapes are the
  // specimen, and so are marks among them (quote marks). Captions are small glyphs (under 35% of
  // the shapes' median height) outside every shape's box, three or more in a row of their own
  // (a header or a signature set in type), wherever the shapes' rows fall.
  if (lettering) {
    const fused = rest.filter((g) => g.fused);
    const big = quantile(fused.map((g) => g.box.y1 - g.box.y0), 0.5);
    const within = (/** @type {SpecimenGlyph} */ g) => {
      const cx = (g.box.x0 + g.box.x1) / 2, cy = (g.box.y0 + g.box.y1) / 2;
      return fused.some((f) => cx >= f.box.x0 && cx < f.box.x1 && cy >= f.box.y0 && cy < f.box.y1);
    };
    const small = rest.filter((g) => !g.fused && g.box.y1 - g.box.y0 < 0.35 * big && !within(g));
    /** @type {{ y0: number, y1: number, gs: SpecimenGlyph[] }[]} */
    const rows = [];
    for (const g of [...small].sort((a, b) => a.box.y0 - b.box.y0)) {
      const h = g.box.y1 - g.box.y0;
      const row = rows.find((r) => Math.min(r.y1, g.box.y1) - Math.max(r.y0, g.box.y0) >= 0.5 * Math.min(h, r.y1 - r.y0));
      if (row) { row.gs.push(g); row.y0 = Math.min(row.y0, g.box.y0); row.y1 = Math.max(row.y1, g.box.y1); } else rows.push({ y0: g.box.y0, y1: g.box.y1, gs: [g] });
    }
    const caption = new Set(rows.filter((r) => r.gs.length >= 3).flatMap((r) => r.gs));
    return { rules, captions: rest.filter((g) => caption.has(g)), specimen: rest.filter((g) => !caption.has(g)) };
  }
  const tallest = Math.max(0, ...[...lineHeight].filter(([l]) => !fusedLines.has(l)).map(([, h]) => h));
  const captions = rest.filter((g) => !g.fused && (lineHeight.get(g.line) ?? 0) < 0.35 * tallest);
  const specimen = rest.filter((g) => g.fused || (lineHeight.get(g.line) ?? 0) >= 0.35 * tallest);
  return { rules, captions, specimen };
}

/**
 * A glyph's solid shape resampled to 24 × 24, for comparing shapes whatever their size.
 * @param {Uint8Array} mask @param {number} width @param {PixelBox} box
 */
function thumb(mask, width, box) {
  const c = cropMask(mask, width, box);
  const S = 24, out = new Uint8Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let n = 0, all = 0;
    const x0 = Math.floor((x * c.width) / S), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * c.width) / S));
    const y0 = Math.floor((y * c.height) / S), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * c.height) / S));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { all++; n += c.mask[yy * c.width + xx]; }
    // A quarter covered counts as ink, so a line-fill glyph and its solid twin compare as one shape.
    out[y * S + x] = n * 4 >= all ? 1 : 0;
  }
  return out;
}

/** @param {Uint8Array} a @param {Uint8Array} b */
function iouOf(a, b) {
  let i = 0, u = 0;
  for (let k = 0; k < a.length; k++) { if (a[k] && b[k]) i++; if (a[k] || b[k]) u++; }
  return u ? i / u : 0;
}

/**
 * Repeated shapes: pairs of specimen glyphs whose shapes, scaled to one size, overlap by 0.55
 * or more. A pair is varied when the two differ in style: one is a line-fill and the other
 * not, or their strokes, as a share of their height, differ by half or more. A style comparison repeats shapes with
 * variation; a setting repeats them as they are.
 * @param {Uint8Array} mask @param {number} width @param {SpecimenGlyph[]} glyphs @param {GlyphMeasures[]} ms
 */
function repetitionOf(mask, width, glyphs, ms) {
  // Only glyphs at half the tallest's height or more: dots and commas repeat in any set.
  const tall = Math.max(0, ...glyphs.map((g) => g.box.y1 - g.box.y0));
  const big = glyphs.filter((g) => g.box.y1 - g.box.y0 >= Math.max(8, 0.5 * tall) && g.box.x1 - g.box.x0 >= 4);
  const thumbs = big.map((g) => thumb(mask, width, g.box));
  const m = new Map(ms.map((x) => [x.id, x]));
  let repeated = 0, varied = 0;
  const partnered = new Set();
  for (let i = 0; i < big.length; i++) {
    for (let j = i + 1; j < big.length; j++) {
      if (iouOf(thumbs[i], thumbs[j]) < 0.55) continue;
      repeated++; partnered.add(i); partnered.add(j);
      const a = m.get(big[i].id), b = m.get(big[j].id);
      // A stroke too thin to measure (a slash of one pixel) says nothing about style.
      if (!a || !b || !a.stroke.median || !b.stroke.median) continue;
      const lf = !!a.lineFill !== !!b.lineFill;
      const sa = a.stroke.median / (a.height || 1), sb = b.stroke.median / (b.height || 1);
      if (lf || Math.max(sa, sb) > 1.5 * Math.min(sa, sb)) varied++;
    }
  }
  return { pairs: repeated, varied, share: big.length ? partnered.size / big.length : 0 };
}

/**
 * Name a panel's kind from its measures, first rule that fits:
 * 1. no specimen glyphs: text if it has captions, else unclassified;
 *    then a lettering composition (as glyphsOf read it) is a setting, tagged lettering;
 * 2. text: every line under 24 pixels tall and 20 glyphs or more;
 * 3. detail: 6 glyphs or fewer, cropped by the panel's edge, or 4 or fewer at 45% of its height;
 * 4. style comparison: 30 glyphs or fewer, with two or more repeated pairs that differ in style
 *    and at least half the repeated pairs differing (a character set repeats similar shapes too);
 * 5. setting: two or more rules dividing it into cells;
 * 6. character set: 10 glyphs or more over two lines or more;
 * 7. otherwise unclassified.
 * @param {{ width: number, height: number, glyphs: SpecimenGlyph[], measures: GlyphMeasures[], mask: Uint8Array, lettering?: boolean }} p
 * @returns {{ kind: PanelKind, rule: string, tags: string[], captions: string[], rules: string[], specimen: string[] }}
 */
export function panelKind({ width, height, glyphs, measures, mask, lettering = false }) {
  const { rules, captions, specimen } = sortGlyphs(glyphs, lettering);
  const ids = { captions: captions.map((g) => g.id), rules: rules.map((g) => g.id), specimen: specimen.map((g) => g.id) };
  const ms = measures.filter((m) => ids.specimen.includes(m.id));
  /** @type {string[]} */
  const tags = [];
  if (ms.some((m) => m.lineFill)) tags.push('lineFill');
  const cropped = specimen.some((g) => g.box.x0 <= 1 || g.box.y0 <= 1 || g.box.x1 >= width - 1 || g.box.y1 >= height - 1);
  if (cropped) tags.push('cropped');
  const done = (/** @type {PanelKind} */ kind, /** @type {string} */ rule) => ({ kind, rule, tags, ...ids });
  if (!specimen.length) return done(captions.length ? 'textPanel' : 'unclassifiedPanel', 'no specimen glyphs');
  // Words drawn as interlocking shapes, not set on lines: glyphs in use, the setting kind.
  if (lettering) { tags.push('lettering'); return done('settingPanel', `a lettering composition: ${specimen.filter((g) => g.fused).length} shapes that hold letters, not set on lines`); }
  const lines = new Set(specimen.map((g) => g.line));
  const tallest = Math.max(...specimen.map((g) => g.box.y1 - g.box.y0));
  if (tallest < 24 && specimen.length >= 20) return done('textPanel', 'every line under 24 pixels, 20 glyphs or more');
  if (specimen.length <= 6 && (cropped || (specimen.length <= 4 && tallest >= 0.45 * height))) return done('detailPanel', cropped ? 'few glyphs, cropped by the edge' : 'few glyphs, large');
  const rep = repetitionOf(mask, width, specimen, ms);
  if (rep.varied >= 2 && rep.varied >= 0.5 * rep.pairs && specimen.length <= 30) return done('styleComparisonPanel', `${rep.varied} of ${rep.pairs} repeated shapes differ in style`);
  if (rules.length >= 2) return done('settingPanel', `${rules.length} rules dividing it`);
  if (specimen.length >= 10 && lines.size >= 2) return done('characterSetPanel', `${specimen.length} glyphs over ${lines.size} lines`);
  return done('unclassifiedPanel', 'no rule fits');
}
