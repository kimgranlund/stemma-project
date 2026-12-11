// Build OTF or TTF files from a designspace on disk, for checking by hand:
//   node scripts/export-fonts.mjs path/to/Font.designspace --format ttf --out /tmp/fonts [--only Bold] [--keep-overlaps]
// Then: python3 scripts/check-fonts.py /tmp/fonts
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { readSources } from '../src/store/ufo.js';
import { compileFonts } from '../src/export/compile.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i < 0 ? dflt : args[i + 1]; };
const ds = args.find((a) => a.endsWith('.designspace'));
if (!ds) { console.error('usage: node scripts/export-fonts.mjs Font.designspace --format otf|ttf --out DIR [--only STYLE] [--keep-overlaps]'); process.exit(2); }

async function readDir(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readDir(join(dir, e.name), p)));
    else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return out;
}

const tree = new Map((await readDir(dirname(ds))).map(([p, d]) => [`src/${p}`, d]));
const { font } = readSources(tree, `src/${basename(ds)}`);
const out = opt('out', '.');
await mkdir(out, { recursive: true });
const r = await compileFonts(font, { format: opt('format', 'otf'), tree, srcDir: 'src', only: opt('only', null), keepOverlaps: args.includes('--keep-overlaps') });
for (const f of r.fonts) { await writeFile(join(out, f.fileName), f.bytes); console.log(`${f.fileName}  ${f.bytes.length} bytes, ${f.glyphs} glyphs, ${f.kernPairs} kerning pairs`); }
for (const f of r.failed) console.log(`not built: ${f.font}: ${f.reason}`);
for (const n of r.notes) console.log(`note: ${n}`);
