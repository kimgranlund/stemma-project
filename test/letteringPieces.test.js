// The lettering pieces fixture (test/fixtures/lettering/pieces.json, #386) holds what
// scripts/lettering-fit.mjs needs: each image's hash and size, a pen with its source, and copies
// whose boxes lie inside the image, of letters the recipe set draws in the piece's case, each in a
// colour the piece names. The images themselves are not in the repo, so this checks the fixture's
// shape only: the script's sha256 check is what guards that the boxes fit the right image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { pieces } = JSON.parse(readFileSync(new URL('./fixtures/lettering/pieces.json', import.meta.url), 'utf8'));
const RECIPES = JSON.parse(readFileSync(new URL('./fixtures/lettering/create-happy.json', import.meta.url), 'utf8')).letters;

/** The case a recipe draws in, following like. @param {string} g @returns {string | undefined} */
const caseOf = (g) => RECIPES[g]?.case ?? (RECIPES[g]?.like ? caseOf(RECIPES[g].like) : undefined);

test('every lettering piece names its image by hash and size, and its pen with where it came from', () => {
  assert.deepEqual(Object.keys(pieces).sort(), ['create', 'happy']);
  for (const [name, p] of Object.entries(pieces)) {
    assert.match(p.sha256, /^[0-9a-f]{64}$/, name);
    assert.match(p.file, /\.png$/, name);
    assert.ok(Number.isInteger(p.size[0]) && Number.isInteger(p.size[1]) && p.size[0] > 0 && p.size[1] > 0, name);
    assert.ok(p.case === 'upper' || p.case === 'lower', name);
    assert.ok(p.near > 0 && Object.values(p.colours).every((c) => c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)), `${name}: colours are RGB triples, near a distance`);
    assert.ok(p.pen.pixels > 0 && typeof p.pen.source === 'string' && p.pen.source.length > 10, `${name}: a pen needs its source`);
  }
});

test('every copy is a box inside its image, of a letter the recipe set draws in the piece\'s case, in a colour the piece names', () => {
  for (const [name, p] of Object.entries(pieces)) {
    for (const [g, copies] of Object.entries(p.letters)) {
      assert.equal(caseOf(g), p.case, `${name}: ${g} is drawn ${caseOf(g)}case by the recipe set`);
      for (const c of copies) {
        const [x0, y0, x1, y1] = c.box;
        assert.ok(c.box.every(Number.isInteger) && x0 >= 0 && y0 >= 0 && x1 <= p.size[0] && y1 <= p.size[1] && x1 - x0 >= 8 && y1 - y0 >= 8, `${name} ${g} ${c.box}`);
        assert.ok(p.colours[c.colour], `${name} ${g}: colour ${c.colour} is one of ${Object.keys(p.colours)}`);
      }
    }
  }
});

test('the counts of copies are the ones measured in docs/design/lettering-seeds.md', () => {
  const counts = Object.fromEntries(Object.entries(pieces).map(([n, p]) => [n, Object.fromEntries(Object.entries(p.letters).map(([g, c]) => [g, c.length]))]));
  assert.deepEqual(counts, { create: { E: 3, A: 1, H: 1, I: 1, R: 1 }, happy: { o: 1, u: 1, m: 2, a: 2, p: 1 } });
});
