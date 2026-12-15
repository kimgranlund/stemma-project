// Named values in the system spec (src/core/parts.js namesProblem, src/draw/index.js variables,
// system name and show): heights and widths letters share by name, so one change moves every
// letter that uses them, directly or through a part.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { namesProblem } from '../src/core/parts.js';

const H = { case: 'upper', width: 'regular', sides: ['straight', 'straight'], strokes: [
  { part: 'stem', x: 'stem/2' }, { part: 'stem', x: 'W - stem/2' }, { part: 'bar', y: 'barHeight', from: 'stem/2', to: 'W - stem/2' }] };
const E = { case: 'upper', width: 'narrow', sides: ['straight', 'straight'], strokes: [
  { part: 'stem', x: 'stem/2' }, { part: 'arm', y: 'H - thin/2' }, { part: 'arm', y: 'barHeight', reach: 'armReach*0.8' }, { part: 'arm', y: 'thin/2' }] };
const ARM = { concept: 'anatomy:arm', params: { reach: 'armReach' }, required: ['y'], strokes: [{ points: [['stem/2', 'y'], ['stem + reach', 'y']], width: 'thin', cap: 'butt' }] };

async function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  await run('system set stem=100 thin=80 counter=200 sbStraight=50 --case upper -- the capitals');
  await run('system name barHeight=H*0.5 armReach="counter*1.2" regular="2*stem + counter" narrow="stem + armReach" --case upper -- shared heights and widths');
  await run(`edit [{"op":"setSystem","args":{"parts":{"arm":${JSON.stringify(ARM)}}}}] -- an arm part`);
  await run(`draw H --skeleton '${JSON.stringify(H)}'`);
  await run(`draw E --skeleton '${JSON.stringify(E)}'`);
  return { session, run };
}

test('a named height and width draw the letters, and one change moves every letter that uses it', async () => {
  const { run } = await setup();
  const sh = await run('system show --case upper');
  assert.equal(sh.names.upper.barHeight.value, 'H*0.5');
  assert.equal(sh.names.upper.barHeight.inMasters.Light, 350);
  assert.deepEqual(sh.names.upper.barHeight.usedBy.sort(), ['E', 'H']);
  assert.deepEqual(sh.names.upper.armReach.usedBy, ['E'], 'used through the arm part and the E\'s own reach');
  assert.deepEqual(sh.names.upper.narrow.usedBy, ['E']);
  assert.equal(sh.names.upper.narrow.inMasters.Light, 340);
  const hBar = (await run('reference {"action":"letter","glyph":"H"}')).bars[0].at;
  assert.ok(Math.abs(hBar - 0.5) <= 0.02, `H bar at ${hBar}`);
  const eWidth = (await run('reference {"action":"letter","glyph":"E"}')).width.units;
  assert.ok(Math.abs(eWidth - 340) <= 4, `E is ${eWidth} units wide`);
  await run('system name barHeight=H*0.4 armReach=counter --case upper -- lower bars, shorter arms');
  await run('system redraw');
  const after = await run('reference {"action":"letter","glyph":"H"}');
  assert.ok(Math.abs(after.bars[0].at - 0.4) <= 0.02, `H bar now at ${after.bars[0].at} of the height`);
  const e = await run('reference {"action":"letter","glyph":"E"}');
  assert.ok(Math.abs(e.width.units - 300) <= 4, `E is now ${e.width.units} units wide`);
  assert.ok(e.bars.some((/** @type {any} */ b) => Math.abs(b.at - 0.4) <= 0.02), 'the E\'s middle arm moved with the H\'s bar');
});

test('system name refuses a name it cannot keep, saying why', async () => {
  const { run } = await setup();
  await assert.rejects(run('system name stem=100 --case upper'), /already a skeleton name/);
  await assert.rejects(run('system name max=100 --case upper'), /named value max is a function of the expressions \(max, min\); call it something else, such as maxWidth/);
  await assert.rejects(run('system name min="stem*2" --case upper'), /named value min is a function/);
  await assert.rejects(run('system name wide="W*1.2" --case upper'), /not W/);
  await assert.rejects(run('system name a=b b=a --case upper'), /circle: a → b → a|circle: b → a → b/);
  await assert.rejects(run('system name x=foo*2 --case upper'), /uses foo/);
  await assert.rejects(run('system name barHeight=300 --master Bold --case upper'), /every master/);
  await assert.rejects(run(`edit [{"op":"setSystem","args":{"parts":{"crook":{"required":["y"],"strokes":[{"points":[[0,"y"],["missing","y"]],"width":"thin"}]}}}}]`), /missing/);
});

test('namesProblem orders values that use each other, and dropping one in use is caught at the next draw', async () => {
  assert.equal(namesProblem({ a: 'b*2', b: 'stem' }), null);
  const { run } = await setup();
  await run('system name barHeight=null --case upper -- drop it');
  await assert.rejects(run('system redraw H'), /barHeight/);
});

test('a named value that does not parse is refused when it is set; 1e3 is a number', async () => {
  assert.match(namesProblem({ bad: '2*' }) ?? '', /bad: "2\*" is not an expression: it ends too soon/);
  assert.match(namesProblem({ bad: '(H' }) ?? '', /a \( is not closed/);
  assert.match(namesProblem({ bad: 'H stem' }) ?? '', /stem is out of place/);
  assert.equal(namesProblem({ wide: '1e3', half: '-H/2 + (stem*0.5)' }), null);
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const edit = (args) => runCommand(s, `edit [{"op":"setSystem","args":${JSON.stringify(args)}}]`);
  await assert.rejects(edit({ case: 'upper', names: { bad: '2*' } }), /not an expression/);
  assert.equal(s.font.settings?.font?.system?.names, undefined);
});

test('a name and a part argument clash whichever is set first', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const edit = (args) => runCommand(s, `edit [{"op":"setSystem","args":${JSON.stringify(args)}}]`);
  const part = { required: ['level'], strokes: [{ points: [[0, 'level'], ['W', 'level']], width: 'thin' }] };
  await edit({ parts: { rule: part } });
  await assert.rejects(edit({ case: 'upper', names: { level: 300 } }), /argument level is one of the font's named values/);
  await assert.rejects(edit({ case: 'upper', names: { top: 300 } }), /argument top is one of the font's named values; call it something else \(a built-in part\)/);
});

test('system name refuses a value that divides by zero in a master, before setting it', async () => {
  assert.match(namesProblem({ bad: 'H/0' }) ?? '', /divides by 0/);
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'system set stem=100 roundStem=100 --case upper');
  await assert.rejects(runCommand(s, 'system name bad="H/(stem - roundStem)" --case upper'), /system name: in \w+, uppercase: .*division by zero/);
  assert.equal(s.font.settings?.font?.system?.names, undefined);
  await assert.rejects(runCommand(s, 'system name wide=300 --case upper --master Bold'), /such as wide="4\*stem \+ counter"/);
});

test('a named value may use max and min: a width with a floor, worked out per master and used by a letter', async () => {
  assert.equal(namesProblem({ floor: 'max(2*stem, min(counter, H/2))', wide: 'max(floor, 300) + stem' }), null);
  assert.match(namesProblem({ bad: 'max()' }) ?? '', /bad: "max\(\)" is not an expression: max\(\) needs at least one value/);
  assert.match(namesProblem({ bad: 'max(stem, )' }) ?? '', /\) is out of place/);
  assert.match(namesProblem({ bad: 'max(stem, nope)' }) ?? '', /bad uses nope/);
  assert.match(namesProblem({ a: 'max(b, 1)', b: 'min(a, 2)' }) ?? '', /circle/);
  const { session, run } = await setup();
  // counter is 200 and stem 100: the wider of the regular width and a floor of 450.
  await run('system name regular="max(2*stem + counter, 450)" --case upper -- never narrower than 450');
  await run('system redraw H');
  assert.equal(session.font.glyphs.H.layers['m-light'].width, 550, '450 and a sidebearing of 50 on each side');
  await run('system name regular="min(2*stem + counter, 450)" --case upper -- never wider than 450');
  await run('system redraw H');
  assert.equal(session.font.glyphs.H.layers['m-light'].width, 500);
});
