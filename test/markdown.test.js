import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, parseInline, safeLinkHref, renderInto } from '../src/agent/markdown.js';

// A compact HTML-like spelling of the tree, so expectations read at a glance.
// Text is printed as is: a "<" in the output that is not a tag of ours came from text.
const show = (nodes) => nodes.map((n) => {
  if (!('tag' in n)) return n.text;
  const attrs = [n.href && ` href=${n.href}`, n.start && ` start=${n.start}`, n.align && ` align=${n.align}`, n.lang && ` lang=${n.lang}`].filter(Boolean).join('');
  return n.children ? `<${n.tag}${attrs}>${show(n.children)}</${n.tag}>` : `<${n.tag}${attrs}/>`;
}).join('');
const md = (s) => show(parseMarkdown(s));
const il = (s) => show(parseInline(s));

test('bold, italic, struck and code', () => {
  assert.equal(il('Moved **n3** by `2.6` units, *gently*.'), 'Moved <strong>n3</strong> by <code>2.6</code> units, <em>gently</em>.');
  assert.equal(il('__also bold__ and _also em_ and ~~gone~~'), '<strong>also bold</strong> and <em>also em</em> and <del>gone</del>');
  assert.equal(il('***both***'), '<strong><em>both</em></strong>');
  assert.equal(il('**bold with *em* inside**'), '<strong>bold with <em>em</em> inside</strong>');
  assert.equal(il('``a ` b``'), '<code>a ` b</code>');
});

test('an unclosed marker mid-stream stays text until its partner arrives', () => {
  assert.equal(il('Moved **n3'), 'Moved **n3');
  assert.equal(il('run `edit nudge'), 'run `edit nudge');
  assert.equal(il('Moved **n3**'), 'Moved <strong>n3</strong>');
  assert.equal(md('```js\nconst a = 1'), '<pre><code lang=js>const a = 1</code></pre>');
});

test('stars and underscores that are not markup stay as they are', () => {
  assert.equal(il('2 * 3 * 4'), '2 * 3 * 4');
  assert.equal(il('m_light and n_alt'), 'm_light and n_alt');
  assert.equal(il('** not bold **'), '** not bold **');
  assert.equal(il('a \\*literal\\* star'), 'a *literal* star');
});

test('the table from the chat becomes a table', () => {
  const reply = 'The stems came from your n, o and v:\n\n| | Light | Bold |\n|---|---|---|\n| Straight stem | 40 | 110 |\n| Round stem | 40 | 120 |\n\nDone.';
  assert.equal(md(reply), '<p>The stems came from your n, o and v:</p>'
    + '<table><thead><tr><th></th><th>Light</th><th>Bold</th></tr></thead>'
    + '<tbody><tr><td>Straight stem</td><td>40</td><td>110</td></tr><tr><td>Round stem</td><td>40</td><td>120</td></tr></tbody></table>'
    + '<p>Done.</p>');
});

test('tables: alignment, pipes in code and escapes, short rows, no outer pipes', () => {
  assert.equal(md('a | b | c\n:-- | :-: | --:\n`x|y` | a\\|b'),
    '<table><thead><tr><th align=left>a</th><th align=center>b</th><th align=right>c</th></tr></thead>'
    + '<tbody><tr><td align=left><code>x|y</code></td><td align=center>a|b</td><td align=right></td></tr></tbody></table>');
  // A header with no delimiter row yet (mid-stream) is a paragraph.
  assert.equal(md('| a | b |'), '<p>| a | b |</p>');
  // A delimiter row whose cell count differs is not a table.
  assert.equal(md('| a | b |\n|---|'), '<p>| a | b |<br/>|---|</p>');
});

test('a paragraph keeps its line breaks, and a list can follow it at once', () => {
  assert.equal(md('one\ntwo'), '<p>one<br/>two</p>');
  assert.equal(md('Next:\n1. **Review.** Check it.\n2. Fix spacing.'), '<p>Next:</p><ol><li><strong>Review.</strong> Check it.</li><li>Fix spacing.</li></ol>');
});

test('lists: bullets, numbers with a start, nesting, continuation and blank lines', () => {
  assert.equal(md('- a\n- b\n  - b1\n  - b2\n- c'), '<ul><li>a</li><li>b<ul><li>b1</li><li>b2</li></ul></li><li>c</li></ul>');
  assert.equal(md('3. three\n4. four'), '<ol start=3><li>three</li><li>four</li></ol>');
  assert.equal(md('* one\n  more\n\n* two'), '<ul><li>one<br/>more</li><li>two</li></ul>');
  assert.equal(md('- a\n1. b'), '<ul><li>a</li></ul><ol><li>b</li></ol>');
  assert.equal(md('1. step\n   ```\n   draw h\n   ```'), '<ol><li>step<pre><code>draw h</code></pre></li></ol>');
});

test('headings, rules, quotes and code blocks', () => {
  assert.equal(md('## Stems\ntext'), '<h2>Stems</h2><p>text</p>');
  assert.equal(md('# Title #'), '<h1>Title</h1>');
  assert.equal(md('a\n\n---\n\nb'), '<p>a</p><hr/><p>b</p>');
  assert.equal(md('> quoted **bold**\n> more'), '<blockquote><p>quoted <strong>bold</strong><br/>more</p></blockquote>');
  assert.equal(md('```\n<b>x</b>\n  **y**\n```\nafter'), '<pre><code><b>x</b>\n  **y**</code></pre><p>after</p>');
  assert.equal(md('#nohash'), '<p>#nohash</p>');
});

test('links: http, https and mailto only', () => {
  assert.equal(il('[Glyphs](https://glyphsapp.com/learn "Learn")'), '<a href=https://glyphsapp.com/learn>Glyphs</a>');
  assert.equal(il('see <https://example.com/a> or https://example.com/b.'), 'see <a href=https://example.com/a>https://example.com/a</a> or <a href=https://example.com/b>https://example.com/b</a>.');
  assert.equal(il('[**bold** link](mailto:kim@example.com)'), '<a href=mailto:kim@example.com><strong>bold</strong> link</a>');
  assert.equal(il('[click](javascript:alert(1))'), 'click');
  assert.equal(il('[x](data:text/html,hi)'), 'x');
  assert.equal(il('[rel](/src/app.js)'), 'rel');
  assert.equal(il('[not a link] (here)'), '[not a link] (here)');
  assert.equal(safeLinkHref('JavaScript:alert(1)'), null);
  assert.equal(safeLinkHref('https://a.b/c'), 'https://a.b/c');
});

test('HTML in a reply is text, never markup', () => {
  const nodes = parseMarkdown('<img src=x onerror=alert(1)> **<b>**\n\n<script>alert(1)</script>');
  const tags = [];
  const walk = (ns) => ns.forEach((n) => { if ('tag' in n) { tags.push(n.tag); walk(n.children ?? []); } });
  walk(nodes);
  assert.deepEqual(tags, ['p', 'strong', 'p']);
  assert.equal(show(nodes), '<p><img src=x onerror=alert(1)> <strong><b></strong></p><p><script>alert(1)</script></p>');
});

/** A fake document that records every element made and every attribute set. */
function fakeDoc() {
  const made = [];
  const node = (tag) => {
    const n = { tag, attrs: {}, className: '', kids: [], append(...k) { this.kids.push(...k); }, setAttribute(k, v) { this.attrs[k] = v; } };
    made.push(n);
    return n;
  };
  return { made, doc: { createTextNode: (text) => ({ text }), createElement: node } };
}

test('renderInto builds elements from a fixed list, with text as text nodes', () => {
  const { made, doc } = fakeDoc();
  let children = null;
  const el = { replaceChildren: (...n) => { children = n; } };
  renderInto(el, 'a **<i>b</i>** [c](https://x.y)\n\n| h |\n|:-:|\n| d |', doc);
  assert.deepEqual(made.map((n) => n.tag), ['p', 'strong', 'a', 'table', 'thead', 'tr', 'th', 'tbody', 'tr', 'td']);
  assert.equal(children.length, 2);
  assert.deepEqual(made[1].kids, [{ text: '<i>b</i>' }]);
  assert.deepEqual(made[2].attrs, { href: 'https://x.y', target: '_blank', rel: 'noopener noreferrer' });
  assert.equal(made[6].className, 'md-center');
  // Only these attributes are ever set, whatever the reply says.
  const keys = new Set(made.flatMap((n) => Object.keys(n.attrs)));
  for (const k of keys) assert.ok(['href', 'target', 'rel', 'start', 'data-lang'].includes(k), k);
});

test('a long reply parses quickly enough to run again on every streamed piece', () => {
  const block = '## Stems\n\n| | Light | Bold |\n|---|---|---|\n| n | 40 | 110 |\n\n1. **Review** the `n`\n2. Fix *spacing*\n\n';
  const text = block.repeat(40);
  const t0 = performance.now();
  for (let i = 0; i < 10; i++) parseMarkdown(text);
  assert.ok((performance.now() - t0) / 10 < 20, 'parsing a 40-section reply should take under 20 ms');
});
