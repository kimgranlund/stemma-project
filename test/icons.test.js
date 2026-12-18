// Icons are Phosphor SVGs vendored in src/vendor/phosphor/ (Kim's choice, 2026-12-15). Each icon the page shows
// has a `.icon-<name>` rule in src/app.css and a file; every vendored file is used, so the folder holds only
// what ships.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PANELS } from '../src/ui/panels/index.js';
import { walk } from '../scripts/lint/checks.mjs';

const root = new URL('../', import.meta.url);
const css = readFileSync(new URL('src/app.css', root), 'utf8');
const files = readdirSync(new URL('src/vendor/phosphor/', root)).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4));
const rules = new Map([...css.matchAll(/^\.icon-([a-z0-9-]+) \{ --icon: url\(vendor\/phosphor\/([a-z0-9-]+)\.svg\); \}$/gm)].map((m) => [m[1], m[2]]));

/** The icon names the markup asks for: `icon icon-<name>` classes in index.html and src/, and each panel's and subpane's icon. */
function iconsInUse() {
  const texts = [readFileSync(new URL('index.html', root), 'utf8'), ...walk(new URL('src', root).pathname).map((f) => readFileSync(f, 'utf8'))];
  const named = texts.flatMap((t) => [...t.matchAll(/\bicon icon-([a-z0-9-]+)/g)].map((m) => m[1]));
  return new Set([...named, ...PANELS.flatMap((p) => [p, ...(p.subpanes ?? [])]).map((p) => p.icon)]);
}

test('every icon in use has a rule naming its own file, and the file exists', () => {
  for (const name of iconsInUse()) {
    assert.equal(rules.get(name), name, `.icon-${name} has no rule in src/app.css`);
    assert.ok(files.includes(name), `src/vendor/phosphor/${name}.svg is missing`);
  }
});

test('every vendored icon is used by a rule or a mask in app.css', () => {
  for (const f of files) assert.ok(css.includes(`url(vendor/phosphor/${f}.svg)`), `${f}.svg is vendored but unused`);
  for (const name of rules.keys()) assert.ok(iconsInUse().has(name), `.icon-${name} is never used`);
});

test('the vendored files keep Phosphor\'s root element: a 256 square in currentColor', () => {
  for (const f of files) assert.match(readFileSync(new URL(`src/vendor/phosphor/${f}.svg`, root), 'utf8'), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 256 256" fill="currentColor">/);
});

test('no button shows a Unicode glyph as its icon', () => {
  // A lone glyph as a whole text or string: '×' or >✕<. A count such as ×38 is text, not an icon.
  const lone = /['"`>]\s*[×✕✖⚠↶↷◇⌕]\s*['"`<]/;
  const sources = [new URL('index.html', root).pathname, ...walk(new URL('src', root).pathname, { ext: /\.js$/ }).filter((f) => !f.includes('/vendor/'))];
  for (const f of sources) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => assert.doesNotMatch(line, lone, `${f}:${i + 1} shows a glyph as an icon; use a Phosphor icon (rule U2)`));
  }
  assert.match(`<button>×</button>`, lone, 'the negative control must match');
});
