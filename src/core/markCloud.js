// The mark cloud: the font's marks that attach to an anchor, each placed on it, as Glyphs' Display Mark Cloud
// superimposes the combining marks that attach to a glyph's anchors (Glyphs 4 Handbook, Settings > Appearance, read
// 10 December 2026). Glyphs finds the marks in its glyph info database; Stemma reads them from the font: a glyph with
// an attaching anchor _X is a mark for an anchor X, as mark positioning pairs them (src/export/marks.js).

/** Anchor names that are not attachment chains: ligature components, carets and cursive entry and exit. */
const NOT_A_CHAIN = /^(_|caret_|vcaret_|entry$|exit$)|_\d+$/;

/**
 * The marks to draw for the selected anchors of a layer: each mark's layer in the master, and the offset that puts
 * its _X anchor on the anchor X. A selected attaching anchor (_top), a ligature or caret anchor, or none selected
 * gives none. Pure.
 * @param {any} font
 * @param {string} glyph the glyph in view, left out of its own cloud
 * @param {{ anchors?: { id?: string, name: string, x: number, y: number }[] }} layer the layer in view
 * @param {string} masterId the master the marks are read in
 * @param {Iterable<string>} selection selected ids; anchors among them pick the cloud
 * @returns {{ mark: string, anchor: string, dx: number, dy: number, layer: any }[]}
 */
export function markCloud(font, glyph, layer, masterId, selection) {
  const picked = new Set(selection);
  const anchors = (layer.anchors ?? []).filter((a) => a.id && picked.has(a.id) && !NOT_A_CHAIN.test(a.name));
  const out = [];
  for (const a of anchors) {
    for (const [name, g] of Object.entries(font.glyphs)) {
      if (name === glyph) continue;
      const markLayer = /** @type {any} */ (g).layers?.[masterId];
      const attach = markLayer?.anchors?.find((/** @type {any} */ b) => b.name === `_${a.name}`);
      if (attach) out.push({ mark: name, anchor: a.name, dx: a.x - attach.x, dy: a.y - attach.y, layer: markLayer });
    }
  }
  return out;
}
