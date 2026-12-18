// ⌘K's choices (src/ui/cmdk.js): no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { cmdkItems } from '../src/ui/cmdk.js';
import { SCENES } from '../src/core/scenes.js';
import { NARROW_MAX, PANES } from '../src/ui/layout.js';

const font = createSampleFont();
const kinds = (q) => cmdkItems(q, { font, scenes: SCENES }).map((i) => `${i.kind}:${i.value}`);

test('an empty field offers the scenes', () => {
  assert.deepEqual(kinds(''), ['scene:letter', 'scene:line', 'scene:masters', 'scene:proof', 'scene:grid', 'scene:table']);
});

test('a glyph name or character goes first, then asking the agent', () => {
  assert.deepEqual(kinds('o'), ['glyph:o', 'ask:o']);
  assert.deepEqual(kinds('n')[0], 'glyph:n');
});

test('a scene name offers the scene', () => {
  assert.deepEqual(kinds('pro'), ['scene:proof', 'ask:pro']);
  assert.deepEqual(kinds('scene table'), ['run:scene table'], '"scene" is a command, so it runs');
});

test('a command runs first, with or without a leading slash', () => {
  assert.deepEqual(kinds('find all / all >> corner'), ['run:find all / all >> corner']);
  assert.deepEqual(kinds('/undo'), ['run:undo']);
});

test('a sentence is a question for the agent first', () => {
  assert.equal(kinds('make the n bolder')[0], 'ask:make the n bolder');
});

test('the narrow breakpoint leaves 400 px of canvas between both panes at their start widths', () => {
  assert.equal(NARROW_MAX + 1, 62 + PANES.left.start + PANES.right.start + 400);
});

test('canvas actions with no key of their own are ⌘K choices, matched word by word', () => {
  assert.ok(kinds('balance').includes('action:balanceHandles'));
  assert.equal(kinds('union this')[0], 'action:unionThisMaster');
  assert.ok(!kinds('union this').includes('action:balanceHandles'));
});
