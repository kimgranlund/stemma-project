// Which of a UFO's layers is the drawing, and the order its list of them is written in (#965,
// docs/design/stemma-project-folder.md, 23 December 2026). "The required glyph set stored in the glyphs directory may have
// a user defined name", and the list "defines the order of the layers from top to bottom"
// (https://unifiedfontobject.org/versions/ufo3/layercontents.plist/, read 23 December 2026). So the folder tells, and
// neither the name nor the place does. Rows are [name, folder], as layersListed (plistTypes.js) gives them.
//
// Exports: DEFAULT_NAME, DEFAULT_FOLDER, SMART_LAYER, isSmartLayer, settleLayers, inListOrder.

import { textOfValue } from './plistTypes.js';

export const DEFAULT_NAME = 'public.default', DEFAULT_FOLDER = 'glyphs';
/** UFO layer names that hold smart layers: com.stemma.smart.1, .2 ... */
export const SMART_LAYER = 'com.stemma.smart.';

/** @param {string[]} row */
export const isSmartLayer = ([name]) => name.startsWith(SMART_LAYER) && /^\d+$/.test(name.slice(SMART_LAYER.length));
/** A name that an intermediate layer cannot have: with none its source reads as a master, and with a smart layer's it is one. @param {string} name */
const isReserved = (name) => name === '' || isSmartLayer([name]);
/** Whether a row's name, or its folder where it is called public.default, is a smart layer's, so that only its files tell which layer it is. @param {string[]} row */
export const looksSmart = ([name, folder]) => isSmartLayer([name]) || (name === DEFAULT_NAME && isSmartLayer([folder.replace(/^glyphs\./, '')]));
/** @param {string[]} row */
const isDefault = ([, folder]) => folder === DEFAULT_FOLDER;

/**
 * The drawing's layer and the others. fontTools' ufoLib finds it by its folder too (UFOReader.getDefaultLayerName, 4.69.1,
 * read 23 December 2026), and refuses each list that is mended here. Of two rows for glyphs it takes the first when it
 * does not validate, as here. With no row for glyphs it always stops; here the folder is read when it is there.
 * @param {string[][]} rows @param {{ file: string, hasDrawing: boolean, placeOf?: (row: string[]) => number, isIntermediate?: (row: string[]) => boolean }} at file: the list;
 *   hasDrawing: whether glyphs/ has a contents.plist; placeOf: a row's place in the file, from 1; isIntermediate: whether a row with
 *   no name, or with a smart layer's name or folder, holds an intermediate layer (#988)
 * @returns {{ names: string[], drawing: string[], others: string[][], misnamed: string[][], problems: import('./openingReport.js').OpeningProblem[] }}
 *   names: every name the list gives the drawing's layer; misnamed: [name in the list, name now] of the layers beside it that may not have their name, in the list's order.
 *   Every drawing is read, so each mend is a 'changed' place, which does not fail an export with --ci
 */
export function settleLayers(rows, { file, hasDrawing, placeOf = () => 0, isIntermediate = () => false }) {
  /** @type {import('./openingReport.js').OpeningProblem[]} */
  const problems = [];
  const [first, ...more] = rows.filter(isDefault);
  if (!first && !hasDrawing) throw new Error(`${file} lists no layer in the folder ${DEFAULT_FOLDER}, where a UFO has its drawing, and that folder has no contents.plist. Rename the folder of the layer that is the drawing to ${DEFAULT_FOLDER}, on disk and in the list, and open the font again`);
  if (!first) problems.push({
    file, problem: `lists no layer in the folder ${DEFAULT_FOLDER}, where a UFO has its drawing. That folder is there, so the drawing was read from there, and the layers listed are kept beside it`,
    fix: `The next save lists it as ${DEFAULT_NAME}.`, places: [{ kind: 'changed', file, at: [] }],
  });
  for (const row of more) problems.push({
    file, problem: `lists the folder ${DEFAULT_FOLDER} twice, as ${first[0]} and ${row[0]}. It is one layer, so it is called ${first[0]}`,
    fix: 'The next save lists it once.', altered: true, places: [{ kind: 'changed', file, at: ['place', String(placeOf(row))], was: textOfValue(row) }],
  });
  /** @type {string[][]} */
  const misnamed = [];
  const names = new Set(rows.map(([name]) => name));
  const others = rows.filter((row) => !isDefault(row)).map((row) => {
    const [name, folder] = row;
    if (name !== DEFAULT_NAME && !(isReserved(name) && isIntermediate(row))) return row;
    let own = folder.replace(/^glyphs\./, '');
    // An intermediate layer never gets a smart one's name. Another that is called public.default can be a smart layer: its folder says so (#965).
    while (names.has(own) || own === '' || (isIntermediate(row) && (own === DEFAULT_NAME || isReserved(own)))) own += '_';
    names.add(own);
    misnamed.push([name, own]);
    problems.push({
      file, problem: `${name ? `names the layer in ${folder} ${name}, which only ${name === DEFAULT_NAME ? `the layer in ${DEFAULT_FOLDER}` : 'a smart layer'} may be called` : `gives the layer in ${folder} no name`}, so it is called ${own} now. Its drawings are kept`,
      fix: 'The next save lists it under that name.', altered: true, places: [{ kind: 'changed', file, at: ['place', String(placeOf(row))], was: textOfValue(row), used: own }],
    });
    return [own, folder];
  });
  return { names: first ? [first, ...more].map(([name]) => name) : [DEFAULT_NAME], drawing: first ?? [DEFAULT_NAME, DEFAULT_FOLDER], others, misnamed, problems };
}

/**
 * Rows in the order their UFO listed them. One it did not list follows the row before it here, and of two with one name
 * the first here stays first, since a designspace's source finds a layer by its name.
 * @param {string[][]} rows @param {string[] | undefined} order the folders as they were listed @returns {string[][]}
 */
export function inListOrder(rows, order) {
  if (!order) return rows;
  let last = -1;
  const at = rows.map(([, folder]) => { const i = order.indexOf(folder); return (last = i < 0 ? last : i); });
  const ranks = rows.map(([name], i) => Math.min(...at.filter((_, j) => j >= i && rows[j][0] === name)));
  return rows.map((row, i) => ({ row, rank: ranks[i] })).sort((a, b) => a.rank - b.rank).map(({ row }) => row);
}
