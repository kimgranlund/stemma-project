// The theme chosen in the File menu (src/ui/theme.js; docs/design/ui-colors.md, decision of 21 December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { THEME_KEY, THEMES, readTheme, writeTheme, themeClasses, applyTheme, mountTheme } from '../src/ui/theme.js';
import { MODE_CLASSES } from '../src/ui/uiColors.js';

/** A localStorage stand-in; `refuse` throws on every call, as a blocked storage does. */
function storage(initial = {}, refuse = false) {
  const m = new Map(Object.entries(initial));
  const no = () => { if (refuse) throw new Error('blocked'); };
  return /** @type {any} */ ({
    getItem: (k) => { no(); return m.has(k) ? m.get(k) : null; },
    setItem: (k, v) => { no(); m.set(k, String(v)); },
    removeItem: (k) => { no(); m.delete(k); },
    map: m,
  });
}
/** A root element's classList stand-in. */
function root() {
  const set = new Set();
  return /** @type {any} */ ({ classList: { add: (...c) => c.forEach((x) => set.add(x)), toggle: (c, on) => (on ? set.add(c) : set.delete(c)), contains: (c) => set.has(c) }, set });
}
/** matchMedia with answers the test can change, firing change listeners as the browser does. */
function media({ dark = false, more = false } = {}) {
  const state = { dark, more };
  /** @type {Map<string, Set<Function>>} */
  const listeners = new Map();
  const fn = (/** @type {string} */ q) => ({
    get matches() { return q.includes('prefers-contrast: more') ? state.more : q.includes('prefers-color-scheme: dark') ? state.dark : false; },
    addEventListener: (_, f, { signal } = {}) => {
      const s = listeners.get(q) ?? new Set(); s.add(f); listeners.set(q, s);
      signal?.addEventListener('abort', () => s.delete(f));
    },
  });
  fn.set = (/** @type {Partial<typeof state>} */ next) => {
    Object.assign(state, next);
    for (const s of listeners.values()) for (const f of s) f();
  };
  return fn;
}

test('a theme is kept only while forced, and anything else reads as System', () => {
  const s = storage();
  assert.equal(readTheme(s), 'system');
  writeTheme(s, 'dark');
  assert.equal(s.map.get(THEME_KEY), 'dark');
  assert.equal(readTheme(s), 'dark');
  writeTheme(s, 'system');
  assert.equal(s.map.has(THEME_KEY), false, 'System takes the key out, so the page follows the OS again');
  assert.equal(readTheme(storage({ [THEME_KEY]: 'sepia' })), 'system');
  assert.equal(readTheme(storage({ [THEME_KEY]: 'dark' }, true)), 'system', 'blocked storage is System');
  assert.doesNotThrow(() => writeTheme(storage({}, true), 'light'));
  assert.equal(readTheme(null), 'system');
});

test('the classes of a theme are the forcing classes of its mode in src/colors.css', () => {
  assert.deepEqual(themeClasses('system', false), []);
  assert.deepEqual(themeClasses('system', true), [], 'System leaves the OS contrast to the media queries');
  assert.deepEqual(themeClasses('light', false), MODE_CLASSES.light);
  assert.deepEqual(themeClasses('dark', false), MODE_CLASSES.dark);
  assert.deepEqual(themeClasses('light', true), MODE_CLASSES['light-contrast']);
  assert.deepEqual(themeClasses('dark', true), MODE_CLASSES['dark-contrast']);
  const r = root();
  r.set.add('light'); r.set.add('contrast-more');
  applyTheme(r, 'dark', false);
  assert.deepEqual([...r.set], ['dark'], 'the other theme and contrast-more come off');
  applyTheme(r, 'system', true);
  assert.deepEqual([...r.set], []);
});

test('mountTheme applies the kept theme, follows the OS contrast while forced, and keeps a choice', () => {
  const s = storage({ [THEME_KEY]: 'light' });
  const r = root();
  const m = media({ dark: true });
  /** @type {string[]} */
  const changes = [];
  const theme = mountTheme({ root: r, storage: s, media: m, onChange: (t) => changes.push(t) });
  assert.equal(theme.get(), 'light');
  assert.deepEqual([...r.set], ['light']);
  assert.equal(theme.shown(), 'light', 'a forced light on a dark OS shows light');
  m.set({ more: true });
  assert.deepEqual([...r.set].sort(), ['contrast-more', 'light'], 'asking the OS for more contrast reaches a forced theme');
  theme.set('system');
  assert.deepEqual([...r.set], [], 'System takes every class off');
  assert.equal(theme.shown(), 'dark', 'System shows the OS scheme');
  assert.equal(s.map.has(THEME_KEY), false);
  theme.set('dark');
  assert.deepEqual([...r.set].sort(), ['contrast-more', 'dark']);
  assert.equal(s.map.get(THEME_KEY), 'dark');
  assert.deepEqual(changes, ['system', 'dark']);
  assert.throws(() => theme.set(/** @type {any} */ ('sepia')), /not one of system, light, dark/);
  theme.dispose();
  m.set({ more: false });
  assert.deepEqual([...r.set].sort(), ['contrast-more', 'dark'], 'a disposed theme stops listening');
  assert.deepEqual(THEMES, ['system', 'light', 'dark']);
});

test("index.html's pre-paint script puts on the very classes mountTheme does, before the first paint", () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1, 'one inline script');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(head.indexOf('<script>') < head.indexOf('<link rel="stylesheet"'), 'it runs before any stylesheet is read');
  assert.ok(scripts[0].includes(THEME_KEY), 'it reads the key theme.js keeps');
  const run = (/** @type {string} */ code, /** @type {string | null} */ kept, /** @type {boolean} */ more) => {
    const r = root();
    const s = storage(kept === null ? {} : { [THEME_KEY]: kept });
    vm.runInNewContext(code, { localStorage: s, document: { documentElement: r }, matchMedia: media({ more }) });
    return [...r.set].sort();
  };
  for (const kept of [null, 'light', 'dark', 'sepia']) for (const more of [false, true]) {
    const want = themeClasses(readTheme(storage(kept === null ? {} : { [THEME_KEY]: kept })), more).sort();
    assert.deepEqual(run(scripts[0], kept, more), want, `kept ${kept}, contrast ${more}`);
  }
  // Blocked storage leaves the root as it is.
  assert.doesNotThrow(() => vm.runInNewContext(scripts[0], { localStorage: storage({}, true), document: { documentElement: root() }, matchMedia: media() }));
  // Negative control: a script that forgets the OS contrast fails the comparison.
  const forgetful = scripts[0].replace(/matchMedia\('\(prefers-contrast: more\)'\)\.matches/, 'false');
  assert.notEqual(forgetful, scripts[0]);
  assert.notDeepEqual(run(forgetful, 'dark', true), themeClasses('dark', true).sort());
});
