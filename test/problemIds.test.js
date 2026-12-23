// The id of a problem's place: its maker, the form a person sees, and its parser (docs/design/triage.md, step 1 of #872).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { findProblemIds, problemIds, shownProblemIds } from '../src/core/problemIds.js';

/** @typedef {import('../src/core/problemIds.js').ProblemPlace} ProblemPlace */
/** @param {Partial<ProblemPlace>} [over] @returns {ProblemPlace} */
const place = (over) => ({ kind: 'unread', file: 'sources/A.ufo/glyphs/n.glif', at: ['component', 'id', 'c1', 'xScale'], was: '1OO', used: 0, ...over });
const idOf = async (/** @type {Partial<ProblemPlace>} */ over) => (await problemIds([place(over)]))[0];

test('an id is x and the SHA-256 of kind, file, at and the old text, and of nothing else', async () => {
  const by = createHash('sha256').update('["unread","sources/A.ufo/glyphs/n.glif",["component","id","c1","xScale"],"1OO"]').digest('hex');
  assert.equal(await idOf({}), `x${by}`);
  assert.equal(await idOf({ used: 5, glyph: 'g', master: 'm', component: 'c1' }), `x${by}`, 'an id minted by this open does not change it');
  for (const over of [{ kind: /** @type {const} */ ('missing') }, { file: 'b' }, { at: ['component', 'id', 'c2', 'xScale'] }, { was: '1O0' }]) assert.notEqual(await idOf(over), `x${by}`, JSON.stringify(over));
});

test('no part can pass for another, whatever separator it holds', async () => {
  const ids = await problemIds([
    place({ file: 'a', at: ['b', 'c'], was: 'd' }), place({ file: 'a', at: ['b,c'], was: 'd' }), place({ file: 'a', at: ['b","c'], was: 'd' }), place({ file: 'a","b', at: ['c'], was: 'd' }),
    place({ file: 'a', at: ['b'], was: 'c' }), place({ file: 'a', at: ['b', 'c'], was: undefined }), place({ file: 'a', at: ['b', 'c'], was: '' }), place({ file: 'a', at: ['b', 'c'], was: 'null' }), place({ file: 'a', at: [], was: undefined }),
  ]);
  assert.equal(new Set(ids).size, ids.length);
});

test('131,070 places have as many ids, made in batches', async () => {
  const places = Array.from({ length: 131070 }, (_, i) => place({ at: ['point', 'place', String(i), 'x'] }));
  let running = 0, most = 0;
  const { subtle } = globalThis.crypto, own = subtle.digest;
  const digest = async (/** @type {any[]} */ ...args) => { most = Math.max(most, ++running); try { return await own.apply(subtle, /** @type {any} */ (args)); } finally { running--; } };
  Object.defineProperty(subtle, 'digest', { value: digest, configurable: true });
  let ids;
  try {
    ids = await problemIds(places);
  } finally { delete /** @type {any} */ (subtle).digest; }
  assert.equal(new Set(ids).size, 131070);
  // How many run at once is what makes it fast, and the same on any machine; a time is not, with every test file running.
  assert.ok(most > 100 && most <= 5000, `${most} digests at once: one by one is slow, and all at once holds every one in memory`);
  const shown = shownProblemIds(ids);
  assert.equal(new Set(shown).size, 131070);
});

test('a file has one id whether its name is composed or not, and a text that was there stays as it was', async () => {
  const [one, two] = ['é', 'e\u0301'];
  assert.equal(await idOf({ file: `sources/${one}.glif` }), await idOf({ file: `sources/${two}.glif` }));
  assert.notEqual(await idOf({ was: one }), await idOf({ was: two }));
  // The SHA-256 of ["unread","sources/\u00e9.glif",["e\u0301"],"1OO"], worked out apart from this code: the file is hashed composed, and `at` as it is.
  assert.equal(await idOf({ file: 'sources/e\u0301.glif', at: ['e\u0301'] }), 'x86c93af8e87b1acf5a833114f129310043d518b9a89290f66449058918583956');
});

test('the shown form is the shortest unique beginning, of eight digits or more', () => {
  const pad = (/** @type {string} */ s) => `x${s.padEnd(64, '0')}`;
  const ids = [pad('aaaaaaaaaa1'), pad('b'), pad('aaaaaaaaaa2'), pad('aaaaaaaa1')];
  assert.deepEqual(shownProblemIds(ids), ['xaaaaaaaaaa1', 'xb0000000', 'xaaaaaaaaaa2', 'xaaaaaaaa1']);
  assert.deepEqual(shownProblemIds([ids[1], ids[1]]), ['xb0000000', 'xb0000000'], 'the same place twice is no reason to lengthen it');
  assert.deepEqual(shownProblemIds([]), []);
});

test('any beginning finds its ids, and text that is no problem id finds none', () => {
  const pad = (/** @type {string} */ s) => `x${s.padEnd(64, '0')}`;
  const ids = [pad('ab1'), pad('ab2'), pad('c')];
  assert.deepEqual(findProblemIds('xab1', ids), [ids[0]]);
  assert.deepEqual(findProblemIds(' XAB ', ids), [ids[0], ids[1]]);
  assert.deepEqual(findProblemIds(ids[2], [...ids, ids[2]]), [ids[2]]);
  for (const no of ['', 'x', 'ab1', 'xd', 'xg', 'n/Bold/p1/n2', `${ids[0]}0`]) assert.deepEqual(findProblemIds(no, ids), [], no);
});
