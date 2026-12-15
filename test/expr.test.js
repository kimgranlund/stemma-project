// The skeleton expression language (src/core/expr.js; docs/design/glyph-creation.md, "Fill the skeleton"):
// numbers, names, + - * /, parentheses, and max and min. The evaluator, the check that reads an
// expression without values (syntaxProblem) and the list of names it uses (namesIn) must agree on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluate, tokens, FUNCTIONS } from '../src/core/expr.js';
import { namesIn, syntaxProblem } from '../src/core/parts.js';

const V = { W: 448, H: 700, stem: 40, x: 50, right: 90, r: 60 };

test('arithmetic is as it was: precedence, parentheses, unary signs, 1e3', () => {
  assert.equal(evaluate('W - stem/2', V), 428);
  assert.equal(evaluate('-(stem + 2)*3', V), -126);
  assert.equal(evaluate('1e3 + .5', V), 1000.5);
  assert.equal(evaluate(12, V), 12);
  assert.throws(() => evaluate('stem/0', V), /division by zero/);
  assert.throws(() => evaluate('foo + 1', V), /unknown name foo/);
  assert.throws(() => evaluate('(stem', V), /missing \)/);
});

test('max and min take one or more values, nest, and sit anywhere a value can', () => {
  assert.equal(evaluate('max(1, 2)', V), 2);
  assert.equal(evaluate('min(1, 2)', V), 1);
  assert.equal(evaluate('max(3, 9, -2, 7)', V), 9);
  assert.equal(evaluate('min(3, 9, -2, 7)', V), -2);
  assert.equal(evaluate('max(5)', V), 5);
  assert.equal(evaluate('max(x, right - r)', V), 50, 'the bowl\'s turn: never left of x');
  assert.equal(evaluate('max(x, right - r) + 1', { ...V, right: 200 }), 141);
  assert.equal(evaluate('min(max(1, stem), max(2, min(H, W)))', V), 40);
  assert.equal(evaluate('2*max(1, 2) - -min(4, (3))/3', V), 5);
  assert.equal(evaluate('max(1,2)', V), 2, 'spaces are optional');
  assert.equal(evaluate('max(-1, -(2))', V), -1);
});

test('a call that is not one says what to write', () => {
  assert.throws(() => evaluate('max()', V), /max\(\) needs at least one value, such as max\(a, b\)/);
  // A comma with nothing on one side says what to write, not which token surprised the parser.
  assert.throws(() => evaluate('max(1, 2,)', V), /max\( has a comma with no value after it; write max\(a, b\), with a value on each side of every comma, in "max\(1, 2,\)"/);
  assert.throws(() => evaluate('min(1,,2)', V), /min\( has a comma with no value after it; write min\(a, b\)/);
  assert.throws(() => evaluate('max(,1)', V), /max\( has a comma with no value before it; write max\(a, b\)/);
  assert.throws(() => evaluate('max(1,', V), /max\( has a comma with no value after it/);
  assert.throws(() => evaluate('max(, 1)', V), /max\( has a comma with no value before it/);
  assert.throws(() => evaluate('max(1 2)', V), /missing \) after max\(/);
  assert.throws(() => evaluate('max(1, 2', V), /missing \) after max\(/);
  assert.throws(() => evaluate('max', V), /max is a function and takes its values in parentheses/);
  assert.throws(() => evaluate('max + 1', V), /max is a function/);
  assert.throws(() => evaluate('1, 2', V), /unexpected ,/);
  assert.throws(() => evaluate('(1, 2)', V), /missing \)/);
  assert.throws(() => evaluate('stem(1)', V), /stem is not a function \(the functions are max and min\)/);
  assert.throws(() => evaluate('pow(2, 3)', V), /pow is not a function/);
  assert.throws(() => evaluate('max(1, stem/0)', V), /division by zero/);
  assert.throws(() => evaluate('max(1, nope)', V), /unknown name nope/);
  // A value called max cannot reach a call: the function wins, so nothing may be named max (namesProblem, partProblem).
  assert.equal(evaluate('max(1, 2)', { ...V, max: 99 }), 2);
});

test('nothing is run as code: a call is max or min, and a name is looked up as an own key', () => {
  assert.deepEqual(FUNCTIONS, ['max', 'min']);
  for (const src of ['constructor(1)', 'Math.max(1, 2)', 'toString()', 'eval(1)', 'max.call(1)', 'max(1)(2)', '[1]', 'max(1; 2)']) assert.throws(() => evaluate(src, V), Error, src);
  assert.throws(() => evaluate('constructor', V), /unknown name constructor/);
});

test('the tokens: a comma is one, and 1e3 is a number', () => {
  assert.deepEqual(tokens('max(x,1e3 )-.5'), ['max', '(', 'x', ',', '1e3', ')', '-', '.5']);
});

// Expressions in V's names. syntaxProblem reads them without values, so it must refuse exactly the
// ones evaluate cannot parse (a division by a literal 0 is the one value it reads).
const GOOD = ['W - stem/2', 'max(1, 2)', 'min(x, right - r)', 'max(3, 9, -2, 7)', 'max(5)', 'min(max(1, stem), max(2, min(H, W)))', '2*max(1, 2) - -min(4, (3))/3', 'max(-1, -(2))', '(max(x, 1))', 'max((x), (1))*2', '1e3'];
const BAD = ['max()', 'max(1, 2,)', 'max(, 1)', 'max(1 2)', 'max(1, 2', 'max', 'max + 1', 'min', '1, 2', '(1, 2)', 'stem(1)', 'pow(2, 3)', 'max(1)(2)', 'max(1; 2)', 'max(1, )', 'max(1,, 2)', ',', 'max(1, stem/0)', 'max(', 'min(1'];

test('syntaxProblem accepts and refuses what evaluate does', () => {
  for (const src of GOOD) {
    assert.equal(syntaxProblem(src), null, src);
    assert.doesNotThrow(() => evaluate(src, V), src);
  }
  for (const src of BAD) {
    assert.match(String(syntaxProblem(src)), /is not an expression/, src);
    assert.throws(() => evaluate(src, V), Error, src);
  }
  assert.match(String(syntaxProblem('max()')), /max\(\) needs at least one value, such as max\(a, b\)/);
  assert.match(String(syntaxProblem('max')), /max is a function and takes its values in parentheses/);
  assert.match(String(syntaxProblem('pow(2, 3)')), /pow is not a function \(the functions are max and min\)/);
  assert.match(String(syntaxProblem('max(1, 2')), /the \( of max is not closed/);
  assert.match(String(syntaxProblem('max(1, 2,)')), /max\( has a comma with no value after it; write max\(a, b\), with a value on each side of every comma/);
  assert.match(String(syntaxProblem('min(1,,2)')), /min\( has a comma with no value after it; write min\(a, b\)/);
  assert.match(String(syntaxProblem('max(,1)')), /max\( has a comma with no value before it; write max\(a, b\)/);
});

test('namesIn reports the values an expression uses, not the functions it calls', () => {
  assert.deepEqual(namesIn('max(x, right - r)'), ['x', 'right', 'r']);
  assert.deepEqual(namesIn('min(max(1, stem), H) + 1e3'), ['stem', 'H']);
  assert.deepEqual(namesIn('max (x, 2)'), ['x'], 'a space before the parenthesis is still a call');
  // Not a call: reported, so the name checks refuse it as a name nothing has.
  assert.deepEqual(namesIn('max + 1'), ['max']);
  assert.deepEqual(namesIn('pow(2, x)'), ['pow', 'x'], 'an unknown function is reported, and so refused as an unknown name');
});

test('max and min of a very long list are worked out, not a stack overflow', () => {
  // Math.max(...values) throws a RangeError past the engine's argument limit; 300000 values is past it.
  const many = Array(300000).fill('1').join(',');
  assert.equal(evaluate(`max(${many},7)`, {}), 7);
  assert.equal(evaluate(`min(${many},-7)`, {}), -7);
  assert.ok(Object.is(evaluate('max(-0, 0)', {}), 0) && Object.is(evaluate('min(0, -0)', {}), -0), 'signed zeros as Math.max and Math.min order them');
});

test('a value still called max, from before it was a function, says to rename it', () => {
  assert.throws(() => evaluate('max + 1', { max: 200 }), /max is a function and takes its values in parentheses, such as max\(a, b\); the value or argument called max was named before max was a function and needs another name, such as maxWidth/);
  assert.throws(() => evaluate('max + 1', {}), /such as max\(a, b\), in "max \+ 1"/, 'with no such value the message is the plain one');
});
