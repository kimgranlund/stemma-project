// Files built from a saved project for the person: the .stemma.zip, the UFO zip, a .glyphs file or
// package, OpenType fonts with a receipt for each, and a sample compared against a build's bytes.
// Split from store.js; each function reads one project folder of the store, never the session.

import { createMemoryFS } from './fs.js';
import { loadProject, exportTree, findProjectRoot } from './project.js';
import { refuseBadNumbers } from './unreadable.js';
import { countOriginals, isOriginals } from './originals.js';
import { zipTree } from './zip.js';
import { join, dirname, toText } from '../formats/filePaths.js';
import { drawOutSmart } from '../core/smart.js';
import { writeGlif, glyphSourceMaster } from './glif.js';
import { writeGlyphs } from './glyphsApp/writeGlyphs.js';
import { writePackage } from './glyphsApp/package.js';
import { compileFonts } from '../export/compile.js';
import { compileVariable } from '../export/variable.js';
import { variableFontPlan, compileVariableFonts } from '../export/variableFonts.js';
import { compareSample } from '../export/proof.js';
import { digestOf } from '../core/digest.js';
import { exportTargets } from '../export/sources.js';
import { derivedTargets } from '../export/derive.js';
import { defaultMasterOf } from '../core/model.js';

/** A receipt for each built font: its file name, the SHA-256 of its exact bytes and the target it came from. */
async function buildsOf(fonts, format) {
  return Promise.all(fonts.map(async (f) => ({ fileName: f.fileName, digest: await digestOf(f.bytes), targetId: f.target?.id ?? null, styleName: f.target?.styleName ?? null, format, ...(f.hinted ? { hinted: true } : {}), bytes: f.bytes })));
}

/**
 * The project as a .stemma.zip (cache/ left out). notes says so when it holds originals: whoever gets it can read them.
 * @param {any} fs the project's folder in the store
 * @param {string} projectId
 */
export async function zipProject(fs, projectId) {
  const tree = await exportTree(fs);
  const root = findProjectRoot([...tree.keys()]);
  const n = countOriginals(tree.keys());
  const notes = n ? [`This zip holds ${n} file${n === 1 ? '' : 's'} in originals/, as ${n === 1 ? 'it was' : 'they were'} before Stemma saved over ${n === 1 ? 'it' : 'them'}. Whoever gets the zip can read ${n === 1 ? 'it' : 'them'}.`] : [];
  return { bytes: await zipTree(tree), fileName: `${root ?? projectId}.zip`, notes };
}

/**
 * A file to hand to the person, built from the saved project:
 *   zip     the .stemma folder as a .stemma.zip (cache/ left out)
 *   ufo     the designspace and its UFOs only, as Family-ufo.zip, for fontmake and other UFO tools
 *   glyphs         a Glyphs 3 .glyphs file (src/store/glyphsApp/writeGlyphs.js)
 *   glyphspackage  the same as a Glyphs 3 package folder, Name.glyphspackage, in a zip
 * Returns { bytes, fileName, files }.
 * strict: for a CI run, refuse what is built from a font whose files hold a number that is none. A zip, and a UFO that is
 * not drawn on, are the files' own text, so they still have it as it was written.
 * @param {any} fs the project's folder in the store
 * @param {string} projectId
 * @param {{ format?: string, options?: { only?: string, masters?: boolean, keepOverlaps?: boolean, omitSkipped?: boolean, autohint?: boolean }, strict?: boolean }} req
 */
export async function buildExportFile(fs, projectId, { format = 'zip', options = {}, strict = false }) {
  if (format === 'zip') { const r = await zipProject(fs, projectId); return { ...r, files: null }; }
  const tree = await exportTree(fs);
  // The model is read from the same bytes, not from the file system a second time (issue #190).
  const saved = createMemoryFS([...tree]);
  const root = findProjectRoot([...tree.keys()]);
  const manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json'))));
  const dsPath = join(root, manifest.sources.designspace);
  const srcDir = dirname(dsPath);
  const name = (root ?? projectId).replace(/\.stemma$/, '');
  const read = async () => {
    const { font, report } = await loadProject(saved);
    return { font, check: () => { if (strict) refuseBadNumbers(format, report.problems, { some: format !== 'variable' && !!(options.only || options.masters) }); } };
  };
  if (format === 'ufo') {
    const out = new Map();
    for (const [p, d] of tree) if (p.startsWith(srcDir + '/') && !isOriginals(p)) out.set(join(`${name}-ufo`, p.slice(srcDir.length + 1)), d);
    // Smart placements are drawn out, as glyphsLib does, because no other UFO tool reads Stemma's smart keys.
    const { font, check } = await read();
    let drawnOut = 0;
    for (const m of font.masters) for (const g of Object.values(font.glyphs)) {
      const layer = g.layers[m.id];
      const flat = layer && drawOutSmart(font, layer);
      if (!flat || flat === layer) continue;
      out.set(join(`${name}-ufo`, m.ufo.dir, 'glyphs', m.ufo.contents[g.name]), writeGlif(g, flat, { isDefault: m.id === glyphSourceMaster(g, font.defaultMaster, font.masters.map((x) => x.id)) }));
      drawnOut++;
    }
    if (drawnOut) check(); // those files are written from the font
    const notes = drawnOut ? [`${drawnOut} glyph layer${drawnOut === 1 ? ' has' : 's have'} smart components drawn out into outlines, so fontmake and other UFO tools draw what Stemma shows.`] : [];
    return { bytes: await zipTree(out), fileName: `${name}-ufo.zip`, files: out.size, notes };
  }
  if (format === 'glyphs' || format === 'glyphspackage') {
    const { font, check } = await read();
    check();
    const { text, doc, notes } = writeGlyphs(font, tree, srcDir, { omitSkipped: !!options.omitSkipped, label: `export ${format}` });
    if (format === 'glyphs') return { bytes: new TextEncoder().encode(text), fileName: `${name}.glyphs`, files: null, notes };
    const out = new Map([...writePackage(doc)].map(([p, t]) => [join(`${name}.glyphspackage`, p), t]));
    return { bytes: await zipTree(out), fileName: `${name}.glyphspackage.zip`, files: out.size, notes };
  }
  if (format === 'otf' || format === 'ttf') {
    const { font, check } = await read();
    check();
    const r = await compileFonts(font, { format, tree, srcDir, only: options.only ?? null, masters: !!options.masters, keepOverlaps: !!options.keepOverlaps, omitSkipped: !!options.omitSkipped, autohint: !!options.autohint });
    if (!r.fonts.length) throw new Error(`export: no font was built. ${r.failed.map((f) => `${f.font}: ${f.reason}`).join(' ')}`);
    const notes = [...r.failed.map((f) => `Not built: ${f.font}: ${f.reason}`), ...r.notes];
    const fonts = r.fonts.map((f) => f.fileName);
    const builds = await buildsOf(r.fonts, format);
    if (r.fonts.length === 1) return { bytes: r.fonts[0].bytes, fileName: r.fonts[0].fileName, files: null, fonts, builds, failed: r.failed, notes };
    const out = new Map(r.fonts.map((f) => [join(`${name}-${format}`, f.fileName), f.bytes]));
    return { bytes: await zipTree(out), fileName: `${name}-${format}.zip`, files: out.size, fonts, builds, failed: r.failed, notes };
  }
  if (format === 'variable') {
    const { font, check } = await read();
    check();
    const plan = variableFontPlan(font);
    if (!plan.single) {
      // The designspace describes its variable fonts (<variable-fonts>, or one per discrete value): each is built (issue #236).
      const r = await compileVariableFonts(font, { tree, srcDir, omitSkipped: !!options.omitSkipped, only: options.only ?? null, plan });
      if (!r.fonts.length) throw new Error(`export variable: no font was built. ${r.failed.map((f) => `${f.font}: ${f.reason}`).join(' ')}`);
      const notes = [...r.failed.map((f) => `Not built: ${f.font}: ${f.reason}`), ...r.notes];
      const built = r.fonts.map((f) => {
        const m = font.masters.find((x) => x.id === f.defaultMaster);
        return { ...f, target: f.derived ? { kind: 'derived', id: `derived:${f.defaultMaster}`, styleName: f.styleName } : { kind: 'master', id: f.defaultMaster, styleName: m?.name ?? f.styleName } };
      });
      const builds = await buildsOf(built, 'variable');
      const fonts = built.map((f) => f.fileName);
      if (built.length === 1) return { bytes: built[0].bytes, fileName: built[0].fileName, files: null, fonts, builds, failed: r.failed, notes };
      const out = new Map(built.map((f) => [join(`${name}-variable`, f.fileName), f.bytes]));
      return { bytes: await zipTree(out), fileName: `${name}-variable.zip`, files: out.size, fonts, builds, failed: r.failed, notes };
    }
    const def = defaultMasterOf(font);
    // The variable italic, when the default master has a derived italic recipe (issue #85). It never
    // takes the upright down with it: a failure is a note, as a static font that is not built.
    let it = null, failed = [];
    try { it = await compileVariable(font, { tree, srcDir, omitSkipped: !!options.omitSkipped, italic: true }); }
    catch (err) { failed = [{ font: 'the variable italic', reason: err.message }]; }
    // Built after the italic, so its STAT links to an italic only when one was built.
    const r = await compileVariable(font, { tree, srcDir, omitSkipped: !!options.omitSkipped, linkItalic: !!it });
    // The upright last, so "the last build" (a bare sample compare) is the upright.
    const built = [
      ...(it ? [{ ...it.font, target: { kind: 'derived', id: `derived:${def.id}`, styleName: it.font.styleName } }] : []),
      { ...r.font, target: { kind: 'master', id: def.id, styleName: def.name } },
    ];
    const builds = await buildsOf(built, 'variable');
    const notes = [...failed.map((f) => `Not built: ${f.font}: ${f.reason}`), ...r.notes, ...(it ? it.notes.filter((n) => !r.notes.includes(n)).map((n) => `${it.font.fileName}: ${n}`) : [])];
    if (!it) return { bytes: r.font.bytes, fileName: r.font.fileName, files: null, fonts: [r.font.fileName], builds, failed, notes };
    const out = new Map(built.map((f) => [join(`${name}-variable`, f.fileName), f.bytes]));
    return { bytes: await zipTree(out), fileName: `${name}-variable.zip`, files: out.size, fonts: built.map((f) => f.fileName), builds, failed, notes };
  }
  throw new Error(`export: unknown format ${format}. Formats: zip, ufo, glyphs, glyphspackage, otf, ttf, variable`);
}

/**
 * A sample text in the saved source against the exact bytes of a built font
 * (src/export/proof.js). targetId is the master, instance or derived italic the build came
 * from; the default master when it is not given.
 * @param {any} fs the project's folder in the store
 * @param {{ text: string, bytes: Uint8Array, targetId?: string | null, active?: number | null }} req
 */
export async function compareSavedSample(fs, { text, bytes, targetId = null, active = null }) {
  const tree = await exportTree(fs);
  // The model is read from the same bytes, not from the file system a second time (issue #190).
  const saved = createMemoryFS([...tree]);
  const root = findProjectRoot([...tree.keys()]);
  const manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json'))));
  const srcDir = dirname(join(root, manifest.sources.designspace));
  const { font } = await loadProject(saved);
  const { targets: own } = exportTargets(font);
  const targets = [...own, ...derivedTargets(font, own).targets];
  let target = targets.find((t) => t.id === (targetId ?? defaultMasterOf(font).id));
  let note = null;
  // A build of a derived italic whose recipe was cleared or turned off since: its upright is the nearest source.
  const upright = !target && targetId?.startsWith('derived:') ? targets.find((t) => t.id === targetId.slice(8)) : null;
  if (upright) {
    target = upright;
    note = `This is a build of ${upright.styleName}'s derived italic, whose recipe is cleared or off now; the source side is ${upright.styleName} upright, without the recipe's swaps.`;
  }
  if (!target) throw new Error(`compare: no master or instance with the id ${targetId}. Fonts: ${targets.map((t) => `${t.styleName} (${t.id})`).join(', ')}`);
  const r = await compareSample({ font, tree, srcDir, target, text, bytes, active });
  return note ? { ...r, targetNote: note } : r;
}
