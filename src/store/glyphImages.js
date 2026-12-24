// Glyphs as SVG images, as Glyphs' File > Export writes the current, selected or all glyphs as images (Glyphs 4
// announcement, "Icon sets and images", read 10 December 2026). One drawing gives one .svg file; several give a zip
// with one .svg per glyph, named by UFO's glyph file-name convention so A and a do not collide on a disk that ignores
// case. The caller passes each glyph's drawing as the canvas draws it (live treatments and components drawn in).

import { layerToSVG } from '../core/svgpath.js';
import { layerShown } from '../core/model.js';
import { standIns, unplaced } from '../core/interpolate.js';
import { glyphFileName } from './glif.js';
import { zipTree } from './zip.js';

/**
 * Each glyph's drawing as the Grid shows it: the glyph in view in the layer in view, a smart or intermediate layer
 * included, every other glyph in its master (layerShown); a glyph with no drawing there is left out. live draws a
 * layer as the canvas does, treatments applied and components drawn in (session.live). note says which bases are drawn
 * as in their master since their layers do not match; one that could not be placed at all refuses the export by name (#934).
 * @param {any} font
 * @param {string[]} names the glyphs to draw
 * @param {{ target: string, glyph: string, live: (layer: any, target: string) => { layer: any, problems?: import('../core/interpolate.js').BaseProblem[] } }} view
 *   target: the layer in view; glyph: the glyph in view
 * @returns {{ name: string, layer: any, note?: string }[]}
 */
export function glyphDrawings(font, names, { target, glyph, live }) {
  return names.flatMap((name) => {
    const shown = layerShown(font.glyphs[name], target, name === glyph);
    if (!shown) return [];
    const { layer, problems } = live(shown.layer, shown.target), why = unplaced(problems), note = standIns(problems);
    if (why) throw new Error(`${name} is not exported: ${why}`);
    return [{ name, layer, ...(note ? { note } : {}) }];
  });
}

/**
 * The file to hand over for these drawings: one SVG, or a zip of one SVG per glyph. Null when there is nothing.
 * @param {{ name: string, layer: any, note?: string }[]} drawings each glyph's name, its drawn layer (paths and width) and what the image says of itself
 * @param {{ metrics?: Record<string, number>, zipName?: string }} [options] metrics: the master's, for the image's height
 * @returns {Promise<{ fileName: string, bytes: Uint8Array, count: number } | null>}
 */
export async function glyphImagesFile(drawings, { metrics, zipName = 'glyphs SVG.zip' } = {}) {
  const enc = new TextEncoder();
  const taken = new Set();
  const files = drawings.map(({ name, layer, note }) => {
    const fileName = glyphFileName(name, taken, '.svg');
    return [fileName, enc.encode(layerToSVG(layer, { metrics, desc: note }))];
  });
  if (!files.length) return null;
  if (files.length === 1) return { fileName: /** @type {string} */ (files[0][0]), bytes: /** @type {Uint8Array} */ (files[0][1]), count: 1 };
  return { fileName: zipName, bytes: await zipTree(files), count: files.length };
}
