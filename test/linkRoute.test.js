// A show link (src/ui/linkRoute.js): the hash opens glyphs in the Line scene and a master, as Glyphs' URL scheme
// adds a tab of glyphs; a project the session cannot open is said in the status line, not thrown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { mountLinkRoute } from '../src/ui/linkRoute.js';
import { openedMessage } from '../src/store/openingReport.js';

/** A window with only what the route reads: its hash and hashchange. */
function fakeWindow(hash) {
  const listeners = [];
  return {
    location: { hash },
    addEventListener(type, fn, { signal }) { if (type === 'hashchange') { listeners.push(fn); signal.addEventListener('abort', () => listeners.splice(listeners.indexOf(fn), 1)); } },
    go(h) { this.location.hash = h; for (const fn of [...listeners]) fn(); },
    get listening() { return listeners.length; },
  };
}

test('a show link puts its glyphs in the Line scene and picks its master, now and on each hash change', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const said = [];
  const win = fakeWindow('#show?glyphs=o,v&master=Bold');
  const route = mountLinkRoute({ session: s, onStatus: (m) => said.push(m), win: /** @type {any} */ (win) });
  await route.follow();
  assert.equal(s.state.scene, 'line');
  assert.deepEqual(s.state.line, ['o', 'v']);
  assert.equal(s.state.glyph, 'o');
  assert.equal(s.font.masters.find((m) => m.id === s.state.master)?.name, 'Bold');
  assert.match(said.at(-1), /^Opened the link: o v$/);

  win.go('#show?glyphs=n');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(s.state.line, ['n']);

  win.go('#show?glyphs=nope');
  await new Promise((r) => setTimeout(r, 0));
  assert.match(said.at(-1), /^The link did not show its glyphs: .*nope/, 'a glyph the font lacks is said, not thrown');
  assert.deepEqual(s.state.line, ['n'], 'and the view stays as it was');

  win.go('#show?glyphs=o,nope');
  await new Promise((r) => setTimeout(r, 0));
  assert.match(said.at(-1), /^The link did not show its glyphs: the font has no glyph nope$/, 'a missing glyph after the first refuses the link');
  assert.deepEqual(s.state.line, ['n']);

  win.go('#show?glyphs=o,constructor,toString,__proto__');
  await new Promise((r) => setTimeout(r, 0));
  assert.match(said.at(-1), /no glyph constructor, toString, __proto__$/, 'a name every object inherits is not a glyph');
  assert.deepEqual(s.state.line, ['n']);

  win.go('#show?glyphs=o v');
  await new Promise((r) => setTimeout(r, 0));
  assert.match(said.at(-1), /no glyph o v$/, 'a name with a space is one name, not two');
  assert.deepEqual(s.state.line, ['n']);

  win.go('#somewhere-else');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(s.state.line, ['n'], 'another hash is not a show link');

  route.dispose();
  assert.equal(win.listening, 0, 'dispose stops following');
});

test('a show link to a project this session cannot open says so', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const said = [];
  const route = mountLinkRoute({ session: s, onStatus: (m) => said.push(m), win: /** @type {any} */ (fakeWindow('#show?project=missing-font&glyphs=o')) });
  await route.follow();
  assert.match(said.at(-1), /^The link did not open its project missing-font: /);
  assert.equal(s.state.glyph, 'n', 'nothing changes when the project does not open');
  route.dispose();
});

test('a show link never drops unsaved changes, and leaves the open project as it is', async () => {
  const { setup } = await import('./support/files.js');
  const { session, run } = setup();
  await run('save');
  const a = session.font.project?.manifest?.id;
  assert.ok(a, 'the saved project has an id');
  await run('new Other --discard');
  await run('save');
  const b = session.font.project?.manifest?.id;
  assert.ok(b && b !== a, 'the second project is saved under its own id');
  await run('edit setWidth width=640 -- Unsaved');
  const dirty = session.font;
  const said = [];
  const win = fakeWindow(`#show?project=${a}&glyphs=o`);
  const route = mountLinkRoute({ session, onStatus: (m) => said.push(m), win: /** @type {any} */ (win) });
  await route.follow();
  assert.match(said.at(-1), /^The link did not open its project .*unsaved changes/);
  assert.equal(session.font, dirty, 'the unsaved font is still the one open');
  assert.equal(session.font.project?.manifest?.id, b);

  // A link to the project already open does not open it again, so its unsaved changes stay.
  const opens = [];
  const project = session.tools.project;
  session.tools.project = (req, opts) => { opens.push(req.action); return project(req, opts); };
  await (win.go(`#show?project=${b}&glyphs=B`), route.follow());
  assert.deepEqual(opens.filter((a) => a === 'open'), [], 'no open for the project already open');
  assert.equal(session.state.glyph, 'B', 'the link still shows its glyph');
  assert.equal(session.font, dirty);

  // Named by its name, not its id, it is the same project: still not opened again.
  const name = (await project({ action: 'list' }, { by: 'person' })).find((p) => p.id === b).name;
  win.location.hash = `#show?project=${encodeURIComponent(name.toUpperCase())}&glyphs=C`;
  await route.follow();
  assert.deepEqual(opens.filter((a) => a === 'open'), [], 'no open for the open project named by name');
  assert.equal(session.state.glyph, 'C', said.at(-1));
  assert.equal(session.font, dirty, 'its unsaved changes stay');
  session.tools.project = project;
  route.dispose();
});

test('a show link opens a saved project, then shows its glyphs; a failed glyph after the open says the project opened', async () => {
  const { setup } = await import('./support/files.js');
  const { session, run } = setup();
  await run('save');
  const a = session.font.project?.manifest?.id;
  await run('new Other --discard');
  await run('save');
  assert.notEqual(session.font.project?.manifest?.id, a);
  const said = [];
  let opened = 0;
  const win = fakeWindow(`#show?project=${a}&glyphs=o,n`);
  const route = mountLinkRoute({ session, onStatus: (m) => said.push(m), onOpened: () => { opened++; }, win: /** @type {any} */ (win) });
  await route.follow();
  assert.equal(session.font.project?.manifest?.id, a, 'the linked project is the one open');
  assert.equal(opened, 1, 'onOpened ran once');
  assert.deepEqual(session.state.line, ['o', 'n']);
  assert.equal(said.at(-1), `Opened the link to ${a}: o n · Opened Stemma Test from this browser`);

  await run('new Third --discard');
  await run('save');
  win.location.hash = `#show?project=${a}&glyphs=o,nope`;
  await route.follow();
  assert.equal(session.font.project?.manifest?.id, a);
  assert.equal(opened, 2);
  assert.equal(said.at(-1), `Opened ${a}, but the link did not show its glyphs: the font has no glyph nope · Opened Stemma Test from this browser`);
  route.dispose();
});

test('show links follow one at a time, and one a newer hash overtook changes nothing after its open', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const said = [];
  const done = [];
  let release = () => {};
  // An open of "slow" that waits, as the store's does; "fast" opens at once. Neither changes the font.
  s.tools.project = async (req) => {
    if (req.action === 'list') return [];
    if (req.project === 'slow') await new Promise((r) => { release = r; });
    done.push(req.project);
    return {};
  };
  const win = fakeWindow('#show?project=slow&glyphs=o');
  const route = mountLinkRoute({ session: s, onStatus: (m) => said.push(m), win: /** @type {any} */ (win) });
  await new Promise((r) => setTimeout(r, 0));
  win.go('#show?project=fast&glyphs=v');
  await new Promise((r) => setTimeout(r, 0));
  release();
  await route.follow();
  assert.deepEqual(done, ['slow', 'fast'], 'the newer link opens after the older open ends, so its project is the one left open');
  assert.deepEqual(s.state.line, ['v'], 'the newer link wins');
  assert.ok(!said.some((m) => /slow/.test(m)), `the overtaken link says nothing: ${said.join(' | ')}`);
  route.dispose();
});

test('a show link says every problem its open found, in the File menu\'s words, and no later line replaces it (#737)', async () => {
  const { setup } = await import('./support/files.js');
  const { session, run, rootFS: fs } = setup();
  await run('save');
  const a = session.font.project?.manifest?.id;
  await run('new Other --discard');
  await run('save');
  // Two glyphs are listed in the saved project with no file.
  const path = (await fs.list()).find((p) => p.includes(a) && /StemmaTest-Light\.ufo\/glyphs\/contents\.plist$/.test(p));
  const text = new TextDecoder().decode(await fs.read(path));
  await fs.write(path, text.replace('</dict>', '<key>lost0</key><string>lost0.glif</string><key>lost1</key><string>lost1.glif</string></dict>'));
  const opened = await session.tools.project({ action: 'open', project: a }, { by: 'person' });
  assert.equal(opened.problems.length, 2);
  const report = openedMessage(opened);
  await run('new Third --discard');
  await run('save');

  const said = [];
  const win = fakeWindow(`#show?project=${a}&glyphs=o`);
  const route = mountLinkRoute({ session, onStatus: (m) => said.push(m), win: /** @type {any} */ (win) });
  await route.follow();
  assert.equal(said.at(-1), `Opened the link to ${a}: o · ${report}`);
  assert.equal(said.filter((m) => m.includes('lost1')).length, 1, 'said once');
  win.location.hash = '#show?glyphs=n';
  await route.follow();
  assert.equal(said.at(-1), 'Opened the link: n', 'a link that opens nothing says only its own line');

  await run('new Fourth --discard');
  await run('save');
  win.location.hash = `#show?project=${a}&glyphs=nope`;
  await route.follow();
  assert.equal(said.at(-1), `Opened ${a}, but the link did not show its glyphs: the font has no glyph nope · ${report}`);
  route.dispose();
});

test('a link that a newer one overtook after its open leaves its report for the newer one to say (#737)', async () => {
  for (const next of ['#show?project=slow&glyphs=v', '#show?project=gone&glyphs=v', '#elsewhere']) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    const said = [];
    let release = () => {}, current = false;
    s.tools.project = async (req) => {
      if (req.action === 'list') return [{ id: 'slow', name: 'Slow', current }];
      if (req.project !== 'slow') throw new Error('no such project');
      await new Promise((r) => { release = r; });
      current = true;
      return { opened: 'Slow', from: 'this browser', notes: [], problems: [{ glyph: 'n', problem: 'node ids differ' }] };
    };
    const win = fakeWindow('#show?project=slow&glyphs=o');
    const route = mountLinkRoute({ session: s, onStatus: (m) => said.push(m), win: /** @type {any} */ (win) });
    await new Promise((r) => setTimeout(r, 0));
    win.go(next);
    release();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(said.length, 1, `${next}: ${said.join(' | ')}`);
    assert.match(said[0], /Opened Slow from this browser · n node ids differ$/, next);
    route.dispose();
  }
});
