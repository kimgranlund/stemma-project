// The lint checks' helpers that have logic of their own: proseStrings, the string reader behind the glossary check (N1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proseStrings } from '../scripts/lint/checks.mjs';

const texts = (src) => proseStrings(src).map((x) => x.text);

test('proseStrings reads prose strings and leaves out comments, ids and module paths', () => {
  assert.deepEqual(texts("// a contour in a comment\nimport x from './schemes/contour.json';\nconst id = 'contour';\nsay('a path here');"), ['a path here']);
  assert.deepEqual(proseStrings("\n\nsay('two words')").map((x) => x.line), [3]);
});

test('proseStrings reads nested templates, with ${} parts as …', () => {
  assert.deepEqual(texts('tpl`<Show fallback=${tpl`<p>Select closed paths</p>`}>${x}</Show>`'), ['<p>Select closed paths</p>', '<Show fallback=…>…</Show>']);
  assert.deepEqual(texts('show(`Extract ${n} path${n > 1 ? `s` : ``}`)'), ['Extract … path…']);
});

test('proseStrings is not fooled by comment markers in strings or regex literals with quotes', () => {
  assert.deepEqual(texts("// see (.stemma/skills/*.md)\nthrow new Error('a contour here');\n/* end */"), ['a contour here']);
  assert.deepEqual(texts("x.replace(/'/g, ''); show('a contour here')"), ['a contour here']);
  assert.deepEqual(texts("s.replace(/`/g, ''); show(`a ${n} here`)"), ['a … here']);
  assert.deepEqual(texts("const a = 'a // b contour';"), ['a // b contour']);
  assert.deepEqual(texts("const y = a / b; const z = c / d; f('two words')"), ['two words']);
});

test('proseStrings reads one-word labels and escapes', () => {
  assert.deepEqual(texts("h(`<h3>Contours</h3>`); f('Contours'); g(`contour${s}`);"), ['<h3>Contours</h3>', 'Contours', 'contour…']);
  assert.deepEqual(texts("say('Done.\\ncontours left')"), ['Done.\ncontours left']);
});
