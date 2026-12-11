import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyed } from '../src/canvas/keyed.js';

// A minimal stand-in for an SVG group: enough DOM for the keyed pool.
function fakeGroup() {
  const doc = {
    createElementNS(_ns, tag) {
      const el = { tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); g.writes++; }, remove() { g.children.splice(g.children.indexOf(this), 1); } };
      return el;
    },
  };
  const g = { ownerDocument: doc, children: [], writes: 0, appendChild(el) { this.children.push(el); } };
  return g;
}

function frame(K, points) {
  K.begin();
  for (const p of points) {
    const r = K.get(p.id, p.tag ?? 'circle');
    K.set(r, 'cx', p.x);
    K.set(r, 'cy', p.y);
  }
  return K.end();
}

test('keyed pool reuses elements and writes only changed attributes', () => {
  const g = fakeGroup();
  const K = createKeyed(g);
  const pts = Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, x: i, y: 0 }));
  frame(K, pts);
  assert.equal(g.children.length, 100);
  const first = g.children[5];

  g.writes = 0;
  assert.equal(frame(K, pts), 0, 'an unchanged frame writes nothing');
  assert.equal(g.writes, 0);

  pts[5] = { ...pts[5], x: 50 };
  assert.equal(frame(K, pts), 1, 'one moved coordinate is one write');
  assert.equal(g.children[5], first, 'the element is reused');
  assert.equal(first.attrs.cx, '50');
});

test('keyed pool removes elements not asked for and replaces an element whose tag changed', () => {
  const g = fakeGroup();
  const K = createKeyed(g);
  frame(K, [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 1, y: 1 }]);
  frame(K, [{ id: 'a', x: 0, y: 0, tag: 'rect' }]);
  assert.equal(g.children.length, 1);
  assert.equal(g.children[0].tag, 'rect');
  assert.deepEqual(g.children[0].attrs, { cx: '0', cy: '0' });
  assert.equal(K.size, 1);
});

test('keyed pool keep() holds an element through a frame without writing it', () => {
  const g = fakeGroup();
  const K = createKeyed(g);
  frame(K, [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 1, y: 1 }]);
  K.begin();
  assert.equal(K.keep('a', 'circle'), true);
  assert.equal(K.keep('b', 'rect'), false, 'a different tag is not kept');
  assert.equal(K.keep('zz', 'circle'), false);
  assert.equal(K.end(), 1, 'b was not asked for and is removed');
  assert.equal(g.children.length, 1);
  assert.equal(g.children[0].attrs.cx, '0');
});
