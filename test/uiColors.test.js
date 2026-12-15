// The UI's colours (docs/design/ui-colors.md): APCA and OKLab are computed as their references give them, every app
// token names a role the generated system has in every mode, every pair reaches its floor (the accepted misses
// apart), and src/app.css paints only with tokens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLORS, PAIRS, DISTINCT, DIMMED, STATES, KNOWN, roleIn, modesOf, resolve, apcaLc, deltaE, colorsCss, pairProblems } from '../src/ui/uiColors.js';

const css = readFileSync(new URL('../src/colors.css', import.meta.url), 'utf8');
const hex = (/** @type {string} */ h) => /** @type {[number, number, number]} */ ([1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255));

test('APCA matches APCA-W3 0.0.98G-4g on its published values', () => {
  // The reference values of the apca-w3 README (checked 2026-12-15): #888 on #fff, black on white, white on black.
  assert.equal(apcaLc(hex('#888888'), hex('#ffffff')).toFixed(1), '63.1');
  assert.equal(apcaLc(hex('#000000'), hex('#ffffff')).toFixed(1), '106.0');
  assert.equal(apcaLc(hex('#ffffff'), hex('#000000')).toFixed(1), '-107.9');
  assert.equal(apcaLc(hex('#777777'), hex('#777777')), 0);
});

test('OKLab ΔE: black to white is 100, a colour to itself 0', () => {
  assert.equal(Math.round(deltaE(hex('#000000'), hex('#ffffff'))), 100);
  assert.equal(deltaE(hex('#2f5bd3'), hex('#2f5bd3')), 0);
});

test('every token names a variable the system has in every mode', () => {
  const modes = modesOf(css);
  for (const [mode, vars] of Object.entries(modes)) {
    for (const [token] of COLORS) {
      assert.doesNotThrow(() => resolve(vars, token, /** @type {any} */ (mode)), `${token} in ${mode}`);
    }
  }
  assert.deepEqual(Object.keys(modes), ['light', 'dark', 'light-contrast', 'dark-contrast']);
});

test('a role per mode falls back from a contrast mode to its scheme, then to light', () => {
  assert.equal(roleIn('--selection', 'light'), 'primary-10');
  assert.equal(roleIn('--selection', 'light-contrast'), 'primary-10');
  assert.equal(roleIn('--selection', 'dark'), 'primary-11');
  assert.equal(roleIn('--selection', 'dark-contrast'), 'primary-9');
  assert.equal(roleIn('--bg', 'dark-contrast'), 'bg');
  assert.equal(roleIn('--nope', 'light'), undefined);
});

test('every pair reaches its floor in every mode, but the accepted misses, which still miss', () => {
  const { problems, known } = pairProblems(css);
  assert.deepEqual(problems, []);
  assert.equal(known.length, Object.keys(KNOWN).length);
  for (const { fg, bg } of PAIRS) for (const t of [fg, bg]) assert.ok(COLORS.some(([c]) => c === t), `${t} is a token`);
  for (const [a, b] of DISTINCT) for (const t of [a, b]) assert.ok(COLORS.some(([c]) => c === t), `${t} is a token`);
});

test('a pair that falls under its floor fails, and a known miss that passes asks to be taken out', () => {
  // Negative control: paint the outline in the page colour in every mode.
  const broken = css.replaceAll(/(--colors-fg:)\s*[^;]+;/g, '$1 var(--colors-bg);');
  const { problems } = pairProblems(broken);
  assert.ok(problems.some((p) => p.includes('--outline-stroke on --bg')), problems.join('\n'));
  assert.ok(problems.some((p) => p.includes('--ink on --panel')), problems.join('\n'));
});

test('src/tokens.css carries the colour tokens as they are named, and a dark mode re-points only what moves', () => {
  const tokens = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
  assert.ok(tokens.includes(colorsCss()));
  const dark = colorsCss().split('@media (prefers-color-scheme: dark) {')[1].split('}')[0];
  assert.match(dark, /--selection:\s+var\(--colors-primary-11\)/);
  assert.doesNotMatch(dark, /--bg:/);
  // A dark contrast mode re-points against dark, so it names the selection again (dark's would otherwise stand).
  const darkMore = colorsCss().split('@media (prefers-color-scheme: dark) and (prefers-contrast: more) {')[1].split('}')[0];
  assert.match(darkMore, /--selection:\s+var\(--colors-primary-9\)/);
  // The app follows the OS only: no forcing class re-points a token (the shadows could not follow it).
  assert.doesNotMatch(colorsCss(), /:root\.|\.dark|\.light/);
});

test('a known miss that worsens fails, and so does a new one', () => {
  // Negative control: pull the agent's colour onto the selection's in the dark contrast mode only.
  const dc = css.indexOf('\n.dark.contrast-more {\n');
  const end = css.indexOf('\n}', dc + 1);
  const block = css.slice(dc, end).replace(/(--colors-secondary-9:)\s*[^;]+;/, (_, k) => `${k} ${css.slice(dc, end).match(/--colors-primary-9:\s*([^;]+);/)[1]};`);
  const { problems } = pairProblems(css.slice(0, dc) + block + css.slice(end));
  assert.ok(problems.some((p) => p.includes('--selection and --agent') && p.includes('worse now')), problems.join('\n'));
  assert.ok(STATES.length > 0);
});

test('every mark app.css dims is measured as painted, and its more-contrast alpha is in the stylesheet', () => {
  const app = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  const tokens = new Set(COLORS.map(([t]) => t));
  const dimmed = app.split('\n').map((l) => l.match(/^([^{@/]+?) \{(.*)\}$/)).filter(Boolean)
    .map((m) => ({ selector: m[1].trim(), body: m[2], alpha: m[2].match(/(?:^|[ ;])(?:fill-|stroke-)?opacity: ([\d.]+)/)?.[1] }))
    .filter((r) => r.alpha !== undefined && +r.alpha < 1);
  for (const r of dimmed) {
    const colours = [...r.body.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]).filter((t) => tokens.has(t));
    if (!colours.length && !DIMMED.some((d) => d.selector === r.selector)) continue; // a dimmed mark with no colour of its own: the stop ring, inheriting
    assert.ok(DIMMED.some((d) => d.selector === r.selector && d.alpha === +r.alpha), `${r.selector} dims at ${r.alpha}: list it in DIMMED in src/ui/uiColors.js`);
  }
  const more = app.slice(app.indexOf('@media (prefers-contrast: more) {'));
  for (const d of DIMMED.filter((x) => x.more !== undefined)) assert.ok(more.slice(0, more.indexOf('\n}')).includes(d.selector), `${d.selector} takes opacity ${d.more} under prefers-contrast: more`);
});

test('src/app.css paints only with tokens that exist', () => {
  const app = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  const tokens = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
  const declared = new Set([...`${tokens}\n${css}\n${app}`.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  const used = [...app.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used.filter((u) => !declared.has(u)))], []);
});

test('a label on a solid holds 4.5:1 by WCAG 2 too, the browser smokes’ floor, in every mode', () => {
  // WCAG 2 relative luminance (https://www.w3.org/TR/WCAG22/#dfn-relative-luminance, checked 2026-12-15).
  const lum = (/** @type {number[]} */ rgb) => rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (/** @type {number[]} */ a, /** @type {number[]} */ b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const modes = modesOf(css);
  const labels = [['--accent-ink', '--accent'], ['--alert-ink', '--alert'], ['--agent-ink', '--agent-solid']];
  for (const mode of /** @type {(keyof typeof modes)[]} */ (Object.keys(modes))) {
    for (const [fg, bg] of labels) {
      const r = ratio(resolve(modes[mode], fg, mode).rgb, resolve(modes[mode], bg, mode).rgb);
      assert.ok(r >= 4.5, `${mode}: ${fg} on ${bg} is ${r.toFixed(2)}:1`);
    }
  }
});

test('a neutral control’s held face is a state of its own', () => {
  assert.ok(STATES.some(({ faces, when }) => when === 'fill' && faces.join() === '--panel,--panel-hover,--panel-active'));
  assert.ok(STATES.some(({ faces, when }) => when === 'line' && faces.includes('--panel-active')));
});
