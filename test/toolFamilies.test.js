// The session's tools come from one file per family (src/agent/*Tools.js), and
// every tool has a CLI spelling, so a chat transcript replays as a script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { COMMANDS } from '../src/tools/commands.js';

const NOT_BUILT = new Set(['script']); // code mode: a tool with no CLI spelling until it runs
const FAMILIES = ['readTools', 'outlineTools', 'textTools', 'editTools', 'commitTools', 'tuneTools', 'projectTools', 'questionTools', 'viewTools'];

test('every session tool has a CLI command of the same name', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const missing = Object.keys(s.tools).filter((name) => !NOT_BUILT.has(name) && !COMMANDS.includes(name));
  assert.deepEqual(missing, []);
});

test('every tool comes from exactly one family file', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const seen = [];
  for (const fn of FAMILIES) {
    const mod = await import(`../src/agent/${fn}.js`);
    const shared = { s: s.state, emit() {}, nextId: (p) => `${p}0`, tools: null, api: null };
    seen.push(...Object.keys(mod[fn](shared)));
  }
  assert.equal(new Set(seen).size, seen.length, 'a tool is defined in two families');
  assert.deepEqual([...seen].sort(), Object.keys(s.tools).sort());
});
