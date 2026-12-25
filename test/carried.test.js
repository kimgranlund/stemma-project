// What waits for the next message to the agent, such as a rejected export (docs/design/screen-layout.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCarried } from '../src/agent/carried.js';
import { createChat } from '../src/agent/chat.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { turnEvents } from './support/sse.js';

const done = () => turnEvents([{ type: 'text', text: 'Done.' }]);

test('what waits goes with one message, once; what comes while that is answered goes with the next', () => {
  const c = createCarried(), here = {};
  c.hold('one', here);
  const first = c.take(here);
  c.hold('two', here);
  c.hold('one', here); // the same words again are another piece of news
  assert.deepEqual(first.texts, ['one']);
  first.kept();
  const second = c.take(here);
  assert.deepEqual(second.texts, ['two', 'one']);
  second.kept();
  assert.deepEqual(c.take(here).texts, []);
});

test('a message the chat did not keep leaves it waiting, and another project drops it', () => {
  const c = createCarried(), here = {};
  c.hold('one', here);
  c.take(here);
  assert.deepEqual(c.take(here).texts, ['one']);
  assert.deepEqual(c.take({}).texts, []);
  assert.deepEqual(c.take(here).texts, []);
});

test('chat.kept: an answer stopped at a limit is kept, a failed one is not, nor one after a kept one', async () => {
  let turns = 0, fails = false;
  const transport = async function* () {
    if (fails) throw new Error('No');
    if (turns++ < 2) yield* turnEvents([{ type: 'tool_use', id: `t${turns}`, name: 'context', input: {} }], { stopReason: 'tool_use' });
    else yield* done();
  };
  const chat = createChat({ session: createSession({ font: createSampleFont(), glyph: 'n' }), transport, limits: { maxRounds: 2 } });
  assert.equal(chat.kept, false);
  assert.equal(await chat.send('stops at the limit', { context: 'I rejected $p1.' }), false);
  assert.equal(chat.kept, true);
  assert.equal(JSON.stringify(chat.messages).split('I rejected $p1.').length, 2);
  fails = true;
  assert.equal(await chat.send('fails'), false);
  assert.equal(chat.kept, false);
  fails = false;
  assert.equal(await chat.send('goes well'), true);
  assert.equal(chat.kept, true);
  await assert.rejects(chat.send('x'.repeat(1e6)), /the limit is/);
  assert.equal(chat.kept, false, 'one refused before it is sent');
});
