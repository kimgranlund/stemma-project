import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, renderInto } from '../src/agent/markdown.js';

const t = (s) => tokenize(s).map((x) => (x.type === 'text' ? x.text : `<${x.type}>${x.text}`));

test('bold, italic and code become tokens; the rest is text', () => {
  assert.deepEqual(t('Moved **n3** by `2.6` units, *gently*.'), ['Moved ', '<strong>n3', ' by ', '<code>2.6', ' units, ', '<em>gently', '.']);
  assert.deepEqual(t('__also bold__'), ['<strong>also bold']);
});

test('an unclosed marker mid-stream stays text until its partner arrives', () => {
  assert.deepEqual(t('Moved **n3'), ['Moved **n3']);
  assert.deepEqual(t('run `edit nudge'), ['run `edit nudge']);
  assert.deepEqual(t('Moved **n3**'), ['Moved ', '<strong>n3']);
});

test('stars and underscores that are not markup stay as they are', () => {
  assert.deepEqual(t('2 * 3 * 4'), ['2 * 3 * 4']);
  assert.deepEqual(t('* first\n* second'), ['* first\n* second']);
  assert.deepEqual(t('m_light and n_alt'), ['m_light and n_alt']);
  assert.deepEqual(t('** not bold **'), ['** not bold **']);
});

test('HTML in a reply is text, never markup', () => {
  assert.deepEqual(t('<img src=x onerror=alert(1)> **<b>**'), ['<img src=x onerror=alert(1)> ', '<strong><b>']);
});

test('renderInto builds nodes with textContent only', () => {
  const made = [];
  const doc = {
    createTextNode: (text) => ({ kind: 'text', text }),
    createElement: (tag) => { const n = { kind: 'el', tag, textContent: '' }; made.push(n); return n; },
  };
  let children = null;
  const el = { replaceChildren: (...n) => { children = n; } };
  renderInto(el, 'a **<i>b</i>** c', doc);
  assert.deepEqual(children.map((n) => n.kind === 'text' ? n.text : `${n.tag}:${n.textContent}`), ['a ', 'strong:<i>b</i>', ' c']);
  assert.equal(made.length, 1);
});
