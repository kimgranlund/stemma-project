// The ci caller (docs/design/cli-ideas.md, section 5): a font repo's CI run reads, checks and exports
// into a folder, and is refused whatever would change the font or its folder. Each case is judged by
// the font and the folder afterwards. Also the binary's --ci flag and its init, eval and proof verbs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile, mkdir, chmod, cp, rm, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { saveProject } from '../src/store/project.js';
import { settingsOf } from '../src/core/model.js';
import { decide, callerLabel, CALLER_KINDS } from '../src/core/policy.js';
import { landsChanges, changesNothing } from '../src/agent/commitTools.js';
import { replayScript, SCRIPT_FORMAT } from '../src/agent/scriptFile.js';
import { createNodeFS, openHost } from '../bin/host.mjs';
import { initCi, findFonts, workflowText, runProjectEvals, projectAssertion, proofAgainst, stemmaCommit, defaultBranch, WORKFLOW_PATH } from '../bin/ci.mjs';
import { tempDir } from './support/tempDirs.js';

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const tools = createModelTools(registry);

/** A repository folder holding the sample font as a .stemma project; returns the repository and the project folder. */
async function sampleRepo() {
  const repo = await tempDir('stemma-ci-');
  await saveProject(createNodeFS(repo), createSampleFont());
  return { repo, folder: join(repo, 'StemmaTest.stemma') };
}

/** Every file under a folder with a hash of its bytes, so "the folder is unchanged" is checked byte for byte. @param {string} dir */
async function snapshot(dir) {
  const out = {};
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const p = join(e.parentPath, e.name);
    out[p.slice(dir.length)] = createHash('sha256').update(await readFile(p)).digest('hex');
  }
  return out;
}

/** The lines a CI run must be refused: an edit, a proposal, accept, reject, undo, redo, save and the other file acts. */
const REFUSED = [
  ['edit setWidth width=640 -- Wider n', /CI may not edit the font/],
  ['propose setWidth width=640 -- Wider n', /CI may not edit the font/],
  ['edit setWidth width=640 --propose -- Wider n', /CI may not edit the font/],
  ['edit setWidth width=640 --plan', /CI may not edit the font/],
  ['edit removeOverlap -- Merge', /CI may not/],
  ['gesture [{"op":"setWidth","args":{"width":640}}] -- Drag', /CI may not run a canvas gesture/],
  ['apply inkTrap n / all >> corner[concave][sharp] --depth 0.5stem', /CI may not edit the font/],
  ['accept', /CI may not accept a proposal/],
  ['commit', /CI may not accept a proposal/],
  ['reject', /CI may not reject a proposal/],
  ['undo', /CI may not undo/],
  ['redo', /CI may not redo/],
  ['save', /CI may not save the project/],
  ['save --as Copy', /CI may not save a copy/],
  ['open Other', /CI may not open another project/],
  ['new Other', /CI may not start a new family/],
  ['delete Other', /CI may not delete a project/],
  ['storage free', /CI may not free storage/],
  ['checkpoint before', /CI may not make a checkpoint/],
  ['restore before', /CI may not restore a checkpoint/],
  ['export otf --propose', /CI may not hold an export as a proposal/],
];

test('the ci row: reads and exports are direct, every edit is refused, and it neither lands nor proposes', () => {
  const settings = settingsOf(createSampleFont()).agent;
  assert.ok(CALLER_KINDS.includes('ci'));
  assert.equal(decide('ci', { read: true }, settings).verdict, 'direct');
  assert.deepEqual(decide('ci', { export: true }, settings), { verdict: 'direct', column: 'export', reason: null });
  // Export is judged on its own column whether or not the font lists it in alwaysPropose.
  assert.equal(decide('ci', { export: true }, { ...settings, alwaysPropose: [] }).verdict, 'direct');
  for (const act of [{ glyphs: 0 }, { glyphs: 1, ops: ['setWidth'] }, { glyphs: 99 }, { glyphs: 0, pairs: 1 }, { glyphs: 1, ops: ['removeOverlap'] }, { glyphs: 1, export: true }, { glyphs: 0, ops: ['export', 'setWidth'] }]) {
    const d = decide('ci', act, settings);
    assert.equal(d.verdict, 'refuse', JSON.stringify(act));
    assert.match(String(d.reason), /^CI may not .*without --ci/, JSON.stringify(act));
  }
  assert.equal(landsChanges('ci'), false);
  assert.deepEqual(CALLER_KINDS.filter(changesNothing), ['ci']);
  assert.equal(callerLabel('ci'), 'CI');
  // The other rows' exports are judged as before the ci row.
  assert.equal(decide('agent', { export: true }, { ...settings, alwaysPropose: [] }).verdict, 'direct');
  assert.equal(decide('mcp', { export: true }, { ...settings, alwaysPropose: [] }).column, 'edit');
  assert.equal(decide('web', { export: true }, { ...settings, alwaysPropose: [] }).verdict, 'refuse');
});

test('a CI run cannot change the font or its folder: an edit, a proposal, accept, undo and save are refused and leave both as they were', async () => {
  const { folder } = await sampleRepo();
  // The designer left one edit on the undo stack and one proposal open, so accept, reject and undo have something to take.
  const host = await openHost({ folder, caller: 'ci', out: join(folder, '..', 'dist') });
  const { session } = host;
  await runCommand(session, 'edit nudgeNodes ids=n2 dx=0 dy=10 -- Nudge up');
  await runCommand(session, 'propose setWidth width=500 -- Narrow n');
  const font = JSON.stringify(session.font);
  const files = await snapshot(folder);
  for (const [line, why] of REFUSED) await assert.rejects(host.run(line), why, line);
  assert.equal(JSON.stringify(session.font), font, 'the font is as it was');
  assert.deepEqual([session.state.undoStack.length, session.state.redoStack.length, session.state.proposals.size, session.state.exports.size], [1, 0, 1, 0]);
  assert.deepEqual(await snapshot(folder), files, 'the folder is as it was, byte for byte');
});

test('a "# by" mark never loosens: a CI run that reads "# by shell" (or person, agent, mcp, web) stays CI, on -e lines, in an eval case and in a script', async () => {
  const { repo, folder } = await sampleRepo();
  const files = await snapshot(folder);
  // The review's line: the mark lifted the edit and the save to the shell's row, and the folder was written.
  const lifted = spawnSync(process.execPath, [BIN, folder, '--ci', '--json', '-e', '# by shell', '-e', 'edit setWidth width=640 -- w', '-e', '# by shell', '-e', 'save'], { encoding: 'utf8' });
  assert.equal(lifted.status, 1, lifted.stdout);
  const said = lifted.stdout.trim().split('\n').map((l) => JSON.parse(l)).filter((x) => !x.line.startsWith('#'));
  assert.deepEqual(said.map((x) => x.line), ['edit setWidth width=640 -- w', 'save']);
  assert.match(said[0].error, /CI may not edit the font/);
  assert.match(said[1].error, /CI may not save the project/);
  assert.deepEqual(await snapshot(folder), files, 'the folder is as it was, byte for byte');

  // Every refused line, after a mark of every other caller, in one session with something to undo and to accept.
  const host = await openHost({ folder, caller: 'ci', out: join(repo, 'dist') });
  const { session } = host;
  await runCommand(session, 'edit nudgeNodes ids=n2 dx=0 dy=10 -- Nudge up');
  await runCommand(session, 'propose setWidth width=500 -- Narrow n');
  const font = JSON.stringify(session.font);
  for (const by of CALLER_KINDS.filter((k) => k !== 'ci')) {
    for (const [line, why] of REFUSED) {
      assert.equal(await host.run(`# by ${by}`), null);
      await assert.rejects(host.run(line), why, `# by ${by}, then ${line}`);
    }
  }
  assert.equal(JSON.stringify(session.font), font, 'the font is as it was');
  assert.deepEqual([session.state.undoStack.length, session.state.redoStack.length, session.state.proposals.size, session.state.exports.size], [1, 0, 1, 0]);
  // The act is still written as CI's, and the mark is spent by the one act after it.
  assert.equal(await host.run('# by shell'), null);
  assert.ok((await host.run('check all')).glyphs > 0);
  const script = session.scriptText().split('\n');
  assert.equal(script.at(-2), '# by ci');
  assert.equal(script.at(-1), 'check all');
  assert.deepEqual(await snapshot(folder), files);

  // A script file: marked acts, and a format 1 script, whose every act replays under "# by agent".
  const marked = join(repo, 'marked.stemma-script');
  await writeFile(marked, ['# by agent', 'edit setWidth width=640 -- w', '# by person', 'undo', '# by shell', 'checkpoint lifted', '# by shell', 'save', ''].join('\n'));
  const ran = spawnSync(process.execPath, [BIN, folder, '--ci', '--json', '--script', marked], { encoding: 'utf8' });
  assert.equal(ran.status, 1);
  const rows = ran.stdout.trim().split('\n').map((l) => JSON.parse(l)).filter((x) => !x.line.startsWith('#'));
  assert.deepEqual(rows.map((x) => [x.line, /CI may not/.test(x.error ?? '')]), [['edit setWidth width=640 -- w', true], ['undo', true], ['checkpoint lifted', true], ['save', true]]);
  const old = await openHost({ folder, caller: 'ci', out: join(repo, 'dist') });
  const before = JSON.stringify(old.session.font);
  const replayed = await replayScript('# stemma-script 1\nedit setWidth width=640 -- w\nsave\n', { registry, run: (line, opts) => old.run(line, opts) });
  assert.match(replayed.failures[0], /CI may not edit the font/);
  assert.equal(JSON.stringify(old.session.font), before);
  assert.deepEqual(await snapshot(folder), files);

  // A project eval case: its lines are the repository's, so a mark in one is no way round the row either.
  await mkdir(join(folder, 'eval', 'cases'), { recursive: true });
  await writeFile(join(folder, 'eval', 'cases', 'lift.json'), JSON.stringify([
    { id: 'edit', calls: ['# by shell', 'edit setWidth width=640 -- w'], expect: [{ error: 'CI may not edit the font' }] },
    { id: 'save', calls: ['# by shell', 'save'], expect: [{ error: 'CI may not save the project' }] },
    { id: 'agent', calls: ['# by agent', 'edit setWidth width=640 -- w'], expect: [{ error: 'CI may not edit the font' }] },
  ]));
  const cases = await snapshot(folder);
  const evals = await runProjectEvals(folder);
  assert.deepEqual(evals.results.map((r) => [r.id, r.pass, r.failures]), [['edit', true, []], ['save', true, []], ['agent', true, []]]);
  assert.deepEqual(await snapshot(folder), cases);
});

test('a "# by" mark still tightens: the designer\'s and the shell\'s replays hold or refuse a marked act as before, and a guest\'s mark cannot lift it', async () => {
  const width = (/** @type {any} */ session) => session.font.glyphs.n.layers[session.font.masters[0].id].width;
  // The person (a replay in the page) and the shell: a mark of a stricter caller puts the act under that row.
  const { folder } = await sampleRepo();
  const shell = await openHost({ folder, caller: 'shell' });
  const person = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const [name, session, run] of /** @type {const} */ ([['person', person, (/** @type {string} */ l) => runCommand(person, l)], ['shell', shell.session, (/** @type {string} */ l) => shell.run(l)]])) {
    const was = width(session);
    await run('# by agent');
    assert.match((await run('edit removeOverlap -- Merge')).proposal, /^\$p/, `${name}: the agent's listed op is held`);
    await run('# by mcp');
    assert.match((await run('edit setWidth width=640 -- Wider n')).proposal, /^\$p/, `${name}: an MCP client's edit is held`);
    await run('# by web');
    await assert.rejects(run('edit removeOverlap -- Merge'), /a web page may not run removeOverlap/, name);
    await run('# by ci');
    await assert.rejects(run('edit setWidth width=640 -- Wider n'), /CI may not edit the font/, name);
    assert.equal(width(session), was, `${name}: nothing applied`);
    assert.equal(session.state.proposals.size, 2, name);
    // The mark is spent: the next line is the caller's own, and applies.
    assert.equal((await run('edit setWidth width=640 -- Wider n')).proposal, undefined, name);
    assert.equal(width(session), 640, name);
  }
  // An MCP client: "# by shell", "# by person" and "# by agent" would each lift its small edit to direct.
  const mcp = await openHost({ folder, caller: 'mcp' });
  const was = width(mcp.session);
  for (const by of ['shell', 'person', 'agent']) {
    await mcp.run(`# by ${by}`);
    assert.match((await mcp.run('edit setWidth width=640 -- Wider n')).proposal, /^\$p/, `mcp after # by ${by}`);
    await mcp.run(`# by ${by}`);
    await assert.rejects(mcp.run('undo'), /an MCP client may list the history but not undo/, `mcp after # by ${by}`);
  }
  assert.equal(width(mcp.session), was);
  // A stricter mark still applies to it: a web page's listed op is refused, where an MCP client's is held.
  await mcp.run('# by web');
  await assert.rejects(mcp.run('edit removeOverlap -- Merge'), /a web page may not run removeOverlap/);
});

test('a model tool call run as ci is refused the same way, so the gate is the session\'s and not the command line\'s', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(session, 'propose setWidth width=500 -- Narrow n');
  const font = JSON.stringify(session.font);
  for (const [name, input] of /** @type {[string, any][]} */ ([
    ['edit', { steps: [{ op: 'setWidth', args: { width: 640 }, glyph: 'n' }], why: 'Wider n' }],
    ['edit', { steps: [{ op: 'setWidth', args: { width: 640 }, glyph: 'n' }], why: 'Wider n', propose: true }],
    ['commit', {}],
    ['commit', { proposal: '$p1', reject: true }],
    ['history', { action: 'undo' }],
  ])) {
    const r = await tools.dispatch(session, name, input, { by: 'ci' });
    assert.equal(r.isError, true, `${name} ${JSON.stringify(input)}`);
    assert.match(r.content, /CI may not/);
  }
  assert.equal(JSON.stringify(session.font), font);
  assert.equal(session.state.proposals.size, 1);
});

test('a CI run reads, checks and exports into a folder, and its script marks every act "# by ci"', async () => {
  const { repo, folder } = await sampleRepo();
  const out = join(repo, 'dist');
  const host = await openHost({ folder, caller: 'ci', out });
  const files = await snapshot(folder);
  const checked = await host.run('check all');
  assert.ok(checked.glyphs > 0 && Array.isArray(checked.warnings));
  assert.ok((await host.run('find n / all >> node')).count > 0);
  assert.match((await host.run('render')).svg, /^<svg/);
  const exported = await host.run('export otf');
  assert.equal(exported.proposal, undefined, 'written, not held');
  assert.ok(host.exported.length && host.exported.every((p) => p.startsWith(out)));
  assert.ok((await readFile(host.exported[0])).length > 100);
  await assert.rejects(host.run('edit setWidth width=640 -- Wider n'), /CI may not edit/);
  assert.deepEqual(await snapshot(folder), files);

  const { text } = await host.session.scriptFile({});
  const lines = text.split('\n');
  assert.equal(lines[0], `# stemma-script ${SCRIPT_FORMAT}`);
  for (const act of ['check all', 'find n / all >> node', 'render', '# export otf (a project file step, not replayed)', '# failed (ci): edit setWidth width=640 -- Wider n']) {
    const at = lines.indexOf(act);
    assert.ok(at > 0, `${act} is in the script`);
    assert.equal(lines[at - 1], '# by ci', `${act} is marked`);
  }
  // A replay, which runs as the person, refuses what CI was refused: the mark puts the act under CI's row again.
  const replay = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = JSON.stringify(replay.font);
  const r = await replayScript(text, { registry, run: (line, opts) => runCommand(replay, line, { record: false, ...opts }) });
  assert.deepEqual(r.failures, []);
  assert.equal(JSON.stringify(replay.font), before);
});

test('check --strict fails on any warning and passes a clean font; without it the same warnings are a list', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const clean = await runCommand(session, 'check all --strict');
  assert.deepEqual(clean.warnings, []);
  // One master of n loses a node, so its masters no longer match.
  const first = session.font.masters[0].name;
  await runCommand(session, `master ${first}`);
  await runCommand(session, 'edit deleteNodes ids=n2 --this-master -- Break n');
  await runCommand(session, 'accept');
  const listed = await runCommand(session, 'check n');
  assert.ok(listed.warnings.length > 0);
  await assert.rejects(runCommand(session, 'check n --strict'), (/** @type {Error} */ err) => {
    assert.match(err.message, /^check --strict: \d+ warnings?, and --strict fails on any/);
    assert.ok(err.message.includes(listed.warnings[0].message));
    return true;
  });
  await assert.rejects(runCommand(session, 'check all --strict'), /check --strict/);
  await assert.rejects(runCommand(session, 'check --strct'), /strct/);
});

test('stemma FOLDER --ci runs every line as ci: status 1 on a refused edit, exports into --out, and writes nothing to the folder', async () => {
  const { repo, folder } = await sampleRepo();
  const files = await snapshot(folder);
  const run = (/** @type {string[]} */ args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: repo });
  const ok = run([folder, '--ci', '--json', '--out', 'dist', '-e', 'check all --strict', '-e', 'export otf']);
  assert.equal(ok.status, 0, ok.stderr);
  const rows = ok.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows[0].result.warnings, []);
  // Several masters: the static fonts come in one zip.
  assert.ok(rows[1].result.builds.length > 1 && rows[1].result.builds.every((/** @type {any} */ b) => /\.otf$/.test(b.fileName) && /^sha256:/.test(b.digest)));
  assert.equal((await readdir(join(repo, 'dist'))).length, 1);
  const no = run([folder, '--ci', '--json', '-e', 'edit setWidth width=640 -- Wider n', '-e', 'save']);
  assert.equal(no.status, 1);
  assert.deepEqual(no.stdout.trim().split('\n').map((l) => /CI may not/.test(JSON.parse(l).error)), [true, true]);
  // Without --ci the same line lands, so the refusal is the caller's and not the line's.
  const shell = run([folder, '--json', '-e', 'edit setWidth width=640 -- Wider n']);
  assert.equal(shell.status, 0, shell.stderr);
  assert.equal(JSON.parse(shell.stdout.trim()).result.applied, true);
  // The flags that write the folder are usage errors with --ci, said before anything opens.
  for (const args of [[folder, '--ci', '--save'], [folder, '--ci', '--save-anyway'], [join(repo, 'New.stemma'), '--ci', '--new', 'New'], ['mcp', folder, '--ci']]) {
    const bad = run(args);
    assert.equal(bad.status, 2, args.join(' '));
    assert.match(bad.stderr, /Usage:/);
  }
  assert.deepEqual(await snapshot(folder), files);
  assert.deepEqual(await readdir(repo).then((l) => l.sort()), ['StemmaTest.stemma', 'dist']);
});

test('stemma init --ci writes a workflow with the check, eval, export and proof steps for each font found', async () => {
  const { repo, folder } = await sampleRepo();
  const files = await snapshot(folder);
  await mkdir(join(repo, 'fonts'));
  await cp(folder, join(repo, 'fonts', 'Second.stemma'), { recursive: true });
  await mkdir(join(repo, 'Empty.stemma'));
  assert.deepEqual(await findFonts(repo), ['StemmaTest.stemma', 'fonts/Second.stemma']);
  const r = spawnSync(process.execPath, [BIN, 'init', '--ci', repo], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const yaml = await readFile(join(repo, WORKFLOW_PATH), 'utf8');
  // Stemma's checkout is pinned to the commit this init ran from; the temporary repository names no default branch, so pushes to main run it.
  const commit = await stemmaCommit();
  assert.equal(yaml, workflowText({ fonts: [{ path: 'StemmaTest.stemma', variable: true }, { path: 'fonts/Second.stemma', variable: true }], stemmaRef: commit?.sha ?? 'main', branch: 'main' }));
  // The steps, in order, each with the command it runs.
  const steps = [...yaml.matchAll(/^ {6}- name: (.*)$/gm)].map((m) => m[1]);
  assert.deepEqual(steps, ['Check out the font', 'Check out the base branch', 'Check out Stemma', 'Set up Node', 'Check', 'Project evals', 'Export', 'Keep the fonts', 'Proof against the base branch', 'Keep the proof']);
  for (const command of [
    'stemma.mjs "$FONT" --ci -e \'check all --strict\'',
    'stemma.mjs eval "$FONT"',
    'stemma.mjs "$FONT" --ci --out dist -e "export $format"',
    'stemma.mjs proof "$FONT" --against ".stemma-base/$FONT" --allow-missing --out proof',
  ]) assert.ok(yaml.includes(command), command);
  assert.ok(yaml.includes('- { path: "StemmaTest.stemma", formats: "otf ttf variable" }'));
  assert.ok(yaml.includes('ref: ${{ github.event.pull_request.base.sha }}'));
  assert.match(yaml, /^on:\n {2}pull_request:\n {2}push:/m);
  assert.match(yaml, /^permissions:\n {2}contents: read$/m);
  assert.equal(yaml.match(/upload-artifact@/g)?.length, 2);
  // YAML's shape, without a parser: no tabs, even indents, and every action pinned to a commit.
  assert.ok(!yaml.includes('\t'));
  for (const line of yaml.split('\n')) assert.equal(line.match(/^ */)?.[0].length % 2, 0, line);
  for (const uses of yaml.matchAll(/uses: (\S+)/g)) assert.match(uses[1], /^actions\/[a-z-]+@[0-9a-f]{40}$/);
  // Every command the workflow runs is one the binary takes: no line of it is a usage error.
  for (const m of yaml.matchAll(/stemma\.mjs (.*)$/gm)) {
    const words = m[1].replace(/"\$FONT"/g, folder).replace('".stemma-base/$FONT"', folder).replace('$format', 'otf').match(/'[^']*'|"[^"]*"|\S+/g)?.map((w) => w.replace(/^['"]|['"]$/g, '')) ?? [];
    const ran = spawnSync(process.execPath, [BIN, ...words], { encoding: 'utf8', cwd: await tempDir('stemma-ci-run-') });
    assert.equal(ran.status, 0, `${m[1]}\n${ran.stderr}`);
  }
  // A second run leaves the designer's file alone unless forced; a folder with no font is refused.
  await writeFile(join(repo, WORKFLOW_PATH), '# mine\n');
  await assert.rejects(initCi(repo), /already exists/);
  assert.equal(await readFile(join(repo, WORKFLOW_PATH), 'utf8'), '# mine\n');
  await initCi(repo, { force: true });
  assert.equal(await readFile(join(repo, WORKFLOW_PATH), 'utf8'), yaml);
  await assert.rejects(initCi(await tempDir('stemma-none-')), /no \.stemma project/);
  assert.equal(spawnSync(process.execPath, [BIN, 'init', repo], { encoding: 'utf8' }).status, 2);
  assert.throws(() => workflowText({ fonts: [] }), /at least one font/);
  // A font with one master is not asked for a variable font.
  assert.ok(workflowText({ fonts: [{ path: 'One.stemma', variable: false }] }).includes('formats: "otf ttf" }'));
  assert.deepEqual(await snapshot(folder), files);
});

test('stemma eval runs the project\'s own cases as ci: a failing case is status 1, and a case cannot change the font', async () => {
  const { folder } = await sampleRepo();
  assert.deepEqual(await runProjectEvals(folder), { cases: 0, failed: 0, results: [], exported: [] });
  await mkdir(join(folder, 'eval', 'cases'), { recursive: true });
  await writeFile(join(folder, 'eval', 'cases', 'a.json'), JSON.stringify({ id: 'clean', calls: ['check all'], expect: [{ result: 'warnings.length', atMost: 0 }, { result: 'glyphs', atLeast: 1 }] }));
  await writeFile(join(folder, 'eval', 'cases', 'b.json'), JSON.stringify({ cases: [
    { id: 'edit-refused', calls: ['edit setWidth width=640 -- Wider n'], expect: [{ error: 'CI may not edit' }] },
    { id: 'svg', calls: ['glyph n', 'render'], expect: [{ result: 'svg', matches: '^<svg' }, { result: 'nope', exists: false }] },
  ] }));
  const files = await snapshot(folder);
  const good = await runProjectEvals(folder);
  assert.deepEqual(good.results.map((r) => [r.id, r.pass, r.failures]), [['clean', true, []], ['edit-refused', true, []], ['svg', true, []]]);
  assert.equal(spawnSync(process.execPath, [BIN, 'eval', folder], { encoding: 'utf8' }).status, 0);
  await writeFile(join(folder, 'eval', 'cases', 'c.json'), JSON.stringify([
    { id: 'wrong', calls: ['check all'], expect: [{ result: 'glyphs', equals: -1 }] },
    { id: 'line-fails', calls: ['edit setWidth width=640 -- Wider n'], expect: [{ result: 'applied', equals: true }] },
    { id: 'no-expect', calls: ['check all'], expect: [] },
    { id: 'unknown', calls: ['check all'], expect: [{ unchanged: true }] },
  ]));
  await writeFile(join(folder, 'eval', 'cases', 'd.json'), '{ not json');
  const bad = spawnSync(process.execPath, [BIN, 'eval', folder, '--json'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  const rows = bad.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => [r.id, r.pass]), [['clean', true], ['edit-refused', true], ['svg', true], ['wrong', false], ['line-fails', false], ['no-expect', false], ['unknown', false], ['d.json', false]]);
  assert.match(rows[3].failures[0], /result\.glyphs is \d+, expected -1/);
  assert.match(rows[4].failures[0], /a line failed: edit: CI may not edit/);
  assert.match(rows[6].failures[0], /unknown assertion/);
  assert.equal(projectAssertion({ error: 'x' }, { last: null, error: null }), 'expected an error matching /x/, but the lines ran');
  assert.equal(projectAssertion({ result: 'a.b', equals: 2 }, { last: { a: { b: 2 } }, error: null }), null);
  // The cases were added by the test; nothing else in the folder moved.
  const after = await snapshot(folder);
  for (const [p, h] of Object.entries(files)) assert.equal(after[p], h, p);
});

test('stemma proof draws what differs from a second checkout as SVG, before and after, and writes neither folder', async () => {
  const { repo, folder } = await sampleRepo();
  const base = join(repo, 'base', 'StemmaTest.stemma');
  await cp(folder, base, { recursive: true });
  const same = await proofAgainst({ folder, against: base, out: join(repo, 'proof-same') });
  assert.equal(same.changed.length, 0);
  assert.ok(same.compared > 0);
  assert.match(await readFile(same.index, 'utf8'), /Nothing to show/);
  // The branch widens n in every master and saves; the base checkout stays as it was.
  const edit = spawnSync(process.execPath, [BIN, folder, '-e', 'glyph n', '-e', 'edit setWidth width=777 --all-masters -- Wider n', '-e', 'save'], { encoding: 'utf8' });
  assert.equal(edit.status, 0, edit.stderr);
  const [branch, checkout] = [await snapshot(folder), await snapshot(base)];
  const out = join(repo, 'proof');
  const r = spawnSync(process.execPath, [BIN, 'proof', folder, '--against', base, '--out', out, '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const { changed, hasBase } = JSON.parse(r.stdout);
  assert.equal(hasBase, true);
  const masters = createSampleFont().masters.map((m) => m.name);
  assert.deepEqual(changed.map((/** @type {any} */ c) => [c.glyph, c.master, c.kind]), masters.map((m) => ['n', m, 'changed']));
  for (const c of changed) {
    const [before, after] = [await readFile(join(out, c.before), 'utf8'), await readFile(join(out, c.after), 'utf8')];
    assert.match(before, /^<svg/);
    assert.match(after, /^<svg/);
    assert.notEqual(before, after);
  }
  const index = await readFile(join(out, 'index.md'), 'utf8');
  assert.ok(index.includes(`| n | ${masters[0]} | changed | ![](${changed[0].before}) | ![](${changed[0].after}) |`));
  // A base with no project (the font is new on this branch): every drawing is added, with no "before".
  const fresh = await proofAgainst({ folder, against: join(repo, 'base', 'Missing.stemma'), out: join(repo, 'proof-new'), allowMissing: true });
  assert.equal(fresh.changed.length, fresh.compared);
  assert.ok(fresh.changed.every((c) => c.kind === 'added' && c.before === null));
  const said = spawnSync(process.execPath, [BIN, 'proof', folder, '--against', join(repo, 'base', 'Missing.stemma'), '--allow-missing', '--out', join(repo, 'proof-new'), '--json'], { encoding: 'utf8' });
  assert.equal(JSON.parse(said.stdout).hasBase, false, 'the font is taken as new');
  assert.equal(spawnSync(process.execPath, [BIN, 'proof', folder], { encoding: 'utf8' }).status, 2, 'proof needs --against');
  assert.deepEqual(await snapshot(folder), branch);
  assert.deepEqual(await snapshot(base), checkout);
});

test('stemma proof ends with status 2, names the folder and writes nothing when --against is missing or holds no project (#873)', async () => {
  const { repo, folder } = await sampleRepo();
  await mkdir(join(repo, 'Empty.stemma'));
  await mkdir(join(repo, 'Notes.stemma'));
  await writeFile(join(repo, 'Notes.stemma', 'README.md'), 'no font here\n');
  await writeFile(join(repo, 'File.stemma'), 'a file\n');
  const files = await snapshot(repo), top = (await readdir(repo)).sort();
  const failures = [];
  for (const [base, why, flags] of /** @type {[string, string, string[]][]} */ ([
    ['Missing.stemma', 'does not exist', []],
    ['Empty.stemma', 'holds no project', []],
    ['Notes.stemma', 'holds no project', []],
    ['File.stemma', 'is a file', []],
    ['File.stemma', 'is a file', ['--allow-missing']],
  ])) {
    // Without --out, proof writes proof/ into the current folder, which is the repository here.
    const r = spawnSync(process.execPath, [BIN, 'proof', folder, '--against', base, ...flags], { encoding: 'utf8', cwd: repo });
    const wrote = (await readdir(repo)).filter((name) => !top.includes(name));
    if (r.status !== 2 || r.stdout || wrote.length || !r.stderr.startsWith(`stemma: proof: --against ${base} ${why}`)) failures.push({ base, flags, status: r.status, stdout: r.stdout, stderr: r.stderr, wrote });
    await rm(join(repo, 'proof'), { recursive: true, force: true });
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(await snapshot(repo), files);
});

test('stemma proof names a base folder it cannot read and says what to do, with status 2 and nothing written (#881)', async (t) => {
  const { repo, folder } = await sampleRepo();
  const copy = async (/** @type {string} */ name) => { await cp(folder, join(repo, name), { recursive: true }); return join(repo, name); };
  await writeFile(join(await copy('Broken.stemma'), 'stemma.json'), '{ nope');
  await writeFile(join(await copy('Settings.stemma'), 'settings', 'font.json'), '{ nope');
  await symlink('Loop2.stemma', join(repo, 'Loop.stemma'));
  await symlink('Loop.stemma', join(repo, 'Loop2.stemma'));
  await writeFile(join(repo, 'File.stemma'), 'a file\n');
  /** @type {[string, string][]} */
  const cases = [
    ['Broken.stemma', 'has a broken stemma.json: .*; mend that folder, or check it out again'],
    ['Settings.stemma', 'could not be opened: .*; mend that folder, or check it out again'],
    ['Loop.stemma', 'runs into a loop of symbolic links; give the \\.stemma folder itself'],
    ['File.stemma/Base.stemma', 'runs through a file as if it were a folder; check the path'],
  ];
  // Two ways to have no permission: the folder itself, and one inside it. The administrator reads both all the same, so there is nothing to see then.
  const locked = [await copy('Locked.stemma'), join(await copy('Inside.stemma'), 'sources')];
  // Opened again here: a folder that cannot be read cannot be removed either.
  try {
    for (const dir of locked) await chmod(dir, 0);
    if (await readdir(locked[0]).then(() => false, () => true)) cases.push(...['Locked.stemma', 'Inside.stemma'].map((name) => /** @type {[string, string]} */ ([name, `may not be read \\(at .*${name}/.*\\): permission denied; give yourself read access`])));
    else t.diagnostic('this user reads every folder, so the two cases without permission were left out');
    const top = (await readdir(repo)).sort();
    for (const [base, why] of cases) {
      for (const flags of [[], ['--allow-missing']]) {
        const r = spawnSync(process.execPath, [BIN, 'proof', folder, '--against', base, ...flags], { encoding: 'utf8', cwd: repo });
        assert.match(r.stderr, new RegExp(`^stemma: proof: --against ${base} ${why}.*\n$`), flags.join());
        assert.deepEqual([r.status, r.stdout], [2, '']);
        assert.deepEqual((await readdir(repo)).sort(), top, `${base}: nothing was written`);
      }
    }
  } finally { for (const dir of locked) await chmod(dir, 0o755); }
});

test('stemma proof --allow-missing refuses an --out inside the base that does not exist, so no run makes that folder (#881)', async () => {
  const { repo, folder } = await sampleRepo();
  await symlink(repo, join(repo, 'link'));
  const proof = (/** @type {string} */ out) => spawnSync(process.execPath, [BIN, 'proof', folder, '--against', 'New.stemma', '--allow-missing', '--out', out], { encoding: 'utf8', cwd: repo });
  for (const out of ['New.stemma', 'New.stemma/proof', 'link/New.stemma/proof']) {
    const r = proof(out);
    assert.ok(r.stderr.startsWith(`stemma: proof: --out ${out} is inside --against New.stemma, which does not exist`), r.stderr);
    assert.deepEqual([r.status, r.stdout, existsSync(join(repo, 'New.stemma'))], [2, '', false]);
  }
  // A folder beside it whose name begins the same is another folder.
  const beside = proof('New.stemma-proof');
  assert.equal(beside.status, 0, beside.stderr);
  assert.ok(existsSync(join(repo, 'New.stemma-proof', 'index.md')) && !existsSync(join(repo, 'New.stemma')));
});

test('--against, --allow-missing and --force are refused by a command that does not use them, which names the one that does (#881)', async () => {
  const { repo, folder } = await sampleRepo();
  const files = await snapshot(repo);
  for (const [args, said] of /** @type {[string[], string][]} */ ([
    [[folder, '-e', 'check all', '--force'], '--force belongs to stemma init --ci, and a run of command lines does not use it'],
    [[folder, '--ci', '-e', 'check all', '--against', folder], '--against belongs to stemma proof, and a run of command lines does not use it'],
    [['mcp', folder, '--allow-missing'], '--allow-missing belongs to stemma proof, and stemma mcp does not use it'],
    [['eval', folder, '--against', folder], '--against belongs to stemma proof, and stemma eval does not use it'],
    [['proof', folder, '--against', folder, '--force'], '--force belongs to stemma init --ci, and stemma proof does not use it'],
    [['init', '--ci', repo, '--allow-missing'], '--allow-missing belongs to stemma proof, and stemma init does not use it'],
  ])) {
    const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: repo, input: '' });
    assert.ok(r.stderr.startsWith(`stemma: ${said}; leave it out\n`), `${args.join(' ')}: ${r.stderr}`);
    assert.deepEqual([r.status, r.stdout], [2, '']);
  }
  assert.deepEqual(await snapshot(repo), files);
});

test('the workflow\'s proof step passes on the pull request that adds a font, and says the font is taken as new (#873)', async () => {
  const { repo, folder } = await sampleRepo();
  const masters = createSampleFont().masters.length, glyphs = Object.keys(createSampleFont().glyphs).length;
  const step = (/** @type {string | null} */ root) => {
    const yaml = workflowText({ fonts: [{ path: 'StemmaTest.stemma', variable: true }], root });
    const line = /stemma\.mjs (proof .*)$/m.exec(yaml)?.[1] ?? '';
    return (line.match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replaceAll('"', '').replace('$FONT', 'StemmaTest.stemma'));
  };
  // The base branch's checkout: without the font's folder, then, for a repository that is itself the project, a folder with other files.
  await mkdir(join(repo, '.stemma-base'));
  for (const root of [null, 'StemmaTest.stemma']) {
    if (root) {
      await mkdir(join(repo, '.stemma-base', root));
      await writeFile(join(repo, '.stemma-base', root, 'README.md'), 'a font to come\n');
    }
    const r = spawnSync(process.execPath, [BIN, ...step(root)], { encoding: 'utf8', cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.startsWith(`no project at .stemma-base/StemmaTest.stemma, so the font is taken as new: ${masters * glyphs} glyph drawings added; see `), r.stdout);
    assert.match(await readFile(join(repo, 'proof', 'index.md'), 'utf8'), /holds no project, so every drawing is new/);
  }
  // Once the base branch has the font, the same step compares.
  await cp(folder, join(repo, '.stemma-base', 'StemmaTest.stemma'), { recursive: true });
  const same = spawnSync(process.execPath, [BIN, ...step(null)], { encoding: 'utf8', cwd: repo });
  assert.equal(same.status, 0, same.stderr);
  assert.ok(same.stdout.startsWith(`0 of ${masters * glyphs} glyph drawings differ from .stemma-base/StemmaTest.stemma; see `), same.stdout);
});

test('stemma eval and stemma proof say what they found on opening, on stderr and once, and a case\'s own words on stdout lose their escape characters and direction marks (#731)', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'stemma-ci-found-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  // o.glif holds n's id, as an editor that copies a glyph leaves it; the base checkout is the same folder.
  const font = createSampleFont();
  for (const [i, g] of Object.values(font.glyphs).entries()) /** @type {any} */ (g).id = `01MADJC70GSD1TRYG0AA8X000${i}`;
  font.glyphs.o.id = font.glyphs.n.id;
  await saveProject(createNodeFS(repo), font);
  const folder = join(repo, 'StemmaTest.stemma'), base = join(repo, 'base', 'StemmaTest.stemma');
  await cp(folder, base, { recursive: true });
  await mkdir(join(folder, 'eval', 'cases'), { recursive: true });
  const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
  const said = 'stemma: opening the font found 1 problem:\nstemma: 1 glyph had the Stemma glyph id of another glyph: o had n\'s\n';
  // With no case nothing opens, so nothing was found.
  assert.equal(run('eval', folder).stderr, '');
  await writeFile(join(folder, 'eval', 'cases', 'a.json'), JSON.stringify([
    { id: 'good', calls: ['check all'], expect: [{ result: 'glyphs', atLeast: 1 }] },
    { id: 'bad\x1b[2J', calls: ['check all'], expect: [{ result: 'glyphs', equals: -1 }, { error: 'zz\x1b[2J\u202e' }] },
  ]));
  const evals = run('eval', folder);
  assert.deepEqual([evals.status, evals.stderr], [1, said], 'two cases open the folder twice and say it once');
  // The case's own words, its id and the text it expects, are safe for a terminal.
  assert.equal(evals.stdout, 'FAIL bad [2J (a.json)\n  result.glyphs is 3, expected -1\n  expected an error matching /zz [2J/, but the lines ran\nProject evals: 1/2 pass\n');
  // Nor can they stand where the summary does: a failure's later lines are indented under its case.
  await writeFile(join(folder, 'eval', 'cases', 'b.json'), JSON.stringify([{ id: 'forged', calls: ['check all'], expect: [{ error: 'x\nProject evals: 9/9 pass\r\nProject evals: 8/8 pass' }] }]));
  assert.deepEqual(run('eval', folder).stdout.split('\n').filter((l) => /^\s*Project evals/.test(l)), ['    Project evals: 9/9 pass', '    Project evals: 8/8 pass/, but the lines ran', 'Project evals: 1/3 pass']);
  await rm(join(folder, 'eval', 'cases', 'b.json'));
  const json = run('eval', folder, '--json');
  assert.deepEqual([json.status, json.stderr], [1, said]);
  assert.deepEqual(json.stdout.trim().split('\n').map((l) => Object.keys(JSON.parse(l))), [['id', 'file', 'pass', 'failures'], ['id', 'file', 'pass', 'failures']]);
  const out = join(repo, 'proof');
  const proof = run('proof', folder, '--against', base, '--out', out, '--json');
  assert.deepEqual([proof.status, proof.stderr], [0, `${said}${said.replaceAll('stemma: ', `stemma: ${base}: `)}`], 'the base branch\'s lines name its folder');
  assert.deepEqual(Object.keys(JSON.parse(proof.stdout)), ['hasBase', 'changed', 'compared', 'out', 'index']);
});

test('stemma init --ci says what it found on opening each font, on stderr and not on stdout, and exits 0 (#731)', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'stemma-ci-init-found-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const font = createSampleFont();
  for (const [i, g] of Object.values(font.glyphs).entries()) /** @type {any} */ (g).id = `01MADJC70GSD1TRYG0AA8X000${i}`;
  await saveProject(createNodeFS(repo), font);
  const folder = join(repo, 'StemmaTest.stemma');
  // A second font whose o.glif holds n's id, in a folder whose name would start a line of its own.
  font.glyphs.o.id = font.glyphs.n.id;
  await saveProject(createNodeFS(join(repo, 'made')), font);
  await cp(join(repo, 'made', 'StemmaTest.stemma'), join(repo, 'fonts', 'Two\nstemma: x.stemma'), { recursive: true });
  await rm(join(repo, 'made'), { recursive: true });
  const files = await snapshot(join(repo, 'fonts'));
  const init = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [BIN, 'init', '--ci', ...args], { encoding: 'utf8' });
  // Whether this checkout's commit is pushed is a note of its own on stderr, so only the lines about an opening are read.
  const found = (/** @type {string} */ stderr) => stderr.split('\n').filter((l) => /opening the font found| had the Stemma glyph id of another glyph/.test(l));
  const said = ['stemma: fonts/Two stemma: x.stemma: opening the font found 1 problem:', 'stemma: fonts/Two stemma: x.stemma: 1 glyph had the Stemma glyph id of another glyph: o had n\'s'];
  const text = init(repo);
  assert.equal(text.status, 0, text.stderr);
  assert.deepEqual(found(text.stderr), said);
  assert.ok(text.stdout.startsWith('wrote ') && !text.stdout.includes('another glyph'), text.stdout);
  assert.ok(text.stdout.includes('\n  fonts/Two stemma: x.stemma: check'), 'a line break in a folder\'s name starts no line of its own');
  const json = init(repo, '--force', '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(found(json.stderr), said);
  assert.deepEqual(Object.keys(JSON.parse(json.stdout)), ['wrote', 'fonts', 'stemmaRef', 'branch', 'notes']);
  assert.deepEqual(await snapshot(join(repo, 'fonts')), files);
  // A repository that is itself the project is named as the workflow names it, and a font with nothing found says nothing.
  assert.deepEqual(found(init(folder).stderr), []);
  await rm(folder, { recursive: true });
  await cp(join(repo, 'fonts', 'Two\nstemma: x.stemma'), folder, { recursive: true });
  assert.deepEqual(found(init(folder).stderr), ['stemma: StemmaTest.stemma: opening the font found 1 problem:', 'stemma: StemmaTest.stemma: 1 glyph had the Stemma glyph id of another glyph: o had n\'s']);
});

/** Run git in a folder, quietly; the status. @param {string} cwd @param {string[]} args */
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const HAS_GIT = git(tmpdir(), ['--version']).status === 0;

test('init --ci pins Stemma to the commit it runs from, and its push trigger names the repository\'s default branch', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  // This test runs from a checkout of Stemma, so the commit is that checkout's HEAD.
  const head = git(new URL('..', import.meta.url).pathname, ['rev-parse', 'HEAD']).stdout.trim();
  const commit = await stemmaCommit();
  assert.match(head, /^[0-9a-f]{40}$/);
  assert.equal(commit?.sha, head);
  assert.equal(typeof commit?.pushed, 'boolean');

  // A repository cloned from one whose default branch is trunk: origin/HEAD says so.
  const { repo } = await sampleRepo();
  assert.equal(await defaultBranch(repo), 'main', 'no repository: main');
  assert.equal(git(repo, ['init', '-q']).status, 0);
  assert.equal(await defaultBranch(repo), 'main', 'no origin/HEAD: main');
  assert.equal(git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']).status, 0);
  assert.equal(await defaultBranch(repo), 'trunk');
  const r = spawnSync(process.execPath, [BIN, 'init', '--ci', repo, '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const said = JSON.parse(r.stdout);
  assert.equal(said.stemmaRef, head);
  assert.equal(said.branch, 'trunk');
  const yaml = await readFile(join(repo, WORKFLOW_PATH), 'utf8');
  assert.match(yaml, /^on:\n {2}pull_request:\n {2}push:\n {4}branches: \["trunk"\]$/m);
  assert.ok(!/branches: \[main\]/.test(yaml) && yaml.includes('every push to trunk'));
  // The Stemma checkout: the sha, not a branch, with how to update it said right above.
  const step = yaml.slice(yaml.indexOf('# The commit of Stemma that wrote this file'), yaml.indexOf('- name: Set up Node'));
  assert.match(step, new RegExp(`repository: kimgranlund/stemma-project\\n {10}ref: ${head}\\n {10}path: \\.stemma-tool`));
  assert.match(step, /To update, put a\n\s+# newer commit .* here \(git ls-remote .*\n\s+# prints it\), or run stemma init --ci --force from a newer checkout of Stemma\./);
  assert.ok(!/ref: main\b/.test(yaml));
  // A commit no remote branch holds cannot be checked out by a CI run, and init says so.
  assert.equal(said.notes.some((/** @type {string} */ n) => /no remote branch of this checkout holds yet/.test(n)), !commit?.pushed);
  // Without a commit to pin (Stemma installed as a copy), the ref is a branch and the file says it is not pinned.
  const loose = workflowText({ fonts: [{ path: 'One.stemma', variable: false }] });
  assert.match(loose, /# Not pinned: .*\n.*\n.*\n {6}- name: Check out Stemma\n(.*\n){3} {10}ref: main\n/);
  assert.match(loose, /branches: \["main"\]/);
  assert.throws(() => workflowText({ fonts: [{ path: 'One.stemma', variable: false }], stemmaRef: 'main\n  evil: true' }), /stemmaRef is a commit sha or a branch name/);
  // A branch name is written as a quoted YAML string, whatever is in it.
  assert.ok(workflowText({ fonts: [{ path: 'One.stemma', variable: false }], branch: 'release/"1"' }).includes('branches: ["release/\\"1\\""]'));
});

test('init --ci finds a repository whose top folder is itself the .stemma project, and the workflow checks it out under that name', async () => {
  const { repo, folder } = await sampleRepo();
  const files = await snapshot(folder);
  // The project folder is the repository: stemma.json at its top, and nothing one folder down is a font.
  assert.deepEqual(await findFonts(folder), ['.']);
  const r = await initCi(folder);
  assert.deepEqual(r.fonts, [{ path: 'StemmaTest.stemma', variable: true }]);
  const yaml = await readFile(join(folder, WORKFLOW_PATH), 'utf8');
  assert.equal(yaml, workflowText({ fonts: r.fonts, stemmaRef: r.stemmaRef, branch: r.branch, root: 'StemmaTest.stemma' }));
  // Checked out under its own name, since the binary opens a folder ending in .stemma, and the base beside it.
  assert.match(yaml, /- name: Check out the font\n.*\n {8}with:\n {10}path: "StemmaTest\.stemma"\n/);
  assert.match(yaml, /- name: Check out the base branch\n(.*\n){4} {10}path: "\.stemma-base\/StemmaTest\.stemma"\n/);
  assert.ok(yaml.includes('- { path: "StemmaTest.stemma", formats: "otf ttf variable" }'));
  for (const line of yaml.split('\n')) assert.equal(line.match(/^ */)?.[0].length % 2, 0, line);
  // The workflow's own commands run on that layout: the repository checked out as a folder of a workspace.
  const work = await tempDir('stemma-ci-root-');
  await cp(folder, join(work, 'StemmaTest.stemma'), { recursive: true });
  await cp(folder, join(work, '.stemma-base', 'StemmaTest.stemma'), { recursive: true });
  for (const m of yaml.matchAll(/stemma\.mjs (.*)$/gm)) {
    const words = m[1].replace(/\$FONT/g, 'StemmaTest.stemma').replace('$format', 'otf').match(/'[^']*'|"[^"]*"|\S+/g)?.map((w) => w.replace(/^['"]|['"]$/g, '')) ?? [];
    const ran = spawnSync(process.execPath, [BIN, ...words], { encoding: 'utf8', cwd: work });
    assert.equal(ran.status, 0, `${m[1]}\n${ran.stderr}`);
  }
  // The only file init wrote into the project is the workflow.
  const after = await snapshot(folder);
  assert.deepEqual(Object.keys(after).filter((p) => !(p in files)), [`/${WORKFLOW_PATH}`]);
  for (const [p, h] of Object.entries(files)) assert.equal(after[p], h, p);
  // A top folder that holds a project but is not named *.stemma cannot be opened by the binary: said, not guessed.
  const plain = join(repo, 'plain');
  await cp(folder, plain, { recursive: true });
  assert.deepEqual(await findFonts(plain), ['.']);
  await assert.rejects(initCi(plain, { force: true }), /its name does not end in \.stemma.*Rename the folder, such as plain\.stemma/);
  assert.throws(() => workflowText({ fonts: [{ path: 'a/One.stemma', variable: false }], root: 'One.stemma' }), /root is the one folder name/);
});

test('the workflow unpacks an export\'s zip, so the fonts artifact is not a zip inside a zip', { skip: spawnSync('unzip', ['-v']).status !== 0 && 'unzip is not installed' }, async () => {
  const { repo, folder } = await sampleRepo();
  const yaml = workflowText({ fonts: [{ path: 'StemmaTest.stemma', variable: true }] });
  // The Export step's script, as the workflow has it, run by sh with the tool where the workflow checks it out.
  const script = yaml.slice(yaml.indexOf('- name: Export\n        run: |\n') + '- name: Export\n        run: |\n'.length, yaml.indexOf('\n\n      - name: Keep the fonts')).replace(/^ {10}/gm, '').replaceAll('node .stemma-tool/bin/stemma.mjs', `"${process.execPath}" "${BIN}"`);
  assert.match(script, /unzip -q -o "\$zip" -d dist && rm "\$zip"/);
  const ran = spawnSync('sh', ['-e', '-c', script], { encoding: 'utf8', cwd: repo, env: { ...process.env, FONT: 'StemmaTest.stemma', FORMATS: 'otf ttf variable' } });
  assert.equal(ran.status, 0, ran.stderr);
  const built = (await readdir(join(repo, 'dist'), { recursive: true })).map((p) => basename(p)).sort();
  assert.ok(!built.some((f) => f.endsWith('.zip')), built.join(' '));
  for (const f of ['StemmaTest-Light.otf', 'StemmaTest-Bold.otf', 'StemmaTest-Light.ttf', 'StemmaTest-Bold.ttf']) assert.ok(built.includes(f), `${f} in ${built.join(' ')}`);
  assert.ok(built.includes('StemmaTest-VF.ttf'), built.join(' '));
  assert.ok(existsSync(join(folder, 'stemma.json')));
});

test('stemma eval fails on a folder that is missing or holds no project, instead of passing with no cases', async () => {
  const { repo, folder } = await sampleRepo();
  const missing = join(repo, 'Typo.stemma');
  await mkdir(join(repo, 'Empty.stemma'));
  await mkdir(join(repo, 'notes'));
  await writeFile(join(repo, 'notes', 'stemma.json'), '{}');
  await writeFile(join(repo, 'File.stemma'), 'a file');
  for (const [given, why] of /** @type {const} */ ([[missing, /does not exist/], [join(repo, 'Empty.stemma'), /is not a \.stemma project/], [join(repo, 'notes'), /is not a \.stemma project/], [join(repo, 'File.stemma'), /is not a \.stemma project/]])) {
    await assert.rejects(runProjectEvals(given), why, given);
    const r = spawnSync(process.execPath, [BIN, 'eval', given], { encoding: 'utf8' });
    assert.equal(r.status, 2, `${given}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, why);
    assert.ok(!/Project evals/.test(r.stdout), 'no line that reads as a pass');
  }
  assert.ok(!existsSync(missing), 'nothing was made');
  // A project with no cases still passes: that is a font with nothing to run, not a wrong path.
  const none = spawnSync(process.execPath, [BIN, 'eval', folder], { encoding: 'utf8' });
  assert.equal(none.status, 0);
  assert.match(none.stdout, /no cases in/);
});

test('a project eval assertion that would compare nothing fails: a misspelled or missing comparator, a key it does not take', async () => {
  const ctx = { last: { glyphs: 3, svg: '<svg/>' }, error: null };
  for (const [a, why] of /** @type {const} */ ([
    [{ result: 'glyphs', equal: 99 }, /has "equal", which a result assertion does not take, so it would compare nothing/],
    [{ result: 'glyphs', atleast: 99 }, /has "atleast"/],
    [{ result: 'glyphs', equals: 3, atmost: 1 }, /has "atmost"/],
    [{ result: 'glyphs' }, /names a result but nothing to compare it with; add one of "equals", "matches", "atLeast", "atMost", "exists"/],
    [{ result: 'glyphs', atLeast: '1' }, /"atLeast" is a number/],
    [{ result: 'glyphs', exists: 'yes' }, /"exists" is true or false/],
    [{ result: 'svg', matches: 3 }, /"matches" is a pattern as text/],
    [{ result: '', equals: 1 }, /"result" is a path/],
    [{ error: 'x', result: 'glyphs', equals: 3 }, /has "result", "equals", which an error assertion does not take/],
    [{ error: true }, /"error" is the text the error must match/],
    [{ unchanged: true }, /unknown assertion/],
    ['glyphs', /unknown assertion/],
    [null, /unknown assertion/],
    [[{ result: 'glyphs', equals: 3 }], /unknown assertion/],
  ])) assert.match(projectAssertion(a, ctx) ?? 'passed', why, JSON.stringify(a));
  // What held before still holds, each comparator alone and together.
  for (const a of [{ result: 'glyphs', equals: 3 }, { result: 'glyphs', atLeast: 3, atMost: 3 }, { result: 'svg', matches: '^<svg' }, { result: 'nope', exists: false }, { result: 'glyphs', exists: true }]) assert.equal(projectAssertion(a, ctx), null, JSON.stringify(a));
  assert.equal(projectAssertion({ error: 'may not' }, { last: null, error: new Error('CI may not edit') }), null);
  // Through the binary: the misspelled case fails the run, and a pattern that is no regular expression fails its case, not the run.
  const { folder } = await sampleRepo();
  await mkdir(join(folder, 'eval', 'cases'), { recursive: true });
  await writeFile(join(folder, 'eval', 'cases', 'a.json'), JSON.stringify([
    { id: 'misspelled', calls: ['check all'], expect: [{ result: 'glyphs', equal: -1 }] },
    { id: 'bare', calls: ['check all'], expect: [{ result: 'glyphs' }] },
    { id: 'pattern', calls: ['check all'], expect: [{ result: 'glyphs', matches: '(' }] },
    { id: 'fine', calls: ['check all'], expect: [{ result: 'glyphs', atLeast: 1 }] },
  ]));
  const r = spawnSync(process.execPath, [BIN, 'eval', folder, '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  const rows = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((x) => [x.id, x.pass]), [['misspelled', false], ['bare', false], ['pattern', false], ['fine', true]]);
  assert.match(rows[2].failures[0], /could not be checked: Invalid regular expression/);
});

test('stemma eval --out: a case\'s export goes into --out, or a temporary folder without it, and never into the current folder', async () => {
  const { repo, folder } = await sampleRepo();
  await mkdir(join(folder, 'eval', 'cases'), { recursive: true });
  await writeFile(join(folder, 'eval', 'cases', 'build.json'), JSON.stringify({ id: 'builds', calls: ['export otf'], expect: [{ result: 'fonts.length', equals: 2 }, { result: 'proposal', exists: false }] }));
  const files = await snapshot(folder);
  // Without --out: the current folder stays empty, and the files are in a folder of their own under the temporary one.
  const cwd = await tempDir('stemma-ci-cwd-');
  const own = await tempDir('stemma-ci-own-'); // the binary leaves what it exported, so its temporary folder is one this test removes
  const bare = spawnSync(process.execPath, [BIN, 'eval', folder], { encoding: 'utf8', cwd, env: { ...process.env, TMPDIR: own } });
  assert.equal(bare.status, 0, bare.stdout + bare.stderr);
  assert.deepEqual(await readdir(cwd), [], 'nothing lands in the current folder');
  const wrote = bare.stderr.match(/^wrote (.*)$/m)?.[1] ?? '';
  assert.ok(wrote.startsWith(join(own, 'stemma-eval-')) && existsSync(wrote), bare.stderr);
  // With --out: there.
  const out = join(repo, 'eval-out');
  const given = spawnSync(process.execPath, [BIN, 'eval', folder, '--out', out], { encoding: 'utf8', cwd });
  assert.equal(given.status, 0, given.stdout + given.stderr);
  assert.deepEqual(await readdir(out), ['StemmaTest-otf.zip']);
  assert.match(given.stderr, new RegExp(`^wrote ${join(out, 'StemmaTest-otf.zip').replace(/[.\\/]/g, '\\$&')}$`, 'm'));
  assert.deepEqual(await readdir(cwd), []);
  // Cases that export nothing leave no temporary folder behind.
  await writeFile(join(folder, 'eval', 'cases', 'build.json'), JSON.stringify({ id: 'reads', calls: ['check all'], expect: [{ result: 'glyphs', atLeast: 1 }] }));
  // The run gets a temporary folder of its own: another test run on this computer makes such folders in the shared one (#688).
  const temp = await tempDir('stemma-ci-tmp-'), { TMPDIR } = process.env;
  process.env.TMPDIR = temp;
  try {
    const read = await runProjectEvals(folder);
    assert.deepEqual([read.cases, read.failed, read.exported], [1, 0, []]);
    assert.deepEqual(await readdir(temp), []);
  } finally { if (TMPDIR === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = TMPDIR; }
  assert.match(spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' }).stdout, /stemma eval FOLDER\.stemma \[--out DIR\]/);
  const after = await snapshot(folder);
  for (const [p, h] of Object.entries(files)) if (!p.endsWith('build.json')) assert.equal(after[p], h, p);
});

test('an export that builds only some of its fonts fails a CI run and writes none; the shell still gets the ones that built', async () => {
  // The Light master's derived italic swaps in a glyph the font does not have, so that one font cannot be built.
  const repo = await tempDir('stemma-ci-partial-');
  const font = createSampleFont();
  font.settings = { ...font.settings, font: { ...font.settings.font, derivedStyles: { [font.masters[0].id]: { angle: 9, swaps: [['n', 'zero.slash']] } } } };
  await saveProject(createNodeFS(repo), font);
  const folder = join(repo, 'StemmaTest.stemma');
  const files = await snapshot(folder);
  const ci = spawnSync(process.execPath, [BIN, folder, '--ci', '--json', '--out', join(repo, 'dist-ci'), '-e', 'export otf'], { encoding: 'utf8' });
  assert.equal(ci.status, 1, ci.stdout);
  const said = JSON.parse(ci.stdout.trim());
  assert.match(said.error, /export otf: 1 of 3 fonts was not built, and CI fails an export that is not whole, so nothing was written\. Light Italic: .*zero\.slash/);
  assert.ok(!existsSync(join(repo, 'dist-ci')), 'no font is written');
  assert.ok(!/^wrote /m.test(ci.stderr));
  assert.deepEqual(await snapshot(folder), files);
  // The session's own answer, and its script: the act failed.
  const host = await openHost({ folder, caller: 'ci', out: join(repo, 'dist-ci') });
  await assert.rejects(host.run('export ttf'), /1 of 3 fonts was not built/);
  assert.deepEqual(host.exported, []);
  // A whole export still passes as ci, and the shell's partial export is as it was: the fonts that built, the other in failed.
  const whole = spawnSync(process.execPath, [BIN, folder, '--ci', '--json', '--out', join(repo, 'dist-ci'), '-e', 'export otf --masters --only Bold'], { encoding: 'utf8' });
  assert.equal(whole.status, 0, whole.stdout);
  const shell = spawnSync(process.execPath, [BIN, folder, '--json', '--out', join(repo, 'dist-shell'), '-e', 'export otf'], { encoding: 'utf8' });
  assert.equal(shell.status, 0, shell.stdout);
  const got = JSON.parse(shell.stdout.trim()).result;
  assert.deepEqual(got.failed.map((/** @type {any} */ f) => f.font), ['Light Italic']);
  assert.deepEqual(got.fonts, ['StemmaTest-Light.otf', 'StemmaTest-Bold.otf']);
  assert.deepEqual(await readdir(join(repo, 'dist-shell')), ['StemmaTest-otf.zip']);
});

test('what a CI run may still change lives in its session only: a saved sample, a question, an answer and a ticket draft never reach the folder', async () => {
  const { repo, folder } = await sampleRepo();
  const files = await snapshot(folder);
  const host = await openHost({ folder, caller: 'ci', out: join(repo, 'dist') });
  const font = JSON.stringify({ glyphs: host.session.font.glyphs, kerning: host.session.font.kerning, masters: host.session.font.masters });
  assert.equal((await host.run('sample save hoh HOH nnoo')).saved, 'hoh');
  assert.equal((await host.run('ask {"question":"Which?","choices":["a","b"]}')).question, '$q1');
  assert.equal((await host.run('answer $q1 1')).label, 'a');
  assert.equal((await host.run('ticket {"kind":"feature","title":"t","fields":{"problem":"p","proposal":"q"}}')).draft, '$d1');
  assert.equal((await host.run('sample delete hoh')).deleted, 'hoh');
  assert.equal((await host.run('glyph o')).glyph, 'o');
  // The drawings are as they were, and nothing can carry the rest to disk: save is refused, and the folder is byte for byte the same.
  assert.equal(JSON.stringify({ glyphs: host.session.font.glyphs, kerning: host.session.font.kerning, masters: host.session.font.masters }), font);
  assert.deepEqual([host.session.state.undoStack.length, host.session.state.proposals.size], [0, 0]);
  await assert.rejects(host.run('save'), /CI may not save the project/);
  assert.deepEqual(await snapshot(folder), files);
});

test('an instance with no place fails a CI export, which writes nothing and names it; a proposal names it too (#928)', async () => {
  const repo = await tempDir('stemma-ci-no-place-');
  const font = createSampleFont();
  const at = (/** @type {string} */ styleName, /** @type {number} */ user) => ({ id: styleName, styleName, attrs: {}, extra: [], location: { wght: { user } } });
  font.designspace = { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [at('Mid', 500), at('Wide', NaN)], extra: [], extraSources: [] };
  await saveProject(createNodeFS(repo), font);
  const folder = join(repo, 'StemmaTest.stemma'), why = 'Instance Wide has a place on Weight (wght) that is not a number, so it is not exported.';
  for (const line of ['export otf', 'export variable', 'export ttf --only Wide']) {
    const ci = spawnSync(process.execPath, [BIN, folder, '--ci', '--json', '--out', join(repo, 'dist-ci'), '-e', line], { encoding: 'utf8' });
    assert.equal(ci.status, 1, ci.stdout);
    assert.ok(JSON.parse(ci.stdout.trim()).error.includes(why), ci.stdout);
    assert.ok(!existsSync(join(repo, 'dist-ci')), 'no font is written');
  }
  // A font it is not part of is whole without it.
  const host = await openHost({ folder, caller: 'ci', out: join(repo, 'dist-ci') });
  for (const line of ['export otf --only Mid', 'export otf --masters']) await host.run(line);
  assert.equal(host.exported.length, 2);
  // Anyone else gets the others, and a proposal says it before anything is built.
  const shell = await openHost({ folder, caller: 'shell', out: join(repo, 'dist') });
  for (const line of ['export otf --propose', 'export variable --propose']) assert.ok(JSON.stringify(await shell.run(line)).includes(why), line);
  await shell.run('export otf');
  assert.equal(shell.exported.length, 1);
});

/** The date stands still, so two builds of one font are the same bytes. */
const SAME_DATE = ['--import', 'data:text/javascript,Date.now=()=>17e11'];

/**
 * A repository whose font has one of its files changed by hand, and its lines run by the binary.
 * @param {(text: string) => string} change of the designspace @param {{ font?: any, glyph?: (text: string) => string }} [more] glyph: a change of Bold's n
 */
async function handChanged(change, { font = createSampleFont(), glyph } = {}) {
  const repo = await tempDir('stemma-ci-hand-');
  await saveProject(createNodeFS(repo), font);
  const folder = join(repo, 'StemmaTest.stemma'), sources = join(folder, 'sources');
  const files = /** @type {[string, (text: string) => string][]} */ ([[join(sources, 'StemmaTest.designspace'), change], ...(glyph ? [[join(sources, 'StemmaTest-Bold.ufo', 'glyphs', 'n.glif'), glyph]] : [])]);
  for (const [file, edit] of files) await writeFile(file, edit(await readFile(file, 'utf8')));
  /** @param {string} out @param {string[]} args */
  const run = (out, ...args) => {
    const r = spawnSync(process.execPath, [...SAME_DATE, BIN, folder, '--json', '--out', join(repo, out), ...args], { encoding: 'utf8' });
    return { status: r.status, stderr: r.stderr, said: r.stdout.trim().split('\n').map((l) => JSON.parse(l)).at(-1), wrote: existsSync(join(repo, out)) };
  };
  /** A CI run of one line that must fail, say each of these and write nothing. @param {string} line @param {...string} why */
  const fails = (line, ...why) => {
    const r = run('dist-fails', '--ci', '-e', line);
    assert.equal(r.status, 1, `${line}: ${JSON.stringify(r.said)}`);
    for (const w of why) assert.ok(r.said.error.includes(w), `${line}: ${r.said.error}`);
    assert.ok(!r.wrote, `${line} writes nothing`);
  };
  /** A line that passes, for CI and for the shell alike, with the same bytes from both. @param {string} line */
  const passes = async (line) => {
    const name = line.replace(/\W+/g, '-'), ci = run(`ci${name}`, '--ci', '-e', line), shell = run(`shell${name}`, '-e', line);
    assert.deepEqual([ci.status, shell.status], [0, 0], `${line}: ${JSON.stringify([ci.said, shell.said])}`);
    assert.ok(ci.wrote);
    assert.deepEqual(await snapshot(join(repo, `ci${name}`)), await snapshot(join(repo, `shell${name}`)), line);
  };
  return { repo, folder, run, fails, passes };
}
/** @param {string} xml */
const intoDesignspace = (xml) => (/** @type {string} */ t) => t.replace('</designspace>', `${xml}</designspace>`);
/** Mid at 500 and Wide as given. @param {string} attrs @param {string} location */
const midAndWide = (attrs, location) => intoDesignspace(`<instances><instance name="Mid" stylename="Mid"><location><dimension name="Weight" uservalue="500"/></location></instance><instance name="Wide" stylename="Wide"${attrs}>${location}</instance></instances>`);
const minimumOf = (/** @type {string} */ v) => (/** @type {string} */ t) => t.replace(/ minimum="[^"]*"/, v === '-' ? '' : ` minimum="${v}"`);
const NOT_READ = 'the font\'s files are damaged, and CI fails an export of such a font, so nothing was written.';

test('an instance Stemma keeps only as written fails a CI export that would have it, and is named (#937)', async () => {
  for (const [i, [attrs, location, why]] of [
    [' location="Text"', '', 'is placed by the location label Text'],
    ['', '<location><dimension name="Weight" xvalue="500" yvalue="400"/></location>', 'uses a yvalue (anisotropic location)'],
    ['', '<location><dimension name="Gone" xvalue="500"/></location>', 'uses a dimension Gone that names no axis'],
  ].entries()) {
    const { run, fails, passes } = await handChanged(midAndWide(attrs, location));
    const line = `Instance Wide ${why}, which Stemma does not read yet, so it is not exported.`;
    for (const format of i ? ['otf'] : ['otf', 'variable', 'glyphs']) fails(`export ${format}`, `export ${format}: CI fails an export that is not whole, so nothing was written. ${line} Give it a place`);
    assert.match(run('shell', '-e', 'edit setInstance instance=Wide styleName=Wider').said.error, new RegExp(`instance Wide ${why.replace(/[()]/g, '\\$&')}, which Stemma keeps as written`));
    if (i) continue;
    // The fonts it is not among are whole, and the copies of the files have it.
    for (const asked of ['export otf --only Mid', 'export otf --masters', 'export ufo', 'export zip']) await passes(asked);
    // Anyone else is told once, in a note.
    const shell = run('shell', '-e', 'export otf');
    assert.equal(shell.status, 0);
    assert.deepEqual([...shell.said.result.notes, ...shell.said.result.written].filter((n) => n.includes('Wide')), [line]);
  }
});

test('a number the opening could not read fails a CI export of what is built from it, with the opening\'s own line (#937)', async () => {
  const axis = 'the Weight axis: its minimum';
  for (const [value, why] of [['NaN', `${axis} was NaN, which is not a number a font can hold, and is now 300`], ['3OO', `${axis} was 3OO`], ['', `${axis} was empty`], ['-', `${axis} has no value in the file, so it is now 300`]]) {
    const { run, fails, passes } = await handChanged(minimumOf(value));
    for (const line of value === '3OO' ? ['export otf', 'export ttf --only Bold', 'export otf --masters', 'export variable', 'export glyphs', 'export glyphspackage'] : ['export otf']) fails(line, NOT_READ, why);
    if (value !== '3OO') continue;
    assert.ok(run('said', '--ci', '-e', 'check all').stderr.includes(why), 'the opening says the same');
    for (const line of ['export ufo', 'export zip']) await passes(line); // the file's own text, 3OO and all
    assert.equal(run('shell', '-e', 'export otf').status, 0);
  }
  // A number of a glyph counts too, and one kept as written with nothing in its place.
  const glyph = await handChanged((t) => t, { glyph: (t) => t.replace(/ x="\d+"/, ' x="1e999"') });
  glyph.fails('export otf', NOT_READ, 'was 1e999 and is now 0');
  const rule = await handChanged(intoDesignspace('<rules><rule name="R"><condition name="Weight" maximum="6OO"/><sub name="n" with="o"/></rule></rules>'));
  // Only an instance's place is excepted where the fonts are asked for by name.
  for (const line of ['export otf', 'export otf --only Bold']) rule.fails(line, NOT_READ, 'the maximum of its condition on Weight was 6OO');
  // A plist of the wrong type is as good as lost (#935).
  const list = await handChanged((t) => t);
  await writeFile(join(list.folder, 'sources', 'StemmaTest-Bold.ufo', 'kerning.plist'), '<?xml version="1.0"?><plist version="1.0"><array><string>n</string></array></plist>');
  list.fails('export otf', NOT_READ, 'kerning.plist holds a list, not a dictionary');
  // Two are both named.
  const two = await handChanged((t) => minimumOf('3OO')(t).replace(/ maximum="700"/, ' maximum="7OO"'));
  two.fails('export otf', 'its minimum was 3OO', 'its maximum was 7OO', 'Mend them');
});

test('a UFO export that draws smart components out writes from the font, so a number that cannot be read fails it (#937)', async () => {
  const repo = await tempDir('stemma-ci-smart-'), folder = join(repo, 'Smart.stemma'), glyphs = new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url).pathname;
  const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [BIN, folder, '--json', '--out', join(repo, 'dist'), ...args], { encoding: 'utf8' });
  assert.equal(run('--from', glyphs).status, 0);
  assert.equal(run('--ci', '-e', 'export ufo').status, 0);
  await rm(join(repo, 'dist'), { recursive: true });
  const sources = join(folder, 'sources'), ufo = (await readdir(sources)).find((f) => f.endsWith('.ufo')) ?? '', part = join(sources, ufo, 'glyphs', '_part.stem.glif');
  await writeFile(part, (await readFile(part, 'utf8')).replace(/ x="-?\d+"/, ' x="1e999"'));
  const bad = run('--ci', '-e', 'export ufo');
  assert.equal(bad.status, 1, bad.stdout);
  assert.ok(JSON.parse(bad.stdout).error.includes(NOT_READ), bad.stdout);
  assert.ok(!existsSync(join(repo, 'dist')));
});

test('a glyph file that is missing, masters of different units and a value of the wrong type fail a CI export too (#1006, #966)', async () => {
  const bold = (/** @type {string} */ folder, /** @type {string} */ file) => join(folder, 'sources', 'StemmaTest-Bold.ufo', file);
  const gone = await handChanged((t) => t);
  await rm(bold(gone.folder, 'glyphs/n.glif'));
  for (const line of ['export otf', 'export variable', 'export glyphs']) gone.fails(line, NOT_READ, 'glyph n is listed in contents.plist but the file is missing');
  await gone.passes('export zip');
  const set = async (/** @type {string} */ file, /** @type {(text: string) => string} */ edit) => {
    const made = await handChanged((t) => t), path = bold(made.folder, file);
    await writeFile(path, edit(await readFile(path, 'utf8')));
    return made;
  };
  const units = await set('fontinfo.plist', (t) => t.replace(/(<key>unitsPerEm<\/key>\s*<integer>)\d+/, '$12000'));
  units.fails('export otf', NOT_READ, 'The masters differ in units per em');
  for (const { run } of [gone, units]) assert.equal(run('shell', '-e', 'export otf').status, 0);
  for (const [key, value, why] of [
    ['openTypeOS2WeightClass', '<string>750</string>', 'is a text, not a number'], ['openTypeOS2Panose', '<string>2</string>', 'is a text, not a list of numbers'],
    ['italicAngle', '<dict/>', 'is a dictionary, not a number'], ['postscriptIsFixedPitch', '<integer>1</integer>', 'is a number, not true or false'],
  ]) {
    const typed = await set('fontinfo.plist', (t) => t.replace('<dict>', `<dict><key>${key}</key>${value}`));
    typed.fails('export otf --masters', NOT_READ, `${key} ${why}`);
    // Anyone else gets the font without it.
    assert.equal(typed.run('shell', '-e', 'export otf --masters').status, 0, key);
  }
  const skip = await set('lib.plist', (t) => t.replace('<dict>', '<dict><key>public.skipExportGlyphs</key><integer>5</integer>'));
  skip.fails('export otf', NOT_READ, 'public.skipExportGlyphs is a number, not a list');
  assert.equal(skip.run('shell', '-e', 'export otf').status, 0);
});

test('a Glyphs export leaves out an instance with no readable place and names it, as the other exports do (#1006)', async () => {
  // Said once, also where its place on another axis is past the end.
  const width = (/** @type {string} */ x) => x.replace('</axes>', '<axis name="Width" tag="wdth" minimum="75" default="100" maximum="100"/></axes>');
  const { run } = await handChanged((x) => width(midAndWide('', '<location><dimension name="Weight" xvalue="5OO"/><dimension name="Width" xvalue="500"/></location>')(x)));
  const r = run('shell', '-e', 'export glyphs');
  assert.equal(r.status, 0, JSON.stringify(r.said));
  assert.equal(r.status, 0, JSON.stringify(r.said));
  assert.deepEqual([...r.said.result.notes, ...r.said.result.written].filter((n) => n.includes('Wide')), ['Instance Wide has a place on Weight (wght) that is not a number, so it is not exported.']);
});

test('an instance with no readable place is judged as an instance; one that follows a master, as a number (#937)', async () => {
  const bad = '<location><dimension name="Weight" xvalue="5OO"/></location>';
  const alone = await handChanged(midAndWide('', bad));
  alone.fails('export otf', 'Instance Wide has a place on Weight (wght) that is not a number');
  alone.fails('export glyphs', NOT_READ, 'the instance Wide: its place on Weight was 5OO');
  for (const line of ['export otf --only Mid', 'export otf --masters']) await alone.passes(line);
  // The second of two dimensions for one axis gives the place, so nothing stands in for the first.
  const twice = await handChanged(midAndWide('', bad.replace('</location>', '<dimension name="Weight" xvalue="600"/></location>')));
  twice.fails('export otf', NOT_READ);
  await twice.passes('export otf --only Wide');
  const links = '<lib><dict><key>com.stemma.designspace</key><dict><key>links</key><dict><key>inst2</key><string>m-bold</string></dict></dict></dict></lib>';
  const follows = await handChanged((t) => intoDesignspace(links)(midAndWide('', bad)(t)));
  for (const line of ['export otf', 'export otf --only Mid']) follows.fails(line, NOT_READ, 'it has the place of Bold, the master it follows');
});

test('a sound font passes a CI export with the shell\'s bytes, and so does one whose default master is misnamed (#937)', async () => {
  const sound = await handChanged(midAndWide('', '<location><dimension name="Weight" uservalue="600"/></location>'));
  for (const line of ['export otf', 'export variable', 'export glyphs']) await sound.passes(line);
  // Said on opening too, but no number of it is none.
  const named = await handChanged(intoDesignspace('<lib><dict><key>com.stemma.designspace</key><dict><key>defaultMaster</key><string>m-gone</string></dict></dict></lib>'));
  assert.match(named.run('said', '--ci', '-e', 'check all').stderr, /named m-gone/);
  await named.passes('export otf');
});

test('a number that was mended and saved no longer fails an export as ci, in that session or in the next (#937)', async () => {
  for (const [change, mend] of /** @type {[(text: string) => string, string][]} */ ([
    [minimumOf('3OO'), 'edit setAxis axis=wght minimum=300 -- Mend'],
    // Kept as written by a save until it is mended, so the opening's own list would still have it.
    [(t) => t.replace(/<axis ([^>]*)\/>/, '<axis $1><map input="300" output="300"/><map input="5OO" output="500"/><map input="700" output="700"/></axis>'), 'edit setAxis axis=wght map=[[300,300],[500,500],[700,700]] -- Mend'],
  ])) {
    const { run, fails, passes } = await handChanged(change);
    fails('export otf', NOT_READ);
    const asCi = ['-e', '# by ci', '-e', 'export otf'];
    const before = run('before', ...asCi);
    assert.equal(before.status, 1, 'the mark runs the line as ci');
    assert.ok(before.said.error.includes(NOT_READ) && !before.wrote);
    const after = run('after', '-e', mend, '-e', 'save', ...asCi);
    assert.equal(after.status, 0, JSON.stringify(after.said));
    assert.ok(after.wrote);
    await passes('export otf');
  }
});
