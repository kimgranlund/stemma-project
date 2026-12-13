// The view tool (src/agent/viewTools.js): the agent and the CLI change what the canvas and the
// page show, the same calls a click makes, recorded in the script and never an undo step.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glyphsJSON } from './helpers.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';

const tools = createModelTools(registry);
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('"show me the Bold o in Proof without kerning" is one view call, and the font and history stay as they were', async () => {
  const s = fresh();
  const before = glyphsJSON(s.font);
  const r = await tools.dispatch(s, 'view', { scene: 'proof', proofText: 'nov', glyph: 'o', master: 'Bold', kerning: false });
  assert.equal(r.isError, false, r.content);
  const st = s.state;
  assert.equal(st.scene, 'proof');
  assert.equal(st.proofText, 'nov');
  assert.equal(st.glyph, 'o');
  assert.equal(s.font.masters.find((m) => m.id === st.master).name, 'Bold');
  assert.equal(st.proofKerning, false);
  assert.equal(glyphsJSON(s.font), before);
  assert.deepEqual(s.tools.history().undo, []);
  assert.equal(r.cli, 'view --scene proof --proof nov --glyph o --master Bold --kerning off');
  assert.deepEqual(JSON.parse(r.content).view.modes, ['proofUnkerned']);
});

test('every view field has a CLI flag that replays to the same view', async () => {
  const input = {
    split: 'grid', scene: 'line', line: 'nonvon', at: 2, glyph: 'o', master: 'Bold', select: ['n2'], allMasters: true,
    zones: true, cutMode: true, pane: 'zones', tab: 'decisions', tool: 'pen',
  };
  const a = fresh(), b = fresh();
  const r = await tools.dispatch(a, 'view', input);
  assert.equal(r.isError, false, r.content);
  const replayed = await runCommand(b, r.cli);
  assert.equal(JSON.stringify(replayed), r.content, r.cli);
  for (const k of ['scene', 'split', 'glyph', 'master', 'allMasters', 'showZones', 'cutMode', 'line', 'lineText']) assert.deepEqual(b.state[k], a.state[k], k);
  assert.deepEqual([...b.state.selection], [...a.state.selection]);
  assert.deepEqual(b.state.ui, a.state.ui);
});

test('the Proof gap, calt and the Masters inspector are view fields too', async () => {
  const s = fresh();
  await runCommand(s, 'view --scene proof --proof nov --gap 0 --calt off');
  assert.equal(s.state.proofGap.index, 0);
  assert.equal(s.state.proofFeatures.calt, false);
  await runCommand(s, 'view --scene masters --inspect on --compare Bold');
  assert.ok(s.state.inspect);
  await runCommand(s, 'view --inspect off --gap off');
  assert.equal(s.state.inspect, null);
  assert.equal(s.state.proofGap, null);
});

test('in the page, pane, tab, tool and zoom go to the page handler; outside it zoom has nothing to do', async () => {
  const s = fresh();
  const asked = [];
  let r = await runCommand(s, 'view --zoom fit');
  assert.match(r.notes[0], /no zoom/);
  s.canvas.setUi({ manifest: { scenes: [], panes: [{ id: 'zones', label: 'Zones' }], tabs: [{ id: 'chat', label: 'Chat' }], tools: [{ id: 'pen', label: 'Pen' }], modes: [] } });
  s.canvas.handleUiRequests((req) => { asked.push(req); if (req.pane !== undefined) s.canvas.setUi({ pane: req.pane }); });
  r = await runCommand(s, 'view --pane zones --tool pen --zoom 2');
  assert.deepEqual(asked, [{ pane: 'zones', tool: 'pen', zoom: 2 }]);
  assert.equal(s.state.ui.pane, 'zones');
  await assert.rejects(runCommand(s, 'view --pane kerning'), /no pane "kerning"\. Panes: zones/);
  await runCommand(s, 'view --pane closed');
  assert.equal(s.state.ui.pane, null);
});

test('view refuses what is not there, with what is', async () => {
  const s = fresh();
  await assert.rejects(runCommand(s, 'view --glyph Q'), /no glyph Q/);
  await assert.rejects(runCommand(s, 'view --master Black'), /Masters: Light, Bold/);
  await assert.rejects(runCommand(s, 'view --select n999'), /no n999 in n \(Light\)/);
  await assert.rejects(runCommand(s, 'view --kerning maybe'), /on or off/);
  await assert.rejects(runCommand(s, 'view --colour red'), /unknown flag --colour/);
  await assert.rejects(runCommand(s, 'view --cut t9'), /no placed treatment t9/);
  const bad = await tools.dispatch(s, 'view', { scene: 'outline' });
  assert.equal(bad.isError, true);
});

test('an agent view change goes in the script, so the person\'s next act replays in the right place', async () => {
  const a = fresh();
  await tools.dispatch(a, 'view', { glyph: 'v', master: 'Bold' });
  a.canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }], 'Drag');
  assert.deepEqual(a.scriptText().split('\n'), [
    'glyph n', 'master Light',
    'view --glyph v --master Bold',
    'gesture [{"op":"nudgeNodes","args":{"ids":["n2"],"dx":5,"dy":0}}] -- Drag',
  ]);
  const b = fresh();
  for (const line of a.scriptText().split('\n')) await runCommand(b, line, { record: false });
  assert.deepEqual(glyphsJSON(b.font), glyphsJSON(a.font));
});

test('the agent offers a page step as a button, and the person runs report and diagnostics only in the page', async () => {
  const s = fresh();
  const off = await tools.dispatch(s, 'view', { offer: 'open-folder', why: 'To bring in your UFOs' });
  assert.equal(off.cli, 'view --offer open-folder --why "To bring in your UFOs"');
  assert.match(JSON.parse(off.content).notes.join(' '), /no button to offer; the person picks "Open folder…"/);
  const bad = await tools.dispatch(s, 'view', { offer: 'delete-project' });
  assert.ok(bad.isError);
  await assert.rejects(runCommand(s, 'report'), /needs the page/);

  const asked = [];
  s.canvas.handleUiRequests((req) => asked.push(req));
  const on = await tools.dispatch(s, 'view', { offer: 'link-folder', why: 'Save to disk' });
  assert.match(JSON.parse(on.content).offered, /Link a folder for saving…/);
  await runCommand(s, 'report');
  await runCommand(s, 'diagnostics export');
  assert.deepEqual(asked, [{ offer: { id: 'link-folder', label: 'Link a folder for saving…', why: 'Save to disk' } }, { run: 'report-problem' }, { run: 'export-diagnostics' }]);
  assert.match(s.scriptText(), /^# report \(a browser step, not replayed\)$/m);
  assert.match(s.scriptText(), /^# diagnostics export \(a browser step, not replayed\)$/m);
});

test('a refused view call changes nothing: a bad pane id is caught before the scene and glyph move', async () => {
  const { uiManifest } = await import('../src/ui/uiManifest.js');
  const { PANELS } = await import('../src/ui/panels/index.js');
  const s = fresh();
  s.canvas.setUi({ manifest: uiManifest(PANELS), pane: 'glyphs', tab: 'chat', tool: 'select' });
  const r = await tools.dispatch(s, 'view', { scene: 'proof', glyph: 'o', master: 'Bold', pane: 'nope' });
  assert.ok(r.isError);
  assert.match(r.content, /no pane "nope"/);
  assert.equal(s.state.scene, 'letter');
  assert.equal(s.state.glyph, 'n');
  assert.equal(s.state.ui.pane, 'glyphs');
  const late = await tools.dispatch(s, 'view', { scene: 'line', line: 'nov', at: 99 });
  assert.ok(late.isError, 'occurrence 99 is out of range');
  assert.equal(s.state.scene, 'letter', 'a failure the checks miss puts the view back');
  assert.equal(s.state.line, null);
});
