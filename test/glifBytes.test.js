// The byte .glif writer (src/store/glif.js, writeGlifBytes): the bytes are writeGlif's text as UTF-8,
// for every fixture glif and the sample font, and at each edge of its fast paths: whole numbers it
// writes digit by digit and the ones it hands to formatNumber (fractions, -0, 2^31, exponent form,
// NaN), and ids and names it copies byte by byte and the ones it hands to escapeAttr.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { readGlif, writeGlif, writeGlifBytes } from '../src/store/glif.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const utf8 = new TextEncoder();
/** writeGlifBytes gives exactly writeGlif's text, encoded. */
function same(glyph, layer, opts, what) {
  const want = utf8.encode(writeGlif(glyph, layer, opts));
  const got = writeGlifBytes(glyph, layer, opts);
  assert.deepEqual(Buffer.from(got).toString('utf8'), Buffer.from(want).toString('utf8'), what);
  assert.ok(Buffer.from(got).equals(Buffer.from(want)), `${what}: the same bytes`);
}

function glifs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...glifs(p));
    else if (name.endsWith('.glif')) out.push(p);
  }
  return out;
}

test('every fixture .glif and every sample layer writes the same bytes as writeGlif, source glif or not', () => {
  const files = glifs(new URL('./fixtures', import.meta.url).pathname);
  assert.ok(files.length >= 60, `${files.length} fixture glifs`);
  for (const f of files) {
    const g = readGlif(readFileSync(f, 'utf8'), 'm1');
    const glyph = { name: g.name, unicodes: g.unicodes, ...g.glyphFields, layers: { m1: g.layer } };
    for (const isDefault of [true, false]) same(glyph, g.layer, { isDefault }, `${f} (isDefault ${isDefault})`);
    same(glyph, g.layer, { codeNames: true }, `${f} (code names)`);
  }
  for (const g of Object.values(createSampleFont().glyphs)) for (const [m, l] of Object.entries(g.layers)) same(g, l, {}, `${g.name} in ${m}`);
});

/** A glyph of one open contour whose points are at xs (y the same), with names and ids as given. */
function line(xs, { name = 'a', ids = null, pointName = undefined } = {}) {
  const points = xs.map((x, i) => ({ id: ids?.[i] ?? `n${i + 2}`, x, y: -x, kind: 'node', nodeType: i % 2 ? 'smooth' : 'corner', ...(pointName ? { name: pointName } : {}) }));
  const layer = { glyph: name, masterId: 'm1', width: xs[0], paths: [{ id: 'p1', closed: false, points }], seq: xs.length + 1 };
  return { glyph: { name, unicodes: [0x61], id: '01JF00000000000000000000AA', layers: { m1: layer } }, layer };
}

test('numbers at the edges of the whole-number path are written as formatNumber writes them', () => {
  const edges = [0, -0, 1, -1, 9, 10, 99, 100, 1e6, 2147483647, -2147483647, 2147483648, -2147483648, 2 ** 40, -(2 ** 40), 2 ** 53, 1e21, -1e21, 1.5e300,
    0.5, -0.5, 0.1 + 0.2, 1 / 3, -2 / 3, 1e-7, -1e-7, 5e-7, 0.0000015, 123456.0000004, 999999.9999996, -0.0000004, NaN, Infinity, -Infinity];
  for (const x of edges) {
    const { glyph, layer } = line([x, x, x]);
    same(glyph, layer, {}, `x = ${Object.is(x, -0) ? '-0' : x}`);
  }
});

test('ids, glyph names and point names that need escaping, or are past ASCII, are written as escapeAttr writes them', () => {
  const names = ['a&b', 'a<b>', 'q"uote', "apos'", 'tab\tin', 'new\nline', 'cr\rhere', 'é', 'ü.alt', '𝒜', 'ʻokina', 'del\u007f', 'nul\u0001', 'zw‍j', 'plain_name.ss01'];
  for (const n of names) {
    const a = line([1, 2, 3], { name: n });
    same(a.glyph, a.layer, {}, `glyph name ${JSON.stringify(n)}`);
    const b = line([1, 2, 3], { pointName: n });
    same(b.glyph, b.layer, {}, `point name ${JSON.stringify(n)}`);
    const c = line([1, 2, 3], { ids: [n, `n${n}`, 'n9'] });
    same(c.glyph, c.layer, {}, `id ${JSON.stringify(n)}`);
  }
});

test('a glyph file has one glyph: another after it is refused, a comment or empty space after it is not (#1093)', () => {
  const one = (/** @type {string} */ name) => `<?xml version="1.0" encoding="UTF-8"?>\n<glyph name="${name}" format="2"><advance width="500"/></glyph>\n`;
  assert.equal(readGlif(`${one('n')}<!-- end -->\n\n`, 'm').name, 'n');
  for (const text of [one('n') + one('ntilde'), one('n') + one('n'), `${one('n')}<glyph name="o"/>`]) assert.throws(() => readGlif(text, 'm'), /^Error: holds more than one glyph.*drawings are still in them/);
  assert.throws(() => readGlif(one('n').slice(0, -10), 'm'), /^Error: XML: /, 'another fault keeps its own words');
});
