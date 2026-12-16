import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { measureLayer, measures, cornerAngle, turnAngle, side } from '../src/measure/index.js';
import { find, parseSelector, readSelector, selectInLayer, SelectorError, scopeGlyphs } from '../src/select/selector.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { squareLayer } from './helpers.js';

const font = createSampleFont();
const vLight = font.glyphs.v.layers['m-light'];

test('a square has four convex 90 degree corners', () => {
  const L = squareLayer();
  for (const id of ['n2', 'n3', 'n4', 'n5']) {
    assert.equal(Math.round(turnAngle(L, id)), 90);
    assert.equal(Math.round(cornerAngle(L, id)), 90);
    assert.equal(side(L, id), 'convex');
  }
});

test('the crotch of v is a concave corner turning about 131 degrees', () => {
  assert.equal(side(vLight, 'n6'), 'concave');
  assert.equal(Math.round(turnAngle(vLight, 'n6')), 131); // the size of the turn
  assert.equal(Math.round(measures.signedTurn.fn(vLight, 'n6')), -131); // negative: away from the ink
  assert.equal(Math.round(cornerAngle(vLight, 'n6')), 49);
});

test('side stays right when a path runs the wrong way', () => {
  const reversed = registry.apply(vLight, { op: 'reversePath', args: { path: 'p1' } }).layer;
  assert.equal(side(reversed, 'n6'), 'concave');
});

test('counter contours: their corners are concave in ink terms', () => {
  const sq = registry.apply(squareLayer(), { op: 'addPath', args: { points: [[25, 25], [25, 75], [75, 75], [75, 25]] } }).layer;
  const m = measureLayer(sq);
  const inner = sq.paths[1].points.map((p) => m.nodes.get(p.id));
  assert.ok(inner.every((n) => n.role === 'counter' && n.side === 'concave'));
});

test('smooth nodes are not corners and report continuity', () => {
  const m = measureLayer(font.glyphs.o.layers['m-light']);
  const smooth = [...m.nodes.values()];
  assert.ok(smooth.every((n) => !n.isCorner && n.continuity !== 'G0'));
  assert.ok(smooth.every((n) => n.isExtremum));
});

test('the ink trap request selects inside corners turning 80 degrees or more', () => {
  const r = find(font, 'glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]');
  assert.equal(r.count, 4);
  assert.deepEqual(r.byGlyph, { n: 2, v: 2 });
  assert.equal(r.sameInAllMasters, true);
  assert.equal(r.reading, 'inside corners where the outline turns 80° or more (an opening of 100° or less) in all glyphs, every master');
  assert.ok(r.ids.includes('v/Light/p1/n6'));
});

test('the other reading selects a different set, so the agent would ask', () => {
  const turn = find(font, 'all / all >> corner[concave][turnAngle>=80]');
  const opening = find(font, 'all / all >> corner[concave][cornerAngle>=80]');
  assert.notEqual(turn.count, opening.count);
});

test('the lexicon spelling parses to the same selector', () => {
  const a = find(font, 'glyphs(case=lower).masters(all).corners(side=concave, turnAngle>=80)');
  const b = find(font, 'glyphs(case=lower) / masters(all) >> corner[concave][turnAngle>=80]');
  assert.deepEqual(a.ids, b.ids);
});

test('selector words go through the vocabulary', () => {
  assert.equal(parseSelector('all/all >> inside corners').element, 'corner');
  assert.equal(find(font, 'n / all >> BCPs').count, 16);
  assert.equal(find(font, 'all / all >> path[counter]').count, 2);
  assert.equal(find(font, 'v / Light >> corner[opening<=60]').count, 1);
  assert.equal(find(font, 'v / Light >> corner[side=inside]').count, 1);
});

test('glyph scopes: names, ranges, categories and the current glyph', () => {
  assert.deepEqual(Object.keys(find(font, 'n,o / all >> node').byGlyph), ['n', 'o']);
  assert.equal(find(font, 'category=Letter / Bold >> path').count, 4);
  assert.deepEqual(Object.keys(find(font, 'corner', { glyph: 'v', master: 'm-bold' }).byGlyph), ['v']);
});

test(':not excludes and handle tension predicates work', () => {
  const all = find(font, 'v / Light >> corner').count;
  const notConcave = find(font, 'v / Light >> corner:not([concave])').count;
  assert.equal(all - notConcave, 1);
  const slack = selectInLayer(parseSelector('handle[tension<0.55]'), font.glyphs.o.layers['m-bold']);
  assert.ok(slack.length > 0);
});

test('unknown words and misapplied properties teach', () => {
  assert.throws(() => find(font, 'all / all >> nodez'), SelectorError);
  assert.throws(() => find(font, 'all / all >> corner[wobble>3]'), /Unknown property "wobble"/);
  assert.throws(() => find(font, 'all / all >> path[tension<0.5]'), /does not apply to paths/);
  assert.throws(() => find(font, 'all / Heavy >> node'), /No master named Heavy/);
});

test('readSelector states the reading in plain words', () => {
  assert.equal(readSelector(parseSelector('o / all >> handle[tension<0.55]')), 'handles with tension < 0.55 in glyphs o, every master');
});

test('"sharp" means a turn of 85 degrees or more, by default', () => {
  const a = find(font, 'glyphs(all)/masters(all) >> corner[sharp]');
  const b = find(font, 'glyphs(all)/masters(all) >> corner[turnAngle>=85]');
  assert.equal(a.count, b.count);
  assert.ok(a.count > 0);
  assert.equal(find(font, 'glyphs(all).masters(all).sharp corners').count, a.count);
  assert.match(a.reading, /turns 85° or more/);
});

test('a font can set what "sharp" means', () => {
  const f = createSampleFont();
  f.settings.font.sharpCornerTurn = 120;
  assert.equal(find(f, 'glyphs(all)/masters(all) >> corner[sharp]').count, find(f, 'glyphs(all)/masters(all) >> corner[turnAngle>=120]').count);
  assert.notEqual(find(f, 'glyphs(all)/masters(all) >> corner[sharp]').count, find(font, 'glyphs(all)/masters(all) >> corner[sharp]').count);
});

test('glyph search: name by glob or regex, unicode by value or range, char; each with a teaching refusal', async () => {
  const font = createSampleFont();
  font.glyphs['n.sc'] = { ...font.glyphs.n, name: 'n.sc', unicodes: [] };
  const scope = (t) => scopeGlyphs(font, parseSelector(`${t} / all >> node`).glyphs);
  assert.deepEqual(scope('glyphs(name=*.sc)'), ['n.sc']);
  assert.deepEqual(scope('glyphs(name=n*)'), ['n', 'n.sc']);
  assert.deepEqual(scope('glyphs(name=N*)'), [], 'a glob is case-sensitive, as glyph names are');
  assert.deepEqual(scope('glyphs(name=/^N$/i)'), ['n'], 'a regex with i matches any case');
  assert.deepEqual(scope('glyphs(name=/^(n|v)$/)'), ['n', 'v'], 'a bracket in the value is the value\'s own');
  assert.deepEqual(scope('glyphs(name=/^n{1,2}$/)'), ['n'], 'a comma in a regex does not split the filters');
  assert.deepEqual(scope('glyphs(unicode=U+006F)'), ['o']);
  assert.deepEqual(scope('glyphs(unicode=006E-0076)'), ['n', 'o', 'v']);
  assert.deepEqual(scope('glyphs(char=v)'), ['v']);
  assert.deepEqual(scope('glyphs(name=n*, unicode=0000-FFFF)'), ['n'], 'filters combine: n.sc has no unicode');
  assert.throws(() => parseSelector('glyphs(unicode=zz) / all >> node'), /give a code point in hex/);
  assert.throws(() => parseSelector('glyphs(unicode=0076-006E) / all >> node'), /or a range/);
  assert.throws(() => parseSelector('glyphs(char=ab) / all >> node'), /give one character/);
  assert.throws(() => parseSelector('glyphs(name=/^(?<x)/) / all >> node'), /Invalid regular expression/);
  assert.throws(() => parseSelector('glyphs(has(x)) / all >> node'), /Unknown glyph filter "has\(x\)"/, 'a predicate is still refused');
  // Through the find command, as a designer searches: the matching glyphs are counted by name.
  const s = createSession({ font: createSampleFont() });
  const r = await runCommand(s, "find 'glyphs(unicode=006E-006F)'");
  assert.deepEqual(Object.keys(r.byGlyph), ['n', 'o']);
});

test('glyph search: a regex or char value is the value\'s own, at every split of the selector', () => {
  const font = createSampleFont();
  const add = (name, u, c = 'lower') => { font.glyphs[name] = { ...font.glyphs.n, name, case: c, unicodes: u == null ? [] : [u] }; };
  add('n.sc'); add('nxsc'); add('N', 0x4e, 'upper'); add('parenleft', 0x28); add('parenright', 0x29); add('comma', 0x2c); add('slash', 0x2f); add('eacute', 0xe9);
  const scope = (t) => scopeGlyphs(font, parseSelector(t).glyphs);
  // Unbalanced brackets inside the slashes, escaped or in a class, before the / and >> splits.
  assert.deepEqual(scope('glyphs(name=/^\\(?n$/) / all >> node'), ['n'], 'an escaped ( does not open a bracket');
  assert.deepEqual(scope('glyphs(name=/^[(]?n$/) / all >> node'), ['n'], 'a ( in a class does not open a bracket');
  assert.deepEqual(scope('glyphs(name=/^[)\\]]?o$/) / all >> node'), ['o'], 'a ) or ] in the slashes does not close one');
  assert.deepEqual(scope('glyphs(name=/^[/]?v$/) / all >> node'), ['v'], 'a slash in a class does not end the regex');
  assert.deepEqual(scope('glyphs(name=/^[/,]?v$/) / all >> node'), ['v'], 'a slash then a comma in a class do not end the regex or split it');
  assert.deepEqual(scope('glyphs(name=/^v(\\/,)?$/, case=lower) / all >> node'), ['v'], 'an escaped slash does not end the regex');
  assert.deepEqual(scope('glyphs(name=/^n\\.sc$/).masters(all).nodes()'), ['n.sc'], 'a dot in the regex does not split the lexicon spelling');
  // The bare form, outside glyphs(...): the regex's slashes are not the master separator.
  const bare = parseSelector('name=/^n$/ / Bold >> node');
  assert.deepEqual(scopeGlyphs(font, bare.glyphs), ['n']);
  assert.deepEqual(bare.masters, { names: ['Bold'] });
  // char= takes the one character after it, whatever it is; glyphs(char=)) is the parenthesis.
  assert.deepEqual(scope('glyphs(char=() / all >> node'), ['parenleft']);
  assert.deepEqual(scope('glyphs(char=)) / all >> node'), ['parenright']);
  assert.deepEqual(scope('glyphs(char=,) / all >> node'), ['comma']);
  assert.deepEqual(scope('glyphs(char=/) / all >> node'), ['slash']);
  assert.deepEqual(scope('char=( / all >> node'), ['parenleft']);
  // NFC: e and a combining acute are the one character é.
  assert.deepEqual(scope('glyphs(char=e\u0301) / all >> node'), ['eacute']);
  assert.deepEqual(scope('glyphs(char=é) / all >> node'), ['eacute']);
  // The glob escapes the regex characters in a name and reads ? as one character.
  assert.deepEqual(scope('glyphs(name=n.sc) / all >> node'), ['n.sc'], 'a dot in a glob is a dot, not any character (nxsc exists)');
  assert.deepEqual(scope('glyphs(name=n?sc) / all >> node'), ['n.sc', 'nxsc']);
  assert.deepEqual(scope('glyphs(name=?) / all >> node'), ['n', 'o', 'v', 'N']);
  assert.deepEqual(scope('glyphs(name=/^N$/) / all >> node'), ['N'], 'a regex without i matches case');
  // Combined with case= and category=, and a regex with a comma followed by another filter.
  assert.deepEqual(scope('glyphs(name=/^[nN]$/, case=lower) / all >> node'), ['n']);
  assert.deepEqual(scope('glyphs(name=/^n$/i, case=upper) / all >> node'), ['N']);
  assert.deepEqual(scope('glyphs(name=n*, category=Letter) / all >> node'), ['n', 'n.sc', 'nxsc']);
  assert.deepEqual(scope('glyphs(name=/^(n|o),?$/, unicode=006F) / all >> node'), ['o']);
  // Each empty value is asked for with its own key's example.
  assert.throws(() => parseSelector('glyphs(name=) / all >> node'), /glyphs\(name=\*\.ss01\)/);
  assert.throws(() => parseSelector('glyphs(unicode=) / all >> node'), /glyphs\(unicode=00E9\)/);
  assert.throws(() => parseSelector('glyphs(char=) / all >> node'), /glyphs\(char=é\)/);
  // Flags other than i, a regex with no closing slash and a three-part range are refused, not read as a glob.
  assert.throws(() => parseSelector('glyphs(name=/n/g) / all >> node'), /one flag, i \(any case\), not g/);
  assert.throws(() => parseSelector('glyphs(name=/n/I) / all >> node'), /not I/);
  assert.throws(() => parseSelector('glyphs(name=/n, case=lower) / all >> node'), /close the regular expression/);
  assert.throws(() => parseSelector('glyphs(unicode=6E-6F-70) / all >> node'), /a range has two ends/);
});
