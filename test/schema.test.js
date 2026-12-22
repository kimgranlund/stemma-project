// The argument validator (src/core/schema.js): what counts as a finite number, and where one is refused (#737).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../src/core/schema.js';

const BAD = [Infinity, -Infinity, NaN];
const number = { type: 'number' };
const finite = (/** @type {string} */ path, /** @type {number} */ v) => `${path} must be a finite number, got ${v}`;

test('a number that is not finite is refused by its path, described by the schema or not', () => {
  for (const bad of BAD) {
    const props = { type: 'object', properties: { x: number, list: { type: 'array', items: number }, loose: { type: 'array' }, open: { type: 'object' } } };
    assert.deepEqual(validate(number, bad), [finite('args', bad)]);
    assert.deepEqual(validate(props, { x: bad }), [finite('args.x', bad)]);
    assert.deepEqual(validate(props, { list: [1, bad] }), [finite('args.list[1]', bad)]);
    assert.deepEqual(validate(props, { loose: [[0, 0], [bad, 5]] }), [finite('args.loose[1][0]', bad)], 'a list whose items are not described');
    assert.deepEqual(validate(props, { open: { Light: 0, Bold: bad } }), [finite('args.open.Bold', bad)], 'an object that is not described');
    assert.deepEqual(validate(props, { other: bad }), [finite('args.other', bad)], 'an argument the schema does not name');
    assert.deepEqual(validate(null, { deep: [{ x: bad }] }, 'input'), [finite('input.deep[0].x', bad)], 'no schema at all');
    assert.deepEqual(validate(props, { x: bad, list: [bad] }), [finite('args.x', bad), finite('args.list[0]', bad)], 'each one is named');
  }
});

test('under anyOf the alternative is still picked by type, and the exact place is named once', () => {
  const either = { anyOf: [number, { type: 'array', items: number }, { type: 'object', properties: { t: number }, required: ['t'] }] };
  for (const bad of BAD) {
    assert.deepEqual(validate(either, bad), [finite('args', bad)]);
    assert.deepEqual(validate(either, [1, bad]), [finite('args[1]', bad)]);
    assert.deepEqual(validate(either, { t: bad }), [finite('args.t', bad)]);
    // No alternative takes it: the message is about the whole value, so nothing inside it is named as well.
    assert.deepEqual(validate({ anyOf: [{ type: 'string' }, { type: 'boolean' }] }, [bad]), ['args must match one of: string | boolean']);
    // The alternative meant reports its own error, and the pass keeps quiet at that place only.
    const meant = { anyOf: [{ type: 'object', properties: { t: { type: 'string' }, u: number }, required: ['t'] }] };
    assert.deepEqual(validate(meant, { t: bad, u: bad }), ['args.t must be string, got number', finite('args.u', bad)]);
  }
});

test('a number where another type belongs, or past a limit, keeps the message it had', () => {
  for (const bad of BAD) {
    assert.deepEqual(validate({ type: 'integer' }, bad), ['args must be integer, got number']);
    assert.deepEqual(validate({ type: 'string' }, bad), ['args must be string, got number']);
    assert.deepEqual(validate({ type: 'boolean' }, bad), ['args must be boolean, got number']);
    assert.deepEqual(validate({ enum: ['x', 'y'] }, bad), ['args must be one of "x", "y"; got null']);
    assert.deepEqual(validate({ const: 1 }, bad), ['args must be 1']);
    assert.deepEqual(validate({ type: 'object', properties: {}, additionalProperties: false }, { x: [bad] }), ['args.x is not a known argument (known: )']);
  }
  const limited = { type: 'number', minimum: 0, maximum: 1 };
  assert.deepEqual(validate(limited, Infinity), ['args=Infinity is above the maximum 1']);
  assert.deepEqual(validate(limited, -Infinity), ['args=-Infinity is below the minimum 0']);
  assert.deepEqual(validate(limited, NaN), [finite('args', NaN)], 'NaN is neither below nor above');
});

test('an error at one path hides no bad number at a path that only starts like it', () => {
  const s = { type: 'object', properties: { dx: { type: 'string' }, p: { type: 'array', items: { type: 'string' } } } };
  assert.deepEqual(validate(s, { dx: NaN, dxy: NaN }), ['args.dx must be string, got number', finite('args.dxy', NaN)]);
  const list = { type: 'object', properties: { p: { type: 'array' }, 'p[1': { type: 'string' } } };
  assert.deepEqual(validate(list, { 'p[1': NaN, p: Array(11).fill(0).with(10, NaN) }), ['args.p[1 must be string, got number', finite('args.p[10]', NaN)]);
});

test('every finite number passes, however large', () => {
  for (const v of [1e300, -1e300, Number.MAX_VALUE, 5e-324, 0, -0]) {
    assert.deepEqual(validate(number, v), []);
    assert.deepEqual(validate({ type: 'object' }, { a: [v, null, undefined, 'Infinity', true] }), []);
  }
});
