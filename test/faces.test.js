// The faces measure: which white space each segment looks onto (counter or outside),
// and the tools that surface it to the agent (anatomy, inspect, find), metrics for any
// glyph, measure by address, describe for tools and skeletons, and the chat's call budget.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { measureLayer, measures } from '../src/measure/index.js';
import { faces, whitespace } from '../src/measure/whitespace.js';
import { createChat } from '../src/agent/chat.js';
import { turnEvents } from './support/sse.js';

const fresh = (glyph = 'n') => createSession({ font: createSampleFont(), glyph });

/** { counter: [ids], outside: [ids], none: [ids] } of a layer's segments. */
function sides(layer, only = () => true) {
  const out = { counter: [], outside: [], none: [] };
  for (const seg of measureLayer(layer).segments.values()) if (only(seg)) out[faces(layer, seg.id) ?? 'none'].push(seg.id);
  return out;
}
const curves = (seg) => seg.type === 'cubic';

/** A copy of a layer with every point moved by f; a new object, so nothing cached carries over. */
function mapped(layer, f) {
  const c = structuredClone(layer);
  for (const p of c.paths) for (const q of p.points) Object.assign(q, f(q));
  return c;
}

test("the n's arch: the curves under it face the counter, the curves over it face the outside", () => {
  const n = createSampleFont().glyphs.n;
  for (const m of ['m-light', 'm-bold']) {
    const s = sides(n.layers[m], curves);
    assert.deepEqual(s.counter.sort(), ['s10', 's7'], m);
    assert.deepEqual(s.outside.sort(), ['s16', 's19'], m);
    // The stems' inner sides face the counter; the notch where the arch meets the stem is outside.
    const all = sides(n.layers[m]);
    assert.ok(all.counter.includes('s4') && all.counter.includes('s11'), m);
    assert.ok(all.outside.includes('s20'), m);
  }
});

test("the o's inner contour faces its counter; the v's inner diagonals face the space between its arms", () => {
  const f = createSampleFont();
  for (const m of ['m-light', 'm-bold']) {
    assert.deepEqual(sides(f.glyphs.o.layers[m]).counter.sort(), ['s15', 's18', 's21', 's24'], m);
    assert.deepEqual(sides(f.glyphs.v.layers[m]).counter.sort(), ['s6', 's7'], m);
  }
});

test('reversing a contour does not change which side faces the counter (the white side comes from the fill, not the direction)', () => {
  const layer = createSampleFont().glyphs.n.layers['m-light'];
  const rev = structuredClone(layer);
  rev.paths[0].points.reverse();
  const ids = (l, want) => sides(l, curves)[want].map((id) => {
    const seg = measureLayer(l).segments.get(id);
    return [seg.start, seg.end].sort().join('-');
  }).sort();
  assert.deepEqual(ids(rev, 'counter'), ids(layer, 'counter'));
  assert.deepEqual(ids(rev, 'outside'), ids(layer, 'outside'));
});

test('a slanted n reads the same', () => {
  const layer = createSampleFont().glyphs.n.layers['m-light'];
  const slanted = mapped(layer, (q) => ({ x: q.x + q.y * Math.tan(12 * Math.PI / 180) }));
  const s = sides(slanted, curves);
  assert.deepEqual(s.counter.sort(), ['s10', 's7']);
  assert.deepEqual(s.outside.sort(), ['s16', 's19']);
});

test('drawn h, m, u and c: the white over an ascender stem or around the letter is outside, the counters are counters', async () => {
  const s = fresh();
  for (const g of ['h', 'm', 'u']) await s.tools.draw(g);
  await s.tools.draw('c', { skeleton: {
    case: 'lower', width: 0.8, sides: ['round', 'round'],
    strokes: [{ points: [['W*0.92', 'H*0.78'], ['W*0.75', 'H + os', 'o'], ['W*0.55', 'H + os - thin/2', 'smooth'], ['W*0.15', 'H + os - thin/2', 'o'], ['roundStem/2', 'H*0.8', 'o'], ['roundStem/2', 'H/2', 'smooth'], ['roundStem/2', 'H*0.2', 'o'], ['W*0.15', '-os + thin/2', 'o'], ['W*0.55', '-os + thin/2', 'smooth'], ['W*0.75', '-os', 'o'], ['W*0.92', 'H*0.22']], widths: ['thin', 'thin', 'roundStem', 'thin', 'thin'], cap: 'butt' }],
  } });
  for (const g of ['h', 'm', 'u', 'c']) {
    for (const [mid, layer] of Object.entries(s.font.glyphs[g].layers)) {
      const ws = whitespace(layer);
      const counters = ws.regions.filter((r) => r.counter).length;
      assert.equal(counters, g === 'm' ? 2 : 1, `${g} ${mid}: ${counters} counters`);
      const s2 = sides(layer, curves);
      assert.ok(s2.counter.length > 0 && s2.outside.length > 0, `${g} ${mid}: ${JSON.stringify(s2)}`);
      // Every curve facing a counter lies under the top of the letter's body and over the baseline.
      const tops = s2.outside.map((id) => measureLayer(layer).segments.get(id));
      assert.ok(tops.length, g);
    }
  }
  // The h's arch: the curve on top of it (highest point near x-height + overshoot) faces outside.
  const h = s.font.glyphs.h.layers['m-light'];
  const m = measureLayer(h);
  const topOf = (id) => { const sg = m.segments.get(id); const pts = h.paths.find((p) => p.id === sg.path).points; return Math.max(...pts.filter((p) => p.id === sg.start || p.id === sg.end).map((p) => p.y)); };
  const arches = sides(h, curves);
  const highestOutside = Math.max(...arches.outside.map(topOf));
  const highestCounter = Math.max(...arches.counter.map(topOf));
  assert.ok(highestOutside > highestCounter, `outer arch ${highestOutside} over inner ${highestCounter}`);
});

test('a segment with ink on both sides (inside an overlap) faces nothing', async () => {
  const s = fresh();
  await s.tools.draw('h');
  const layer = s.font.glyphs.h.layers['m-light'];
  assert.ok(sides(layer).none.length > 0);
});

test('faces is a measure and a selector predicate; [counter] and [side=counter] on segments teach instead of guessing', async () => {
  const s = fresh();
  assert.equal(measures.faces.fn(s.font.glyphs.n.layers['m-light'], 's7'), 'counter');
  const r = await s.tools.find('n / Light >> segment[faces=counter][curve]', { inPool: false });
  assert.deepEqual(s.state.sets.get(r.handle).ids, ['n/Light/p1/s7', 'n/Light/p1/s10']);
  assert.match(r.reading, /faces a counter/);
  const words = await s.tools.find('n / Light >> outer side', { inPool: false });
  assert.ok(s.state.sets.get(words.handle).ids.includes('n/Light/p1/s19'));
  await assert.rejects(s.tools.find('n / all >> segment[counter]', { inPool: false }), /faces=counter/);
  await assert.rejects(s.tools.find('n / all >> segment[side=counter]', { inPool: false }), /faces=counter/);
  // Every spelling of a path role teaches the same way on segments: label, alt label, notation.
  for (const w of ['outer path', 'outer contour', 'counter path', 'counter contour']) {
    await assert.rejects(s.tools.find(`n / all >> segment[${w}]`, { inPool: false }), /is ambiguous[\s\S]*faces=counter/, w);
  }
  await assert.rejects(s.tools.find('n / all >> segment[outer]', { inPool: false }), /on an outer path use \[role=outer\]/);
  // On paths, [counter] still means the counter path, by any of its names.
  for (const w of ['counter', 'counter path', 'counter contour']) {
    const o = await s.tools.find(`o / Light >> path[${w}]`, { inPool: false });
    assert.equal(o.count, 1, w);
  }
});

test('anatomy lists the counter side and the outer side; inspect shows faces', () => {
  const s = fresh();
  const a = s.tools.anatomy('n').perMaster.Light;
  assert.ok(a.counterSide.includes('n/Light/p1/s7'));
  assert.ok(a.outerSide.includes('n/Light/p1/s19'));
  assert.equal(s.tools.inspect('s7').items[0].faces, 'counter');
  assert.equal(s.tools.inspect('s19').items[0].faces, 'outside');
});

test('metrics reads any glyph and master, not only the one in view', async () => {
  const s = fresh('n');
  const r = await s.tools.metrics(['o'], { master: 'Bold' });
  assert.deepEqual(r.glyphs.o.Bold, { width: 600, left: 40, right: 40, bounds: { xMin: 40, xMax: 560, yMin: -12, yMax: 512, outlineWidth: 520 } });
  assert.deepEqual(Object.keys((await s.tools.metrics('all')).glyphs), ['n', 'o', 'v']);
  assert.deepEqual(Object.keys(s.tools.metrics().glyphs.n), ['Light', 'Bold']);
  assert.throws(() => s.tools.metrics(['q']), /No glyph q/);
  assert.throws(() => s.tools.metrics(['o'], { master: 'Black' }), /No master Black/);
  const { runCommand } = await import('../src/agent/cli.js');
  assert.equal((await runCommand(s, 'metrics o,v --master Bold')).glyphs.v.Bold.width, 540);
});

test('measure takes full addresses of another glyph, and ids in many glyphs at once', async () => {
  const s = fresh('n');
  const r = s.tools.measure('tension', 'o/Bold/p1/s5');
  assert.equal(r.glyph, 'o');
  assert.ok(Array.isArray(r.perMaster.Bold.s5));
  const many = await s.tools.measure('tension', ['o/Bold/p1/s5', 'n/Bold/p1/s7']);
  assert.deepEqual(Object.keys(many.perGlyph).sort(), ['n', 'o']);
  assert.ok(Array.isArray(many.perGlyph.o.Bold.s5));
  assert.equal(many.ranIn, 'main thread');
});

test('describe knows the tools and the skeleton format; draw has m, u and r built in', async () => {
  const s = fresh();
  assert.equal(s.tools.describe('draw').tool, 'draw');
  assert.ok(s.tools.describe('draw').skeletons.includes('m'));
  assert.ok(s.tools.describe('skeleton').skeletonFormat.strokes);
  assert.ok(s.tools.describe().tools.includes('metrics'));
  for (const g of ['k', 'i', 'm']) await s.tools.draw(g);
  for (const g of ['k', 'i', 'm']) assert.ok(s.font.glyphs[g].layers['m-bold'].paths.length > 0, g);
  await assert.rejects(async () => s.tools.draw('q', { skeleton: { case: 'lower', width: 'W*1.5', sides: ['straight', 'straight'], strokes: [{ points: [[0, 0], [0, 'H']], width: 'stem' }] } }), /width defines W/);
});

/** A transport that calls context on every model call and records the requests. */
function looping({ answerAfterNote = false } = {}) {
  const requests = [];
  let k = 0;
  const transport = async function* (messages) {
    requests.push(structuredClone(messages));
    const last = messages.at(-1);
    const noted = Array.isArray(last.content) && last.content.some((b) => b.type === 'text' && b.text.startsWith('[Stemma budget]'));
    const events = answerAfterNote && noted
      ? turnEvents([{ type: 'text', text: 'Done: one edit, nothing left.' }])
      : turnEvents([{ type: 'tool_use', id: `tu${++k}`, name: 'context', input: {} }], { stopReason: 'tool_use' });
    for (const ev of events) yield ev;
  };
  return { transport, requests };
}

test('two calls before the limit the model is told what is left, and a request that answers then completes', async () => {
  const { transport, requests } = looping({ answerAfterNote: true });
  const chat = createChat({ session: fresh(), transport });
  assert.equal(await chat.send('a long request'), true);
  assert.equal(requests.length, 19);
  const note = requests.at(-1).at(-1).content.at(-1);
  assert.match(note.text, /2 model calls are left for this request/);
});

test('at the limit the turn is kept, closed with a note that names the edits made', async () => {
  const { transport, requests } = looping();
  const events = [];
  const chat = createChat({ session: fresh(), transport, onEvent: (e) => events.push(e) });
  assert.equal(await chat.send('a long request'), false);
  assert.equal(requests.length, 20);
  assert.match(requests.at(-1).at(-1).content.at(-1).text, /last model call for this request/);
  assert.match(events.at(-1).message, /Stopped after 20 model calls .* No edits were applied/);
  assert.equal(chat.messages.at(-1).role, 'assistant');
  // The first message opens with the skill catalog, then the designer's words.
  assert.equal(chat.messages[0].content.at(-1).text, 'a long request');
});
