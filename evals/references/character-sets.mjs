// Offline character and glyph inventory of the approved releases (#834).
// See docs/design/ornamental-numerals.md, "Full character sets". No project or answer keys.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digestOf } from '../../src/core/digest.js';

const read = file => readFile(new URL(file, import.meta.url));
const ledgerPin = 'sha256:489dbf6770d305558b2bf8a3b25646dc0a8a3ac823d56d99c70ffb82f5ebee24';
const capturePin = 'sha256:c063b9eb5abb5d93b1f208f6b05e171a9e00769122f969a99b7d8a6ef11906d2';
const mappingPin = 'sha256:07e374e324ea4bcd5686375cd8536d39db5900fb531089ae34ce47bb0d3b167a';
const inventoryPin = 'sha256:c2a8fa039aaa79d6ed9a67cfadc395a695d28ada8d7bbc44b334471cd47a3d83';
const header = { generatedBy: 'character-sets.mjs', schema: 'character-sets/1', ledgerPin, capturePin, mappingPin };

// Permissions apply to the exact reviewed ledger. Validate the entire list before any font read.
async function approvals(ledger, captures) {
  assert.equal(await digestOf(ledger), ledgerPin, 'source permissions need review');
  assert.equal(await digestOf(captures), capturePin, 'capture pins changed');
  const pins = JSON.parse(captures);
  const rows = ledger.toString().trim().split('\n').slice(1);
  assert.equal(rows.length, Object.keys(pins).length);
  for (const [id, pin] of Object.entries(pins)) {
    assert.match(id, /^F[0-9]{3}$/);
    const row = rows.find(s => s.startsWith(id + ',' + pin.family + ','));
    assert.ok(row?.includes(',' + pin.fileDigest.slice(7) + ',') && row.includes(',yes,yes,yes,specimen graphics only,'), id);
  }
  return pins;
}

const scalar = n => Number.isInteger(n) && n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff);
const label = n => 'U+' + n.toString(16).toUpperCase().padStart(4, '0');

// A run begins with one code point, followed by the successive GIDs at contiguous code points.
export function expand({ count, runs, empty }) {
  assert.ok(Number.isInteger(count) && count > 0 && count <= 65535, 'invalid glyph count');
  const pairs = [];
  for (const [start, ...ids] of runs) {
    assert.ok(ids.length && scalar(start) && start > (pairs.at(-1)?.[0] ?? -1), 'invalid or overlapping run');
    for (const [i, id] of ids.entries()) {
      assert.ok(scalar(start + i), 'invalid scalar');
      assert.ok(Number.isInteger(id) && id > 0 && id < count, 'invalid nominal GID');
      pairs.push([start + i, id]);
    }
  }
  assert.ok(empty.every((g, i) => Number.isInteger(g) && g >= 0 && g < count && g > (empty[i - 1] ?? -1)), 'invalid empty GID');
  return { count, pairs };
}

async function check(sources, pins) {
  assert.deepEqual(Object.keys(sources), Object.keys(pins));
  const mappings = {};
  for (const [id, data] of Object.entries(sources)) {
    const { count, pairs } = mappings[id] = expand(data);
    assert.equal(count, pins[id].glyphCount, id);
    const glyphs = new Map(pairs);
    assert.deepEqual(Array.from('0123456789', d => glyphs.get(d.codePointAt(0))), pins[id].glyphIds, 'digit drift in ' + id);
  }
  // Independent fontTools transcription, including every alias.
  assert.equal(await digestOf(Buffer.from(JSON.stringify(mappings))), mappingPin, 'nominal mappings differ');
  return mappings;
}

export async function rebuild(readFont, ledger = read('numeral-sources.csv')) {
  const pins = await approvals(await ledger, await read('numeral-captures.json'));
  const hb = await import('harfbuzzjs');
  const sources = {};
  for (const [id, pin] of Object.entries(pins)) {
    const bytes = new Uint8Array(await readFont(id));
    assert.equal(await digestOf(bytes), pin.fileDigest, 'wrong release for ' + id);
    const face = new hb.Face(new hb.Blob(bytes), 0);
    const maxp = face.referenceTable('maxp');
    const count = (maxp[4] << 8) | maxp[5];
    const axes = Object.fromEntries(Object.entries(face.getAxisInfos()).map(([tag, a]) => [tag, a.default]));
    assert.deepEqual(axes, pin.axes, id);
    const font = new hb.Font(face);
    const runs = [], empty = [];
    for (const cp of face.collectUnicodes()) {
      const last = runs.at(-1);
      if (!last || cp !== last[0] + last.length - 1) runs.push([cp]);
      runs.at(-1).push(font.nominalGlyph(cp));
    }
    for (let gid = 0; gid < count; gid++) if (!font.glyphToPath(gid)) empty.push(gid);
    sources[id] = { count, runs, empty };
  }
  await check(sources, pins);
  const lines = Object.entries(sources).map(([id, data]) => {
    // Keep a source on one logical record but wrap long lists between runs.
    const json = JSON.stringify(data).replace(/(\[[0-9,]+\],){32}/g, chunk => chunk + '\n    ');
    return '  "' + id + '":' + json;
  });
  return '{"header":' + JSON.stringify(header) + ',"sources":{\n' + lines.join(',\n') + '\n}}\n';
}

export async function openInventory(bytes = read('character-sets.json')) {
  const pins = await approvals(await read('numeral-sources.csv'), await read('numeral-captures.json'));
  const raw = await bytes;
  assert.equal(await digestOf(raw), inventoryPin, 'inventory changed');
  const { header: recorded, sources } = JSON.parse(raw);
  assert.deepEqual(recorded, header);
  const mappings = await check(sources, pins);
  const index = new Map();
  for (const [source, { count, pairs }] of Object.entries(mappings)) {
    const { family, release, axes, fileDigest } = pins[source];
    const aliases = Array.from({ length: count }, () => []);
    for (const [cp, gid] of pairs) aliases[gid].push(label(cp));
    const empty = new Set(sources[source].empty);
    const glyph = gid => {
      assert.ok(Number.isInteger(gid) && gid >= 0 && gid < count, 'GID out of range');
      return { source, family, release, axes, fileDigest, gid, characters: aliases[gid],
        kind: !gid ? 'reserved' : aliases[gid].length ? 'nominal' : 'unmapped', empty: empty.has(gid) };
    };
    index.set(source, { glyph, byChar: new Map(pairs), count });
  }
  return index;
}

export function lookup(index, value) {
  assert.equal(typeof value, 'string', 'give one Unicode scalar or U+XXXX');
  const cp = /^U\+[0-9a-f]{4,6}$/i.test(value) ? parseInt(value.slice(2), 16)
    : Array.from(value).length === 1 ? value.codePointAt(0) : null;
  assert.ok(scalar(cp), 'give one Unicode scalar or U+XXXX');
  const hits = [];
  for (const { byChar, glyph } of index.values()) if (byChar.has(cp)) hits.push(glyph(byChar.get(cp)));
  return { character: label(cp), hits };
}

async function main(args) {
  const [action, value, gid] = args;
  if (action === 'rebuild' && value && args.length === 2) {
    return process.stdout.write(await rebuild(id => readFile(join(value, id + '.ttf'))));
  }
  const index = await openInventory();
  if (action === 'find' && args.length === 2) return console.log(JSON.stringify(lookup(index, value)));
  if (action === 'glyph' && args.length === 3 && /^[0-9]+$/.test(gid)) {
    assert.ok(index.has(value), 'unknown source');
    return console.log(JSON.stringify(index.get(value).glyph(Number(gid))));
  }
  if (action === 'unmapped' && args.length === 2) {
    assert.ok(index.has(value), 'unknown source');
    const { count, glyph } = index.get(value);
    const ids = Array.from({ length: count }, (_, id) => id).filter(id => glyph(id).kind === 'unmapped');
    return console.log(JSON.stringify({ source: value, ids }));
  }
  throw Error('expected find CHARACTER, glyph SOURCE GID, unmapped SOURCE or rebuild FONT_CACHE');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(err => { console.error(err.message); process.exitCode = 1; });
}
