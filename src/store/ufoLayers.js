// Which of a UFO's layers is the drawing, the order its list of them is written in, and what is said of a source whose layer is not read (#965, #989,
// docs/design/stemma-project-folder.md, 23 December 2026). "The required glyph set stored in the glyphs directory may have
// a user defined name", and the list "defines the order of the layers from top to bottom"
// (https://unifiedfontobject.org/versions/ufo3/layercontents.plist/, read 23 December 2026). So the folder tells, and
// neither the name nor the place does. Rows are [name, folder], as layersListed (plistTypes.js) gives them.
//
// Exports: DEFAULT_NAME, DEFAULT_FOLDER, SMART_LAYER, isSmartLayer, looksSmart, settleLayers, unreadSource, unreadBackground, inListOrder.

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
 * @param {string[][]} rows @param {{ file: string, hasDrawing: boolean, hasFolder?: (folder: string) => boolean, count?: number, placeOf?: (row: string[]) => number, isIntermediate?: (row: string[]) => boolean }} at file: the list;
 *   hasDrawing: whether glyphs/ has a contents.plist; hasFolder: whether a folder is there; count: how many rows the file has, with those that cannot be read; placeOf: a row's place in the file, from 1; isIntermediate: whether a row with
 *   no name, or with a smart layer's name or folder, holds an intermediate layer (#988)
 * @returns {{ names: string[], drawing: string[], others: string[][], misnamed: string[][], problems: import('./openingReport.js').OpeningProblem[] }}
 *   names: every name the list gives the drawing's layer; misnamed: [name in the list, name now] of the layers beside it that may not have their name, in the list's order.
 *   Every drawing is read, so each mend is a 'changed' place, which does not fail an export with --ci
 */
export function settleLayers(rows, { file, hasDrawing, hasFolder = () => false, count = rows.length, placeOf = () => 0, isIntermediate = () => false }) {
  /** @type {import('./openingReport.js').OpeningProblem[]} */
  const problems = [];
  const [first, ...more] = rows.filter(isDefault);
  if (!first && !hasDrawing) {
    // The list tells the drawing where it has one layer, or one called public.default.
    const known = (count === 1 ? rows : rows.filter(([name]) => name === DEFAULT_NAME)).find(([, folder]) => hasFolder(folder));
    throw new Error(`${file} lists no layer in the folder ${DEFAULT_FOLDER}, where a UFO has its drawing, and ${hasFolder(DEFAULT_FOLDER)
      ? 'that folder has no contents.plist. Put its contents.plist back'
      : `there is no such folder. Rename ${known ? `the folder ${known[1]}` : 'the folder of the layer that is the drawing'} to ${DEFAULT_FOLDER}, on disk and in the list,`} and open the font again`);
  }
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
 * The line about a designspace source that names a layer and was not read: it stays in the file as text, and the font has
 * no drawing from it (#989).
 * @param {string} file the designspace @param {{ name?: string, layer: string, filename?: string }} source as the file has it
 * @param {string[]} at the way to it in the file
 * @param {'taken' | 'smart' | 'no layer' | 'spelled' | 'no master'} why another source has the layer; its name stands for
 *   a smart layer; the UFO does not list it; the masters' sources spell the UFO's name another way; or no master is read from that UFO
 * @param {{ now?: string, spelled?: string }} [to] now: the name its layer got (settleLayers), which a save writes in the source,
 *   so the line is `altered`; without one a save keeps the source as it is. spelled: the UFO's name as the masters' sources have it
 * @returns {import('./openingReport.js').OpeningProblem}
 */
export function unreadSource(file, { name, layer, filename }, at, why, { now, spelled } = {}) {
  const called = layer ? `the layer ${layer}` : 'a layer with no name', ufo = filename || 'a UFO it does not name';
  const [is, mend] = {
    taken: ['which another source before it already has', 'Give it a layer of its own'],
    smart: ['a name that stands for a smart layer there', 'Name another layer in it, or take the source out,'],
    'no layer': ['which that UFO does not list', 'Correct the layer\'s name in the designspace, or add the layer to the UFO,'],
    spelled: [`a file name that the masters' sources write as ${spelled}`, 'Write it the same way in it'],
    'no master': ['and no master is read from that UFO', 'Put the layer in the UFO of a master and name that one,'],
  }[why];
  return {
    file, problem: `the source ${name ? `${name} ` : ''}names ${called} of ${ufo}, ${is}, so its drawings are not in the font. ${mend} and open the font again`,
    ...(now === undefined ? { fix: 'A save keeps the source as text.' } : { fix: `The next save names the layer ${now} in it, as the layer is called now.`, altered: /** @type {const} */ (true) }),
    places: [{ kind: 'left-out', file, at, was: layer, ...(now === undefined ? {} : { used: now }) }],
  };
}

/**
 * The line about a background layer whose contents.plist cannot be read (#1020). Its drawings were never read, and its files stay as they are.
 * @param {string} file the contents.plist @param {string} name the layer's @param {string} why @param {boolean} [inPart] whether the rest of it can be read
 * @returns {import('./openingReport.js').OpeningProblem}
 */
export const unreadBackground = (file, name, why, inPart = false) => ({
  file, problem: `of the background layer ${name} ${inPart ? 'cannot be read in part' : 'cannot be read'}: ${why}. The font is whole without it, but other programs can miss ${inPart ? 'drawings of that layer' : 'that layer\'s drawings'}. Mend the file`,
  fix: 'A save keeps the layer\'s files as they are.', places: [{ kind: 'left-out', file, at: [] }],
});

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
