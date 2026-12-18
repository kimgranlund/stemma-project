// A font built as a model, not through a compiled font (test/fixtures/craftedFont.js can name at most
// about 64,600 glyphs): the sample font's two masters with `count` glyphs of distinct names (uni4E00 on,
// u1xxxx past the BMP), each a small square in both masters (one corner differs, so gvar holds real deltas), and the sample's own glyphs left out.
// With `sample`, the sample's own glyphs stay first, inside `count`, with the zones test/export.test.js's hinted sample
// uses, so the autohinter finds the stems and Private DICT that fontTools read in test/fixtures/export/autohint-expected.json
// (the squares, wider than a stem may be, get a baseline ghost only).
import { createSampleFont } from '../../src/data/sampleFont.js';
import { makeLayer } from '../../src/core/model.js';

/**
 * The glyphs are `count`, and the export adds a .notdef, so a font of 65,535 glyphs takes count 65,534.
 * @param {number} count @param {{ sample?: boolean }} [options]
 */
export function modelFont(count, { sample = false } = {}) {
  const font = createSampleFont();
  const ids = font.masters.map((m) => m.id);
  if (sample) for (const m of font.masters) m.zones = { baseline: -12, xHeight: 12, capHeight: 12, ascender: 12, descender: -12 };
  const own = sample ? Object.keys(font.glyphs).length : 0;
  if (!sample) font.glyphs = {};
  const square = (dx) => [{ closed: true, points: [[50, 0], [450 + dx, 0], [450, 400], [50, 400]] }];
  for (let k = 0; k < count - own; k++) {
    const cp = 0x4E00 + k;
    const name = cp > 0xFFFF ? `u${cp.toString(16).toUpperCase()}` : `uni${cp.toString(16).toUpperCase()}`;
    font.glyphs[name] = { name, unicodes: [cp], category: 'Letter', layers: Object.fromEntries(ids.map((id, m) => [id, makeLayer(name, id, 500, square(m * 20))])) };
  }
  return font;
}
