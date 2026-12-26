// A counter that runs the wrong way in one master: closed by a heavy stroke, or really reversed (src/core/checks.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { checkGlyph } from '../src/core/checks.js';
import { pathArea } from '../src/core/model.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { windingAt } from './helpers.js';

const K = 0.5523;
/** An ellipse's twelve points. @param {number} rx @param {number} ry @returns {any[]} */
const ring = (rx, ry) => [[rx, 0], [rx, K * ry, 'o'], [K * rx, ry, 'o'], [0, ry], [-K * rx, ry, 'o'], [-rx, K * ry, 'o'], [-rx, 0], [-rx, -K * ry, 'o'], [-K * rx, -ry, 'o'], [0, -ry], [K * rx, -ry, 'o'], [rx, -K * ry, 'o']]
  .map(([x, y, o]) => [x + 1000, y + 250, ...(o ? [o] : [])]);
/** n with a ring beside it, of these stroke widths. @param {number} light @param {number} bold @param {any[]} [points] */
function ringed(light, bold, points = ring(120, 250)) {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addStroke', glyph: 'n', args: { points, closed: true, width: { Light: light, Bold: bold } } }], { why: 'Ring' });
  return s;
}
const wrong = (/** @type {any} */ s) => checkGlyph(s.font.glyphs.n).filter((w) => w.code === 'wrongDirection').map((w) => [w.master, w.message]);
const inRing = (/** @type {any} */ s) => windingAt(s.font.glyphs.n.layers['m-bold'].paths.slice(-2).map((/** @type {any} */ p) => ({ points: p.points.map((/** @type {any} */ q) => [q.x, q.y, ...(q.kind === 'node' ? [] : ['o'])]) })), 1000, 250);

const BOTH = /^\S+ is counter but runs counterclockwise\. It runs clockwise in m-light\. If a heavy stroke closed it here, make the stroke thinner or the letter wider: reversing it would cut a hole in the ink\. Reverse it only if it was turned round by mistake$/;

test('a counter the Bold stroke has closed says what that needs, and reversing it does cut a hole', () => {
  const s = ringed(40, 300);
  const [[master, message], ...rest] = wrong(s);
  assert.deepEqual([master, rest.length], ['m-bold', 0]);
  assert.match(message, BOTH);
  assert.notEqual(inRing(s), 0, 'solid ink');
  s.tools.edit([{ op: 'correctDirection', glyph: 'n', args: {} }], { why: 'Reverse' });
  assert.equal(inRing(s), 0, 'a hole');
});

test('a thin counter that was reversed reads the same as one closed, so it is told both, and reversing it opens it', () => {
  const s = ringed(40, 200, ring(250, 120));
  assert.deepEqual([wrong(s), inRing(s)], [[], 0]);
  const counter = s.font.glyphs.n.layers['m-bold'].paths.slice(-2).sort((/** @type {any} */ a, /** @type {any} */ b) => Math.abs(pathArea(a)) - Math.abs(pathArea(b)))[0].id;
  s.tools.edit([{ op: 'reversePath', glyph: 'n', master: 'm-bold', allMasters: false, args: { path: counter } }], { why: 'Reverse' });
  assert.match(wrong(s)[0][1], BOTH);
  s.tools.edit([{ op: 'correctDirection', glyph: 'n', args: {} }], { why: 'Back' });
  assert.deepEqual([wrong(s), inRing(s)], [[], 0]);
});

test('a counter that was reversed, an outer path, and a counter closed in every master say only what they did', () => {
  const plain = (/** @type {any} */ s) => wrong(s).map(([m, text]) => [m, text.replace(/^\S+ /, '')]);
  const s = ringed(40, 80);
  const [outer, counter] = s.font.glyphs.n.layers['m-bold'].paths.slice(-2).sort((/** @type {any} */ a, /** @type {any} */ b) => Math.abs(pathArea(b)) - Math.abs(pathArea(a))).map((/** @type {any} */ p) => p.id);
  assert.deepEqual(wrong(s), []);
  const reverse = (/** @type {string} */ path) => s.tools.edit([{ op: 'reversePath', glyph: 'n', master: 'm-bold', allMasters: false, args: { path } }], { why: 'Reverse' });
  reverse(counter);
  assert.deepEqual(plain(s), [['m-bold', 'is counter but runs counterclockwise']]);
  reverse(counter);
  reverse(outer);
  assert.deepEqual(plain(s), [['m-bold', 'is outer but runs clockwise']]);
  // In both masters the outer path now runs clockwise, which is right for a counter and not for it.
  s.tools.edit([{ op: 'reversePath', glyph: 'n', master: 'm-light', allMasters: false, args: { path: s.font.glyphs.n.layers['m-light'].paths[s.font.glyphs.n.layers['m-bold'].paths.findIndex((/** @type {any} */ p) => p.id === outer)].id } }], { why: 'Reverse' });
  assert.deepEqual(plain(s), [['m-light', 'is outer but runs clockwise'], ['m-bold', 'is outer but runs clockwise']]);
  // Shut to a line, it has no direction to speak of.
  const flat = checkGlyph(ringed(40, 240).font.glyphs.n).filter((w) => w.code === 'zeroArea').map((w) => w.message.replace(/^\S+ /, ''));
  assert.deepEqual(flat, ['is closed but encloses no area']);
  assert.deepEqual(plain(ringed(300, 300)), [['m-light', 'is counter but runs counterclockwise'], ['m-bold', 'is counter but runs counterclockwise']]);
});
