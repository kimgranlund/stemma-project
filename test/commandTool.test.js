// The chat's command tool through its real entry, dispatch (docs/design/chat-commands.md, "The tool", #875).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { COMMAND_SPECS } from '../src/agent/commandSpecs.js';
import { replayScript } from '../src/agent/scriptFile.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { editedSinceDrawn } from '../src/core/skeleton.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { setup } from './support/files.js';

const tools = createModelTools(registry);
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const TRAPS = "find 'n / all >> corner[concave][sharp]' | apply inkTrap --depth 20";
/** @param {any} s @param {string} line @param {any} [turn] */
const send = async (s, line, turn = 3) => { const r = await tools.dispatch(s, 'command', { line }, { by: 'agent', turn }); return { ...r, value: /^[{[]/.test(String(r.content)) ? JSON.parse(/** @type {string} */ (r.content)) : r.content }; };
const steps = (/** @type {any} */ s) => s.state.undoStack.map((/** @type {any} */ e) => [e.label, e.by, e.turn]);
/** The script's lines after the ones a fresh session writes. @param {any} s */
const script = (s) => s.scriptText().split('\n').filter((/** @type {string} */ l) => !/^(# stemma|glyph n$|master Light$|$)/.test(l));

test('a line runs as the agent, is one undo step and is written down once', async () => {
  const s = fresh();
  assert.deepEqual((await send(s, 'metrics n --master Bold')).value, JSON.parse(JSON.stringify(await runCommand(fresh(), 'metrics n --master Bold'))));
  const r = await send(s, `${TRAPS} | check -- Traps`);
  assert.deepEqual([r.isError, r.cli], [false, `${TRAPS} | check -- Traps`]);
  await send(s, 'edit setWidth width=700 -- Wider', 4);
  assert.deepEqual(steps(s), [['Traps', 'agent', 3], ['Wider', 'agent', 4]]);
  assert.deepEqual(script(s), ['metrics n --master Bold', `${TRAPS} | check -- Traps`, 'edit setWidth width=700 -- Wider']);
  const copy = fresh();
  assert.deepEqual((await replayScript(s.scriptText(), { registry, run: (l, opts) => runCommand(copy, l, { record: false, ...opts }) })).failures, []);
  const drawn = (/** @type {any} */ x) => Object.values(x.font.glyphs).map((/** @type {any} */ g) => g.layers);
  assert.deepEqual(drawn(copy), drawn(s));
});

test('one that fails is written once as failed, and one that is refused is not written', async () => {
  const s = fresh(), before = s.font;
  for (const line of ['check n ; edit setWidth width=700 -- W', 'check n\nedit setWidth width=700 -- W', 'check n\u2028undo', '# by shell', '# note', '', 'render', 'explain inkTrap', 'reference {"action":"compare"}', 'command check n', 'find n / all >> corner | render', 'gesture [] -- x']) {
    const r = await send(s, line);
    assert.equal(r.isError, true, line);
    assert.doesNotMatch(String(r.cli), /[\n\r\u2028\u2029]/, 'the transcript keeps it on one line');
  }
  assert.deepEqual(script(s), []);
  assert.equal(s.takeHeld(), null, 'no # by mark waits for the next line');
  const r = await send(s, 'edit setWidth width=700 --glyph nope -- W');
  assert.match(String(r.content), /nope/);
  assert.equal(script(s).filter((/** @type {string} */ l) => l.includes('--glyph nope')).length, 1, s.scriptText());
  assert.match(String((await send(s, 'edit setWidth width=700')).content), /say why/);
  assert.equal(s.font, before);
});

test('what the policy holds waits for the designer, also in a pipeline, and is marked in the script', async () => {
  const s = fresh();
  assert.ok((await send(s, 'edit removeOverlap -- Clean')).value.proposal);
  s.font.settings.agent.reviewThreshold = { glyphs: 0 };
  assert.ok((await send(s, `${TRAPS} -- Traps`)).value.proposal);
  assert.deepEqual(steps(s), []);
  assert.deepEqual(script(s), ['# by agent', 'edit removeOverlap -- Clean', '# by agent', `${TRAPS} -- Traps`]);
  assert.ok([...s.state.proposals.values()].every((/** @type {any} */ p) => p.by === 'agent' && p.proposedIn === 3));
});

test('a plan stays a comment and a file step a file step', async () => {
  const { session } = setup();
  await send(session, 'edit setWidth width=700 --plan');
  await send(session, 'save');
  const typed = setup().session;
  await runCommand(typed, 'edit setWidth width=700 --plan', { by: 'agent' });
  await runCommand(typed, 'save', { by: 'agent' });
  assert.equal(session.scriptText(), typed.scriptText());
  assert.match(session.scriptText(), /^# .*--plan$/m);
});

test('a name from the font in quotes stays a name', async () => {
  const font = createSampleFont(), name = 'o width=900 -- wide ; delete Spare | undo';
  font.glyphs[name] = { ...structuredClone(font.glyphs.o), name };
  const s = createSession({ font, glyph: 'n' });
  assert.equal((await send(s, `edit setWidth width=650 --glyph "${name}" -- Set`)).isError, false);
  assert.equal(s.font.glyphs[name].layers['m-light'].width, 650);
  assert.equal(s.font.glyphs.o.layers['m-light'].width, font.glyphs.o.layers['m-light'].width);
  assert.deepEqual(Object.keys((await send(s, `metrics "${name}"`)).value.glyphs ?? { [name]: 1 }), [name]);
});

test('the system is set and redrawn through a line: small ones land, --propose waits, a large redraw is refused', async () => {
  const s = fresh();
  await send(s, 'system set stem=90 --case upper --master Light -- Lighter');
  assert.equal(JSON.stringify(s.font.settings.font.system), '{"masters":{"m-light":{"upper":{"stem":90}}}}');
  assert.deepEqual(steps(s), [['Lighter', 'agent', 3]], 'no glyph changes, so it lands');
  const was = JSON.stringify(s.font.settings.font.system), had = s.font;
  assert.equal((await send(s, 'system show --case upper')).isError, false);
  assert.equal(s.font, had, 'show is a read');
  assert.ok((await send(s, 'system set stem=95 --case upper --propose -- Heavier')).value.proposal);
  assert.equal(JSON.stringify(s.font.settings.font.system), was);
  const always = s.font.settings.agent.alwaysPropose;
  s.font.settings.agent.alwaysPropose = [...always, 'setSystem'];
  assert.ok((await send(s, 'system set stem=96 --case upper -- Heavier')).value.proposal, 'the font asks for a review of each');
  s.font.settings.agent.alwaysPropose = always;
  assert.equal(JSON.stringify(s.font.settings.font.system), was);
  for (const g of ['H', 'I']) assert.equal((await tools.dispatch(s, 'draw', { glyph: g, why: g }, { by: 'agent' })).isError, false);
  await send(s, 'system set stem=120 --case upper -- Heavier');
  const h = s.font.glyphs.H;
  s.font.settings.agent.reviewThreshold = { glyphs: 1 };
  const big = await send(s, 'system redraw -- Again');
  assert.equal(big.isError, true);
  assert.match(String(big.content), /Name fewer glyphs/);
  assert.equal(s.font.glyphs.H, h);
  const one = await send(s, 'system redraw H -- Again');
  assert.equal(one.isError, false, String(one.content));
  assert.notEqual(s.font.glyphs.H, h);
  assert.deepEqual(steps(s).at(-1).slice(0, 2), ['Again', 'agent']);
  assert.equal((await send(s, 'system redraw --plan')).isError, false, 'a plan changes nothing');
});

test('setSystem and setSkeleton are for a line: the policy table judges them there, and the edit tool refuses them', async () => {
  const s = fresh(), system = () => s.font.settings.font.system;
  const both = [{ op: 'setSystem', args: { case: 'upper', values: { stem: 90 } } }, { op: 'setSkeleton', args: { glyph: 'n', skeleton: null } }];
  for (const st of both) {
    assert.match(String((await tools.dispatch(s, 'edit', { steps: [st], why: 'x' }, { by: 'agent' })).content), /op must be one of/, st.op);
    // A caller of the session itself, past the tool's check, is told where it runs.
    assert.throws(() => s.asCaller('agent', () => s.tools.edit([st], { why: 'x' })), new RegExp(`Give it to command as a line, such as edit ${st.op}`));
  }
  const PART = 'edit setSystem parts={"foot":{"strokes":[{"points":[[0,"stem/2"],["W","stem/2"]],"width":"stem"}]}} -- A foot';
  const part = await send(s, PART);
  assert.equal(part.value.applied, true, String(part.content));
  assert.ok(system().parts.foot);
  assert.ok((await send(s, 'propose setSystem parts={"foot":null} -- No foot')).value.proposal);
  assert.ok(system().parts.foot, 'held');
  await tools.dispatch(s, 'draw', { glyph: 'H', why: 'H' }, { by: 'agent' });
  s.font.settings.agent.alwaysPropose = [...s.font.settings.agent.alwaysPropose, 'setSystem', 'setSkeleton'];
  for (const line of ['edit setSystem parts={"foot":null} -- No foot', 'edit setSkeleton glyph=H skeleton=null -- Forget']) assert.ok((await send(s, line)).value.proposal, `${line}: the font asks for a review of each`);
  assert.match(s.tools.describe('setSystem').note, /in a command line/);
});

test('a skeleton given for an outline it did not draw counts as edited, so a redraw leaves the outline and names the glyph', async () => {
  const SK = '{"case":"lower","width":"stem","sides":["straight","straight"],"strokes":[{"points":[["stem/2",0],["stem/2","H"]],"width":"stem"}]}';
  for (const drawn of [false, true]) {
    const s = fresh();
    if (drawn) await send(s, 'draw n --replace -- n');
    assert.equal((await send(s, `edit setSkeleton glyph=n skeleton=${SK} -- A skeleton`)).value.applied, true);
    await send(s, 'draw I -- I');
    await send(s, 'system set stem=100 -- Stem');
    const was = s.font.glyphs.n.layers;
    const r = await send(s, 'system redraw -- Again');
    assert.equal(r.isError, false, String(r.content));
    assert.deepEqual(r.value.redrawn, ['I']);
    assert.deepEqual(r.value.skipped, [{ glyph: 'n', masters: ['Light', 'Bold'], reason: 'edited since drawn' }]);
    assert.equal(s.font.glyphs.n.layers, was);
    // Named, it is refused, since there is no drawing to tell its hand work from; with --fresh it is drawn from the skeleton, and then it is as drawn.
    assert.match(String((await send(s, 'system redraw n -- From it')).content), /never drawn from its skeleton/);
    assert.deepEqual((await send(s, 'system redraw n --fresh -- From it')).value.redrawn, ['n']);
    assert.deepEqual((await send(s, 'system redraw -- All')).value.skipped, []);
    for (const by of /** @type {const} */ (['agent', 'person'])) await assert.rejects(async () => runCommand(s, `edit setSkeleton glyph=n skeleton=${SK} drawn=true -- Said so`, { by }), /drawn is for draw and system redraw to say/);
  }
  // A saved UFO glyph keeps it so.
  const s = fresh();
  await send(s, `edit setSkeleton glyph=n skeleton=${SK} -- A skeleton`);
  const g = s.font.glyphs.n, read = readGlif(writeGlif(g, g.layers['m-light']), 'm-light');
  assert.deepEqual(editedSinceDrawn({ ...g, skeleton: read.glyphFields.skeleton }, s.font), ['Light', 'Bold']);
});

test('command LINE typed is the line it is given, with the tool\'s refusals, for the designer too', async () => {
  const s = fresh();
  await runCommand(s, 'command edit setWidth width=700 -- Wider');
  assert.deepEqual(s.state.undoStack.map((/** @type {any} */ e) => [e.label, e.by]), [['Wider', 'person']]);
  assert.deepEqual(script(s), ['edit setWidth width=700 -- Wider'], 'the line itself, once');
  await assert.rejects(runCommand(s, 'command render'), /does not run in this tool/);
  await assert.rejects(runCommand(s, 'command'), /Give a command/);
  await runCommand(s, 'command check n', { record: false });
  assert.deepEqual(script(s), ['edit setWidth width=700 -- Wider']);
  await assert.rejects(runCommand(s, 'command check n ; undo'), /Give one command, or one pipeline/);
  await runCommand(s, 'command edit setWidth width=710 -- Wider still', { by: 'agent', turn: 7 });
  assert.deepEqual(steps(s).at(-1), ['Wider still', 'agent', 7]);
});

test('the lines a command\'s page shows run as they are written', async () => {
  const shown = Object.entries(COMMAND_SPECS).filter(([, spec]) => spec.forms);
  assert.deepEqual(shown.map(([cmd]) => cmd).sort(), ['gap', 'interpolate', 'masters', 'scene', 'system']);
  for (const [cmd, { forms }] of shown) {
    const page = fresh().tools.describe(cmd);
    assert.deepEqual((page.commandLine ?? page).forms, forms, cmd);
    const font = createSampleFont();
    for (const name of ['H', 'O', 'A', 'V']) font.glyphs[name] = { ...structuredClone(font.glyphs.o), name, unicodes: [name.charCodeAt(0)] };
    const s = createSession({ font, glyph: 'n' });
    if (cmd === 'gap') await send(s, 'scene proof non');
    if (cmd === 'system') await send(s, 'draw n --replace -- One to redraw');
    for (const line of forms ?? []) { const r = await send(s, line); assert.equal(r.isError, false, `${line}: ${r.content}`); }
  }
});

test('a command that keeps no why refuses one after --, and names the line without it', async () => {
  for (const [line, without] of [['new Zed -- Start', 'new Zed'], ['new "Zed" --master Regular -- Start', 'new "Zed" --master Regular'], ['open Spare -- Look', 'open Spare'], ['restore Before -- Back', 'restore Before'], ['reject $p1 -- Not now', 'reject $p1']]) {
    const { session } = setup();
    for (const l of ['save', 'save --as Spare', 'open "Stemma Test"', 'checkpoint Before', 'propose setWidth width=700 -- Wider', 'save']) await runCommand(session, l);
    const before = session.font, lines = session.scriptText();
    const r = await send(session, line);
    assert.equal(r.isError, true, line);
    assert.ok(String(r.content).includes(`takes no why. Write ${without}, or`), String(r.content));
    assert.equal(session.font, before);
    assert.equal(session.state.proposals.size, 1);
    assert.notEqual(session.scriptText(), lines, 'written as failed');
    if (line.startsWith('reject')) assert.equal((await send(session, without)).isError, false);
  }
  const { session } = setup();
  await runCommand(session, 'save');
  assert.equal((await send(session, 'new "Zed -- Start"')).isError, false);
  assert.equal(session.font.familyName ?? session.font.family, 'Zed -- Start', 'in quotes it is a name');
});

test('a skill by name, a text that swallows a second command and a stray why are refused with what to do', async () => {
  const s = fresh(), { scene } = s.state;
  for (const line of ['skill ink-traps', 'skill "ink-traps"', '/skill ink-traps']) assert.match(String((await send(s, line)).content), /skill with a name does not run in this tool: .*call the skill tool/, line);
  for (const line of ['skill', 'skills traps']) assert.equal((await send(s, line)).isError, false, line);
  assert.match(String((await send(s, 'describe skill')).content), /with a name not in a line the agent runs/);
  for (const line of ['scene proof HOH ; edit setWidth width=700 -- W', 'scene proof HOH; edit setWidth width=700 -- W', 'scene proof HOH | edit setWidth width=700 -- W', 'define stem ; undo', 'view --glyph o ; undo']) assert.match(String((await send(s, line)).content), /in quotes\. Run the next command in a call of its own/, line);
  assert.equal(s.state.scene, scene, 'nothing ran');
  assert.deepEqual(script(s).filter((/** @type {string} */ l) => /scene|define|view/.test(l)), []);
  const quoted = await send(s, 'scene proof "HOH ; n | o"');
  assert.equal(quoted.value.proofText, 'HOH ; n | o');
  assert.equal((await send(s, 'ask {"question":"One ; or | two?","choices":["a","b"]}')).isError, false);
  const stray = await tools.dispatch(s, 'command', { line: 'edit setWidth width=700', why: 'Wider' }, { by: 'agent' });
  assert.match(String(stray.content), /leave out why; an edit says it in its line, after --/);
  assert.match(String((await tools.dispatch(s, 'command', { line: 'check n', note: 'x' }, { by: 'agent' })).content), /input\.note is not a known argument/);
});

test('a scene line with a text takes no why, and system set and name label their step without one', async () => {
  const s = fresh(), { proofText } = s.state;
  for (const line of ['scene proof "nn;oo" -- Why', 'scene proof nn -- Why', 'scene PROOF nn -- Why', 'scene line nn -- Why', 'scene line "nn" --at 1 -- Why', 'scene trace nn -- Why']) assert.match(String((await send(s, line)).content), /^scene takes no why\. Write scene .*, or put a name or a text that holds -- in quotes\.$/, line);
  assert.equal(s.state.proofText, proofText);
  assert.equal((await send(s, 'scene proof "nn -- oo"')).value.proofText, 'nn -- oo');
  assert.match(String((await send(s, 'scene line nn --at 1 -- Why')).content), /Write scene line nn --at 1, or put/);
  assert.equal((await send(s, 'scene trace "nn -- oo"')).value.text, 'nn -- oo');
  assert.equal((await send(s, 'scene line "n--n -- o"')).isError, false);
  assert.equal(s.state.lineText, 'n--n -- o');
  // The scene lines that take no text are as they were.
  for (const line of ['scene show metrics off -- Hide them', 'scene inspect compare auto -- x']) assert.equal((await send(s, line)).isError, false, line);
  assert.deepEqual([...s.state.hidden], ['metrics']);
  for (const line of ['system set stem=90 --case upper --master Bold', 'system set stem=null curve=0.6 terminal=null', 'system name barHeight=H*0.52 --case upper', 'system set stem=92 --master m-bold', 'system set stem=93 --master bold', 'system set stem=91 -- Mine']) assert.equal((await send(s, line)).isError, false, line);
  assert.deepEqual(steps(s).map(([label]) => label), ['Set stem=90 in the system spec (upper, Bold)', 'Set stem=null curve=0.6 terminal=null in the system spec', 'Name barHeight=H*0.52 in the system spec (upper)', 'Set stem=92 in the system spec (Bold)', 'Set stem=93 in the system spec (Bold)', 'Mine']);
});

test('two edits in a pipeline: the tool is told a call each, the shell a line each', async () => {
  const line = 'edit setWidth width=700 | edit setWidth width=710 -- W', s = fresh();
  const said = String((await send(s, line)).content);
  assert.match(said, /Run each edit in a call of its own\./);
  assert.doesNotMatch(said, /;/);
  await assert.rejects(runCommand(s, line), /on its own line, or join the lines with ;/);
});
