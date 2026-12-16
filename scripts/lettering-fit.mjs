// Run `system fit` on Kim's lettering pieces (#386, docs/design/lettering-seeds.md): the Create capitals and the Happy lowercase, drawn from the recipe set in test/fixtures/lettering/create-happy.json, against the copies in test/fixtures/lettering/pieces.json.
// The images are not in the repo: give the folder that holds them, and each one's sha256 is checked
// first. Each piece is fitted with its pen pooled from the copies and with the pen pieces.json gives
// (its source is printed with it). Each piece is fitted twice more on a derived image
// where each copy keeps only its own ink (the largest connected run of its colour in its box), set
// side by side, so a neighbour's ink inside a box is not read as the letter's. Prints one JSON record per run; changes nothing.
//
//   node scripts/lettering-fit.mjs --images /path/to/folder [--piece create|happy] [--out runs.json]
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { decodePNG, encodeRGBPNG } from '../src/reference/png.js';
import { toGrey, otsu } from '../src/reference/bitmap.js';

const PIECES = JSON.parse(readFileSync(new URL('../test/fixtures/lettering/pieces.json', import.meta.url), 'utf8')).pieces;
const RECIPES = JSON.parse(readFileSync(new URL('../test/fixtures/lettering/create-happy.json', import.meta.url), 'utf8'));

const args = process.argv.slice(2);
const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const dir = opt('--images');
if (!dir) { console.error('lettering-fit: give the folder that holds the images, --images /path/to/folder'); process.exit(2); }
const only = opt('--piece');
if (only && !PIECES[only]) { console.error(`lettering-fit: no piece ${only}; pieces: ${Object.keys(PIECES).join(', ')}`); process.exit(2); }

/** The image's bytes, checked against the hash pieces.json gives. @param {any} p @returns {Buffer} */
function load(p) {
  const path = join(dir, p.file);
  if (!existsSync(path)) { console.error(`lettering-fit: ${p.file} is not in ${dir}; it is the image Kim shared for this piece (pieces.json)`); process.exit(1); }
  const bytes = readFileSync(path);
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== p.sha256) { console.error(`lettering-fit: ${p.file} has sha256 ${got}, pieces.json expects ${p.sha256}; a re-saved or resized copy reads differently, so the boxes would not fit it`); process.exit(1); }
  return bytes;
}

/**
 * A derived image: each copy's box with only its own ink kept, as black on white, set side by side
 * 10 pixels apart, and the boxes it puts them in. A copy's own ink is the largest connected run of
 * its colour inside its box, so a neighbour of another colour is dropped, and so is a stroke of the
 * same colour that only reaches into the box (the tail of make's m in me's). Also, per colour, the
 * share of that colour's ink in the boxes that the reader's own threshold (Otsu on Rec. 709 grey, as
 * src/reference/bitmap.js reads every image) takes as ink: the check on light colours such as gold.
 * Only pixels within p.near of the colour count, so dry-brush streaks paler than that are left out of it.
 * @param {import("../src/reference/png.js").RGBAImage} img @param {any} p
 */
async function isolate(img, p) {
  const { width: W, rgba: data } = img;
  const { grey } = toGrey(img), threshold = otsu(grey);
  // Within p.near of its colour (RGB, Euclidean), a pixel is that colour's ink.
  const near = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number[]} */ want) => { const i = (y * W + x) * 4; return Math.hypot(data[i] - want[0], data[i + 1] - want[1], data[i + 2] - want[2]) < p.near; };
  const copies = Object.entries(p.letters).flatMap(([g, list]) => /** @type {any[]} */ (list).map((c) => ({ g, ...c })));
  const gap = 10, outH = Math.max(...copies.map((c) => c.box[3] - c.box[1])) + 2 * gap;
  const outW = copies.reduce((w, c) => w + c.box[2] - c.box[0] + gap, gap);
  const out = new Uint8Array(outW * outH * 3).fill(255);
  /** @type {Record<string, number[][]>} */
  const letters = {};
  /** @type {Record<string, { ink: number, read: number }>} */
  const seen = {};
  let ox = gap;
  for (const c of copies) {
    const [x0, y0, x1, y1] = c.box, want = p.colours[c.colour], bw = x1 - x0, bh = y1 - y0;
    const mark = new Int32Array(bw * bh);
    /** @type {number[][]} */
    const runs = [];
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      if (mark[y * bw + x] || !near(x + x0, y + y0, want)) continue;
      const run = [], stack = [y * bw + x];
      mark[y * bw + x] = runs.length + 1;
      while (stack.length) {
        const k = /** @type {number} */ (stack.pop()), kx = k % bw, ky = (k - kx) / bw;
        run.push(k);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = kx + dx, ny = ky + dy;
          if (nx < 0 || ny < 0 || nx >= bw || ny >= bh || mark[ny * bw + nx] || !near(nx + x0, ny + y0, want)) continue;
          mark[ny * bw + nx] = runs.length + 1; stack.push(ny * bw + nx);
        }
      }
      runs.push(run);
    }
    const own = runs.reduce((a, b) => (b.length > a.length ? b : a), /** @type {number[]} */ ([]));
    const s = (seen[c.colour] ??= { ink: 0, read: 0 });
    for (const k of own) {
      const x = k % bw, y = (k - x) / bw;
      s.ink++; if (grey[(y + y0) * W + x + x0] < threshold) s.read++;
      const o = ((y + gap) * outW + (x + ox)) * 3;
      out[o] = out[o + 1] = out[o + 2] = 0;
    }
    (letters[c.g] ??= []).push([ox - 2, gap - 2, ox + bw + 2, gap + bh + 2]);
    ox += bw + gap;
  }
  const inkRead = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, Math.round((1000 * v.read) / Math.max(1, v.ink)) / 1000]));
  return { bytes: await encodeRGBPNG(outW, outH, out), width: outW, height: outH, letters, threshold, inkRead };
}

/** A session with the recipe set drawn, and the shelf its images go on. */
async function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  for (const kase of ['upper', 'lower']) {
    const a = { case: kase, values: RECIPES.values, ...(RECIPES.names[kase] ? { names: RECIPES.names[kase] } : {}) };
    await run(`edit ${JSON.stringify([{ op: 'setSystem', args: a }])}`);
  }
  await run(`edit ${JSON.stringify([{ op: 'setSystem', args: { letters: RECIPES.letters } }])}`);
  for (const g of Object.keys(RECIPES.letters)) await run(`draw ${g} --replace`);
  return { run, shelf };
}

const records = [];
for (const [name, p] of Object.entries(PIECES)) {
  if (only && only !== name) continue;
  const bytes = load(p);
  const { run, shelf } = await setup();
  /** @param {Uint8Array} b @param {number} w @param {number} h @param {string} file */
  const attach = async (b, w, h, file) => { const att = await makeAttachment({ bytes: b, width: w, height: h, name: file }); shelf.keep(att); return `sha256:${att.hash}`; };
  const image = await attach(new Uint8Array(bytes), p.size[0], p.size[1], p.file);
  const boxes = Object.fromEntries(Object.entries(p.letters).map(([g, list]) => [g, /** @type {any[]} */ (list).map((c) => c.box)]));
  /** @type {{ label: string, image: string, letters: Record<string, number[][]>, extra?: any }[]} */
  const variants = [{ label: 'as drawn', image, letters: boxes }];
  {
    const iso = await isolate(await decodePNG(new Uint8Array(bytes)), p);
    variants.push({ label: 'each copy isolated', image: await attach(iso.bytes, iso.width, iso.height, `${name}-isolated.png`), letters: iso.letters, extra: { threshold: iso.threshold, inkRead: iso.inkRead } });
  }
  for (const v of variants) {
    for (const pen of [null, p.pen]) {
      const piece = { image: v.image, letters: v.letters, ...(pen ? { pen: pen.pixels } : {}) };
      const t0 = Date.now();
      let r;
      try { r = await run(`system fit --case ${p.case} --piece '${JSON.stringify(piece)}'`); } catch (err) { r = { failed: /** @type {Error} */ (err).message }; }
      const rec = {
        piece: name, image: v.label, pen: pen ? { pixels: pen.pixels, given: pen.source } : { pooled: r.pen?.pixels ?? null, from: r.pen?.from ?? null },
        ...(v.extra ? { isolation: v.extra } : {}), seconds: Math.round((Date.now() - t0) / 100) / 10,
        ...(r.failed ? { failed: r.failed } : { slant: r.slant, values: r.values, miss: r.error, heldOut: r.heldOut, verdict: r.verdict, overlap: r.overlap, line: r.line, ...(r.structureDiffers ? { structureDiffers: r.structureDiffers } : {}), ...(r.readings ? { readings: r.readings } : {}), ...(r.skipped ? { skipped: r.skipped } : {}) }),
      };
      records.push(rec);
      console.log(JSON.stringify(rec));
    }
  }
}
const out = opt('--out');
if (out) writeFileSync(out, JSON.stringify(records, null, 1) + '\n');
