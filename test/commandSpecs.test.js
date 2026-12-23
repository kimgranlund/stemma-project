// The command table's declarations (src/agent/commandSpecs.js) and the strict selector errors:
// every command is declared, an unknown flag is refused before anything runs, and a selector part
// that would match nothing silently (an unknown glyph filter or enum value) is a teaching error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand, COMMAND_TABLE } from '../src/agent/cli.js';
import { COMMAND_SPECS, commandSpec, unknownFlags } from '../src/agent/commandSpecs.js';
import { parseSelector, SelectorError, scopeGlyphs } from '../src/select/selector.js';
import { measures } from '../src/measure/index.js';
import { teeFont } from './helpers.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const EFFECTS = new Set(['read', 'view', 'edit', 'file', 'browser', 'help']);

test('every command is declared once, and every declaration names a command', () => {
  assert.deepEqual(Object.keys(COMMAND_SPECS).sort(), Object.keys(COMMAND_TABLE).sort());
  for (const [cmd, spec] of Object.entries(COMMAND_SPECS)) {
    if (spec.alias) {
      assert.ok(COMMAND_SPECS[spec.alias] && !COMMAND_SPECS[spec.alias].alias, `${cmd} is an alias of ${spec.alias}, a declared command`);
      assert.deepEqual(Object.keys(spec), ['alias'], `${cmd}: an alias declares nothing of its own`);
      continue;
    }
    assert.ok(EFFECTS.has(spec.effect), `${cmd}: effect ${spec.effect}`);
    // Whose step it is has no default: the tool that runs a line for the model reads it (runToolLine in cli.js).
    assert.ok(spec.whose === 'anyone' || spec.whose === 'designer' || (spec.whose && Object.keys(spec.whose).join() === 'refused' && spec.whose.refused.length > 20), `${cmd}: say whose step it is, 'anyone', 'designer' or { refused: why }`);
    for (const [flag, kind] of Object.entries(spec.flags ?? {})) assert.ok(kind === 'bool' || kind === 'value', `${cmd} --${flag}: ${kind}`);
  }
  assert.equal(commandSpec('propose').name, 'edit');
});

test('a flag the command does not take is refused before anything changes', async () => {
  const s = fresh();
  const before = JSON.stringify(s.font);
  await assert.rejects(runCommand(s, 'edit moveNodes ids=n4 dx=10 --propse -- typo'), /edit: unknown option --propse; it is not an option of edit\. edit takes .*--propose, .*--glyph <value>/);
  await assert.rejects(runCommand(s, 'render --strict'), /render: unknown option --strict.*render takes no options/);
  // check takes --strict (issue #361), and still refuses a misspelling of it.
  await assert.rejects(runCommand(s, 'check --stict'), /check: unknown option --stict.*check takes .*--strict/);
  await assert.rejects(runCommand(s, 'metrics n --masters Bold'), /--master <value>/);
  await assert.rejects(runCommand(s, 'metrics n --master=Bold'), /write --master=Bold as --master Bold, with a space/);
  await assert.rejects(runCommand(s, 'edit moveNodes ids=n4 dx=10 --propose=true'), /--propose takes no value; write --propose alone/);
  assert.equal(JSON.stringify(s.font), before);
  // The refused line is in the script as a failed act, so a replay shows what was tried.
  assert.match(s.scriptText(), /# failed \(person\): .*--propse/);
});

test('flags a command declares still work, the why after -- is not read, and params pass through', async () => {
  const s = fresh();
  assert.deepEqual(unknownFlags('edit', 'moveNodes ids=n4 --propose -- --not-a-flag'), []);
  assert.deepEqual(unknownFlags('apply', 'inkTrap $c1 --depth 0.5stem'), [], 'apply takes treatment parameters as flags');
  assert.deepEqual(unknownFlags('edit', 'moveNodes dx=-10 "--quoted"'), [], 'a negative number or a quoted word is not a flag');
  assert.deepEqual(unknownFlags('edit', '[{"op":"moveNodes","args":{"ids":["n4"],"dx":0,"dy":8}}, "--x"]'), [], 'the strings of a JSON body are not flags');
  assert.deepEqual(unknownFlags('edit', '[{"op":"moveNodes","args":{"ids":["n4"],"dx":0,"dy":8}}] --propse -- Nudge'), ['--propse'], 'a typo after a JSON body is still caught');
  assert.deepEqual(unknownFlags('scene', 'proof "--hello"'), []);
  assert.deepEqual(unknownFlags('metrics', 'n --master=Bold'), ['--master=Bold'], '--name=value is caught, so it is never read as a glyph name');
  const r = await runCommand(s, 'edit moveNodes ids=n4 dx=10 dy=0 --propose -- Nudge');
  assert.ok(r.proposal ?? r.handle ?? r.id, 'the edit was proposed');
  await runCommand(s, 'reject');
  const m = await runCommand(s, 'metrics n --master Bold');
  assert.ok(m);
});

test('a selector typed in quotes is the selector inside them', async () => {
  const s = fresh();
  const a = await runCommand(s, "find 'n / all >> corner[concave]'");
  const b = await runCommand(s, 'find n / all >> corner[concave]');
  assert.equal(a.count, b.count);
  assert.ok(a.count > 0);
});

test('an unknown glyph filter is a teaching error, never zero matches', () => {
  assert.throws(() => parseSelector('glyphs(colour=red) / all >> corner'), (e) => e instanceof SelectorError && /Unknown glyph filter "colour=red"[\s\S]*case, category, subCategory/.test(e.message));
  assert.throws(() => parseSelector('glyphs(case=lower, has(corner[sharp])) / all >> corner'), /has\(\.\.\.\) or uses\(\.\.\.\) are not supported yet/);
  assert.throws(() => parseSelector('glyphs(case=tiny) / all >> corner'), /case is one of upper, lower/);
  assert.throws(() => parseSelector('a,b,case=lower / all >> corner'), /Unknown glyph filter "a"/, 'names and filters do not mix');
  assert.throws(() => parseSelector('glyphs(case, category=Letter) / all >> corner'), /glyphs\(case\): give case a value, as in glyphs\(case=lower\)/, 'a known filter with no value is told to take one');
  // What worked before still works, spelled as the vocabulary allows.
  assert.deepEqual(parseSelector('glyphs(case=lowercase) / all >> corner').glyphs, { filter: { case: 'lower' } }, 'a label resolves to its notation');
  assert.deepEqual(parseSelector('glyphs(case=Lower) / all >> corner').glyphs, { filter: { case: 'lower' } });
  assert.deepEqual(parseSelector('glyphs(letters, case=lower) / all >> corner').glyphs, { filter: { category: 'Letter', case: 'lower' } });
  assert.deepEqual(parseSelector('glyphs(subcategory=Lowercase) / all >> corner').glyphs, { filter: { subCategory: 'Lowercase' } });
  assert.deepEqual(parseSelector('letters / all >> corner').glyphs, { filter: { category: 'Letter' } });
  assert.deepEqual(parseSelector('a-c / all >> corner').glyphs, { names: ['a', 'b', 'c'] });
});

test('an enum value no element can have is refused; known values and aliases resolve', () => {
  assert.throws(() => parseSelector('n / all >> node[type=wobbly]'), /type is one of corner, smooth, tangent, g2, as in \[type=corner\]/);
  assert.throws(() => parseSelector('n / all >> node[type=line]'), /type is one of corner, smooth/, "a node's type is a node type, not a segment type");
  assert.equal(parseSelector('n / all >> segment[type=line]').preds[0].value, 'line');
  assert.equal(parseSelector('n / all >> path[direction=ccw]').preds[0].value, 'counterclockwise');
  assert.throws(() => parseSelector('n / all >> path[on=outer or counter]'), /One value per predicate/);
  assert.equal(parseSelector('n / all >> node[continuity=g2]').preds[0].value, 'G2');
  assert.equal(parseSelector('n / all >> segment[faces=outer]').preds[0].value, 'outside');
  assert.equal(parseSelector('n / all >> corner[side=inside]').preds[0].value, 'concave');
  for (const [id, m] of Object.entries(measures)) if (m.unit === 'enum') assert.ok(m.values?.length, `${id} lists its values`);
});

test('the model spelling "commit" of an export is refused and recorded as a failed line, as before', async () => {
  const s = fresh();
  s.state.exports.set('$p9', { format: 'otf' });
  await assert.rejects(runCommand(s, 'commit $p9'));
  assert.match(s.scriptText(), /# failed \(person\): commit \$p9/);
});

test('category also matches a subcategory the glyphs of the font carry, as before; one no glyph carries is refused', async () => {
  const s = fresh();
  const font = { ...s.font, glyphs: { ...s.font.glyphs, n: { ...s.font.glyphs.n, category: 'Letter', subCategory: 'Lowercase' } } };
  assert.deepEqual(scopeGlyphs(font, parseSelector('glyphs(category=Lowercase) / all >> corner').glyphs), ['n']);
  assert.deepEqual(scopeGlyphs(font, parseSelector('glyphs(category=lowercase) / all >> corner').glyphs), ['n'], 'matched without regard to case');
  assert.throws(() => scopeGlyphs(font, parseSelector('glyphs(category=Uppercase) / all >> corner').glyphs), /category is one of .*no glyph in this font has the subcategory Uppercase[\s\S]*Subcategories in this font: Lowercase/);
});

test('every CLI line the model tools spell, and every line derive records, uses only flags its command declares', async () => {
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const { registry } = await import('../src/kernel/index.js');
  const mt = createModelTools(registry);
  // A sample value for every property of a schema, and one input per value of each enum, so every branch of cli() that adds a flag runs.
  const sample = (/** @type {any} */ sc, depth = 0) => {
    if (!sc || depth > 3) return 'x';
    if (sc.enum) return sc.enum[0];
    const type = Array.isArray(sc.type) ? sc.type.find((t) => t !== 'null') : sc.type;
    if (type === 'boolean') return true;
    if (type === 'number' || type === 'integer') return 1;
    if (type === 'array') return [sample(sc.items, depth + 1)];
    if (type === 'object') return Object.fromEntries(Object.entries(sc.properties ?? {}).map(([k, v]) => [k, sample(v, depth + 1)]));
    return 'x';
  };
  let checked = 0;
  for (const def of mt.definitions()) {
    const props = def.input_schema.properties ?? {};
    const base = sample(def.input_schema);
    const inputs = [base, ...Object.entries(props).flatMap(([k, v]) => (/** @type {any} */ (v).enum ?? []).map((e) => ({ ...base, [k]: e })))];
    for (const input of inputs) {
      for (const view of [null, { glyph: 'n', master: 'Bold' }]) {
        let line;
        try { line = mt.cliLine(def.name, input, view); } catch { continue; } // an input cli() cannot spell is not a line it writes
        if (!line) continue;
        const sp = line.indexOf(' ');
        const cmd = (sp < 0 ? line : line.slice(0, sp)).toLowerCase();
        if (!Object.hasOwn(COMMAND_SPECS, cmd)) continue;
        assert.deepEqual(unknownFlags(cmd, sp < 0 ? '' : line.slice(sp + 1)), [], `${def.name} spells ${line}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 50, `checked ${checked} lines`);
  // derive's recorded line and its restore line carry every field of a recipe.
  const full = 'derive set m-light --angle 9 --style "Light Italic" --swap n=v --overlap keep --off --styleMapStyleName italic --ps Sample-LightItalic';
  assert.deepEqual(unknownFlags('derive', full.slice('derive '.length)), []);
});

test('a flag whose value is missing is named, and nothing happens', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'edit setWidth width=590 --propose -- Wider');
  const before = s.font;
  for (const [line, flag] of [
    ['accept $p1 --glyphs', '--glyphs'], ['accept $p1 --glyphs --except o', '--glyphs'], ['commit $p1 --except', '--except'],
    ['cuts --at', '--at'], ['cuts --r --master Bold', '--r'], ['cuts n --master', '--master'],
    ['tune t1 --glyph', '--glyph'], ['tune t1 --clear --depth 40', '--clear'], ['draw K --skeleton', '--skeleton'],
  ]) await assert.rejects(runCommand(s, line), (/** @type {any} */ e) => e.message.endsWith(`${flag} needs a value`), line);
  assert.equal(s.font, before);
  assert.equal(s.state.proposals.size, 1, 'the proposal is still open');
  assert.deepEqual((await runCommand(s, 'accept $p1 --glyphs n')).accepted, ['n']);
});

// #737. JSON has no Infinity, but JSON.parse('1e999') is one, so a line's JSON can hold it.
test('draw, apply, tune and edit refuse a number that is not finite by its path, and change nothing', async () => {
  const s = createSession({ font: teeFont(), glyph: 'T' });
  await s.tools.apply('inkTrap', ['nx4x8'], { depth: 15, aperture: 20 });
  const before = JSON.stringify(s.font), undo = s.tools.history().undo.length;
  const refused = async (/** @type {() => any} */ run, /** @type {RegExp} */ message) => {
    await assert.rejects(async () => run(), message);
    assert.equal(JSON.stringify(s.font), before, `${message}: the font is as it was`);
    assert.equal(s.tools.history().undo.length, undo);
  };
  const Q = (/** @type {string} */ x) => `{"case":"upper","width":0.7,"sides":["straight","straight"],"strokes":[{"points":[["stem/2",0],[${x},"H"]],"width":"stem","cap":"butt"}]}`;
  await refused(() => runCommand(s, `draw Q --skeleton '${Q('1e999')}'`), /addStroke: args\.points\[1\]\[0\]\S* must be a finite number, got Infinity/);
  await refused(() => s.tools.apply('inkTrap', ['nx2x8'], { depth: Infinity }), /params\.depth must be a finite number, got Infinity/);
  await refused(() => runCommand(s, `apply inkTrap 'T / all >> corner[concave]' --depth '{"Light":30,"Bold":1e999}'`), /params\.depth\.Bold must be a finite number, got Infinity/);
  await refused(() => s.tools.tune(['t1'], { set: { depth: Infinity } }), /set\.depth must be a finite number, got Infinity/);
  await refused(() => runCommand(s, `tune t1 --depth '{"Light":30,"Bold":1e999}'`), /set\.depth\.Bold must be a finite number, got Infinity/);
  await refused(() => runCommand(s, 'edit [{"op":"addAnchor","args":{"name":"top","x":{"Light":0,"Bold":1e999},"y":700}}] -- Anchor'), /addAnchor: args\.x\.Bold must be a finite number, got Infinity/);
});

test('undo still works on a font that already holds a number that is not finite (#737)', async () => {
  const font = structuredClone(createSampleFont());
  const point = font.glyphs.n.layers['m-light'].paths[0].points[0];
  point.x = NaN;
  const s = createSession({ font, glyph: 'n' });
  const x = () => s.font.glyphs.n.layers['m-light'].paths[0].points.map((/** @type {any} */ p) => p.x);
  const before = x();
  await runCommand(s, 'edit moveNodes ids=n4 dx=10 dy=0 -- Nudge');
  const moved = x();
  assert.notDeepEqual(moved, before);
  await runCommand(s, 'undo');
  assert.deepEqual(x(), before);
  await runCommand(s, 'redo');
  assert.deepEqual(x(), moved);
});

test('insertNode and splitPath refuse a place that is not finite in the words one master gets, on a curve and a line (#737)', async () => {
  const s = fresh();
  const { segmentsOf, segIdFor } = await import('../src/core/model.js');
  const path = s.font.glyphs.n.layers['m-light'].paths[0];
  const segments = ['cubic', 'line'].map((type) => segIdFor(path.points[/** @type {any} */ (segmentsOf(path).find((x) => x.type === type)).end].id));
  const before = JSON.stringify(s.font);
  const said = async (/** @type {string} */ op, /** @type {string} */ segment, /** @type {string} */ at, /** @type {string} */ more) => {
    let message = 'not refused';
    await assert.rejects(async () => runCommand(s, `edit [{"op":"${op}","args":{"segment":"${segment}","at":${at}}${more}}] -- Add`), (/** @type {any} */ err) => { message = err.message; return true; }, `${op} ${segment} ${at}`);
    return message;
  };
  for (const op of ['insertNode', 'splitPath']) for (const segment of segments) {
    for (const [at, words] of /** @type {[string, RegExp][]} */ ([['{"arc":1e999}', /args\.at\.arc=Infinity is above the maximum 1/], ['{"nearest":[1e999,0]}', /args\.at\.nearest\[0\] must be a finite number, got Infinity/]])) {
      const all = await said(op, segment, at, '');
      assert.match(all, words);
      assert.equal(all, await said(op, segment, at, ',"allMasters":false'), 'as in one master');
    }
  }
  assert.equal(JSON.stringify(s.font), before);
});
