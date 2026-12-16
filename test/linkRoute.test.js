// A show link (src/ui/linkRoute.js): the hash opens glyphs in the Line scene and a master, as Glyphs' URL scheme
// adds a tab of glyphs; a project the session cannot open is said in the status line, not thrown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { mountLinkRoute } from '../src/ui/linkRoute.js';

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
  assert.match(said.at(-1), /^The link did not open: .*nope/, 'a glyph the font lacks is said, not thrown');
  assert.deepEqual(s.state.line, ['n'], 'and the view stays as it was');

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
  assert.match(said.at(-1), /^The link did not open: /);
  assert.equal(s.state.glyph, 'n', 'nothing changes when the project does not open');
  route.dispose();
});
