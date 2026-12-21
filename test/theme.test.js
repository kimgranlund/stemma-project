// The theme chosen in the File menu (src/ui/theme.js; docs/design/ui-colors.md, decision of 21 December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { THEME_KEY, THEMES, readTheme, writeTheme, themeClasses, applyTheme, mountTheme, inEffect } from '../src/ui/theme.js';
import { pageStorage } from '../src/core/pageStorage.js';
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
function media({ dark = false, more = false, forced = false } = {}) {
  const state = { dark, more, forced };
  /** @type {Map<string, Set<Function>>} */
  const listeners = new Map();
  const fn = (/** @type {string} */ q) => ({
    get matches() { return q.includes('prefers-contrast: more') ? state.more : q.includes('prefers-color-scheme: dark') ? state.dark : q.includes('forced-colors: active') ? state.forced : false; },
    addEventListener: (_, f, { signal } = {}) => {
      const s = listeners.get(q) ?? new Set(); s.add(f); listeners.set(q, s);
      signal?.addEventListener('abort', () => s.delete(f));
    },
  });
  // As the browser does, a change event reaches only the queries whose answer changed.
  const answer = (/** @type {string} */ q) => fn(q).matches;
  fn.set = (/** @type {Partial<typeof state>} */ next) => {
    const before = new Map([...listeners.keys()].map((q) => [q, answer(q)]));
    Object.assign(state, next);
    for (const [q, s] of listeners) if (answer(q) !== before.get(q)) for (const f of s) f();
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
  const theme = mountTheme({ root: r, storage: s, media: m, events: null, onChange: (t) => changes.push(t) });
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

test('forced colours set a chosen theme aside, and it comes back when they end', () => {
  assert.equal(inEffect('light', true), 'system');
  assert.equal(inEffect('dark', false), 'dark');
  const r = root();
  const m = media({ dark: true, forced: true });
  let told = 0;
  const theme = mountTheme({ root: r, storage: storage({ [THEME_KEY]: 'light' }), media: m, events: null, onChange: () => { told += 1; } });
  assert.deepEqual([...r.set], [], 'no theme class while forced colours are active');
  assert.equal(theme.get(), 'light', 'the choice is kept');
  assert.equal(theme.shown(), 'dark', 'the scheme on screen is the OS one');
  m.set({ forced: false });
  assert.deepEqual([...r.set], ['light'], 'it comes back when forced colours end');
  assert.equal(told, 1, 'the menu is told, so its rows can say whether forced colours are on');
  m.set({ forced: true });
  assert.deepEqual([...r.set], []);
  theme.set('dark');
  assert.deepEqual([...r.set], [], 'a choice made in forced colours waits for them to end');
  assert.equal(theme.forced(), true);
  theme.dispose();
});

test('a localStorage that throws is no storage, and a choice in another tab reaches this one', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
  try {
    assert.equal(pageStorage(), null);
    const theme = mountTheme({ root: root(), media: media(), events: null });
    assert.equal(theme.get(), 'system');
    assert.doesNotThrow(() => theme.set('dark'));
    theme.dispose();
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete /** @type {any} */ (globalThis).localStorage;
  }
  const s = storage();
  const r = root();
  const events = new EventTarget();
  /** @type {string[]} */
  const seen = [];
  const theme = mountTheme({ root: r, storage: s, media: media(), events, onChange: (t) => seen.push(t) });
  s.map.set(THEME_KEY, 'dark'); // another tab wrote it
  events.dispatchEvent(Object.assign(new Event('storage'), { key: THEME_KEY }));
  assert.deepEqual([...r.set], ['dark']);
  assert.equal(theme.get(), 'dark');
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'stemma.layout.v1' }));
  s.map.delete(THEME_KEY);
  events.dispatchEvent(Object.assign(new Event('storage'), { key: null })); // the other tab cleared the storage
  assert.deepEqual([...r.set], []);
  assert.deepEqual(seen, ['dark', 'system']);
  // The same value again, or a write to another storage (sessionStorage), changes nothing and tells no one.
  events.dispatchEvent(Object.assign(new Event('storage'), { key: THEME_KEY, storageArea: s }));
  s.map.set(THEME_KEY, 'light');
  events.dispatchEvent(Object.assign(new Event('storage'), { key: THEME_KEY, storageArea: storage() }));
  assert.deepEqual(seen, ['dark', 'system']);
  assert.deepEqual([...r.set], []);
  // Once disposed, another tab's choice no longer reaches this page.
  theme.dispose();
  events.dispatchEvent(Object.assign(new Event('storage'), { key: THEME_KEY, storageArea: s }));
  assert.deepEqual([...r.set], [], 'the storage listener went with dispose');
  assert.deepEqual(seen, ['dark', 'system']);
});

test("index.html's pre-paint script puts on the very classes mountTheme does, before the first paint", () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1, 'one inline script');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(head.indexOf('<script>') < head.indexOf('<link rel="stylesheet"'), 'it runs before any stylesheet is read');
  assert.ok(scripts[0].includes(THEME_KEY), 'it reads the key theme.js keeps');
  const run = (/** @type {string} */ code, /** @type {string | null} */ kept, /** @type {boolean} */ more, forced = false) => {
    const r = root();
    const s = storage(kept === null ? {} : { [THEME_KEY]: kept });
    vm.runInNewContext(code, { localStorage: s, document: { documentElement: r }, matchMedia: media({ more, forced }) });
    return [...r.set].sort();
  };
  for (const kept of [null, 'light', 'dark', 'sepia']) for (const more of [false, true]) for (const forced of [false, true]) {
    const want = themeClasses(inEffect(readTheme(storage(kept === null ? {} : { [THEME_KEY]: kept })), forced), more).sort();
    assert.deepEqual(run(scripts[0], kept, more, forced), want, `kept ${kept}, contrast ${more}, forced colours ${forced}`);
  }
  // Blocked storage, or a localStorage whose getter throws, leaves the root as it is.
  assert.doesNotThrow(() => vm.runInNewContext(scripts[0], { localStorage: storage({}, true), document: { documentElement: root() }, matchMedia: media() }));
  const throwing = vm.createContext({ document: { documentElement: root() }, matchMedia: media() });
  Object.defineProperty(throwing, 'localStorage', { get() { throw new Error('SecurityError'); } });
  assert.doesNotThrow(() => vm.runInContext(scripts[0], throwing));
  // Negative control: a script that forgets forced colours forces the theme there.
  const blind = scripts[0].replace(" && !matchMedia('(forced-colors: active)').matches", '');
  assert.notEqual(blind, scripts[0]);
  assert.deepEqual(run(blind, 'light', false, true), ['light']);
  // Negative control: a script that forgets the OS contrast fails the comparison.
  const forgetful = scripts[0].replace(/matchMedia\('\(prefers-contrast: more\)'\)\.matches/, 'false');
  assert.notEqual(forgetful, scripts[0]);
  assert.notDeepEqual(run(forgetful, 'dark', true), themeClasses('dark', true).sort());
});
