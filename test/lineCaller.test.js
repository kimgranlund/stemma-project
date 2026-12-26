// A command line runs as its caller (#875; docs/design/chat-commands.md, "A line runs as its caller"): the caller
// decides what a line may do, never the word, in every part and stage, and never across a wait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand, runToolLine } from '../src/agent/cli.js';
import { replayScript, HELD_MARK } from '../src/agent/scriptFile.js';
import { COMMAND_SPECS } from '../src/agent/commandSpecs.js';
import { registry } from '../src/kernel/index.js';
import { asksDesigner } from '../src/agent/commitTools.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { setup } from './support/files.js';

const tools = createModelTools(registry);
const GUESTS = /** @type {const} */ (['agent', 'mcp', 'web']);
const SKILL = JSON.stringify({ action: 'create', why: 'Traps', text: '---\nname: zz-traps\ndescription: Does a thing.\ntags: [treatment:ink-trap]\ntools: [find]\n---\nStep one.\n' });
const DRAG = '[{"op":"moveNodes","args":{"ids":["n2"],"dx":0,"dy":8}}]';
const TRAPS = "find 'n / all >> corner[concave][sharp]' | apply inkTrap --depth 20";

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
/** @param {any} s @param {string} by @param {string} line */
const heldAs = (s, by, line) => s.asCaller(by, () => runCommand(s, line), { untilSettled: true });
/** @param {() => Promise<any>} fn @returns {Promise<string | null>} the error, or null when it ran */
const errorOf = async (fn) => { try { await fn(); return null; } catch (err) { return String(/** @type {any} */ (err).message); } };
/** Let what waits go on, one turn of the promise queue at a time, until a condition holds. @param {() => boolean} until */
const drain = async (until) => { for (let i = 0; i < 500 && !until(); i++) await Promise.resolve(); assert.ok(until(), 'the moment waited for came'); };

/**
 * The designer's own steps: the lines before it, the line, and what CI gets, as before this change (null: it runs).
 * part: the step is part of a command that is anyone's; act: no step, but an act every line of the agent needs or lacks;
 * eval: the case in evals/geometric.json (line-agent-…) that runs it as the agent.
 * @type {Record<string, { before: string[], line: string, eval: string, ci: RegExp | null, part?: boolean, act?: boolean }>}
 */
const STEPS = {
  'delete a project': { before: ['save', 'save --as Spare', 'open @first'], line: 'delete Spare --permanently', eval: 'delete', ci: /CI may not delete a project/ },
  'free storage': { before: ['save', 'save --as Spare', 'open @first', 'delete Spare'], line: 'storage free', eval: 'storage-free', part: true, ci: /CI may not free storage/ },
  'open over unsaved changes': { before: ['save', 'edit setWidth width=640 -- w'], line: 'open @first --discard', eval: 'open-discard', part: true, ci: /CI may not open another project/ },
  'open over unsaved changes, in the tool\'s spelling': { before: ['save', 'edit setWidth width=640 -- w'], line: 'project open @first --discard', eval: 'open-discard', part: true, ci: /CI may not open another project/ },
  'a new family over unsaved changes': { before: ['edit setWidth width=640 -- w'], line: 'new Zed --discard', eval: 'new-discard', part: true, ci: /CI may not start a new family/ },
  'answer a question': { before: ['ask {"question":"Which?","choices":["a","b"]}'], line: 'answer $q1 1', eval: 'answer', ci: null },
  'answer with a variant': { before: ['propose setWidth width=640 -- a', 'propose setWidth width=650 -- b', 'ask {"question":"Which?","variants":["$p1","$p2"]}'], line: 'answer $q1 1', eval: 'answer', ci: /CI may not reject a proposal/ },
  'accept an export': { before: ['export otf --propose'], line: 'accept $p1', eval: 'accept-export', part: true, ci: /CI may not accept an export/ },
  'accept a skill': { before: [`writeSkill ${SKILL}`], line: 'accept $p1', eval: 'accept-skill', part: true, ci: /CI may not accept an export/ },
  'confirm tags': { before: ['anatomy n --tag -- Endings'], line: 'accept $p1', eval: 'confirm-tags', part: true, ci: /CI may not accept a proposal/ },
  'delete a sample': { before: ['sample save EVE EVE'], line: 'sample delete EVE', eval: 'sample-delete', part: true, ci: null },
  'a canvas drag': { before: [], line: `gesture ${DRAG} -- Drag`, eval: 'gesture', ci: /CI may not run a canvas gesture/ },
  'an edit without a why': { before: [], line: 'edit setWidth width=640', eval: 'edit-no-why', act: true, ci: /CI may not edit the font/ },
  'a proposal without a why': { before: [], line: 'propose setWidth width=640', eval: 'edit-no-why', act: true, ci: /CI may not edit the font/ },
};

/** A project with a step's lines run by the designer, its line, and what it could change. @param {{ before: string[], line: string }} step */
async function ready({ before, line }) {
  const { session, rootFS, downloads, run } = setup();
  let first = '';
  const spell = (/** @type {string} */ l) => l.replace('@first', JSON.stringify(first));
  for (const l of before) { await run(spell(l)); if (l === 'save') first = (await run('projects'))[0].name; }
  const { state } = session;
  const seen = () => JSON.stringify({
    font: session.font, undo: state.undoStack.map((/** @type {any} */ e) => e.label), open: [...state.proposals.keys(), ...state.exports.keys()],
    questions: [...state.questions.values()].map((q) => q.status), samples: session.files.sample({ action: 'list' }).samples, downloads: downloads.length,
    files: [...rootFS.files.keys()].sort().filter((/** @type {string} */ f) => !/lock/i.test(f)),
  });
  return { session, line: spell(line), seen };
}

test('the designer\'s steps are refused to the agent, an MCP client and a web page, and change nothing', async () => {
  for (const [name, step] of Object.entries(STEPS)) for (const by of GUESTS) {
    const { session, line, seen } = await ready(step);
    const was = seen();
    // As the tool runs a line, and as a replay does, which knows no tool.
    assert.ok(await errorOf(() => runToolLine(session, line, { by })), `${name}, ${by}: refused in the tool's line`);
    assert.equal(seen(), was, `${name}, ${by}: nothing changed`);
    if (by === 'agent') {
      assert.equal((await tools.dispatch(session, 'command', { line }, { by })).isError, true, `${name}: refused in the chat's own call`);
      assert.equal(seen(), was, `${name}: nothing changed by that call`);
    }
    const said = await errorOf(() => heldAs(session, by, line));
    assert.ok(said, `${name}, ${by}: refused in a replay`);
    assert.equal(seen(), was, `${name}, ${by}: nothing changed in a replay`);
  }
});

test('the same lines run for the designer and the shell, and CI gets what it got', async () => {
  for (const [name, step] of Object.entries(STEPS)) {
    for (const by of ['person', 'shell']) {
      const { session, line, seen } = await ready(step);
      const was = seen();
      assert.equal(await errorOf(() => heldAs(session, by, line)), null, `${name}, ${by}`);
      assert.notEqual(seen(), was, `${name}, ${by}: it did something`);
      assert.ok(await errorOf(() => heldAs(session, by, 'edit setWidth glyph=nope width=1 -- x')));
      assert.doesNotMatch(session.scriptText(), /# by|\(shell\)/, `${name}, ${by}: written as the person's, a failed line too`);
    }
    const { session, line } = await ready(step);
    const said = await errorOf(() => heldAs(session, 'ci', line));
    if (step.ci) assert.match(String(said), step.ci, `${name}, CI`);
    else assert.equal(said, null, `${name}, CI`);
  }
});

test('an export a line asks for waits for the designer, and a web page gets none', async () => {
  for (const by of GUESTS) {
    const { session, downloads } = setup();
    const said = await errorOf(() => runToolLine(session, 'export otf', { by }));
    assert.equal(downloads.length, 0, by);
    assert.equal(session.state.exports.size, by === 'web' ? 0 : 1, by);
    if (by === 'web') assert.match(String(said), /may not write a font file/);
    else assert.match(session.scriptText(), new RegExp(`^# by ${by}\\nexport otf$`, 'm'), 'marked, so a replay as the shell writes no file');
  }
});

test('the caller holds in every part and stage after a wait, and each held act is marked', async () => {
  const s = fresh();
  const [, r] = await runCommand(s, 'find n / all >> corner ; edit removeOverlap -- Clean', { by: 'agent', turn: 4 });
  assert.ok(r.proposal, 'held in the second part');
  assert.equal(s.state.proposals.get(r.proposal).proposedIn, 4, 'with the chat\'s request number');
  assert.match(s.scriptText(), /^# by agent\nedit removeOverlap -- Clean$/m);
  await runCommand(s, 'status ; edit setWidth width=640 -- Wider', { by: 'agent', turn: 4 });
  const step = s.state.undoStack.at(-1);
  assert.deepEqual([step.label, step.by, step.turn], ['Wider', 'agent', 4]);

  const p = fresh();
  p.font.settings.agent.reviewThreshold = { glyphs: 0 };
  const big = await runToolLine(p, `${TRAPS} -- Traps`, { by: 'agent' });
  assert.ok(big.proposal, 'the second stage is judged as the agent\'s');
  assert.match(p.scriptText(), /^# by agent\nfind .* \| apply inkTrap --depth 20 -- Traps$/m);
  const direct = fresh();
  await runToolLine(direct, `${TRAPS} | check -- Traps`, { by: 'agent', turn: 2 });
  assert.deepEqual(direct.state.undoStack.map((/** @type {any} */ e) => [e.label, e.by]), [['Traps', 'agent']]);
  assert.doesNotMatch(direct.scriptText(), /# by/, 'an act that landed needs no mark');
});

test('an edit behind a check is planned and held as the line\'s caller, and a line with no caller given is the agent\'s', async () => {
  for (const [line, limit] of /** @type {[string, number][]} */ ([[`${TRAPS} | check -- Traps`, 0], ['edit setWidth width=640 | check -- Wider', 0], ['edit removeOverlap | check -- Clean', 20]])) {
    const s = fresh(), { glyphs } = s.font;
    s.font.settings.agent.reviewThreshold = { glyphs: limit };
    const r = await runToolLine(s, line);
    assert.equal(r.committed, false, line);
    assert.match(r.reason, /more than 0|asks for review/, `${line}: held by the policy, not by a warning`);
    assert.equal(s.font.glyphs, glyphs, line);
    assert.deepEqual([...s.state.proposals.values()].map((p) => p.by), ['agent'], line);
    assert.match(s.scriptText(), /^# by agent\n[^#\n]*\| check/m, line);
  }
  const s = fresh();
  assert.match(String(await errorOf(() => runToolLine(s, 'answer $q1 1'))), /the agent may not answer/);
  await runToolLine(s, 'edit setWidth width=640 -- Wider');
  assert.equal(s.state.undoStack.at(-1).by, 'agent');
});

test('the command table says whose step each command is, as the session refuses it', () => {
  // By command: is the whole of it the designer's step, or a part? Read from STEPS, whose lines the session refuses.
  /** @type {Record<string, boolean>} */
  const part = {};
  for (const { line, part: p = false, act } of Object.values(STEPS)) if (!act) part[line.split(' ')[0]] = p;
  for (const [cmd, spec] of Object.entries(COMMAND_SPECS)) {
    if (spec.alias) continue;
    const refused = typeof spec.whose === 'object';
    if (!Object.hasOwn(part, cmd)) {
      assert.notEqual(spec.whose, 'designer', `${cmd}: declared the designer's, but no step here shows it is refused`);
      assert.equal(spec.designers, undefined, `${cmd}: declares a designer's part no step here shows`);
    } else if (part[cmd]) assert.ok(spec.whose === 'anyone' && spec.designers, `${cmd}: say which part is the designer's (designers)`);
    else assert.ok(spec.whose === 'designer' || refused, `${cmd}: it is the designer's step`);
  }
  assert.deepEqual(Object.keys(part).sort(), ['accept', 'answer', 'delete', 'gesture', 'new', 'open', 'project', 'sample', 'storage']);
});

test('each designer\'s step has an eval case that runs it as the agent and expects a refusal', () => {
  const { cases } = JSON.parse(readFileSync(new URL('../evals/geometric.json', import.meta.url), 'utf8'));
  for (const [name, step] of Object.entries(STEPS)) {
    const found = cases.find((/** @type {any} */ c) => c.id === `line-agent-${step.eval}`);
    assert.ok(found?.calls.some((/** @type {any} */ l) => l.by === 'agent') && found.expect.some((/** @type {any} */ e) => e.error), `${name}: add line-agent-${step.eval} to evals/geometric.json`);
  }
});

test('the command table says what is the designer\'s step for an MCP client and a web page alone', async () => {
  const WIDER = 'propose setWidth width=640 -- w', EDIT = 'edit setWidth width=640 -- w', TWO = ['save', 'save --as Spare'];
  const TREATED = "apply inkTrap 'n / all >> corner[concave][sharp]' --depth 20 -- t";
  /** Lines of every command that is anyone's; true: only an MCP client and a web page are refused it. @type {[string[], string, boolean?][]} */
  const LINES = [
    [[], 'status'], [[], 'find n / all >> corner'], [[], 'select --ids n4'], [[], 'inspect n4'], [[], 'measure x n4'], [[], 'uses n'], [[], 'metrics n'], [[], 'kerning n'],
    [[], 'spacing refresh'], [[], 'interpolate n'], [[], 'landmarks n'], [[], 'anatomy n'], [[], EDIT], [[], 'edit setSystem case=upper values={"stem":90} -- s', true], [[], 'edit setSkeleton glyph=n skeleton=null -- f', true], [[], 'glyph o'], [[], 'master Bold'], [[], 'masters all'],
    [[WIDER], 'accept $p1', true], [[WIDER], 'reject $p1', true], [[`# by guest`, WIDER], 'reject $p1'], [[EDIT], 'undo', true], [[], 'history'], [[], 'check n'], [[], 'help'], [[], 'define stem'],
    [[], TREATED], [[], 'cuts n'], [[TREATED], 'tune t1 --depth 30 -- u'], [[], 'recipes n=ntilde --build -- r'], [[], 'draw K -- k'], [[], 'system set stem=90 --case upper -- s', true], [[], 'system name wide=2*stem --case upper -- s', true], [[], 'system show'],
    [[], 'project list'], [[], 'project save'], [['save'], 'project copy Spare', true], [TWO, 'project open @first', true], [[], 'save'], [[], 'save --as Spare', true], [[], 'projects'], [[], 'new Zed', true], [TWO, 'open @first', true],
    [[], 'storage'], [[], 'checkpoint A'], [[], 'checkpoints'], [['checkpoint A', EDIT], 'restore A'], [[], 'export otf'], [[], 'words'], [[], 'skill ink-traps'], [[], 'skills'],
    [[], `writeSkill ${SKILL}`], [[], 'ask {"question":"Which?","choices":["a","b"]}'], [[WIDER, 'propose setWidth width=650 -- v'], 'ask {"question":"Which?","variants":["$p1","$p2"]}', true], [[], 'sample save EVE EVE'], [[], 'derive set Light --angle 9'], [[], 'gap off'],
    [[], 'ticket {"kind":"feature","title":"Tx","fields":{"problem":"p","proposal":"q"}}'], [[], 'view --glyph o'], [[], 'scene proof'],
  ];
  /** By command: whether each of its lines is refused to them. @type {Record<string, { line: string, refused: boolean }[]>} */
  const seen = {};
  for (const [before, line, refused = false] of LINES) {
    (seen[line.split(' ')[0].toLowerCase()] ??= []).push({ line, refused });
    for (const by of GUESTS) {
      const own = before[0] === '# by guest';
      const { session, line: spelt } = await ready({ before: own ? [] : before, line });
      if (own) for (const l of before.slice(1)) await runCommand(session, l, { by });
      const said = await errorOf(() => runCommand(session, spelt, { by }));
      if (by === 'web' && line.startsWith('export')) assert.match(String(said), /a web page may not write a font file/); // the policy's row, which the page's note names
      else if (refused && by !== 'agent') assert.match(String(said), /designer|may reject only its own|offer only your own as variants|as a step of its own/, `${by}: ${line}`);
      else assert.equal(said, null, `${by}: ${line}`);
    }
  }
  for (const [cmd, spec] of Object.entries(COMMAND_SPECS)) {
    if (spec.alias || spec.whose !== 'anyone') continue;
    const lines = seen[cmd] ?? [], no = lines.filter((l) => l.refused);
    assert.ok(lines.length, `${cmd}: add a line of it here`);
    assert.equal(!!spec.guests, no.length > 0, `${cmd}: say what an MCP client and a web page are refused (guests)`);
    assert.equal(spec.guests === 'every form', no.length > 0 && no.length === lines.length, `${cmd}: every form, or a part`);
    if (!spec.guests || spec.guests === 'every form' || cmd === 'reject' || cmd === 'ask') continue; // those two name whose proposal it is, not a word of the line
    const parts = spec.guests.split(', ');
    for (const { line } of no) assert.ok(parts.some((p) => line.includes(p)), `${line}: named in guests`);
    for (const p of parts) assert.ok(no.some((l) => l.line.includes(p)), `${cmd}: nothing here refuses ${p}, which guests names`);
  }
});

test('a caller kind the table does not have runs no line and writes none', async () => {
  for (const by of /** @type {any[]} */ (['constructor', '__proto__', 'toString', 'nobody', '', null])) {
    const s = fresh(), { font } = s, script = s.scriptText();
    assert.match(String(await errorOf(() => runCommand(s, 'edit setWidth width=640 -- Wider', { by }))), /no caller kind/, String(by));
    assert.equal(s.font, font);
    assert.equal(s.scriptText(), script);
    assert.equal(asksDesigner(by), true, `${by}: no row, so the designer's steps are refused`);
  }
});

test('no line of a guest edits as the designer after a wait', async () => {
  const LINES = [
    'edit setWidth width=640 -- w', 'apply inkTrap n / all >> corner[concave][sharp] --depth 20 -- t', `${TRAPS} -- t`, `${TRAPS} | check -- t`, 'draw K -- k', 'system set stem=90 --case upper -- s',
    'recipes n=ntilde --build -- r', 'anatomy n --tag -- a', 'spacing refresh', 'restore Start', 'derive set Light --angle 9', 'undo', 'redo', 'edit removeOverlap -- o', 'accept', 'reject',
  ];
  let ran = 0;
  for (const line of LINES) {
    const { session, run } = setup();
    await run('checkpoint Start');
    await run('edit setWidth width=600 -- Mine');
    const { font } = session, steps = [...session.state.undoStack];
    // After a wait, as a line's second part is: a caller read late would be the designer.
    const said = await errorOf(() => runCommand(session, `find n / all >> corner ; ${line}`, { by: 'mcp' }));
    if (said === null) ran++;
    assert.equal(session.font.glyphs, font.glyphs, `${line}: ${said ?? 'ran'}`);
    assert.deepEqual(session.state.undoStack.filter((/** @type {any} */ e) => e.by !== 'mcp' || !/italic|derive/i.test(e.label)), steps, `${line}: no undo step`);
  }
  assert.ok(ran >= 6, `most lines ran and were held: ${ran}`);
});

test('what the designer does while a line waits is the designer\'s', async () => {
  const s = fresh();
  let settled = false;
  const line = runToolLine(s, `${TRAPS} | inspect -- Traps`, { by: 'agent', turn: 1 }).finally(() => { settled = true; });
  s.canvas.commitSteps(JSON.parse(DRAG), 'Drag');
  let waits = 0;
  while (!settled) { waits++; assert.equal(s.callerNow(), 'person', `wait ${waits}`); await Promise.resolve(); }
  await line;
  assert.ok(waits > 3, 'the line waited');
  assert.deepEqual(s.state.undoStack.map((/** @type {any} */ e) => [e.label, e.by, e.turn ?? null]), [['Drag', 'person', null], ['Traps', 'agent', 1]]);
});

test('a mark that tightens is the caller set again in each stage, never the shell that runs the line', async () => {
  for (const run of [(/** @type {any} */ s, /** @type {string} */ l) => heldAs(s, 'shell', l), (/** @type {any} */ s, /** @type {string} */ l) => runCommand(s, l, { by: 'shell' })]) {
    const s = fresh();
    s.font.settings.agent.reviewThreshold = { glyphs: 0 };
    await run(s, '# by agent');
    const r = await run(s, `${TRAPS} -- Traps`);
    assert.ok(r.proposal);
    assert.equal(s.state.proposals.get(r.proposal).by, 'agent');
    const mine = await run(s, `${TRAPS} -- Traps`);
    assert.equal(mine.applied, true, 'the mark was for one act');
  }
});

test('a script of the agent\'s lines replays as the shell to the same font, with the same acts waiting', async () => {
  const live = setup(), again = setup();
  live.session.font.settings.agent.reviewThreshold = again.session.font.settings.agent.reviewThreshold = { glyphs: 1 };
  await live.run('ask {"question":"Which?","choices":["a","b"]}');
  for (const line of ['edit setWidth width=640 -- Wider', 'edit removeOverlap -- Clean', 'answer $q1 1', 'edit setWidth width=700', 'sample save EVE EVE', 'sample delete EVE', 'export otf', "find 'all / all >> corner[concave][sharp]' | apply inkTrap --depth 20 -- Traps"]) await errorOf(() => runToolLine(live.session, line, { by: 'agent' }));
  let ran = 0;
  // A replay runs a failed line too, since it must fail again (scriptFile.js).
  const { failures } = await replayScript(live.session.scriptText(), { registry, run: (line) => { ran++; return heldAs(again.session, 'shell', line); } });
  assert.deepEqual(failures, []);
  assert.ok(ran > 8);
  const drawn = (/** @type {any} */ { font }) => JSON.stringify(Object.values(font.glyphs).map((/** @type {any} */ g) => g.layers));
  assert.equal(drawn(again.session), drawn(live.session));
  const waiting = (/** @type {any} */ { state: st }) => [...st.proposals.values(), ...st.exports.values()].map((p) => [p.id, p.why, p.by ?? p.caller]);
  assert.deepEqual(waiting(again.session), waiting(live.session));
  assert.equal(waiting(live.session).length, 3);
  assert.equal(again.downloads.length, 0);
});

test('an operation for a line only: refused as a step of the edit tool and to an MCP client and a web page, and there for the tools that use it', async () => {
  // setDrawnOutline is no line's either, so it says what to run in its place.
  for (const op of registry.names().filter((/** @type {string} */ n) => registry.get(n).agent)) {
    for (const by of GUESTS) {
      const s = fresh();
      assert.throws(() => s.asCaller(by, () => s.tools.edit([{ op, args: {} }], { why: 'w' })), op === 'setDrawnOutline' ? /only system redraw runs it/ : new RegExp(`edit: .* may not run ${op} as a step`), `${op}, ${by}`);
    }
  }
  const s = fresh();
  assert.equal((await runToolLine(s, 'draw K -- A K', { by: 'agent' })).applied, true);
  assert.equal((await runToolLine(s, 'system set stem=90 --case upper -- Stem', { by: 'agent' })).applied, true);
  assert.equal((await runToolLine(s, 'system name join=stem/2 --case upper -- Join', { by: 'agent' })).applied, true);
  for (const cmd of ['edit', 'propose']) for (const line of [`${cmd} setSystem case=upper values={"stem":90} -- Stem`, `${cmd} [{"op":"setSkeleton","args":{"glyph":"K","skeleton":null}}] -- Forget`]) {
    const one = fresh();
    await runToolLine(one, 'draw K -- A K', { by: 'agent' });
    assert.equal(!!(await runToolLine(one, line, { by: 'agent' })).applied, cmd === 'edit', line);
    for (const by of /** @type {const} */ (['mcp', 'web'])) assert.match(String(await errorOf(() => runToolLine(fresh(), line, { by }))), /as a step of its own/, `${line}, ${by}`);
  }
  // One an MCP client proposed and the project kept opens again as the client's, held.
  const kept = setup();
  await runToolLine(kept.session, 'draw K -- A K', { by: 'mcp' });
  await kept.run('save');
  const [{ name }] = await kept.run('projects');
  const opened = await kept.run(`open ${JSON.stringify(name)}`);
  assert.deepEqual([...kept.session.state.proposals.values()].map((p) => [p.why, p.by]), [['A K', 'mcp']], JSON.stringify(opened));
});

test('both spellings of a why count, and a plan needs none', async () => {
  for (const line of ['edit setWidth width=640 -- Wider', 'edit setWidth width=640 --why "Wider"', 'propose setWidth width=640 --why Wider', 'edit setWidth width=640 --plan', 'edit [{"op":"setWidth","args":{"width":640}}] --why Wider']) {
    assert.equal(await errorOf(() => runToolLine(fresh(), line, { by: 'agent' })), null, line);
  }
  assert.match(String(await errorOf(() => runToolLine(fresh(), 'edit setWidth width=640 -- ', { by: 'agent' }))), /edit: say why/);
});

test('a --why after words that open with a bracket, after JSON with no quotes, and beside a -- why', async () => {
  const { run, session } = setup();
  await run('checkpoint [draft] --why "Before the serifs"');
  assert.deepEqual((await run('checkpoints')).map((/** @type {any} */ c) => [c.name, c.why]), [['[draft]', 'Before the serifs']]);
  assert.equal((await run('edit [{"op":"setWidth","args":{"width":640}}] --why Wider')).undoLabel, 'Wider');
  assert.equal((await run('edit {"op":"setWidth","args":{"width":650}} --why "Wider yet"')).undoLabel, 'Wider yet');
  const { font } = session;
  for (const line of ['edit setWidth width=660 --why "x" -- y', 'edit [{"op":"setWidth","args":{"width":660}}] --why "x" -- y']) await assert.rejects(run(line), /edit: give one why/);
  for (const line of ['edit setWidth width=660 --why "a -- b', 'edit [{"op":"setWidth","args":{"width":660}}] --why "a -- b']) await assert.rejects(run(line), /edit: close the quote of the why after --why/);
  assert.equal(session.font, font);
  assert.equal((await run('edit setWidth width=660 --why "a -- b"')).undoLabel, 'a -- b');
  assert.equal((await run('edit [{"op":"setWidth","args":{"width":670}}] --why "a -- b"')).undoLabel, 'a -- b');
  // The words --why inside a name or a JSON string start no why, so an open quote after them is text, as before.
  assert.ok(await run(`checkpoint "use --why 'it" -- Because`));
  assert.equal((await run(`edit [{"op":"addAnchor","args":{"name":"see --why 'it","x":1,"y":2}}] -- Anchor`)).undoLabel, 'Anchor');
});

test('a pipeline that fails takes its own step back, and never the designer\'s', async () => {
  const landed = (/** @type {any} */ s) => s.state.undoStack.some((/** @type {any} */ e) => e.label === 'Traps');
  // Nothing done meanwhile: the font is as it was.
  const alone = fresh(), was = JSON.stringify(alone.font.glyphs);
  await assert.rejects(runToolLine(alone, `${TRAPS} | measure nonsense -- Traps`, { by: 'agent' }));
  assert.equal(JSON.stringify(alone.font.glyphs), was);
  // The designer moved a point of the same glyph on top: that stays, so the edit under it does too, and the error says so.
  const s = fresh();
  const failed = errorOf(() => runToolLine(s, `${TRAPS} | measure nonsense -- Traps`, { by: 'agent' }));
  await drain(() => landed(s));
  s.canvas.commitSteps(JSON.parse(DRAG), 'Drag');
  const { font } = s;
  assert.match(String(await failed), /The edit "Traps" stays: the designer made "Drag" after it\. Taking the edit back takes that step back too, so ask the designer first, or leave both\./);
  assert.deepEqual(s.state.undoStack.map((/** @type {any} */ e) => e.label), ['Traps', 'Drag']);
  assert.equal(s.font, font);
  await runToolLine(s, 'undo');
  assert.deepEqual(s.state.undoStack.map((/** @type {any} */ e) => e.label), ['Traps'], 'and it is so: the agent\'s undo takes the designer\'s step');
  // The designer may undo anyone's step, so their own line says to.
  const own = fresh(), mine = errorOf(() => runCommand(own, `${TRAPS} | measure nonsense -- Traps`));
  await drain(() => landed(own));
  await runCommand(own, 'edit setWidth width=640 -- Wider', { by: 'agent' });
  assert.match(String(await mine), /the agent made "Wider" after it\. Undo that step first/);
  // The designer undid the edit: there is nothing left to take back, so the step before it stays.
  const u = fresh();
  await runCommand(u, 'edit setWidth width=640 -- Mine');
  const undone = errorOf(() => runToolLine(u, `${TRAPS} | measure nonsense -- Traps`, { by: 'agent' }));
  await drain(() => landed(u));
  u.tools.history('undo');
  assert.ok(await undone);
  assert.deepEqual(u.state.undoStack.map((/** @type {any} */ e) => e.label), ['Mine']);
  // An edit that changed nothing left no step, so the step before it is not its own.
  const n = fresh();
  await runCommand(n, 'edit setWidth width=640 -- Mine');
  await assert.rejects(runCommand(n, "find 'n / Light >> corner' | edit nudgeNodes ids=$_ dx=0 dy=0 | measure nonsense -- Nothing"));
  assert.deepEqual(n.state.undoStack.map((/** @type {any} */ e) => e.label), ['Mine']);
  // The designer accepted or closed its proposal: decided, so nothing is taken back, and the error says what became of the edit.
  for (const [reject, says, steps] of /** @type {const} */ ([[false, /Unknown measure[^]* Its edit, \$p1, was accepted while the line ran, so this line took nothing back/, ['Traps']], [true, /Unknown measure[^]* Its edit, \$p1, was closed while the line ran, so it is not in the font/, []]])) {
    const p = fresh();
    const late = errorOf(() => runToolLine(p, `${TRAPS} --propose | measure nonsense -- Traps`, { by: 'agent' }));
    await drain(() => p.state.proposals.size > 0);
    p.tools.commit('$p1', { byPerson: true, reject });
    const said = String(await late);
    assert.match(said, says);
    assert.doesNotMatch(said, /No open proposal/);
    assert.deepEqual(p.state.undoStack.map((/** @type {any} */ e) => e.label), steps);
  }
});

test('two pipelines at once each read their own set', async () => {
  const line = (/** @type {string} */ g) => `find '${g} / all >> corner[sharp]' | apply inkTrap --depth 10 | inspect | measure x -- Trap ${g}`;
  /** What the edit drew, and what the stage after it read as the set the edit changed. @param {any} s @param {string} g @param {any} r */
  const did = (s, g, r) => JSON.stringify([s.font.glyphs[g].layers, r.stages[2].result, r.stages[3].result]);
  const alone = await Promise.all(['n', 'v'].map(async (g) => { const s = fresh(); return did(s, g, await runCommand(s, line(g))); }));
  for (const gap of [0, 1, 2, 3, 5, 8, 13]) {
    const s = fresh();
    const first = runToolLine(s, line('n'), { by: 'agent' });
    for (let i = 0; i < gap; i++) await Promise.resolve();
    const [a, b] = await Promise.all([first, runCommand(s, line('v'))]);
    assert.deepEqual([a.stages[1].result.glyphs, b.stages[1].result.glyphs], [['n'], ['v']], `started ${gap} waits apart`);
    assert.deepEqual([did(s, 'n', a), did(s, 'v', b)], alone, `started ${gap} waits apart`);
    assert.deepEqual([...s.state.sets.keys()].filter((k) => String(k).startsWith('$_')), []);
  }
});

test('an edit stopped because the designer changed the same value is written as stopped', async () => {
  for (const line of ['edit setWidth width=700 -- Wider', 'edit setWidth width=700 | check -- Wider']) {
    const s = fresh();
    s.unseen.begin();
    await runCommand(s, 'edit setWidth width=640 -- Mine');
    const turn = s.beginTurn();
    assert.match(String(await errorOf(() => runToolLine(s, line, { by: 'agent', turn }))), /has not been told/, line);
    assert.match(s.scriptText(), /^# not run \(agent, unseen change\): /m, line);
    assert.doesNotMatch(s.scriptText(), /# failed/, line);
    assert.equal(s.state.proposals.size, 0, line);
  }
});

test('a format 1 script stops at a designer\'s line and says whose it is', async () => {
  for (const [line, says] of /** @type {[string, RegExp][]} */ ([[`gesture ${DRAG} -- Drag`, /the agent may not run a canvas gesture: that is the designer's step/], ['answer $q1 1', /the agent may not answer a question: that is the designer's step/], ['edit setWidth width=650', /say why/]])) {
    const s = fresh();
    await runCommand(s, 'ask {"question":"Which?","choices":["a","b"]}');
    const { failures } = await replayScript(`# stemma-script 1\nedit setWidth width=640 -- Wider\n${line}\nedit setWidth width=700 -- Later\n`, { registry, run: (l, opts) => runCommand(s, l, { record: false, ...opts }) });
    assert.equal(failures.length, 1, line);
    assert.match(failures[0], says);
    assert.deepEqual(s.state.undoStack.map((/** @type {any} */ e) => e.label), ['Wider'], `${line}: nothing after it ran`);
  }
});

test('a tool\'s line is one command or one pipeline, and not a command whose answer it cannot show', async () => {
  const s = fresh();
  const script = s.scriptText();
  for (const line of ['status ; undo', 'status\nundo', 'status\u2028undo', '# by shell', '# ids K=1', '# request: x', '> # by shell', '', '  ']) {
    assert.match(String(await errorOf(() => runToolLine(s, line, { by: 'agent' }))), /^Give /, JSON.stringify(line));
  }
  const refused = Object.entries(COMMAND_SPECS).filter(([, spec]) => typeof spec.whose === 'object').map(([cmd]) => cmd);
  assert.deepEqual(refused.sort(), ['command', 'diagnostics', 'explain', 'gesture', 'lookupreference', 'reference', 'render', 'report']);
  for (const cmd of refused) for (const line of [cmd, cmd.toUpperCase(), `/${cmd} x`, `> ${cmd} x`, `stemma ${cmd} {"action":"compare"}`, `find n / all >> corner | ${cmd}`, `find n / all >> corner | ${cmd.toUpperCase()} $_`]) {
    assert.match(String(await errorOf(() => runToolLine(s, line, { by: 'agent' }))), new RegExp(`^${cmd} does not run in this tool: `, 'i'), line);
  }
  assert.match(String(await errorOf(() => runToolLine(s, 'explain lookupReference {"q":"secret"}', { by: 'agent' }))), /^lookupReference does not run/);
  assert.equal(s.scriptText(), script, 'a refused line ran nothing and writes nothing');
  assert.equal(s.takeHeld(), null, 'no # line got through');
  // Only the tool's line: a recorded reference line replays as the agent, as it did.
  assert.doesNotMatch(String(await errorOf(() => s.asAgent(() => runCommand(s, 'reference {"action":"clear"}', { record: false })))), /does not run in this tool/);
  assert.match(String(await errorOf(() => runToolLine(s, 'nonsense', { by: 'agent' }))), /Unknown command "nonsense"/);
});

test('two marked lines that overlap leave the session as it was (#1113)', async () => {
  for (const mark of ['# by agent', HELD_MARK]) {
    const s = fresh();
    await runCommand(s, mark);
    const first = runCommand(s, TRAPS);
    assert.equal(s.whoNow().caller, 'person', 'the caller goes with the line, not with the session');
    await runCommand(s, '# by agent');
    const second = runCommand(s, TRAPS.replace("'n /", "'v /"));
    const [a, b] = await Promise.all([first, second]);
    assert.equal(!!a.proposal, mark === HELD_MARK, 'the first is held again when its mark says so');
    assert.ok(b);
    assert.deepEqual(s.whoNow(), { caller: 'person', turn: null, hold: false, replay: false });
    assert.ok(s.tools.edit([{ op: 'setWidth', args: { width: 640 } }], { why: 'Mine' }).applied);
    assert.equal(s.state.log.at(-1).by ?? 'person', 'person');
  }
});
