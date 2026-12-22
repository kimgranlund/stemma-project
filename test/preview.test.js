import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat, replayTransport } from '../src/agent/chat.js';
import { previewConfig, loadPreview } from '../src/preview.js';
import { opfsRoot } from '../src/store/fs.js';
import { storeWorkerUrl } from '../src/store/client.js';
import { buildPreview, BuildError } from '../scripts/build-preview.mjs';

const REPO = new URL('..', import.meta.url).pathname;

/** fetch over the repo's recorded run, logging each URL. */
function replayFetch(log = []) {
  return async (url, { signal } = {}) => {
    log.push(String(url));
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const m = String(url).match(/(\d{3})\.sse$/);
    if (!m) return new Response('nope', { status: 404 });
    return new Response(await readFile(join(REPO, 'gateway/replay', `${m[1]}.sse`)));
  };
}

test('replayTransport plays the recorded run in order, then says it has run out', async () => {
  const log = [];
  const urls = ['https://x/replay/001.sse', 'https://x/replay/002.sse'];
  const t = replayTransport(urls, replayFetch(log));
  for (const url of urls) {
    const events = [];
    for await (const ev of t([{ role: 'user', content: 'anything' }])) events.push(ev);
    assert.equal(events[0].type, 'message_start');
    assert.equal(events.at(-1).type, 'message_stop');
  }
  assert.deepEqual(log, urls);
  assert.equal(t.turnsLeft, 0);
  await assert.rejects(async () => { for await (const _ of t([])) { /* nothing */ } }, /no more turns\. Reload the page/);
});

test('replayTransport: a failed or stopped call uses up its turn, like the gateway', async () => {
  const t = replayTransport(['https://x/missing.txt', 'https://x/replay/001.sse', 'https://x/replay/002.sse'], replayFetch());
  await assert.rejects(async () => { for await (const _ of t([])) { /* nothing */ } }, /answered 404/);
  const ac = new AbortController(); ac.abort();
  await assert.rejects(async () => { for await (const _ of t([], { signal: ac.signal })) { /* nothing */ } }, { name: 'AbortError' });
  assert.equal(t.turnsLeft, 1);
});

test('the chat replays the first recorded request through replayTransport', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const urls = Array.from({ length: 16 }, (_, i) => `https://x/replay/${String(i + 1).padStart(3, '0')}.sse`);
  const events = [];
  const chat = createChat({ session, transport: replayTransport(urls, replayFetch()), onEvent: (e) => events.push(e) });
  await chat.send("add a point in the middle of the n's shoulder");
  assert.ok(events.some((e) => e.type === 'complete'), JSON.stringify(events.filter((e) => e.type === 'error')));
  assert.ok(events.some((e) => e.type === 'tool'));
});

test('previewConfig reads the two meta tags, and is null without them', () => {
  const doc = (tags) => ({ querySelector: (sel) => { const name = sel.match(/name="([^"]+)"/)[1]; return name in tags ? { getAttribute: () => tags[name] } : null; } });
  assert.equal(previewConfig(doc({})), null);
  assert.deepEqual(previewConfig(doc({ 'stemma-preview': 'preview.json', 'stemma-storage-scope': 'pr-12' })), { manifest: 'preview.json', scope: 'pr-12' });
  assert.equal(previewConfig(undefined), null);
});

test('loadPreview resolves turns against the manifest URL', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ label: 'PR #3', model: 'm', turns: ['replay/001.sse'] }));
  const m = await loadPreview({ manifest: 'preview.json' }, fetchImpl, 'https://h.example/stemma-project/pr/3/');
  assert.deepEqual(m.turns, ['https://h.example/stemma-project/pr/3/replay/001.sse']);
  await assert.rejects(loadPreview({ manifest: 'p.json' }, async () => new Response('{}'), 'https://h.example/'), /no list of turns/);
});

test('opfsRoot keeps a preview under previews/<scope>/ and the plain app at the root', async () => {
  const dir = (name, made = []) => ({ name, made, async getDirectoryHandle(n, { create }) { made.push([name, n, create]); return dir(`${name}/${n}`, made); } });
  const root = dir('');
  const storage = { getDirectory: async () => root };
  assert.equal(await opfsRoot(null, storage), root);
  assert.equal((await opfsRoot('pr-12', storage)).name, '/previews/pr-12');
  await assert.rejects(opfsRoot('../x', storage), /Bad storage scope/);
  assert.equal(storeWorkerUrl(null, 'https://h/src/store/client.js').href, 'https://h/src/store/storeWorker.js');
  assert.equal(storeWorkerUrl('pr-12', 'https://h/src/store/client.js').href, 'https://h/src/store/storeWorker.js?scope=pr-12');
});

async function tree() {
  const src = await mkdtemp(join(tmpdir(), 'stemma-tree-'));
  await cp(join(REPO, 'index.html'), join(src, 'index.html'));
  await cp(join(REPO, 'src'), join(src, 'src'), { recursive: true });
  await cp(join(REPO, 'gateway'), join(src, 'gateway'), { recursive: true });
  await cp(join(REPO, 'test'), join(src, 'test'), { recursive: true });
  await writeFile(join(src, '.env'), 'ANTHROPIC_API_KEY=not-real\n');
  return src;
}

test('buildPreview copies the page, src and recordings only, and adds the meta tags once', async () => {
  const src = await tree();
  const out = await mkdtemp(join(tmpdir(), 'stemma-out-'));
  try {
    const { turns, manifest } = await buildPreview({ src, out, scope: 'pr-7', label: 'PR #7 · <b>"x"</b>', href: 'https://github.com/o/r/pull/7' });
    assert.deepEqual((await readdir(out)).sort(), ['index.html', 'preview.json', 'replay', 'src']);
    assert.equal(turns.length, 16);
    assert.equal(manifest.model, 'claude-opus-5-5', 'the model that was recorded, not the one the config names now');
    const html = await readFile(join(out, 'index.html'), 'utf8');
    assert.equal(html.match(/name="stemma-preview"/g).length, 1);
    assert.match(html, /<meta name="stemma-storage-scope" content="pr-7">/);
    assert.deepEqual(JSON.parse(await readFile(join(out, 'preview.json'), 'utf8')).label, 'PR #7 · <b>"x"</b>');
    assert.ok((await readdir(join(out, 'replay'))).every((f) => f.endsWith('.sse')));
  } finally { await rm(src, { recursive: true }); await rm(out, { recursive: true }); }
});

test('buildPreview refuses symlinks, key-like strings, a missing page and a bad scope', async () => {
  const src = await tree();
  const out = () => mkdtemp(join(tmpdir(), 'stemma-out-'));
  try {
    await assert.rejects(buildPreview({ src, out: await out(), scope: 'Bad/Scope' }), BuildError);
    await symlink(join(REPO, 'package.json'), join(src, 'src', 'leak.json'));
    await assert.rejects(buildPreview({ src, out: await out(), scope: 'pr-1' }), /symbolic link/);
    await rm(join(src, 'src', 'leak.json'));
    await writeFile(join(src, 'gateway', 'replay', '017.sse'), `data: {"key":"sk-ant-api03-${'A'.repeat(20)}"}\n\n`);
    await assert.rejects(buildPreview({ src, out: await out(), scope: 'pr-1' }), /looks like an API key/);
    await rm(join(src, 'gateway', 'replay', '017.sse'));
    await rm(join(src, 'index.html'));
    await assert.rejects(buildPreview({ src, out: await out(), scope: 'pr-1' }), /no index\.html/);
  } finally { await rm(src, { recursive: true }); }
});
