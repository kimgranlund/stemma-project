import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChatSettings, reconcile, STORAGE_KEY, modelLabel } from '../src/agent/chatSettings.js';
import { httpTransport } from '../src/agent/chat.js';
import { loadConfig, createGateway } from '../gateway/gateway.mjs';

const status = createGateway(loadConfig(), { key: 'sk-ant-test' }).status();

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m };
}

test('with nothing saved the chat uses the gateway defaults: Opus 5.6 at medium', () => {
  const s = createChatSettings({ storage: memoryStorage() });
  assert.deepEqual(s.useStatus(status), { model: 'claude-opus-5-6', effort: 'medium' });
  assert.deepEqual(s.pick(), { model: 'claude-opus-5-6', effort: 'medium' });
  assert.equal(modelLabel(status, 'claude-sonnet-5-6'), 'Sonnet 5.6');
});

test('a pick is saved in this browser and comes back on the next load', () => {
  const storage = memoryStorage();
  const seen = [];
  const a = createChatSettings({ storage, onChange: (p) => seen.push(p) });
  a.useStatus(status);
  a.set({ model: 'claude-haiku-5-5' });
  a.set({ effort: 'high' });
  assert.deepEqual(seen.at(-1), { model: 'claude-haiku-5-5', effort: 'high' });
  assert.deepEqual(JSON.parse(storage.map.get(STORAGE_KEY)), { model: 'claude-haiku-5-5', effort: 'high' });
  const b = createChatSettings({ storage });
  assert.deepEqual(b.useStatus(status), { model: 'claude-haiku-5-5', effort: 'high' });
});

test('a 5.6 model that is not the default is kept, chosen or saved', () => {
  const storage = memoryStorage();
  const a = createChatSettings({ storage });
  a.useStatus(status);
  assert.deepEqual(a.set({ model: 'claude-sonnet-5-6' }), { model: 'claude-sonnet-5-6', effort: 'medium' });
  const b = createChatSettings({ storage });
  assert.deepEqual(b.useStatus(status), { model: 'claude-sonnet-5-6', effort: 'medium' });
  assert.deepEqual(b.pick(), { model: 'claude-sonnet-5-6', effort: 'medium' });
});

test('a browser that saved a 5.5 model goes on with the 5.6 one of its family, and keeps its effort', () => {
  for (const [was, now] of [['claude-opus-5-5', 'claude-opus-5-6'], ['claude-sonnet-5-5', 'claude-sonnet-5-6'], ['claude-haiku-5-5', 'claude-haiku-5-5']]) {
    const storage = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ model: was, effort: 'high' }) }), s = createChatSettings({ storage });
    assert.deepEqual(s.useStatus(status), { model: now, effort: 'high' });
    assert.deepEqual(s.pick(), { model: now, effort: 'high' });
    s.set({ effort: 'low' });
    assert.deepEqual(JSON.parse(storage.map.get(STORAGE_KEY)), { model: now, effort: 'low' });
  }
  const twice = { ...status, choices: { ...status.choices, models: [{ id: 'claude-sonnet-5-7', label: 'Sonnet 5.7' }, ...status.choices.models] } };
  assert.equal(reconcile({ model: 'claude-sonnet-5-6' }, twice).model, 'claude-sonnet-5-6', 'one that is still listed stays');
  const odd = { ...status, choices: { ...status.choices, models: [{ id: 'claude-3', label: 'Three' }, ...status.choices.models] } };
  assert.equal(reconcile({}, odd).model, 'claude-opus-5-6', 'no family is no match for a model without one');
  const two = { ...status, choices: { ...status.choices, models: [...status.choices.models, { id: 'claude-sonnet-5-4', label: 'Sonnet 5.4' }] } };
  assert.equal(reconcile({ model: 'claude-sonnet-5-5' }, two).model, 'claude-sonnet-5-6', 'the first listed of the family');
  for (const model of [undefined, 7, 'sonnet', 'claude-', 'claude-sonnet-new', 'my-claude-sonnet-5-5', ['claude-sonnet-5-5']]) assert.equal(reconcile({ model }, status).model, 'claude-opus-5-6');
});

test('a saved pick the gateway no longer lists falls back to its default, and junk is ignored', () => {
  assert.deepEqual(reconcile({ model: 'claude-mythos-5-2', effort: 'max' }, status), { model: 'claude-opus-5-6', effort: 'medium' });
  assert.deepEqual(reconcile({ model: 'claude-haiku-5-5', effort: 'turbo' }, status), { model: 'claude-haiku-5-5', effort: 'medium' });
  const s = createChatSettings({ storage: memoryStorage({ [STORAGE_KEY]: '{not json' }) });
  assert.deepEqual(s.useStatus(status), { model: 'claude-opus-5-6', effort: 'medium' });
  const t = createChatSettings({ storage: memoryStorage() });
  t.useStatus(status);
  assert.deepEqual(t.set({ model: 'gpt-x' }), { model: 'claude-opus-5-6', effort: 'medium' }, 'set keeps to the list too');
});

test('blocked storage still works for the page, and only a live gateway gets a pick', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const s = createChatSettings({ storage: broken });
  s.useStatus(status);
  assert.deepEqual(s.set({ effort: 'low' }), { model: 'claude-opus-5-6', effort: 'low' });
  const replay = createChatSettings({ storage: memoryStorage() });
  replay.useStatus({ ...status, mode: 'replay' });
  assert.deepEqual(replay.pick(), {}, 'a replay serves its recording whatever is picked');
  const preview = createChatSettings({ storage: memoryStorage() });
  preview.useStatus({ mode: 'replay', model: 'recorded', label: 'PR 31' });
  assert.deepEqual(preview.pick(), {}, 'a static preview has no choices');
});

test('the transport sends the pick with the conversation, and nothing when there is none', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => { bodies.push(JSON.parse(init.body)); return new Response('', { status: 200 }); };
  let pick = { model: 'claude-haiku-5-5', effort: 'low' };
  const t = httpTransport('/api/messages', fetchImpl, () => pick);
  const hi = [{ role: 'user', content: 'hi' }];
  for await (const _ of t(hi)) { /* empty stream */ }
  pick = {};
  for await (const _ of t(hi)) { /* empty stream */ }
  assert.deepEqual(bodies[0], { model: 'claude-haiku-5-5', effort: 'low', messages: hi });
  assert.deepEqual(bodies[1], { messages: hi });
});
