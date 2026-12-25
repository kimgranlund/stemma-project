// The caller kind goes with each call (issue #300): the agent's call holds its caller only while it
// starts, so a line the person types while an agent's tool waits is the person's, and a tool that waits
// takes its caller before it waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';

const SHARP = 'all / all >> corner[concave][sharp]';

test('a line the person types while the agent\'s call waits is the person\'s, applied and written unmarked', async () => {
  const s = createSession({ font: createSampleFont() });
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((/** @type {(v?: any) => void} */ r) => { release = r; });
  const agentCall = s.asCaller('agent', async () => { await gate; });
  const r = await runCommand(s, 'edit removeOverlap -- mine');
  release();
  await agentCall;
  assert.equal(r.proposal ?? null, null, 'the person\'s removeOverlap applies directly');
  assert.doesNotMatch(s.scriptText(), /# by agent/);
  assert.match(s.scriptText(), /^edit removeOverlap -- mine$/m);
});

test('apply takes the agent\'s caller before it waits, while the person\'s line in that wait stays the person\'s', async () => {
  const s = createSession({ font: createSampleFont() });
  s.font.settings.agent.reviewThreshold = { glyphs: 0 };
  // Started as the agent's call, as the model's dispatch starts it; the caller lapses at its first wait.
  const pending = s.asCaller('agent', () => s.tools.apply('inkTrap', SHARP, { depth: '0.4stem' }, { why: 'Traps' }));
  const mine = await runCommand(s, 'edit createGlyph glyph=zz unicodes=e200 -- mine');
  const theirs = await pending;
  assert.equal(mine.proposal ?? null, null, 'the person\'s edit applies directly');
  assert.ok(theirs.proposal, 'the agent\'s apply is held by its review threshold');
});

test('the model\'s dispatch holds the agent\'s caller only while its call starts', async () => {
  const s = createSession({ font: createSampleFont() });
  s.font.settings.agent.reviewThreshold = { glyphs: 0 };
  const pending = createModelTools(registry).dispatch(s, 'apply', { treatment: 'inkTrap', target: SHARP, params: { depth: '0.4stem' } });
  const mine = await runCommand(s, 'edit createGlyph glyph=zz unicodes=e200 -- mine');
  const theirs = await pending;
  assert.equal(mine.proposal ?? null, null, 'the person\'s edit, typed while the agent\'s apply waits, applies directly');
  assert.equal(theirs.isError, false, String(theirs.content));
  assert.ok(JSON.parse(/** @type {string} */ (theirs.content)).proposal, 'the agent\'s apply is still held');
});

test('asAgent keeps the agent\'s row until its promise settles, for a replay', async () => {
  const s = createSession({ font: createSampleFont() });
  const r = await s.asAgent(async () => { await Promise.resolve(); return runCommand(s, 'edit removeOverlap -- theirs'); });
  assert.ok(r.proposal, 'removeOverlap always asks for review from the agent');
});

test('a caller kind the policy does not know is read as the agent, and asAgent works taken off the session', async () => {
  const s = createSession({ font: createSampleFont() });
  const odd = s.asCaller(/** @type {any} */ ('nobody'), () => s.tools.edit([{ op: 'removeOverlap', args: {} }], { why: 'odd' }));
  assert.ok(odd.proposal, 'an unknown kind gets the agent\'s row');
  const { asAgent } = s;
  const r = await asAgent(() => runCommand(s, 'edit removeOverlap -- theirs'));
  assert.ok(r.proposal);
});

/** Every async function in src/ whose body calls a session tool's edit after its first await. */
function editsAfterAwait() {
  const walk = (/** @type {string} */ d) => readdirSync(d).flatMap((/** @type {string} */ f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : []; });
  const close = (/** @type {string} */ src, /** @type {number} */ i, /** @type {string} */ open, /** @type {string} */ shut) => { let depth = 1; while (depth && i < src.length) { const c = src[i++]; if (c === open) depth++; else if (c === shut) depth--; } return i; };
  const out = [];
  for (const file of walk(new URL('../src/', import.meta.url).pathname)) {
    const src = readFileSync(file, 'utf8');
    const re = /\basync\s+(?:function\s*\*?\s*)?(?:\w+\s*)?\(/g;
    let m;
    while ((m = re.exec(src))) {
      const i = close(src, m.index + m[0].length, '(', ')');
      const head = src.slice(i).match(/^\s*(?:=>\s*)?\{/);
      if (!head) continue;
      const start = i + head[0].length;
      const body = src.slice(start, close(src, start, '{', '}'));
      const firstAwait = body.search(/\bawait\b/);
      if (firstAwait < 0) continue;
      // edit names its caller; any other tool that edits, or a read of the running caller, after a wait is flagged.
      for (const call of body.slice(firstAwait).matchAll(/\b(?:tools|t)\.(edit|tune|recipes|spacing|draw|derive|anatomy|apply|reference|ticket|writeSkill)\(|\b(?:callerNow|whoNow)\(|\.act\(/g)) {
        const at = firstAwait + /** @type {number} */ (call.index) + call[0].length;
        out.push({ file, line: src.slice(0, start + at).split('\n').length, what: call[0], args: body.slice(at, close(body, at, '(', ')')) });
      }
    }
  }
  return out;
}

test('an edit an async function makes after a wait names its caller, since the caller lapsed at the wait', () => {
  const found = editsAfterAwait();
  // The scan finds the known ones (apply, reference, restore, a reopened proposal), so it can fail.
  assert.ok(found.length >= 4, `the scan finds edits after a wait: ${found.length}`);
  for (const f of found) {
    assert.match(f.what, /\.edit\($/, `${f.file}:${f.line} calls ${f.what} after a wait; take the caller before the wait and pass it to edit`);
    assert.match(f.args, /[,{]\s*caller\b/, `${f.file}:${f.line} edits after a wait without naming its caller`);
    // A reopened proposal answers no chat request; every other one hands on the number it took with the caller.
    if (!f.file.endsWith('savedProposals.js')) assert.match(f.args, /[,{]\s*turn\b/, `${f.file}:${f.line} edits after a wait without its chat request's number (whoNow)`);
    // A held act replayed is held whatever its size, on the other side of a wait too.
    if (!f.file.endsWith('savedProposals.js')) assert.match(f.args, /[,{]\s*hold\b/, `${f.file}:${f.line} edits after a wait without the hold it took (whoNow)`);
  }
});
