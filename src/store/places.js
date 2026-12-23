// The places of the problems an open found (src/core/problemIds.js), from the reader that made each to the open
// font. A reader knows a glyph by its name and a file by its path in the tree it reads; settlePlaces puts in what is
// known once the whole font is read, and hidePlaces keeps the places out of what an open answers and prints.

import { dirname, join } from '../formats/filePaths.js';

/** @import { Font } from '../core/types.js' */
/** @typedef {import('./openingReport.js').OpeningProblem} OpeningProblem */

/**
 * Give each place the glyph's id for its name, a .glif when its maker knew only the glyph and the master, and paths
 * from the project's root. Once for each problem: a settled place holds an id where the name was.
 * @param {OpeningProblem[]} problems @param {Font} font its glyphs have their ids
 * @param {{ designspace?: string, root?: string | null }} [read] the designspace's path as it was read, and the project's root in the same tree
 */
export function settlePlaces(problems, font, { designspace = '', root = null } = {}) {
  const masters = new Map(font.masters.map((m) => [m.id, m]));
  const start = root ? `${root}/` : '';
  let was = '', now = ''; // the last path cut, so the places of one file share one text
  for (const p of problems) for (const place of p.places ?? []) {
    const glyph = place.glyph !== undefined && Object.hasOwn(font.glyphs, place.glyph) ? font.glyphs[place.glyph] : null;
    if (!place.file) {
      const ufo = /** @type {any} */ (masters.get(place.master ?? ''))?.ufo;
      place.file = glyph && ufo ? join(dirname(designspace), ufo.dir, 'glyphs', ufo.contents?.[glyph.name] ?? '') : designspace;
    }
    if (place.file !== was) { was = place.file; now = start && was.startsWith(start) ? was.slice(start.length) : was; }
    place.file = now;
    if (glyph) place.glyph = glyph.id; else delete place.glyph; // a glyph no master has: only its file is known
  }
}

/**
 * The places of a font read before it was a project, where its sources go: sourcesDir is the folder they were in.
 * @param {OpeningProblem[]} problems @param {string} sourcesDir @param {string} designspace the file name it has in the project
 */
export function placesInProject(problems, sourcesDir, designspace) {
  for (const p of problems) for (const place of p.places ?? []) {
    if (place.file === '__stemma__.designspace') place.file = designspace; // loadProject's, for UFOs with none
    else if (sourcesDir && place.file.startsWith(`${sourcesDir}/`)) place.file = place.file.slice(sourcesDir.length + 1);
    place.file = join('sources', place.file);
  }
}

/**
 * Put the places where no copy, JSON or comparison of the problems sees them: what an open answers is printed by the
 * binary and read by the model. p.places still gives them.
 * @param {OpeningProblem[]} problems changed in place
 */
export function hidePlaces(problems) {
  problems.forEach((p, i) => {
    if (!Object.prototype.propertyIsEnumerable.call(p, 'places')) return;
    const { places, ...said } = p;
    problems[i] = Object.defineProperty(said, 'places', { value: places });
  });
}
