// The UI's colours (docs/design/ui-colors.md): APCA and OKLab are computed as their references give them, every app
// token names a role the generated system has in every mode, every pair reaches its floor (the accepted misses
// apart), and src/app.css paints only with tokens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLORS, PAIRS, DISTINCT, DIMMED, STATES, KNOWN, ENVIRONMENTS, FORCED, MODE_CLASSES, forcedOf, forcedLeaks, roleIn, modesOf, environmentsOf, rulesOf, cascade, p3Leaks, p3Patch, PATCH_MARK, resolve, apcaLc, deltaE, colorsCss, pairProblems } from '../src/ui/uiColors.js';
import { TOKENS } from '../src/ui/uiMaterial.js';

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
  for (const { fg, bg, on } of PAIRS) for (const t of [fg, bg, ...(on ? [on] : [])]) assert.ok(COLORS.some(([c]) => c === t), `${t} is a token`);
  for (const [a, b] of DISTINCT) for (const t of [a, b]) assert.ok(COLORS.some(([c]) => c === t), `${t} is a token`);
});

test('a presence mark has a pair on the face of a row under the pointer, as fill and as line paint it', () => {
  const [, fill, line] = /** @type {readonly string[]} */ (TOKENS.find(([t]) => t === '--row-hover-face'));
  for (const face of [fill, line]) assert.ok(PAIRS.some(({ fg, bg, min }) => fg === '--agent' && `var(${bg})` === face && min >= 45), `--agent on ${face}`);
});

test('a selected row is measured as painted: the selection tint composited over the pane', () => {
  // Negative control: a tint as dark as the ink takes the row's text under its floor in light and dark, where the row
  // is the tint (the contrast modes paint it opaque).
  const broken = css.replaceAll(/(--colors-selection-fill:)\s*[^;]+;/g, '$1 var(--colors-fg);');
  const { problems } = pairProblems(broken);
  for (const mode of ['light', 'dark']) for (const on of ['--panel', '--bg']) {
    assert.ok(problems.some((p) => p.startsWith(`${mode}: --ink on --row-selected over ${on} `)), `${mode} over ${on}\n${problems.join('\n')}`);
  }
  // The tint alone, never composited, would read as its own opaque hue: the table names what it measured.
  assert.ok(pairProblems(css).table.some((r) => r.bg === '--row-selected over --panel'));
});

test('in the contrast modes a selected row is measured over the page, the face the panes take there', () => {
  // Under prefers-contrast: more src/tokens.css points the ground, card and overlay faces at --bg, so the row sits on it.
  const { table } = pairProblems(css);
  for (const mode of ['light-contrast', 'dark-contrast']) {
    assert.ok(table.some((r) => r.mode === mode && r.fg === '--ink' && r.bg === '--row-selected over --bg'), mode);
  }
  // Negative control: a deeper primary step in place of the selected face leaves the ink under 90 over the page in
  // light with more contrast (Lc 68.9) and in dark with more contrast (88.4).
  const tinted = css.replaceAll(/(--colors-primary-2:)\s*[^;]+;/g, '$1 var(--colors-primary-5);');
  const { problems } = pairProblems(tinted);
  for (const mode of ['light-contrast', 'dark-contrast']) {
    assert.ok(problems.some((p) => p.startsWith(`${mode}: --ink on --row-selected over --bg `)), `${mode}\n${problems.join('\n')}`);
  }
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
  const dark = colorsCss().split('@media (prefers-color-scheme: dark) {\n  :root:not(.light):not(.dark) {')[1].split('}')[0];
  assert.match(dark, /--selection:\s+var\(--colors-primary-11\)/);
  assert.doesNotMatch(dark, /--bg:/);
  // A dark contrast mode re-points against dark, so it names the selection again (dark's would otherwise stand).
  const darkMore = colorsCss().split('@media (prefers-color-scheme: dark) and (prefers-contrast: more) {')[1].split('}')[0];
  assert.match(darkMore, /--selection:\s+var\(--colors-primary-9\)/);
  // A chosen theme re-points the same tokens by class: each mode's class rule holds exactly its media rule's lines.
  for (const [mode, classes] of Object.entries(MODE_CLASSES)) {
    if (mode === 'light') continue;
    const media = colorsCss().split(':root:not(.light):not(.dark) {').map((b) => b.split('}')[0]);
    const forced = colorsCss().split(`\n:root${classes.map((c) => `.${c}`).join('')} {`)[1]?.split('}')[0];
    assert.ok(forced, `${mode}: a rule for :root.${classes.join('.')}`);
    assert.ok(media.some((m) => m.replace(/^ {4}/gm, '  ').trim() === forced.trim()), `${mode}: the class rule re-points what the media rule does`);
  }
});

/**
 * The tokens of src/tokens.css as the page resolves them on a root in one environment: a minimal cascade over its
 * :root rules, independent of uiColors.js's own (selectors :root, :root.a.b and :root:not(.a), media as in colors.css).
 * @param {string} text @param {{ scheme: string, contrast: boolean, classes?: readonly string[] }} env
 */
function tokensIn(text, env) {
  const classes = env.classes ?? [];
  const holds = (/** @type {string} */ q) => q.split(/\s*,\s*/).some((alt) => alt.split(/\s+and\s+/).every((f) => {
    const [, k, v] = /** @type {RegExpMatchArray} */ (f.match(/\(([\w-]+): ([\w-]+)\)/));
    if (k === 'prefers-color-scheme') return env.scheme === v;
    if (k === 'prefers-contrast') return (env.contrast ? 'more' : 'no-preference') === v;
    if (k === 'forced-colors') return v === 'none';
    throw new Error(`tokensIn: ${f}`);
  }));
  /** @type {Map<string, { value: string, spec: number }>} */
  const out = new Map();
  const src = text.replace(/\/\*[\s\S]*?\*\//g, '');
  let media = null;
  for (const m of src.matchAll(/(@media [^{]+)\{|([^{}]+)\{([^{}]*)\}|\}/g)) {
    if (m[1]) { media = m[1].slice(7).trim(); continue; }
    if (!m[2]) { media = null; continue; }
    const sel = m[2].trim();
    const r = sel.match(/^:root((?:\.[\w-]+)*)((?::not\(\.[\w-]+\))*)$/);
    assert.ok(r, `tokensIn: the selector ${sel}`);
    const need = r[1].split('.').filter(Boolean);
    const not = [...r[2].matchAll(/:not\(\.([\w-]+)\)/g)].map((x) => x[1]);
    if ((media && !holds(media)) || !need.every((c) => classes.includes(c)) || not.some((c) => classes.includes(c))) continue;
    const spec = 1 + need.length + not.length;
    for (const d of m[3].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) if (!out.has(d[1]) || /** @type {any} */ (out.get(d[1])).spec <= spec) out.set(d[1], { value: d[2].trim(), spec });
  }
  return new Map([...out].map(([k, v]) => [k, v.value]));
}

test('a chosen theme gives the page every token and shadow the OS gives the same mode', () => {
  const tokens = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
  const srgb = ENVIRONMENTS.filter((e) => e.gamut === 'srgb');
  for (const env of FORCED.filter((e) => e.gamut === 'srgb')) {
    const os = /** @type {any} */ (srgb.find((e) => e.name === env.key));
    const want = tokensIn(tokens, os), got = tokensIn(tokens, env);
    for (const [token] of COLORS) assert.equal(got.get(token), `var(--colors-${roleIn(token, env.mode)})`, `${env.name}: ${token}`);
    for (const [k, v] of want) if (k.startsWith('--shadow-')) assert.equal(got.get(k), v, `${env.name}: ${k}`);
    assert.deepEqual(got, want, env.name);
  }
  // Negative control: a forced dark theme on a light OS, had the tokens stayed under media queries alone, shows light.
  const old = tokens.replace(/\n:root\.dark(\.contrast-more)? \{[^}]*\}/g, '').replace(/:root:not\(\.light\):not\(\.dark\)/g, ':root');
  const forcedDark = /** @type {any} */ (FORCED.find((e) => e.name === 'dark (forced, OS light)'));
  assert.equal(tokensIn(old, forcedDark).get('--selection'), `var(--colors-${roleIn('--selection', 'light')})`);
  assert.notEqual(tokensIn(old, forcedDark).get('--selection'), tokensIn(tokens, forcedDark).get('--selection'));
});

test('src/colors.css resolves every forced theme to the mode the OS would show, on both screens and under either OS scheme', () => {
  assert.equal(FORCED.length, 16);
  assert.deepEqual(forcedLeaks(css), []);
  for (const env of forcedOf(css)) assert.ok(env.vars.size > 300, `${env.name}: ${env.vars.size} variables`);
  // Negative control: a forcing class that misses one variable leaks it, and pairProblems says so.
  const at = css.indexOf('\n.dark.contrast-more {\n');
  assert.ok(at > 0);
  // A variable the dark contrast mode gives another value than dark: without its line the class rule falls back to .dark.
  const modes = modesOf(css);
  const name = /** @type {string} */ ([...modes['dark-contrast'].keys()].find((k) => modes['dark-contrast'].get(k) !== modes.dark.get(k) && /^--colors-[a-z]+-\d+$/.test(k)));
  const cut = css.slice(0, at) + css.slice(at).replace(new RegExp(`^ {2}${name}: [^;]+;\\n`, 'm'), '');
  assert.notEqual(cut, css);
  assert.ok(forcedLeaks(cut).some((l) => l.name === name && l.env.startsWith('dark-contrast (forced')), name);
  assert.ok(pairProblems(cut).problems.some((p) => p.includes('from the mode the OS would show')));
});

test('every pair floor is measured under each forced theme too', () => {
  // Negative control: pull the agent's colour onto the selection's in the forced dark contrast rule only. The OS's
  // media rule is untouched, so only a forced theme sees it.
  const at = css.indexOf('\n.dark.contrast-more {\n');
  const end = css.indexOf('\n}', at + 1);
  const block = css.slice(at, end);
  const pulled = block.replace(/(--colors-secondary-9:)\s*[^;]+;/, (_, k) => `${k} ${/** @type {RegExpMatchArray} */ (block.match(/--colors-primary-9:\s*([^;]+);/))[1]};`);
  assert.notEqual(pulled, block);
  const { problems } = pairProblems(css.slice(0, at) + pulled + css.slice(end));
  assert.ok(problems.some((p) => p.includes('--selection and --agent') && p.includes('worse now')), problems.join('\n'));
  assert.deepEqual(pairProblems(css).problems, []);
});

test('a known miss that worsens fails, and so does a new one', () => {
  // Negative control: pull the agent's colour onto the selection's in the dark contrast mode only (its sRGB media rule,
  // the one the page reads; the forcing class .dark.contrast-more is never on the root).
  const dc = css.indexOf('\n@media (prefers-color-scheme: dark) and (prefers-contrast: more) {\n');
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

// Issue #395: the cascade the page resolves, on an sRGB and on a Display P3 screen.
const at = css.indexOf(PATCH_MARK);
const body = css.slice(css.indexOf('\n') + 1, at);

test('the cascade: specificity first, then order, and a forcing class applies only on a root that has it', () => {
  // Hand-written fixture, independent of the generated file.
  const fixture = [
    ':where(:root) { --a: oklch(1 0 0); --b: oklch(1 0 0); }',
    '.dark { --a: oklch(0.5 0 0); }',
    '@media (prefers-color-scheme: dark) {',
    ':where(:root):not(.light):not(.dark) { --a: oklch(0.2 0 0); --b: oklch(0.2 0 0); }',
    '}',
    '@media (color-gamut: p3) {',
    '@media (prefers-color-scheme: dark) {',
    ':where(:root):not(.light):not(.dark) { --b: oklch(0.3 0.2 30); }',
    '}',
    ':where(:root) { --a: oklch(0.9 0.2 30); }',
    '}',
  ].join('\n');
  const rules = rulesOf(fixture);
  const env = (/** @type {string} */ name) => /** @type {any} */ (ENVIRONMENTS.find((e) => e.name === name));
  const get = (/** @type {string} */ name, /** @type {string} */ v) => cascade(rules, env(name)).get(v)?.value;
  assert.equal(get('light', '--a'), 'oklch(1 0 0)');
  assert.equal(get('dark', '--a'), 'oklch(0.2 0 0)', 'the .dark class is never on the root');
  assert.equal(get('light p3', '--a'), 'oklch(0.9 0.2 30)', 'a later rule of equal specificity wins');
  assert.equal(get('dark p3', '--a'), 'oklch(0.2 0 0)', 'a :where(:root) upgrade loses to (0,2,0) whatever its order');
  assert.equal(get('dark p3', '--b'), 'oklch(0.3 0.2 30)', 'nested @media blocks both apply');
  assert.equal(get('dark-contrast', '--b'), 'oklch(0.2 0 0)', 'a contrast environment matches its scheme query too');
  assert.throws(() => rulesOf('@supports (color: red) { :root { --a: red; } }'), /not read/);
  assert.throws(() => rulesOf('body { --a: red; }'), /not read/);
  assert.equal(ENVIRONMENTS.length, 8);
  // A forced theme: .dark on the root turns the media rule off and the class rule on, whatever the OS asks.
  const forced = (/** @type {string} */ name) => /** @type {any} */ (FORCED.find((e) => e.name === name));
  const getF = (/** @type {string} */ name, /** @type {string} */ v) => cascade(rules, forced(name)).get(v)?.value;
  assert.equal(getF('dark (forced, OS light)', '--a'), 'oklch(0.5 0 0)');
  assert.equal(getF('dark (forced, OS dark)', '--a'), 'oklch(0.5 0 0)', ':not(.dark) keeps the OS rule off');
  assert.equal(getF('light (forced, OS dark)', '--a'), 'oklch(1 0 0)', 'a forced light ignores a dark OS');
  assert.equal(getF('light p3 (forced, OS dark)', '--a'), 'oklch(0.9 0.2 30)');
});

test('the generated body alone shows the dark contrast mode in plain dark on a P3 screen', () => {
  // Negative control: the file as main had it before #395.
  const leaks = p3Leaks(body);
  assert.equal(leaks.filter((l) => l.env === 'dark-contrast p3').length, 86);
  assert.deepEqual([...new Set(leaks.map((l) => l.env))], ['dark-contrast p3'], 'light with more contrast does not leak: its P3 scheme rule has specificity 0');
  const { problems } = pairProblems(body);
  assert.ok(problems.some((p) => p.startsWith('dark-contrast p3: 86 variables resolve to another mode')), problems.join('\n'));
  assert.ok(problems.some((p) => p.includes('dark-contrast p3: --accent-ink on --accent-active is Lc 12.8, under its floor 75')), problems.join('\n'));
});

test('the P3 patch: derived from the body, it ends every leak, and a dropped line leaks again', () => {
  assert.ok(at > 0, 'src/colors.css carries the P3 patch');
  assert.equal(css.slice(at), p3Patch(body), 'the patch in the file is the one derived from the body');
  assert.deepEqual(p3Leaks(css), []);
  const patch = p3Patch(body);
  assert.match(patch, /^@media \(color-gamut: p3\) and \(prefers-color-scheme: dark\) and \(prefers-contrast: more\) \{$/m);
  assert.doesNotMatch(patch, /prefers-color-scheme: light/, 'light needs none');
  // Every patched value is the sRGB dark-contrast value, which is what the generator left out as unchanged.
  const darkMore = modesOf(body)['dark-contrast'];
  for (const m of patch.matchAll(/^ {2}(--[\w-]+): ([^;]+);$/gm)) assert.equal(m[2], darkMore.get(m[1]), m[1]);
  // Negative control: drop one line of the patch.
  const dropped = css.slice(0, at) + css.slice(at).replace(/^ {2}--colors-cyan-1: [^;]+;\n/m, '');
  assert.notEqual(dropped, css);
  assert.deepEqual(p3Leaks(dropped).map((l) => `${l.env} ${l.name}`), ['dark-contrast p3 --colors-cyan-1']);
  assert.throws(() => p3Patch(css), /without its patch/);
  // A P3 contrast rule the generator left out entirely is patched as well: every variable of the P3 dark rule then.
  const head = '@media (prefers-color-scheme: dark) and (prefers-contrast: more) {\n';
  const p3At = body.indexOf('@media (color-gamut: p3)');
  const from = body.indexOf(head, p3At);
  const noRule = body.slice(0, from) + body.slice(body.indexOf('\n}\n}\n', from) + 5);
  assert.ok(p3Leaks(noRule).length > 86, 'the negative control leaks more');
  assert.deepEqual(p3Leaks(noRule + p3Patch(noRule)), []);
});

test('a P3 screen is measured in P3: luminance by P3 weights, ΔE through XYZ', () => {
  // The same encoded triple is a more saturated colour in P3, so its luminance and its OKLab position move.
  const green = /** @type {[number, number, number]} */ ([0, 1, 0]);
  const black = /** @type {[number, number, number]} */ ([0, 0, 0]);
  assert.notEqual(apcaLc(green, black, 'p3').toFixed(1), apcaLc(green, black).toFixed(1));
  // A pair of encoded triples is further apart as P3 colours than as sRGB ones: P3's primaries are wider.
  const red = /** @type {[number, number, number]} */ ([1, 0, 0]);
  assert.ok(deltaE(green, red, 'p3') > deltaE(green, red) + 5, `${deltaE(green, red, 'p3')} vs ${deltaE(green, red)}`);
  // White is white in both: the two spaces share D65 and the transfer function.
  assert.equal(apcaLc(hex('#000000'), hex('#ffffff'), 'p3').toFixed(1), '106.0');
  const p3 = environmentsOf(css).find((e) => e.name === 'dark-contrast p3');
  assert.ok(p3 && resolve(p3.vars, '--metric', 'dark-contrast', 'p3').rgb.every((c) => c >= 0 && c <= 1));
});
