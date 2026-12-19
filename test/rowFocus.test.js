// Focus kept through a moved row where the browser has no Element.moveBefore (src/ui/rowFocus.js, #638).
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepFocusOnMove } from '../src/ui/rowFocus.js';

/** A list of rows, each with one field, on a page that drops focus when the row holding it is put somewhere else, as WebKit does. */
function page() {
  const doc = { body: {}, activeElement: /** @type {any} */ (null) };
  doc.activeElement = doc.body;
  const focusCalls = [];
  class Node {
    constructor(name) { this.name = name; this.ownerDocument = doc; this.children = []; }
    contains(n) { return n === this || this.children.some((c) => c.contains(n)); }
    focus(options) { focusCalls.push([this.name, options]); doc.activeElement = this; }
    insertBefore(node, before) {
      if (node.contains(doc.activeElement)) doc.activeElement = doc.body;
      this.children = this.children.filter((c) => c !== node);
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
    }
  }
  const list = new Node('list');
  const rows = ['a', 'b', 'c'].map((n) => { const row = new Node(n); row.children = [new Node(`${n} field`)]; return row; });
  list.children = [...rows];
  return { doc, list, rows, focusCalls, proto: /** @type {any} */ (Node.prototype), order: () => list.children.map((r) => r.name).join('') };
}

test('a moved row keeps the focus inside it, without scrolling to it', () => {
  const { doc, list, rows, focusCalls, proto, order } = page();
  keepFocusOnMove(proto);
  const field = rows[0].children[0];
  doc.activeElement = field;
  list.moveBefore(rows[0], null);
  assert.equal(order(), 'bca');
  assert.equal(doc.activeElement, field);
  assert.deepEqual(focusCalls, [['a field', { preventScroll: true }]]);
  list.moveBefore(rows[0], rows[2]);
  assert.equal(order(), 'bac');
});

test('a move takes no focus from elsewhere: another row, or the page', () => {
  const { doc, list, rows, focusCalls, proto } = page();
  keepFocusOnMove(proto);
  for (const at of [rows[1].children[0], doc.body]) {
    doc.activeElement = at;
    list.moveBefore(rows[0], null);
    assert.equal(doc.activeElement, at);
  }
  assert.deepEqual(focusCalls, []);
});

test('a browser with its own moveBefore keeps it', () => {
  const { proto } = page();
  const own = () => {};
  proto.moveBefore = own;
  keepFocusOnMove(proto);
  assert.equal(proto.moveBefore, own);
});
