// A .glyphspackage folder <-> the same data as one .glyphs file.
//
//   Name.glyphspackage/
//     fontinfo.plist     the font, without glyphs (and without DisplayStrings)
//     order.plist        the glyph order, a list of names (optional)
//     UIState.plist      { displayStrings = (...); } (optional)
//     glyphs/*.glyph     one glyph each
//
// Reading follows glyphsLib 6.17.2 parser.py load_glyphspackage (checked on 11
// December 2026): every glyphs/*.glyph is read, glyphs in order.plist come in that
// order and the rest after them sorted by name; displayStrings becomes
// DisplayStrings. Writing follows the files Glyphs 3 writes (glyphsLib's test
// packages): the glyph's file is its name with a _ after each capital letter, as in
// UFO (A_.glyph, A_dieresis.glyph). Glyphs reads every *.glyph whatever its name.

import { parseOpenStep, writeOpenStep } from './openstep.js';
import { basename, dirname, join, toText } from '../../formats/filePaths.js';
import { glyphFileName } from '../glif.js';
import { passFault, readOf } from '../fileFaults.js';

/**
 * Where a package is in a tree of paths: the folder that holds fontinfo.plist and
 * glyphs/*.glyph ('' when the package itself was picked). null when there is none;
 * throws when there are two.
 */
export function findPackage(paths) {
  const set = new Set(paths);
  const roots = new Set();
  for (const p of paths) {
    if (!p.endsWith('.glyph') || basename(dirname(p)) !== 'glyphs') continue;
    const root = dirname(dirname(p));
    if (set.has(join(root, 'fontinfo.plist'))) roots.add(root);
  }
  if (roots.size > 1) throw new Error(`There are ${roots.size} .glyphspackage folders here (${[...roots].map((r) => r || '.').join(', ')}). Open one at a time.`);
  return roots.size ? [...roots][0] : null;
}

/**
 * A package (tree: Map of path -> bytes or text, root from findPackage) -> parsed .glyphs data.
 * @param {Map<string, any>} tree @param {string | null} [root] @param {import('../fileFaults.js').FileFaults} [faults] goes on past a file that cannot be read, which it gets
 * @returns {any}
 */
export function readPackage(tree, root = findPackage([...tree.keys()]), faults) {
  if (root == null) throw new Error('No .glyphspackage here: it needs fontinfo.plist and a glyphs folder of .glyph files.');
  const read = (/** @type {string} */ p, of = (/** @type {any} */ v) => v) => { const at = join(root, p), d = tree.get(at); return readOf(at, () => of(d == null ? null : parseOpenStep(toText(d))), faults); };
  const doc = read('fontinfo.plist', (v) => { if (!v || typeof v !== 'object') throw new Error(`${root || 'The package'}: fontinfo.plist is not a Glyphs font.`); return v; }) ?? {};
  const at = read('order.plist', (order) => new Map((order ?? []).map((/** @type {any} */ name, /** @type {number} */ i) => [String(name), i]))) ?? new Map();
  const ui = read('UIState.plist');
  if (ui && typeof ui === 'object') {
    if (ui.displayStrings && !ui.DisplayStrings) { ui.DisplayStrings = ui.displayStrings; delete ui.displayStrings; }
    Object.assign(doc, ui);
  }
  const glyphs = [];
  const prefix = join(root, 'glyphs') + '/';
  for (const [p, data] of tree) {
    if (!p.startsWith(prefix) || !p.endsWith('.glyph') || p.slice(prefix.length).includes('/')) continue;
    const g = readOf(p, () => parseOpenStep(toText(data)), faults);
    if (g && typeof g === 'object' && g.glyphname != null) glyphs.push(g);
    else passFault(p, new Error(`${p} is not a Glyphs glyph.`), faults);
  }
  const key = (g) => (at.has(String(g.glyphname)) ? [0, at.get(String(g.glyphname)), ''] : [1, 0, String(g.glyphname)]);
  glyphs.sort((a, b) => { const x = key(a), y = key(b); return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0); });
  doc.glyphs = glyphs;
  return doc;
}

/**
 * Glyphs 3 data (as writeGlyphs.js builds it) -> the files of Name.glyphspackage,
 * as a Map of path (inside the package) -> text.
 */
export function writePackage(doc) {
  const { glyphs = [], DisplayStrings, ...info } = doc;
  const files = new Map();
  files.set('fontinfo.plist', writeOpenStep(info));
  files.set('order.plist', writeOpenStep(glyphs.map((g) => String(g.glyphname))));
  if (DisplayStrings?.length) files.set('UIState.plist', writeOpenStep({ displayStrings: DisplayStrings }));
  const taken = new Set();
  for (const g of glyphs) files.set(`glyphs/${glyphFileName(String(g.glyphname), taken, '.glyph')}`, writeOpenStep(g));
  return files;
}
