// The saved script's header (src/agent/scriptFile.js) and the op set's version it carries
// (registry.version and opVersions in src/core/registry.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/core/registry.js';
import { registry } from '../src/kernel/index.js';
import { scriptHeader, readScriptHeader, opsDrift, replayScript, SCRIPT_FORMAT, NEWEST_FORMAT } from '../src/agent/scriptFile.js';
import { canonicalJSON, modelDigest } from '../src/core/digest.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

/**
 * A registry with two ops, defined in the order given. opts change nudge: its dx schema, its schema's
 * key order, its scope, its aliases and formerArgs, its required list; name renames make.
 * @param {string[]} [order]
 * @param {{ dx?: any, flip?: boolean, scope?: 'layer' | 'font', aliases?: any[], formerArgs?: Record<string, string>, required?: string[], makeName?: string }} [opts]
 */
function tiny(order = ['nudge', 'make'], opts = {}) {
  const { dx = { type: 'number' }, flip = false, scope = 'layer', aliases = ['shoveThings'], formerArgs, required = ['dx', 'dy'], makeName = 'makeThing' } = opts;
  const r = createRegistry();
  const props = flip ? { dy: { type: 'number' }, dx } : { dx, dy: { type: 'number' } };
  const defs = {
    nudge: { name: 'nudgeThings', scope, args: flip ? { properties: props, required, type: 'object' } : { type: 'object', properties: props, required }, aliases, formerArgs, run: () => {} },
    make: { name: makeName, scope: 'font', args: { type: 'object', properties: { glyph: { type: 'string' } } }, run: () => {} },
  };
  for (const k of order) r.define(/** @type {any} */ (defs[k]));
  return r;
}

test('the op set\'s version: the same whatever order ops or schema keys come in, changed by anything a line depends on', () => {
  const base = tiny();
  const v = base.version();
  const nudge = (/** @type {any} */ r) => r.opVersions(['nudgeThings']).nudgeThings;
  assert.equal(tiny(['make', 'nudge']).version(), v);
  assert.equal(tiny(undefined, { flip: true }).version(), v, 'schema key order does not count');
  assert.equal(tiny(undefined, { required: ['dy', 'dx'] }).version(), v, 'the order of required does not count');
  // Each of these changes how a saved line reads, so each changes the op's version.
  for (const [what, opts] of /** @type {[string, any][]} */ ([
    ['an argument schema', { dx: { type: 'integer' } }],
    ['the scope', { scope: 'font' }],
    ['a dropped alias', { aliases: [] }],
    ['an alias\'s argument map', { aliases: [{ name: 'shoveThings', args: { x: 'dx' } }] }],
    ['a formerArgs entry', { formerArgs: { x: 'dx' } }],
  ])) assert.notEqual(nudge(tiny(undefined, opts)), nudge(base), what);
  // The set's version covers the names: renaming an op whose schema stays changes it.
  assert.notEqual(tiny(undefined, { makeName: 'makeThings' }).version(), v);
  assert.match(registry.version(), /^[0-9a-f]{8}$/);
  // An old name counts as its op; an unknown name is left out.
  assert.deepEqual(Object.keys(base.opVersions(['shoveThings', 'nope'])), ['nudgeThings']);
  assert.equal(Object.keys(registry.opVersions()).length, registry.names().length);
});

test('every op\'s argument schema is plain JSON, and canonicalJSON refuses what JSON would lose', () => {
  for (const n of registry.names()) assert.doesNotThrow(() => canonicalJSON(registry.describe(n).args), n);
  assert.equal(canonicalJSON({ b: 1, a: [2, { d: 3, c: undefined }] }), '{"a":[2,{"d":3}],"b":1}');
  for (const bad of [{ x: () => 1 }, { x: /a/ }, { x: NaN }, { x: new Date(0) }, { x: new Map() }, [undefined]]) {
    assert.throws(() => canonicalJSON(bad), /JSON cannot hold/);
  }
});

test('a header reads back as written, and a script with one still replays', async () => {
  const text = scriptHeader({ registry, used: ['moveNodes', 'createGlyph'], project: '01JFPROJECT', from: 'sha256:abc' });
  const lines = text.split('\n');
  assert.equal(lines[0], `# stemma-script ${SCRIPT_FORMAT}`);
  assert.match(lines[1], new RegExp(`^# ops ${registry.version()} createGlyph=[0-9a-f]{8} moveNodes=[0-9a-f]{8}$`));
  const h = readScriptHeader(`${text}\nglyph n\nedit createGlyph glyph=K`);
  assert.deepEqual(h, { format: SCRIPT_FORMAT, ops: { version: registry.version(), used: registry.opVersions(['createGlyph', 'moveNodes']) }, font: '01JFPROJECT', from: 'sha256:abc' });
  // Header lines are comments: a script that starts with them replays.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const line of `${text}\nedit createGlyph glyph=K`.split('\n')) await runCommand(s, line, { record: false });
  assert.ok(s.font.glyphs.K);
  // No header: null. A newer format: refused, saying what to do.
  assert.equal(readScriptHeader('glyph n\nedit createGlyph glyph=K'), null);
  assert.throws(() => readScriptHeader(`# stemma-script ${NEWEST_FORMAT + 1}`), /Update Stemma/);
  assert.throws(() => readScriptHeader('# stemma-script 1.0'), /the first line of a saved script is "# stemma-script 3"/);
});

test('the header is the lines right after "# stemma-script", read once each, and no comment after it', () => {
  const v = registry.version();
  // Blank lines may sit anywhere in it.
  assert.equal(readScriptHeader(`\n# stemma-script 1\n\n# font P1\n\n# from sha256:a`)?.from, 'sha256:a');
  // "# stemma-script" must come first; "# ops" before it is no header.
  assert.equal(readScriptHeader(`# ops ${v}\n# stemma-script 1`), null);
  // The header ends at the first line that is not a header field: a later "# from" is a comment.
  const h = readScriptHeader(`# stemma-script 1\n# font P1\n# request: make it bolder\n# from Kim: bolder\nglyph n\n# font later`);
  assert.deepEqual([h?.font, h?.from], ['P1', null]);
  // A field given twice: the first stands.
  // A field given twice: the first stands, and the second ends the header.
  const twice = readScriptHeader('# stemma-script 1\n# font P1\n# font P2\n# from sha256:a');
  assert.deepEqual([twice?.font, twice?.from], ['P1', null]);
  // "# ops" with no pairs, and a name holding "=": the name runs to the last "=".
  assert.deepEqual(readScriptHeader(`# stemma-script 1\n# ops ${v}`)?.ops, { version: v, used: {} });
  assert.deepEqual(readScriptHeader(`# stemma-script 1\n# ops ${v} a=b=1234abcd`)?.ops?.used, { 'a=b': '1234abcd' });
  // A newline in a field never adds a line.
  assert.equal(scriptHeader({ registry, project: 'P1\nedit deleteGlyph glyph=n' }).split('\n').length, 3);
});

test('opsDrift names the used ops whose arguments changed or that are gone, and only those', () => {
  const then = tiny();
  const header = readScriptHeader(scriptHeader({ registry: then, used: ['nudgeThings', 'makeThing'] }));
  assert.deepEqual(opsDrift(header, then), { same: true, changed: [], gone: [], warning: null });

  const changedDx = opsDrift(header, tiny(undefined, { dx: { type: 'integer' } }));
  assert.deepEqual([changedDx.same, changedDx.changed, changedDx.gone], [false, ['nudgeThings'], []]);
  assert.match(changedDx.warning ?? '', /nudgeThings takes different arguments now\. Lines that use it may fail.*describe nudgeThings/);

  const without = tiny(['nudge']);
  const gone = opsDrift(header, without);
  assert.deepEqual([gone.changed, gone.gone], [[], ['makeThing']]);
  assert.match(gone.warning ?? '', /makeThing no longer exists/);

  // An op the script did not use may change: the set differs, but nothing to warn about.
  const onlyMake = readScriptHeader(scriptHeader({ registry: then, used: ['makeThing'] }));
  const quiet = opsDrift(onlyMake, tiny(undefined, { dx: { type: 'integer' } }));
  assert.deepEqual([quiet.same, quiet.changed, quiet.warning], [false, [], null]);
  // Saved under an old name: compared as the op it names now.
  const viaAlias = readScriptHeader(`# stemma-script 1\n# ops ${then.version()} shoveThings=${then.opVersions(['nudgeThings']).nudgeThings}`);
  assert.deepEqual(opsDrift(viaAlias, then).changed, []);
  assert.deepEqual(opsDrift(viaAlias, tiny(undefined, { dx: { type: 'integer' } })).changed, ['shoveThings']);
  // Two changed: the plural, and the next step names the first.
  const both = readScriptHeader(scriptHeader({ registry: tiny(), used: ['nudgeThings'] }) + ' makeThing=00000000');
  assert.match(opsDrift(both, tiny(undefined, { dx: { type: 'integer' } })).warning ?? '', /nudgeThings, makeThing take different arguments now.*them may fail.*describe nudgeThings/);
  // An "# ops" line with no ops: a changed set warns without naming any.
  const bare = readScriptHeader(`# stemma-script 1\n# ops ${then.version()}`);
  assert.equal(opsDrift(bare, then).warning, null);
  assert.match(opsDrift(bare, tiny(undefined, { dx: { type: 'integer' } })).warning ?? '', /does not say which operations/);
  // No header, or none with "# ops": nothing can be told.
  assert.deepEqual(opsDrift(null, then), { same: false, changed: [], gone: [], warning: null });
});

/** The font's content: without the project record a save fills in (its folder and manifest). @param {any} font */
const content = (font) => modelDigest({ ...font, project: null });

/** The text of the saved file whose path ends with end. @param {any} rootFS @param {string} end */
const readFile = (rootFS, end) => new TextDecoder().decode(rootFS.files.get([...rootFS.files.keys()].find((p) => p.endsWith(end))));

/** Replay a saved script on a fresh session from start; the session and replayScript's answer. @param {string} text @param {any} start */
async function replayOn(text, start) {
  const s = createSession({ font: structuredClone(start), glyph: Object.keys(start.glyphs)[0] });
  const r = await replayScript(text, { registry, run: (line, opts) => runCommand(s, line, { record: false, ...opts }) });
  return { s, r };
}

test('a save writes the session script; replayed from the font it starts from, it rebuilds the saved font', async () => {
  const { setup } = await import('./support/files.js');
  const { session, run, rootFS } = setup();
  const start = structuredClone(session.font);
  session.noteLine('# request: make the stem wider, please');
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen the stem');
  await run('edit createGlyph glyph=K');
  await run('save');
  const committed = readFile(rootFS, 'history/scripts/test0001.stemma-script');
  const local = readFile(rootFS, 'vocab/scripts/test0001.stemma-script');
  // git's copy has no request text; the local one keeps it. Both open with the header.
  assert.ok(!committed.includes('# request:'));
  assert.match(local, /^# request: make the stem wider, please$/m);
  const header = readScriptHeader(committed);
  assert.deepEqual(Object.keys(header?.ops?.used ?? {}), ['createGlyph', 'moveNodes']);
  assert.equal(header?.from, await content(start));
  assert.equal(opsDrift(header, registry).warning, null);

  const { s, r } = await replayOn(committed, start);
  assert.deepEqual(r, { warning: null, failures: [] });
  assert.equal(await content(s.font), await content(session.font));
  // The control: one line changed, and the replay no longer rebuilds it.
  const edited = await replayOn(committed.replace('dx=10', 'dx=11'), start);
  assert.notEqual(await content(edited.s.font), await content(session.font));

  // A save with nothing new writes nothing. From the second save on, the file holds the save as a
  // comment, so it still replays whole, and the header is written once.
  assert.equal((await run('save')).filesChanged, 0);
  await run('glyph n');
  await run('edit moveNodes ids=n2 dx=1 dy=0 -- Nudge');
  await run('save');
  const again = readFile(rootFS, 'history/scripts/test0001.stemma-script');
  assert.equal(again.match(/^# stemma-script/gm)?.length, 1);
  assert.match(again, /^# save \(a project file step, not replayed\)$/m);
  const second = await replayOn(again, start);
  assert.deepEqual(second.r, { warning: null, failures: [] });
  assert.equal(await content(second.s.font), await content(session.font));

  // An undo changes the font with no new history line: the save still rewrites the script.
  await run('undo');
  await run('save');
  const undone = await replayOn(readFile(rootFS, 'history/scripts/test0001.stemma-script'), start);
  assert.equal(await content(undone.s.font), await content(session.font));
});

test('opening a font through a command starts the saved script after that command, from that font', async () => {
  const { setup } = await import('./support/files.js');
  const { session, run, rootFS } = setup();
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  // Saved first, so new opens the family as an act of its own (one that needs no --discard).
  await run('save');
  await run('new "Brisa" --chars n');
  const start = structuredClone(session.font);
  await run('edit createGlyph glyph=K');
  // Handles count from 1 again after an open, as on the fresh session a replay starts.
  const { proposal } = /** @type {any} */ (await run('edit --propose createGlyph glyph=L -- Try'));
  await run(`commit ${proposal}`);
  await run('save');
  const text = readFile(rootFS, 'Brisa.stemma/history/scripts/test0001.stemma-script');
  assert.ok(!/Widen|new "Brisa"|^glyph n$\n^master Light$/m.test(text), text);
  assert.equal(readScriptHeader(text)?.from, await content(start));
  const { s, r } = await replayOn(text, start);
  assert.deepEqual(r, { warning: null, failures: [] });
  assert.equal(await content(s.font), await content(session.font));
});

test('the committed script says what was done, not what was typed: no request, failed line, question, answer or path (#703)', async () => {
  const tools = (await import('../src/tools/modelTools.js')).createModelTools(registry);
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const start = structuredClone(s.font);
  const run = (/** @type {string} */ line) => runCommand(s, line);
  const call = async (/** @type {string} */ name, /** @type {any} */ input) => { const r = await tools.dispatch(s, name, input); assert.equal(r.isError, false, String(r.content)); return r; };
  s.noteLine('# request: SECRETrequest');
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen, as in /Users/SECRETname/Work/SECRETclient/Brief.pdf and ~/SECRETdir/b.txt');
  await assert.rejects(run('edit moveNodes ids=SECRETid dx=1 dy=0 -- SECRETtried'));
  s.recordLine('SECRETword make it bolder', { by: 'person', error: 'no such command' });
  assert.ok((await tools.dispatch(s, 'edit', { steps: [{ op: 'moveNodes', args: { ids: ['SECRETop'], dx: 1, dy: 0 } }], why: 'SECRETtool' })).isError);
  await run('apply inkTrap \'n / all >> corner[concave]\' --depth 20 --why "From /home/SECRETname/notes.md"');
  // Questions: by the model, answered by number, by a choice's words with a field, and in the person's own words.
  await call('ask', { question: 'SECRETq1?', choices: ['SECRETleft', 'SECRETright'], fields: { SECRETfield: 'SECRETvalue' }, at: ['n/Light/n2'] });
  await run('answer $q1 SECRETright SECRETfield=SECRETtyped -- SECRETcomment');
  await call('ask', { question: 'SECRETq2?', choices: ['SECRETa', 'SECRETb'] });
  await run('answer -- SECRETown words');
  // A pick among proposals is a change to the font, so it has to replay.
  for (const dy of [5, 9]) await call('edit', { steps: [{ op: 'moveNodes', args: { ids: ['n3'], dx: 0, dy } }], why: `Raise by ${dy}`, propose: true });
  const variants = [...s.state.proposals.keys()];
  await call('ask', { question: 'SECRETq3?', choices: ['SECRETlow', 'SECREThigh'], variants });
  await run('answer $q3 SECREThigh');
  s.recordLine('open "/Users/SECRETname/My SECRETfonts/Atlas.stemma"', { by: 'person', step: 'file' });
  s.recordLine('checkpoint "Before review" -- Sent from /Users/SECRETname/Desktop/x.txt', { by: 'person', step: 'file' });
  s.noteLine('# open SECRETfolder/Atlas.stemma --discard (drops unsaved changes; not replayed)');
  s.recordLine('save --as "SECRETclients/Atlas Two"', { by: 'person', step: 'file' });
  s.noteLine('# accepted $e1: exported /Users/SECRETname/Out/Atlas.otf (not replayed)');
  s.recordLine('ticket {"kind":"bug","title":"SECRETtitle"}', { by: 'agent' });
  await run('edit createGlyph glyph=K -- A K');

  const f = await s.scriptFile();
  assert.ok(f);
  const typed = ['request', 'name', 'client', 'dir', 'id', 'tried', 'word', 'op', 'tool', 'q1', 'left', 'right', 'field', 'value', 'typed', 'comment', 'q2', 'own', 'q3', 'low', 'high', 'fonts', 'folder', 'clients', 'title'];
  assert.deepEqual(typed.filter((w) => !f.text.includes(`SECRET${w}`)), [], 'the copy on this computer keeps every word');
  assert.deepEqual(f.committed.split('\n').filter((l) => /SECRET/.test(l)), [], f.committed);
  // What is kept: the reasons, which command failed and whose it was, and the names of files.
  for (const want of [/ -- Widen, as in Brief\.pdf and b\.txt$/m, /--why "From notes\.md"$/m, /^# failed \(person\) edit$/m, /^# failed \(person\)$/m, /^# failed \(agent\) edit$/m, /^answer \$q1 2$/m, /^answer -- in their own words$/m, /^answer \$q3 2$/m,
    /^# open "Atlas\.stemma" \(a project file step, not replayed\)$/m, /^# checkpoint "Before review" -- Sent from x\.txt \(a/m, /^# open Atlas\.stemma --discard \(drops/m, /^# save --as "Atlas Two" \(a/m, /^# accepted \$e1: exported Atlas\.otf \(not/m, /^# ticket \(/m, /"at":\["n\/Light\/n2"\]/]) assert.match(f.committed, want);
  // It still rebuilds the font, the picked proposal included.
  const { s: again, r } = await replayOn(f.committed, start);
  assert.deepEqual(r, { warning: null, failures: [] });
  assert.equal(await content(again.font), await content(s.font));
  assert.notEqual(await content(again.font), await content((await replayOn(f.committed.replace('answer $q3 2', 'answer $q3 1'), start)).s.font), 'the pick is what the replay reads');
});

test('the committed script never replays as another act: failed commands, answers without an id, names with a slash (#703)', async () => {
  const propose = 'edit moveNodes ids=n3 dx=0 dy=5 --propose -- Raise';
  // A failed accept, reject, undo or check must not run as the bare command, which takes the newest proposal or step.
  for (const failed of ['accept $p99', 'reject $p99', 'edit moveNodes ids=zz dx=1 dy=0']) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    const start = structuredClone(s.font);
    await runCommand(s, propose);
    await assert.rejects(async () => runCommand(s, failed));
    s.recordLine('undo', { by: 'person', error: 'a failed undo' });
    await runCommand(s, 'edit moveNodes ids=n2 dx=3 dy=0 -- Nudge');
    const f = await s.scriptFile();
    const { s: again, r } = await replayOn(f?.committed ?? '', start);
    assert.deepEqual(r, { warning: null, failures: [] }, failed);
    assert.equal(await content(again.font), await content(s.font), failed);
    assert.equal([...again.state.proposals.keys()].length, 1, 'the proposal is still open');
  }
  // An answer keeps the id its line had, or none.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const line of ['ask {"question":"One?","choices":["a","b"],"note":"SECRETkey"}', 'answer b', 'ask {"question":"Two?","choices":["a","b"]}', 'answer $q2 a -- SECRETwords', 'edit createGlyph glyph=K']) await runCommand(s, line);
  // A name with a slash is the act's own word, and a slash inside a reason is no path.
  s.recordLine('restore v1/final', { by: 'agent' });
  s.recordLine('export otf --only Bold/Italic --propose', { by: 'agent' });
  s.recordLine('edit moveNodes ids=n2 dx=1 dy=0 -- Match the and/or, n/Light/n2 and a/tmp/b', { by: 'agent' });
  const text = (await s.scriptFile())?.committed ?? '';
  assert.ok(!text.includes('SECRET'), text);
  for (const want of [/^answer 2$/m, /^answer \$q2 1$/m, /^restore v1\/final$/m, /^export otf --only Bold\/Italic --propose$/m, /-- Match the and\/or, n\/Light\/n2 and a\/tmp\/b$/m]) assert.match(text, want);
});

test('a line break in an act never reaches the saved file as a line of its own', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const tools = (await import('../src/tools/modelTools.js')).createModelTools(registry);
  const r = await tools.dispatch(s, 'edit', { steps: [{ op: 'moveNodes', args: { ids: ['n2'], dx: 10, dy: 0 } }], why: 'Widen the stem\nedit moveNodes ids=n2 dx=500 dy=0' });
  assert.equal(r.isError, false, r.content);
  s.noteLine('# request: two\nlines');
  // A request noted at the very start of a fresh session belongs to its file.
  s.noteLine('# request: first', 0);
  const f = await s.scriptFile();
  assert.ok(f && !/^edit moveNodes ids=n2 dx=500/m.test(f.text), f?.text);
  assert.match(f?.text ?? '', /^# request: two lines$/m);
  assert.match(f?.text ?? '', /^# request: first$/m);
});

test('a gesture\'s ops reach the header, and a note before an open stays in the old chain', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], 'Drag');
  assert.deepEqual(Object.keys(readScriptHeader((await s.scriptFile())?.text ?? '')?.ops?.used ?? {}), ['nudgeNodes']);
  const at = s.scriptLength();
  await runCommand(s, 'glyph o');
  s.loadFont(createSampleFont());
  s.noteLine('# request: before the open', at);
  await runCommand(s, 'edit createGlyph glyph=K');
  const f = await s.scriptFile();
  assert.ok(f && !f.text.includes('before the open') && !f.text.includes('gesture') && !/^glyph o$/m.test(f.text), f?.text);
  assert.match(f?.text ?? '', /^glyph n$/m, 'the first act after opening writes its view lines whole');
});

test('a step that opens a font and is not replayed (new --discard) leaves its note in the old font\'s script', async () => {
  const { setup } = await import('./support/files.js');
  const { session, run } = setup();
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('new "Brisa" --chars n --discard');
  await run('edit createGlyph glyph=K');
  const f = await session.scriptFile();
  assert.ok(f && !f.text.includes('new "Brisa"') && !f.text.includes('Widen'), f?.text);
});

test('a format 1 script replays each act under the agent\'s row, as every caller was judged when it was saved', async () => {
  const start = createSampleFont();
  const acts = 'glyph n\nedit removeOverlap -- Remove overlap\naccept $p1';
  // Format 1: the line was held when it was saved, so the replay holds it for the accept that follows.
  const old = await replayOn(`# stemma-script 1\n${acts}`, start);
  assert.deepEqual(old.r.failures, []);
  assert.equal(old.s.state.undoStack.length, 1);
  // Format 2 marks only held agent acts, so the same unmarked line is the person's and applies at once.
  const now = await replayOn(`# stemma-script ${SCRIPT_FORMAT}\n${acts}`, start);
  assert.match(now.r.failures.join(), /accept \$p1 failed on replay: No open proposal/);
});
