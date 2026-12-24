// Every model tool replays from its CLI line (docs/design/agent-tool-api.md, "Every tool has a
// CLI spelling"). The cases come from one table keyed by tool name, and the first test fails when
// a tool has none, so a new tool cannot ship without a replay case.
//
// Each case runs on session A through the model's dispatch and on session B through runCommand
// of the line dispatch returned, both with a project store in memory. Then the results match (or,
// for a tool whose answer carries times or new ids, the replay succeeds) and the fonts match.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glyphsJSON } from './helpers.js';
import { setup } from './support/files.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';

const tools = createModelTools(registry);
/** Glyph ids are fresh per session (ULIDs), so answers compare with them masked. */
const masked = (text) => String(text).replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b/g, '<id>');

/**
 * Calls per tool, run in order on one pair of sessions. same: 'result' (the answers are equal) or
 * 'font' (the answer holds times or fresh ids; the font and the history must still match).
 * @type {Record<string, { input: any, same?: 'result' | 'font' }[]>}
 */
const CASES = {
  context: [{ input: {} }],
  metrics: [{ input: { glyphs: ['o', 'v'], master: 'Bold' } }],
  uses: [{ input: { glyph: 'o' } }],
  find: [{ input: { selector: 'all / all >> corner[concave][turnAngle>=80]', name: '$traps' } }],
  inspect: [{ input: { target: '$traps' } }],
  measure: [{ input: { measure: 'tension', target: 'o/Bold/p1/s5' } }],
  anatomy: [{ input: { glyph: 'n', horizontal: true } }],
  edit: [{ input: { steps: [{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], why: 'Nudge' } }],
  draw: [{ input: { glyph: 'K', why: 'Draw K' } }],
  apply: [{ input: { treatment: 'inkTrap', target: 'n / all >> corner[concave][sharp]', params: { depth: '0.4stem' }, why: 'Traps' } }],
  cuts: [{ input: { glyph: 'n', master: 'Light' } }],
  tune: [{ input: { targets: ['t1'], glyph: 'n', set: { depth: 30 }, why: 'Shallower' } }],
  check: [{ input: { glyphs: 'n o' } }],
  commit: [
    { input: { proposal: '$p9' } }, // refused: there is none, so both sessions answer with the same error
  ],
  history: [{ input: { action: 'undo' } }, { input: { action: 'redo' } }, { input: { action: 'list' } }],
  describe: [{ input: { name: 'insertNode' } }, { input: { name: 'ui' } }],
  project: [{ input: { action: 'save' }, same: 'font' }, { input: { action: 'checkpoint', name: 'before', why: 'Mark' }, same: 'font' }, { input: { action: 'checkpoints' }, same: 'font' }, { input: { action: 'storage' }, same: 'font' }],
  skill: [{ input: { query: 'ink traps' } }, { input: { name: 'ink-traps' } }],
  writeSkill: [{ input: { action: 'draft', name: 'tight-spacing' } }],
  ask: [{ input: { question: 'Which corner?', choices: ['n4', 'n19'] } }],
  interpolate: [{ input: { glyph: 'n', at: ['wght=550'] } }],
  recipes: [{ input: { recipes: ['n+acutecomb=nacute'], build: true, why: 'Build nacute' } }],
  sample: [{ input: { action: 'save', name: 'nov', text: 'nov', size: 96 }, same: 'font' }, { input: { action: 'list' }, same: 'font' }, { input: { action: 'trace', text: 'nov' } }],
  kerning: [{ input: { glyphs: ['n', 'o'], master: 'Bold' } }],
  spacing: [{ input: { action: 'status', glyphs: ['o'] } }],
  landmarks: [{ input: { glyph: 'o', reference: 'Light' } }],
  derive: [{ input: { action: 'set', target: 'Light', angle: 9 } }, { input: { action: 'list' } }],
  reference: [{ input: { action: 'calibrate', image: `sha256:${'1'.repeat(64)}`, glyph: 'n' } }], // refused: these sessions hold no image; test/referenceTool.test.js replays a real one
  view: [{ input: { scene: 'proof', proofText: 'nov', glyph: 'o', master: 'Bold', select: ['n2'], kerning: false } }],
  words: [{ input: {} }, { input: { all: true } }],
  lookupReference: [{ input: { action: 'search', characters: ['2'] } }], // no installed collection
  command: [{ input: { line: 'system set stem=90 --case upper --master Light -- Lighter capitals' } }, { input: { line: 'find n / all >> corner | inspect' } }, { input: { line: 'check n --strict --nope' } }],
  ticket: [{ input: { kind: 'feature', title: 'Line-fill treatment', fields: { problem: 'Strands are drawn by hand.', proposal: 'Fill a glyph with lines that follow the stroke.' }, labels: ['enhancement', 'area:treatments'] } }],
};

test('every model tool has a replay case', () => {
  assert.deepEqual(tools.names().filter((n) => !CASES[n]), [], 'add a case to CASES for each new tool');
  assert.deepEqual(Object.keys(CASES).filter((n) => !tools.names().includes(n)), [], 'a case names a tool that is gone');
});

test('every model call replays from its CLI line to the same answer and the same font', async () => {
  const a = setup(), b = setup();
  for (const name of tools.names()) {
    for (const { input, same = 'result' } of CASES[name]) {
      const r = await tools.dispatch(a.session, name, input);
      assert.ok(r.cli, `${name} has a CLI line`);
      const line = name === 'lookupReference' ? tools.cliLine(name, input) : r.cli;
      if (name === 'lookupReference') assert.equal(r.cli, '# lookupReference');
      const replayed = await runCommand(b.session, line).then((x) => ({ ok: typeof x === 'string' ? x : JSON.stringify(x ?? null) }), (e) => ({ err: String(e.message) }));
      if (r.isError) assert.equal(replayed.err, r.content, `${r.cli} fails the same way`);
      else if (same === 'result') assert.equal(masked(replayed.ok), masked(r.content), `${r.cli} gives the same result`);
      else assert.ok(replayed.ok !== undefined, `${r.cli} replays: ${replayed.err}`);
      assert.equal(glyphsJSON(b.session.font), glyphsJSON(a.session.font), `${r.cli} leaves the same font`);
    }
  }
  assert.deepEqual(b.session.tools.history(), a.session.tools.history());
});

test('the session script of a whole run replays on a third session to the same font', async () => {
  const a = setup(), c = setup();
  for (const name of tools.names()) for (const { input } of CASES[name]) await tools.dispatch(a.session, name, input);
  for (const line of a.session.scriptText().split('\n')) {
    if (line.startsWith('#')) continue;
    await runCommand(c.session, line, { record: false });
  }
  assert.equal(glyphsJSON(c.session.font), glyphsJSON(a.session.font));
  assert.deepEqual(c.session.tools.history(), a.session.tools.history());
});

test('the agent starts a new family only over saved work, and the line replays', async () => {
  const a = setup(), b = setup();
  await tools.dispatch(a.session, 'edit', { steps: [{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], why: 'Nudge' });
  const refused = await tools.dispatch(a.session, 'project', { action: 'new', name: 'Brisa' });
  assert.ok(refused.isError, 'unsaved changes block a new family; dropping them is the person\'s step');
  await tools.dispatch(a.session, 'project', { action: 'save' });
  const r = await tools.dispatch(a.session, 'project', { action: 'new', name: 'Brisa', chars: 'H n o', unitsPerEm: 2048 });
  assert.ok(!r.isError, r.content);
  assert.equal(r.cli, 'new Brisa --upm 2048 --chars "H n o"');
  await runCommand(b.session, r.cli);
  assert.equal(glyphsJSON(b.session.font), glyphsJSON(a.session.font));
  assert.equal(a.session.font.familyName, 'Brisa');
});
