// The outside doors: the stemma binary and its Node host on a .stemma folder, the MCP handler, and
// WebMCP registration (src/doors/, bin/). Each door is judged by the font afterwards: an MCP client's or
// a web page's edit leaves the glyph as it was and opens a proposal; the shell's lands.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp, { mkdtemp, writeFile, readFile, symlink, readdir, stat, mkdir, rm } from 'node:fs/promises';
import { writeFileSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { saveProject } from '../src/store/project.js';
import { landsChanges } from '../src/agent/commitTools.js';
import { CALLER_KINDS } from '../src/core/policy.js';
import { useSurface } from '../src/surfaces/index.js';
import { createMcpServer, MODERN_VERSIONS, LEGACY_VERSIONS, CACHE_HINTS, annotationsOf, mcpContent } from '../src/doors/mcp.js';
import { registerWebMcp, WEBMCP_OUTPUT, webAnnotationsOf } from '../src/doors/webmcp.js';
import { createNodeFS, openHost } from '../bin/host.mjs';

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const tools = createModelTools(registry);
const META = { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSIONS[0] } };
const WIDEN = { steps: [{ op: 'setWidth', args: { width: 640 }, glyph: 'n' }], why: 'Wider n' };

/** A folder holding the sample font as a .stemma project; returns the project folder's path. */
async function sampleProject() {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-doors-'));
  await saveProject(createNodeFS(dir), createSampleFont());
  return join(dir, 'StemmaTest.stemma');
}

/** A fresh session on the sample font, with no project store. */
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const nJSON = (/** @type {any} */ s) => JSON.stringify(s.font.glyphs.n.layers);

test('the policy table says who may land changes: the designer, the agent and the shell; not an MCP client or a web page', () => {
  assert.deepEqual(CALLER_KINDS.filter(landsChanges), ['person', 'agent', 'shell']);
});

test('the folder adapter reads, writes, lists and renames inside its folder, and refuses a path or a link that leaves it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-fs-'));
  const fs = createNodeFS(join(dir, 'A.stemma'));
  await fs.write('sources/a.txt', 'one');
  await fs.write('b.bin', new Uint8Array([1, 2]));
  assert.deepEqual(await fs.list(), ['b.bin', 'sources/a.txt']);
  assert.deepEqual(await fs.list('sources'), ['sources/a.txt']);
  assert.equal(new TextDecoder().decode(/** @type {Uint8Array} */ (await fs.read('sources/a.txt'))), 'one');
  assert.equal(await fs.read('missing.txt'), null);
  await fs.rename('b.bin', 'c/b.bin');
  assert.deepEqual(await fs.list(), ['c/b.bin', 'sources/a.txt']);
  await fs.remove('c/b.bin');
  await fs.remove('never.txt');
  await fs.removeTree('sources');
  assert.deepEqual(await fs.list(), []);
  await assert.rejects(fs.write('../escape.txt', 'x'), /may not leave it/);
  await assert.rejects(fs.read('a/../../escape.txt'), /may not leave it/);
  await writeFile(join(dir, 'secret.txt'), 'outside');
  await symlink(join(dir, 'secret.txt'), join(dir, 'A.stemma', 'link.txt'));
  await assert.rejects(fs.read('link.txt'), /leads outside the project folder/);
  // A linked folder, a dangling link and a rename through a link: each would write outside.
  await mkdir(join(dir, 'out'));
  await symlink(join(dir, 'out'), join(dir, 'A.stemma', 'esc'));
  await assert.rejects(fs.write('esc/new.txt', 'x'), /links outside the project folder/);
  await symlink(join(dir, 'never.txt'), join(dir, 'A.stemma', 'dang.txt'));
  await assert.rejects(fs.write('dang.txt', 'x'), /leads outside the project folder/);
  await fs.write('keep.txt', 'k');
  await assert.rejects(fs.rename('keep.txt', 'esc/moved.txt'), /links outside the project folder/);
  assert.deepEqual(await readdir(join(dir, 'out')), [], 'nothing was written outside');
  // Listing through a linked folder that leaves is refused, and the whole list skips links.
  await writeFile(join(dir, 'out', 'outside.txt'), 'o');
  await assert.rejects(fs.list('esc'), /links outside the project folder|leads outside the project folder/);
  assert.ok(!(await fs.list()).some((p) => p.includes('outside')), 'nothing outside is listed');
  // Whatever names the folder itself is refused, so removeTree cannot remove the project.
  for (const p of ['', '.', './', '/', './.']) await assert.rejects(fs.removeTree(p), /not the project itself/);
  assert.ok((await fs.list()).includes('keep.txt'), 'the project is still there');
  await assert.rejects(readFile(join(dir, 'never.txt')), /ENOENT/);
});

test('the shell opens a .stemma folder linked: its edit lands, and a save writes only the files it changed', async () => {
  const folder = await sampleProject();
  const host = await openHost({ folder, surface: 'claude-code', caller: 'shell' });
  assert.equal(host.opened.glyphs, 3);
  const oPath = join(folder, 'sources/StemmaTest-Bold.ufo/glyphs/o.glif');
  const oWritten = (await stat(oPath)).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  const r = await host.run('find n / all >> corner[concave][sharp] --as $traps');
  assert.ok(r);
  const applied = await host.run('apply inkTrap $traps --depth 0.5stem');
  assert.equal(applied.applied, true);
  const saved = await host.run('save');
  assert.equal(saved.linked, 'StemmaTest.stemma');
  const glif = await readFile(join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), 'utf8');
  assert.match(glif, /ink-trap|inkTrap/i, 'the n on disk carries the live trap');
  assert.equal((await stat(oPath)).mtimeMs, oWritten, 'the o is not rewritten');
  // The folder is the session's one project: a line that would move the session off it is refused.
  for (const line of ['save --as Copy', 'open Other', 'new Other --discard', 'delete StemmaTest']) {
    await assert.rejects(host.run(line), /works on one folder/, line);
  }
  assert.equal(host.files.linked.name, 'StemmaTest.stemma');
  useSurface('node');
});

test('a save over a file changed on disk since it was read writes nothing; the session reads the folder again and its next save works', async () => {
  const folder = await sampleProject();
  const host = await openHost({ folder });
  await host.run(`edit ${JSON.stringify(WIDEN.steps)} -- Wider n`);
  const nPath = join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif');
  const nBefore = await readFile(nPath, 'utf8');
  await writeFile(nPath, nBefore.replace('<advance', '<!-- edited in the app --><advance'));
  const edited = await readFile(nPath, 'utf8');
  await assert.rejects(host.run('save'), /n\.glif changed on disk since this session read the folder.*nothing was written.*dropped: Wider n/s);
  assert.equal(await readFile(nPath, 'utf8'), edited, 'the change on disk stays');
  assert.deepEqual((await readdir(folder)).includes('history'), false, 'no other file was written either');
  // The session is the folder as it is now: the edit is gone from it, and it saves again.
  assert.doesNotMatch(nJSON(host.session), /"width":640/);
  assert.equal(host.files.dirty(), false);
  await host.run(`edit ${JSON.stringify(WIDEN.steps)} -- Wider n`);
  const saved = await host.run('save');
  assert.equal(saved.reloaded, undefined, 'the folder had not changed again');
  assert.match(await readFile(nPath, 'utf8'), /<advance width="640"/);
  useSurface('node');
});

/** An MCP server on a folder, in this process: the host, and call(name, args) as an MCP client. @param {string} folder @param {string} [out] */
async function serverOn(folder, out) {
  const host = await openHost({ folder, surface: 'mcp', caller: 'mcp', ...(out ? { out } : {}) });
  const server = createMcpServer({ session: host.session, tools });
  let id = 0;
  const call = async (/** @type {string} */ name, /** @type {any} */ args) => {
    const r = /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { ...META, name, arguments: args } })).result;
    return { isError: r.isError, text: r.content[0].text };
  };
  return { host, call };
}
/** The designer at the shell, in a process of its own: the binary on the folder. @param {string} folder @param {string[]} args */
const shell = (folder, ...args) => spawnSync(process.execPath, [BIN, folder, ...args], { encoding: 'utf8' });
const WIDEN_O = { steps: [{ op: 'setWidth', args: { width: 700 }, glyph: 'o' }], why: 'Wider o' };

test('an MCP server keeps saving after the designer accepts and saves from the shell (#364)', async () => {
  const folder = await sampleProject();
  const { host, call } = await serverOn(folder);
  assert.match((await call('edit', WIDEN)).text, /"proposal":"\$p1"/);
  assert.equal((await call('project', { action: 'save' })).isError, false);
  // The designer, elsewhere: accept the client's proposal and save.
  const designer = shell(folder, '-e', 'accept $p1', '--save');
  assert.equal(designer.status, 0, designer.stderr);
  const nPath = join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif');
  assert.match(await readFile(nPath, 'utf8'), /<advance width="640"/);
  assert.deepEqual(await readdir(join(folder, 'proposals')).catch(() => []), [], 'the accepted proposal is closed in the folder');
  // The server's next proposal saves: no file it writes changed on disk.
  assert.match((await call('edit', WIDEN_O)).text, /"proposal":"\$p2"/);
  const save = await call('project', { action: 'save' });
  assert.equal(save.isError, false, save.text);
  const { reloaded } = JSON.parse(save.text);
  assert.ok(reloaded.changed.some((/** @type {string} */ p) => p.endsWith('glyphs/n.glif')), 'the save says what changed on disk');
  assert.deepEqual(reloaded.closed, [{ was: '$p1', why: 'Wider n' }], 'the proposal accepted elsewhere is closed here');
  assert.deepEqual(reloaded.proposals, [{ proposal: '$p3', was: '$p2', why: 'Wider o' }], 'the open one is rebuilt under a new handle');
  // The designer's accepted n is still on disk and is now the session's n; only the open proposal is in proposals/.
  assert.match(await readFile(nPath, 'utf8'), /<advance width="640"/);
  assert.match(nJSON(host.session), /"width":640/);
  assert.equal((await readdir(join(folder, 'proposals'))).length, 1);
  assert.deepEqual([...host.session.state.proposals.keys()], ['$p3']);
  // It is still the client's own, and later saves are plain ones that never put the old n back.
  const again = await call('project', { action: 'save' });
  assert.equal(again.isError, false, again.text);
  assert.equal(JSON.parse(again.text).reloaded, undefined);
  assert.match(await readFile(nPath, 'utf8'), /<advance width="640"/);
  assert.deepEqual(JSON.parse((await call('commit', { proposal: '$p3', reject: true })).text), { rejected: '$p3' });
  useSurface('node');
});

test('a save that would overwrite a file changed on disk is refused whole, and the MCP session works on (#364)', async () => {
  const folder = await sampleProject();
  const { host, call } = await serverOn(folder);
  assert.match((await call('edit', WIDEN_O)).text, /"proposal":"\$p1"/);
  // The designer edits n in this session (unsaved), and n is saved differently from the shell.
  await runCommand(host.session, `edit ${JSON.stringify(WIDEN.steps)} -- Wider n`);
  assert.match(nJSON(host.session), /"width":640/);
  const designer = shell(folder, '-e', `edit ${JSON.stringify([{ op: 'setWidth', args: { width: 600 }, glyph: 'n' }])} -- Narrower n`, '--save');
  assert.equal(designer.status, 0, designer.stderr);
  const before = new Map();
  for (const p of await createNodeFS(folder).list()) before.set(p, await readFile(join(folder, p), 'utf8'));
  const save = await call('project', { action: 'save' });
  assert.equal(save.isError, true, save.text);
  assert.match(save.text, /glyphs\/n\.glif.* changed on disk since this session read the folder.*nothing was written/s);
  assert.match(save.text, /dropped: Wider n/, 'the refusal names the edit that is not in the folder');
  // The designer's direct edit took $p2, so the rebuilt proposal is $p3: a handle from before never names another proposal.
  assert.match(save.text, /\$p1 is now \$p3 \(Wider o\)/, 'and where the open proposal went');
  const after = new Map();
  for (const p of await createNodeFS(folder).list()) after.set(p, await readFile(join(folder, p), 'utf8'));
  assert.deepEqual(after, before, 'nothing in the folder was written, changed or removed');
  // The session holds the font as it is on disk, with the client's proposal rebuilt as the client's.
  assert.match(nJSON(host.session), /"width":600/);
  assert.equal(host.session.state.proposals.get('$p3').by, 'mcp');
  const again = await call('project', { action: 'save' });
  assert.equal(again.isError, false, again.text);
  assert.equal((await readdir(join(folder, 'proposals'))).length, 1);
  assert.match(await readFile(join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), 'utf8'), /<advance width="600"/);
  assert.deepEqual(JSON.parse((await call('commit', { proposal: '$p3', reject: true })).text), { rejected: '$p3' });
  useSurface('node');
});

test('an MCP client\'s export proposal is saved with the project, and the designer accepts it from a fresh shell (#365)', async () => {
  const folder = await sampleProject();
  const out = await mkdtemp(join(tmpdir(), 'stemma-out-'));
  const { call } = await serverOn(folder, out);
  const held = await call('project', { action: 'export', format: 'ufo' });
  assert.match(held.text, /"proposal":"\$p1"/);
  assert.equal((await call('project', { action: 'save' })).isError, false);
  assert.deepEqual(await readdir(out), [], 'nothing is exported until the designer accepts');
  const [file] = await readdir(join(folder, 'proposals'));
  const rec = JSON.parse(await readFile(join(folder, 'proposals', file), 'utf8'));
  assert.deepEqual({ kind: rec.kind, by: rec.by, format: rec.format, options: rec.options }, { kind: 'export', by: 'mcp', format: 'ufo', options: {} });
  // A new server on the folder holds it again as the client's own.
  const second = await serverOn(folder, out);
  assert.equal(second.host.session.state.exports.get('$p1').caller, 'mcp');
  // The designer, in a fresh shell: accept writes the export into --out, and the save closes the proposal.
  const designer = shell(folder, '--out', out, '-e', 'accept $p1', '--save');
  assert.equal(designer.status, 0, designer.stderr);
  const written = await readdir(out);
  assert.equal(written.length, 1, designer.stderr);
  assert.match(written[0], /\.zip$/);
  assert.ok((await stat(join(out, written[0]))).size > 0);
  assert.deepEqual(await readdir(join(folder, 'proposals')).catch(() => []), []);
  useSurface('node');
});

test('a file that changes on disk while a save runs is a conflict, even when the folder had changed elsewhere (#364 review)', async () => {
  const folder = await sampleProject();
  const host = await openHost({ folder });
  await host.run(`edit ${JSON.stringify(WIDEN.steps)} -- Wider n`);
  await writeFile(join(folder, 'README.txt'), 'unrelated'); // the folder changed, in no file this save writes
  const nPath = join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif');
  // The app saves n between this save's reading of the folder (the first read of n) and the sync's own (the second).
  const realRead = fsp.readFile;
  let reads = 0;
  /** @type {any} */ (fsp).readFile = async (/** @type {any[]} */ ...a) => {
    if (String(a[0]) === nPath && ++reads === 2) writeFileSync(nPath, readFileSync(nPath, 'utf8').replace('<advance', '<!-- app --><advance'));
    return /** @type {any} */ (realRead)(...a);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(host.run('save'), /n\.glif changed on disk.*this session changed it too, so nothing was written.*dropped: Wider n/s);
  } finally {
    /** @type {any} */ (fsp).readFile = realRead;
    syncBuiltinESMExports();
  }
  assert.ok(reads >= 2, 'the file changed during the save');
  assert.match(await readFile(nPath, 'utf8'), /<!-- app --><advance width="5\d\d"/, 'the app\'s n stays');
  assert.equal((await readdir(folder)).includes('history'), false, 'no history or script records an edit that is not in the folder');
  assert.doesNotMatch(nJSON(host.session), /"width":640/, 'the session holds the folder\'s n');
  useSurface('node');
});

test('a folder that lost its stemma.json is refused before anything is written, stays linked, and saves once it is back (#364 review)', async () => {
  const folder = await sampleProject();
  const { host, call } = await serverOn(folder);
  await call('edit', WIDEN_O);
  await runCommand(host.session, `edit ${JSON.stringify(WIDEN.steps)} -- Wider n`);
  const manifest = await readFile(join(folder, 'stemma.json'));
  const nPath = join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif');
  await rm(join(folder, 'stemma.json'));
  const before = await readdir(folder, { recursive: true });
  for (let i = 0; i < 2; i++) {
    const refused = await call('project', { action: 'save' });
    assert.equal(refused.isError, true, refused.text);
    assert.match(refused.text, /no longer holds a stemma\.json.*nothing was written/s);
    assert.deepEqual(await readdir(folder, { recursive: true }), before, 'nothing was written');
    assert.equal(host.files.linked?.name, 'StemmaTest.stemma', 'the session is still linked to the folder');
    assert.match(nJSON(host.session), /"width":640/, 'and keeps its font and edits');
  }
  // The refused saves did not move the baseline: with the manifest back, the save writes what they would have.
  await writeFile(join(folder, 'stemma.json'), manifest);
  const saved = await call('project', { action: 'save' });
  assert.equal(saved.isError, false, saved.text);
  assert.match(await readFile(nPath, 'utf8'), /<advance width="640"/, 'the edit is in the folder');
  assert.match(await readFile(join(folder, 'history/index.jsonl'), 'utf8'), /Wider n/);
  assert.equal((await readdir(join(folder, 'proposals'))).length, 1);
  useSurface('node');
});

test('a save that read the folder again reports the project as it is now (#364 review)', async () => {
  const folder = await sampleProject();
  const { host, call } = await serverOn(folder);
  await call('edit', WIDEN_O);
  // Another project's manifest is checked out into the folder: the same font under another id.
  const manifest = JSON.parse(await readFile(join(folder, 'stemma.json'), 'utf8'));
  const id = manifest.id.slice(0, -1) + (manifest.id.endsWith('0') ? '1' : '0');
  await writeFile(join(folder, 'stemma.json'), JSON.stringify({ ...manifest, id }, null, 2) + '\n');
  const save = await call('project', { action: 'save' });
  assert.equal(save.isError, false, save.text);
  assert.equal(host.files.projectId, id);
  assert.equal(JSON.parse(save.text).projectId, id, 'not the id the session had before it read the folder again');
  assert.equal((await call('project', { action: 'save' })).isError, false);
  useSurface('node');
});

test('a proposal the client rejected stays rejected after a refused save (#364 review)', async () => {
  const folder = await sampleProject();
  const { host, call } = await serverOn(folder);
  await call('edit', WIDEN_O);
  assert.equal((await call('project', { action: 'save' })).isError, false);
  assert.deepEqual(JSON.parse((await call('commit', { proposal: '$p1', reject: true })).text), { rejected: '$p1' });
  await runCommand(host.session, `edit ${JSON.stringify(WIDEN.steps)} -- Wider n`);
  const designer = shell(folder, '-e', `edit ${JSON.stringify([{ op: 'setWidth', args: { width: 600 }, glyph: 'n' }])} -- Narrower n`, '--save');
  assert.equal(designer.status, 0, designer.stderr);
  // The designer's shell opened the proposal and kept it; this session's save is refused over n.
  const refused = await call('project', { action: 'save' });
  assert.equal(refused.isError, true, refused.text);
  assert.match(refused.text, /nothing was written/);
  assert.doesNotMatch(refused.text, /Wider o/, 'the rejected proposal is not offered again');
  assert.deepEqual([...host.session.state.proposals.keys()], []);
  // The next save takes its file out of the folder.
  const again = await call('project', { action: 'save' });
  assert.equal(again.isError, false, again.text);
  assert.deepEqual(await readdir(join(folder, 'proposals')).catch(() => []), []);
  useSurface('node');
});

test('accepting an export settles it when its save reads a changed folder again, and says so (#365 review)', async () => {
  const folder = await sampleProject();
  const out = await mkdtemp(join(tmpdir(), 'stemma-out-'));
  const mcp = await serverOn(folder, out);
  await mcp.call('project', { action: 'export', format: 'otf' });
  await mcp.call('project', { action: 'save' });
  const host = await openHost({ folder, out });
  assert.deepEqual([...host.session.state.exports.keys()], ['$p1']);
  // The folder changes under the shell: the client saves another proposal.
  await mcp.call('edit', WIDEN_O);
  assert.equal((await mcp.call('project', { action: 'save' })).isError, false);
  const r = await host.run('accept $p1');
  assert.equal(r.accepted, '$p1');
  assert.deepEqual(await readdir(out), ['StemmaTest-otf.zip']);
  assert.match(r.reloaded.note, /had changed on disk/, 'the answer says the folder was read again');
  assert.deepEqual([...host.session.state.exports.keys()], [], 'the export is closed, under whatever handle the reload gave it');
  assert.deepEqual([...host.session.state.proposals.values()].map((/** @type {any} */ p) => p.why), ['Wider o']);
  await host.run('save');
  assert.equal((await readdir(join(folder, 'proposals'))).length, 1, 'only the edit proposal is left in the folder');
  assert.deepEqual([...(await openHost({ folder, out })).session.state.exports.keys()], [], 'and it is not offered on the next open');
  // A font that changed on disk is not what was reviewed: the accept is refused and names the new handle.
  await mcp.call('project', { action: 'export', format: 'ufo' });
  assert.equal((await mcp.call('project', { action: 'save' })).isError, false);
  const second = await openHost({ folder, out });
  const held = [...second.session.state.exports.keys()];
  assert.equal(held.length, 1);
  const third = await openHost({ folder, out });
  // Something kept beside the font is unsaved in each (a reference record, say), so the accept saves before it builds.
  for (const h of [second, third]) h.files.hooks.dirty.push(() => true);
  const designer = shell(folder, '-e', `edit ${JSON.stringify(WIDEN.steps)} -- Wider n`, '--save');
  assert.equal(designer.status, 0, designer.stderr);
  await assert.rejects(second.run(`accept ${held[0]}`), /is stale: .*n\.glif.* changed on disk.*accept \$p\d/s);
  assert.deepEqual(await readdir(out), ['StemmaTest-otf.zip'], 'nothing more was exported');
  assert.equal(second.session.state.exports.size, 1, 'it is still open, on the font as it is now');
  // And one rejected in the folder meanwhile is not built at all.
  const rejecting = shell(folder, '-e', `reject ${held[0]}`, '--save');
  assert.equal(rejecting.status, 0, rejecting.stderr);
  await assert.rejects(third.run(`accept ${held[0]}`), /is no longer open: .*accepted or rejected there\. Nothing was exported/s);
  assert.deepEqual(await readdir(out), ['StemmaTest-otf.zip']);
  useSurface('node');
});

test('accepting a skill across a reload saves it once and does not report it dropped (#365 review)', async () => {
  const folder = await sampleProject();
  const host = await openHost({ folder });
  const skill = '---\nname: slab-serifs\ndescription: Add square slab serifs to the stem ends of a glyph.\ntags: [serifPart]\ntools: [find, inspect, edit, check]\n---\n1. Find the stem ends with find.\n2. Add the serif with edit.\n3. Check.\n';
  const held = await tools.dispatch(host.session, 'writeSkill', { action: 'create', text: skill, why: 'Slab serifs as a skill' });
  assert.equal(held.isError, false, held.content);
  await writeFile(join(folder, 'README.txt'), 'unrelated');
  const r = await host.run('accept $p1');
  assert.equal(r.accepted, '$p1');
  assert.doesNotMatch(r.reloaded.note, /dropped/);
  assert.equal(await readFile(join(folder, 'skills/slab-serifs.md'), 'utf8'), skill);
  assert.equal(host.session.skills.get('slab-serifs')?.source, 'project');
  assert.equal(host.session.state.exports.size, 0);
  useSurface('node');
});

test('a saved proposal is known by its file name, whatever id its record claims (#365 review)', async () => {
  const folder = await sampleProject();
  const out = await mkdtemp(join(tmpdir(), 'stemma-out-'));
  await mkdir(join(folder, 'proposals'));
  await writeFile(join(folder, 'proposals/forged.json'), JSON.stringify({ id: '../stemma', kind: 'export', by: 'mcp', format: 'zip' }));
  await writeFile(join(folder, 'proposals/noid.json'), JSON.stringify({ kind: 'export', by: 'shell', format: 'ufo' }));
  const manifest = await readFile(join(folder, 'stemma.json'), 'utf8');
  const host = await openHost({ folder, out });
  assert.deepEqual([...host.session.state.exports.values()].map((/** @type {any} */ p) => p.fileId).sort(), ['forged', 'noid']);
  for (const id of [...host.session.state.exports.keys()]) await host.run(`accept ${id}`);
  await host.run('save');
  assert.deepEqual(await readdir(join(folder, 'proposals')), [], 'both files close');
  assert.equal(await readFile(join(folder, 'stemma.json'), 'utf8'), manifest, 'and the manifest is untouched');
  useSurface('node');
});

test('a folder that cannot be read again names the file and says what was written (#364 review)', async () => {
  const folder = await sampleProject();
  const { host, call } = await serverOn(folder);
  await call('edit', WIDEN_O);
  await writeFile(join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), '<<<<<<< HEAD\nbroken');
  const refused = await call('project', { action: 'save' });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /1 file was written.*proposals\/\w+\.json.*could not be read again: \S*sources\/StemmaTest-Light\.ufo\/glyphs\/n\.glif: XML.*still holds the font as it was/s);
  assert.deepEqual([...host.session.state.proposals.keys()], ['$p1'], 'the session is as it was');
  // With the file repaired the next save reads the folder and goes ahead.
  await writeFile(join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), await readFile(join(folder, 'sources/StemmaTest-Bold.ufo/glyphs/n.glif')));
  const saved = await call('project', { action: 'save' });
  assert.equal(saved.isError, false, saved.text);
  assert.equal((await readdir(join(folder, 'proposals'))).length, 1);
  useSurface('node');
});

test('a missing folder is made from --new or --from, and refused with neither', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-new-'));
  const made = await openHost({ folder: join(dir, 'Brisa.stemma'), family: 'Brisa' });
  assert.equal(made.opened.opened, 'Brisa');
  assert.ok((await readdir(join(dir, 'Brisa.stemma'))).includes('stemma.json'));
  const glyphs = await openHost({ folder: join(dir, 'Unit.stemma'), from: new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url).pathname });
  assert.ok(glyphs.opened.glyphs > 0);
  assert.ok((await readdir(join(dir, 'Unit.stemma'))).includes('sources'));
  await assert.rejects(openHost({ folder: join(dir, 'None.stemma') }), /does not exist\. Make it with --new/);
  await assert.rejects(openHost({ folder: join(dir, 'Brisa.ufo') }), /give a \.stemma folder/);
  useSurface('node');
});

test('the binary runs -e lines as the shell, prints JSON lines, saves on --save and fails with status 1 on a bad line', async () => {
  const folder = await sampleProject();
  const ok = spawnSync(process.execPath, [BIN, folder, '--json', '-e', `edit ${JSON.stringify(WIDEN.steps)} -- Wider n`, '--save'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const lines = ok.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].result.applied, true);
  assert.equal(lines.at(-1).line, 'save');
  assert.match(await readFile(join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), 'utf8'), /<advance width="640"/);
  const bad = spawnSync(process.execPath, [BIN, folder, '-e', 'nosuchcommand'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /✗ nosuchcommand/);
  const piped = spawnSync(process.execPath, [BIN, folder, '--json'], { input: 'glyph o\n', encoding: 'utf8' });
  assert.equal(JSON.parse(piped.stdout.trim()).line, 'glyph o');
  assert.equal(spawnSync(process.execPath, [BIN], { encoding: 'utf8' }).status, 2);
  // A usage error prints why and the usage, with no stack trace, and exits 2.
  for (const args of [[folder, '--nosuchflag'], [folder, '--script', join(folder, 'missing.stemma-script')]]) {
    const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /Usage:/);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  }
  // --save is skipped after a failed line; --save-anyway saves regardless.
  const narrow = `edit ${JSON.stringify([{ op: 'setWidth', args: { width: 600 }, glyph: 'n' }])} -- Narrower n`;
  const skipped = spawnSync(process.execPath, [BIN, folder, '-e', narrow, '-e', 'nosuchcommand', '--save'], { encoding: 'utf8' });
  assert.equal(skipped.status, 1);
  assert.match(skipped.stderr, /--save skipped because a line failed/);
  assert.match(await readFile(join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), 'utf8'), /<advance width="640"/);
  const anyway = spawnSync(process.execPath, [BIN, folder, '-e', narrow, '-e', 'nosuchcommand', '--save-anyway'], { encoding: 'utf8' });
  assert.equal(anyway.status, 1);
  assert.match(await readFile(join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), 'utf8'), /<advance width="600"/);
});

test('the MCP handler serves both eras: discover and per-request versions, or initialize first', async () => {
  const server = createMcpServer({ session: fresh(), tools });
  const d = /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: META }));
  assert.deepEqual(d.result.supportedVersions, [...MODERN_VERSIONS]);
  assert.equal(d.result.resultType, 'complete');
  assert.ok(d.result.capabilities.tools);
  // A modern discover and tools/list carry caching hints (2026-07-28, server/utilities/caching); a legacy list does not.
  assert.equal(d.result.ttlMs, CACHE_HINTS.ttlMs);
  assert.equal(d.result.cacheScope, 'public');
  const modernList = /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: META }));
  assert.ok(modernList.result.ttlMs >= 0 && ['public', 'private'].includes(modernList.result.cacheScope));
  // An id of null is not a request in MCP: refused, not answered as one.
  const nullId = /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: null, method: 'tools/list', params: META }));
  assert.equal(nullId.error.code, -32600);
  assert.ok(!('id' in nullId), 'an id that could not be used is left out');
  assert.equal(nullId.result, undefined);
  const bad = /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '1999-01-01' } } }));
  assert.equal(bad.error.code, -32022);
  assert.deepEqual(bad.error.data.supported, [...MODERN_VERSIONS], 'a request names a modern version; the legacy ones come through initialize');
  assert.ok(LEGACY_VERSIONS.includes('2025-11-25'));
  assert.equal(await server.handle({ jsonrpc: '2.0', id: 9, result: {} }), null, 'a client response is not answered');
  const legacy = createMcpServer({ session: fresh(), tools });
  const early = /** @type {any} */ (await legacy.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.equal(early.error.code, -32600);
  const init = /** @type {any} */ (await legacy.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }));
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(await legacy.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = /** @type {any} */ (await legacy.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' }));
  assert.equal(list.result.resultType, undefined, 'a legacy result has no resultType');
  assert.equal(list.result.ttlMs, undefined, 'nor caching hints');
  assert.deepEqual(list.result.tools.map((/** @type {any} */ t) => t.name), tools.names());
  const find = list.result.tools.find((/** @type {any} */ t) => t.name === 'find');
  assert.deepEqual(find.annotations, annotationsOf('read-only'));
  assert.equal(find.annotations.readOnlyHint, true);
  assert.equal(list.result.tools.find((/** @type {any} */ t) => t.name === 'commit').annotations.destructiveHint, true);
  assert.equal((/** @type {any} */ (await legacy.handle({ jsonrpc: '2.0', id: 4, method: 'resources/list' }))).error.code, -32601);
  assert.equal((/** @type {any} */ (await legacy.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope' } }))).error.code, -32602);
  assert.match(/** @type {string} */ (await server.handleLine('{oops')), /-32700/);
  assert.match(/** @type {string} */ (await server.handleLine('[]')), /batches are not supported/);
  // A bad line waits its turn: answers keep the order of the lines.
  const order = await Promise.all([server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { ...META, name: 'measure', arguments: {} } })), server.handleLine('{oops')]);
  assert.match(String(order[0]), /"id":1/);
});

test('an MCP client\'s edit is a proposal: the font is unchanged, it cannot accept or undo, and it may reject only its own', async () => {
  const session = fresh();
  const server = createMcpServer({ session, tools });
  const call = async (/** @type {string} */ name, /** @type {any} */ args) => /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { ...META, name, arguments: args } })).result;
  const before = nJSON(session);
  const edit = await call('edit', WIDEN);
  assert.equal(edit.isError, false);
  const p = JSON.parse(edit.content[0].text);
  assert.equal(p.proposal, '$p1');
  assert.equal(nJSON(session), before, 'the n is as it was');
  const accept = await call('commit', { proposal: '$p1' });
  assert.equal(accept.isError, true);
  assert.match(accept.content[0].text, /the designer accepts/);
  assert.equal(nJSON(session), before);
  assert.match((await call('history', { action: 'undo' })).content[0].text, /may list the history but not undo/);
  assert.equal((await call('history', { action: 'list' })).isError, false);
  // The designer's own proposal is not the client's to reject.
  session.tools.edit([{ op: 'setWidth', args: { width: 500 }, glyph: 'n' }], { why: 'Narrow', propose: true });
  const theirs = await call('commit', { proposal: '$p2', reject: true });
  assert.match(theirs.content[0].text, /not a proposal this MCP client made/);
  const own = await call('commit', { reject: true });
  assert.equal(own.isError, false, own.content[0].text);
  assert.deepEqual(JSON.parse(own.content[0].text), { rejected: '$p1' });
  assert.deepEqual([...session.state.proposals.keys()], ['$p2']);
  // Variants on a question are the client's own proposals, under their own labels.
  const asked = await call('ask', { question: 'Which?', variants: ['$p2', '$p2'] });
  assert.match(asked.content[0].text, /not a proposal you made/);
});

test('an MCP client may not open, start or copy a project, and may reject its own export', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-mcp-'));
  const host = await openHost({ folder: join(dir, 'M.stemma'), family: 'M', surface: 'mcp', caller: 'mcp', out: dir });
  for (const action of ['open', 'new', 'copy']) {
    const r = await tools.dispatch(host.session, 'project', { action, project: 'Other', name: 'Other' }, { by: 'mcp' });
    assert.match(String(r.content), /is the designer's step/, action);
    const agent = await tools.dispatch(host.session, 'project', { action, project: 'Other', name: 'Other' }, { by: 'agent' });
    assert.doesNotMatch(String(agent.content), /is the designer's step/, `${action}: the agent is not refused this way`);
  }
  const exp = await tools.dispatch(host.session, 'project', { action: 'export', format: 'otf' }, { by: 'mcp' });
  const id = String(exp.content).match(/\$p\d+/)?.[0];
  assert.ok(id, String(exp.content));
  const rej = await tools.dispatch(host.session, 'commit', { proposal: id, reject: true }, { by: 'mcp' });
  assert.equal(rej.isError, false, String(rej.content));
  useSurface('node');
});

test('an MCP client\'s held edit is written "# by mcp" and replays held on a fresh session', async () => {
  const session = fresh();
  const server = createMcpServer({ session, tools });
  await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { ...META, name: 'edit', arguments: WIDEN } });
  const script = session.state.script.map((/** @type {any} */ e) => e.line);
  const at = script.indexOf('# by mcp');
  assert.ok(at >= 0, script.join('\n'));
  assert.match(script[at + 1], /^edit /);
  const again = fresh();
  const before = nJSON(again);
  for (const line of script) await runCommand(again, line, { record: false });
  assert.equal(nJSON(again), before, 'the replayed act is held again, not applied');
  assert.equal(again.state.proposals.size, 1);
});

test('WebMCP registers every model tool on the page\'s manager; a web page proposes edits and is refused removeOverlap and export', async () => {
  const session = fresh();
  /** @type {any[]} */
  const registered = [];
  const ctl = new AbortController();
  const manager = { registerTool: async (/** @type {any} */ tool, /** @type {any} */ opts) => { registered.push({ tool, opts }); } };
  const names = await registerWebMcp({ manager, session, tools, signal: ctl.signal });
  assert.deepEqual(names, tools.names());
  const byName = Object.fromEntries(registered.map((r) => [r.tool.name, r]));
  assert.equal(byName.edit.opts.signal, ctl.signal);
  assert.deepEqual(byName.edit.tool.naturalLanguageProperties.outputSchema, WEBMCP_OUTPUT);
  assert.deepEqual(byName.find.tool.naturalLanguageProperties.annotations, webAnnotationsOf('read-only'));
  assert.equal(byName.commit.tool.naturalLanguageProperties.annotations.consequentialHint, true);
  const before = nJSON(session);
  const edit = await byName.edit.tool.execute(WIDEN);
  assert.equal(edit.isError, false);
  assert.match(String(edit.content), /"proposal":"\$p1"/);
  assert.equal(nJSON(session), before, 'the n is as it was');
  const overlap = await byName.edit.tool.execute({ steps: [{ op: 'removeOverlap', args: {}, glyph: 'n' }], why: 'Merge' });
  assert.equal(overlap.isError, true);
  assert.match(String(overlap.content), /a web page may not run removeOverlap/);
  const accept = await byName.commit.tool.execute({});
  assert.match(String(accept.content), /a web page proposes; the designer accepts/);
  // Chrome's model context takes the fields flat; the same object carries them, so either manager reads it.
  assert.equal(byName.find.tool.description, byName.find.tool.naturalLanguageProperties.description);
  assert.deepEqual(byName.find.tool.inputSchema, byName.find.tool.naturalLanguageProperties.inputSchema);
  assert.deepEqual(byName.find.tool.annotations, webAnnotationsOf('read-only'));
  await assert.rejects(registerWebMcp({ manager: {}, session, tools }), /has no registerTool/);
});

test('a web page\'s export is refused by the caller policy, not held', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-web-'));
  const host = await openHost({ folder: join(dir, 'Web.stemma'), family: 'Web', surface: 'webmcp', caller: 'shell', out: dir });
  const r = await tools.dispatch(host.session, 'project', { action: 'export', format: 'otf' }, { by: 'web' });
  assert.equal(r.isError, true);
  assert.match(String(r.content), /a web page may not write a font file/);
  const m = await tools.dispatch(host.session, 'project', { action: 'export', format: 'otf' }, { by: 'mcp' });
  assert.equal(m.isError, false, String(m.content));
  assert.match(String(m.content), /\$p\d/);
  assert.deepEqual(host.exported, [], 'nothing was written until the designer accepts');
  useSurface('node');
});

test('MCP content keeps text and turns a Messages API image block into an MCP image', () => {
  assert.deepEqual(mcpContent('hi'), [{ type: 'text', text: 'hi' }]);
  assert.deepEqual(mcpContent([{ type: 'text', text: 'a' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }]), [{ type: 'text', text: 'a' }, { type: 'image', data: 'AAA', mimeType: 'image/png' }]);
});

test('stemma mcp answers over stdio, one JSON-RPC message per line', async () => {
  const folder = await sampleProject();
  const child = spawn(process.execPath, [BIN, 'mcp', folder], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'server/discover', params: META },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { ...META, name: 'edit', arguments: WIDEN } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { ...META, name: 'project', arguments: { action: 'save' } } },
  ];
  child.stdin.end(msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');
  await new Promise((r) => child.on('close', r));
  const answers = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(answers.map((a) => a.id), [1, 2, 3]);
  assert.match(answers[1].result.content[0].text, /"proposal":"\$p1"/);
  assert.equal(answers[2].result.isError, false, answers[2].result.content[0].text);
  // The proposal is saved with the project for the designer; the n on disk is unchanged.
  assert.ok((await readdir(folder)).includes('proposals'));
  assert.doesNotMatch(await readFile(join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), 'utf8'), /<advance width="640"/);
  // A new server on the folder reopens the proposal as the MCP client's, so the client may still reject it.
  const again = spawn(process.execPath, [BIN, 'mcp', folder], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out2 = '';
  again.stdout.on('data', (d) => { out2 += d; });
  again.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { ...META, name: 'commit', arguments: { reject: true } } }) + '\n');
  await new Promise((r) => again.on('close', r));
  const rejected = JSON.parse(out2.trim()).result;
  assert.equal(rejected.isError, false, rejected.content[0].text);
  assert.match(rejected.content[0].text, /"rejected":"\$p1"/);
});
