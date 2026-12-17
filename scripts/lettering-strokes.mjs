// Run `reference strokes` on Kim's five lettering pieces (#339, docs/design/glyph-creation.md) and count what `check` finds
// in the outline addStroke draws: zero handles, handles past their triangle, missing extremes and outlines that run clockwise,
// in the Light master and, under `bold`, the Bold one. Each whole image is calibrated
// to a cap height of 4000 units in the Light master, read with the cap each piece is measured with (round on Create, Idea and
// Happy, butt on Dreams and Ribbon; --caps round for all round), drawn one addStroke per stroke, then addExtremes, as
// `reference strokes` applies it. The images are not in the repo: give the folder that holds them, and each one's sha256 is
// checked first. Prints one JSON record per piece; changes nothing.
//
//   node scripts/lettering-strokes.mjs --images /path/to/folder [--piece ribbon] [--caps round] [--strokes out.json] [--at]
//
// --strokes writes the strokes read (the addStroke arguments), so a change to the outliner can be measured without reading
// the images again; --at lists, per finding, the stroke (0-based, in reading order) it is on.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { checkGlyph } from '../src/core/checks.js';

/** The five pieces Kim shared for #339: the file, its sha256 and pixel size, and the cap each is measured with. */
export const PIECES = {
  create: { file: 'create-something-new-every-day.png', sha256: '1652e17862a5b3b99fc8a4e309776372062a3e225810cfd2d990fdc14890d8ea', size: [405, 338], cap: 'round' },
  idea: { file: 'such-a-great-idea.png', sha256: '2711757e41e57934116e712b8916cab07f9e422b377bd3cfcf587517fcc1f01a', size: [740, 740], cap: 'round' },
  happy: { file: 'you-make-me-happy.png', sha256: 'd18d420b772b9879c06d9a54c215f0c0f816355110255d87b3cad642b4611c76', size: [660, 531], cap: 'round' },
  dreams: { file: 'dont-die-with-dreams-inside.png', sha256: 'b459cff514653c79e23964e55e803d9c196945f57ff88edfd3f94a25841fe6a8', size: [600, 598], cap: 'butt' },
  ribbon: { file: 'ribbons-in-red-blue-and-white.png', sha256: 'be031a4891e5890a6356d96ff46b16cd8126ba1f0565eb189f1fe1a839656d30', size: [562, 900], cap: 'butt' },
};
const CODES = ['zeroHandle', 'handleTriangle', 'missingExtremum', 'wrongDirection'];

const args = process.argv.slice(2);
const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const dir = opt('--images');
if (!dir) { console.error('lettering-strokes: give the folder that holds the images, --images /path/to/folder'); process.exit(2); }
const only = opt('--piece');
if (only && !(only in PIECES)) { console.error(`lettering-strokes: no piece ${only}; pieces: ${Object.keys(PIECES).join(', ')}`); process.exit(2); }
const caps = opt('--caps');
if (caps && !['round', 'butt', 'square'].includes(caps)) { console.error(`lettering-strokes: --caps is round, butt or square, not ${caps}`); process.exit(2); }

/** The image's bytes, checked against its hash. @param {{ file: string, sha256: string }} p @returns {Buffer} */
function load(p) {
  const path = join(/** @type {string} */ (dir), p.file);
  if (!existsSync(path)) { console.error(`lettering-strokes: ${p.file} is not in ${dir}; it is the image Kim shared for this piece (#339)`); process.exit(1); }
  const bytes = readFileSync(path);
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== p.sha256) { console.error(`lettering-strokes: ${p.file} has sha256 ${got}, expected ${p.sha256}; a re-saved or resized copy reads differently`); process.exit(1); }
  return bytes;
}

/** @type {Record<string, any[]>} */
const dump = {};
for (const [name, p] of Object.entries(PIECES)) {
  if (only && only !== name) continue;
  const bytes = load(p);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes: new Uint8Array(bytes), width: p.size[0], height: p.size[1], name: p.file });
  shelf.keep(att);
  const cap = caps ?? p.cap;
  await runCommand(session, `reference ${JSON.stringify({ action: 'calibrate', image: att.ref, glyph: 'g', height: 4000, left: 0 })}`);
  const read = /** @type {any} */ (await runCommand(session, `reference ${JSON.stringify({ action: 'strokes', glyph: 'g', cap, apply: false })}`));
  dump[name] = read.strokes;
  // As reference strokes applies them: one addStroke per stroke, then addExtremes.
  session.tools.edit([...read.strokes.map((/** @type {any} */ st) => ({ op: 'addStroke', glyph: 'g', args: st })), { op: 'addExtremes', glyph: 'g', args: {} }], { why: 'Draw the piece from its strokes' });
  const layer = session.font.glyphs.g.layers['m-light'];
  // A closed stroke draws two paths, an open one one: each path's stroke, in reading order.
  const strokeOf = read.strokes.flatMap((/** @type {any} */ st, /** @type {number} */ k) => (st.closed ? [k, k] : [k]));
  const pathOf = new Map(layer.paths.flatMap((/** @type {any} */ path, /** @type {number} */ k) => path.points.map((/** @type {any} */ q) => [q.id, strokeOf[k]])));
  const all = checkGlyph(session.font.glyphs.g);
  const found = all.filter((w) => w.master === 'm-light');
  /** @param {any[]} list @returns {Record<string, number>} */
  const countOf = (list) => Object.fromEntries(CODES.map((c) => [c, list.filter((w) => w.code === c).length]));
  const counts = countOf(found);
  // The Bold master's counts, and whether any master's points differ (Fable's plan review for #464, note 7).
  const bold = { ...countOf(all.filter((w) => w.master === 'm-bold')), incompatible: all.filter((w) => w.code === 'incompatible').length };
  const rec = {
    piece: name, cap, strokes: read.strokes.length, points: layer.paths.reduce((s, /** @type {any} */ path) => s + path.points.length, 0), ...counts, bold,
    ...(args.includes('--at') ? { at: Object.fromEntries(CODES.map((c) => [c, found.filter((w) => w.code === c).map((w) => pathOf.get(w.ids?.[0]))])) } : {}),
  };
  console.log(JSON.stringify(rec));
}
const out = opt('--strokes');
if (out) writeFileSync(out, JSON.stringify(dump) + '\n');
