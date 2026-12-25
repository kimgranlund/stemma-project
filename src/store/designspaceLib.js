// What the libs of a designspace hold that another type belongs to (#966): the font info of its variable fonts, in the
// <lib> of the file and of each <variable-font>, and the list of glyphs that no export has. The export reads both from the
// file's own text (src/export/variable.js, src/export/sources.js) and a save writes that text back, so the open changes
// nothing here: it says what the export cannot use.
//
// Exports: designspaceLibProblems.

import { UnreadNumber, fromElement } from '../formats/plist.js';
import { elements, firstElement } from '../formats/xml.js';
import { wayTo } from './designspaceNumbers.js';
import { INFO_TYPES, DICT, LIST } from './fontInfoTypes.js';
import { isDict, placeOfWrong, rightTypes, saidOfWrong } from './plistTypes.js';
import { soundEntries } from './unreadable.js';

const INFO = 'public.fontInfo', SKIPPED = 'public.skipExportGlyphs';

/**
 * The lines about them, one for each lib with such an entry.
 * @param {string} file the designspace @param {any} root its element @returns {import('./openingReport.js').OpeningProblem[]}
 */
export function designspaceLibProblems(file, root) {
  const own = elements(firstElement(root, 'variable-fonts') ?? { children: [] }, 'variable-font');
  const libs = [{ of: root, whose: 'its lib' }, ...own.map((of, i) => ({ of, whose: `the lib of the variable font ${of.attrs.name ?? i + 1}` }))];
  return libs.flatMap(({ of, whose }) => {
    const el = firstElement(of, 'lib'), dict = el && firstElement(el, 'dict');
    const lib = dict ? readable(dict) : null;
    if (!lib) return [];
    /** @type {import('./plistTypes.js').WrongType[]} */
    const wrong = [];
    rightTypes(lib, (key) => (key === INFO ? DICT : key === SKIPPED && of === root ? LIST : undefined), wrong);
    if (isDict(lib[INFO])) soundEntries(rightTypes(lib[INFO], (key) => INFO_TYPES.get(key), wrong, [INFO]), (key, said, was) => wrong.push({ at: [INFO, key], value: new UnreadNumber(was, 'real', said), wanted: 'a number a font can hold' }));
    if (!wrong.length) return [];
    const one = wrong.length === 1, { text, more } = saidOfWrong(wrong);
    return [{
      file, problem: `has ${one ? 'an entry' : `${wrong.length} entries`} in ${whose} that an export cannot use: ${text}. Mend the file and open the font again`, ...(more ? { more } : {}),
      fix: 'A save keeps it as the file has it.', places: wrong.map((w) => placeOfWrong(file, w, wayTo(root, el))),
    }];
  });
}

/** A lib that cannot be read at all is said by the export that reads it. @param {any} dict */
function readable(dict) {
  try { return fromElement(dict, { keepText: true }); } catch { return null; }
}
