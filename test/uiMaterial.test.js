// The chrome's material (docs/design/ui-materials.md): every surface is classified by the ui-materials skill's
// rules, its rule in src/app.css paints with the tokens its attributes name, app.css paints no surface with a colour
// token or a shadow of its own, and the line table under prefers-contrast: more changes colours and casts, never a
// length.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PARTS, TOKENS, MATERIAL, tokensFor, partProblems, materialCss } from '../src/ui/uiMaterial.js';

const app = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
/** The one-line rule in app.css whose selector is exactly this one. */
const ruleOf = (/** @type {string} */ selector) => app.split('\n').filter((l) => l.startsWith(`${selector} {`) && /background|border|box-shadow|--button-face/.test(l));

test('every part follows the skill’s rules, and each rule fails a part that breaks it', () => {
  assert.deepEqual(partProblems(PARTS), []);
  // One broken part per rule partProblems holds.
  const broken = [
    { selector: '.display', layer: 'base', relief: 'raised', face: 'display', level: 'raised', what: '' },
    { selector: '.emissive', layer: 'base', relief: 'ground', face: 'emissive', what: '' },
    { selector: '.overlay', layer: 'overlay', relief: 'ground', face: 'neutral', what: '' },
    { selector: '.cast', layer: 'base', relief: 'recessed', face: 'neutral', level: 'popup', what: '' },
    { selector: '.raised', layer: 'base', relief: 'raised', face: 'neutral', what: '' },
    { selector: '.operable', layer: 'base', relief: 'ground', face: 'neutral', operable: true, what: '' },
  ];
  for (const part of broken) {
    const found = partProblems(/** @type {any} */ ([part]));
    assert.equal(found.length, 1, `${part.selector}: ${found.join('; ')}`);
    assert.ok(found[0].startsWith(part.selector));
  }
});

test('every part’s rule in app.css paints with the tokens its attributes name', () => {
  for (const part of PARTS) {
    const rules = ruleOf(part.selector);
    assert.equal(rules.length, 1, `${part.selector}: one rule in src/app.css`);
    for (const token of tokensFor(part)) assert.ok(rules[0].includes(`var(${token})`), `${part.selector} reads ${token}`);
    // A solid part paints its face and its ink with the solid tokens, as a component token or directly.
    if (part.face === 'solid') {
      assert.match(rules[0], /(--button-face|background): var\(--solid-face\)/, `${part.selector}: its face is --solid-face`);
      assert.match(rules[0], /(--button-ink|color): var\(--on-solid\)/, `${part.selector}: its ink is --on-solid`);
    }
  }
});

test('the material is Flat, and under line every neutral face is the page, every edge a line and nothing casts', () => {
  assert.deepEqual(MATERIAL.settings, { lighting: 'none', transmission: 'opaque', delineation: 'fill', chroma: 'colour' });
  for (const [token, fill, line] of TOKENS) {
    for (const v of [fill, line]) assert.match(v, /^(var\(--[\w-]+\)|none|transparent)$/, `${token}: ${v} is a token, none or transparent`);
    // A state fill (pressed, solid) is kept; every other face becomes the page.
    if (/-face$/.test(token) && !/^--(pressed|solid)/.test(token)) assert.equal(line, 'var(--bg)', `${token} under line`);
    if (/-edge$/.test(token)) assert.match(line, /^var\(--(line|line-strong|ink)\)$/, `${token} under line is a line`);
    if (token.includes('-shadow')) assert.equal(line, 'none', token);
  }
  // Every ring under line is the strong line: the quiet one reaches Lc 25.4 on the page in dark with more contrast,
  // under the raised non-text floor of 30, and under line a ring is all that separates two faces.
  for (const [t, , line] of TOKENS.filter(([t]) => /-edge$/.test(t) && !t.includes('hover'))) assert.match(line, /^var\(--line-strong\)$|^var\(--line\)$/, t);
  assert.ok(materialCss().includes(`@media ${MATERIAL.line} {`));
});

test('a control under the pointer shows it: its hover edge differs from its rest edge in both tables', () => {
  const by = Object.fromEntries(TOKENS.map(([t, fill, line]) => [t, { fill, line }]));
  assert.notEqual(by['--raised-hover-edge'].fill, by['--raised-edge'].fill);
  assert.notEqual(by['--raised-hover-edge'].line, by['--raised-edge'].line);
});

test('every material token is used, and app.css paints no surface with a colour token or a shadow of its own', () => {
  for (const [token] of TOKENS) assert.ok(app.includes(`var(${token})`), `${token} is used in src/app.css`);
  // The page itself is the one surface painted with a colour token: the root's background, behind everything.
  const allowed = new Set([':root']);
  const found = [];
  for (const m of app.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim();
    for (const d of m[2].matchAll(/(?:^|;)\s*(background(?:-color)?|border(?:-[a-z]+)*|box-shadow)\s*:\s*([^;]*)/g)) {
      if (/var\(--(panel|bg|overlay|surface)\)|var\(--shadow-[\w-]+\)/.test(d[2]) && !allowed.has(selector)) found.push(`${selector} { ${d[1]}: ${d[2]} }`);
    }
  }
  assert.deepEqual(found, [], 'paint a surface with a material token (src/ui/uiMaterial.js)');
  const tokens = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
  assert.ok(tokens.endsWith(materialCss()));
});

test('no shadow list mixes a ring with a cast that line turns to none', () => {
  // `inset 0 0 0 1px x, none` is an invalid list: the browser drops the whole declaration, ring and all.
  const casts = TOKENS.filter(([t, , line]) => t.includes('-shadow') && line === 'none').map(([t]) => t);
  for (const m of app.matchAll(/box-shadow\s*:\s*([^;}]*)/g)) {
    const parts = m[1].split(',');
    if (parts.length < 2) continue;
    for (const cast of casts) assert.ok(!m[1].includes(`var(${cast})`), `box-shadow: ${m[1]} — draw the ring as an outline or a border`);
  }
});

test('the contrast and forced-colour rules in app.css change colours and rings, never a length', () => {
  /** Each contrast or forced-colour media block's body, matched brace by brace. */
  const blocks = [];
  for (const m of app.matchAll(/@media \((?:prefers-contrast|forced-colors)[^{]*\{/g)) {
    let depth = 1, i = (m.index ?? 0) + m[0].length;
    const start = i;
    for (; depth > 0 && i < app.length; i++) depth += app[i] === '{' ? 1 : app[i] === '}' ? -1 : 0;
    blocks.push(app.slice(start, i - 1));
  }
  assert.ok(blocks.length > 0);
  const LENGTHS = /(?:^|[;{\s])(?:width|height|inline-size|block-size|min-[a-z-]+|max-[a-z-]+|padding[a-z-]*|margin[a-z-]*|border-width|border(?:-[a-z]+)?-width|gap|inset|top|left|right|bottom|font-size|line-height)\s*:/;
  for (const b of blocks) assert.doesNotMatch(b, LENGTHS);
});

test('every z-index in app.css is a name from its one order, and an open menu stands in front of a floating pane', () => {
  const css = app.replace(/\/\*[\s\S]*?\*\//g, '');
  const order = [...css.matchAll(/(--z-[a-z]+):\s*(\d+);/g)].map((m) => ({ name: m[1], at: Number(m[2]) }));
  assert.deepEqual(order.map((o) => o.name), ['--z-sticky', '--z-canvas', '--z-focus', '--z-notice', '--z-pane', '--z-menu']);
  order.forEach((o, i) => assert.ok(i === 0 || o.at > order[i - 1].at, `${o.name} stands in front of ${order[i - 1]?.name}`));
  const used = [...css.matchAll(/z-index:\s*([^;}]+)/g)].map((m) => m[1].trim());
  assert.ok(used.length > 0);
  for (const u of used) assert.ok(order.some((o) => u === `var(${o.name})`), `z-index: ${u} is not one of the names in :root`);
  for (const o of order) assert.ok(used.includes(`var(${o.name})`), `${o.name} is used`);
});
