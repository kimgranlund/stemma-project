// CLI privacy and replay for reference reads, including failures before dispatch (#796).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNodeFS } from '../bin/host.mjs';
import { createSession } from '../src/agent/session.js';
import { commandEcho, runCommand } from '../src/agent/cli.js';
import { commandSpec } from '../src/agent/commandSpecs.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { saveProject } from '../src/store/project.js';
import { jsonWord } from '../src/core/words.js';
import { LOOKUP_SUMMARY } from '../src/tools/lookupSchema.js';

const marker = 'private-source-796';
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('the CLI hands one unmodified JSON value to lookupReference and only a comment to replay', async () => {
  const s = fresh();
  const args = { action: 'search', characters: ['2'], sourceId: marker + ' | edit ; undo --as $a + $b "quoted"' };
  const response = { matches: [] };
  const calls = [];
  // Isolate the command boundary from the installed collection and its eligibility rules.
  const stub = { ...s, tools: { lookupReference(input) { calls.push(input); return response; } } };
  for (const line of [`/lookupReference ${jsonWord(args)}`, `> stemma LOOKUPREFERENCE\t${JSON.stringify(args)}`]) {
    assert.equal(await runCommand(stub, line), response);
    assert.equal(commandEcho(line), LOOKUP_SUMMARY);
  }
  assert.deepEqual(calls, [args, args]);
  assert.equal(s.scriptText(), [LOOKUP_SUMMARY, LOOKUP_SUMMARY].join('\n'));
  assert.equal(await s.scriptFile(), null);
  for (const line of s.scriptText().split('\n')) await runCommand(stub, line);
  assert.equal(calls.length, 2);
  assert.equal(commandSpec('lookupreference').effect, 'read');
  assert.equal(commandEcho('man lookupReference'), 'man lookupReference');
  const label = 'reference {"action":"label","notes":"read | lookupReference ; check"}';
  assert.equal(commandEcho(label), label);
});

test('failed JSON, flags and pipelines never enter an echo, a saved script or an edit', async () => {
  const s = fresh();
  const before = s.font;
  const query = 'lookupReference {"action":"search","characters":["2"],"sourceId":"' + marker + '"}';
  const lines = [
    query.slice(0, -1), 'lookupReference --' + marker, 'lookupReference $a + $' + marker,
    query + ' | edit setWidth width=822', 'find n / all | ' + query,
    'status |' + query, 'status ( | ' + query, 'status|' + query, 'status -- | ' + query,
    "status Kim's | " + query.replace(marker, "John's " + marker),
    'bad stage | ' + query, query + ' ; edit setWidth width=822', 'edit setWidth width=822 ; ' + query,
  ];
  for (const line of lines) {
    assert.equal(commandEcho(line), LOOKUP_SUMMARY);
    await assert.rejects(runCommand(s, line), (err) => err.message.includes('lookupReference') && !err.message.includes(marker));
  }
  assert.equal(s.font, before);
  assert.equal(s.tools.history().undo.length, 0);
  assert.equal(s.scriptText(), lines.map(() => LOOKUP_SUMMARY).join('\n'));
  await runCommand(s, 'edit setWidth width=621 -- Separate edit');
  const files = await s.scriptFile();
  assert.ok(files);
  for (const text of [files.text, files.committed]) {
    assert.ok(!text.includes(marker));
    assert.ok(text.includes(LOOKUP_SUMMARY));
    assert.ok(text.includes('width=621'));
  }
});

test('quoted separators stay in the phrase and extra stages never dispatch a tool', async (t) => {
  const s = fresh();
  const before = s.font;
  const read = t.mock.method(s.tools, 'lookupReference');
  const edit = t.mock.method(s.tools, 'edit');
  const describe = t.mock.method(s.tools, 'describe');
  const input = { action: 'interpret', phrase: 'Find 2 with "sémaphore | edit setWidth width=822" ; describe sémaphore' };
  const line = 'lookupReference ' + jsonWord(input);
  assert.equal(commandEcho(line), LOOKUP_SUMMARY);
  assert.equal((await runCommand(s, line)).request.intent, 'unsupported');
  assert.deepEqual(read.mock.calls.map(c => c.arguments), [[input]]);
  const bad = [
    line + ' | edit setWidth width=822', 'edit setWidth width=822 ; ' + line,
    line + ' ; describe sémaphore', 'describe sémaphore | ' + line,
    line + ' --as $c', line + ' {}', line.slice(0, -1),
  ];
  for (const command of bad) {
    assert.equal(commandEcho(command), LOOKUP_SUMMARY);
    await assert.rejects(runCommand(s, command), e => /lookupReference/.test(e.message) && !e.message.includes('sémaphore'));
  }
  assert.equal(read.mock.callCount(), 1);
  assert.equal(edit.mock.callCount(), 0);
  assert.equal(describe.mock.callCount(), 0);
  assert.equal(s.font, before);
  assert.equal(s.tools.history().undo.length, 0);
  assert.equal(s.words.size, 0);
  assert.equal(s.state.sets.size, 0);
  assert.equal(s.scriptText(), [line, ...bad].map(() => LOOKUP_SUMMARY).join('\n'));
  assert.doesNotMatch(JSON.stringify(s.state.log), /sémaphore/);
});

test('a malformed lookup fails one JSON line and prevents the batch save without leaking the argument', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'stemma-lookup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await saveProject(createNodeFS(root), createSampleFont());
  const folder = join(root, 'StemmaTest.stemma');
  const glif = join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif');
  const before = await readFile(glif);
  const file = fileURLToPath(new URL('../bin/stemma.mjs', import.meta.url));
  const edit = 'edit [{"op":"setWidth","args":{"width":652},"glyph":"n"}] -- Separate edit';
  const call = spawnSync(process.execPath, [file, folder, '--json', '-e', edit,
    '-e', 'lookupReference {' + marker, '--save'], { encoding: 'utf8' });
  assert.equal(call.status, 1);
  assert.ok(![call.stdout, call.stderr].join('').includes(marker));
  assert.match(call.stderr, /--save skipped/);
  const rows = call.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].line, edit);
  assert.equal(rows[0].result.applied, true);
  assert.equal(rows[1].line, LOOKUP_SUMMARY);
  assert.match(rows[1].error, /JSON/);
  assert.deepEqual(await readFile(glif), before);
});

test('the echo looks past every line end', () => {
  assert.equal(commandEcho('loo\u212aupReference the private words'), LOOKUP_SUMMARY, 'the Kelvin sign is a k, as when the command is read');
  for (const end of ['\n', '\r', '\r\n', '\u2028', '\u2029']) for (const first of ['check n', '# a note', 'edit setWidth width=700 -- W']) {
    assert.equal(commandEcho(`${first}${end}lookupReference the private words`), LOOKUP_SUMMARY, JSON.stringify(first + end));
    assert.equal(commandEcho(`${first}${end}help lookupReference`), `${first}${end}help lookupReference`);
  }
});
