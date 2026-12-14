// The command table's declarations (src/agent/commandSpecs.js) and the strict selector errors:
// every command is declared, an unknown flag is refused before anything runs, and a selector part
// that would match nothing silently (an unknown glyph filter or enum value) is a teaching error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand, COMMAND_TABLE } from '../src/agent/cli.js';
import { COMMAND_SPECS, commandSpec, unknownFlags } from '../src/agent/commandSpecs.js';
import { parseSelector, SelectorError } from '../src/select/selector.js';
import { measures } from '../src/measure/index.js';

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
    for (const [flag, kind] of Object.entries(spec.flags ?? {})) assert.ok(kind === 'bool' || kind === 'value', `${cmd} --${flag}: ${kind}`);
  }
  assert.equal(commandSpec('propose').name, 'edit');
});

test('a flag the command does not take is refused before anything changes', async () => {
  const s = fresh();
  const before = JSON.stringify(s.font);
  await assert.rejects(runCommand(s, 'edit moveNodes ids=n4 dx=10 --propse -- typo'), /edit: unknown option --propse; it is not an option of edit\. edit takes --propose, .*--glyph <value>/);
  await assert.rejects(runCommand(s, 'check --strict'), /check: unknown option --strict.*check takes no options/);
  await assert.rejects(runCommand(s, 'metrics n --masters Bold'), /--master <value>/);
  await assert.rejects(runCommand(s, 'metrics n --master=Bold'), /write --master=Bold as --master Bold, with a space/);
  assert.equal(JSON.stringify(s.font), before);
  // The refused line is in the script as a failed act, so a replay shows what was tried.
  assert.match(s.scriptText(), /# failed \(person\): .*--propse/);
});

test('flags a command declares still work, the why after -- is not read, and params pass through', async () => {
  const s = fresh();
  assert.deepEqual(unknownFlags('edit', 'moveNodes ids=n4 --propose -- --not-a-flag'), []);
  assert.deepEqual(unknownFlags('apply', 'inkTrap $c1 --depth 0.5stem'), [], 'apply takes treatment parameters as flags');
  assert.deepEqual(unknownFlags('edit', 'moveNodes dx=-10 "--quoted"'), [], 'a negative number or a quoted word is not a flag');
  assert.deepEqual(unknownFlags('edit', '[{"op":"moveNodes","args":{"ids":["n4"],"dx":0,"dy":8}}, "--x"]'), [], 'a JSON body has no flags');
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
