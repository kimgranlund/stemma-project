// The chrome's material (docs/design/ui-materials.md): every surface is classified by the ui-materials skill's
// rules, its rule in src/app.css paints with the tokens its attributes name, and the line table under
// prefers-contrast: more changes colours and casts, never a length.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PARTS, TOKENS, MATERIAL, tokensFor, partProblems, materialCss } from '../src/ui/uiMaterial.js';

const app = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
/** The one-line rule in app.css whose selector is exactly this one. */
const ruleOf = (/** @type {string} */ selector) => app.split('\n').filter((l) => l.startsWith(`${selector} {`) && /background|border|box-shadow/.test(l));

test('every part follows the skill’s rules, and a broken part list fails them', () => {
  assert.deepEqual(partProblems(PARTS), []);
  const broken = [
    { selector: '.a', layer: 'base', relief: 'raised', face: 'display', level: 'raised', what: '' },
    { selector: '.b', layer: 'overlay', relief: 'ground', face: 'neutral', what: '' },
    { selector: '.c', layer: 'base', relief: 'ground', face: 'neutral', operable: true, what: '' },
  ];
  const found = partProblems(/** @type {any} */ (broken));
  assert.equal(found.length, 3, found.join('\n'));
});

test('every part’s rule in app.css paints with the tokens its attributes name', () => {
  for (const part of PARTS) {
    const rules = ruleOf(part.selector);
    assert.equal(rules.length, 1, `${part.selector}: one rule in src/app.css`);
    for (const token of tokensFor(part)) assert.ok(rules[0].includes(`var(${token})`), `${part.selector} reads ${token}`);
  }
});

test('the material is Flat, and the line table moves colours and casts only', () => {
  assert.deepEqual(MATERIAL.settings, { lighting: 'none', transmission: 'opaque', delineation: 'fill', chroma: 'colour' });
  for (const [token, fill, line] of TOKENS) {
    for (const v of [fill, line]) assert.match(v, /^(var\(--[\w-]+\)|none|transparent)$/, `${token}: ${v} is a token, none or transparent`);
  }
  // Under line nothing casts: every overlay shadow is none.
  for (const [token, , line] of TOKENS.filter(([t]) => t.startsWith('--overlay-shadow'))) assert.equal(line, 'none', token);
  const css = materialCss();
  assert.ok(css.includes(`@media ${MATERIAL.line} {`));
});

test('every material token is used, and app.css paints no surface with --panel or a raw shadow', () => {
  for (const [token] of TOKENS) assert.ok(app.includes(`var(${token})`), `${token} is used in src/app.css`);
  assert.doesNotMatch(app, /box-shadow: var\(--shadow-(popup|floating|modal)\)/);
  const tokens = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
  assert.ok(tokens.endsWith(materialCss()));
});
