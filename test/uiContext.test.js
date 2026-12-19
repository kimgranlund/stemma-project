// What the chat agent sees of the screen: the UI manifest (src/ui/uiManifest.js), context.view,
// describe("ui") and the view note the chat sends when the view changed (src/agent/screenView.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat } from '../src/agent/chat.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { SCENES } from '../src/core/scenes.js';
import { RAIL_ITEMS, RAIL_INFO, TABS } from '../src/ui/layout.js';
import { PANELS } from '../src/ui/panels/index.js';
import { TOOLS, uiManifest } from '../src/ui/uiManifest.js';
import { turnEvents } from './support/sse.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const inPage = () => {
  const s = fresh();
  s.canvas.setUi({ manifest: uiManifest(PANELS), pane: 'glyphs', tab: 'chat', tool: 'select' });
  return s;
};

test('the manifest lists every scene, rail pane, tab and tool the screen is built from', () => {
  const m = uiManifest(PANELS);
  assert.deepEqual(m.scenes.map((x) => x.id), SCENES.map((x) => x.id));
  assert.deepEqual(m.panes.map((x) => x.id), [...RAIL_ITEMS, ...PANELS.flatMap((p) => [p.id, ...(p.subpanes ?? []).map((s) => s.id)])]);
  // A group names its subpanes and reads with every tool they read with; a subpane names its group.
  const designspace = m.panes.find((x) => x.id === 'designspace');
  assert.deepEqual(designspace.subpanes, ['masters', 'zones', 'italic']);
  assert.deepEqual(designspace.reads, ['context', 'interpolate', 'check', 'derive']);
  assert.equal(m.panes.find((x) => x.id === 'zones').group, 'designspace');
  assert.equal(m.panes.find((x) => x.id === 'find').group, undefined);
  assert.equal(m.panes.some((x) => x.id === 'samples'), false, 'Samples opens from the Proof bar, not the rail');
  assert.deepEqual(m.tabs.map((x) => x.id), TABS);
  assert.deepEqual(m.tools.map((x) => x.id), TOOLS.map((t) => t.id));
  for (const list of Object.values(m)) for (const part of list) assert.ok(part.label && part.title, `${part.id} has a label and a title`);
});

test('every pane names tools that exist, and the built-in rail titles match index.html', () => {
  const tools = new Set(createModelTools(registry).definitions({ eagerInputStreaming: false }).map((d) => d.name));
  const m = uiManifest(PANELS);
  for (const p of m.panes) {
    assert.ok(p.reads?.length, `pane ${p.id} says which tool reads it`);
    for (const t of p.reads) assert.ok(tools.has(t), `pane ${p.id} reads with ${t}, which is not a model tool`);
  }
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of RAIL_ITEMS) assert.match(html, new RegExp(`data-rail="${id}"[^>]*title="${RAIL_INFO[id].title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
});

test('context.view outside the page has the scene and modes, and no pane, tab or tool', () => {
  const s = fresh();
  assert.deepEqual(s.tools.context().view, { scene: 'letter', modes: [] });
  assert.equal(s.viewContext(), null);
  assert.match(s.tools.describe('ui').note, /no panes, tabs or tools/);
});

test('context.view follows the scene, the split, the pane, the tab, the tool and the modes', () => {
  const s = inPage();
  assert.deepEqual(s.tools.context().view, { scene: 'letter', pane: 'glyphs', tab: 'chat', tool: 'select', modes: [] });
  s.canvas.setScene('masters');
  s.canvas.setSplit('proof');
  s.canvas.setUi({ pane: 'zones', tool: 'pen' });
  s.canvas.setShowZones(true);
  s.canvas.setAllMasters(true);
  s.canvas.setProofKerning(false);
  assert.deepEqual(s.tools.context().view, { scene: 'masters', split: 'proof', focus: 'main', pane: 'zones', tab: 'chat', tool: 'pen', modes: ['allMasters', 'showZones', 'proofUnkerned'] });
  s.canvas.setUi({ pane: null });
  assert.equal(s.tools.context().view.pane, null);
});

test('setUi refuses an id the manifest does not have, naming the ones it has', () => {
  const s = inPage();
  assert.throws(() => s.canvas.setUi({ pane: 'kernign' }), /no pane "kernign"\. Panes: glyphs, selection, find, structure, layers/);
  assert.equal(s.tools.context().view.pane, 'glyphs');
});

test('describe("ui") gives the manifest and what is showing now', () => {
  const s = inPage();
  s.canvas.setUi({ pane: 'kerning' });
  const d = s.tools.describe('ui');
  assert.equal(d.panes.find((p) => p.id === 'kerning').reads[0], 'kerning');
  assert.equal(d.now.pane, 'kerning');
  assert.deepEqual(s.tools.describe('screen'), d);
  assert.match(JSON.stringify(s.tools.describe()), /describe\(\\"ui\\"\)/);
});

test('the view note names the open pane, what it shows and the tool that reads it', () => {
  const s = inPage();
  s.canvas.setUi({ pane: 'zones', tool: 'measure' });
  const { note } = s.viewContext();
  assert.match(note, /^\[View when this message was sent\] Scene: Letter \(/);
  assert.match(note, /Left pane: Zones \(Zones: nodes on, inside or outside each master's overshoot zones; read it with check\)/);
  assert.match(note, /Right tab: Chat\. Tool: Measure\./);
  s.canvas.setUi({ pane: null });
  assert.match(s.viewContext().note, /Left pane: closed/);
});

test('the view note joins a pane group\'s reads with "and", and one pane\'s with "or" (#561)', () => {
  const s = inPage();
  s.canvas.setUi({ pane: 'metrics' }); // Spacing and Kerning, stacked
  assert.match(s.viewContext().note, /read it with metrics and spacing and kerning\)/);
  s.canvas.setUi({ pane: 'find' });
  assert.match(s.viewContext().note, /read it with find or describe\)/);
});

test('the chat sends the view note only when the view changed since the newest one sent', async () => {
  const s = inPage();
  const requests = [];
  const chat = createChat({ session: s, transport: async function* (m) { requests.push(structuredClone(m)); yield* turnEvents([{ type: 'text', text: 'Ok.' }]); } });
  const send = (text) => chat.send(text, { view: s.viewContext().note });
  const last = () => requests.at(-1).at(-1).content;
  assert.equal(await send('what is this pane?'), true);
  assert.match(last().at(-2).text, /^\[View when this message was sent\]/);
  assert.equal(last().at(-1).text, 'what is this pane?');
  assert.equal(await send('and now?'), true);
  assert.equal(last(), 'and now?'); // same view: plain text, no note
  s.canvas.setUi({ pane: 'spacing' });
  assert.equal(await send('and this one?'), true);
  assert.match(last().at(-2).text, /Left pane: Spacing/);
  // Back to a view sent earlier: still a change from the newest note, so it goes again.
  s.canvas.setUi({ pane: 'glyphs' });
  assert.equal(await send('back'), true);
  assert.match(last().at(-2).text, /Left pane: Glyphs/);
});
