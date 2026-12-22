// Full character inventory (#834). Runs offline without a font cache.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { expand, lookup, openInventory, rebuild } from '../evals/references/character-sets.mjs';

const file = name => readFile(new URL('../evals/references/' + name, import.meta.url));
const index = await openInventory();

test('all slots, nominal aliases and default digits in the 66 approved files agree with the independent pins', async () => {
  const pins = JSON.parse(await file('numeral-captures.json'));
  const characters = new Set();
  let total = 0, nominal = 0, unmapped = 0, mappings = 0, empty = 0;
  assert.equal(index.size, 66);
  for (const [id, { count, glyph, byChar }] of index) {
    assert.equal(count, pins[id].glyphCount);
    assert.equal(glyph(0).kind, 'reserved');
    assert.deepEqual(Array.from('0123456789', d => byChar.get(d.codePointAt(0))), pins[id].glyphIds);
    total += count;
    mappings += byChar.size;
    for (const c of byChar.keys()) characters.add(c);
    for (let i = 0; i < count; i++) {
      const row = glyph(i);
      if (row.kind === 'nominal') nominal++;
      if (row.kind === 'unmapped') unmapped++;
      if (row.empty) empty++;
    }
  }
  assert.deepEqual({ total, nominal, unmapped, mappings, empty },
    { total: 57132, nominal: 42754, unmapped: 14312, mappings: 43327, empty: 579 });
  assert.equal(characters.size, 9684);
  assert.equal(mappings - nominal, 573);
});

test('direct lookup preserves supplementary characters, marks, aliases, blank and unmapped glyphs', () => {
  assert.equal(lookup(index, 'A').hits.length, 66);
  assert.equal(lookup(index, 'Ω').hits.length, 25);
  assert.equal(lookup(index, 'U+0301').hits.length, 31);
  const herb = lookup(index, '🌿');
  assert.deepEqual(herb, lookup(index, 'U+1F33F'));
  assert.deepEqual(herb.hits, [index.get('F041').glyph(257)]);
  const space = lookup(index, ' ').hits.find(g => g.source === 'F010');
  assert.deepEqual(space.characters, ['U+0020', 'U+00A0']);
  assert.equal(space.empty, true);
  assert.equal(space.kind, 'nominal');
  // A composite can resolve to an empty outline. A positive GID alone says nothing about ink.
  assert.equal(index.get('F110').glyph(98).empty, true);
  const other = index.get('F001').glyph(398);
  assert.deepEqual(other.characters, []);
  assert.equal(other.kind, 'unmapped');
  assert.equal(other.empty, false);
  assert.deepEqual(lookup(index, 'U+10FFFF').hits, []);
  for (const bad of ['', 'AB', 'A\u0301', 'U+110000', 'U+D800', '\udfff', 'U+QQQQ']) {
    assert.throws(() => lookup(index, bad), /scalar/);
  }
  assert.throws(() => index.get('F001').glyph(425), /out of range/);
});

test('deny unapproved sources before opening fonts and reject a changed file or snapshot', async () => {
  const ledger = await file('numeral-sources.csv');
  const denied = Buffer.from(ledger.toString().replace(',yes,yes,yes,', ',yes,no,yes,'));
  let reads = 0;
  const wrong = () => { reads++; return Buffer.from('wrong bytes'); };
  await assert.rejects(rebuild(wrong, denied), /permissions/);
  assert.equal(reads, 0);
  await assert.rejects(rebuild(wrong), /wrong release for F001/);
  assert.equal(reads, 1);
  const changed = await file('character-sets.json');
  changed[500] ^= 1;
  await assert.rejects(openInventory(changed), /inventory changed/);
});

test('reject overlapping ranges, surrogates and out-of-range or reserved nominal ids', () => {
  const decode = runs => expand({ count: 3, empty: [], runs });
  assert.throws(() => decode([[65, 1, 2], [66, 1]]), /overlapping/);
  assert.throws(() => decode([[0xd7ff, 1, 2]]), /scalar/);
  assert.throws(() => decode([[65, 3]]), /nominal GID/);
  assert.throws(() => decode([[65, 0]]), /nominal GID/);
});
