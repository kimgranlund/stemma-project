// Glyphs as SVG images, as Glyphs' File > Export writes the current, selected or all glyphs as images (Glyphs 4
// announcement, "Icon sets and images", read 10 December 2026). One drawing gives one .svg file; several give a zip
// with one .svg per glyph, named by UFO's glyph file-name convention so A and a do not collide on a disk that ignores
// case. The caller passes each glyph's drawing as the canvas draws it (live treatments and components drawn in).

import { layerToSVG } from '../core/svgpath.js';
import { glyphFileName } from './glif.js';
import { zipTree } from './zip.js';

/**
 * The file to hand over for these drawings: one SVG, or a zip of one SVG per glyph. Null when there is nothing.
 * @param {{ name: string, layer: any }[]} drawings each glyph's name and its drawn layer (paths and width)
 * @param {{ metrics?: Record<string, number>, zipName?: string }} [options] metrics: the master's, for the image's height
 * @returns {Promise<{ fileName: string, bytes: Uint8Array, count: number } | null>}
 */
export async function glyphImagesFile(drawings, { metrics, zipName = 'glyphs SVG.zip' } = {}) {
  const enc = new TextEncoder();
  const taken = new Set();
  const files = drawings.map(({ name, layer }) => {
    const fileName = glyphFileName(name, taken, '.svg');
    taken.add(fileName.toLowerCase());
    return [fileName, enc.encode(layerToSVG(layer, { metrics }))];
  });
  if (!files.length) return null;
  if (files.length === 1) return { fileName: /** @type {string} */ (files[0][0]), bytes: /** @type {Uint8Array} */ (files[0][1]), count: 1 };
  return { fileName: zipName, bytes: await zipTree(files), count: files.length };
}
