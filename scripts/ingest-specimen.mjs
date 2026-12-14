// Ingest a specimen page and write its record, specimen-record/1 (docs/design/specimen-ingestion.md):
//
//   node scripts/ingest-specimen.mjs page.png record.json [--source source.json] [--id fab-figures] [--compact]
//
// --source names a JSON file with the record's source (url, title, designer, captured, how,
// licence, note). --compact keeps each glyph's id, panel, line and box and drops its parts and
// measures, for a record kept in the repository (evals/references/). The record holds no pixels.
import { readFileSync, writeFileSync } from 'node:fs';
import { decodeImage, ingestSpecimen } from '../src/reference/index.js';

const args = process.argv.slice(2);
const flag = (/** @type {string} */ name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const compact = args.includes('--compact');
if (compact) args.splice(args.indexOf('--compact'), 1);
const sourceFile = flag('--source');
const id = flag('--id') ?? 'specimen';
const [png, out] = args;
if (!png || !out) {
  console.error('usage: node scripts/ingest-specimen.mjs page.png record.json [--source source.json] [--id fab-figures] [--compact]');
  process.exit(2);
}
const source = sourceFile ? JSON.parse(readFileSync(sourceFile, 'utf8')) : { url: null, title: png, captured: new Date().toISOString().slice(0, 10), how: 'image file', licence: 'unknown', note: 'no source given' };
const rec = ingestSpecimen(await decodeImage(new Uint8Array(readFileSync(png))), { id, source });
if (compact) rec.glyphs = rec.glyphs.map((/** @type {any} */ g) => ({ id: g.id, panel: g.panel, line: g.line, box: g.box }));
// Arrays of numbers and of ids on one line each, so the file reads and diffs by glyph.
const text = JSON.stringify(rec, null, 1).replace(/\[\s*((?:-?[\d.]+|"[^"\n]*"|null)(?:,\s*(?:-?[\d.]+|"[^"\n]*"|null))*)\s*\]/g, (_, body) => `[${body.replace(/,\s*/g, ', ')}]`);
writeFileSync(out, `${text}\n`);
console.log(`${out}: ${rec.panels.length} panels, ${rec.glyphs.length} glyphs, ${rec.traits.length} traits, ${rec.scores.length} scores`);
