// One way to quote a word on the command line (#705): what a writer prints, every reader reads back.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { quoteWord, jsonWord, wordsOf, isFlag, unquote, takeOption } from '../src/core/words.js';
import { splitWhy, splitTop } from '../src/agent/pipeline.js';
import { unknownFlags, takeFlags } from '../src/agent/commandSpecs.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const VALUES = ['n', 'Bold', '0.5stem', "it's", "'tis", 'say "x"', '"x"', "'x'", `it's "x"`, `"it's"`, `a='b'`, `k="v w"`, '--x', '--propose', '--', '-5', '|', ';',
  'a | b', 'a ; b', 'a -- b', '-- b', 'a --', ' -- -- ', 'a -- -- b', '-- -- --', 'a\t--\tb', 'a\u00a0--\u00a0b', 'a --- b', 'x --master Bold', '$a', 'k=$a', '$a & $b', 'a=b', '(a', 'a)', '[', '{', '(a) b', '{"Light":40}', '{"a b":[1,2]}',
  '{"a":"("}', `{"a":"it's"}`, 'two  spaces', ' led', 'a\nb', 'a\r\nb', 'a\tb', '\\u0022', 'x\\u0022 y', '\\u005cu0022', 'ends \\', '\\', 'é ✓', '/n /o'];

test('a value written with quoteWord is one word that every reader steps over and reads back (#705)', () => {
  for (const v of ['', ...VALUES]) {
    const word = quoteWord(v), line = `x ${word} --master Bold -- why | not ; split`;
    const read = wordsOf(`x ${word} y`);
    assert.deepEqual(read.map((w) => w.text), ['x', v, 'y'], word);
    assert.equal(isFlag(read[1]), false, word);
    assert.equal(unquote(word), v, word);
    assert.ok(!/[\r\n]/.test(word), 'a line stays one line');
    assert.deepEqual(splitWhy(line), { body: `x ${word} --master Bold`, why: 'why | not ; split', has: true });
    assert.deepEqual(line.split(/\s+--\s+/).slice(0, 1), [`x ${word} --master Bold`]);
    for (const ch of ['|', ';']) assert.equal(splitTop(`x ${word} y ${ch} z`, ch).length, 2, word);
    assert.deepEqual(unknownFlags('find', `x ${word}`), []);
    assert.equal(takeFlags(`x ${word} y`, ['x', 'propose']).rest, `x ${word} y`);
    assert.deepEqual(takeOption(`x ${word} --master ${word} y`, 'master'), { value: v, rest: `x ${word} y` });
    // Inside a JSON body too.
    const body = jsonWord([{ text: v }]);
    assert.deepEqual(JSON.parse(body), [{ text: v }]);
    assert.equal(`${body} -- why`.split(/\s+--\s+/)[0], body);
    assert.equal(/\s--/.test(body), false);
  }
  // What needs no quotes has none, so ordinary lines look as they did.
  for (const v of ['n', 'Bold', '0.5stem', '-5', 'a=b', '/n/o', '{"Light":40}', '{"a":{"b":[1]}}']) assert.equal(quoteWord(v), v);
  assert.equal(quoteWord('A B'), '"A B"');
});

test('typed words read as they always did: only the six escapes inside quotes are new (#705)', () => {
  const texts = (/** @type {string} */ s) => wordsOf(s).map((w) => w.text);
  assert.deepEqual(texts(`a familyName="Stemma Sans" width={"Light":40} "x y" 'a "b"'`), ['a', 'familyName=Stemma Sans', 'width={"Light":40}', 'x y', 'a "b"']);
  assert.deepEqual(texts("Kim's own"), ["Kim's", 'own']);
  assert.deepEqual(texts('"C:\\new" "\\u0041" \\u0022 k="\\u0022"'), ['C:\\new', '\\u0041', '\\u0022', 'k="']);
  assert.deepEqual(wordsOf('--a "--a"').map(isFlag), [true, false]);
});

/** A session whose project store and view calls are written down. */
function session() {
  const font = createSampleFont();
  font.masters.find((/** @type {any} */ m) => m.id === 'm-bold').name = 'Extra Bold';
  const s = createSession({ font, glyph: 'n' });
  /** @type {any[]} */
  const got = [];
  for (const name of ['sample', 'project', 'derive', 'interpolate', 'view', 'apply', 'tune', 'draw', 'edit', 'metrics', 'uses', 'kerning', 'spacing', 'landmarks', 'cuts', 'measure', 'system', 'answer', 'reference', 'ask', 'ticket', 'writeSkill', 'anatomy']) {
    /** @type {any} */ (s.tools)[name] = (/** @type {any[]} */ ...args) => { got.push(args); return {}; };
  }
  /** @type {any} */ (s).files = { sample: (/** @type {any} */ i) => { got.push([i]); return {}; }, compare: (/** @type {any} */ i) => { got.push([i]); return {}; } };
  return { s, got };
}

test('a tool call\'s line carries names and texts whole through the command line (#705)', async () => {
  const tools = createModelTools(registry);
  const line = (/** @type {string} */ name, /** @type {any} */ input) => /** @type {string} */ (tools.cliLine(name, input, { glyph: 'n', master: 'Extra Bold' }));
  const back = async (/** @type {string} */ text) => { const { s, got } = session(); await runCommand(s, text); assert.equal(got.length, 1, text); return got[0]; };
  for (const v of VALUES) {
    const said = `for ${JSON.stringify(v)}`;
    const [saved] = await back(line('sample', { action: 'save', name: v, text: v, group: v }));
    assert.deepEqual([saved.name, saved.text, saved.group], [v, v, v], said);
    assert.equal((await back(line('sample', { action: 'recall', name: v })))[0].name, v, said);
    assert.equal((await back(line('sample', { action: 'compare', text: v })))[0].text, v, said);
    assert.equal((await back(line('sample', { action: 'trace', text: v })))[0].text, v, said);
    assert.equal((await back(`sample delete ${quoteWord(v)}`))[0].name, v, said);
    for (const action of ['copy', 'checkpoint', 'restore']) assert.equal((await back(line('project', { action, name: v })))[0].name, v, `${action} ${said}`);
    assert.equal((await back(line('project', { action: 'open', project: v })))[0].project, v, said);
    const [made] = await back(line('project', { action: 'new', name: v, master: v, chars: v }));
    assert.deepEqual([made.name, made.master, made.chars], [v, v, v], said);
    assert.equal((await back(line('project', { action: 'export', format: 'otf', only: v })))[0].only, v, said);
    const [set] = await back(line('derive', { action: 'set', target: v, styleName: v }));
    assert.deepEqual([set.target, set.styleName], [v, v], said);
    assert.equal((await back(line('interpolate', { glyph: 'n', at: [v] })))[1].at, v, said);
    assert.equal((await back(`interpolate --text ${quoteWord(v)}`))[1].text, v, said);
    const [view] = await back(line('view', { proofText: v, master: v }));
    assert.deepEqual([view.proofText, view.master], [v, v], said);
    assert.equal((await back(line('cuts', { glyph: 'n', master: v })))[1].master, v, said);
    for (const name of ['metrics', 'uses', 'kerning', 'spacing']) {
      const args = await back(line(name, { ...(name === 'uses' ? { glyph: 'n' } : name === 'spacing' ? { action: 'status', glyphs: ['n'] } : { glyphs: ['n'] }), master: v }));
      assert.equal((args[1] ?? args[0]).master, v, `${name} ${said}`);
    }
    assert.equal((await back(line('landmarks', { glyph: 'n', reference: v })))[1].reference, v, said);
    assert.equal((await back(`system show --master ${quoteWord(v)}`))[1].master, v, said);
    assert.equal((await back(line('apply', { treatment: 'inkTrap', target: '$a', params: { note: `${v}.` }, why: `${v}.` })))[2].note, `${v}.`, said);
    assert.equal((await back(line('apply', { treatment: 'inkTrap', target: '$a', why: `${v}.` })))[3].why, `${v}.`, said);
    const skill = await back(line('writeSkill', { action: 'create', text: v, why: v }));
    assert.deepEqual([skill[0], skill[1].text, skill[1].why], ['create', v, v], said);
    const piece = await back(`system score --piece ${quoteWord(v)}`);
    assert.equal(piece[1].piece, v, said);
    const skeleton = { strokes: [{ note: v }] };
    assert.deepEqual(JSON.parse((await back(line('draw', { glyph: 'n', skeleton })))[1].skeleton), skeleton, said);
    // JSON bodies: the steps, the glyph and master beside them, and the why after.
    const { s, got } = session();
    const steps = [{ op: 'setGlyphNote', args: { note: v } }];
    await runCommand(s, `edit ${jsonWord(steps)} --glyph ${quoteWord(v)} --master ${quoteWord(v)} -- the why`);
    assert.deepEqual([got[0][0], got[0][1].glyph, got[0][1].master, got[0][1].why], [steps, v, v, 'the why'], said);
    assert.ok(line('edit', { steps, why: 'x' }).startsWith(`edit ${jsonWord(steps)} --glyph n --master "Extra Bold"`));
    for (const name of ['ask', 'ticket', 'reference']) assert.equal((await back(line(name, { question: v })))[0].question, v, `${name} ${said}`);
  }
  // A why after an unmatched bracket is still the why.
  for (const ch of ['(', '[', '{']) {
    const { s, got } = session();
    await runCommand(s, `edit createGlyph glyph=paren char=${ch} -- the paren`);
    assert.deepEqual([got[0][0][0].args.char, got[0][1].why], [ch, 'the paren']);
  }
});

test('the script names the glyph and master in view whatever they are called (#705)', async () => {
  for (const name of ['--x', 'a "b"', `it's "c" -- d`]) {
    const font = createSampleFont();
    font.masters.find((/** @type {any} */ m) => m.id === 'm-bold').name = name;
    font.glyphs[name] = { ...structuredClone(font.glyphs.o), name };
    const s = createSession({ font: structuredClone(font), glyph: 'n' });
    s.canvas.setGlyph(name);
    s.canvas.setMaster('m-bold');
    await runCommand(s, 'find corner');
    const again = createSession({ font, glyph: 'n' });
    for (const l of s.scriptText().split('\n').filter(Boolean)) await runCommand(again, l);
    assert.deepEqual([again.state.glyph, again.state.master], [name, 'm-bold'], s.scriptText());
  }
});

test('the session script\'s own lines and a scene\'s text read back (#705)', async () => {
  const font = createSampleFont();
  font.masters.find((/** @type {any} */ m) => m.id === 'm-bold').name = `The "B" isn't -- thin`;
  const s = createSession({ font, glyph: 'n' });
  s.canvas.setMaster('m-bold');
  await runCommand(s, 'find corner');
  const script = s.scriptText();
  const again = createSession({ font: structuredClone(font), glyph: 'n' });
  for (const l of script.split('\n').filter(Boolean)) await runCommand(again, l);
  assert.equal(again.state.master, 'm-bold', script);
  for (const v of VALUES.filter((x) => x.trim() === x)) {
    await runCommand(s, `scene proof ${quoteWord(v)}`);
    assert.equal(s.state.proofText, v);
  }
  // A quoted selector, a quoted comparison source, a quoted flag-like glyph, and a gesture's own steps.
  assert.deepEqual((await runCommand(s, `find ${quoteWord("n / all >> corner")}`)).count, (await runCommand(s, 'find n / all >> corner')).count);
  assert.equal((await runCommand(s, 'find "all / all >> corner\\u000a"')).count, (await runCommand(s, 'find all / all >> corner')).count, 'the escapes are read in a quoted selector');
  // A quoted word is never an option, and an option given nothing is refused, not left out.
  await assert.rejects(runCommand(s, 'system show "--case"'), /unexpected --case/);
  for (const l of ['metrics n --master ""', 'uses n --master ""', 'kerning --master ""', 'spacing n --master ""', 'landmarks n --reference ""']) await assert.rejects(runCommand(s, l), /No master/i, l);
  await runCommand(s, `scene inspect compare ${quoteWord(font.masters[1].name)}`);
  assert.equal(s.state.inspect.compare, 'm-bold');
  await assert.rejects(runCommand(s, 'explain inkTrap --depth 20 --on "--x"'), (/** @type {any} */ e) => !/needs a value/.test(e.message) && /--x/.test(e.message));
  s.canvas.commitSteps([{ op: 'addAnchor', args: { name: 'a -- b', x: 10, y: 10 } }], 'Anchor');
  const gesture = /** @type {string} */ (s.scriptText().split('\n').filter(Boolean).pop());
  assert.match(gesture, /^gesture /);
  assert.equal(gesture.split(/\s+--\s+/).length, 2, gesture);
  const shown = await runCommand(s, `explain inkTrap --depth 20 --on n --master ${quoteWord(font.masters[1].name)}`);
  assert.ok(shown);
});
