// A font built as a model, not through a compiled font (test/fixtures/craftedFont.js can name at most
// about 64,600 glyphs): the sample font's two masters with `count` glyphs of distinct names (uni4E00 on,
// u1xxxx past the BMP), each a small square in both masters (one corner differs, so gvar holds real deltas), and the sample's own glyphs left out.
import { createSampleFont } from '../../src/data/sampleFont.js';
import { makeLayer } from '../../src/core/model.js';

/**
 * The glyphs are `count`, and the export adds a .notdef, so a font of 65,535 glyphs takes count 65,534.
 * @param {number} count
 */
export function modelFont(count) {
  const font = createSampleFont();
  const ids = font.masters.map((m) => m.id);
  font.glyphs = {};
  const square = (dx) => [{ closed: true, points: [[50, 0], [450 + dx, 0], [450, 400], [50, 400]] }];
  for (let k = 0; k < count; k++) {
    const cp = 0x4E00 + k;
    const name = cp > 0xFFFF ? `u${cp.toString(16).toUpperCase()}` : `uni${cp.toString(16).toUpperCase()}`;
    font.glyphs[name] = { name, unicodes: [cp], category: 'Letter', layers: Object.fromEntries(ids.map((id, m) => [id, makeLayer(name, id, 500, square(m * 20))])) };
  }
  return font;
}
